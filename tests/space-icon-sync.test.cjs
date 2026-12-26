'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, dirname, basename } = require('node:path');
const { PeerLedger } = require('../peer-ledger.cjs');
const { RoomStore, roomId } = require('../peer-rooms.cjs');
const { createInvite, importInvite } = require('../peer-room-invite.cjs');
const {
  validSpaceIcon,
  cleanAppearanceFields,
  newestAppearance,
  MAX_SPACE_ICON_URI,
} = require('../app/space-icon.mjs');

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0YQAAAAASUVORK5CYII=';
const webp =
  'data:image/webp;base64,UklGRkIAAABXRUJQVlA4IDYAAAAQAwCdASoYABgAPm0ylkekIqIhKAgAgA2JZQB2AACAoKAA/u8pR/+tTIx9ZD/9REQUkYAAAAA=';
const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const bundled = { emblem: 'variation2', icon: '', color: '#583739' };
const custom = { emblem: '', icon: webp, color: '#583739' };
function node(t, name, file = ':memory:') {
  const ledger = new PeerLedger(':memory:', { name, protect: Buffer.from, unprotect: Buffer.from });
  const peer = { ledger, id: ledger.id, store: new RoomStore(file, ledger) };
  t.after(() => {
    peer.store.close();
    ledger.close();
  });
  return peer;
}
function connect(a, b) {
  a.ledger.request(b.ledger.friendCode());
  let frame = a.ledger.pending(b.id)[0];
  a.ledger.receive(b.id, b.ledger.receive(a.id, frame).reply);
  b.ledger.accept(a.id);
  frame = b.ledger.pending(a.id)[0];
  b.ledger.receive(a.id, a.ledger.receive(b.id, frame).reply);
}
function deliver(a, b, channel) {
  const doc = a.store.queue(b.id).find((value) => value.policy.channel === channel);
  assert.ok(doc);
  b.store.receive(a.id, doc);
  a.store.ack(
    b.id,
    [...a.store.rows.values()].find((r) => r.policy.channel === channel).scope,
    doc.policy.rev
  );
  return doc;
}

test('network space icon values accept bounded raster images and allowlisted bundled emblems only', () => {
  assert.ok([png, webp, gif, ''].every(validSpaceIcon));
  assert.equal(validSpaceIcon('https://example.test/icon.png'), false);
  assert.equal(validSpaceIcon('data:image/svg+xml;base64,PHN2Zy8+'), false);
  assert.equal(validSpaceIcon(webp.replace('image/webp', 'image/png')), false);
  assert.equal(validSpaceIcon(png + 'A'.repeat(MAX_SPACE_ICON_URI)), false);
  const large = Buffer.from(png.split(',')[1], 'base64');
  large.writeUInt32BE(50000, 16);
  assert.equal(validSpaceIcon('data:image/png;base64,' + large.toString('base64')), false);
  const broken = Buffer.from(webp.split(',')[1], 'base64');
  broken.writeUInt16LE(600, 26);
  assert.equal(validSpaceIcon('data:image/webp;base64,' + broken.toString('base64')), false);
  assert.deepEqual(cleanAppearanceFields(bundled), bundled);
  assert.throws(() => cleanAppearanceFields({ ...bundled, emblem: '../../remote.svg' }));
  assert.throws(() => cleanAppearanceFields({ ...custom, emblem: 'variation1' }));
  assert.throws(() => cleanAppearanceFields({ ...custom, color: 'url(example.test)' }));
});

test('legacy policy signature, owner image updates, mixed channel versions and revoked grants stay correct', (t) => {
  const a = node(t, 'Owner'),
    b = node(t, 'Guest');
  connect(a, b);
  const source = randomUUID(),
    id = roomId(a.id, source);
  const publish = (
    channel,
    appearance,
    members = [
      [a.id, 63],
      [b.id, 63],
    ]
  ) =>
    a.store.publish({
      source,
      channel,
      type: 'text',
      name: channel,
      title: 'Space',
      members,
      ...(appearance === undefined ? {} : { appearance }),
    });
  publish('one');
  publish('two');
  const old = deliver(a, b, 'one');
  deliver(a, b, 'two');
  assert.equal(old.policy.appearance, undefined);
  b.store.accept(id);
  publish('one', bundled);
  publish('two', bundled);
  const first = deliver(a, b, 'one');
  assert.deepEqual(first.policy.appearance, { rev: 1, ...bundled });
  const tampered = {
    ...first,
    policy: { ...first.policy, appearance: { ...first.policy.appearance, emblem: 'variation3' } },
  };
  assert.throws(() => b.store.receive(a.id, tampered));
  deliver(a, b, 'two');
  publish('two', custom);
  deliver(a, b, 'two');
  const latest = [...b.store.rows.values()].reduce(
    (icon, row) => newestAppearance(icon, row.policy.appearance),
    undefined
  );
  assert.deepEqual(latest, { rev: 2, ...custom });
  const reversed = [...b.store.rows.values()]
    .reverse()
    .reduce((icon, row) => newestAppearance(icon, row.policy.appearance), undefined);
  assert.deepEqual(reversed, latest);
  publish('one', custom);
  deliver(a, b, 'one');
  const one = [...a.store.rows.values()].find((row) => row.policy.channel === 'one');
  const revision = one.policy.rev;
  publish('one', custom);
  assert.equal(a.store.rows.get(one.scope).policy.rev, revision);
  publish('one', undefined, [[a.id, 63]]);
  const withdrawn = deliver(a, b, 'one');
  assert.equal(withdrawn.policy.revoked, b.id);
  assert.equal(withdrawn.policy.appearance, undefined);
  publish('two', { emblem: '', icon: '', color: custom.color });
  deliver(a, b, 'two');
  assert.deepEqual([...b.store.rows.values()].find((row) => row.policy.channel === 'two').policy.appearance, {
    rev: 3,
    emblem: '',
    icon: '',
    color: custom.color,
  });
  assert.throws(() =>
    a.store.publish({
      source: randomUUID(),
      channel: 'group',
      type: 'group',
      title: 'Group',
      name: 'Group',
      members: [
        [a.id, 63],
        [b.id, 63],
      ],
      appearance: bundled,
    })
  );
});

test('a recipient-specific encrypted invitation carries the signed icon and a reopened room store retains it', async (t) => {
  const base = realpathSync(tmpdir()),
    dir = mkdtempSync(join(base, 'turkcord-icon-test-'));
  const a = node(t, 'Owner'),
    b = node(t, 'Guest', join(dir, 'rooms.sqlite'));
  connect(a, b);
  t.after(() => {
    if (dirname(dir) === base && basename(dir).startsWith('turkcord-icon-test-'))
      rmSync(dir, { recursive: true, force: true });
  });
  const source = randomUUID(),
    id = roomId(a.id, source);
  a.store.publish({
    source,
    channel: 'chat',
    type: 'text',
    title: 'Private space',
    name: 'chat',
    members: [
      [a.id, 63],
      [b.id, 63],
    ],
    appearance: custom,
  });
  const invite = await createInvite(a.store, { id, recipient: b.id });
  assert.equal(await importInvite(b.store, invite.link), id);
  assert.deepEqual([...b.store.rows.values()][0].policy.appearance, { rev: 1, ...custom });
  b.store.close();
  b.store = new RoomStore(join(dir, 'rooms.sqlite'), b.ledger);
  assert.equal([...b.store.rows.values()][0].accepted, true);
  assert.deepEqual([...b.store.rows.values()][0].policy.appearance, { rev: 1, ...custom });
});
