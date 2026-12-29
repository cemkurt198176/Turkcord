'use strict';
const { msg } = require('./app/locale-format.mjs');

const { join } = require('node:path');
const { PeerMail, mailReady } = require('./peer-mail.cjs');
const { directScope, actor, eventKey, endpoint } = require('./peer-contract.cjs');
const { MAX_ROWS, FRAME_BUDGET } = require('./sync-store.cjs');
const { MAIL } = require('./native/signal/routes.cjs');
const originPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
function check(ok) {
  if (!ok) throw Error(msg('Posta iletisi veya erişim izni geçersiz.'));
}
function count(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

class MailRuntime {
  constructor(manager) {
    this.manager = manager;
    this.ledger = manager.ledger;
    this.nextPeer = new Map();
    this.pollPages = new Map();
    this.closed = false;
    this.init = mailReady.then(() => {
      if (this.closed) return;
      this.mail = new PeerMail(join(manager.folder, 'mail-' + this.ledger.id + '.sqlite'), this.ledger);
      this.db = this.mail.db;
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS progress(peer TEXT NOT NULL,epoch TEXT NOT NULL,origin TEXT NOT NULL,seq INTEGER NOT NULL,
          PRIMARY KEY(peer,epoch,origin)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,relay TEXT NOT NULL,peer TEXT NOT NULL,epoch TEXT NOT NULL,
          origin TEXT NOT NULL,first INTEGER NOT NULL,last INTEGER NOT NULL,retry_after INTEGER NOT NULL,expires INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS batch_range ON batches(relay,peer,epoch,origin,first);
      `);
    });
  }
  ready() {
    return this.init;
  }
  config() {
    return this.mail?.settings() ?? { serve: false, relays: [] };
  }
  async configure(arg) {
    await this.ready();
    check(!this.closed);
    const old = this.config(),
      next = this.mail.configure(arg);
    for (const id of old.relays.filter((id) => !next.relays.includes(id))) {
      this.db.prepare('DELETE FROM batches WHERE relay=?').run(id);
      // Revocation is also enforced locally on open when the relay is unreachable.
      void this.manager.send(id, 'mail', { op: 'unenroll' }).catch(() => {});
    }
    this.manager.kick(true);
    return next;
  }
  async pump(relay) {
    await this.ready();
    if (this.closed || !this.config().relays.includes(relay)) return;
    await this.manager.send(relay, 'mail', { op: 'poll' });
    if (this.closed) return;
    const contacts = this.ledger.contacts().filter((c) => c.id !== relay && c.state === 'friend');
    if (!contacts.length) return;
    const start = (this.nextPeer.get(relay) || 0) % contacts.length;
    this.db.prepare('DELETE FROM batches WHERE expires<=?').run(Date.now());
    for (let i = 0; i < Math.min(contacts.length, 4) && !this.closed; i++) {
      const peer = contacts[(start + i) % contacts.length].id;
      await this.stage(relay, peer);
    }
    this.nextPeer.set(relay, start + Math.min(4, contacts.length));
  }
  async stage(relay, peer) {
    const epoch = this.ledger.generation(peer);
    if (!epoch) return;
    const history = this.manager.history,
      scope = directScope(this.ledger.id, peer),
      origin = history.origin;
    const head = history.head(scope, origin);
    if (!head) return;
    let after =
      this.db
        .prepare('SELECT seq FROM progress WHERE peer=? AND epoch=? AND origin=?')
        .get(peer, epoch, origin)?.seq || 0;
    if (after >= head) return;
    const batches = this.db
      .prepare('SELECT * FROM batches WHERE relay=? AND peer=? AND epoch=? AND origin=? ORDER BY first')
      .all(relay, peer, epoch, origin);
    let last = null;
    for (const b of batches) {
      if (b.last <= after) continue;
      if (b.first > after + 1) break;
      if (b.retry_after <= Date.now()) {
        last = b.last;
        break;
      }
      // Stage the next page only after the previous range has been accepted into relay custody.
      if (b.retry_after < b.expires) return;
      after = b.last;
    }
    if (after >= head || (last === null && batches.length >= 64)) return;
    const sessions = await this.manager.signalRoutes.sessions();
    if (!await sessions.hasSession(peer)) return;
    let rows = history.batch(scope, origin, after);
    if (last !== null) rows = rows.filter((e) => e.seq <= last);
    if (!rows.length) return;
    last = rows.at(-1).seq;
    const envelope = await this.seal(relay, peer, epoch, { type: 'history', scope, origin, rows },
      origin + '/' + (after + 1) + '/' + last);
    this.db
      .prepare(
        `INSERT INTO batches VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      retry_after=excluded.retry_after,expires=excluded.expires`
      )
      .run(envelope.id, relay, peer, epoch, origin, after + 1, last, Date.now() + 20000, envelope.expires);
    await this.manager.send(relay, 'mail', { op: 'deposit', envelope });
  }
  async seal(relay, peer, epoch, value, logicalId) {
    const routes = this.manager.signalRoutes;
    const sessions = await routes.sessions();
    const key = JSON.stringify([relay,peer,epoch,logicalId]);
    const permitted = () => check(!this.closed && this.ledger.generation(peer) === epoch &&
      this.ledger.trusted(relay) && this.config().relays.includes(relay));
    const select = db => db.prepare('SELECT envelope FROM signal_mail_outbox WHERE id=?').get(key);
    const cached = await sessions.withStore(db => {
      permitted();
      db.exec('CREATE TABLE IF NOT EXISTS signal_mail_outbox(id TEXT PRIMARY KEY, expires INTEGER NOT NULL, envelope TEXT NOT NULL)');
      db.prepare('DELETE FROM signal_mail_outbox WHERE expires<=?').run(Date.now());
      return select(db);
    });
    if (cached) return JSON.parse(cached.envelope);
    // Store exactly the ciphertext that advanced the sender ratchet. Retrying a failed
    // deposit, including after a restart, must deliver the original envelope.
    let envelope;
    await routes.seal(peer, MAIL, [epoch,value], (frame,db) => {
      permitted();
      const competing = select(db);
      if (competing) { envelope = JSON.parse(competing.envelope); return; }
      check(db.prepare('SELECT count(*) AS n FROM signal_mail_outbox').get().n < 4096);
      envelope = this.mail.seal(relay, peer, { type:'signal', frame }, logicalId);
      db.prepare('INSERT INTO signal_mail_outbox VALUES(?,?,?)').run(key,envelope.expires,JSON.stringify(envelope));
    });
    return envelope;
  }
  async readDelivery(peer, envelope) {
    const {sender, payload, id} = this.mail.open(peer,envelope);
    check(payload.type === 'signal' && payload.frame);
    const routes = this.manager.signalRoutes;
    const sessions = await routes.sessions();
    const cached = await sessions.withStore(db => {
      db.exec('CREATE TABLE IF NOT EXISTS signal_mail_inbox(id TEXT PRIMARY KEY, expires INTEGER NOT NULL, payload TEXT NOT NULL)');
      db.prepare('DELETE FROM signal_mail_inbox WHERE expires<=?').run(Date.now());
      return db.prepare('SELECT payload FROM signal_mail_inbox WHERE id=?').get(id);
    });
    const unpack = record => {
      check(!this.closed && Array.isArray(record) && record.length === 2 &&
            this.ledger.trusted(sender) && this.ledger.generation(sender) === record[0]);
      return record[1];
    };
    if (cached) return {sender, id, payload: unpack(JSON.parse(cached.payload))};
    // Keep an authenticated, bounded local copy until expiry so a crash after a ratchet
    // step or a lost relay acknowledgement can resume the same durable journal operation.
    const received = await routes.open(sender, MAIL, payload.frame, (record, db) => {
      unpack(record);
      check(db.prepare('SELECT count(*) AS n FROM signal_mail_inbox').get().n < 4096);
      db.prepare('INSERT INTO signal_mail_inbox VALUES(?,?,?)').run(id, envelope.expires, JSON.stringify(record));
    });
    return {sender, id, payload: unpack(received)};
  }
  async receive(peer, body) {
    await this.ready();
    check(!this.closed && endpoint(peer) && body && this.ledger.trusted(peer));
    const op = body.op;
    if (op === 'unenroll') {
      this.mail.unenroll(peer);
      return;
    }
    if (op === 'poll') {
      this.mail.enroll(peer);
      const n = this.db.prepare('SELECT count(*) AS n FROM spool WHERE recipient=?').get(peer).n;
      const offset = (this.pollPages.get(peer) || 0) % Math.max(n, 1);
      const envelopes = this.mail.pull(peer, 4, offset);
      this.pollPages.set(peer, offset + 4);
      for (const f of envelopes) {
        if (this.closed || !this.config().serve || !this.ledger.trusted(peer)) break;
        await this.manager.send(peer, 'mail', { op: 'delivery', envelope: f });
      }
      return;
    }
    if (op === 'deposit') {
      this.mail.deposit(peer, body.envelope);
      await this.manager.send(peer, 'mail', { op: 'custody', id: body.envelope.id });
      return;
    }
    if (op === 'custody') {
      check(typeof body.id === 'string' && HEX.test(body.id) && this.config().relays.includes(peer));
      const change = this.db
        .prepare('UPDATE batches SET retry_after=expires WHERE id=? AND relay=? AND retry_after<expires')
        .run(body.id, peer);
      if (change.changes) {
        this.manager.retry.delete(peer);
        this.manager.kick(true);
      }
      return;
    }
    if (op === 'release') {
      this.mail.ack(peer, body.id);
      return;
    }
    check(op === 'delivery');
    const { sender, payload, id } = await this.readDelivery(peer, body.envelope);
    const scope = directScope(this.ledger.id, sender);
    check(payload.scope === scope && originPattern.test(payload.origin));
    const epoch = this.ledger.generation(sender),
      history = this.manager.history;
    if (payload.type === 'cursor') {
      check(
        payload.origin === history.origin &&
          count(payload.seq) &&
          payload.seq > 0 &&
          history.proof(scope, payload.origin, payload.seq) === payload.proof &&
          typeof payload.proof === 'string' &&
          payload.proof.length === 88
      );
      this.mail.tx(() => {
        this.db
          .prepare(
            `INSERT INTO progress VALUES(?,?,?,?) ON CONFLICT(peer,epoch,origin) DO UPDATE SET seq=max(seq,excluded.seq)`
          )
          .run(sender, epoch, payload.origin, payload.seq);
        this.db
          .prepare('DELETE FROM batches WHERE peer=? AND epoch=? AND origin=? AND last<=?')
          .run(sender, epoch, payload.origin, payload.seq);
      });
      this.manager.recordAck(sender, scope, payload.origin, payload.seq);
    } else {
      const rows = payload.rows;
      check(
        payload.type === 'history' &&
          Array.isArray(rows) &&
          rows.length > 0 &&
          rows.length <= MAX_ROWS &&
          Buffer.byteLength(JSON.stringify(rows)) <= FRAME_BUDGET &&
          rows.every(
            (e) =>
              e?.scope === scope &&
              e.origin === payload.origin &&
              e.actor === actor(sender) &&
              e.publicKey === eventKey(sender) &&
              this.manager.member({ peer: sender, scope, local: scope }, sender, e.op)
          )
      );
      const changed = history.apply(scope, rows);
      if (changed) this.manager.emit('event', { type: 'history', scope, peer: sender });
      const seq = history.head(scope, payload.origin),
        proof = history.proof(scope, payload.origin, seq);
      const receipt = await this.seal(
        peer, sender, epoch,
        { type: 'cursor', scope, origin: payload.origin, seq, proof },
        'cursor/' + payload.origin + '/' + seq
      );
      await this.manager.send(peer, 'mail', { op: 'deposit', envelope: receipt });
    }
    if (!this.closed && this.ledger.generation(sender) === epoch)
      await this.manager.send(peer, 'mail', { op: 'release', id });
  }
  close() {
    this.closed = true;
    this.mail?.close();
  }
}
module.exports = { MailRuntime };
