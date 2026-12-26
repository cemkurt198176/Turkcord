'use strict';

const { createSocket } = require('node:dgram');
const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { networkInterfaces } = require('node:os');
const { isIPv4 } = require('node:net');
const { ID } = require('./contract.cjs');

const MAGIC = Buffer.from('TCM1');
const HEADER = 30;
const MAX_UDP = 16 * 1024;
const MAX_FRAGMENT = 1200;
const MAX_PARTS = 32;
const MAX_BRIDGES = 16;
const MAX_INCOMPLETE = 24;
const MAX_RECENT = 256;
const REASSEMBLY_MS = 750;
const ROUND = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LOOPBACK = '127.0.0.1';

function localAddresses(interfaces = networkInterfaces()) {
  const found = [];
  for (const [name, rows] of Object.entries(interfaces))
    for (const row of rows || []) {
      const address = row.address;
      if (
        row.internal ||
        !isIPv4(address) ||
        address.startsWith('127.') ||
        address.startsWith('169.254.') ||
        address === '0.0.0.0'
      )
        continue;
      const virtual =
        /vEthernet|Hyper-V|WSL|VirtualBox|VMware|Tailscale|WireGuard|TAP|TUN|VPN|Loopback|Npcap|Docker|ZeroTier/i.test(
          name
        );
      const physical = /^(Wi-?Fi|Ethernet|Wireless|WLAN|LAN)(\b|\d)/i.test(name);
      found.push({ address, priority: virtual ? 0 : physical ? 2 : 1 });
    }
  return [
    ...new Set(
      found
        .sort((a, b) => b.priority - a.priority)
        .map((row) => row.address)
        .concat(LOOPBACK)
    ),
  ];
}

// Conservative relay budgets, shared across calls. No retry or increasing queue
// for congested RTP: WebRTC can adapt its encoding using its normal feedback.
const relayRate = { peer: 384 * 1024, global: 1536 * 1024, packets: 1200 };
const directRate = { peer: 1536 * 1024, global: 6 * 1024 * 1024, packets: 3200 };

function identity(peerId, round) {
  if (typeof peerId !== 'string' || !ID.test(peerId) || typeof round !== 'string' || !ROUND.test(round))
    throw Error('Invalid media bridge identity');
  const roundHex = round.replace(/-/g, '');
  return { key: peerId + ':' + roundHex, roundBytes: Buffer.from(roundHex, 'hex') };
}

function stunType(packet) {
  if (
    packet.length < 20 ||
    packet.readUInt16BE(2) !== packet.length - 20 ||
    (packet.length - 20) % 4 !== 0 ||
    packet.readUInt32BE(4) !== 0x2112a442
  )
    return null;
  const type = packet.readUInt16BE(0);
  return type === 1 ? 'request' : type === 0x101 || type === 0x111 ? 'response' : null;
}

function bindingRequest(packet) {
  if (stunType(packet) !== 'request') return false;
  // An ICE Binding request contains a USERNAME and message integrity. The
  // browser verifies the actual HMAC against negotiated ICE credentials.
  let username = false,
    integrity = false;
  for (let offset = 20; offset < packet.length; ) {
    if (offset + 4 > packet.length) return false;
    const type = packet.readUInt16BE(offset),
      length = packet.readUInt16BE(offset + 2);
    const next = offset + 4 + Math.ceil(length / 4) * 4;
    if (next > packet.length) return false;
    if (type === 0x0006 && length >= 3) username = true;
    if ((type === 0x0008 && length === 20) || (type === 0x001c && length === 32)) integrity = true;
    offset = next;
  }
  return username && integrity;
}

function fragment(packet, roundBytes, sequence, maximum) {
  const partSize = Math.min(MAX_FRAGMENT, maximum - HEADER);
  if (packet.length === 0 || packet.length > MAX_UDP || partSize <= 0) return null;
  const count = Math.ceil(packet.length / partSize);
  if (count > MAX_PARTS) return null;
  const frames = [];
  for (let index = 0; index < count; index++) {
    const part = packet.subarray(index * partSize, (index + 1) * partSize);
    const frame = Buffer.allocUnsafe(HEADER + part.length);
    MAGIC.copy(frame);
    roundBytes.copy(frame, 4);
    frame.writeUInt32BE(sequence, 20);
    frame.writeUInt16BE(packet.length, 24);
    frame.writeUInt16BE(index, 26);
    frame.writeUInt16BE(count, 28);
    part.copy(frame, HEADER);
    frames.push(frame);
  }
  return frames;
}

function parseFrame(data) {
  const frame = Buffer.from(data);
  if (frame.length <= HEADER || frame.length > HEADER + MAX_FRAGMENT || !frame.subarray(0, 4).equals(MAGIC))
    return null;
  const sequence = frame.readUInt32BE(20),
    total = frame.readUInt16BE(24),
    index = frame.readUInt16BE(26),
    count = frame.readUInt16BE(28);
  const part = frame.subarray(HEADER);
  if (
    !total ||
    total > MAX_UDP ||
    !count ||
    count > MAX_PARTS ||
    index >= count ||
    part.length > total ||
    count > total
  )
    return null;
  if (count === 1 && part.length !== total) return null;
  return { roundHex: frame.subarray(4, 20).toString('hex'), sequence, total, index, count, part };
}

class Credit {
  constructor() {
    this.at = performance.now();
    this.bytes = 96 * 1024;
    this.packets = 192;
  }
  take(bytes, packets, rate, packetRate) {
    const now = performance.now(),
      seconds = (now - this.at) / 1000;
    this.at = now;
    this.bytes = Math.min(rate / 3, this.bytes + seconds * rate);
    this.packets = Math.min(packetRate / 3, this.packets + seconds * packetRate);
    if (this.bytes < bytes || this.packets < packets) return false;
    this.bytes -= bytes;
    this.packets -= packets;
    return true;
  }
}

const credits = () => ({
  send: { direct: new Credit(), relay: new Credit() },
  receive: { direct: new Credit(), relay: new Credit() },
});

function pathStatus(connection) {
  try {
    const selected = connection?.paths().find((value) => value.isSelected);
    return {
      path: selected?.isIp ? 'direct' : selected?.isRelay ? 'relay' : 'unknown',
      rttMs: Number.isFinite(selected?.rttMs) ? Math.max(0, selected.rttMs) : null,
    };
  } catch {
    return { path: 'unknown', rttMs: null };
  }
}

class MediaBridges {
  constructor({ connect, route, addresses = localAddresses }) {
    this.connect = connect;
    this.route = route;
    this.addresses = addresses;
    this.entries = new Map();
    this.peers = new Map();
    this.paths = new WeakMap();
    this.closed = false;
    this.credits = credits();
  }

  rate(connection) {
    let cached = this.paths.get(connection),
      now = performance.now();
    if (!cached || now - cached.time > 500) {
      let direct = false;
      try {
        direct = Boolean(connection.paths().find((path) => path.isSelected && path.isIp));
      } catch {}
      cached = { time: now, direct };
      this.paths.set(connection, cached);
    }
    return cached.direct ? directRate : relayRate;
  }

  budget(entry, connection, direction, bytes, packets) {
    const rate = this.rate(connection);
    const type = rate === directRate ? 'direct' : 'relay';
    return (
      entry.peerBudget.credits[direction][type].take(bytes, packets, rate.peer, rate.packets) &&
      this.credits[direction][type].take(bytes, packets, rate.global, rate.packets * 4)
    );
  }

  async open(peerId, round, address) {
    const { key, roundBytes } = identity(peerId, round);
    if (this.closed) throw Error('Media transport closed');
    const prior = this.entries.get(key);
    if (prior) return prior.opening;
    if (this.entries.size >= MAX_BRIDGES) throw Error('Too many media bridges');
    let peerBudget = this.peers.get(peerId);
    if (!peerBudget) {
      peerBudget = { credits: credits(), count: 0 };
      this.peers.set(peerId, peerBudget);
    }
    peerBudget.count++;
    const entry = {
      key,
      peerId,
      roundBytes,
      socket: null,
      source: null,
      connection: null,
      sequence: randomBytes(4).readUInt32BE(0),
      peerBudget,
      incomplete: new Map(),
      recent: new Map(),
      opening: null,
      stats: {
        sentDatagrams: 0,
        receivedDatagrams: 0,
        sentBytes: 0,
        receivedBytes: 0,
        droppedDatagrams: 0,
        localDatagrams: 0,
        localNonLoopback: 0,
        localStunRequests: 0,
        localStunResponses: 0,
        localPinRejected: 0,
        localSourceRejected: 0,
        localSourceMismatch: 0,
        sentStunRequests: 0,
        sentStunResponses: 0,
        remoteFramesSeen: 0,
        remoteFramesBeforePin: 0,
        remoteStunRequests: 0,
        remoteStunResponses: 0,
        forwardedStunRequests: 0,
        forwardedStunResponses: 0,
        sendFailures: 0,
        forwardFailures: 0,
        receivePath: 'unknown',
      },
    };
    this.entries.set(key, entry);
    entry.opening = (async () => {
      try {
        const connection = await this.connect(peerId, address);
        if (
          this.entries.get(key) !== entry ||
          connection.remoteId().toString() !== peerId ||
          !connection.maxDatagramSize()
        )
          throw Error('Media transport not available');
        entry.connection = connection;
        const addresses = this.addresses(),
          bindAddress = addresses[0];
        if (!isIPv4(bindAddress) || bindAddress === '0.0.0.0') throw Error('No local media bridge address');
        entry.address = bindAddress;
        entry.localAddresses = new Set(addresses);
        const socket = createSocket('udp4');
        entry.socket = socket;
        await new Promise((resolve, reject) => {
          socket.once('listening', resolve);
          socket.once('error', reject);
          socket.once('close', () => reject(Error('Media bridge closed')));
          // On Windows a UDP socket bound to a physical interface cannot send
          // to 127.0.0.1. Bind one exact active local interface (never wildcard)
          // so Chromium's physical ICE source can reach its own proxy socket.
          socket.bind(0, bindAddress);
        });
        if (this.entries.get(key) !== entry) throw Error('Media bridge closed');
        socket.on('error', () => this.remove(entry));
        socket.on('message', (packet, sender) => this.send(entry, packet, sender));
        entry.port = socket.address().port;
        return { address: bindAddress, port: entry.port };
      } catch (error) {
        this.remove(entry);
        throw error;
      }
    })();
    return entry.opening;
  }

  send(entry, packet, sender) {
    if (this.entries.get(entry.key) !== entry) return;
    const drop = () => {
      entry.stats.droppedDatagrams++;
    };
    entry.stats.localDatagrams++;
    const type = stunType(packet);
    if (type === 'request') entry.stats.localStunRequests++;
    if (type === 'response') entry.stats.localStunResponses++;
    if (sender.address !== LOOPBACK) entry.stats.localNonLoopback++;
    // The local interfaces are enumerated by the OS, not supplied by a peer.
    // Never open a route to a remotely supplied network address.
    if (!entry.localAddresses.has(sender.address)) {
      entry.stats.localSourceRejected++;
      return drop();
    }
    if (sender.port === entry.port || !sender.port || packet.length === 0 || packet.length > MAX_UDP)
      return drop();
    if (!entry.source) {
      if (!bindingRequest(packet)) {
        entry.stats.localPinRejected++;
        return drop();
      }
      entry.source = { address: sender.address, port: sender.port };
    }
    if (sender.port !== entry.source.port || sender.address !== entry.source.address) {
      entry.stats.localSourceMismatch++;
      return drop();
    }
    const fail = () => {
      entry.stats.sendFailures++;
      drop();
    };
    try {
      const connection = this.connection(entry);
      if (!connection) return fail();
      const maximum = connection.maxDatagramSize();
      if (!maximum) return fail();
      const frames = fragment(
        packet,
        entry.roundBytes,
        (entry.sequence = (entry.sequence + 1) >>> 0),
        maximum
      );
      if (!frames) return fail();
      const bytes = frames.reduce((sum, frame) => sum + frame.length, 0);
      if (!this.budget(entry, connection, 'send', bytes, frames.length)) return drop();
      if (connection.datagramSendBufferSpace() < bytes) return fail();
      for (const frame of frames) {
        connection.sendDatagram(frame);
        entry.stats.sentDatagrams++;
        entry.stats.sentBytes += frame.length;
      }
      if (type === 'request') entry.stats.sentStunRequests++;
      if (type === 'response') entry.stats.sentStunResponses++;
    } catch {
      fail(); /* Datagram loss or a closing route is handled by the browser's real-time transport. */
    }
  }

  connection(entry) {
    const connection = entry.connection?.closeReason() ? this.route(entry.peerId) : entry.connection;
    if (!connection || connection.remoteId().toString() !== entry.peerId) return null;
    entry.connection = connection;
    return connection;
  }

  expire(entry, now) {
    for (const [sequence, value] of entry.incomplete)
      if (now - value.time > REASSEMBLY_MS) {
        entry.incomplete.delete(sequence);
        entry.stats.droppedDatagrams++;
      }
    for (const [sequence, time] of entry.recent)
      if (now - time > REASSEMBLY_MS) entry.recent.delete(sequence);
  }

  receive(connection, peerId, data) {
    const frame = parseFrame(data);
    if (!frame || connection.remoteId().toString() !== peerId) return;
    const entry = this.entries.get(peerId + ':' + frame.roundHex);
    if (!entry) return;
    const drop = () => {
      entry.stats.droppedDatagrams++;
    };
    entry.stats.remoteFramesSeen++;
    const now = performance.now();
    if (!entry.receivePathAt || now - entry.receivePathAt > 500) {
      entry.stats.receivePath = pathStatus(connection).path;
      entry.receivePathAt = now;
    }
    if (!entry.source) {
      entry.stats.remoteFramesBeforePin++;
      return drop();
    }
    if (!this.budget(entry, connection, 'receive', data.length, 1)) return drop();
    this.expire(entry, now);
    const { sequence, total, index, count, part } = frame;
    if (entry.recent.has(sequence)) return drop();
    let packet = entry.incomplete.get(sequence);
    if (!packet) {
      if (entry.incomplete.size >= MAX_INCOMPLETE) return drop();
      packet = { time: now, total, count, parts: new Map(), bytes: 0 };
      entry.incomplete.set(sequence, packet);
    }
    if (
      packet.total !== total ||
      packet.count !== count ||
      packet.parts.has(index) ||
      packet.bytes + part.length > total
    )
      return drop();
    entry.stats.receivedDatagrams++;
    entry.stats.receivedBytes += data.length;
    packet.parts.set(index, part);
    packet.bytes += part.length;
    if (packet.parts.size !== count) return;
    entry.incomplete.delete(sequence);
    if (packet.bytes !== total) return drop();
    if (entry.recent.size >= MAX_RECENT) entry.recent.delete(entry.recent.keys().next().value);
    entry.recent.set(sequence, now);
    const restored = Buffer.concat(
      Array.from({ length: count }, (_, i) => packet.parts.get(i)),
      total
    );
    const type = stunType(restored);
    if (type === 'request') entry.stats.remoteStunRequests++;
    if (type === 'response') entry.stats.remoteStunResponses++;
    // The pinned OS-local destination was learned from that socket's initial
    // STUN request, never supplied by a remote endpoint.
    const fail = () => {
      entry.stats.forwardFailures++;
      drop();
    };
    try {
      if (entry.socket.getSendQueueCount() < 64)
        entry.socket.send(restored, entry.source.port, entry.source.address, (error) => {
          if (error) return fail();
          if (type === 'request') entry.stats.forwardedStunRequests++;
          if (type === 'response') entry.stats.forwardedStunResponses++;
        });
      else fail();
    } catch {
      fail();
    }
  }

  status(peerId, round) {
    const { key } = identity(peerId, round),
      entry = this.entries.get(key);
    if (!entry?.port) throw Error('Media bridge unavailable');
    const connection = this.connection(entry);
    const { path, rttMs } = pathStatus(connection);
    let maxDatagramSize = null,
      datagramSendBufferSpace = null;
    try {
      maxDatagramSize = connection?.maxDatagramSize() ?? null;
      datagramSendBufferSpace = connection?.datagramSendBufferSpace() ?? null;
    } catch {}
    // Counters count accepted encrypted Iroh frames (with bridge headers);
    // drops count local packet/frame rejection and expired assembly, not Iroh
    // network loss. Path refers to the current outbound connection.
    return {
      path,
      rttMs,
      localBindLoopback: entry.address === LOOPBACK,
      localSourcePinned: Boolean(entry.source),
      localSourceLoopback: entry.source?.address === LOOPBACK,
      maxDatagramSize,
      datagramSendBufferSpace,
      ...entry.stats,
    };
  }

  async consume(connection, peerId) {
    while (!this.closed && !connection.closeReason())
      this.receive(connection, peerId, await connection.readDatagram());
  }

  remove(entry) {
    if (this.entries.get(entry.key) !== entry) return;
    this.entries.delete(entry.key);
    entry.incomplete.clear();
    entry.recent.clear();
    if (!--entry.peerBudget.count) this.peers.delete(entry.peerId);
    try {
      entry.socket?.close();
    } catch {}
  }

  close(peerId, round) {
    const { key } = identity(peerId, round),
      entry = this.entries.get(key);
    if (entry) this.remove(entry);
  }

  closePeer(peerId) {
    for (const entry of this.entries.values()) if (entry.peerId === peerId) this.remove(entry);
  }

  shutdown() {
    this.closed = true;
    for (const entry of this.entries.values()) this.remove(entry);
  }
}

module.exports = { MediaBridges, identity, bindingRequest, fragment, parseFrame, localAddresses };
