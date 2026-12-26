import test from 'node:test';
import assert from 'node:assert/strict';
import { imagePolicy, imageRevealKey, isImageAttachment } from '../app/incoming-images.js';
import { getPreferences } from '../app/settings-store.js';
const image = {
  id: 'id',
  author: 'sender',
  attachment: { name: 'img.PNG', type: 'application/octet-stream', key: 'key', digest: 'digest' },
};
const settings = { sensitiveFriend: 'Göster', sensitiveOther: 'Engelle', sensitiveChannel: 'Bulanıklaştır' };
test('incoming media choices use actual sender relationship in DMs and channel policy in a space', () => {
  for (const marked of [true, false]) {
    const m = { ...image, attachment: { ...image.attachment, sensitive: marked } };
    assert.equal(imagePolicy('dm/group', m, 'friend', settings), 'show');
    assert.equal(imagePolicy('dm/group', m, 'none', settings), 'block');
    assert.equal(imagePolicy('server/room/channel', m, 'friend', settings), 'conceal');
  }
});
test('own messages remain available; image detection covers declared MIME and file extensions', () => {
  assert.equal(imagePolicy('dm/a', { ...image, author: 'me' }, 'none', settings), 'show');
  assert.equal(isImageAttachment({ name: 'payload.bin', type: 'IMAGE/WEBP' }), true);
  assert.equal(
    imagePolicy(
      'dm/a',
      { id: 'i', author: 'sender', attachment: { type: 'text/plain', name: 'readme.txt' } },
      'none',
      settings
    ),
    'show'
  );
  assert.equal(imagePolicy('dm/a', image, 'none', getPreferences({ getItem: () => null })), 'conceal');
  assert.equal(imagePolicy('dm/a', image, 'none', { sensitiveOther: 'invalid' }), 'conceal');
});
test('a reveal is limited to a particular sender, conversation, message and attachment', () => {
  const original = imageRevealKey('dm/first', image);
  assert.notEqual(original, imageRevealKey('dm/second', image));
  assert.notEqual(original, imageRevealKey('dm/first', { ...image, id: 'other' }));
  assert.notEqual(original, imageRevealKey('dm/first', { ...image, author: 'another' }));
  assert.notEqual(
    original,
    imageRevealKey('dm/first', { ...image, attachment: { ...image.attachment, key: 'new' } })
  );
});
