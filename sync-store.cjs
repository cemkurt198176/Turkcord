'use strict';
const { msg } = require('./app/locale-format.mjs');
const { DatabaseSync } = require('node:sqlite');
const {
  randomUUID,
  generateKeyPairSync,
  sign,
  verify,
  createPublicKey,
  createPrivateKey,
} = require('node:crypto');
const { validAttachmentSize } = require('./app/attachment-limits.mjs');
const { previousNamespace } = require('./profile-compat.cjs');

// V1 peers verify this exact domain and chain each signature into the next
// event. Changing it would invalidate old history and split mixed-version rooms.
const HISTORY_DOMAIN = previousNamespace + '.history.v1';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SEGMENT = '[A-Za-z0-9_.:-]{1,160}';
const SCOPE = new RegExp('^(?:dm/' + SEGMENT + '|server/' + SEGMENT + '/' + SEGMENT + ')$');
const FRAME_BUDGET = 14100,
  MAX_EVENT = 12000,
  MAX_ROWS = 32;
function requireValue(ok, message) {
  if (!ok) throw Error(message);
}
function validScope(scope) {
  requireValue(typeof scope === 'string' && SCOPE.test(scope), msg('Geçersiz konuşma kapsamı.'));
}
function integer(n) {
  return Number.isSafeInteger(n) && n >= 0 && n <= 2 ** 48;
}
function field(value, max, optional = false) {
  if (optional && (value === undefined || value === null)) return '';
  requireValue(
    typeof value === 'string' && Buffer.byteLength(value) <= max,
    msg('Mesaj alanı geçersiz veya çok büyük.')
  );
  return value;
}
function checkedPayload(op, raw) {
  requireValue(raw && typeof raw === 'object' && !Array.isArray(raw), msg('Geçersiz mesaj kaydı.'));
  if (op === 'create') {
    const p = { text: field(raw.text ?? '', 9000) };
    for (const [key, limit] of [
      ['reply', 180],
      ['sticker', 100],
      ['animation', 100],
    ]) {
      const value = field(raw[key], limit, true);
      if (value) p[key] = value;
    }
    if (raw.attachment) {
      const a = raw.attachment;
      requireValue(integer(a.size) && UUID.test(a.key), msg('Geçersiz yerel ek.'));
      p.attachment = { key: a.key, name: field(a.name, 768), type: field(a.type, 256), size: a.size };
      if (a.sensitive === true) p.attachment.sensitive = true;
      if (a.digest !== undefined) {
        requireValue(typeof a.digest === 'string' && /^[a-f0-9]{64}$/.test(a.digest), msg('Geçersiz ek özeti.'));
        p.attachment.digest = a.digest;
      }
    }
    requireValue(p.text.trim() || p.sticker || p.animation || p.attachment, msg('Mesaj boş.'));
    return p;
  }
  if (op === 'delete') return {};
  if (op === 'edit') {
    const text = field(raw.text, 9000);
    requireValue(text.trim(), msg('Mesaj boş.'));
    return { text };
  }
  if (op === 'thread') return { thread: field(raw.thread, 160) };
  requireValue(typeof raw.enabled === 'boolean', msg('Geçersiz durum değişikliği.'));
  if (op === 'pin') return { enabled: raw.enabled };
  if (op === 'react') {
    const emoji = field(raw.emoji, 96);
    requireValue(emoji && !Object.hasOwn(Object.prototype, emoji), msg('Geçersiz tepki.'));
    return { emoji, enabled: raw.enabled };
  }
  throw Error(msg('Bilinmeyen mesaj işlemi.'));
}
function canonical(event) {
  // Fixed field order and normalized payload. The domain/version is part of the signed bytes.
  return JSON.stringify([
    HISTORY_DOMAIN,
    event.scope,
    event.origin,
    event.actor,
    event.publicKey,
    event.seq,
    event.previous,
    event.clock,
    event.at,
    event.target,
    event.op,
    event.payload,
  ]);
}
function normalized(raw, scope) {
  requireValue(raw?.v === 1 && raw.scope === scope, msg('Senkronizasyon kapsamı uyuşmuyor.'));
  requireValue(
    UUID.test(raw.actor) &&
      UUID.test(raw.origin) &&
      integer(raw.seq) &&
      raw.seq > 0 &&
      integer(raw.clock) &&
      raw.clock >= raw.seq &&
      integer(raw.at),
    msg('Geçersiz kayıt başlığı.')
  );
  const pk = field(raw.publicKey, 80),
    sig = field(raw.signature, 96),
    target = field(raw.target, 128);
  const [owner, creator, number, ...extra] = target.split(':');
  requireValue(
    UUID.test(owner) && UUID.test(creator) && /^[1-9][0-9]{0,14}$/.test(number) && !extra.length,
    msg('Geçersiz mesaj kimliği.')
  );
  if (raw.op === 'create')
    requireValue(target === raw.actor + ':' + raw.origin + ':' + raw.seq, msg('Mesaj kimliği yazara ait değil.'));
  if (['edit', 'delete'].includes(raw.op))
    requireValue(owner === raw.actor, msg('Yalnızca yazar bu mesajı değiştirebilir.'));
  const payload = checkedPayload(raw.op, raw.payload),
    previous = field(raw.previous, 96);
  requireValue(raw.seq === 1 ? previous === '' : previous.length === 88, msg('Geçersiz önceki kayıt başvurusu.'));
  const e = {
    v: 1,
    scope,
    origin: raw.origin,
    actor: raw.actor,
    publicKey: pk,
    seq: raw.seq,
    previous,
    clock: raw.clock,
    at: raw.at,
    target,
    op: raw.op,
    payload,
    signature: sig,
  };
  requireValue(Buffer.byteLength(JSON.stringify(e)) <= MAX_EVENT, msg('Mesaj işlemi çok büyük.'));
  const keyDer = Buffer.from(pk, 'base64'),
    signature = Buffer.from(sig, 'base64');
  requireValue(
    keyDer.toString('base64') === pk && signature.length === 64 && signature.toString('base64') === sig,
    msg('Geçersiz kayıt kodlaması.')
  );
  const pub = createPublicKey({ key: keyDer, type: 'spki', format: 'der' });
  requireValue(
    pub.asymmetricKeyType === 'ed25519' &&
      pub.export({ format: 'der', type: 'spki' }).equals(keyDer) &&
      verify(null, Buffer.from(canonical(e)), pub, signature),
    msg('Kayıt imzası geçersiz.')
  );
  return e;
}

class HistoryStore {
  constructor(file, actor, networkKey = null, openDatabase = path => new DatabaseSync(path)) {
    requireValue(UUID.test(actor), msg('Yerel eş kimliği geçersiz.'));
    this.db = openDatabase(file);
    this.actor = actor;
    this.sql = new Map();
    if (networkKey)
      this.db.exec(
        'PRAGMA max_page_count=262144; CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY,target TEXT NOT NULL)'
      );
    this.db.exec(`
   PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS device(id INTEGER PRIMARY KEY CHECK(id=1),actor TEXT NOT NULL,origin TEXT NOT NULL,private_key BLOB NOT NULL,public_key TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS heads(scope TEXT,origin TEXT,actor TEXT NOT NULL,pub TEXT NOT NULL,seq INTEGER NOT NULL,clock INTEGER NOT NULL,PRIMARY KEY(scope,origin)) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS events(scope TEXT,origin TEXT,seq INTEGER,data TEXT NOT NULL,PRIMARY KEY(scope,origin,seq)) WITHOUT ROWID;
   CREATE TABLE IF NOT EXISTS messages(scope TEXT,id TEXT,created INTEGER,root TEXT,deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(scope,id)) WITHOUT ROWID;
   CREATE INDEX IF NOT EXISTS by_time ON messages(scope,created,id) WHERE root IS NOT NULL AND deleted=0;
   CREATE TABLE IF NOT EXISTS registers(scope TEXT,id TEXT,kind TEXT,attribute TEXT,actor TEXT,value TEXT NOT NULL,clock INTEGER NOT NULL,origin TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(scope,id,kind,attribute,actor)) WITHOUT ROWID;
  `);
    try {
      this.tx(() => {
        let d = this.stmt('SELECT * FROM device WHERE id=1').get();
        if (!d) {
          const key = networkKey
            ? { privateKey: networkKey, publicKey: createPublicKey(networkKey) }
            : generateKeyPairSync('ed25519');
          const pk = key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
          this.stmt('INSERT INTO device VALUES(1,?,?,?,?)').run(
            actor,
            randomUUID(),
            networkKey ? Buffer.alloc(0) : key.privateKey.export({ format: 'der', type: 'pkcs8' }),
            pk
          );
          d = this.stmt('SELECT * FROM device WHERE id=1').get();
        }
        requireValue(d.actor === actor, msg('Geçmiş başka bir yerel eş kimliğine ait.'));
        if (networkKey)
          requireValue(
            createPublicKey(networkKey).export({ format: 'der', type: 'spki' }).toString('base64') ===
              d.public_key,
            msg('Ağ geçmişi anahtarı eşleşmiyor.')
          );
        this.origin = d.origin;
        this.publicKey = d.public_key;
        this.privateKey =
          networkKey || createPrivateKey({ key: Buffer.from(d.private_key), format: 'der', type: 'pkcs8' });
      });
    } catch (err) {
      this.db.close();
      throw err;
    }
  }
  stmt(sql) {
    if (!this.sql.has(sql)) this.sql.set(sql, this.db.prepare(sql));
    return this.sql.get(sql);
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  close() {
    this.privateKey = null;
    this.db.close();
  }
  identity() {
    return { actor: this.actor, origin: this.origin, publicKey: this.publicKey };
  }
  // Sign only the enrollment/login transcript, never arbitrary caller-supplied bytes.
  proveDevice({ audience, nonce, expiresAt } = {}) {
    const origin = new URL(audience);
    requireValue(
      origin.protocol === 'https:' && origin.origin === audience && audience.length <= 256,
      msg('Geçersiz bağlantı hizmeti.')
    );
    requireValue(
      typeof nonce === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(nonce),
      msg('Geçersiz doğrulama isteği.')
    );
    const now = Date.now();
    requireValue(
      Number.isSafeInteger(expiresAt) && expiresAt > now && expiresAt <= now + 120000,
      msg('Doğrulama isteğinin süresi geçersiz.')
    );
    const identity = this.identity();
    const proof = JSON.stringify([
      'turkcord.rendezvous.v1',
      audience,
      nonce,
      expiresAt,
      identity.actor,
      identity.origin,
      identity.publicKey,
    ]);
    return {
      ...identity,
      audience,
      nonce,
      expiresAt,
      signature: sign(null, Buffer.from(proof), this.privateKey).toString('base64'),
    };
  }
  scopes() {
    return this.stmt('SELECT DISTINCT scope FROM heads ORDER BY scope')
      .all()
      .map((row) => row.scope);
  }
  head(scope, origin) {
    validScope(scope);
    requireValue(UUID.test(origin), msg('Geçersiz kaynak.'));
    return this.stmt('SELECT seq FROM heads WHERE scope=? AND origin=?').get(scope, origin)?.seq || 0;
  }
  proof(scope, origin, seq) {
    validScope(scope);
    requireValue(UUID.test(origin) && integer(seq), msg('Geçersiz imleç.'));
    if (seq === 0) return '';
    const row = this.stmt('SELECT data FROM events WHERE scope=? AND origin=? AND seq=?').get(
      scope,
      origin,
      seq
    );
    return row ? JSON.parse(row.data).signature : null;
  }
  heads(scope, after = '') {
    validScope(scope);
    requireValue(after === '' || UUID.test(after), msg('Geçersiz katalog imleci.'));
    return this.stmt('SELECT origin,seq FROM heads WHERE scope=? AND origin>? ORDER BY origin LIMIT 32')
      .all(scope, after)
      .map((r) => ({ ...r, proof: this.proof(scope, r.origin, r.seq) }));
  }
  batch(scope, origin, after) {
    validScope(scope);
    requireValue(UUID.test(origin) && integer(after), msg('Geçersiz sıra numarası.'));
    const result = [];
    let bytes = 2;
    for (const r of this.stmt(
      'SELECT data FROM events WHERE scope=? AND origin=? AND seq>? ORDER BY seq LIMIT 32'
    ).iterate(scope, origin, after)) {
      bytes += Buffer.byteLength(r.data) + 1;
      if (bytes > FRAME_BUDGET) break;
      result.push(JSON.parse(r.data));
    }
    return result;
  }
  write(scope, op, target, raw, intent = null) {
    validScope(scope);
    const payload = checkedPayload(op, raw);
    // Previously committed metadata remains readable. Bound new local files
    // separately from validating the signatures on existing journal events.
    if (op === 'create' && payload.attachment)
      requireValue(validAttachmentSize(payload.attachment.size), msg('Bir dosya en fazla 100 MB olabilir.'));
    return this.tx(() => {
      if (intent) {
        const prior = this.stmt('SELECT target FROM intents WHERE id=?').get(intent);
        if (prior) return prior.target;
      }
      const seq = this.head(scope, this.origin) + 1;
      const clock = this.stmt('SELECT COALESCE(MAX(clock),0)+1 AS n FROM heads WHERE scope=?').get(scope).n;
      if (op === 'create') target = this.actor + ':' + this.origin + ':' + seq;
      else
        requireValue(
          this.stmt('SELECT 1 FROM messages WHERE scope=? AND id=? AND root IS NOT NULL AND deleted=0').get(
            scope,
            target
          ),
          msg('Mesaj bulunamadı.')
        );
      const previous = this.proof(scope, this.origin, seq - 1);
      const e = {
        v: 1,
        scope,
        ...this.identity(),
        seq,
        previous,
        clock,
        at: Date.now(),
        target,
        op,
        payload,
      };
      e.signature = sign(null, Buffer.from(canonical(e)), this.privateKey).toString('base64');
      this.insert(normalized(e, scope));
      if (intent) this.stmt('INSERT INTO intents VALUES(?,?)').run(intent, target);
      return target;
    });
  }
  // Caller must verify current membership and the historical origin/key binding BEFORE applying.
  apply(scope, raw) {
    validScope(scope);
    requireValue(
      Array.isArray(raw) &&
        raw.length > 0 &&
        raw.length <= MAX_ROWS &&
        Buffer.byteLength(JSON.stringify(raw)) <= FRAME_BUDGET,
      msg('Geçersiz geçmiş paketi.')
    );
    const events = raw.map((e) => normalized(e, scope));
    return this.tx(() => {
      let changed = 0;
      for (const e of events) {
        const current = this.stmt('SELECT actor,pub,seq,clock FROM heads WHERE scope=? AND origin=?').get(
          scope,
          e.origin
        );
        if (current)
          requireValue(current.actor === e.actor && current.pub === e.publicKey, msg('Kaynak kimliği çakıştı.'));
        if (current && e.seq <= current.seq) {
          const prior = this.stmt('SELECT data FROM events WHERE scope=? AND origin=? AND seq=?').get(
            scope,
            e.origin,
            e.seq
          );
          requireValue(prior && prior.data === JSON.stringify(e), msg('Geçmiş çakışması.'));
          continue;
        }
        requireValue(e.origin !== this.origin, msg('Yerel kopya kimliği başka bir eşte kullanılıyor.'));
        requireValue(e.seq === (current?.seq || 0) + 1, msg('Eksik kayıt aralığı.'));
        requireValue(e.previous === this.proof(scope, e.origin, e.seq - 1), msg('Kaynak geçmişi ayrıştı.'));
        requireValue(e.clock > (current?.clock || 0), msg('Kaynak saati geriye gitti.'));
        this.insert(e);
        changed++;
      }
      return changed;
    });
  }
  insert(e) {
    this.stmt('INSERT INTO events VALUES(?,?,?,?)').run(e.scope, e.origin, e.seq, JSON.stringify(e));
    this.stmt(
      'INSERT INTO heads VALUES(?,?,?,?,?,?) ON CONFLICT(scope,origin) DO UPDATE SET seq=excluded.seq,clock=excluded.clock'
    ).run(e.scope, e.origin, e.actor, e.publicKey, e.seq, e.clock);
    if (e.op === 'create') {
      const body = {
        ...e.payload,
        id: e.target,
        author: e.actor === this.actor ? 'me' : e.actor,
        at: e.at,
        reactions: {},
      };
      if (body.attachment && e.origin !== this.origin)
        body.attachment = {
          ...body.attachment,
          key: 'remote:' + e.origin + ':' + body.attachment.key,
          remote: true,
        };
      this.stmt(
        'INSERT INTO messages(scope,id,created,root) VALUES(?,?,?,?) ON CONFLICT(scope,id) DO UPDATE SET created=excluded.created,root=excluded.root'
      ).run(e.scope, e.target, e.at, JSON.stringify(body));
      return;
    }
    if (e.op === 'delete') {
      this.stmt(
        'INSERT INTO messages(scope,id,deleted) VALUES(?,?,1) ON CONFLICT(scope,id) DO UPDATE SET deleted=1'
      ).run(e.scope, e.target);
      return;
    }
    const val = e.op === 'edit' ? e.payload.text : e.op === 'thread' ? e.payload.thread : e.payload.enabled;
    this.stmt(
      `INSERT INTO registers VALUES(?,?,?,?,?,?,?,?,?)
   ON CONFLICT(scope,id,kind,attribute,actor) DO UPDATE SET value=excluded.value,clock=excluded.clock,origin=excluded.origin,seq=excluded.seq
   WHERE (excluded.clock,excluded.origin,excluded.seq)>(registers.clock,registers.origin,registers.seq)`
    ).run(
      e.scope,
      e.target,
      e.op,
      e.payload.emoji || '',
      e.op === 'react' ? e.actor : '',
      JSON.stringify(val),
      e.clock,
      e.origin,
      e.seq
    );
  }
  view(scope, rows) {
    return rows.map(({ id, root }) => {
      const m = JSON.parse(root);
      m.ownReactions = [];
      const regs = this.stmt('SELECT kind,attribute,actor,value FROM registers WHERE scope=? AND id=?').all(
        scope,
        id
      );
      for (const r of regs) {
        const value = JSON.parse(r.value);
        if (r.kind === 'edit') {
          m.text = value;
          m.edited = true;
        } else if (r.kind === 'pin') m.pinned = value;
        else if (r.kind === 'thread') m.thread = value;
        else if (r.kind === 'react' && value) {
          m.reactions[r.attribute] = (m.reactions[r.attribute] || 0) + 1;
          if (r.actor === this.actor) m.ownReactions.push(r.attribute);
        }
      }
      return m;
    });
  }
  message(scope, id) {
    validScope(scope);
    field(id, 128);
    const row = this.stmt(
      'SELECT id,root FROM messages WHERE scope=? AND id=? AND root IS NOT NULL AND deleted=0'
    ).get(scope, id);
    return row ? this.view(scope, [row])[0] : null;
  }
  project(scope) {
    validScope(scope);
    return this.view(
      scope,
      this.stmt(
        'SELECT id,root FROM messages WHERE scope=? AND root IS NOT NULL AND deleted=0 ORDER BY created,id'
      ).all(scope)
    );
  }
  page(scope, before = null, limit = 60) {
    validScope(scope);
    requireValue(Number.isInteger(limit) && limit > 0 && limit <= 200, msg('Geçersiz sayfa boyutu.'));
    if (before) requireValue(integer(before.at) && typeof before.id === 'string', msg('Geçersiz sayfa imleci.'));
    const rows = this.stmt(
      'SELECT id,root FROM messages WHERE scope=? AND root IS NOT NULL AND deleted=0 AND (created,id)<(?,?) ORDER BY created DESC,id DESC LIMIT ?'
    ).all(scope, before?.at ?? 2 ** 48, before?.id ?? '~', limit);
    return this.view(scope, rows.reverse());
  }
}
module.exports = { HistoryStore, MAX_ROWS, FRAME_BUDGET, validScope, verifyEvent: normalized };
