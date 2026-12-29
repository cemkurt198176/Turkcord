'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PeerLedger } = require('../peer-ledger.cjs');
const { PeerNetwork } = require('../peer-network.cjs');
const { RoomStore, roomId } = require('../peer-rooms.cjs');
const { HistoryStore } = require('../sync-store.cjs');
const { actor, directScope } = require('../peer-contract.cjs');
const { spaceLink } = require('../app/peer-links.mjs');

function node(t, name) {
  const ledger = new PeerLedger(':memory:', { name, protect: Buffer.from, unprotect: Buffer.from });
  const history = new HistoryStore(':memory:', actor(ledger.id), ledger.signingKey());
  const rooms = new RoomStore(':memory:', ledger, history);
  const network = Object.assign(Object.create(PeerNetwork.prototype), {
    ledger,
    history,
    rooms,
    closed: false,
    retry: new Map(),
    busy: new Set(),
    wakePending: new Set(),
    kick() {},
    emitUpdate() {},
    pruneMediaCalls() {},
    status() {
      return {};
    },
  });
  t.after(() => {
    rooms.close();
    history.close();
    ledger.close();
  });
  return network;
}
function deliver(from, to) {
  for (const frame of from.ledger.pending(to.ledger.id)) {
    const result = to.ledger.receive(from.ledger.id, frame);
    if (result.reply) from.ledger.receive(to.ledger.id, result.reply);
  }
}
function connect(a, b) {
  a.ledger.request(b.ledger.friendCode());
  deliver(a, b);
  b.ledger.accept(a.ledger.id);
  deliver(b, a);
}

test('a reconnect repairs an acknowledged friendship on either side before direct history access', async (t) => {
  for (const restoreRequester of [true, false]) {
    const a = node(t, 'Ada'), b = node(t, 'Kemal');
    a.ledger.request(b.ledger.friendCode());
    deliver(a, b);
    const [restored, intact] = restoreRequester ? [a, b] : [b, a];
    const before = restored.ledger.contact(intact.ledger.id);
    b.ledger.accept(a.ledger.id);
    deliver(b, a);
    // Restore precisely the pending peer's pre-accept snapshot. Both delivery queues are empty.
    restored.ledger.saveContact(before.id, before.name, before.state, before.generation, before.remote_seq);
    restored.ledger.db.prepare("DELETE FROM controls WHERE peer=? AND json_extract(frame,'$.kind')='accept'").run(before.id);
    assert.deepEqual(restored.common(before.id), []);
    assert.deepEqual(intact.ledger.targets(), []);
    const scope = directScope(a.ledger.id, b.ledger.id);
    intact.history.write(scope, 'create', null, { text: 'Message while disconnected' }, randomUUID());
    const packets = [];
    for (const [source, target] of [[intact, restored], [restored, intact]]) {
      source.settings = source.ledger.db;
      source.settings.exec('CREATE TABLE receipts(peer,scope,origin,seq,PRIMARY KEY(peer,scope,origin))');
      Object.assign(source, {
        profile: { name: source.ledger.name }, presence: 'online', position: new Map(), rate: new Map(),
        seen: new Map(), get: () => null, canShowProfile: () => false, mail: { async pump() {} },
        async send(id, kind, body) {
          assert.equal(id, target.ledger.id);
          packets.push(kind);
          // This fixture connects the application handlers after authenticated decryption.
          await target.receivePacket(source.ledger.id, { v: 1, kind, body });
        },
      });
    }
    await intact.pump(restored.ledger.id);
    assert.deepEqual(packets, ['hello', 'friend-sync', 'friend-sync', 'want', 'history', 'receipt']);
    assert.equal(restored.ledger.generation(before.id), before.generation);
    assert.equal(restored.common(before.id)[0].scope, scope);
    assert.deepEqual(restored.history.project(scope).map(row => row.text), ['Message while disconnected']);
    packets.length = 0;
    await intact.pump(restored.ledger.id);
    assert.deepEqual(packets, ['hello', 'receipt']);
  }
});

test('room edits, friend requests and messages wake only affected peers', async (t) => {
  const a = node(t, 'Owner'),
    b = node(t, 'Guest'),
    c = node(t, 'Other'),
    d = node(t, 'New');
  connect(a, b);
  connect(a, c);
  const guest = b.ledger.id,
    other = c.ledger.id,
    request = d.ledger.id;
  a.settings = a.ledger.db;
  a.settings.exec('CREATE TABLE options (k TEXT PRIMARY KEY,v TEXT NOT NULL)');
  // Keep the scheduler local. The pending marker prevents a real network tick.
  delete a.kick;
  Object.assign(a, { busy: new Set([guest, other, request]), wakePending: new Set(), tickTimer: true });
  const reset = () => {
    a.wakePending.clear();
    for (const id of a.busy) a.retry.set(id, { next: Date.now() + 60000 });
  };
  const room = {
    source: randomUUID(),
    channel: 'voice',
    type: 'voice',
    name: 'Voice',
    title: 'Club',
    members: [
      [a.ledger.id, 63],
      [guest, 63],
    ],
  };
  reset();
  await a.command('publishRoom', room);
  assert.deepEqual([...a.wakePending], [guest]);
  assert.equal(a.retry.has(other), true);
  const [invitation] = a.rooms.queue(guest);
  b.rooms.receive(a.ledger.id, invitation);
  const id = roomId(a.ledger.id, room.source);
  b.retry.set(other, { next: Date.now() + 60000 });
  await b.command('joinRoom', id);
  assert.equal(b.retry.has(other), true);
  await b.command('leaveRoom', id);
  assert.equal(b.retry.has(other), true);
  reset();
  await a.command('publishRoom', room);
  assert.equal(a.wakePending.size, 0, 'publishing unchanged permissions is a no-op');
  await a.command('request', { code: d.ledger.friendCode() });
  assert.deepEqual([...a.wakePending], [request]);
  reset();
  const scope = directScope(a.ledger.id, guest);
  a.journal('write', [scope, 'create', null, { text: 'Hello' }], a.scopeInfo(scope));
  assert.deepEqual([...a.wakePending], [guest]);
  assert.equal(a.retry.has(other), true);
  reset();
  await a.command('publishRoom', { ...room, members: [[a.ledger.id, 63]] });
  assert.deepEqual([...a.wakePending], [guest], 'removed members still receive revocations');
});

test('a named request keeps the recipient label until one acceptance makes both peers friends', async (t) => {
  const a = node(t, 'Sender'),
    b = node(t, 'Recipient');
  a.settings = a.ledger.db;
  a.settings.exec('CREATE TABLE options (k TEXT PRIMARY KEY,v TEXT NOT NULL)');
  const recipientLabel = 'Directory display name';
  await a.command('request', { code: b.ledger.friendCode(), recipientLabel });
  assert.equal(a.ledger.contact(b.ledger.id).name, recipientLabel);
  deliver(a, b);
  await b.command('accept', a.ledger.id);
  assert.equal(a.ledger.contact(b.ledger.id).state, 'outgoing');
  assert.equal(b.ledger.contact(a.ledger.id).state, 'friend');
  deliver(b, a);
  assert.equal(a.ledger.contact(b.ledger.id).state, 'friend');
  assert.equal(a.ledger.contact(b.ledger.id).name, 'Recipient');
  assert.equal(a.ledger.pending(b.ledger.id).length, 0);
  assert.equal(b.ledger.pending(a.ledger.id).length, 0);
});

test('username search takes identity from the directory even if a local display profile claims the same handle', async (t) => {
  const a = node(t, 'Sender'),
    owner = node(t, 'Owner'),
    other = node(t, 'Other');
  a.status = () => ({
    contacts: [],
    people: [{ id: other.ledger.id, profile: { username: 'handle', name: 'Copied name' }, online: true }],
  });
  a.coordination = {
    cacheHint() {},
    async search() {
      return [{ id: owner.ledger.id, name: 'Owner', username: 'handle', code: '0123456789AB' }];
    },
  };
  const results = await a.findPeers('@HANDLE');
  assert.deepEqual(
    results.map((record) => record.id),
    [owner.ledger.id]
  );
  a.coordination.search = async () => [];
  assert.deepEqual(await a.findPeers('handle'), []);
  a.coordination.search = async () => {
    throw Error('unavailable');
  };
  await assert.rejects(a.findPeers('handle'), /unavailable/);
});

test('a pending friend request exposes only its signed invitation and note, persisting the card after acceptance', (t) => {
  const a = node(t, 'Ada'),
    b = node(t, 'Bora'),
    c = node(t, 'Can');
  const note = 'Birlikte konuşalım!';
  a.ledger.request(b.ledger.friendCode(), undefined, note);
  const [frame] = a.ledger.pending(b.ledger.id);
  assert.equal(frame.note, note);
  assert.throws(() => b.ledger.receive(a.ledger.id, { ...frame, note: 'forged' }), /imzası/);
  assert.throws(() => c.ledger.receive(a.ledger.id, frame));
  assert.deepEqual(a.ledger.requestCard(b.ledger.id), { id: frame.id, at: frame.at, outgoing: true, note });
  deliver(a, b);
  assert.equal(b.ledger.contact(a.ledger.id).state, 'incoming');
  assert.deepEqual(b.ledger.requestCard(a.ledger.id), { id: frame.id, at: frame.at, outgoing: false, note });
  assert.equal(a.ledger.pending(b.ledger.id).length, 0);
  assert.equal(b.ledger.receive(a.ledger.id, frame).changed, false);
  const scope = directScope(a.ledger.id, b.ledger.id);
  assert.equal(a.rights(a.scopeInfo(scope), a.ledger.id), null);
  assert.equal(b.rights(b.scopeInfo(scope), b.ledger.id), null);
  assert.throws(() =>
    a.journal('write', [scope, 'create', null, { text: 'unauthorized' }], a.scopeInfo(scope))
  );
  assert.throws(() =>
    b.journal('write', [scope, 'create', null, { text: 'unauthorized' }], b.scopeInfo(scope))
  );
  b.ledger.accept(a.ledger.id);
  deliver(b, a);
  assert.ok(a.ledger.trusted(b.ledger.id) && b.ledger.trusted(a.ledger.id));
  assert.equal(a.ledger.requestCard(b.ledger.id).note, note);
  assert.equal(b.ledger.requestCard(a.ledger.id).id, frame.id);
  assert.equal(a.rights(a.scopeInfo(scope), a.ledger.id), 63);
  assert.equal(
    b.history.project(scope).length,
    0,
    'The note is the authenticated request card, not a duplicate chat message'
  );
});

test('space invitation is a deduplicated signed DM to the selected friend and requires a current grant to join', async (t) => {
  const a = node(t, 'Owner'),
    b = node(t, 'Friend'),
    c = node(t, 'Other friend');
  connect(a, b);
  connect(a, c);
  const source = randomUUID(),
    id = roomId(a.ledger.id, source),
    recipient = b.ledger.id;
  const publish = (members) =>
    a.rooms.publish({ source, channel: 'chat', type: 'text', name: 'chat', title: 'Private space', members });
  publish([
    [a.ledger.id, 63],
    [recipient, 63],
  ]);
  const invite = await a.command('sendRoomInvite', { id, recipient });
  assert.equal(invite.link, spaceLink(id));
  assert.equal(invite.scope, directScope(a.ledger.id, recipient));
  assert.deepEqual(await a.command('sendRoomInvite', { id, recipient }), invite);
  assert.equal(a.history.project(invite.scope).length, 1);
  await assert.rejects(a.command('sendRoomInvite', { id, recipient: c.ledger.id }), /paylaşılabilir/);
  assert.equal(a.history.project(directScope(a.ledger.id, c.ledger.id)).length, 0);
  const events = a.history.batch(invite.scope, a.history.origin, 0);
  assert.equal(events.length, 1);
  const info = b.scopeInfo(invite.scope);
  assert.equal(b.allowedEvent(info, events[0]), true);
  assert.equal(b.history.apply(invite.scope, events), 1);
  assert.equal(b.history.apply(invite.scope, events), 0);
  assert.equal(b.history.project(invite.scope)[0].text, invite.link);
  await assert.rejects(b.command('joinRoom', invite.link), /henüz ulaşmadı/);
  await assert.rejects(c.command('joinRoom', invite.link), /henüz ulaşmadı/);
  for (const doc of a.rooms.queue(recipient)) b.rooms.receive(a.ledger.id, doc);
  assert.equal((await b.command('joinRoom', invite.link)).joinedRoomId, id);
  assert.equal([...b.rooms.rows.values()][0].accepted, true);
  publish([[a.ledger.id, 63]]);
  for (const doc of a.rooms.queue(recipient)) b.rooms.receive(a.ledger.id, doc);
  await assert.rejects(b.command('joinRoom', invite.link));
  assert.equal(
    b.history.project(invite.scope).length,
    1,
    'Revocation invalidates access while retaining delivered local chat history'
  );
});
