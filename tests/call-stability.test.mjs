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
async function fixture(t, { group = false, ring = true } = {}) {
  browser(t);
  const { createEmbeddedMedia } = await import('../app/embedded-media.js');
  const { localCall, voiceParticipants } = await import('../app/peer-runtime.js');
  const room = {
    type: group ? 'group' : 'voice',
    local: group ? 'dm/group' : scope,
    accepted: true,
    until: Number.MAX_SAFE_INTEGER,
    owner: self,
    rev: 1,
    members: [[self, 63], [peer, 63], ...(group ? [[third, 63]] : [])],
  };
  const status = { id: self, contacts: [], people: [], rooms: [room] };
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
  const heartbeat = (sequence) =>
    media.receive({ id: peer, scope: room.local, data: { kind: 'call', session, started, sequence, ack } });
  heartbeat(1);
  await flush();
  assert.equal(connections.length, 1);
  connections[0].connect();
  return {
    media,
    room,
    status,
    sent,
    connections,
    heartbeat,
    participants: () => voiceParticipants(room.local),
  };
}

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
