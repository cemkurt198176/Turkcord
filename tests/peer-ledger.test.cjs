'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { PeerLedger } = require('../peer-ledger.cjs');

// Tests use temporary isolated profiles; the production adapter uses Windows safeStorage.
function peer(name, file = ':memory:') {
  return new PeerLedger(file, { name, protect: Buffer.from, unprotect: Buffer.from });
}
function pair() {
  return [peer('Ada'), peer('Burak')];
}
function tick(from, to) {
  for (const f of from.pending(to.id)) {
    const { reply } = to.receive(from.id, f);
    if (reply) from.receive(to.id, reply);
  }
}
function connect(a, b) {
  a.request(b.friendCode());
  tick(a, b);
  b.accept(a.id);
  tick(b, a);
}
function close(...ls) {
  for (const p of ls) p.close();
}

test('both signatures repair a lost contact row, while newer decisions and different peers take precedence', (t) => {
  const [a, b] = pair(), other = peer('Other');
  t.after(() => close(a, b, other));
  connect(a, b);
  const generation = a.generation(b.id), proof = b.friendshipProof(a.id, generation);
  a.db.prepare('DELETE FROM contacts WHERE id=?').run(b.id);
  assert.equal(a.reconcileFriend(other.id, proof), false);
  assert.throws(() => a.reconcileFriend(b.id, [proof[0], { ...proof[1], value: 'different' }]));
  assert.equal(a.trusted(b.id), false);
  assert.equal(a.reconcileFriend(b.id, proof), true);
  assert.equal(a.reconcileFriend(b.id, proof), false);
  a.block(b.id);
  assert.equal(a.reconcileFriend(b.id, proof), false);
  a.unblock(b.id);
  assert.equal(a.reconcileFriend(b.id, proof), false);
  a.db.prepare('DELETE FROM contacts WHERE id=?').run(b.id);
  assert.equal(a.reconcileFriend(b.id, proof), false, 'a retained withdrawal survives a missing projection');
  a.db.prepare('DELETE FROM controls WHERE peer=?').run(b.id);
  assert.equal(a.reconcileFriend(b.id, proof), false, 'a completely unknown contact needs fresh consent');
});

test('a fresh invitation after a restore uses the existing friend consent without a second prompt', (t) => {
  const [a, b] = pair();
  t.after(() => close(a, b));
  connect(a, b);
  const previous = a.generation(b.id);
  a.db.prepare('DELETE FROM contacts WHERE id=?').run(b.id);
  a.db.prepare('DELETE FROM controls WHERE peer=?').run(b.id);
  a.request(b.friendCode());
  tick(a, b);
  assert.equal(b.contact(a.id).state, 'friend');
  tick(b, a);
  assert.notEqual(a.generation(b.id), previous);
  assert.equal(a.generation(b.id), b.generation(a.id));
  assert.deepEqual(b.targets(), []);
});

test('a saved removal can repair a peer advertising a stale friendship even after acknowledgment', (t) => {
  for (const action of ['remove', 'block']) {
    const [a, b] = pair();
    t.after(() => close(a, b));
    connect(a, b);
    const before = b.contact(a.id);
    a[action](b.id);
    tick(a, b);
    assert.deepEqual(a.targets(), []);
    b.saveContact(before.id, before.name, before.state, before.generation, before.remote_seq);
    const revoke = a.friendWithdrawal(b.id, b.generation(a.id));
    b.receive(a.id, revoke);
    assert.equal(b.contact(a.id).state, 'removed');
    assert.equal(a.contact(b.id).state, action === 'block' ? 'blocked' : 'removed');
    assert.equal(b.receive(a.id, revoke).changed, false);
  }
});

test('mutual consent, transport identity binding, signed logs, recipient-bound acknowledgments', () => {
  const [a, b] = pair(),
    third = peer('Can');
  try {
    assert.equal(a.id.length, 64);
    assert.equal(a.trusted(b.id), false);
    a.request(b.friendCode());
    const [request] = a.pending(b.id);
    assert.throws(() => b.receive(third.id, request));
    assert.throws(() => third.receive(a.id, request));
    assert.throws(() => b.receive(a.id, { ...request, value: 'someone else' }));
    tick(a, b);
    assert.equal(b.contacts()[0].state, 'incoming');
    assert.equal(a.trusted(b.id), false);
    b.accept(a.id);
    tick(b, a);
    assert.ok(a.trusted(b.id) && b.trusted(a.id));
    assert.equal(a.generation(b.id), b.generation(a.id));
    a.remove(b.id);
    const [frame] = a.pending(b.id);
    const first = b.receive(a.id, frame),
      again = b.receive(a.id, frame);
    assert.ok(first.changed);
    assert.equal(again.changed, false);
    assert.throws(() => a.receive(third.id, again.reply));
    assert.equal(a.pending(b.id).length, 1);
    a.receive(b.id, again.reply);
    a.receive(b.id, first.reply);
    assert.deepEqual(a.targets(), []);
  } finally {
    close(a, b, third);
  }
});

test('crossed requests converge regardless of delivery and ACK ordering', () => {
  for (const reverse of [false, true]) {
    const [a, b] = pair();
    try {
      a.request(b.friendCode());
      b.request(a.friendCode());
      const ra = a.pending(b.id)[0],
        rb = b.pending(a.id)[0];
      if (reverse) {
        a.receive(b.id, rb);
        b.receive(a.id, ra);
      } else {
        b.receive(a.id, ra);
        a.receive(b.id, rb);
      }
      tick(a, b);
      tick(b, a);
      tick(a, b);
      tick(b, a);
      assert.ok(a.trusted(b.id) && b.trusted(a.id));
      assert.equal(a.generation(b.id), b.generation(a.id));
      assert.equal(a.targets().length + b.targets().length, 0);
    } finally {
      close(a, b);
    }
  }
});

test('block and explicit re-enrollment invalidate delayed events from previous friendship', () => {
  const [a, b] = pair();
  try {
    connect(a, b);
    const first = a.generation(b.id);
    b.remove(a.id);
    const stale = b.pending(a.id)[0];
    a.block(b.id);
    assert.equal(a.receive(b.id, stale).changed, false);
    tick(a, b);
    assert.equal(b.contacts()[0].state, 'removed');
    assert.throws(() => a.request(b.friendCode()));
    a.unblock(b.id);
    connect(a, b);
    assert.notEqual(a.generation(b.id), first);
    assert.equal(a.receive(b.id, stale).changed, false);
    assert.ok(a.trusted(b.id));
  } finally {
    close(a, b);
  }
});

test('reopening profile preserves encrypted key, outbox, contacts and committed acknowledgments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turkcord-ledger-'));
  const b = peer('Burak');
  let a = peer('Ada', join(dir, 'a.db'));
  try {
    const id = a.id;
    a.request(b.friendCode());
    a.close();
    a = peer('Ada', join(dir, 'a.db'));
    assert.equal(a.id, id);
    assert.equal(a.pending(b.id).length, 1);
    tick(a, b);
    a.close();
    a = peer('Ada', join(dir, 'a.db'));
    assert.equal(a.contacts()[0].state, 'outgoing');
    assert.deepEqual(a.pending(b.id), []);
    b.accept(a.id);
    tick(b, a);
    assert.ok(a.trusted(b.id));
  } finally {
    close(a, b);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recovery requires the generated secret and a fresh destination profile', () => {
  const [a, b] = pair(),
    fresh = peer('İpek');
  try {
    const backup = a.exportIdentity();
    assert.match(backup.pem, /BEGIN ENCRYPTED PRIVATE KEY/);
    const initial = fresh.id;
    assert.throws(() => fresh.restoreIdentity(backup.pem, 'A'.repeat(43)));
    assert.equal(fresh.id, initial);
    connect(a, b);
    assert.throws(() => b.restoreIdentity(backup.pem, backup.recoveryCode));
    assert.equal(fresh.restoreIdentity(backup.pem, backup.recoveryCode), a.id);
    assert.deepEqual(fresh.transportSeed(), a.transportSeed());
  } finally {
    close(a, b, fresh);
  }
});

test('withdrawal delivered first releases outgoing queue and prevents late invitation resurfacing', () => {
  const [a, b] = pair();
  try {
    a.request(b.friendCode());
    const stale = a.pending(b.id)[0];
    a.remove(b.id);
    tick(a, b);
    assert.deepEqual(a.targets(), []);
    b.receive(a.id, stale);
    assert.deepEqual(b.contacts(), []);
    connect(a, b);
    assert.ok(b.trusted(a.id));
  } finally {
    close(a, b);
  }
});

test('retirement persists offline across a restart, clears ordinary pending operations and rejects restored-key invitations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turkcord-ledger-retire-')),
    file = join(dir, 'sender.db'),
    pf = join(dir, 'peer.db');
  let a = peer('Ada', file),
    b = peer('Burak', pf);
  const c = peer('Can'),
    d = peer('Deniz'),
    copy = peer('Recovered');
  try {
    connect(a, b);
    a.request(c.friendCode());
    const stale = a.pending(c.id)[0],
      backup = a.exportIdentity();
    const result = a.retire([d.id]);
    assert.deepEqual(result, { id: a.id, retired: true, pending: 3 });
    assert.equal(a.friendCode(), '');
    assert.equal(a.trusted(b.id), false);
    assert.equal(a.generation(b.id), null);
    assert.throws(() => a.exportIdentity());
    assert.throws(() => a.restoreIdentity(backup.pem, backup.recoveryCode));
    assert.throws(() => a.request(d.friendCode()));
    assert.throws(() => a.accept(b.id));
    const cert = a.pending(c.id)[0];
    assert.equal(cert.kind, 'retire');
    assert.throws(() => c.receive(b.id, cert));
    assert.throws(() => c.receive(a.id, { ...cert, value: '[1,"invalid"]' }));
    assert.throws(() => d.receive(a.id, cert));
    a.close();
    a = peer('Ada', file);
    assert.ok(a.isRetired());
    assert.deepEqual(a.retire().pending, 3);
    assert.equal(a.pending(c.id)[0].id, cert.id);
    tick(a, b);
    assert.ok(b.isRetired(a.id));
    assert.equal(b.contact(a.id).state, 'retired');
    tick(a, c);
    tick(a, d);
    assert.equal(a.targets().length, 0);
    assert.throws(() => c.receive(a.id, stale));
    assert.throws(() => c.restoreIdentity(backup.pem, backup.recoveryCode));
    b.close();
    b = peer('Burak', pf);
    assert.ok(b.isRetired(a.id));
    assert.throws(() => b.request('turkcord:friend:' + a.id));
    copy.restoreIdentity(backup.pem, backup.recoveryCode);
    copy.request(b.friendCode());
    assert.throws(() => tick(copy, b));
    assert.equal(b.trusted(a.id), false);
    assert.equal(b.generation(a.id), null);
    assert.notEqual(d.id, a.id);
  } finally {
    close(a, b, c, d, copy);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('simultaneous retirements retain both notifications until the correct authenticated receipts arrive', () => {
  const [a, b] = pair();
  try {
    connect(a, b);
    a.retire();
    b.retire();
    const af = a.pending(b.id)[0],
      bf = b.pending(a.id)[0];
    const ra = b.receive(a.id, af).reply,
      rb = a.receive(b.id, bf).reply;
    assert.equal(b.pending(a.id).length, 1);
    assert.equal(a.pending(b.id).length, 1);
    assert.equal(b.receive(a.id, af).changed, false);
    a.receive(b.id, ra);
    b.receive(a.id, rb);
    assert.deepEqual(a.targets(), []);
    assert.deepEqual(b.targets(), []);
    assert.ok(a.isRetired(b.id) && b.isRetired(a.id));
  } finally {
    close(a, b);
  }
});

test('retiring a fresh account with no contacts persists the terminal state and blocks its own saved backup', () => {
  const a = peer('Ada');
  try {
    const backup = a.exportIdentity();
    assert.equal(a.retire().pending, 0);
    assert.ok(a.isRetired());
    assert.throws(() => a.restoreIdentity(backup.pem, backup.recoveryCode));
  } finally {
    close(a);
  }
});
