import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { visibleCallFeeds } from '../app/call-preferences.js';
import { moderateVoice, canModerateVoice, serverCan } from '../app/server-policy.js';
import { AUDIENCE, DEAFENED, SPEAKER, STREAM, permitsLane, permitsReceive } from '../app/peer-rights.mjs';
import ledgerModule from '../peer-ledger.cjs';
import roomModule from '../peer-rooms.cjs';

test('call visibility toggles hide only matching feeds and do not mutate sources', () => {
  const feeds = [
    { key: 'self:camera', self: true, lane: 'camera', stream: {} },
    { key: 'self:screen', self: true, lane: 'screen', stream: {} },
    { key: 'voice:camera', id: 'voice', lane: 'camera', stream: null },
    { key: 'camera:camera', id: 'camera', lane: 'camera', stream: {} },
  ];
  assert.deepEqual(
    visibleCallFeeds(feeds).map((x) => x.key),
    feeds.map((x) => x.key)
  );
  assert.deepEqual(
    visibleCallFeeds(feeds, { showOwnCamera: false }).map((x) => x.key),
    ['self:screen', 'voice:camera', 'camera:camera']
  );
  assert.deepEqual(
    visibleCallFeeds(feeds, { showNonVideo: false }).map((x) => x.key),
    ['self:camera', 'self:screen', 'camera:camera']
  );
  assert.equal(feeds.length, 4);
});

test('owner voice restrictions preserve text, connection and independent mute/deafen flags', () => {
  const room = {
    owner: 'me',
    members: ['me', 'friend'],
    roles: [],
    assignments: {},
    channels: [{ id: 'voice', type: 'voice' }],
  };
  assert.equal(canModerateVoice(room, 'me'), false);
  assert.equal(canModerateVoice({ ...room, joinedByGrant: true }, 'friend'), false);
  moderateVoice(room, 'friend', 'muted', true);
  assert.equal(serverCan(room, 'friend', 'speak', 'voice'), false);
  assert.equal(serverCan(room, 'friend', 'send', 'voice'), true);
  assert.equal(serverCan(room, 'friend', 'connect', 'voice'), true);
  moderateVoice(room, 'friend', 'deafened', true);
  moderateVoice(room, 'friend', 'muted', false);
  assert.equal(serverCan(room, 'friend', 'speak', 'voice'), false);
  moderateVoice(room, 'friend', 'deafened', false);
  assert.equal(serverCan(room, 'friend', 'speak', 'voice'), true);
  assert.deepEqual(room.voiceModeration, {});
  assert.throws(() => moderateVoice(room, 'me', 'muted', true));
});

test('receiver-deafen bit is signed and cannot be changed by a room recipient', (t) => {
  const { PeerLedger } = ledgerModule,
    { RoomStore, roomId } = roomModule;
  const a = new PeerLedger(':memory:', { name: 'Owner', protect: Buffer.from, unprotect: Buffer.from });
  const b = new PeerLedger(':memory:', { name: 'Guest', protect: Buffer.from, unprotect: Buffer.from });
  const an = new RoomStore(':memory:', a),
    bn = new RoomStore(':memory:', b);
  t.after(() => {
    an.close();
    bn.close();
    a.close();
    b.close();
  });
  a.request(b.friendCode());
  a.receive(b.id, b.receive(a.id, a.pending(b.id)[0]).reply);
  b.accept(a.id);
  b.receive(a.id, a.receive(b.id, b.pending(a.id)[0]).reply);
  const source = randomUUID(),
    id = roomId(a.id, source),
    policy = { source, channel: 'voice', name: 'Voice', title: 'QA', type: 'voice' };
  an.publish({
    ...policy,
    members: [
      [a.id, 63],
      [b.id, 63],
    ],
  });
  bn.receive(a.id, an.queue(b.id)[0]);
  bn.accept(id);
  const [before] = bn.rows.values();
  assert.equal(bn.rights(before, b.id), 63);
  const rights = AUDIENCE | DEAFENED | STREAM | 15;
  an.publish({
    ...policy,
    members: [
      [a.id, 63],
      [b.id, rights],
    ],
  });
  const signed = an.queue(b.id)[0];
  const altered = structuredClone(signed);
  altered.policy.members.find(([member]) => member === b.id)[1] = 63;
  assert.throws(() => bn.receive(a.id, altered));
  assert.equal(bn.receive(a.id, signed), true);
  const [after] = bn.rows.values();
  assert.equal(bn.rights(after, b.id), rights);
  assert.equal(permitsLane(rights, 'voice'), false);
  assert.equal(permitsReceive(rights, 'voice'), false);
  assert.equal(permitsReceive(rights, 'system'), false);
  assert.equal(permitsReceive(rights, 'camera'), true);
  assert.equal(permitsLane(SPEAKER, 'voice'), true);
  assert.equal(permitsReceive(AUDIENCE, 'voice'), true);
});
