'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { PeerLedger } = require('../peer-ledger.cjs');
const { PeerMail, mailReady } = require('../peer-mail.cjs');

function pump(a, b) {
  for (const f of a.pending(b.id)) {
    const r = b.receive(a.id, f);
    if (r.reply) a.receive(b.id, r.reply);
  }
}
function connect(a, b) {
  a.request(b.friendCode());
  pump(a, b);
  b.accept(a.id);
  pump(b, a);
}
function createPeer(name, file) {
  return new PeerLedger(file ?? ':memory:', { name, protect: Buffer.from, unprotect: Buffer.from });
}
async function fixture(t) {
  await mailReady;
  const dir = mkdtempSync(join(tmpdir(), 'turkcord-mail-'));
  const [a, b, c] = ['Ada', 'Bora', 'Cem'].map((n) => createPeer(n));
  connect(a, b);
  connect(b, c);
  connect(a, c);
  const x = new PeerMail(':memory:', a),
    z = new PeerMail(':memory:', c),
    db = join(dir, 'mail.db');
  const obj = { a, b, c, x, z, db, y: new PeerMail(db, b) };
  x.configure({ serve: false, relays: [b.id] });
  obj.y.configure({ serve: true, relays: [] });
  z.configure({ serve: false, relays: [b.id] });
  t.after(() => {
    for (const r of [x, obj.y, z, a, b, c]) r.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return obj;
}
test('consenting three-peer mailbox retains end-to-end ciphertext over relay restart until recipient commit', async (t) => {
  const o = await fixture(t);
  const { a, b, c, x, z } = o;
  const payload = { text: 'merhaba Ç!', scope: 'a to c' };
  const envelope = x.seal(b.id, c.id, payload, 'journal:7');
  assert.equal(JSON.stringify(envelope).includes(payload.text), false);
  assert.throws(() => o.y.deposit(a.id, envelope));
  o.y.enroll(c.id);
  assert.throws(() => o.y.deposit(c.id, envelope));
  assert.equal(o.y.deposit(a.id, envelope), true);
  const duplicate = x.seal(b.id, c.id, payload, 'journal:7');
  assert.equal(duplicate.id, envelope.id);
  assert.notEqual(duplicate.ciphertext, envelope.ciphertext);
  assert.equal(o.y.deposit(a.id, duplicate), false);
  assert.equal(o.y.ack(a.id, envelope.id), false);
  assert.throws(() => o.y.open(a.id, envelope));
  o.y.close();
  o.y = new PeerMail(o.db, b);
  const [delivered] = o.y.pull(c.id);
  assert.throws(() => z.open(a.id, delivered));
  assert.throws(() => z.open(b.id, { ...delivered, ciphertext: delivered.ciphertext.slice(2) }));
  assert.deepEqual(z.open(b.id, delivered), { sender: a.id, id: envelope.id, payload });
  assert.equal(o.y.pull(c.id).length, 1);
  assert.ok(o.y.ack(c.id, envelope.id));
  assert.deepEqual(o.y.pull(c.id), []);
});
test('revocation followed by re-friending prevents delivery from a retired epoch', async (t) => {
  const { a, b, c, x, y, z } = await fixture(t);
  y.enroll(c.id);
  const f = x.seal(b.id, c.id, { text: 'old generation' }, 'old:1');
  y.deposit(a.id, f);
  c.block(a.id);
  assert.throws(() => z.open(b.id, f));
  pump(c, a);
  c.unblock(a.id);
  connect(c, a);
  assert.throws(() => z.open(b.id, f));
  b.block(a.id);
  assert.deepEqual(y.pull(c.id), []);
});
test('per-pair quotas and disabling mail storage affect custody and access', async (t) => {
  const { a, b, c, x, y } = await fixture(t);
  y.enroll(c.id);
  for (let i = 0; i < 64; i++) y.deposit(a.id, x.seal(b.id, c.id, { n: i }, String(i)));
  assert.throws(() => y.deposit(a.id, x.seal(b.id, c.id, { n: 65 }, '65')), /kotası/);
  assert.equal(y.pull(c.id, 8).length, 8);
  assert.throws(() => x.seal(b.id, c.id, { text: 'x'.repeat(32768) }, 'large'));
  y.unenroll(c.id);
  assert.throws(() => y.pull(c.id));
  y.enroll(c.id);
  assert.deepEqual(y.pull(c.id), []);
  y.configure({ serve: false, relays: [] });
  assert.throws(() => y.enroll(c.id));
});
