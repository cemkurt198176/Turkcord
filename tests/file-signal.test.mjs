import { t } from '../app/i18n.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FILE_BLOCK_BYTES,
  FILE_FRAGMENT_BYTES,
  PACKET_FILE_FRAGMENT_BYTES,
  parseFilePacket,
  validFileSignal,
  fileRelaySlot,
} from '../app/file-signal.mjs';
import { attachFileChannel } from '../app/attachment-channel.js';
import { fileDigest } from '../app/attachment-cache.js';

class FixturePipe extends EventTarget {
  readyState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  frames = [];
  dispatch = (other, raw) =>
    queueMicrotask(() => other.dispatchEvent(new MessageEvent('message', { data: raw })));
  send(raw) {
    if (this.readyState !== 'open') throw Error('closed');
    this.frames.push(JSON.parse(raw));
    this.dispatch(this.other, raw);
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}
async function fixture({ packet = true, legacy = false, transform, permit = () => true } = {}) {
  const sender = new FixturePipe(),
    receiver = new FixturePipe();
  sender.other = receiver;
  receiver.other = sender;
  if (transform) sender.dispatch = (other, raw) => transform(other, raw);
  const bytes = Uint8Array.from({ length: FILE_BLOCK_BYTES + 10 }, (_, i) => (i * 31 + i / 256) & 255),
    blob = new Blob([bytes]);
  const att = {
    key: 'fixture',
    size: blob.size,
    digest: await fileDigest(blob),
    type: 'application/octet-stream',
  };
  const history = { run: (op, scope, id) => (id === 'message' ? { author: 'me', attachment: att } : null) };
  const serve = attachFileChannel(sender, {
    scope: 'dm/test',
    history,
    loadLocal: async () => blob,
    authorize: permit,
    packetFallback: packet,
  });
  const download = attachFileChannel(receiver, {
    scope: 'dm/test',
    history,
    loadLocal: async () => null,
    authorize: () => true,
    packetFallback: packet && !legacy,
  });
  return { sender, receiver, serve, download, att, bytes };
}

test('packet file schema limits chunks, offsets, sizes, optional negotiation, and unknown fields', () => {
  const get = {
    type: 'get',
    id: 'message',
    digest: 'a'.repeat(64),
    block: 0,
    token: 1,
    chunk: PACKET_FILE_FRAGMENT_BYTES,
  };
  assert.ok(validFileSignal({ kind: 'file', payload: JSON.stringify(get) }));
  assert.equal(parseFilePacket(JSON.stringify(get), { packetFallback: false }), null);
  assert.equal(parseFilePacket(JSON.stringify({ ...get, block: 1600 })), null);
  const part = {
    type: 'part',
    token: 1,
    offset: 0,
    data: Buffer.alloc(PACKET_FILE_FRAGMENT_BYTES).toString('base64'),
  };
  assert.ok(parseFilePacket(JSON.stringify(part)));
  assert.equal(
    parseFilePacket(
      JSON.stringify({ ...part, data: Buffer.alloc(PACKET_FILE_FRAGMENT_BYTES + 1).toString('base64') })
    ),
    null
  );
  assert.equal(parseFilePacket(JSON.stringify({ ...part, offset: FILE_BLOCK_BYTES })), null);
  assert.equal(parseFilePacket(JSON.stringify({ ...part, extra: 'invalid' })), null);
  assert.equal(validFileSignal({ kind: 'file', payload: JSON.stringify(get), extra: true }), false);
});

test('logical packet transfer reassembles large chunks across duplicates, reordering and late prior requests', async () => {
  const deliver = (other, raw) => other.dispatchEvent(new MessageEvent('message', { data: raw }));
  const f = await fixture({
    transform(other, raw) {
      const frame = JSON.parse(raw);
      if (frame.type === 'part') {
        const delay = frame.offset === 0 ? 20 : 5;
        setTimeout(() => deliver(other, raw), delay);
        setTimeout(() => deliver(other, raw), delay + 2);
      } else if (frame.type === 'end') setTimeout(() => deliver(other, raw), 1);
      else queueMicrotask(() => deliver(other, raw));
    },
  });
  try {
    const first = await f.download.fetchBlock('message', f.att, 0);
    assert.deepEqual(new Uint8Array(await first.arrayBuffer()), f.bytes.slice(0, FILE_BLOCK_BYTES));
    const chunks = f.sender.frames.filter((frame) => frame.type === 'part');
    assert.equal(chunks.length, 2);
    const second = await f.download.fetchBlock('message', f.att, 1);
    assert.deepEqual(new Uint8Array(await second.arrayBuffer()), f.bytes.slice(FILE_BLOCK_BYTES));
    assert.notEqual(f.receiver.frames[0].token, f.receiver.frames[1].token);
    assert.ok(f.download.ready);
  } finally {
    f.download.close();
    f.serve.close();
  }
});

test('legacy 8 KiB requests remain compatible with the upgraded packet sender', async () => {
  const f = await fixture({ legacy: true });
  try {
    const block = await f.download.fetchBlock('message', f.att, 0);
    assert.deepEqual(new Uint8Array(await block.arrayBuffer()), f.bytes.slice(0, FILE_BLOCK_BYTES));
    assert.equal(
      f.sender.frames.filter((frame) => frame.type === 'part').length,
      FILE_BLOCK_BYTES / FILE_FRAGMENT_BYTES
    );
  } finally {
    f.download.close();
    f.serve.close();
  }
});

test('packet serving checks authorization before every fragment', async () => {
  let allowed = true;
  const f = await fixture({
    permit: () => allowed,
    transform(other, raw) {
      if (JSON.parse(raw).type === 'part') allowed = false;
      queueMicrotask(() => other.dispatchEvent(new MessageEvent('message', { data: raw })));
    },
  });
  try {
    await assert.rejects(f.download.fetchBlock('message', f.att, 0), { message: t('Bu eşte dosyanın kopyası yok.') });
    assert.equal(f.sender.frames.filter((frame) => frame.type === 'part').length, 1);
    assert.ok(f.sender.frames.some((frame) => frame.type === 'absent'));
  } finally {
    f.download.close();
    f.serve.close();
  }
});

test('HTTPS file reservation is shared, smoothly paced and bounded', () => {
  assert.deepEqual(fileRelaySlot(undefined, 100), { wait: 0, next: 1600 });
  assert.deepEqual(fileRelaySlot(1600, 200), { wait: 1400, next: 3100 });
  assert.equal(fileRelaySlot(70000, 100), null);
});
