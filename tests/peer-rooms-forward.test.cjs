'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PeerLedger } = require('../peer-ledger.cjs');
const { RoomStore, scope, roomId } = require('../peer-rooms.cjs');
function peers(t, n) {
  const nodes = Array.from({ length: n }, (_, i) => {
    const ledger = new PeerLedger(':memory:', {
      name: 'Person ' + i,
      protect: Buffer.from,
      unprotect: Buffer.from,
    });
    return { ledger, store: new RoomStore(':memory:', ledger), id: ledger.id };
  });
  const owner = nodes[0];
  for (const p of nodes.slice(1)) {
    owner.ledger.request(p.ledger.friendCode());
    let f = owner.ledger.pending(p.id)[0];
    owner.ledger.receive(p.id, p.ledger.receive(owner.id, f).reply);
    p.ledger.accept(owner.id);
    f = p.ledger.pending(owner.id)[0];
    p.ledger.receive(owner.id, owner.ledger.receive(p.id, f).reply);
  }
  t.after(() =>
    nodes.forEach((n) => {
      n.store.close();
      n.ledger.close();
    })
  );
  return nodes;
}
function room(nodes) {
  const [owner] = nodes;
  const config = {
    source: randomUUID(),
    channel: 'text',
    type: 'text',
    name: 'private',
    title: 'Private space',
  };
  const publish = (members) => owner.store.publish({ ...config, members: members.map((p) => [p.id, 63]) });
  const join = (p) => {
    const f = owner.store.queue(p.id)[0];
    p.store.receive(owner.id, f);
    p.store.accept(roomId(owner.id, config.source));
    owner.store.ack(p.id, scope(f.policy), f.policy.rev);
  };
  return { publish, join, config };
}
test('retained member forwards original owner policy and roster-free targeted withdrawal during owner outage', (t) => {
  const [a, b, c, d] = peers(t, 4),
    { publish, join } = room([a, b, c, d]);
  publish([a, b, c, d]);
  [b, c, d].forEach(join);
  publish([a, b, c]);
  const update = a.store.queue(b.id)[0];
  assert.equal(update.forward[0].policy.revoked, d.id);
  b.store.receive(a.id, update);
  const grant = b.store.queue(c.id)[0],
    tomb = b.store.queue(d.id)[0],
    key = scope(grant.policy);
  assert.equal(grant.forward, undefined);
  assert.equal(tomb.policy.name, '');
  assert.equal(tomb.policy.title, '');
  assert.deepEqual(tomb.policy.members, []);
  assert.equal(JSON.stringify(tomb).includes(c.id), false);
  c.store.receive(b.id, grant);
  assert.equal(c.store.rights(c.store.rows.get(key), d.id), null);
  assert.throws(() => d.store.receive(c.id, tomb));
  d.store.receive(b.id, tomb);
  assert.equal(d.store.rows.get(key).accepted, false);
  assert.equal(d.store.receive(b.id, tomb), false);
  b.store.ack(d.id, key, tomb.policy.rev - 1);
  assert.ok(b.store.targets().includes(d.id));
  b.store.ack(d.id, key, tomb.policy.rev);
  assert.ok(!b.store.targets().includes(d.id));
});
test('forwarding cannot enroll uninitiated or departed clients, redirect withdrawals or alter permission bits', (t) => {
  const [a, b, c, d] = peers(t, 4),
    { publish, join, config } = room([a, b, c, d]);
  publish([a, b, c]);
  [b, c].forEach(join);
  publish([a, b, c, d]);
  const full = a.store.queue(b.id)[0];
  b.store.receive(a.id, full);
  assert.throws(() => d.store.receive(b.id, { policy: full.policy, signature: full.signature }));
  assert.deepEqual(b.store.queue(d.id), []);
  c.store.leave(roomId(a.id, config.source));
  const forwarded = b.store.queue(c.id)[0];
  assert.throws(() => c.store.receive(b.id, forwarded));
  assert.throws(() =>
    c.store.receive(a.id, {
      ...forwarded,
      policy: {
        ...forwarded.policy,
        members: [
          [a.id, 63],
          [c.id, 63],
        ],
      },
    })
  );
  publish([a, b]);
  const changed = a.store.queue(b.id)[0];
  b.store.receive(a.id, changed);
  const removed = b.store.queue(c.id)[0];
  assert.throws(() => d.store.receive(b.id, removed));
});
test('receiving an update through a peer before the owner can still convey pending withdrawal certificates', (t) => {
  const [a, b, c, d] = peers(t, 4),
    { publish, join } = room([a, b, c, d]);
  publish([a, b, c, d]);
  [b, c, d].forEach(join);
  publish([a, b, c]);
  c.store.receive(a.id, a.store.queue(c.id)[0]);
  b.store.receive(c.id, c.store.queue(b.id)[0]);
  assert.deepEqual(b.store.queue(d.id), []);
  b.store.receive(a.id, a.store.queue(b.id)[0]);
  assert.equal(b.store.queue(d.id)[0].policy.revoked, d.id);
});
test('a late recipient verifies and recovers 311 former-writer events through an active replica with the owner offline', (t) => {
  const { HistoryStore, FRAME_BUDGET } = require('../sync-store.cjs'),
    { actor } = require('../peer-contract.cjs');
  const { mkdtempSync, rmSync, realpathSync } = require('node:fs'),
    path = require('node:path'),
    os = require('node:os');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'Turkcord-room-proof-'));
  const [a, b, c, d] = peers(t, 4),
    { publish, join } = room([a, b, c, d]);
  const journals = [a, b, c, d].map((n) => new HistoryStore(':memory:', actor(n.id), n.ledger.signingKey()));
  t.after(() => {
    journals.forEach((h) => h.close());
    const safe = realpathSync(dir);
    assert.equal(path.dirname(safe), realpathSync(os.tmpdir()));
    assert.ok(path.basename(safe).startsWith('Turkcord-room-proof-'));
    rmSync(safe, { recursive: true, force: true });
  });
  const [owner, writer, holder, receiver] = journals;
  a.store.history = owner;
  c.store.history = holder;
  d.store.close();
  const file = path.join(dir, 'state.db');
  d.store = new RoomStore(file, d.ledger, receiver);
  publish([a, b, c, d]);
  [b, c, d].forEach(join);
  const channel = [...a.store.rows.keys()][0];
  const known = 311;
  for (let i = 1; i <= known; i++) writer.write(channel, 'create', null, { text: String(i) });
  let seq = 0;
  while (seq < known) {
    const rows = writer.batch(channel, writer.origin, seq);
    owner.apply(channel, rows);
    holder.apply(channel, rows);
    seq = rows.at(-1).seq;
  }
  // An authored event can be validly signed and still have no authority after revocation.
  writer.write(channel, 'create', null, { text: 'unwitnessed' });
  publish([a, c, d]);
  const update = a.store.queue(c.id)[0];
  assert.equal(update.policy.anchors.length, 1);
  assert.equal(update.policy.anchors[0][2], known);
  assert.equal(a.store.queue(b.id)[0].policy.anchors, undefined);
  c.store.receive(a.id, update);
  d.store.receive(c.id, c.store.queue(d.id)[0]); // owner takes no further part
  const get = () => d.store.rows.get(channel),
    source = c.store.rows.get(channel);
  const first = holder.batch(channel, writer.origin, 0)[0];
  assert.ok(c.store.historical(source, first));
  assert.ok(!d.store.historical(get(), first));
  let request = d.store.proofNeed(get(), [first]),
    pages = 0;
  while (request) {
    const page = c.store.proofPage(source, request);
    assert.ok(page && page.rows.length <= 32 && Buffer.byteLength(JSON.stringify(page.rows)) <= FRAME_BUDGET);
    if (!pages) {
      const changed = structuredClone(page);
      changed.rows[0].payload.text = 'tampered';
      assert.throws(() => d.store.receiveProof(get(), changed));
      assert.deepEqual(d.store.proofNeed(get(), [first]), request);
    }
    const progress = d.store.receiveProof(get(), page);
    request = progress.next;
    pages++;
    if (pages === 2) {
      d.store.close();
      d.store = new RoomStore(file, d.ledger, receiver);
      assert.deepEqual(d.store.proofNeed(get(), [first]), request);
    }
  }
  assert.ok(pages > 5);
  seq = 0;
  while (seq < known) {
    const rows = holder.batch(channel, writer.origin, seq);
    assert.ok(rows.every((e) => d.store.historical(get(), e)));
    receiver.apply(channel, rows);
    seq = rows.at(-1).seq;
  }
  assert.equal(seq, known);
  const future = writer.batch(channel, writer.origin, known)[0];
  assert.ok(!d.store.historical(get(), future));
  assert.equal(d.store.proofNeed(get(), [future]), null);
  assert.ok(!d.store.historical(get(), first, (id) => id === b.id));
  assert.ok(!d.store.historical(get(), { ...first, actor: actor(a.id) }));
  assert.ok(!d.store.historical(get(), { ...first, scope: 'dm/unrelated' }));
  const changed = structuredClone(update);
  changed.policy.anchors[0][3] = 'A'.repeat(86) + '==';
  changed.policy.rev++;
  changed.signature = require('node:crypto')
    .sign(
      null,
      Buffer.from('turkcord.membership.v1\n' + JSON.stringify(changed.policy)),
      a.ledger.signingKey()
    )
    .toString('base64');
  assert.throws(() => c.store.receive(a.id, changed));
});
