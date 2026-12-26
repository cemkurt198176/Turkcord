'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, sign } = require('node:crypto');
const { deflateRawSync } = require('node:zlib');
const sodium = require('../vendor/peer-mail/wrappers.cjs');
const { PeerLedger } = require('../peer-ledger.cjs');
const { RoomStore, scope, roomId } = require('../peer-rooms.cjs');
const { PREFIX, TTL, MAX_LINK, createInvite, importInvite } = require('../peer-room-invite.cjs');

function setup(t) {
  const [a, b, c] = ['Owner', 'Guest', 'Holder'].map((name) => {
    const ledger = new PeerLedger(':memory:', { name, protect: Buffer.from, unprotect: Buffer.from });
    const store = new RoomStore(':memory:', ledger);
    t.after(() => {
      store.close();
      ledger.close();
    });
    return { id: ledger.id, store, ledger };
  });
  for (const p of [b, c]) {
    a.ledger.request(p.ledger.friendCode());
    const request = a.ledger.pending(p.id)[0];
    a.ledger.receive(p.id, p.ledger.receive(a.id, request).reply);
    p.ledger.accept(a.id);
    const accept = p.ledger.pending(a.id)[0];
    p.ledger.receive(a.id, a.ledger.receive(p.id, accept).reply);
  }
  const source = randomUUID(),
    id = roomId(a.id, source);
  const publish = (channel, people) =>
    a.store.publish({
      source,
      channel,
      type: 'text',
      name: channel,
      title: 'Friends only',
      members: people.map((p) => [p.id, 63]),
    });
  const issue = (page, now) => createInvite(a.store, { id, recipient: b.id, page }, now);
  return { a, b, c, id, publish, issue };
}
test('a recipient can join without a live grant and use the exact same scope as an admitted holder', async (t) => {
  const { a, b, c, id, publish, issue } = setup(t);
  publish('shared', [a, b, c]);
  publish('hidden', [a, c]);
  const link = await issue();
  for (const doc of a.store.queue(c.id)) c.store.receive(a.id, doc);
  c.store.accept(id);
  assert.equal(link.pages, 1);
  assert.equal(link.channels, 1);
  assert.equal(b.store.rows.size, 0);
  await assert.rejects(importInvite(c.store, link.link));
  assert.equal(await importInvite(b.store, link.link), id);
  assert.equal(b.store.rows.size, 1);
  const [row] = b.store.rows.values();
  assert.equal(row.policy.channel, 'shared');
  assert.equal(b.store.rights(row, c.id), 63);
  assert.equal(c.store.rights(c.store.rows.get(row.scope), b.id), 63);
  const seq = b.store.participation.get(id, b.id).seq;
  assert.equal(await importInvite(b.store, link.link), id);
  assert.equal(b.store.participation.get(id, b.id).seq, seq);
});
test('expiry, altered ciphertext, wrong friendship generation and oversized links reject before writing', async (t) => {
  const { a, b, publish, issue } = setup(t);
  publish('shared', [a, b]);
  const now = Date.now(),
    { link } = await issue(0, now);
  await assert.rejects(importInvite(b.store, link, now + TTL), /süresi/);
  const i = PREFIX.length + 22;
  await assert.rejects(
    importInvite(b.store, link.slice(0, i) + (link[i] === 'A' ? 'B' : 'A') + link.slice(i + 1))
  );
  await assert.rejects(importInvite(b.store, PREFIX + 'a'.repeat(MAX_LINK)));
  b.ledger.block(a.id);
  await assert.rejects(importInvite(b.store, link), /arkadaşlığa/);
  const revoked = b.ledger.pending(a.id)[0];
  b.ledger.receive(a.id, a.ledger.receive(b.id, revoked).reply);
  b.ledger.unblock(a.id);
  b.ledger.request(a.ledger.friendCode());
  const request = b.ledger.pending(a.id)[0];
  b.ledger.receive(a.id, a.ledger.receive(b.id, request).reply);
  a.ledger.accept(b.id);
  const accepted = a.ledger.pending(b.id)[0];
  a.ledger.receive(b.id, b.ledger.receive(a.id, accepted).reply);
  assert.equal(b.ledger.trusted(a.id), true);
  await assert.rejects(importInvite(b.store, link), /arkadaşlığa/);
  assert.equal(b.store.rows.size, 0);
});
test('newer owner withdrawal survives receiving the abandoned invitation for the first time, across its whole page', async (t) => {
  const { a, b, c, publish, issue } = setup(t);
  publish('first', [a, b, c]);
  publish('second', [a, b, c]);
  const old = await issue();
  publish('second', [a, c]);
  const tomb = a.store.queue(b.id).find((d) => d.policy.revoked === b.id);
  b.store.receive(a.id, tomb);
  assert.equal(b.store.rows.size, 1);
  await assert.rejects(importInvite(b.store, old.link), /geri alındı/);
  assert.equal(b.store.rows.size, 1);
  assert.equal(b.store.rows.get(scope(tomb.policy)).accepted, false);
});
test('local departure invalidates an old link until the owner observes it and issues a fresh invite', async (t) => {
  const { a, b, id, publish, issue } = setup(t);
  publish('chat', [a, b]);
  const old = await issue();
  await importInvite(b.store, old.link);
  b.store.leave(id);
  await assert.rejects(importInvite(b.store, old.link), /ayrıldın/);
  const notice = b.store.participation.queue(a.id)[0];
  a.store.participation.receive(b.id, notice);
  const fresh = await issue();
  await importInvite(b.store, fresh.link);
  assert.equal(b.store.participation.get(id, b.id).state, 'joined');
});
test('large spaces can be imported page by page in reverse order', async (t) => {
  const { a, b, id, publish, issue } = setup(t);
  for (let i = 0; i < 35; i++) publish('ch-' + i, [a, b]);
  const last = await issue(1),
    first = await issue(0);
  assert.equal(last.pages, 2);
  assert.equal(last.channels, 3);
  assert.equal(await importInvite(b.store, last.link), id);
  assert.equal(b.store.rows.size, 3);
  assert.equal(await importInvite(b.store, first.link), id);
  assert.equal(b.store.rows.size, 35);
});
test('owner signature is required in addition to recipient encryption and decompression has a hard limit', async (t) => {
  const { a, b, c, id, publish } = setup(t);
  publish('chat', [a, b]);
  await sodium.ready;
  const now = Date.now(),
    target = sodium.crypto_sign_ed25519_pk_to_curve25519(Buffer.from(b.id, 'hex'));
  const doc = a.store.queue(b.id)[0];
  const payload = (compressed) => [
    'turkcord.space.invite.v1',
    a.id,
    b.id,
    b.ledger.generation(a.id),
    id,
    now,
    now + TTL,
    0,
    0,
    1,
    compressed.toString('base64url'),
  ];
  const wrap = (by, value) => {
    const sig = sign(null, Buffer.from(JSON.stringify(value)), by.ledger.signingKey()).toString('base64url');
    return (
      PREFIX +
      Buffer.from(sodium.crypto_box_seal(Buffer.from(JSON.stringify([value, sig])), target)).toString(
        'base64url'
      )
    );
  };
  await assert.rejects(
    importInvite(b.store, wrap(c, payload(deflateRawSync(JSON.stringify([doc]))))),
    /imzası/
  );
  await assert.rejects(importInvite(b.store, wrap(a, payload(deflateRawSync(Buffer.alloc(256 * 1024, 65))))));
  assert.equal(b.store.rows.size, 0);
});
