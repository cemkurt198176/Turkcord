'use strict';
const { msg } = require('./app/locale-format.mjs');

const { DatabaseSync } = require('node:sqlite');
const { createHash, createPublicKey, sign, verify } = require('node:crypto');
const sodium = require('./vendor/peer-mail/wrappers.cjs');
const mailReady = sodium.ready;
const MAX_PAYLOAD = 32768,
  MAX_CIPHER = MAX_PAYLOAD + 48;
const DAY = 86400000,
  TTL = 3 * DAY,
  CLOCK_SKEW = 300000;
const HEX = /^[0-9a-f]{64}$/;
const DOMAIN = 'turkcord.mail.v1';
function check(ok, message) {
  if (!ok) throw Error(message);
}
function key(id) {
  return typeof id === 'string' && HEX.test(id);
}
function tuple(...fields) {
  return Buffer.from(JSON.stringify(fields));
}
function digest(...fields) {
  return createHash('sha256')
    .update(tuple(...fields))
    .digest('hex');
}
function envelopeId(f) {
  return digest(DOMAIN, f.sender, f.to, f.relay, f.tag);
}
function envelopeBytes(f) {
  return tuple(DOMAIN, f.id, f.tag, f.sender, f.to, f.relay, f.expires, f.ciphertext);
}
function checkEnvelope(f) {
  check(
    f &&
      typeof f === 'object' &&
      !Array.isArray(f) &&
      Object.keys(f).length === 9 &&
      f.v === 1 &&
      key(f.id) &&
      key(f.sender) &&
      key(f.to) &&
      key(f.relay) &&
      key(f.tag) &&
      f.sender !== f.to &&
      f.sender !== f.relay &&
      f.to !== f.relay &&
      Number.isSafeInteger(f.expires) &&
      f.expires > Date.now() &&
      f.expires <= Date.now() + TTL + CLOCK_SKEW &&
      typeof f.ciphertext === 'string' &&
      f.ciphertext.length <= Math.ceil((MAX_CIPHER * 4) / 3) &&
      /^[A-Za-z0-9_-]+$/.test(f.ciphertext) &&
      typeof f.signature === 'string' &&
      /^[A-Za-z0-9_-]{86}$/.test(f.signature) &&
      f.id === envelopeId(f),
    msg('Posta zarfı geçersiz veya süresi dolmuş.')
  );
  const sig = Buffer.from(f.signature, 'base64url');
  const publicKey = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(f.sender, 'hex').toString('base64url') },
    format: 'jwk',
  });
  check(
    sig.toString('base64url') === f.signature && verify(null, envelopeBytes(f), publicKey, sig),
    msg('Posta imzası geçersiz.')
  );
}
class PeerMail {
  // Construct after mailReady. SQLite stores only sealed envelopes plus routing and explicit local preferences.
  constructor(file, ledger) {
    check(typeof sodium.crypto_box_seal === 'function', msg('Posta şifrelemesi hazır değil.'));
    this.ledger = ledger;
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`
        PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA max_page_count=16384;
        CREATE TABLE IF NOT EXISTS options(singleton INTEGER PRIMARY KEY CHECK(singleton=1),serve INTEGER NOT NULL);
        INSERT OR IGNORE INTO options VALUES(1,0);
        CREATE TABLE IF NOT EXISTS relays(peer TEXT PRIMARY KEY,generation TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS subscribers(peer TEXT PRIMARY KEY,generation TEXT NOT NULL,until_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS spool(id TEXT PRIMARY KEY,sender TEXT NOT NULL,recipient TEXT NOT NULL,
          sender_gen TEXT NOT NULL, recipient_gen TEXT NOT NULL, expires INTEGER NOT NULL, envelope TEXT NOT NULL, bytes INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS inbox ON spool(recipient,expires,id);
      `);
      this.clean();
      this.cleanupTimer = setInterval(() => {
        try {
          this.clean();
        } catch {}
      }, 5 * 60000);
      this.cleanupTimer.unref();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close() {
    clearInterval(this.cleanupTimer);
    this.db.close();
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  settings() {
    return {
      serve: Boolean(this.db.prepare('SELECT serve FROM options WHERE singleton=1').get().serve),
      relays: this.db
        .prepare('SELECT * FROM relays ORDER BY peer')
        .all()
        .filter((r) => this.ledger.generation(r.peer) === r.generation)
        .map((r) => r.peer),
    };
  }
  configure({ serve, relays }) {
    check(
      typeof serve === 'boolean' &&
        Array.isArray(relays) &&
        relays.length <= 4 &&
        new Set(relays).size === relays.length &&
        relays.every((id) => key(id) && this.ledger.trusted(id)),
      msg('Yalnızca onaylı arkadaşlar posta düğümü olabilir.')
    );
    this.tx(() => {
      this.db.prepare('UPDATE options SET serve=? WHERE singleton=1').run(Number(serve));
      this.db.exec('DELETE FROM relays;');
      for (const id of relays)
        this.db.prepare('INSERT INTO relays VALUES(?,?)').run(id, this.ledger.generation(id));
      if (!serve) this.db.exec('DELETE FROM spool; DELETE FROM subscribers;');
    });
    return this.settings();
  }
  enroll(authRecipient) {
    check(
      this.settings().serve && this.ledger.trusted(authRecipient),
      msg('Posta kutusu kapalı veya eş yetkisiz.')
    );
    this.db
      .prepare(
        `INSERT INTO subscribers VALUES(?,?,?) ON CONFLICT(peer) DO UPDATE SET
      generation=excluded.generation,until_at=excluded.until_at`
      )
      .run(authRecipient, this.ledger.generation(authRecipient), Date.now() + 30 * DAY);
  }
  unenroll(authRecipient) {
    check(key(authRecipient), msg('Geçersiz eş.'));
    this.tx(() => {
      this.db.prepare('DELETE FROM subscribers WHERE peer=?').run(authRecipient);
      this.db.prepare('DELETE FROM spool WHERE recipient=?').run(authRecipient);
    });
  }
  seal(relayId, to, payload, logicalId) {
    check(
      this.settings().relays.includes(relayId) && this.ledger.trusted(to) && to !== relayId,
      msg('Yetkisiz alıcı veya posta düğümü.')
    );
    check(
      typeof logicalId === 'string' &&
        /^[\x21-\x7e]{1,150}$/.test(logicalId) &&
        payload &&
        typeof payload === 'object',
      msg('Geçersiz ileti.')
    );
    const generation = this.ledger.generation(to);
    const plain = tuple(DOMAIN, generation, logicalId, payload);
    try {
      check(plain.length <= MAX_PAYLOAD, msg('Posta içeriği çok büyük.'));
      const publicKey = sodium.crypto_sign_ed25519_pk_to_curve25519(Buffer.from(to, 'hex'));
      const ciphertext = Buffer.from(sodium.crypto_box_seal(plain, publicKey)).toString('base64url');
      const f = {
        v: 1,
        tag: digest(DOMAIN, generation, logicalId),
        sender: this.ledger.id,
        to,
        relay: relayId,
        expires: Date.now() + TTL,
        ciphertext,
      };
      f.id = envelopeId(f);
      f.signature = sign(null, envelopeBytes(f), this.ledger.signingKey()).toString('base64url');
      return f;
    } finally {
      plain.fill(0);
    }
  }
  clean() {
    this.db.prepare('DELETE FROM spool WHERE expires<=?').run(Date.now());
    this.db.prepare('DELETE FROM subscribers WHERE until_at<=?').run(Date.now());
  }
  deposit(authSender, f) {
    check(
      this.settings().serve &&
        this.ledger.trusted(authSender) &&
        f?.sender === authSender &&
        f.relay === this.ledger.id &&
        this.ledger.trusted(f.to),
      msg('İletme yetkisi yok.')
    );
    checkEnvelope(f);
    return this.tx(() => {
      this.clean();
      const receiverGen = this.ledger.generation(f.to),
        senderGen = this.ledger.generation(authSender);
      const sub = this.db.prepare('SELECT generation FROM subscribers WHERE peer=?').get(f.to);
      check(sub?.generation === receiverGen, msg('Alıcı posta kutusunu etkinleştirmedi.'));
      const exists = this.db.prepare('SELECT 1 FROM spool WHERE id=?').get(f.id);
      if (exists) return false;
      const frame = JSON.stringify(f),
        bytes = Buffer.byteLength(frame);
      const counts = this.db
        .prepare(
          `SELECT count(*) AS total,coalesce(sum(bytes),0) AS size,
        coalesce(sum(CASE WHEN sender=? THEN bytes ELSE 0 END),0) AS from_bytes,
        coalesce(sum(CASE WHEN recipient=? THEN bytes ELSE 0 END),0) AS to_bytes,
        coalesce(sum(CASE WHEN sender=? AND recipient=? THEN 1 ELSE 0 END),0) AS pair_count FROM spool`
        )
        .get(authSender, f.to, authSender, f.to);
      check(
        counts.total < 2048 &&
          counts.size + bytes <= 16 * 1024 * 1024 &&
          counts.from_bytes + bytes <= 1024 * 1024 &&
          counts.to_bytes + bytes <= 4 * 1024 * 1024 &&
          counts.pair_count < 64,
        msg('Posta saklama kotası dolu.')
      );
      this.db
        .prepare('INSERT INTO spool VALUES(?,?,?,?,?,?,?,?)')
        .run(f.id, authSender, f.to, senderGen, receiverGen, f.expires, frame, bytes);
      return true;
    });
  }
  pull(authRecipient, limit = 4, offset = 0) {
    check(
      this.settings().serve &&
        this.ledger.trusted(authRecipient) &&
        Number.isInteger(limit) &&
        limit > 0 &&
        limit <= 8 &&
        Number.isInteger(offset) &&
        offset >= 0 &&
        offset <= 2048,
      msg('Posta alma yetkisi yok.')
    );
    return this.tx(() => {
      this.clean();
      const generation = this.ledger.generation(authRecipient);
      check(
        this.db.prepare('SELECT generation FROM subscribers WHERE peer=?').get(authRecipient)?.generation ===
          generation,
        msg('Posta kutusu etkin değil.')
      );
      const result = [];
      for (const row of this.db
        .prepare(
          'SELECT id,sender,sender_gen,recipient_gen,envelope FROM spool WHERE recipient=? ORDER BY expires,id LIMIT 16 OFFSET ?'
        )
        .all(authRecipient, offset)) {
        if (generation !== row.recipient_gen || this.ledger.generation(row.sender) !== row.sender_gen) {
          this.db.prepare('DELETE FROM spool WHERE id=?').run(row.id);
        } else {
          result.push(JSON.parse(row.envelope));
          if (result.length === limit) break;
        }
      }
      return result;
    });
  }
  open(authRelay, f) {
    check(
      this.settings().relays.includes(authRelay) &&
        f?.to === this.ledger.id &&
        f.relay === authRelay &&
        this.ledger.trusted(f.sender),
      msg('Güvenilmeyen posta düğümü veya gönderen.')
    );
    checkEnvelope(f);
    const seed = this.ledger.transportSeed();
    let pair, secret, plain;
    try {
      pair = sodium.crypto_sign_seed_keypair(seed);
      secret = sodium.crypto_sign_ed25519_sk_to_curve25519(pair.privateKey);
      const publicKey = sodium.crypto_sign_ed25519_pk_to_curve25519(pair.publicKey);
      plain = sodium.crypto_box_seal_open(Buffer.from(f.ciphertext, 'base64url'), publicKey, secret);
      const [domain, generation, logicalId, payload] = JSON.parse(
        Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength).toString('utf8')
      );
      check(
        domain === DOMAIN &&
          generation === this.ledger.generation(f.sender) &&
          typeof logicalId === 'string' &&
          digest(DOMAIN, generation, logicalId) === f.tag &&
          payload &&
          typeof payload === 'object',
        msg('Eski veya geçersiz posta yetkisi.')
      );
      return { id: f.id, sender: f.sender, payload };
    } finally {
      seed.fill(0);
      if (pair) sodium.memzero(pair.privateKey);
      if (secret) sodium.memzero(secret);
      if (plain) sodium.memzero(plain);
    }
  }
  ack(authRecipient, id) {
    check(this.settings().serve && this.ledger.trusted(authRecipient) && key(id), msg('Geçersiz posta onayı.'));
    return Boolean(
      this.db
        .prepare('DELETE FROM spool WHERE id=? AND recipient=? AND recipient_gen=?')
        .run(id, authRecipient, this.ledger.generation(authRecipient)).changes
    );
  }
}
module.exports = { PeerMail, mailReady };
