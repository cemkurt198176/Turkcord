'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, unlinkSync, readdirSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { RoomStore, roomId } = require('../peer-rooms.cjs');
const { PeerLedger } = require('../peer-ledger.cjs');

test('decisions survive restart, cover future channels, and reach only the scoped owner in signed order', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'turkcord-room-test-'));
  const ledgers = ['Owner', 'Guest', 'Unrelated'].map(
    (name) => new PeerLedger(':memory:', { name, protect: Buffer.from, unprotect: Buffer.from })
  );
  const [owner, guest, other] = ledgers;
  owner.request(guest.friendCode());
  let msg = owner.pending(guest.id)[0];
  owner.receive(guest.id, guest.receive(owner.id, msg).reply);
  guest.accept(owner.id);
  msg = guest.pending(owner.id)[0];
  guest.receive(owner.id, owner.receive(guest.id, msg).reply);
  const a = new RoomStore(':memory:', owner),
    guestFile = join(dir, 'rooms.sqlite');
  let b = new RoomStore(guestFile, guest);
  t.after(() => {
    a.close();
    b.close();
    for (const l of ledgers) l.close();
    for (const file of readdirSync(dir)) unlinkSync(join(dir, file));
    rmdirSync(dir);
  });
  const source = randomUUID(),
    id = roomId(owner.id, source);
  function publish(channel) {
    a.publish({
      source,
      channel,
      type: 'text',
      name: channel,
      title: 'Club',
      members: [
        [owner.id, 63],
        [guest.id, 63],
      ],
    });
    for (const doc of a.queue(guest.id)) {
      b.receive(owner.id, doc);
      a.ack(guest.id, 'server/' + id + '/' + doc.policy.channel, doc.policy.rev);
    }
  }
  publish('first');
  b.leave(id);
  assert.throws(() => a.leave(id));
  assert.equal(b.participation.get(id, guest.id).state, 'declined');
  const decline = b.participation.queue(owner.id)[0];
  assert.throws(() => a.participation.receive(other.id, decline));
  assert.throws(() => a.participation.receive(guest.id, { ...decline, state: 'joined' }));
  assert.equal(a.participation.receive(guest.id, decline), true);
  assert.equal(a.participation.receive(guest.id, decline), false);
  b.participation.ack(other.id, id, decline.seq);
  assert.equal(b.participation.queue(owner.id).length, 1);
  b.close();
  b = new RoomStore(guestFile, guest);
  assert.equal(b.participation.get(id, guest.id).state, 'declined');
  publish('second');
  assert.ok([...b.rows.values()].every((r) => !r.accepted));
  b.accept(id);
  assert.ok([...b.rows.values()].every((r) => r.accepted));
  const accept = b.participation.queue(owner.id)[0];
  b.participation.ack(owner.id, id, decline.seq);
  assert.equal(b.participation.queue(owner.id).length, 1);
  assert.equal(a.participation.receive(guest.id, accept), true);
  assert.equal(a.participation.receive(guest.id, decline), false);
  assert.equal(a.participation.statuses(id)[0].state, 'joined');
  b.leave(id);
  const leave = b.participation.queue(owner.id)[0];
  assert.equal(leave.state, 'left');
  assert.equal(a.participation.receive(guest.id, leave), true);
  assert.equal(a.participation.statuses(id)[0].state, 'left');
  b.participation.ack(owner.id, id, leave.seq);
  assert.equal(b.participation.queue(owner.id).length, 0);
  assert.ok([...b.rows.values()].every((r) => b.rights(r, guest.id) === null));
  publish('third');
  assert.ok([...b.rows.values()].every((r) => !r.accepted));
  b.accept(id);
  assert.ok([...b.rows.values()].every((r) => b.rights(r, guest.id) === 63));
});
