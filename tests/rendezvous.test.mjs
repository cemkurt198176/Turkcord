import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalSocialService } from '../app/social-service.mjs';
import { connectSocialControl } from '../app/rendezvous.js';

function setup() {
  const values = new Map();
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const own = crypto.randomUUID(),
    peer = { peerId: crypto.randomUUID(), username: 'other', name: 'Other' };
  storage.setItem('signalhouse.v1.profile', JSON.stringify({ peerId: own }));
  const service = new LocalSocialService(storage),
    events = new EventTarget();
  let listener,
    errors = [],
    sent = [],
    time = 0,
    send = async (command) => ({ id: command.id });
  const adapter = {
    subscribeControl(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    submit(command, opts) {
      sent.push(command);
      return send(command, opts);
    },
  };
  const connection = connectSocialControl(service, adapter, {
    events,
    now: () => time,
    onError: (e) => errors.push(e.message),
  });
  return {
    service,
    connection,
    sent,
    storage,
    peer,
    own,
    errors,
    event: (event) => listener(event),
    submit: (fn) => {
      send = fn;
    },
    advance: (n) => {
      time += n;
    },
  };
}

test('retries keep one persistent dispatch ID and stop after five attempts until explicit retry', async (t) => {
  const h = setup();
  t.after(() => h.connection.close());
  h.service.request('other', 'Private note');
  h.submit(async () => {
    throw Error('offline');
  });
  for (let i = 0; i < 8; i++) {
    await h.connection.flush();
    h.advance(100_000);
  }
  assert.equal(h.sent.length, 5);
  assert.equal(new Set(h.sent.map((x) => x.id)).size, 1);
  assert.equal(h.service.read().addressRequests.other.attempts, 5);
  h.submit(async (c) => ({ id: c.id, peer: h.peer }));
  await h.connection.retry();
  assert.equal(h.sent.length, 6);
  assert.ok(h.sent.every((c) => !Object.hasOwn(c, 'note')));
  assert.equal(h.service.read().relations[h.peer.peerId], 'outgoing');
  h.event({ type: 'friend.accept', id: crypto.randomUUID(), person: h.peer.peerId, revision: 2 });
  h.event({ type: 'friend.remove', id: crypto.randomUUID(), person: h.peer.peerId, revision: 1 });
  assert.equal(h.service.read().relations[h.peer.peerId], 'friend');
});

test('queued join, roster, peer and revocation events obey persistent revisions and membership scope', async (t) => {
  const h = setup();
  t.after(() => h.connection.close());
  const space = { id: crypto.randomUUID(), name: 'Verified space', owner: h.peer.peerId };
  h.service.queueJoin('join-code');
  await h.connection.flush();
  assert.equal(h.service.read().joinRequests['join-code'].acknowledged, true);
  const grant = {
    type: 'membership',
    code: 'join-code',
    requestId: h.sent[0].id,
    revision: 5,
    space,
    channels: [{ id: 'genel', type: 'text', name: 'genel' }],
  };
  h.event({ ...grant, requestId: crypto.randomUUID() });
  assert.deepEqual(h.service.read().serverInfo, {});
  h.event(grant);
  h.event({ type: 'peer', revision: 4, peer: { ...h.peer, status: 'online' } });
  h.event({ type: 'peer', revision: 2, peer: { ...h.peer, name: 'stale' } });
  h.event({
    type: 'roster',
    spaceId: space.id,
    membershipRevision: 4,
    revision: 9,
    members: [h.peer.peerId],
  });
  assert.deepEqual(h.service.read().serverInfo[space.id].members, ['me']);
  h.event({
    type: 'roster',
    spaceId: space.id,
    membershipRevision: 5,
    revision: 1,
    members: [h.peer.peerId],
  });
  assert.deepEqual(h.service.read().serverInfo[space.id].members, ['me', h.peer.peerId]);
  assert.equal(h.service.read().people[h.peer.peerId].name, 'Other');
  h.event({ type: 'revoked', spaceId: space.id, revision: 6 });
  h.event(grant);
  assert.equal(h.service.read().serverInfo[space.id], undefined);
});

test('cancel during dispatch cannot add a peer from a late acknowledgment', async (t) => {
  const h = setup();
  t.after(() => h.connection.close());
  h.service.request('other');
  let release, started;
  const waiting = new Promise((r) => {
    started = r;
  });
  h.submit(
    (c) =>
      new Promise((r) => {
        release = () => r({ id: c.id, peer: h.peer });
        started();
      })
  );
  const run = h.connection.flush();
  await waiting;
  h.service.cancelAddress('other');
  release();
  await run;
  assert.deepEqual(h.service.read().people, {});
  h.submit(async (c) => ({ id: c.id }));
  await h.connection.flush();
  assert.equal(h.sent[1].type, 'friend.cancel');
  assert.equal(h.sent[1].target, h.sent[0].id);
});

test('space publication omits conversation data and sends only changed owner metadata', async (t) => {
  const h = setup();
  t.after(() => h.connection.close());
  const id = crypto.randomUUID();
  h.storage.setItem('signalhouse.v1.servers', JSON.stringify([{ id, name: 'Local space' }]));
  h.service.server(id);
  h.service.send('server/' + id + '/genel', { text: 'personal text' });
  await h.connection.flush();
  assert.equal(h.sent[0].type, 'space.publish');
  assert.ok(!JSON.stringify(h.sent[0]).includes('personal text'));
  assert.equal(h.sent[0].channels[0].id, 'genel');
  await h.connection.flush();
  assert.equal(h.sent.length, 1);
});
test('owner publication preserves role order, channel constraints, member overrides and revocations', async (t) => {
  const h = setup();
  t.after(() => h.connection.close());
  const s = h.service,
    id = crypto.randomUUID(),
    peer = h.peer.peerId,
    banned = crypto.randomUUID();
  h.storage.setItem('signalhouse.v1.servers', JSON.stringify([{ id, name: 'Policy' }]));
  s.server(id);
  s.change((state) => {
    const room = state.serverInfo[id];
    room.roles = [
      { id: 'viewer', name: 'View', permissions: { view: true } },
      { id: 'speaker', name: 'Speak', permissions: { send: true } },
    ];
    room.members = [peer];
    room.bans = [banned];
    room.timeouts = { [peer]: 4269468360000 };
    room.everyone = { view: false };
    room.assignments = { [peer]: ['viewer', 'speaker'] };
    Object.assign(room.channels[0], {
      private: true,
      readOnly: true,
      viewerRoles: ['viewer'],
      speakerRoles: ['speaker'],
    });
  });
  await h.connection.flush();
  const cmd = h.sent[0];
  assert.equal(cmd.historyAccess, 'current-channel-members');
  assert.equal(cmd.owner, h.own);
  assert.deepEqual(cmd.assignments[peer], ['viewer', 'speaker']);
  assert.deepEqual(
    cmd.roles.map((r) => r.id),
    ['viewer', 'speaker']
  );
  assert.deepEqual(cmd.channels[0].viewerRoles, ['viewer']);
  assert.deepEqual(cmd.channels[0].speakerRoles, ['speaker']);
  assert.equal(cmd.channels[0].private, true);
  assert.equal(cmd.channels[0].readOnly, true);
  assert.deepEqual(cmd.bans, [banned]);
  assert.equal(cmd.timeouts[peer], 4269468360000);
});
test('invalid owner policy produces a suspended publication with no channel disclosure', async (t) => {
  const h = setup();
  t.after(() => h.connection.close());
  const id = crypto.randomUUID();
  h.storage.setItem('signalhouse.v1.servers', JSON.stringify([{ id, name: 'Private' }]));
  h.service.server(id);
  h.service.change((s) => {
    s.serverInfo[id].channels[0].viewerRoles = ['missing-role'];
  });
  await h.connection.flush();
  assert.equal(h.sent[0].suspended, true);
  assert.equal(h.sent[0].channels, undefined);
});
