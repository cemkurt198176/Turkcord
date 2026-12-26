'use strict';
const { Endpoint, EndpointAddr, EndpointId, RelayMode } = require('@number0/iroh-win32-x64-msvc');
const { performance } = require('node:perf_hooks');
const {
  ALPN,
  MAX_PACKET,
  MAX_CONNECTIONS,
  destination,
  socketAddress,
  packetBytes,
  config,
} = require('./contract.cjs');
const { discover } = require('./discovery.cjs');
const { SrvDiscovery } = require('./srv-discovery.cjs');
const { MediaBridges } = require('./media-bridge.cjs');
const live = new Set();
const routes = new Map();
const pending = new Map();
const lan = new Map();
const recentlyClosed = new Map();
let nextSearch = 0;
const allowedRelays = new Set();
let endpoint, mdns, srv, timer, lastAddress, options;
let closing = false,
  initializing = false,
  handshakes = 0,
  outstandingWrites = 0,
  outbound = 0;
const maxInFlight = 48;
const MSG_TIMEOUT = 12000;
const media = new MediaBridges({
  connect,
  route: (peerId) => [...(routes.get(peerId) || [])].find((connection) => !connection.closeReason()),
});

function notify(message) {
  if (!process.connected || outstandingWrites >= maxInFlight)
    return Promise.reject(new Error('Transport busy'));
  outstandingWrites++;
  return new Promise((resolve, reject) => {
    process.send(message, (err) => {
      outstandingWrites--;
      if (err) reject(err);
      else resolve();
    });
  });
}
function event(type, data) {
  notify({ type, data }).catch(() => {});
}
function address() {
  const addr = endpoint.addr();
  return {
    v: 1,
    id: addr.id().toString(),
    direct: addr.directAddresses().filter(socketAddress).slice(0, 16),
    relay: addr.relayUrl(),
  };
}
function snapshot() {
  const current = address();
  const encoded = JSON.stringify(current);
  if (lastAddress !== encoded) {
    lastAddress = encoded;
    event('address', current);
  }
  for (const [id, hint] of lan) if (hint.until <= Date.now()) lan.delete(id);
  for (const [id, until] of recentlyClosed) if (until <= Date.now()) recentlyClosed.delete(id);
  return current;
}
function withDeadline(promise, ms, expire) {
  let timeout;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeout = setTimeout(() => {
        expire();
        reject(new Error('Transport timeout'));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timeout));
}
function drop(connection) {
  try {
    connection.close(0n, Buffer.alloc(0));
  } catch {}
}
function track(connection) {
  const peerId = connection.remoteId().toString();
  if (closing || live.size >= MAX_CONNECTIONS || !Buffer.from(connection.alpn()).equals(ALPN)) {
    drop(connection);
    throw new Error('Connection refused');
  }
  connection.setMaxConcurrentUniStreams(0n);
  connection.setMaxConcurrentBiStreams(8n);
  connection.setReceiveWindow(1024n * 1024n);
  live.add(connection);
  const group = routes.get(peerId) || new Set();
  group.add(connection);
  routes.set(peerId, group);
  if (group.size === 1) event('connected', { peerId });
  media.consume(connection, peerId).catch(() => {});
  consume(connection, peerId)
    .catch(() => {})
    .finally(() => {
      drop(connection);
      live.delete(connection);
      group.delete(connection);
      if (!group.size && routes.get(peerId) === group) {
        routes.delete(peerId);
        media.closePeer(peerId);
        if (recentlyClosed.size < 256) recentlyClosed.set(peerId, Date.now() + 15000);
        event('disconnected', { peerId });
      }
    });
  return connection;
}
let rateTimestamp = performance.now(),
  byteCredit = 8 * 1024 * 1024,
  packetCredit = 256;
function budget(length) {
  const now = performance.now();
  const seconds = (now - rateTimestamp) / 1000;
  rateTimestamp = now;
  byteCredit = Math.min(8 * 1024 * 1024, byteCredit + seconds * 4 * 1024 * 1024);
  packetCredit = Math.min(256, packetCredit + 128 * seconds);
  if (byteCredit < length || packetCredit < 1) throw new Error('Receive budget exceeded');
  byteCredit -= length;
  packetCredit--;
}
async function consume(connection, peerId) {
  while (!closing) {
    const stream = await connection.acceptBi();
    await withDeadline(
      (async () => {
        const bytes = await stream.recv.readToEnd(MAX_PACKET);
        budget(bytes.length);
        const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (!payload || Array.isArray(payload) || typeof payload !== 'object')
          throw new Error('Invalid network envelope');
        await notify({ type: 'packet', data: { peerId, payload } });
        await stream.send.writeAll(Buffer.from([1]));
        await stream.send.finish();
      })(),
      MSG_TIMEOUT,
      () => drop(connection)
    );
  }
}
async function acceptLoop() {
  while (!closing) {
    const incoming = await endpoint.acceptNext();
    if (!incoming) return;
    if (handshakes >= 12 || live.size >= MAX_CONNECTIONS) {
      await incoming.refuse();
      continue;
    }
    handshakes++;
    incoming
      .accept()
      .then((accepting) => accepting.connect())
      .then(track)
      .catch(() => {})
      .finally(() => {
        handshakes--;
      });
  }
}
async function connect(peerId, value) {
  const hint = destination(peerId, value);
  if (peerId === endpoint.id().toString()) throw new Error('Cannot send to own identity');
  for (const old of routes.get(peerId) || []) if (!old.closeReason()) return old;
  if (pending.has(peerId)) return pending.get(peerId);
  if (pending.size >= 24) throw new Error('Too many pending peers');
  const result = (async () => {
    if (mdns && !hint.direct.length && recentlyClosed.has(peerId)) {
      // A restarted local endpoint keeps its key but receives a new UDP port. Give its
      // multicast announcement time to arrive before QUIC spends its timeout on the old port.
      if (Date.now() >= nextSearch) {
        mdns.search();
        nextSearch = Date.now() + 1000;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const discovered = srv ? await srv.lookup(peerId) : [];
    const local = lan.get(peerId);
    const ips = [
      ...new Set([
        ...(local && local.until > Date.now() ? [local.socket] : []),
        ...hint.direct,
        ...discovered,
      ]),
    ];
    // A ticket cannot add an arbitrary relay to this client's configured relay set.
    const relay = allowedRelays.has(hint.relay) ? hint.relay : null;
    const addr = new EndpointAddr(EndpointId.fromString(peerId), relay, ips);
    let expired = false;
    const opening = endpoint.connect(addr, ALPN).then((connection) => {
      if (expired) {
        drop(connection);
        throw new Error('Connection attempt expired');
      }
      return connection;
    });
    const connection = await withDeadline(opening, 7500, () => {
      expired = true;
    });
    if (connection.remoteId().toString() !== peerId) {
      drop(connection);
      throw new Error('Identity mismatch');
    }
    recentlyClosed.delete(peerId);
    return track(connection);
  })();
  pending.set(peerId, result);
  try {
    return await result;
  } finally {
    pending.delete(peerId);
  }
}
async function send(peerId, payload, hint) {
  if (!endpoint || closing) throw new Error('Transport unavailable');
  if (outbound >= 24) throw new Error('Send queue full');
  const bytes = packetBytes(payload);
  outbound++;
  try {
    const connection = await connect(peerId, hint);
    await withDeadline(
      (async () => {
        const stream = await connection.openBi();
        await stream.send.writeAll(bytes);
        await stream.send.finish();
        const receipt = await stream.recv.readToEnd(1);
        if (receipt.length !== 1 || receipt[0] !== 1) throw new Error('Missing receipt');
      })(),
      MSG_TIMEOUT,
      () => drop(connection)
    );
    const path = connection.paths().find((p) => p.isSelected);
    return {
      path: path?.isIp ? 'direct' : path?.isRelay ? 'relay' : 'unknown',
      rttMs: path?.rttMs ?? null,
      bytes: bytes.length,
      lostPackets: path?.stats.lostPackets ?? null,
    };
  } finally {
    outbound--;
  }
}
async function start(key, input) {
  if (initializing || endpoint || closing) throw new Error('Endpoint already started');
  initializing = true;
  const seed = Buffer.from(key, 'base64');
  if (seed.length !== 32) throw new Error('Invalid secret key');
  options = config(input);
  if (options.dnsZone) srv = new SrvDiscovery(options.dnsZone);
  const builder = Endpoint.builder();
  if (options.discovery && options.relayMode !== 'disabled') builder.applyN0();
  else builder.applyMinimal();
  const mode =
    options.relayMode === 'disabled'
      ? RelayMode.disabled()
      : options.relayMode === 'default'
        ? RelayMode.defaultMode()
        : RelayMode.customFromUrls(options.relayMode);
  for (const url of mode.relayMap().urls()) allowedRelays.add(new URL(url).href);
  builder.relayMode(mode);
  try {
    builder.secretKey(seed);
  } finally {
    seed.fill(0);
  }
  builder.alpns([ALPN]);
  endpoint = await builder.bind();
  if (closing) {
    await endpoint.close();
    throw new Error('Endpoint closing');
  }
  const current = snapshot();
  const ipv4 = endpoint.boundSockets().find((s) => !s.startsWith('['));
  if (options.mdns && ipv4) {
    mdns = discover(
      current.id,
      Number(ipv4.split(':').pop()),
      (peerId, socket, ttl) => {
        const prev = lan.get(peerId);
        if (!prev && lan.size >= 256) return;
        lan.set(peerId, { socket, until: Date.now() + ttl });
        if (prev?.socket !== socket) event('discovered', { peerId });
      },
      (message) => event('warning', { message })
    );
  }
  timer = setInterval(snapshot, 1500);
  acceptLoop().catch(() => {
    if (!closing) shutdown();
  });
  return { id: current.id, address: current };
}
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  mdns?.close();
  srv?.close();
  media.shutdown();
  for (const connection of live) drop(connection);
  try {
    await endpoint?.close();
  } finally {
    process.exit(0);
  }
}
process.on('disconnect', shutdown);
process.on('message', async (request) => {
  const { seq, method } = request;
  if (!Number.isSafeInteger(seq)) return;
  try {
    let value;
    if (method === 'start') value = await start(request.key, request.options);
    else if (method === 'send') value = await send(request.peerId, request.payload, request.address);
    else if (method === 'openMediaBridge') {
      if (!endpoint || closing) throw Error('Transport unavailable');
      value = await media.open(request.peerId, request.round, request.address);
    } else if (method === 'closeMediaBridge') {
      media.close(request.peerId, request.round);
      value = true;
    } else if (method === 'mediaBridgeStatus') value = media.status(request.peerId, request.round);
    else if (method === 'close') {
      await shutdown();
      return;
    } else throw new Error('Unknown request');
    await notify({ seq, value });
  } catch (error) {
    // Native errors may carry private routing metadata. Return only the actionable category.
    const reason =
      method === 'start' ? 'Endpoint initialization failed' : 'Peer unavailable or packet rejected';
    await notify({ seq, error: reason }).catch(() => {});
  }
});
