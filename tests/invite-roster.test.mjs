import { projectSpaceAccess } from '../app/space-governance.js';
import { t as translate } from '../app/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  eligibleInviteSpaces,
  inviteRoster,
  currentInviteGrant,
  incomingInvitations,
  matchesInvite,
} from '../app/invite-roster.mjs';

const contact = (actor) => ({ actor, id: 'key-' + actor, state: 'friend', name: actor, online: false });
const space = () => ({ members: ['me'], channels: [{ id: 'general' }], roles: [] });
function fixture() {
  const snapshot = {
    id: 'key-self',
    actor: 'self',
    contacts: ['ada', 'bora', 'can'].map(contact),
    rooms: [],
  };
  const state = { people: {}, relations: {}, serverInfo: { a: space(), b: space() } };
  for (const { id, actor } of snapshot.contacts) {
    state.people[actor] = { id: actor, endpoint: id };
    state.relations[actor] = 'friend';
  }
  const peers = () => inviteRoster(state, snapshot, 'a').contacts.map((peer) => peer.actor);
  const servers = () => eligibleInviteSpaces(state, snapshot, [{ id: 'a' }, { id: 'b' }], 'ada', 'key-ada');
  const grant = (patch = {}) => ({
    source: 'a',
    id: 'signed-a',
    owner: snapshot.id,
    type: 'text',
    until: Date.now() + 60000,
    members: [
      [snapshot.id, 63],
      ['key-ada', 0],
    ],
    ...patch,
  });
  return { state, snapshot, local: state.serverInfo.a, peers, servers, grant };
}

test('space and friend pickers exclude local actors, endpoint aliases, pending grants and members in any channel', () => {
  const { state, snapshot, local, peers, servers, grant } = fixture();
  assert.deepEqual(peers(), ['ada', 'bora', 'can']);
  state.people.alias = { endpoint: 'key-bora' };
  local.members.push('can', 'alias');
  assert.deepEqual(peers(), ['ada']);
  snapshot.rooms.push(grant({ members: [] }), grant({ type: 'voice' }));
  assert.deepEqual(peers(), []);
  assert.deepEqual(servers(), [{ id: 'b' }]);
  snapshot.rooms[1].responses = [{ peer: 'key-ada', state: 'joined' }];
  assert.deepEqual(peers(), []);
  assert.deepEqual(servers(), [{ id: 'b' }]);
  snapshot.rooms = [];
  local.members.push('ada');
  assert.deepEqual(peers(), []);
  assert.deepEqual(servers(), [{ id: 'b' }]);
});

test('room identity includes the owner and source and ignores group chats or expired grants', () => {
  const { snapshot, peers, grant } = fixture();
  snapshot.rooms.push(
    grant({ owner: 'other' }),
    grant({ source: 'b' }),
    grant({ type: 'group' }),
    grant({ until: 1 })
  );
  assert.deepEqual(peers(), ['ada', 'bora', 'can']);
});

test('ignore self, blocked, unconfirmed, banned, duplicate and mismatched contacts, keeping offline friends', () => {
  const { snapshot, local, state, peers, servers } = fixture();
  snapshot.contacts.push(contact('self'), contact('ada'), { ...contact('guest'), state: 'incoming' });
  local.bans = ['bora'];
  state.relations.can = 'blocked';
  assert.deepEqual(peers(), ['ada']);
  state.people.ada.endpoint = 'other';
  assert.deepEqual(peers(), []);
  assert.deepEqual(servers(), []);
});

test('the fresh roster rejects paused, deleted, inaccessible, granted, and foreign spaces', () => {
  for (const patch of [
    { invitesPaused: true },
    { joinedByGrant: true },
    { owner: 'other' },
    { channels: [] },
    { channels: [{ id: 'private', private: true }] },
    { everyone: { view: false } },
  ]) {
    const { local, peers, servers } = fixture();
    Object.assign(local, patch);
    assert.deepEqual(peers(), []);
    assert.deepEqual(servers(), [{ id: 'b' }]);
  }
  const { state, snapshot, peers } = fixture();
  delete state.serverInfo.a;
  assert.deepEqual(peers(), []);
  assert.deepEqual(inviteRoster(state, null, 'b').contacts, []);
  snapshot.retired = true;
  assert.deepEqual(inviteRoster(state, snapshot, 'b').contacts, []);
});

test('retry only uses a live personal grant for the original friend, before their response', () => {
  const { state, snapshot, local, grant } = fixture();
  const current = () => currentInviteGrant(state, snapshot, 'a', 'ada', 'key-ada');
  assert.equal(current(), undefined);
  local.members.push('ada');
  snapshot.rooms.push(grant());
  assert.equal(current().id, 'signed-a');
  state.relations.ada = 'blocked';
  assert.equal(current(), undefined);
  state.relations.ada = 'friend';
  local.everyone = { view: false };
  assert.equal(current(), undefined);
  delete local.everyone;
  local.invitesPaused = true;
  assert.equal(current(), undefined);
  local.invitesPaused = false;
  snapshot.rooms[0].responses = [{ peer: 'key-ada', state: 'joined' }];
  assert.equal(current(), undefined);
  snapshot.rooms = [grant({ until: 1 })];
  assert.equal(current(), undefined);
});

test('search handles Turkish casing, usernames, whitespace and empty terms', () => {
  const person = { name: 'İpek Işık', username: 'ipek_01' };
  assert.ok(matchesInvite(person, '  ipek  '));
  assert.ok(matchesInvite(person, 'IŞIK'));
  assert.ok(matchesInvite(person, '@IPEK_01'));
  assert.ok(matchesInvite(person, ''));
  assert.ok(!matchesInvite(person, 'ayşe'));
});

test('incoming invitations are deduplicated and omit spaces joined through any channel', () => {
  const { snapshot, grant } = fixture();
  const pending = grant({ owner: 'other' });
  const previous = { ...pending, id: 'left', choice: 'left' };
  snapshot.rooms = [
    grant(),
    pending,
    previous,
    { ...pending, type: 'voice' },
    { ...pending, id: 'expired', until: 1 },
    { ...pending, id: 'revoked', members: [] },
  ];
  assert.deepEqual(
    incomingInvitations(snapshot).map((invite) => invite.id),
    [pending.id]
  );
  assert.deepEqual(incomingInvitations(snapshot, true), [previous]);
  snapshot.rooms.push({ ...pending, accepted: true });
  assert.deepEqual(incomingInvitations(snapshot), []);
});

test('queued peer writes recheck eligibility and only commit membership after a successful grant', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  globalThis.document = new EventTarget();
  globalThis.window = Object.assign(new EventTarget(), { desktop: {} });
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'));
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.localStorage;
  });
  const { LocalSocialService } = await import('../app/social-service.mjs');
  const { installEmbeddedPeers, publishSpace } = await import('../app/embedded-peers.js');
  const service = new LocalSocialService(storage);
  const { snapshot } = fixture();
  snapshot.people = [];
  let published = 0;
  let fail = true;
  window.desktop.peer = {
    on() {},
    async run(operation, params) {
      if (operation === 'publishRoom') {
        if (fail) throw Error('Publish failed');
        published++;
        snapshot.rooms = [
          {
            ...params,
            owner: snapshot.id,
            id: 'signed-a',
            accepted: true,
            until: Date.now() + 60000,
          },
        ];
      }
      return structuredClone(snapshot);
    },
  };
  await installEmbeddedPeers(service);
  storage.setItem('turkcord.v1.servers', JSON.stringify([{ id: 'a', name: 'Sohbet' }]));
  service.change((s) => (s.serverInfo.a = space()));
  await assert.rejects(publishSpace('a', ['ada']), /Publish failed/);
  assert.deepEqual(service.stored().serverInfo.a.members, ['me']);
  fail = false;
  const first = publishSpace('a', ['ada']);
  const duplicate = publishSpace('a', ['ada']);
  await first;
  await assert.rejects(duplicate, { message: translate('Bu arkadaş artık davet edilemiyor.') });
  assert.equal(published, 1);
  assert.deepEqual(service.stored().serverInfo.a.members, ['me', 'ada']);
  const paused = publishSpace('a', ['bora']);
  service.change((s) => (s.serverInfo.a.invitesPaused = true));
  await assert.rejects(paused, /duraklatıldı/);
  assert.equal(published, 1);
});

test('joined members can invite only eligible friends under the latest signed policy', () => {
  const { local, snapshot, peers } = fixture();
  local.joinedByGrant = true;
  const row = { accepted: true, owner: 'creator', id: 'a', members: [['key-bora', 0]],
    governance: { revision: 3, admins: ['creator'], joined: ['creator', snapshot.id],
      canManage: false, canInvite: true, invitePolicy: 'everyone',
      pending: [{ operation: 'invite', target: 'key-ada', status: 'queued' }] } };
  const stale = { ...row, governance: { ...row.governance, revision: 2, canInvite: false } };
  local.spaceGovernance = projectSpaceAccess([stale, row], snapshot, new Map());
  assert.deepEqual(peers(), ['can']);
  row.governance = { ...row.governance, revision: 4, canInvite: false, invitePolicy: 'admins' };
  local.spaceGovernance = projectSpaceAccess([row, stale], snapshot, new Map());
  assert.deepEqual(peers(), []);
});
