import { t } from './i18n.js';
import { attachmentCache as cache, blockSize, fileDigest } from './attachment-cache.js';
import { validAttachmentSize } from './attachment-limits.mjs';
import { FILE_FRAGMENT_BYTES, PACKET_FILE_FRAGMENT_BYTES, parseFilePacket } from './file-signal.mjs';

const fragment = FILE_FRAGMENT_BYTES;
const active = new Map();
const validDescriptor = (att) =>
  validAttachmentSize(att?.size) && typeof att.digest === 'string' && /^[0-9a-f]{64}$/.test(att.digest);
export async function cachedAttachment(scope, id, att) {
  if (!validDescriptor(att) || !(await cache.load(scope, id, att.digest, -1))) return null;
  const parts = [];
  for (let n = 0; n < Math.ceil(att.size / blockSize); n++) {
    const block = await cache.load(scope, id, att.digest, n);
    if (!block || block.size !== Math.min(blockSize, att.size - n * blockSize)) return null;
    parts.push(block);
  }
  return new Blob(parts, { type: att.type });
}
export function attachFileChannel(channel, { scope, history, authorize, loadLocal, packetFallback = false }) {
  channel.bufferedAmountLowThreshold = 16384;
  let serving = null,
    request = null,
    closed = false;
  const served = new Set();
  const transferTimeout = packetFallback ? 90000 : 20000;
  const fail = (reason) => {
    if (request) {
      clearTimeout(request.timer);
      request.reject(reason);
      request = null;
    }
  };
  function close() {
    if (closed) return;
    closed = true;
    fail(Error(t('Dosya bağlantısı kesildi.')));
    channel.close();
  }
  channel.addEventListener('close', () => fail(Error(t('Dosya bağlantısı kesildi.'))));
  channel.addEventListener('error', close);
  async function permit() {
    if (closed || channel.readyState !== 'open' || (await authorize({ action: 'exchange', scope })) !== true)
      throw Error(t('Dosyayı okuma izni yok.'));
  }
  function send(packet) {
    channel.send(JSON.stringify(packet));
  }
  async function drain() {
    if (channel.bufferedAmount <= 65536) return;
    await new Promise((ok, no) => {
      const finish = (err) => {
        clearTimeout(timer);
        channel.removeEventListener('bufferedamountlow', low);
        channel.removeEventListener('close', end);
        err ? no(err) : ok();
      };
      const low = () => finish(),
        end = () => finish(Error(t('Dosya bağlantısı kapandı.')));
      const timer = setTimeout(end, packetFallback ? 90000 : 12000);
      channel.addEventListener('bufferedamountlow', low, { once: true });
      channel.addEventListener('close', end, { once: true });
      if (channel.bufferedAmount <= 16384) low();
    });
  }
  async function serve(m) {
    if (packetFallback && served.has(m.token)) return;
    if (serving) {
      if (!packetFallback) {
        close();
        return;
      }
      if (serving.token !== m.token && channel.readyState === 'open')
        try {
          send({ type: 'absent', token: m.token });
        } catch {}
      return;
    }
    serving = m;
    try {
      await permit();
      const msg = history.run('message', scope, m.id),
        att = msg?.attachment;
      if (!validDescriptor(att) || m.digest !== att.digest || m.block >= Math.ceil(att.size / blockSize))
        throw Error(t('Dosya bulunamadı.'));
      let part;
      if (att.remote) {
        if (await cache.load(scope, m.id, att.digest, -1))
          part = await cache.load(scope, m.id, att.digest, m.block);
      } else if (msg.author === 'me') {
        const original = await loadLocal(att.key);
        if (original?.size === att.size)
          part = original.slice(m.block * blockSize, (m.block + 1) * blockSize);
      }
      if (!part) throw Error(t('Dosya bu cihazda yok.'));
      const bytes = new Uint8Array(await part.arrayBuffer());
      const chunk =
        packetFallback && m.chunk === PACKET_FILE_FRAGMENT_BYTES ? PACKET_FILE_FRAGMENT_BYTES : fragment;
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        await drain();
        await permit();
        const current = history.run('message', scope, m.id)?.attachment;
        if (!current || current.key !== att.key || current.digest !== att.digest)
          throw Error(t('Dosya artık bu konuşmada yok.'));
        send({
          type: 'part',
          token: m.token,
          offset,
          data: btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunk))),
        });
      }
      send({ type: 'end', token: m.token });
    } catch {
      if (channel.readyState === 'open')
        try {
          send({ type: 'absent', token: m.token });
        } catch {}
    } finally {
      serving = null;
      if (packetFallback) {
        served.add(m.token);
        if (served.size > 32) served.delete(served.values().next().value);
      }
    }
  }
  function finish() {
    if (!request?.end || request.length !== request.size) return;
    const { resolve, parts, timer } = request;
    let offset = 0;
    const blocks = [];
    for (const [start, { bytes }] of [...parts].sort(([a], [b]) => a - b)) {
      if (start !== offset) throw Error(t('Eksik dosya parçası.'));
      offset += bytes.length;
      blocks.push(bytes);
    }
    if (offset !== request.size) throw Error(t('Eksik dosya parçası.'));
    clearTimeout(timer);
    request = null;
    resolve(new Blob(blocks));
  }
  channel.addEventListener('message', (e) => {
    try {
      const m = parseFilePacket(e.data, { packetFallback });
      if (!m) throw Error(t('Dosya paketi geçersiz.'));
      if (m.type === 'get') {
        void serve(m);
        return;
      }
      if (!request || m.token !== request.token) {
        if (packetFallback) return;
        throw Error(t('Beklenmeyen dosya yanıtı.'));
      }
      if (m.type === 'absent') {
        fail(Error(t('Bu eşte dosyanın kopyası yok.')));
        return;
      }
      if (m.type === 'end') {
        if (!packetFallback && request.length !== request.size) throw Error(t('Eksik dosya parçası.'));
        request.end = true;
        finish();
        return;
      }
      if (m.type !== 'part' || (!packetFallback && m.offset !== request.length))
        throw Error(t('Eksik dosya parçası.'));
      const previous = request.parts.get(m.offset);
      if (previous) {
        if (packetFallback && previous.data === m.data) return;
        throw Error(t('Dosya parçası çakışıyor.'));
      }
      const bytes = Uint8Array.from(atob(m.data), (char) => char.charCodeAt(0));
      const end = m.offset + bytes.length;
      if (
        end > request.size ||
        (end < request.size && bytes.length % fragment !== 0) ||
        request.length + bytes.length > request.size ||
        [...request.parts].some(([start, part]) => m.offset < start + part.bytes.length && end > start)
      )
        throw Error(t('Dosya boyutu geçersiz.'));
      request.parts.set(m.offset, { bytes, data: m.data });
      request.length += bytes.length;
      finish();
    } catch (error) {
      fail(error);
      close();
    }
  });
  // Packet transport may retry on a different encrypted route. Randomized
  // block tokens also prevent a late packet from an earlier logical pipe
  // being confused with a request on a newly opened pipe.
  const randomness = packetFallback ? crypto.getRandomValues(new Uint32Array(2)) : null;
  let sequence = randomness ? (randomness[0] & 0xffff) * 2 ** 32 + randomness[1] : 0;
  async function fetchBlock(id, att, n) {
    if (!validDescriptor(att) || !Number.isSafeInteger(n) || n < 0 || n >= Math.ceil(att.size / blockSize))
      throw Error(t('Dosya parçası geçersiz.'));
    await permit();
    if (request) throw Error(t('Önceki dosya aktarımı sürüyor.'));
    const size = Math.min(blockSize, att.size - n * blockSize),
      token = ++sequence;
    return new Promise((resolve, reject) => {
      request = {
        size,
        length: 0,
        parts: new Map(),
        end: false,
        token,
        resolve,
        reject,
        timer: setTimeout(() => {
          fail(Error(t('Dosya aktarımı zaman aşımına uğradı.')));
          close();
        }, transferTimeout),
      };
      try {
        send({
          type: 'get',
          id,
          digest: att.digest,
          block: n,
          token,
          ...(packetFallback ? { chunk: PACKET_FILE_FRAGMENT_BYTES } : {}),
        });
      } catch (error) {
        fail(error);
      }
    });
  }
  return {
    close,
    fetchBlock,
    get ready() {
      return !closed && channel.readyState === 'open';
    },
  };
}
export async function fetchAttachment(scope, id, att, peers, onProgress = () => {}, fallback = () => []) {
  if (!att?.remote || !validDescriptor(att))
    throw Error(t('Bu ek doğrulanabilir değil veya 100 MB aktarım sınırını aşıyor.'));
  const key = JSON.stringify([scope, id, att.digest]);
  if (active.has(key)) return active.get(key);
  if (active.size >= 3) throw Error(t('En fazla üç dosya aynı anda indirilebilir.'));
  async function download() {
    const existing = await cachedAttachment(scope, id, att);
    if (existing) {
      onProgress(existing.size, att.size);
      return existing;
    }
    const count = Math.ceil(att.size / blockSize);
    if (att.size === 0) {
      const empty = new Blob([], { type: att.type });
      if ((await fileDigest(empty)) !== att.digest) throw Error(t('Boş dosyanın özeti eşleşmedi.'));
      await cache.put(scope, id, att.digest, -1, true);
      onProgress(0, 0);
      return empty;
    }
    // Connected data channels are tried first. Only if unavailable or unable
    // to complete the authenticated download do we open logical packet pipes.
    function* candidates() {
      yield* peers.filter((p) => p?.ready);
      yield* fallback().filter((p) => p?.ready);
    }
    let attempted = false;
    for (const peer of candidates()) {
      if (!peer.ready) continue;
      attempted = true;
      for (let attempt = 0; attempt < 2; attempt++) {
        const parts = [];
        let completed = 0,
          reused = false;
        try {
          for (let n = 0; n < count; n++) {
            let part = await cache.load(scope, id, att.digest, n);
            const expected = Math.min(blockSize, att.size - n * blockSize);
            if (!part || part.size !== expected) {
              part = await peer.fetchBlock(id, att, n);
              if (part?.size !== expected) throw Error(t('Eksik dosya parçası.'));
              await cache.put(scope, id, att.digest, n, part);
            } else reused = true;
            parts.push(part);
            completed += part.size;
            onProgress(completed, att.size);
          }
        } catch (error) {
          if (error?.name === 'QuotaExceededError')
            throw Error(t('Dosya önbelleği için yeterli depolama alanı yok.'));
          break;
        }
        const blob = new Blob(parts, { type: att.type });
        if (blob.size === att.size && (await fileDigest(blob)) === att.digest) {
          await cache.put(scope, id, att.digest, -1, true);
          return blob;
        }
        await cache.clear(scope, id, att.digest);
        // A previous interrupted peer supplied unverified cached blocks.
        // Give the current peer one clean attempt before discarding it.
        if (!reused) break;
      }
    }
    throw Error(
      attempted
        ? t('Dosya tamamlanamadı. Çevrim içi bir kopya ile yeniden dene.')
        : t('Dosyayı saklayan bir üye çevrim içi olduğunda tekrar dene.')
    );
  }
  const task = download();
  active.set(key, task);
  try {
    return await task;
  } finally {
    active.delete(key);
  }
}
