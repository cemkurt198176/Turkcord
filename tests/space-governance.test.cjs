'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os'),
  path = require('node:path');
const { PeerLedger } = require('../peer-ledger.cjs');
const { RoomStore, roomId } = require('../peer-rooms.cjs');

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tc-governance-'));
  function node(name) {
    const n = { name };
    n.open = () => {
      n.ledger = new PeerLedger(path.join(dir, name + '-id.sqlite'), {
        name,
        protect: Buffer.from,
        unprotect: Buffer.from,
      });
      n.store = new RoomStore(path.join(dir, name + '-rooms.sqlite'), n.ledger);
      n.gov = n.store.governance;
      n.id = n.ledger.id;
    };
    n.close = () => {
      n.store.close();
      n.ledger.close();
    };
    n.open();
    return n;
  }
  const [a, b, c, d] = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(node);
  t.after(() => {
    for (const n of [a, b, c, d]) n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function friend(x, y) {
    x.ledger.request(y.ledger.friendCode());
    x.ledger.receive(y.id, y.ledger.receive(x.id, x.ledger.pending(y.id)[0]).reply);
    y.ledger.accept(x.id);
    y.ledger.receive(x.id, x.ledger.receive(y.id, y.ledger.pending(x.id)[0]).reply);
  }
  friend(a, b);
  friend(a, c);
  friend(b, d);
  const source = randomUUID(),
    id = roomId(a.id, source);
  const publish = (channel, rights, extra = {}) =>
    a.store.publish({
      source,
      channel,
      type: 'text',
      name: channel,
      title: 'Club',
      members: [
        [a.id, 63],
        [b.id, 21],
        [c.id, 19],
      ],
      inviteRights: rights,
      inviteBans: [],
      invitePaused: false,
      ...extra,
    });
  publish('public', 0);
  publish('private', null);
  for (const n of [b, c]) {
    for (const doc of a.store.queue(n.id)) n.store.receive(a.id, doc);
    n.store.accept(id);
    a.store.participation.receive(n.id, n.store.participation.queue(a.id)[0]);
  }
  function transfer(n, q) {
    const outcome = a.gov.receive(n.id, q || n.gov.queue(a.id)[0]);
    n.gov.ack(a.id, outcome);
    return outcome;
  }
  return { a, b, c, d, id, publish, transfer };
}

test('ordinary members can invite a friend into eligible channels; owner remains outside the friendship', (t) => {
  const { a, b, d, id, transfer } = fixture(t);
  const original = a.store.rows.get('server/' + id + '/private');
  const queued = b.gov.request(id, 'invite', d.id);
  assert.equal(queued.status, 'queued');
  b.close();
  b.open();
  const request = b.gov.queue(a.id)[0];
  assert.equal(request.id, queued.id);
  const ok = transfer(b);
  assert.equal(ok.status, 'applied');
  assert.deepEqual(a.gov.receive(b.id, request), ok);
  assert.equal(b.gov.sponsorships(d.id)[0].request, request.id);
  assert.ok(!a.ledger.trusted(d.id));
  assert.equal(a.store.rows.get(original.scope).signature, original.signature);
  const doc = a.store.queue(d.id)[0];
  assert.deepEqual(
    doc.policy.members.find(([who]) => who === d.id),
    [d.id, 0]
  );
  assert.throws(() => d.store.receive(a.id, doc));
  assert.throws(() => d.store.receiveSponsored(b.id, doc, { ...ok.sponsorship, generation: randomUUID() }));
  assert.equal(d.store.receiveSponsored(b.id, doc, ok.sponsorship), true);
  assert.equal(d.store.rows.get('server/' + id + '/public').accepted, false);
  assert.ok(d.gov.canUseIntroduction(id, a.id));
  d.store.accept(id);
  assert.equal(d.store.rights(d.store.rows.get('server/' + id + '/public'), d.id), 0);
  assert.ok(d.gov.hasIntroduction(id, a.id));
  d.store.leave(id);
  assert.equal(d.gov.canUseIntroduction(id, a.id), false);
  assert.throws(() => d.store.accept(id));
  assert.throws(() => d.store.receiveSponsored(b.id, doc, ok.sponsorship));
});

test('admins can delegate and relinquish roles, including the founder, with stale queued writes refused', (t) => {
  const { a, b, c, d, id, transfer, publish } = fixture(t);
  assert.throws(() => b.gov.request(id, 'promote', b.id));
  assert.equal(a.gov.request(id, 'demote', a.id).status, 'denied');
  assert.equal(a.gov.request(id, 'promote', b.id).status, 'applied');
  const observe = (n) => n.gov.observe(a.id, a.gov.snapshot(id));
  observe(b);
  assert.equal(b.gov.request(id, 'promote', c.id).status, 'queued');
  assert.equal(transfer(b).status, 'applied');
  observe(c);
  observe(b);
  const oldReq = b.gov.request(id, 'invite', d.id);
  c.gov.request(id, 'demote', a.id);
  assert.equal(transfer(c).status, 'applied');
  assert.ok(!a.gov.describe([...a.store.rows.values()][0]).canManage);
  assert.throws(() => publish('public', 0, { name: 'unauthorized edit' }));
  assert.equal(transfer(b).status, 'stale');
  assert.equal(b.gov.queue(a.id).length, 0);
  assert.ok(!a.gov.sponsorship(id, d.id), oldReq.id);
  observe(c);
  observe(b);
  b.gov.request(id, 'invitePolicy', 'admins');
  assert.equal(transfer(b).status, 'applied');
  assert.ok(!a.gov.describe([...a.store.rows.values()][0]).canInvite);
  observe(b);
  b.gov.request(id, 'demote', b.id);
  assert.equal(transfer(b).status, 'applied');
  observe(b);
  assert.throws(() => b.gov.request(id, 'invite', d.id));
  a.ledger.db.prepare('DELETE FROM space_governance WHERE room=?').run(id);
  a.close();
  a.open();
  assert.deepEqual(a.gov.snapshot(id).admins, [c.id]);
  observe(c);
  c.store.leave(id);
  a.store.participation.receive(c.id, c.store.participation.queue(a.id)[0]);
  assert.deepEqual(a.gov.snapshot(id).admins, [a.id]);
});

test('pending invites obey current pauses, bans, membership decisions and friend-generation limits', (t) => {
  const { a, b, d, id, transfer, publish } = fixture(t);
  b.gov.request(id, 'invite', d.id);
  publish('public', 0, { invitePaused: true });
  assert.equal(transfer(b).status, 'denied');
  b.gov.request(id, 'invite', d.id);
  publish('public', 0, { inviteBans: [d.id] });
  assert.equal(transfer(b).status, 'denied');
  publish('public', 0);
  b.gov.request(id, 'invite', d.id);
  b.store.leave(id);
  a.store.participation.receive(b.id, b.store.participation.queue(a.id)[0]);
  b.store.accept(id);
  a.store.participation.receive(b.id, b.store.participation.queue(a.id)[0]);
  assert.equal(transfer(b).status, 'stale');
  assert.equal(a.store.queue(d.id).length, 0);
});

test('a returning creator cannot reset governance from a stale or missing local checkpoint', (t) => {
  const { a, b, d, id, transfer, publish } = fixture(t);
  const first = a.gov.snapshot(id);
  a.gov.request(id, 'promote', b.id);
  a.gov.request(id, 'invitePolicy', 'admins');
  a.gov.request(id, 'demote', a.id);
  const current = a.gov.snapshot(id);
  const room = a.store.rows.get('server/' + id + '/public');
  for (const [db, table] of [
    [a.ledger.db, 'space_governance'],
    [a.store.db, 'space_governance_copy'],
  ]) {
    db.exec('DELETE FROM ' + table + '; DELETE FROM space_governance_floor');
  }
  a.store.db.exec('DELETE FROM rooms');
  a.ledger.db.exec('DELETE FROM authored_rooms');
  a.store.reload();
  a.store.receive(b.id, room);
  assert.ok(a.gov.held(id));
  assert.throws(() => a.gov.observe(d.id, current));
  assert.equal(a.gov.observe(b.id, first), true);
  assert.equal(a.gov.observe(b.id, current), true);
  assert.equal(a.gov.observe(b.id, first), false);
  assert.equal(a.gov.knownRevision(id), current.revision);
  assert.throws(() => publish('public', 0, { confirmRecovery: true, members: [[a.id, 63]] }));
  a.store.db
    .prepare('INSERT OR REPLACE INTO space_governance_copy VALUES(?,?)')
    .run(id, JSON.stringify(first));
  a.close();
  a.open();
  assert.ok(a.gov.held(id));
  assert.throws(() => a.gov.request(id, 'invite', d.id));
  a.store.db
    .prepare('INSERT OR REPLACE INTO space_governance_copy VALUES(?,?)')
    .run(id, JSON.stringify(current));
  a.close();
  a.open();
  assert.equal(a.gov.held(id), false);
  assert.deepEqual(a.gov.snapshot(id).admins, [b.id]);
  assert.equal(a.gov.snapshot(id).invitePolicy, 'admins');
});

test('missing participation cache cannot quietly restore creator privileges', (t) => {
  const { a, b, c, id } = fixture(t);
  a.gov.request(id, 'promote', b.id);
  a.gov.request(id, 'demote', a.id);
  a.store.db.exec('DELETE FROM participation');
  a.gov.refreshMembers(id);
  assert.deepEqual(a.gov.snapshot(id).admins, [b.id]);
  assert.ok(a.gov.snapshot(id).joined.includes(c.id));
  assert.throws(() => a.gov.request(id, 'promote', a.id));
});
