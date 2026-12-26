import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  friendLink,
  friendIdentity,
  spaceLink,
  spaceIdentity,
  isFriendLink,
  isSpaceLink,
} from '../app/peer-links.mjs';
import { splitChatFormatting } from '../app/chat-interactions.js';

test('compact friend links encode the complete endpoint identity', () => {
  const id = randomBytes(32).toString('hex'),
    link = friendLink(id);
  assert.equal(link.length, 50);
  assert.equal(friendIdentity(link), id);
  assert.ok(isFriendLink(link) && isFriendLink('turkcord:friend:' + id));
  assert.throws(() => friendIdentity(link.slice(0, -1)));
  assert.throws(() => friendIdentity(link + '='));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alternate = alphabet[alphabet.indexOf(link.at(-1)) + 1];
  assert.throws(() => friendIdentity(link.slice(0, -1) + alternate));
});

test('compact space links encode the full room ID in 29 characters', () => {
  const id = randomUUID(),
    link = spaceLink(id);
  assert.equal(link.length, 29);
  assert.equal(spaceIdentity(link), id);
  assert.ok(isSpaceLink(link) && isSpaceLink('turkcord://join/v1/token'));
  assert.throws(() => spaceIdentity(link.slice(0, -1)));
  assert.throws(() => spaceIdentity(link + '='));
  assert.throws(() => spaceLink('not-an-id'));
});

test('valid underscores in a compact link do not trigger inline underlining', () => {
  const link = 'tc://f/__abc__' + 'A'.repeat(36);
  assert.equal(friendLink(friendIdentity(link)), link);
  assert.deepEqual(splitChatFormatting('Open ' + link + ' and __underlined__ text.'), [
    'Open ',
    link,
    ' and ',
    '__underlined__',
    ' text.',
  ]);
});
