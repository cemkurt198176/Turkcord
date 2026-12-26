import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  MAX_ATTACHMENT_BYTES,
  addAttachmentFiles,
  validateAttachmentFile,
  safeDownloadName,
} from '../app/attachment-limits.mjs';
import { attachmentPreviewType } from '../app/attachment-preview.js';
import { fetchAttachment, cachedAttachment } from '../app/attachment-channel.js';
import native from '../sync-store.cjs';

const fake = (name, size, type = 'application/octet-stream') => ({
  name,
  size,
  type,
  stream() {
    throw Error('The validation must run before reading bytes.');
  },
});
test('composer validates individual files, total batch size, count and metadata before opening file bytes', () => {
  assert.equal(validateAttachmentFile(fake('empty.txt', 0)).size, 0);
  assert.throws(() => validateAttachmentFile(fake('large.zip', MAX_ATTACHMENT_BYTES + 1)));
  assert.throws(() => validateAttachmentFile(fake('a'.repeat(769), 1)));
  const first = addAttachmentFiles([], [fake('one.bin', MAX_ATTACHMENT_BYTES - 1)]);
  assert.throws(() => addAttachmentFiles(first, [fake('two.bin', 2)]));
  assert.throws(() =>
    addAttachmentFiles(
      [],
      Array.from({ length: 11 }, (_, n) => fake(String(n), 1))
    )
  );
  assert.equal(
    addAttachmentFiles(
      [],
      Array.from({ length: 10 }, (_, n) => fake(String(n), 1))
    ).length,
    10
  );
});
test('media preview chooses common image, GIF, video and audio types without interpreting arbitrary executable content', () => {
  assert.deepEqual(attachmentPreviewType({ name: 'x.gif', type: 'image/gif' }), {
    kind: 'image',
    mime: 'image/gif',
  });
  assert.deepEqual(attachmentPreviewType({ name: 'x.webm', type: '' }), {
    kind: 'video',
    mime: 'video/webm',
  });
  assert.deepEqual(attachmentPreviewType({ name: 'x.wav', type: 'application/octet-stream' }), {
    kind: 'audio',
    mime: 'audio/wav',
  });
  assert.equal(attachmentPreviewType({ name: 'x.html', type: 'text/html' }), null);
  assert.equal(attachmentPreviewType({ name: 'x.svg', type: 'image/svg+xml' }), null);
  assert.equal(attachmentPreviewType({ name: 'x.mp4', type: 'text/html' }), null);
  assert.equal(safeDownloadName('..\\profile.json'), '.._profile.json');
  assert.equal(safeDownloadName('NUL.txt'), 'dosya-NUL.txt');
});
test('native journal accepts original file metadata within the limit and rejects an oversized new local message', () => {
  const sender = new native.HistoryStore(':memory:', randomUUID()),
    receiver = new native.HistoryStore(':memory:', randomUUID());
  try {
    const scope = 'server/owner/channel',
      att = { key: randomUUID(), name: 'video.webm', type: 'video/webm', size: 500, digest: 'a'.repeat(64) };
    assert.throws(
      () => sender.write(scope, 'create', null, { attachment: { ...att, size: MAX_ATTACHMENT_BYTES + 1 } }),
      /100 MB/
    );
    const id = sender.write(scope, 'create', null, { attachment: att });
    receiver.apply(scope, sender.batch(scope, sender.origin, 0));
    assert.equal(receiver.message(scope, id).attachment.digest, att.digest);
    assert.equal(receiver.message(scope, id).attachment.size, 500);
    assert.equal(receiver.message(scope, id).attachment.remote, true);
  } finally {
    sender.close();
    receiver.close();
  }
});
test('oversized inbound file metadata never allocates receiving blocks or touches IndexedDB', async () => {
  const att = { remote: true, size: MAX_ATTACHMENT_BYTES + 1, digest: 'a'.repeat(64) };
  await assert.rejects(fetchAttachment('dm/a', 'id', att, []), /100 MB/);
  assert.equal(await cachedAttachment('dm/a', 'id', att), null);
});
