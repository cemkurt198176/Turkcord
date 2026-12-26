'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PeerLedger } = require('../peer-ledger.cjs');
const { issue, inspect, DURATION } = require('../peer-referral.cjs');
const { PeerNetwork } = require('../peer-network.cjs');

const peer = (name) => new PeerLedger(':memory:', { name, protect: Buffer.from, unprotect: Buffer.from });
function tick(a, b) {
  for (const f of a.pending(b.id)) {
    const { reply } = b.receive(a.id, f);
    if (reply) a.receive(b.id, reply);
  }
}
function connect(a, b) {
  a.request(b.friendCode());
  tick(a, b);
  b.accept(a.id);
  tick(b, a);
}
function group(t) {
  const [m, a, b] = ['mutual', 'requester', 'recipient'].map(peer);
  t.after(() => [m, a, b].forEach((p) => p.close()));
  connect(m, a);
  connect(b, m);
  return { m, a, b };
}
const token = (link) => link.split('#i.')[1];

test('introductions bind both peers, accepted friend generations, validity and one request', (t) => {
  const { m, a, b } = group(t),
    now = Date.now();
  const ticket = token(issue(m, a.id, b.id, now));
  assert.ok(inspect(a, ticket, a.id, b.id, now));
  assert.ok(inspect(b, ticket, a.id, b.id, now));
  assert.equal(inspect(b, ticket, b.id, a.id, now), null);
  assert.equal(inspect(a, ticket, a.id, b.id, now + DURATION), null);
  const fields = JSON.parse(Buffer.from(ticket, 'base64url'));
  fields[5] += 5000;
  assert.equal(inspect(a, Buffer.from(JSON.stringify(fields)).toString('base64url'), a.id, b.id, now), null);
  assert.throws(() => issue(m, b.id, b.id));
  assert.throws(() => issue(a, m.id, b.id));
  a.request(b.friendCode(), ticket);
  const f = a.pending(b.id)[0];
  assert.equal(f.referral, ticket);
  assert.throws(() => b.receive(a.id, { ...f, referral: token(issue(m, a.id, b.id)) }));
  const first = b.receive(a.id, f),
    again = b.receive(a.id, f);
  assert.ok(first.changed);
  assert.ok(!again.changed && again.reply);
  a.receive(b.id, first.reply);
  a.remove(b.id);
  tick(a, b);
  a.request(b.friendCode(), ticket);
  assert.throws(() => b.receive(a.id, a.pending(b.id)[0]), /zaten/);
  const fresh = token(issue(m, a.id, b.id));
  m.remove(b.id);
  tick(m, b);
  connect(m, b);
  assert.equal(inspect(b, fresh, a.id, b.id), null);
  assert.ok(inspect(a, fresh, a.id, b.id));
  m.remove(a.id);
  tick(m, a);
  connect(m, a);
  assert.equal(inspect(a, fresh, a.id, b.id), null);
});

test('queued introductions can upgrade a pending request and stop when issuer friendship has ended', async (t) => {
  const { m, a, b } = group(t);
  a.request(b.friendCode());
  const original = a.pending(b.id)[0],
    ticket = token(issue(m, a.id, b.id));
  a.request(b.friendCode(), ticket);
  assert.equal(a.pending(b.id)[0].id, original.id);
  // Acknowledgment loss cannot turn an already accepted original into a second pending friend request.
  b.receive(a.id, original);
  b.accept(a.id);
  assert.equal(b.receive(a.id, a.pending(b.id)[0]).changed, false);
  assert.equal(b.contact(a.id).state, 'friend');
  m.block(a.id);
  tick(m, a);
  const sent = [];
  await PeerNetwork.prototype.pump.call(
    {
      ledger: a,
      get: () => null,
      set: () => {},
      emitUpdate: () => {},
      closed: true,
      send: async (...args) => sent.push(args),
    },
    b.id
  );
  assert.deepEqual(sent, []);
  assert.equal(a.contact(b.id).state, 'removed');
  assert.equal(a.pending(b.id)[0].kind, 'revoke');
});

test('offline introduction expires before sender transmits', async (t) => {
  const { m, a, b } = group(t);
  const ticket = token(issue(m, a.id, b.id));
  a.request(b.friendCode(), ticket);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + DURATION + 1000 });
  await PeerNetwork.prototype.pump.call(
    {
      ledger: a,
      get: () => null,
      set: () => {},
      emitUpdate: () => {},
      closed: true,
      send: async () => assert.fail('expired request was sent'),
    },
    b.id
  );
  assert.equal(a.contact(b.id).state, 'removed');
  assert.equal(a.pending(b.id)[0].kind, 'revoke');
});
