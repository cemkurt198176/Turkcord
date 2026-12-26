'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSocket } = require('node:dgram');
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');
const { TransportProcess } = require('../transport-process.cjs');
const {
  MediaBridges,
  identity,
  bindingRequest,
  fragment,
  parseFrame,
  localAddresses,
} = require('../native/transport/media-bridge.cjs');

const LOOPBACK = '127.0.0.1';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function stun() {
  const packet = Buffer.alloc(52);
  packet.writeUInt16BE(1, 0);
  packet.writeUInt16BE(32, 2);
  packet.writeUInt32BE(0x2112a442, 4);
  packet.writeUInt16BE(6, 20);
  packet.writeUInt16BE(4, 22);
  packet.write('A:BC', 24);
  packet.writeUInt16BE(8, 28);
  packet.writeUInt16BE(20, 30);
  return packet;
}

async function local(address = LOOPBACK) {
  const socket = createSocket('udp4');
  socket.bind(0, address);
  await once(socket, 'listening');
  return socket;
}

function endpoint(socket) {
  const messages = [];
  socket.on('message', (packet) => messages.push(packet));
  return messages;
}

async function waitFor(messages, payload) {
  for (let i = 0; i < 100; i++) {
    if (messages.some((value) => value.equals(payload))) return true;
    await delay(25);
  }
  return false;
}

test('UDP media bridge framing validates bounded lengths, rounds and bootstrap STUN', () => {
  const peer = 'a'.repeat(64),
    round = randomUUID();
  assert.throws(() => identity(peer, 'not-a-round'));
  assert.throws(() => identity('bad', round));
  assert.equal(bindingRequest(stun()), true);
  assert.equal(bindingRequest(Buffer.alloc(20)), false);
  const noIntegrity = stun();
  noIntegrity.writeUInt16BE(7, 28);
  assert.equal(bindingRequest(noIntegrity), false);
  const data = randomBytes(2500),
    { roundBytes } = identity(peer, round);
  const frames = fragment(data, roundBytes, 123, 620);
  assert.ok(frames.length > 1 && frames.every((value) => value.length <= 620));
  const parts = frames.map(parseFrame);
  assert.equal(parts[0].roundHex, round.replace(/-/g, ''));
  assert.equal(parts[0].sequence, 123);
  assert.deepEqual(Buffer.concat(parts.map((value) => value.part)), data);
  const bad = Buffer.from(frames[0]);
  bad.writeUInt16BE(33, 28);
  assert.equal(parseFrame(bad), null);
  assert.equal(fragment(randomBytes(17 * 1024), roundBytes, 123, 620), null);
  assert.deepEqual(
    localAddresses({
      'vEthernet (Default Switch)': [{ address: '192.168.3.2' }],
      'Wi-Fi': [{ address: '192.168.1.2' }],
      Ethernet: [{ address: '169.254.1.2' }],
      Loopback: [{ address: '127.0.0.1', internal: true }],
    }),
    ['192.168.1.2', '192.168.3.2', '127.0.0.1']
  );
});

test('media bridge accepts only the authenticated peer and round, and pins its local UDP caller', async () => {
  const peer = 'b'.repeat(64),
    intruder = 'c'.repeat(64),
    round = randomUUID(),
    other = randomUUID();
  const sent = [];
  const fake = (id) => ({
    remoteId: () => ({ toString: () => id }),
    maxDatagramSize: () => 620,
    datagramSendBufferSpace: () => 65536,
    closeReason: () => null,
    paths: () => [{ isSelected: true, isIp: true }],
    sendDatagram: (packet) => sent.push(packet),
  });
  const connection = fake(peer),
    manager = new MediaBridges({
      connect: async () => connection,
      route: () => connection,
      addresses: () => [LOOPBACK],
    });
  const browser = await local(),
    unrelated = await local(),
    messages = endpoint(browser);
  try {
    const bridge = await manager.open(peer, round);
    unrelated.send(Buffer.from('not STUN'), bridge.port, LOOPBACK);
    await delay(60);
    assert.equal(sent.length, 0);
    browser.send(stun(), bridge.port, LOOPBACK);
    for (let i = 0; i < 20 && !sent.length; i++) await delay(25);
    assert.ok(sent.length > 0);
    const prior = sent.length;
    unrelated.send(stun(), bridge.port, LOOPBACK);
    await delay(50);
    assert.equal(sent.length, prior);
    const data = randomBytes(2000),
      frames = fragment(data, identity(peer, round).roundBytes, 900, 620);
    for (const frame of frames) manager.receive(fake(intruder), intruder, frame);
    for (const frame of frames) manager.receive(fake(intruder), peer, frame);
    for (const frame of fragment(data, identity(peer, other).roundBytes, 900, 620))
      manager.receive(connection, peer, frame);
    await delay(80);
    assert.equal(messages.length, 0);
    for (const frame of frames.slice().reverse()) manager.receive(connection, peer, frame);
    assert.equal(await waitFor(messages, data), true);
    for (const frame of frames) manager.receive(connection, peer, frame);
    await delay(75);
    assert.equal(messages.length, 1);
    const status = manager.status(peer, round);
    assert.equal(status.path, 'direct');
    assert.equal(status.sentDatagrams, prior);
    assert.equal(status.receivedDatagrams, frames.length);
    assert.ok(status.receivedBytes > data.length);
    assert.ok(status.droppedDatagrams >= frames.length + 2);
    assert.equal(status.localBindLoopback, true);
    assert.equal(status.localSourceLoopback, true);
    assert.equal(status.localSourcePinned, true);
    assert.equal(status.localStunRequests, 2);
    assert.equal(status.sentStunRequests, 1);
    assert.equal(status.localPinRejected, 1);
    assert.equal(status.localSourceMismatch, 1);
    assert.equal(status.maxDatagramSize, 620);
    assert.equal(status.receivePath, 'direct');
    assert.throws(() => manager.status(intruder, round), /unavailable/);
    manager.close(peer, round);
    assert.equal(manager.entries.size, 0);
  } finally {
    manager.shutdown();
    browser.close();
    unrelated.close();
  }
});

test(
  'independent Iroh workers carry two-way local-interface WebRTC UDP datagrams, including fragmented packets',
  { timeout: 30000 },
  async () => {
    const options = { relayMode: 'disabled', mdns: false };
    const a = new TransportProcess(options),
      b = new TransportProcess(options),
      round = randomUUID();
    let left, right;
    try {
      const [alice, bob] = await Promise.all([a.start(randomBytes(32)), b.start(randomBytes(32))]);
      await a.send(bob.id, { probe: true }, bob.address);
      const [forAlice, forBob] = await Promise.all([
        a.openMediaBridge(bob.id, round, bob.address),
        b.openMediaBridge(alice.id, round, alice.address),
      ]);
      assert.ok(forAlice.port && forBob.port && forAlice.port !== forBob.port);
      const expected = localAddresses()[0];
      assert.equal(forAlice.address, expected);
      assert.equal(forBob.address, expected);
      left = await local(forAlice.address);
      right = await local(forBob.address);
      const gotLeft = endpoint(left),
        gotRight = endpoint(right);
      left.send(stun(), forAlice.port, forAlice.address);
      right.send(stun(), forBob.port, forBob.address);
      await delay(150);
      const toBob = randomBytes(2500),
        toAlice = randomBytes(3100);
      left.send(toBob, forAlice.port, forAlice.address);
      right.send(toAlice, forBob.port, forBob.address);
      assert.ok(await waitFor(gotRight, toBob), 'Fragmented Iroh UDP payload did not arrive at Bob');
      assert.ok(await waitFor(gotLeft, toAlice), 'Fragmented Iroh UDP payload did not arrive at Alice');
      const [statsA, statsB] = await Promise.all([
        a.mediaBridgeStatus(bob.id, round),
        b.mediaBridgeStatus(alice.id, round),
      ]);
      assert.ok(
        [statsA, statsB].every(
          (value) => value.path === 'direct' && value.sentDatagrams > 1 && value.receivedDatagrams > 1
        )
      );
      assert.ok(
        [statsA, statsB].every(
          (value) => value.localSourcePinned && value.sentStunRequests === 1 && value.remoteFramesSeen > 1
        )
      );
      assert.ok(
        [statsA, statsB].every(
          (value) =>
            value.localBindLoopback === (expected === LOOPBACK) &&
            value.localSourceLoopback === (expected === LOOPBACK)
        )
      );
      assert.ok(statsA.sentBytes > toBob.length && statsA.receivedBytes > toAlice.length);
      assert.ok(statsB.sentBytes > toAlice.length && statsB.receivedBytes > toBob.length);
      await a.closeMediaBridge(bob.id, round);
      await assert.rejects(a.mediaBridgeStatus(bob.id, round));
      const afterClose = randomBytes(2000);
      right.send(afterClose, forBob.port, forBob.address);
      await delay(150);
      assert.ok(!gotLeft.some((value) => value.equals(afterClose)));
      await b.closeMediaBridge(alice.id, round);
    } finally {
      left?.close();
      right?.close();
      await Promise.all([a.close(), b.close()]);
    }
  }
);
