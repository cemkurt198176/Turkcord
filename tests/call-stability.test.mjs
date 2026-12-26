import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

const self = 'a'.repeat(64),
  peer = 'b'.repeat(64),
  third = 'c'.repeat(64);
const scope = 'server/example/voice';

// Keep the real renderer provider and runtime. Only the OS bridge, browser
// timers and WebRTC implementation are replaced for deterministic time travel.
function browser(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 10000000 });
  globalThis.window ??= Object.assign(new EventTarget(), { desktop: {} });
  globalThis.document ??= new EventTarget();
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  return storage;
}
async function fixture(t, { group = false, ring = true, people = [] } = {}) {
  browser(t);
  const { createEmbeddedMedia } = await import('../app/embedded-media.js');
  const runtime = await import('../app/peer-runtime.js');
  const { localCall, voiceParticipants } = runtime;
  const room = {
    type: group ? 'group' : 'voice',
    local: group ? 'dm/group' : scope,
    accepted: true,
    until: Number.MAX_SAFE_INTEGER,
    owner: self,
    rev: 1,
    members: [[self, 63], [peer, 63], ...(group ? [[third, 63]] : [])],
  };
  const status = { id: self, contacts: [], people, rooms: [room] };
  const sent = [],
    connections = [];
  globalThis.RTCPeerConnection = class {
    constructor() {
      this.connectionState = 'new';
      connections.push(this);
    }
    addTransceiver() {}
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' };
    }
    async setLocalDescription(description) {
      this.localDescription = { toJSON: () => description };
    }
    connect() {
      this.connectionState = 'connected';
      this.onconnectionstatechange();
    }
    close() {
      this.connectionState = 'closed';
    }
  };
  const media = createEmbeddedMedia({
    getStatus: () => status,
    run: async (op, arg) => {
      if (op === 'preferences') return {};
      if (op === 'signal') sent.push(arg);
    },
  });
  t.after(() => {
    localCall(null);
    media.close();
  });
  localCall(room.local, {}, null, false, false, ring);
  const session = randomUUID(),
    started = Date.now();
  const ack = sent.find((p) => p.id === peer && p.data.kind === 'call').data.session;
  const heartbeat = (sequence, fields = {}) =>
    media.receive({
      id: peer,
      scope: room.local,
      data: { kind: 'call', session, started, sequence, ack, ...fields },
    });
  heartbeat(1);
  await flush();
  assert.equal(connections.length, 1);
  connections[0].connect();
  return {
    media,
    runtime,
    session,
    ack,
    room,
    status,
    sent,
    connections,
    heartbeat,
    participants: () => voiceParticipants(room.local),
  };
}

test('screen subscriptions require an explicit choice per peer and share', async (t) => {
  const f = await fixture(t);
  const { peerScreenWatching, setPeerScreenWatching } = f.runtime;
  const pulse = () => f.sent.findLast((p) => p.id === peer && p.data.kind === 'call').data;
  assert.equal(pulse().watchScreen, false);
  assert.equal(pulse().watchSession, null);
  assert.equal(peerScreenWatching(peer), false);
  setPeerScreenWatching(peer, true);
  assert.equal(peerScreenWatching(peer), false);
  const share = { presence: { camera: true, screen: true }, screenSession: randomUUID() };
  f.heartbeat(2, share);
  const [presenter] = f.participants();
  assert.equal(presenter.screen, true);
  assert.equal(presenter.watching, false);
  assert.equal(presenter.video.has('screen'), false);
  setPeerScreenWatching(peer, true);
  assert.equal(pulse().watchScreen, true);
  assert.equal(pulse().watchSession, share.screenSession);
  assert.equal(f.participants()[0].watching, true);
  // An old, out-of-order stop and a heartbeat with no media fields are not stops.
  f.heartbeat(1, { presence: { screen: false } });
  f.heartbeat(3);
  assert.equal(f.participants()[0].watching, true);
  assert.equal(f.participants()[0].screen, true);
  // Even if a stop heartbeat never arrived the session ID must invalidate consent.
  f.heartbeat(4, { ...share, screenSession: randomUUID() });
  assert.equal(f.participants()[0].watching, false);
  setPeerScreenWatching(peer, true);
  f.heartbeat(5, { presence: { screen: false } });
  assert.equal(f.participants()[0].screen, false);
  assert.equal(peerScreenWatching(peer), false);
  f.heartbeat(6, { presence: { screen: true } });
  setPeerScreenWatching(peer, true);
  await flush();
  assert.equal(pulse().watchScreen, true);
  assert.equal(pulse().watchSession, null);
  assert.equal(f.connections.length, 1);
  f.media.receive({ id: peer, scope, data: { kind: 'call', leave: f.session } });
  assert.equal(peerScreenWatching(peer), false);
  assert.deepEqual(f.participants(), []);
});

test('a group viewer chooses specific presenters, including older senders, and rapid toggles settle', async (t) => {
  const people = [{ id: peer, actor: 'first' }, { id: third, actor: 'second' }];
  const f = await fixture(t, { group: true, ring: false, people });
  const { peerScreenWatching, setPeerScreenWatching, localCall } = f.runtime;
  const latest = (id) => f.sent.findLast((p) => p.id === id && p.data.kind === 'call').data;
  f.heartbeat(2, { presence: { screen: true }, watchScreen: true });
  f.media.receive({
    id: third,
    scope: f.room.local,
    data: { kind: 'call', session: randomUUID(), presence: { screen: true } },
  });
  await flush();
  assert.equal(f.participants()[0].receivesScreen, true);
  setPeerScreenWatching('first', true);
  assert.equal(latest(peer).watchScreen, true);
  assert.equal(latest(peer).watchSession, null);
  assert.equal(latest(third).watchScreen, false);
  setPeerScreenWatching('first', false);
  setPeerScreenWatching('second', true);
  await flush();
  assert.equal(latest(peer).watchScreen, false);
  assert.equal(latest(third).watchScreen, true);
  assert.equal(peerScreenWatching('first'), false);
  assert.equal(peerScreenWatching('second'), true);
  localCall(null);
  assert.equal(peerScreenWatching('second'), false);
});

test('only screen and system lanes await opt-in, reset on restart and ignore late requests', async (t) => {
  const f = await fixture(t);
  const { localCall, setPeerScreenWatching } = f.runtime;
  const { PeerNetwork } = await import('../peer-network.cjs');
  const pulse = () => f.sent.findLast((p) => p.id === peer && p.data.kind === 'call').data;
  const pc = f.connections[0],
    players = [];
  globalThis.MediaStream = class {
    constructor(tracks) {
      this.tracks = tracks;
    }
    getVideoTracks() {
      return this.tracks.filter((track) => track.kind === 'video');
    }
  };
  globalThis.Audio = class {
    paused = true;
    constructor() {
      players.push(this);
    }
    async play() {
      this.paused = false;
    }
    pause() {
      this.paused = true;
    }
  };
  t.after(() => {
    delete globalThis.MediaStream;
    delete globalThis.Audio;
  });
  const lanes = ['voice', 'camera', 'screen', 'system'];
  const transceivers = lanes.map((lane) => ({
    receiver: {
      track: Object.assign(new EventTarget(), {
        kind: ['voice', 'system'].includes(lane) ? 'audio' : 'video',
        muted: false,
        readyState: 'live',
        enabled: true,
      }),
    },
    sender: {
      track: null,
      async replaceTrack(track) {
        this.track = track;
      },
      getParameters() {
        return {};
      },
    },
  }));
  pc.getTransceivers = () => transceivers;
  pc.setRemoteDescription = async () => {};
  const offer = f.sent.find((p) => p.data.kind === 'offer').data;
  f.media.receive({
    id: peer,
    scope,
    data: {
      kind: 'offer',
      from: f.session,
      to: f.ack,
      round: offer.round,
      packet: { description: { type: 'answer', sdp: 'v=0' } },
    },
  });
  await flush();
  const tracks = Object.fromEntries(lanes.map((lane) => [lane, Object.assign(new EventTarget(), { lane })]));
  localCall(scope, tracks);
  await flush();
  const mine = pulse().screenSession;
  assert.ok(mine);
  assert.ok(PeerNetwork.prototype.validSignal(pulse()));
  const sending = () => transceivers.map((tr) => tr.sender.track?.lane || null);
  const receiving = () => transceivers.map((tr) => tr.receiver.track.enabled);
  assert.deepEqual(sending(), ['voice', 'camera', null, null]);
  assert.deepEqual(receiving(), [true, true, false, false]);
  assert.equal(players[0].paused, false);
  assert.equal(players[1].paused, true);
  const theirs = { presence: { screen: true, camera: true }, screenSession: randomUUID() };
  const requested = { ...theirs, watchScreen: true, watchSession: mine };
  f.heartbeat(2, requested);
  await flush();
  assert.deepEqual(sending(), lanes);
  assert.equal(f.participants()[0].video.has('camera'), true);
  assert.equal(f.participants()[0].video.has('screen'), false);
  setPeerScreenWatching(peer, true);
  await flush();
  assert.deepEqual(receiving(), [true, true, true, true]);
  assert.equal(players[1].paused, false);
  assert.equal(f.participants()[0].video.has('screen'), true);
  f.heartbeat(3, { ...requested, watchScreen: false, watchSession: null });
  await flush();
  assert.deepEqual(sending(), ['voice', 'camera', null, null]);
  assert.deepEqual(receiving(), [true, true, true, true]);
  setPeerScreenWatching(peer, false);
  assert.deepEqual(receiving(), [true, true, false, false]);
  assert.equal(players[1].paused, true);
  assert.equal(f.participants()[0].screen, true);
  assert.equal(pulse().watchScreen, false);
  f.heartbeat(4, requested);
  await flush();
  localCall(scope, { voice: tracks.voice, camera: tracks.camera });
  localCall(scope, tracks);
  await flush();
  assert.notEqual(pulse().screenSession, mine);
  f.heartbeat(5, requested);
  await flush();
  assert.deepEqual(sending(), ['voice', 'camera', null, null]);
  // An old viewer with a watch flag was accepted above. A modern viewer
  // cannot use the old shape to bypass the current share's session ID.
  f.heartbeat(6, { watchScreen: true });
  await flush();
  assert.deepEqual(sending(), ['voice', 'camera', null, null]);
  assert.equal(f.connections.length, 1);
  assert.equal(pc.connectionState, 'connected');
});

test('adding a member or editing text permissions keeps both voice and the original media link', async (t) => {
  const f = await fixture(t);
  f.room.rev++;
  f.room.members.push([third, 63]);
  f.media.update();
  assert.equal(f.connections[0].connectionState, 'connected');
  assert.equal(f.participants()[0].connected, true);
  f.room.rev++;
  f.room.members[1][1] &= ~1;
  f.heartbeat(2);
  await flush();
  assert.equal(f.connections.length, 1);
  assert.equal(f.connections[0].connectionState, 'connected');
  f.room.rev++;
  f.room.members[1][1] &= ~16;
  f.media.update();
  assert.equal(f.connections[0].connectionState, 'closed');
  assert.deepEqual(f.participants(), []);
});

test('healthy media survives a signaling route change but stale presence expires', async (t) => {
  const f = await fixture(t);
  f.status.people = [{ id: peer, route: { path: 'https-relay' } }];
  t.mock.timers.tick(18000);
  f.status.people[0].route.path = 'direct';
  t.mock.timers.tick(11000);
  assert.equal(f.connections[0].connectionState, 'connected');
  assert.equal(f.participants()[0].connected, true);
  f.heartbeat(2);
  t.mock.timers.tick(60000);
  assert.equal(f.connections[0].connectionState, 'closed');
  assert.deepEqual(f.participants(), []);
});

test('regular heartbeats keep one call past thirty minutes and a block still ends it immediately', async (t) => {
  const f = await fixture(t);
  for (let i = 2; i <= 96; i++) {
    t.mock.timers.tick(20000);
    f.heartbeat(i);
    await flush();
  }
  assert.equal(f.connections.length, 1);
  assert.equal(f.connections[0].connectionState, 'connected');
  f.status.contacts = [{ id: peer, state: 'blocked' }];
  f.media.update();
  assert.equal(f.connections[0].connectionState, 'closed');
});

test('starting a group call rings each eligible participant once', async (t) => {
  const f = await fixture(t, { group: true });
  f.media.update();
  f.heartbeat(2);
  assert.deepEqual(
    f.sent.filter((p) => p.data.kind === 'ring').map((p) => p.id),
    [peer, third]
  );
});

test('accepting a group ring does not initiate a second wave of invitations', async (t) => {
  const f = await fixture(t, { group: true, ring: false });
  assert.equal(
    f.sent.some((p) => p.data.kind === 'ring'),
    false
  );
});

test('only successfully published groups appear in the owner’s direct conversations', async (t) => {
  const storage = browser(t);
  const { LocalSocialService } = await import('../app/social-service.mjs');
  const { installEmbeddedPeers, makeGroup } = await import('../app/embedded-peers.js');
  const service = new LocalSocialService(storage);
  const contacts = [peer, third].map((id, i) => ({
    id,
    actor: 'contact' + i,
    name: 'Friend ' + i,
    state: 'friend',
    scope: 'dm/n1.' + id,
  }));
  const status = { id: self, contacts, rooms: [], people: [] };
  let success = false;
  window.desktop.peer = {
    on() {},
    async run(op, arg) {
      if (op === 'status') return status;
      if (op === 'publishRoom') {
        if (!success) throw Error('Storage unavailable');
        status.rooms.push({
          ...arg,
          id: randomUUID(),
          local: 'dm/' + arg.source,
          owner: self,
          accepted: true,
        });
        return status;
      }
    },
  };
  await installEmbeddedPeers(service);
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'));
    delete window.desktop.peer;
  });
  const members = contacts.map((c) => c.actor);
  await assert.rejects(makeGroup(members, 'Club'), /Storage unavailable/);
  assert.equal(service.stored().conversations.filter((c) => c.group).length, 0);
  assert.deepEqual(Object.keys(service.stored().outboundControls || {}), []);
  success = true;
  await assert.rejects(makeGroup([members[0], 'missing'], 'Club'));
  const id = await makeGroup(members, 'Club');
  assert.deepEqual(
    service
      .stored()
      .conversations.filter((c) => c.group)
      .map((c) => [c.id, c.name, c.people]),
    [[id, 'Club', members]]
  );
  assert.deepEqual(Object.keys(service.stored().outboundControls || {}), []);
});
