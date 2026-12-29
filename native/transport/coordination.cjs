'use strict';
const { msg } = require('../../app/locale-format.mjs');

const { EventEmitter } = require('node:events');
const { createHash, randomBytes, sign, verify } = require('node:crypto');
const sodium = require('../../vendor/peer-mail/wrappers.cjs');
const { endpoint, publicKey } = require('../../peer-contract.cjs');
const { destination } = require('./contract.cjs');
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DIRECTORY = 'turkcord.directory.v1',
  UNPUBLISH = 'turkcord.directory.unpublish.v1';
const INVITE = 'turkcord.directory.invite.v1',
  SOCKET = 'turkcord.relay.socket.v1',
  PACKET = 'turkcord.relay.packet.v1',
  PAYLOAD = 'turkcord.relay.payload.v1';
const MAX_PACKET = 240 * 1024,
  MAX_CIPHER = 256 * 1024,
  MAX_PENDING = 24;
const DAY = 86400000;
const bytes = (value) => Buffer.from(JSON.stringify(value), 'utf8');
const base64 = (value) => Buffer.from(value).toString('base64url');
const issue = () => Date.now();
function codeFromBytes(input) {
  let accumulator = 0,
    bits = 0,
    code = '';
  for (const byte of input) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;
    while (bits >= 5 && code.length < 12) {
      bits -= 5;
      code += ALPHABET[(accumulator >>> bits) & 31];
    }
    if (code.length === 12) break;
  }
  return code;
}
const friendCode = (id) => codeFromBytes(createHash('sha256').update(id, 'utf8').digest());
const inviteCode = () => codeFromBytes(randomBytes(8));
const validCode = (value) => typeof value === 'string' && /^[0-9A-HJKMNP-TV-Z]{12}$/.test(value);
function origin(value, allowLocal = false) {
  if (typeof value !== 'string' || !value) return '';
  const parsed = new URL(value);
  const loopback =
    allowLocal &&
    parsed.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (
    !(parsed.protocol === 'https:' || loopback) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== '/'
  )
    throw Error('Geçersiz eş bulma hizmeti.');
  return parsed.origin;
}
function signed(ledger, body) {
  return { body, signature: sign(null, bytes(body), ledger.signingKey()).toString('base64url') };
}
function authentic(record, domain, id) {
  return Boolean(
    record &&
      Array.isArray(record.body) &&
      record.body[0] === domain &&
      record.body[1] === id &&
      endpoint(id) &&
      typeof record.signature === 'string' &&
      /^[A-Za-z0-9_-]{86}$/.test(record.signature) &&
      verify(null, bytes(record.body), publicKey(id), Buffer.from(record.signature, 'base64url'))
  );
}
function cleanRecord(record, now = issue()) {
  const body = record?.body;
  if (!Array.isArray(body) || body.length !== 7 || !authentic(record, DIRECTORY, body[1])) return null;
  const [, id, username, name, address, issued, expires] = body;
  if (
    typeof username !== 'string' ||
    !/^([a-z0-9._]{2,32})$/.test(username) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 60 ||
    !Number.isSafeInteger(issued) ||
    !Number.isSafeInteger(expires) ||
    issued > now + 300000 ||
    expires <= now ||
    expires - issued > DAY ||
    !address ||
    address.direct?.length !== 0
  )
    return null;
  try {
    return { id, username, name, address: destination(id, address), issued, expires, code: friendCode(id) };
  } catch {
    return null;
  }
}
function cleanInvite(record, code, recipient, now = issue()) {
  const b = record?.body;
  if (
    !Array.isArray(b) ||
    b.length !== 7 ||
    !authentic(record, INVITE, b[1]) ||
    b[2] !== recipient ||
    b[3] !== code ||
    !Number.isSafeInteger(b[4]) ||
    !Number.isSafeInteger(b[5]) ||
    b[4] > now + 300000 ||
    b[5] <= now ||
    b[5] - b[4] > 2 * DAY ||
    typeof b[6] !== 'string' ||
    !b[6].startsWith('turkcord://join/v1/') ||
    b[6].length > 360000
  )
    return null;
  return b[6];
}
class CoordinationClient extends EventEmitter {
  constructor(url, ledger, options = {}) {
    super();
    this.url = origin(url, options.allowLocal === true);
    this.ledger = ledger;
    this.fetch = options.fetch || globalThis.fetch.bind(globalThis);
    this.Socket = options.WebSocket || globalThis.WebSocket;
    this.pending = new Map();
    this.seen = new Map();
    this.hints = new Map();
    this.phase = 'offline';
    this.nextDial = 0;
    this.nextPublish = 0;
    this.closed = false;
    this.directoryReady = false;
    this.socket = null;
    this.keys = null;
  }
  get ready() {
    return this.socket?.readyState === 1 && this.phase === 'ready';
  }
  async request(path, options = {}) {
    if (this.closed || !this.url) throw Error('Eş bulma hizmeti çevrim dışı.');
    const response = await this.fetch(this.url + path, {
      ...options,
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
    });
    if (!response.ok)
      throw Error(response.status === 404 ? 'Bağlantı kodu bulunamadı.' : 'Eş bulma hizmeti yanıt vermedi.');
    const data = await response.text();
    if (Buffer.byteLength(data) > 512 * 1024) throw Error('Eş bulma yanıtı çok büyük.');
    return JSON.parse(data);
  }
  post(path, body) {
    return this.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(signed(this.ledger, body)),
    });
  }
  async claim(username) {
    const body = ['turkcord.directory.claim.v1', this.ledger.id, username, issue()];
    const unavailable = msg('Kullanıcı adı doğrulanamadı. İnternet bağlantını kontrol edip yeniden dene.');
    let response;
    try {
      response = await this.fetch(this.url + '/v1/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(signed(this.ledger, body)),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      const result = await response.json();
      if (response.ok && result.username === username) return;
      if (response.status === 409 && ['username_taken', 'identity_has_username'].includes(result.error)) {
        const message =
          result.error === 'username_taken'
            ? msg('Bu kullanıcı adı alınmış. Başka bir ad seç veya kimlik yedeğini geri yükle.')
            : msg('Bu kimlik farklı bir kullanıcı adına kayıtlı. Yedeğinle kullandığın adı gir.');
        throw Object.assign(Error(message), { code: result.error });
      }
    } catch (err) {
      if (err.code === 'username_taken' || err.code === 'identity_has_username') throw err;
    }
    throw Error(unavailable);
  }
  async publish(profile, address) {
    if (this.closed || !this.url || this.publishing || Date.now() < this.nextPublish) return;
    const { id } = this.ledger,
      username = String(profile.username || '')
        .trim()
        .toLowerCase(),
      name = String(profile.name || '')
        .trim()
        .slice(0, 60);
    if (!/^([a-z0-9._]{2,32})$/.test(username) || !name) return;
    let advertised = { v: 1, id, direct: [], relay: null };
    try {
      if (address?.relay) advertised = destination(id, { v: 1, id, direct: [], relay: address.relay });
    } catch {}
    const now = issue();
    this.publishing = true;
    this.nextPublish = now + 30000;
    try {
      await this.post('/v1/publish', [DIRECTORY, id, username, name, advertised, now, now + DAY]);
      if (this.closed) return;
      this.directoryReady = true;
      this.nextPublish = now + 15 * 60000;
      this.emit('state');
    } catch {
      if (!this.closed) {
        this.directoryReady = false;
        this.emit('state');
      }
    } finally {
      this.publishing = false;
    }
  }
  async unpublish() {
    if (!this.url) return;
    this.directoryReady = false;
    try {
      await this.post('/v1/unpublish', [UNPUBLISH, this.ledger.id, issue()]);
    } catch {}
  }
  async search(query) {
    const q = String(query || '')
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9._-]{2,32}$/.test(q)) return [];
    const result = await this.request('/v1/search?q=' + encodeURIComponent(q));
    return (Array.isArray(result.records) ? result.records.slice(0, 20) : [])
      .map((r) => cleanRecord(r))
      .filter(Boolean);
  }
  async resolve(code) {
    if (!validCode(code)) throw Error('Arkadaş kodu geçersiz.');
    const result = cleanRecord((await this.request('/v1/friend/' + code)).record);
    if (!result || result.code !== code) throw Error('Arkadaş kimliği doğrulanamadı.');
    return result;
  }
  async hint(id) {
    if (!endpoint(id) || this.closed) return null;
    const now = issue(),
      known = this.hints.get(id);
    if (known && known.until > now) return known.value;
    try {
      const record = await this.resolve(friendCode(id));
      if (record.id !== id) return null;
      this.cacheHint(id, record.address, now + 60000);
      return record.address;
    } catch {
      this.cacheHint(id, null, now + 20000);
      return null;
    }
  }
  cacheHint(id, value, until) {
    this.hints.delete(id);
    this.hints.set(id, { value, until });
    if (this.hints.size > 128) this.hints.delete(this.hints.keys().next().value);
  }
  async shortenInvite(recipient, link, expires) {
    const code = inviteCode(),
      now = issue();
    await this.post('/v1/invite', [
      INVITE,
      this.ledger.id,
      recipient,
      code,
      now,
      Math.min(expires, now + 2 * DAY),
      link,
    ]);
    return code;
  }
  async resolveInvite(code) {
    if (!validCode(code)) throw Error('Davet kodu geçersiz.');
    const id = this.ledger.id,
      result = await this.request('/v1/invite/' + code + '?recipient=' + id);
    const link = cleanInvite(result.record, code, id);
    if (!link) throw Error('Bu davet bu kimliğe ait değil veya süresi doldu.');
    return link;
  }
  async initializeKeys() {
    if (this.keys) return this.keys;
    await sodium.ready;
    if (this.closed) throw Error('Eş aktarıcısı kapalı.');
    const seed = this.ledger.transportSeed();
    let pair;
    try {
      pair = sodium.crypto_sign_seed_keypair(seed);
      this.keys = {
        secret: sodium.crypto_sign_ed25519_sk_to_curve25519(pair.privateKey),
        public: sodium.crypto_sign_ed25519_pk_to_curve25519(pair.publicKey),
      };
      return this.keys;
    } finally {
      seed.fill(0);
      if (pair) sodium.memzero(pair.privateKey);
    }
  }
  tick() {
    if (this.closed || !this.url || this.socket || !this.Socket || this.nextDial > issue()) return;
    const id = this.ledger.id,
      nonce = base64(randomBytes(24)),
      issued = issue(),
      proof = signed(this.ledger, [SOCKET, id, nonce, issued]);
    const url = new URL(this.url.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') + '/v1/socket');
    for (const [key, value] of Object.entries({ id, nonce, issued, signature: proof.signature }))
      url.searchParams.set(key, String(value));
    let ws;
    try {
      ws = new this.Socket(url);
    } catch {
      this.nextDial = issue() + 10000;
      return;
    }
    this.socket = ws;
    this.phase = 'connecting';
    this.nextDial = issue() + 10000;
    const fail = () => this.disconnected(ws);
    ws.addEventListener('open', () => {
      if (this.closed || ws !== this.socket) {
        ws.close();
        return;
      }
      this.phase = 'ready';
      this.emit('state');
    });
    ws.addEventListener('message', (event) => {
      if (ws === this.socket && !this.closed) void this.receive(event.data).catch(() => {});
    });
    ws.addEventListener('close', fail, { once: true });
    ws.addEventListener(
      'error',
      () => {
        try {
          ws.close();
        } catch {}
        fail();
      },
      { once: true }
    );
  }
  disconnected(ws) {
    if (ws !== this.socket) return;
    this.socket = null;
    this.phase = 'offline';
    this.nextDial = issue() + 10000;
    for (const [mid, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(Error('Eş aktarıcısı bağlantısı kesildi.'));
      this.pending.delete(mid);
    }
    if (!this.closed) this.emit('state');
  }
  async envelope(to, mid, payload) {
    if (!endpoint(to) || to === this.ledger.id) throw Error('Geçersiz eş.');
    await this.initializeKeys();
    const id = this.ledger.id,
      plain = bytes([PAYLOAD, id, to, mid, issue(), payload]);
    if (plain.length > MAX_PACKET) throw Error('Eş aktarıcı paketi çok büyük.');
    try {
      const publicKey = sodium.crypto_sign_ed25519_pk_to_curve25519(Buffer.from(to, 'hex'));
      const cipher = base64(sodium.crypto_box_seal(plain, publicKey));
      return {
        type: 'packet',
        to,
        mid,
        cipher,
        signature: signed(this.ledger, [PACKET, id, to, mid, cipher]).signature,
      };
    } finally {
      plain.fill(0);
    }
  }
  async transmit(to, mid, payload) {
    const envelope = await this.envelope(to, mid, payload);
    if (!this.ready || this.socket.bufferedAmount > 1024 * 1024)
      throw Error('Eş aktarıcısı çevrim dışı veya meşgul.');
    this.socket.send(JSON.stringify(envelope));
  }
  async send(to, packet) {
    if (!this.ready || this.closed || this.pending.size >= MAX_PENDING)
      throw Error('Eş aktarıcısı çevrim dışı veya meşgul.');
    const mid = base64(randomBytes(18)),
      started = performance.now();
    let settle;
    const receipt = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(mid)) reject(Error('Eş aktarıcı yanıtı zaman aşımına uğradı.'));
      }, 7000);
      settle = { resolve, reject, timer, to, started };
      this.pending.set(mid, settle);
    });
    // Install the rejection handler before asynchronously encrypting/sending.
    void receipt.catch(() => {});
    try {
      await this.transmit(to, mid, { type: 'data', packet });
    } catch (e) {
      if (this.pending.delete(mid)) {
        clearTimeout(settle.timer);
        settle.reject(e);
      }
    }
    return receipt;
  }
  async receive(raw) {
    if (typeof raw !== 'string' || raw.length > 384 * 1024) return;
    let frame;
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }
    if (frame?.type === 'unavailable') {
      const entry = this.pending.get(frame.mid);
      if (entry && entry.to === frame.to) {
        this.pending.delete(frame.mid);
        clearTimeout(entry.timer);
        entry.reject(Error('Arkadaşının bağlantısı şu anda açık değil.'));
      }
      return;
    }
    const { from, mid, cipher, signature } = frame || {},
      id = this.ledger.id;
    if (
      frame?.type !== 'packet' ||
      !endpoint(from) ||
      from === id ||
      typeof mid !== 'string' ||
      !/^[A-Za-z0-9_-]{16,80}$/.test(mid) ||
      typeof cipher !== 'string' ||
      cipher.length > Math.ceil((MAX_CIPHER * 4) / 3) ||
      typeof signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      !verify(
        null,
        bytes([PACKET, from, id, mid, cipher]),
        publicKey(from),
        Buffer.from(signature, 'base64url')
      )
    )
      return;
    const keys = await this.initializeKeys();
    let plain, body;
    try {
      plain = sodium.crypto_box_seal_open(Buffer.from(cipher, 'base64url'), keys.public, keys.secret);
      body = JSON.parse(Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength).toString('utf8'));
    } finally {
      if (plain) sodium.memzero(plain);
    }
    const now = issue();
    if (
      !Array.isArray(body) ||
      body.length !== 6 ||
      body[0] !== PAYLOAD ||
      body[1] !== from ||
      body[2] !== id ||
      body[3] !== mid ||
      !Number.isSafeInteger(body[4]) ||
      Math.abs(now - body[4]) > 120000
    )
      return;
    const value = body[5];
    if (value?.type === 'ack') {
      const entry = this.pending.get(value.mid);
      if (entry?.to === from) {
        this.pending.delete(value.mid);
        clearTimeout(entry.timer);
        entry.resolve({
          path: 'https-relay',
          rttMs: Math.round(performance.now() - entry.started),
          lostPackets: null,
        });
      }
      return;
    }
    if (
      value?.type !== 'data' ||
      !value.packet ||
      Array.isArray(value.packet) ||
      typeof value.packet !== 'object'
    )
      return;
    for (const [key, until] of this.seen) {
      if (until < now) this.seen.delete(key);
      else break;
    }
    const key = from + '/' + mid;
    if (!this.seen.has(key)) {
      this.seen.set(key, now + 120000);
      if (this.seen.size > 1024) this.seen.delete(this.seen.keys().next().value);
      this.emit('packet', { peerId: from, payload: value.packet });
    }
    await this.transmit(from, base64(randomBytes(18)), { type: 'ack', mid }).catch(() => {});
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    const ws = this.socket;
    if (ws) {
      this.disconnected(ws);
      try {
        ws.close();
      } catch {}
    }
    if (this.keys) {
      sodium.memzero(this.keys.secret);
      this.keys = null;
    }
    this.removeAllListeners();
  }
}
module.exports = { CoordinationClient, friendCode, inviteCode, validCode, cleanRecord, cleanInvite };
