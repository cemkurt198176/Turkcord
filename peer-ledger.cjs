'use strict';
const { msg } = require('./app/locale-format.mjs');

const { DatabaseSync } = require('node:sqlite');
const {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  randomBytes,
  sign,
  verify,
} = require('node:crypto');

const KEY = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CODE_PREFIX = 'turkcord:friend:';
const DOMAIN = 'turkcord.peer.v1';
const referral = require('./peer-referral.cjs');
const MAX_CONTACTS = 1024,
  MAX_INVITES = 64,
  MAX_FIELD = 256;
const FRAME_KINDS = new Set(['request', 'accept', 'revoke', 'retire', 'ack']);

function check(ok, text) {
  if (!ok) throw Error(text);
}
function validKey(id) {
  return typeof id === 'string' && KEY.test(id);
}
function validName(name) {
  return (
    typeof name === 'string' &&
    name.trim().length > 0 &&
    name.length <= 60 &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)
  );
}
function validNote(note) {
  return (
    typeof note === 'string' &&
    note.length <= 120 &&
    Buffer.byteLength(note) <= 480 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(note)
  );
}
function decodeCode(code) {
  check(typeof code === 'string', msg('Arkadaş kodu geçersiz.'));
  const clean = code.trim();
  check(clean.startsWith(CODE_PREFIX) && validKey(clean.slice(CODE_PREFIX.length)), msg('Arkadaş kodu geçersiz.'));
  return clean.slice(CODE_PREFIX.length);
}
function retirementBytes(id, at, nonce) {
  return Buffer.from(JSON.stringify(['turkcord.identity.retired.v1', id, at, nonce]));
}
function publicKeyOf(id) {
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(id, 'hex').toString('base64url') },
    format: 'jwk',
  });
}
function publicIdOf(privateKey) {
  return Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url').toString('hex');
}
function retirementProof(f) {
  const values = JSON.parse(f.value);
  check(Array.isArray(values) && values.length === 2, msg('Geçersiz kimlik iptal belgesi.'));
  const [at, sig] = values;
  check(
    Number.isSafeInteger(at) && at >= 0 && typeof sig === 'string' && /^[A-Za-z0-9_-]{86}$/.test(sig),
    msg('Geçersiz kimlik iptal belgesi.')
  );
  const raw = Buffer.from(sig, 'base64url');
  check(
    raw.toString('base64url') === sig &&
      verify(null, retirementBytes(f.from, at, f.generation), publicKeyOf(f.from), raw),
    msg('Kimlik iptal imzası geçersiz.')
  );
  return { id: f.from, at, nonce: f.generation, sig };
}
function bytes(f) {
  const fields = [DOMAIN, f.kind, f.id, f.from, f.to, f.seq, f.at, f.generation, f.value];
  if (f.referral !== undefined) fields.push(f.referral);
  if (f.note !== undefined) fields.push(['note', f.note]);
  return Buffer.from(JSON.stringify(fields));
}
function validateFrame(f, from, to) {
  check(
    f &&
      typeof f === 'object' &&
      !Array.isArray(f) &&
      Object.keys(f).length === 10 + Number(f.referral !== undefined) + Number(f.note !== undefined) &&
      (f.referral === undefined ||
        (f.kind === 'request' && typeof f.referral === 'string' && f.referral.length <= 1024)) &&
      (f.note === undefined || (f.kind === 'request' && validNote(f.note))) &&
      f.v === 1 &&
      FRAME_KINDS.has(f.kind) &&
      typeof f.id === 'string' &&
      UUID.test(f.id) &&
      validKey(from) &&
      f.from === from &&
      f.to === to &&
      from !== to &&
      Number.isSafeInteger(f.seq) &&
      f.seq > 0 &&
      Number.isSafeInteger(f.at) &&
      f.at >= 0 &&
      typeof f.generation === 'string' &&
      UUID.test(f.generation) &&
      typeof f.value === 'string' &&
      Buffer.byteLength(f.value) <= MAX_FIELD &&
      typeof f.sig === 'string' &&
      /^[A-Za-z0-9_-]{86}$/.test(f.sig),
    msg('Geçersiz eş kaydı.')
  );
  if (f.kind === 'request') check(f.id === f.generation && validName(f.value), msg('Geçersiz istek.'));
  if (f.kind === 'accept') check(validName(f.value), msg('Geçersiz ad.'));
  if (f.kind === 'revoke') check(f.value === '', msg('Geçersiz iptal.'));
  if (f.kind === 'ack') check(UUID.test(f.value), msg('Geçersiz alındı bilgisi.'));
  const publicKey = publicKeyOf(from);
  const signature = Buffer.from(f.sig, 'base64url');
  check(
    signature.toString('base64url') === f.sig && verify(null, bytes(f), publicKey, signature),
    msg('Eş imzası geçersiz.')
  );
}

// All writes occur in an immediate transaction. The renderer never receives the key or supplies an authenticated sender.
class PeerLedger {
  constructor(file, { name, protect, unprotect, openDatabase = path => new DatabaseSync(path) }) {
    check(
      validName(name) && typeof protect === 'function' && typeof unprotect === 'function',
      msg('Eş kimliği koruması gerekli.')
    );
    this.name = name;
    this.protect = protect;
    this.openDatabase = openDatabase;
    this.db = openDatabase(file);
    try {
      this.db.exec(`
        PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA max_page_count=65536;
        CREATE TABLE IF NOT EXISTS identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), protected BLOB NOT NULL, seq INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS contacts(id TEXT PRIMARY KEY, name TEXT NOT NULL, state TEXT NOT NULL,
          generation TEXT NOT NULL, remote_seq INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS retirements(id TEXT PRIMARY KEY, proof TEXT NOT NULL, unsolicited INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS withdrawals(peer TEXT PRIMARY KEY, generation TEXT NOT NULL, seq INTEGER NOT NULL, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS queue(id TEXT PRIMARY KEY, peer TEXT NOT NULL, seq INTEGER NOT NULL, frame TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS queue_peer ON queue(peer,seq);
        CREATE TABLE IF NOT EXISTS used_referrals(issuer TEXT,nonce TEXT,request TEXT NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(issuer,nonce));
        CREATE TABLE IF NOT EXISTS controls(peer TEXT NOT NULL, author TEXT NOT NULL, seq INTEGER NOT NULL, frame TEXT NOT NULL,
          PRIMARY KEY(peer,author,seq)) WITHOUT ROWID;
      `);
      this.transaction(() => {
        const row = this.db.prepare('SELECT protected FROM identity WHERE singleton=1').get();
        if (row) {
          const secret = unprotect(Buffer.from(row.protected));
          try {
            this.key = createPrivateKey({ key: secret, format: 'der', type: 'pkcs8' });
          } finally {
            secret.fill(0);
          }
        } else {
          this.key = generateKeyPairSync('ed25519').privateKey;
          this.storeKey(this.key);
        }
        this.loadPublic();
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  loadPublic() {
    check(this.key.asymmetricKeyType === 'ed25519', msg('Geçersiz kimlik türü.'));
    this.id = publicIdOf(this.key);
  }
  storeKey(key) {
    const der = key.export({ format: 'der', type: 'pkcs8' });
    try {
      const wrapped = this.protect(der);
      check(wrapped?.length > 0, msg('Eş kimliği korunamadı.'));
      this.db
        .prepare(
          'INSERT INTO identity VALUES(1,?,0) ON CONFLICT(singleton) DO UPDATE SET protected=excluded.protected'
        )
        .run(wrapped);
    } finally {
      der.fill(0);
    }
  }
  signingKey() {
    return this.key;
  }
  transportSeed() {
    return Buffer.from(this.key.export({ format: 'jwk' }).d, 'base64url');
  }
  isRetired(id = this.id) {
    return validKey(id) && Boolean(this.db.prepare('SELECT 1 FROM retirements WHERE id=?').get(id));
  }
  active() {
    check(!this.isRetired(), msg('Bu eş kimliği kalıcı olarak iptal edildi.'));
  }
  friendCode() {
    return this.isRetired() ? '' : CODE_PREFIX + this.id;
  }
  retire(roomPeers = []) {
    check(Array.isArray(roomPeers) && roomPeers.every(validKey), msg('Geçersiz kimlik iptal hedefi.'));
    return this.transaction(() => {
      if (!this.isRetired()) {
        const at = Date.now(),
          nonce = randomUUID();
        const sig = sign(null, retirementBytes(this.id, at, nonce), this.key).toString('base64url');
        const proof = JSON.stringify({ id: this.id, at, nonce, sig });
        this.db.prepare('INSERT INTO retirements VALUES(?,?,0)').run(this.id, proof);
        this.db.exec('DELETE FROM queue;');
        const recipients = new Set(this.contacts().map((c) => c.id));
        for (const peer of roomPeers) {
          if (recipients.size >= 4096) break;
          recipients.add(peer);
        }
        for (const peer of recipients) {
          if (peer !== this.id) this.queueFrame(this.make('retire', peer, nonce, JSON.stringify([at, sig])));
        }
      }
      return { id: this.id, retired: true, pending: this.targets().length };
    });
  }
  exportIdentity() {
    this.active();
    const recoveryCode = randomBytes(32).toString('base64url');
    const pem = this.key.export({
      format: 'pem',
      type: 'pkcs8',
      cipher: 'aes-256-cbc',
      passphrase: recoveryCode,
    });
    return { pem, recoveryCode, endpointId: this.id };
  }
  restoreIdentity(pem, recoveryCode, usernameOwner) {
    check(
      typeof pem === 'string' &&
        pem.length < 4096 &&
        pem.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----') &&
        typeof recoveryCode === 'string' &&
        /^[a-zA-Z0-9_-]{43}$/.test(recoveryCode),
      msg('Geçersiz kimlik yedeği.')
    );
    const key = createPrivateKey({ key: pem, format: 'pem', passphrase: recoveryCode });
    check(key.asymmetricKeyType === 'ed25519', msg('Geçersiz kimlik türü.'));
    check(
      !usernameOwner || publicIdOf(key) === usernameOwner,
      msg('Bu yedek farklı bir kullanıcı adına ait. Oturum açma ekranında “Kimlik yedeğini geri yükle” seçeneğini kullan.')
    );
    this.transaction(() => {
      this.active();
      check(!this.isRetired(publicIdOf(key)), msg('Bu kimlik daha önce iptal edilmiş.'));
      check(
        !this.db.prepare('SELECT 1 FROM contacts LIMIT 1').get() &&
          !this.db.prepare('SELECT 1 FROM identity WHERE seq != 0').get(),
        msg('Yalnızca kullanılmamış bir profile geri yüklenebilir.')
      );
      this.storeKey(key);
    });
    this.key = key;
    this.loadPublic();
    return this.id;
  }
  close() {
    this.key = null;
    this.db.close();
  }
  transaction(fn) {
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
  contact(id) {
    return this.db.prepare('SELECT * FROM contacts WHERE id=?').get(id);
  }
  contacts() {
    return this.db
      .prepare('SELECT id,name,state FROM contacts ORDER BY name,id')
      .all()
      .map((row) => ({ ...row }));
  }
  requestCard(id) {
    const contact = this.contact(id);
    if (!contact) return null;
    const row = this.db
      .prepare(
        "SELECT frame FROM controls WHERE peer=? AND json_extract(frame,'$.kind')='request' AND json_extract(frame,'$.generation')=? ORDER BY seq DESC LIMIT 1"
      )
      .get(id, contact.generation);
    if (!row) return null;
    // Both locally signed and remotely verified control frames are already
    // retained in the durable ledger after their delivery is acknowledged.
    const f = JSON.parse(row.frame);
    return { id: f.id, at: f.at, outgoing: f.from === this.id, note: f.note || '' };
  }
  trusted(id) {
    return validKey(id) && !this.isRetired() && !this.isRetired(id) && this.contact(id)?.state === 'friend';
  }
  generation(id) {
    return this.trusted(id) ? this.contact(id).generation : null;
  }
  canReconcileFriend(peer, generation) {
    if (
      !validKey(peer) || typeof generation !== 'string' || !UUID.test(generation) ||
      this.isRetired() || this.isRetired(peer)
    ) return false;
    const row = this.contact(peer);
    if (!row) {
      // An authenticated peer can help repair an existing contact history. A
      // fresh identity restore with no local history still needs a new request.
      return Boolean(this.db.prepare('SELECT 1 FROM controls WHERE peer=? LIMIT 1').get(peer));
    }
    if (row.state === 'friend') return row.generation !== generation;
    return ['incoming', 'outgoing'].includes(row.state) && row.generation === generation;
  }
  friendshipProof(peer, generation) {
    if (!generation || this.generation(peer) !== generation) return null;
    const select = this.db.prepare(
      "SELECT frame FROM controls WHERE peer=? AND json_extract(frame,'$.generation')=? AND json_extract(frame,'$.kind')=? ORDER BY seq DESC LIMIT 1"
    );
    const request = select.get(peer, generation, 'request');
    const accept = select.get(peer, generation, 'accept');
    return request && accept ? [JSON.parse(request.frame), JSON.parse(accept.frame)] : null;
  }
  friendWithdrawal(peer, generation) {
    const row = this.contact(peer);
    if (!row || row.generation !== generation || !['blocked', 'removed'].includes(row.state)) return null;
    const record = this.db.prepare(
      "SELECT frame FROM controls WHERE peer=? AND author=? AND json_extract(frame,'$.kind')='revoke' AND json_extract(frame,'$.generation')=? ORDER BY seq DESC LIMIT 1"
    ).get(peer, this.id, generation);
    return record ? JSON.parse(record.frame) : null;
  }
  reconcileFriend(peer, proof) {
    if (!Array.isArray(proof) || proof.length !== 2) return false;
    const [request, accept] = proof;
    const generation = request?.generation;
    if (
      request?.kind !== 'request' || accept?.kind !== 'accept' || accept.generation !== generation ||
      !this.canReconcileFriend(peer, generation)
    ) return false;
    const outgoing = request.from === this.id;
    validateFrame(request, outgoing ? this.id : peer, outgoing ? peer : this.id);
    validateFrame(accept, outgoing ? peer : this.id, outgoing ? this.id : peer);
    const local = outgoing ? request : accept;
    const remote = outgoing ? accept : request;
    return this.transaction(() => {
      const row = this.contact(peer);
      if (row && row.remote_seq > remote.seq) return false;
      const withdrawal = this.db.prepare('SELECT generation,seq FROM withdrawals WHERE peer=?').get(peer);
      if (withdrawal && (withdrawal.generation === generation || withdrawal.seq >= remote.seq)) return false;
      const latest = this.db.prepare(
        'SELECT seq,frame FROM controls WHERE peer=? AND author=? ORDER BY seq DESC LIMIT 1'
      );
      for (const f of proof) {
        const head = latest.get(peer, f.from);
        if (head && (head.seq > f.seq || (head.seq === f.seq && JSON.parse(head.frame).sig !== f.sig))) return false;
      }
      if (!row) this.checkRoom(false);
      for (const f of proof) this.logControl(peer, f);
      this.db.prepare('DELETE FROM queue WHERE peer=? AND id IN (?,?)').run(peer, request.id, accept.id);
      this.db.prepare('UPDATE identity SET seq=max(seq,?) WHERE singleton=1').run(local.seq);
      this.saveContact(peer, remote.value, 'friend', generation, remote.seq);
      return true;
    });
  }
  targets() {
    return this.db
      .prepare('SELECT DISTINCT peer FROM queue ORDER BY peer')
      .all()
      .map((row) => row.peer);
  }
  pending(id, limit = 16) {
    check(validKey(id) && Number.isInteger(limit) && limit >= 1 && limit <= 64, msg('Geçersiz kuyruk.'));
    return this.db
      .prepare('SELECT frame FROM queue WHERE peer=? ORDER BY seq LIMIT ?')
      .all(id, limit)
      .map((r) => JSON.parse(r.frame));
  }
  saveContact(id, name, state, generation, remoteSeq) {
    this.db
      .prepare(
        `INSERT INTO contacts VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      name=excluded.name,state=excluded.state,generation=excluded.generation,remote_seq=excluded.remote_seq`
      )
      .run(id, name, state, generation, remoteSeq);
  }
  checkRoom(incoming) {
    check(
      this.db.prepare('SELECT COUNT(*) AS n FROM contacts').get().n < MAX_CONTACTS,
      msg('Arkadaş listesi dolu.')
    );
    if (incoming)
      check(
        this.db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE state='incoming'").get().n < MAX_INVITES,
        msg('İstek kutusu dolu.')
      );
  }
  make(kind, peer, generation, value, eventId = randomUUID(), introduction, note) {
    if (kind !== 'retire' && kind !== 'ack') this.active();
    // Epoch milliseconds keep newly restored keys ahead of normal earlier contact updates.
    const seq = this.db
      .prepare('UPDATE identity SET seq=max(seq+1,?) WHERE singleton=1 RETURNING seq')
      .get(Date.now()).seq;
    const frame = {
      v: 1,
      kind,
      id: eventId,
      from: this.id,
      to: peer,
      seq,
      at: Date.now(),
      generation,
      value,
    };
    if (introduction !== undefined) frame.referral = introduction;
    if (note) frame.note = note;
    frame.sig = sign(null, bytes(frame), this.key).toString('base64url');
    return frame;
  }
  queueFrame(f) {
    this.db.prepare('INSERT INTO queue VALUES(?,?,?,?)').run(f.id, f.to, f.seq, JSON.stringify(f));
    this.logControl(f.to, f);
  }
  logControl(peer, f) {
    const inserted = this.db.prepare('INSERT OR IGNORE INTO controls VALUES(?,?,?,?)')
      .run(peer, f.from, f.seq, JSON.stringify(f)).changes;
    if (!inserted) {
      const saved = this.db.prepare('SELECT frame FROM controls WHERE peer=? AND author=? AND seq=?')
        .get(peer, f.from, f.seq);
      check(saved && JSON.parse(saved.frame).sig === f.sig, msg('Geçersiz eş kaydı.'));
    }
  }
  dropQueue(peer) {
    this.db.prepare('DELETE FROM queue WHERE peer=?').run(peer);
  }
  request(code, introduction, note = '', recipientLabel = '') {
    const peer = decodeCode(code);
    check(peer !== this.id, msg('Kendini ekleyemezsin.'));
    check(validNote(note), msg('Arkadaşlık isteği notu geçersiz.'));
    note = note.trim();
    return this.transaction(() => {
      this.active();
      check(!this.isRetired(peer), msg('Bu eş kimliği iptal edilmiş.'));
      const row = this.contact(peer);
      if (introduction !== undefined)
        check(
          referral.inspect(this, introduction, this.id, peer),
          msg('Tanıştırma bağlantısı geçersiz veya süresi dolmuş.')
        );
      if (row?.state === 'incoming') return this.acceptInside(peer, row);
      const queued = row?.state === 'outgoing' ? this.pending(peer, 1)[0] : null;
      const upgrade = row?.state === 'outgoing' && introduction !== undefined && queued?.kind === 'request';
      check(!row || row.state === 'removed' || upgrade, msg('Bu eş için istek oluşturulamaz.'));
      if (!row) this.checkRoom(false);
      // A new request supersedes any queued notification for the retired relationship.
      this.dropQueue(peer);
      const gen = upgrade ? row.generation : randomUUID();
      this.saveContact(peer, row?.name || recipientLabel, 'outgoing', gen, row?.remote_seq || 0);
      this.queueFrame(this.make('request', peer, gen, this.name, gen, introduction, note || queued?.note));
      return peer;
    });
  }
  acceptInside(peer, row) {
    this.active();
    check(!this.isRetired(peer) && row?.state === 'incoming', msg('Bekleyen arkadaşlık isteği bulunamadı.'));
    this.saveContact(peer, row.name, 'friend', row.generation, row.remote_seq);
    this.queueFrame(this.make('accept', peer, row.generation, this.name));
    return peer;
  }
  accept(id) {
    check(validKey(id), msg('Geçersiz eş.'));
    return this.transaction(() => this.acceptInside(id, this.contact(id)));
  }
  sever(id, state) {
    check(validKey(id), msg('Geçersiz eş.'));
    return this.transaction(() => {
      const row = this.contact(id);
      this.active();
      check(
        !this.isRetired(id) && row && row.state !== 'blocked',
        msg('Eş bulunamadı, iptal edilmiş veya engelli.')
      );
      this.dropQueue(id);
      this.saveContact(id, row.name, state, row.generation, row.remote_seq);
      this.queueFrame(this.make('revoke', id, row.generation, ''));
      return id;
    });
  }
  blockRoomMember(id) {
    this.active();
    check(validKey(id) && id !== this.id && !this.isRetired(id), msg('Geçersiz eş.'));
    return this.transaction(() => {
      this.checkRoom(false);
      this.saveContact(id, id.slice(0, 12), 'blocked', randomUUID(), 0);
      return id;
    });
  }
  block(id) {
    return this.sever(id, 'blocked');
  }
  remove(id) {
    return this.sever(id, 'removed');
  }
  unblock(id) {
    this.active();
    check(
      validKey(id) && !this.isRetired(id) && this.contact(id)?.state === 'blocked',
      msg('Engelli eş bulunamadı.')
    );
    this.db.prepare("UPDATE contacts SET state='removed' WHERE id=?").run(id);
    return id;
  }
  receive(peer, f, { knownPeer = false } = {}) {
    validateFrame(f, peer, this.id);
    return this.transaction(() => {
      if (f.kind === 'ack') {
        const removed = this.db
          .prepare("DELETE FROM queue WHERE id=? AND peer=? AND json_extract(frame,'$.generation')=?")
          .run(f.value, peer, f.generation).changes;
        return { changed: Boolean(removed), reply: null };
      }
      const row = this.contact(peer);
      if (f.kind === 'retire') {
        const proof = retirementProof(f);
        const first = !this.isRetired(peer);
        if (first) {
          const unsolicited = Number(!row && !knownPeer);
          if (unsolicited)
            check(
              this.db.prepare('SELECT COUNT(*) AS n FROM retirements WHERE unsolicited=1').get().n < 128,
              msg('İptal kayıt sınırı dolu.')
            );
          check(
            this.db.prepare('SELECT COUNT(*) AS n FROM retirements').get().n < 16384,
            msg('İptal kayıt sınırı dolu.')
          );
          this.db
            .prepare('INSERT INTO retirements VALUES(?,?,?)')
            .run(peer, JSON.stringify(proof), unsolicited);
          // Keep this endpoint's retirement queued if both people retire while offline.
          this.db
            .prepare("DELETE FROM queue WHERE peer=? AND json_extract(frame,'$.kind')!='retire'")
            .run(peer);
          if (row) this.db.prepare("UPDATE contacts SET state='retired' WHERE id=?").run(peer);
        }
        return { changed: first, reply: this.make('ack', peer, f.generation, f.id) };
      }
      this.active();
      check(!this.isRetired(peer), msg('Bu eş kimliği iptal edilmiş.'));
      if (f.referral !== undefined) {
        const proof = referral.inspect(this, f.referral, peer, this.id);
        check(proof, msg('Tanıştırma bağlantısı geçersiz veya süresi dolmuş.'));
        this.db.prepare('DELETE FROM used_referrals WHERE expires<=?').run(Date.now());
        const used = this.db
          .prepare('SELECT request FROM used_referrals WHERE issuer=? AND nonce=?')
          .get(proof.issuer, proof.nonce);
        if (used) check(used.request === f.id, msg('Bu tanıştırma bağlantısı zaten kullanıldı.'));
        else {
          check(
            this.db.prepare('SELECT count(*) AS n FROM used_referrals').get().n < 2048,
            msg('Tanıştırma sınırına ulaşıldı.')
          );
          this.db
            .prepare('INSERT INTO used_referrals VALUES(?,?,?,?)')
            .run(proof.issuer, proof.nonce, f.id, proof.expires);
        }
      }
      const changed = this.receiveControl(peer, row, f);
      return { changed, reply: this.make('ack', peer, f.generation, f.id) };
    });
  }
  receiveControl(peer, row, f) {
    if (!row) {
      // A cancellation can outrun the invitation. Keep a bounded signed-sender watermark
      // without creating a visible contact or retrying a withdrawal indefinitely.
      this.db.prepare('DELETE FROM withdrawals WHERE expires<=?').run(Date.now());
      const retired = this.db.prepare('SELECT generation,seq FROM withdrawals WHERE peer=?').get(peer);
      if (f.kind === 'revoke') {
        if (!retired || f.seq > retired.seq) {
          this.db
            .prepare(
              'DELETE FROM withdrawals WHERE peer IN (SELECT peer FROM withdrawals ORDER BY expires DESC LIMIT -1 OFFSET 255)'
            )
            .run();
          this.db
            .prepare('INSERT OR REPLACE INTO withdrawals VALUES(?,?,?,?)')
            .run(peer, f.generation, f.seq, Date.now() + 7 * 86400000);
        }
        return false;
      }
      if (f.kind === 'request' && retired && (f.generation === retired.generation || f.seq <= retired.seq))
        return false;
    }
    if (row && f.seq <= row.remote_seq) return false;
    if (f.kind === 'request' && row?.generation === f.id && row.state !== 'outgoing') return false;
    if (row?.state === 'blocked') {
      this.db.prepare('UPDATE contacts SET remote_seq=? WHERE id=?').run(f.seq, peer);
      return false;
    }
    if (f.kind === 'request') {
      if (!row) this.checkRoom(true);
      else if (!['incoming', 'friend', 'outgoing'].includes(row.state)) {
        check(
          this.db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE state='incoming'").get().n < MAX_INVITES,
          msg('İstek kutusu dolu.')
        );
      }
      let state = 'incoming',
        generation = f.id;
      if (row?.state === 'outgoing') {
        // Crossed invitations prove consent by both peers. The lower endpoint's invitation wins.
        if (this.id < peer) {
          state = 'outgoing';
          generation = row.generation;
        } else {
          this.dropQueue(peer);
          state = 'friend';
          this.queueFrame(this.make('accept', peer, generation, this.name));
        }
      } else if (row?.state === 'friend') {
        // The authenticated friend explicitly invited us again after a restore.
        // Their new signed request renews our already active mutual contact.
        this.dropQueue(peer);
        state = 'friend';
        this.queueFrame(this.make('accept', peer, generation, this.name));
      } else {
        this.dropQueue(peer);
      }
      this.saveContact(peer, f.value, state, generation, f.seq);
    } else if (f.kind === 'accept') {
      check(row?.state === 'outgoing' && f.generation === row.generation, msg('Eşleşen arkadaşlık isteği yok.'));
      this.saveContact(peer, f.value, 'friend', row.generation, f.seq);
    } else {
      check(row, msg('Eş bulunamadı.'));
      if (row.generation === f.generation) {
        this.dropQueue(peer);
        this.saveContact(peer, row.name, 'removed', row.generation, f.seq);
      } else {
        // An old generation cannot revoke the current friendship or advance its watermark.
        return false;
      }
    }
    this.logControl(peer, f);
    return true;
  }
}

module.exports = { PeerLedger, CODE_PREFIX };
