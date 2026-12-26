import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { bridgeCandidate, bridgeDescription, connectPeer } from '../app/peer-session.js';

const sdp = [
  'v=0',
  'a=group:BUNDLE 0 1 2 3',
  'a=ice-ufrag:session123',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=mid:0',
  'a=ice-ufrag:voice123',
  'a=candidate:foreign 1 udp 1000 192.0.2.1 50000 typ host',
  'a=end-of-candidates',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=mid:1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=mid:2',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=mid:3',
  'a=end-of-candidates',
].join('\r\n');
const bridgeEndpoint = { address: '192.0.2.45', port: 44001 };

class FixturePC {
  static latest;
  static earlyCandidate = false;
  constructor(options) {
    this.options = options;
    this.connectionState = 'new';
    this.transceivers = [];
    this.candidates = [];
    FixturePC.latest = this;
  }
  addTransceiver(kind, { direction }) {
    const t = { direction, sender: {}, receiver: { track: { kind } } };
    this.transceivers.push(t);
    return t;
  }
  getTransceivers() {
    return this.transceivers;
  }
  async createOffer() {
    return { type: 'offer', sdp };
  }
  async createAnswer() {
    return { type: 'answer', sdp };
  }
  async setLocalDescription(description) {
    if (FixturePC.earlyCandidate)
      this.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'early-direct' }) } });
    this.localDescription = { ...description, toJSON: () => ({ ...description }) };
  }
  async setRemoteDescription(description) {
    this.remoteDescription = { ...description };
    if (!this.transceivers.length)
      for (const kind of ['audio', 'video', 'video', 'audio'])
        this.addTransceiver(kind, { direction: 'sendrecv' });
  }
  async addIceCandidate(candidate) {
    this.candidates.push(candidate);
  }
  state(value) {
    this.connectionState = value;
    this.onconnectionstatechange?.();
  }
  close() {
    this.connectionState = 'closed';
  }
}
function fixture({ offerer = true, bridgeMode = false, delaySend, delayOpen } = {}) {
  const controller = new AbortController(),
    sent = [],
    calls = [];
  let subscriber,
    opened = 0,
    closed = 0,
    requested = 0;
  const grant = {
    scope: 'dm/test-room',
    remoteId: 'remote-id',
    purpose: 'call',
    offerer,
    bridgeMode,
    expiresAt: Date.now() + 60000,
    revoked: controller.signal,
    authorize: () => true,
    signal: {
      send: async (packet) => {
        sent.push(packet);
        calls.push('send');
        if (delaySend && packet.description) await delaySend;
      },
      subscribe(fn) {
        subscriber = fn;
        return () => {
          subscriber = null;
        };
      },
    },
    mediaBridge: {
      open: async () => {
        opened++;
        calls.push('open');
        if (delayOpen) await delayOpen;
        return bridgeEndpoint;
      },
      close: async () => {
        closed++;
        calls.push('close');
      },
      status: async () => ({ active: true }),
    },
    requestBridge: () => requested++,
  };
  return {
    grant,
    controller,
    sent,
    calls,
    deliver: (packet) => subscriber?.(packet),
    get opened() {
      return opened;
    },
    get closed() {
      return closed;
    },
    get requested() {
      return requested;
    },
  };
}
function useFixture(t) {
  const prior = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = FixturePC;
  t.after(() => {
    FixturePC.earlyCandidate = false;
    if (prior) globalThis.RTCPeerConnection = prior;
    else delete globalThis.RTCPeerConnection;
  });
}

test('fallback SDP removes all external addresses and injects the actual BUNDLE master ICE credentials', () => {
  const clean = bridgeDescription({ type: 'offer', sdp });
  assert.equal(clean.type, 'offer');
  assert.doesNotMatch(clean.sdp, /candidate:|end-of-candidates|192\.0\.2/);
  assert.match(clean.sdp, /a=ice-ufrag:voice123/);
  const candidate = bridgeCandidate(clean.sdp, bridgeEndpoint);
  assert.deepEqual(candidate, {
    candidate: 'candidate:tcbridge 1 udp 2113937151 192.0.2.45 44001 typ host generation 0 ufrag voice123',
    sdpMid: '0',
    sdpMLineIndex: 0,
    usernameFragment: 'voice123',
  });
  const second = clean.sdp
    .replace('BUNDLE 0 1 2 3', 'BUNDLE 1 0 2 3')
    .replace('a=mid:1', 'a=mid:1\r\na=ice-ufrag:other567');
  assert.equal(bridgeCandidate(second, { address: '127.0.0.1', port: 45000 }).sdpMLineIndex, 1);
  assert.equal(bridgeCandidate(second, { address: '127.0.0.1', port: 45000 }).usernameFragment, 'other567');
  for (const address of ['0.0.0.0', '224.0.0.1', '256.0.0.1', '::1', '192.0.2.45 44', '192.0.002.45'])
    assert.throws(() => bridgeCandidate(clean.sdp, { address, port: 44001 }));
  assert.throws(() => bridgeCandidate(clean.sdp, { address: '127.0.0.1', port: 0 }));
});

test('forced offer round opens the native bridge only after both SDP directions, suppressing ordinary ICE', async (t) => {
  useFixture(t);
  let releaseSend;
  const pending = new Promise((resolve) => {
    releaseSend = resolve;
  });
  const f = fixture({ bridgeMode: true, delaySend: pending }),
    link = await connectPeer(f.grant, {});
  t.after(() => link.close());
  await flush();
  const pc = FixturePC.latest;
  assert.equal(pc.options.bundlePolicy, 'max-bundle');
  assert.ok(link.bridgeMode);
  assert.equal(f.sent[0].bridgeMode, true);
  assert.doesNotMatch(f.sent[0].description.sdp, /candidate:|end-of-candidates/);
  pc.onicecandidate({ candidate: { toJSON: () => ({ candidate: 'external' }) } });
  f.deliver({ description: { type: 'answer', sdp }, bridgeMode: true, bridgeCapable: true });
  await flush();
  assert.equal(f.opened, 0);
  assert.equal(pc.candidates.length, 0);
  releaseSend();
  await flush();
  assert.equal(f.opened, 1);
  assert.deepEqual(await link.bridgeStatus(), { active: true });
  assert.deepEqual(pc.candidates, [bridgeCandidate(pc.remoteDescription.sdp, bridgeEndpoint)]);
  assert.doesNotMatch(JSON.stringify(f.sent), /192\.0\.2\.45/);
  assert.doesNotMatch(pc.remoteDescription.sdp, /candidate:|end-of-candidates/);
  f.deliver({ candidate: { candidate: 'external' } });
  await flush();
  assert.equal(pc.candidates.length, 1);
  assert.equal(f.sent.length, 1);
  link.close();
  await flush();
  assert.equal(f.closed, 1);
});

test('direct ICE is preferred and only a mutually capable unconnected session requests fallback', async (t) => {
  useFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const good = fixture(),
    direct = await connectPeer(good.grant, {});
  try {
    good.deliver({ description: { type: 'answer', sdp }, bridgeCapable: true });
    await flush();
    FixturePC.latest.state('connected');
    t.mock.timers.tick(10000);
    await flush();
    good.deliver({ bridgeRequest: true });
    await flush();
    assert.equal(good.requested, 0);
    assert.equal(good.opened, 0);
    assert.equal(await direct.bridgeStatus(), null);
  } finally {
    direct.close();
  }
  const slow = fixture(),
    link = await connectPeer(slow.grant, {});
  try {
    slow.deliver({ description: { type: 'answer', sdp }, bridgeCapable: true });
    await flush();
    t.mock.timers.tick(7999);
    assert.equal(slow.requested, 0);
    t.mock.timers.tick(1);
    assert.equal(slow.requested, 1);
    t.mock.timers.tick(16000);
    assert.equal(slow.requested, 1);
    assert.equal(slow.opened, 0); // Native socket belongs to the new negotiated round.
  } finally {
    link.close();
  }
  const legacy = fixture(),
    older = await connectPeer(legacy.grant, {});
  try {
    legacy.deliver({ description: { type: 'answer', sdp } });
    await flush();
    t.mock.timers.tick(12000);
    assert.equal(legacy.requested, 0);
  } finally {
    older.close();
  }
});

test('ordinary trickle candidates emitted during local SDP setup follow the signed description', async (t) => {
  useFixture(t);
  FixturePC.earlyCandidate = true;
  const f = fixture(),
    link = await connectPeer(f.grant, {});
  try {
    await flush();
    assert.equal(f.sent[0].description.type, 'offer');
    assert.deepEqual(f.sent[1], { candidate: { candidate: 'early-direct' } });
  } finally {
    link.close();
  }
});

test('answerer can request the fallback round, and revocation cleans a late native bridge open', async (t) => {
  useFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const direct = fixture({ offerer: false }),
    normal = await connectPeer(direct.grant, {});
  try {
    direct.deliver({ description: { type: 'offer', sdp }, bridgeCapable: true });
    await flush();
    t.mock.timers.tick(8000);
    await flush();
    assert.equal(direct.sent[0].description.type, 'answer');
    assert.deepEqual(direct.sent[1], { bridgeRequest: true });
  } finally {
    normal.close();
  }
  let releaseOpen;
  const pending = new Promise((resolve) => {
    releaseOpen = resolve;
  });
  const fallback = fixture({ offerer: false, bridgeMode: true, delayOpen: pending }),
    link = await connectPeer(fallback.grant, {});
  try {
    fallback.deliver({ description: { type: 'offer', sdp }, bridgeCapable: true, bridgeMode: true });
    await flush();
    assert.ok(fallback.sent[0].bridgeMode);
    assert.equal(fallback.opened, 1);
    const pc = FixturePC.latest;
    fallback.controller.abort();
    await flush();
    assert.ok(fallback.closed >= 1);
    releaseOpen();
    await flush();
    assert.equal(pc.candidates.length, 0);
    assert.ok(fallback.closed >= 2);
  } finally {
    link.close();
  }
});
