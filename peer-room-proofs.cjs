'use strict';
const { msg } = require('./app/locale-format.mjs');

const { actor, eventKey } = require('./peer-contract.cjs');
const { MAX_ROWS, FRAME_BUDGET, verifyEvent } = require('./sync-store.cjs');
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SIG = /^[a-zA-Z0-9+/]{86}==$/;
const LIMIT = 512;
const check = (ok) => {
  if (!ok) throw Error(msg('Geçmiş yetki kanıtı geçersiz.'));
};
const isSeq = (n) => Number.isSafeInteger(n) && n > 0 && n <= 2 ** 48;
function cleanAnchors(value) {
  check(Array.isArray(value) && value.length <= LIMIT);
  const seen = new Set();
  return value.map((a) => {
    check(
      Array.isArray(a) &&
        a.length === 4 &&
        typeof a[0] === 'string' &&
        UUID.test(a[0]) &&
        typeof a[1] === 'string' &&
        UUID.test(a[1]) &&
        isSeq(a[2]) &&
        typeof a[3] === 'string' &&
        SIG.test(a[3]) &&
        !seen.has(a[0])
    );
    seen.add(a[0]);
    return [...a];
  });
}
function stableAnchors(old, next) {
  if (!old?.length) return;
  const byOrigin = new Map((next || []).map((a) => [a[0], a]));
  for (const [origin, writer, seq, sig] of old) {
    const a = byOrigin.get(origin);
    check(a && a[1] === writer && a[2] >= seq && (a[2] > seq || a[3] === sig));
  }
}
function writerId(e) {
  if (typeof e.publicKey !== 'string' || e.publicKey.length > 80) return null;
  const key = Buffer.from(e.publicKey, 'base64');
  if (key.length !== 44) return null;
  const id = key.subarray(-32).toString('hex');
  return eventKey(id) === e.publicKey && actor(id) === e.actor ? id : null;
}
class RoomProofs {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS verified_history(scope TEXT,origin TEXT,seq INTEGER,signature TEXT NOT NULL,
      PRIMARY KEY(scope,origin,seq)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS proof_cursor(scope TEXT,origin TEXT,head INTEGER NOT NULL,next INTEGER NOT NULL,signature TEXT NOT NULL,
      PRIMARY KEY(scope,origin)) WITHOUT ROWID;`);
  }
  checkpoint(scope, prior, next) {
    const h = this.store.history,
      anchors = new Map((prior?.anchors || []).map((a) => [a[0], a]));
    if (prior && h) {
      const heads = h.db.prepare(
        'SELECT origin,actor,seq FROM heads WHERE scope=? AND actor=? AND pub=? ORDER BY origin LIMIT 8'
      );
      for (const [id, before] of prior.members) {
        const now = next.members.find(([member]) => member === id)?.[1] ?? 0;
        if (!(before & ~now & 15)) continue;
        for (const row of heads.all(scope, actor(id), eventKey(id))) {
          const old = anchors.get(row.origin);
          if (
            old &&
            (old[1] !== row.actor || old[2] >= row.seq || h.proof(scope, row.origin, old[2]) !== old[3])
          )
            continue;
          if (!old && anchors.size >= LIMIT) continue;
          const sig = h.proof(scope, row.origin, row.seq);
          if (sig) anchors.set(row.origin, [row.origin, row.actor, row.seq, sig]);
        }
      }
    }
    return [...anchors.values()];
  }
  signature(scope, origin, seq) {
    return this.db
      .prepare('SELECT signature FROM verified_history WHERE scope=? AND origin=? AND seq=?')
      .get(scope, origin, seq)?.signature;
  }
  record(scope, origin, seq, signature) {
    const old = this.signature(scope, origin, seq);
    if (old) {
      check(old === signature);
      return;
    }
    this.db.prepare('INSERT INTO verified_history VALUES(?,?,?,?)').run(scope, origin, seq, signature);
  }
  observe(scope, anchors = []) {
    for (const [origin, , seq, sig] of anchors) {
      this.record(scope, origin, seq, sig);
      this.db
        .prepare(
          `INSERT INTO proof_cursor VALUES(?,?,?,?,?) ON CONFLICT(scope,origin)
        DO UPDATE SET head=excluded.head,next=excluded.next,signature=excluded.signature WHERE excluded.head>proof_cursor.head`
        )
        .run(scope, origin, seq, seq, sig);
    }
  }
  anchor(row, origin) {
    if (
      !row?.accepted ||
      this.store.rows.get(row.scope) !== row ||
      row.policy.until <= Date.now() ||
      !this.store.history
    )
      return null;
    return row.policy.anchors?.find((a) => a[0] === origin);
  }
  localChain(row, a) {
    return this.store.history.proof(row.scope, a[0], a[2]) === a[3];
  }
  allowed(row, e, blocked) {
    const a = this.anchor(row, e?.origin);
    if (
      !a ||
      e.scope !== row.scope ||
      e.actor !== a[1] ||
      !isSeq(e.seq) ||
      e.seq > a[2] ||
      typeof e.signature !== 'string' ||
      !SIG.test(e.signature)
    )
      return false;
    const id = writerId(e);
    if (!id || blocked(id)) return false;
    return (
      this.signature(row.scope, e.origin, e.seq) === e.signature ||
      (this.localChain(row, a) && this.store.history.proof(row.scope, e.origin, e.seq) === e.signature)
    );
  }
  cursor(row, origin) {
    const c = this.db
      .prepare('SELECT next,signature FROM proof_cursor WHERE scope=? AND origin=?')
      .get(row.scope, origin);
    return c?.next > 0 ? { origin, seq: c.next, signature: c.signature } : null;
  }
  need(row, rows, blocked = () => false) {
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) return null;
    for (const e of rows) {
      const a = this.anchor(row, e?.origin);
      if (
        !a ||
        !isSeq(e?.seq) ||
        e.seq > a[2] ||
        this.localChain(row, a) ||
        this.signature(row.scope, a[0], e.seq)
      )
        continue;
      if (e.actor && e.actor !== a[1]) continue;
      if (e.publicKey) {
        const id = writerId(e);
        if (
          !id ||
          blocked(id) ||
          this.store.ledger.isRetired(id) ||
          this.store.ledger.contact(id)?.state === 'blocked'
        )
          continue;
      }
      return this.cursor(row, a[0]);
    }
    return null;
  }
  request(row, r) {
    const a = this.anchor(row, r?.origin);
    check(a && isSeq(r.seq) && r.seq <= a[2] && typeof r.signature === 'string' && SIG.test(r.signature));
    return a;
  }
  page(row, r, blocked = () => false) {
    const a = this.request(row, r),
      h = this.store.history;
    if (h.proof(row.scope, r.origin, r.seq) !== r.signature) return null;
    const whole = this.localChain(row, a),
      rows = [];
    let size = 2,
      expected = r.signature;
    const entries = h.db.prepare(
      'SELECT data FROM events WHERE scope=? AND origin=? AND seq<=? ORDER BY seq DESC LIMIT ?'
    );
    for (const data of entries.iterate(row.scope, r.origin, r.seq, MAX_ROWS)) {
      const event = JSON.parse(data.data),
        length = Buffer.byteLength(data.data) + (rows.length ? 1 : 0);
      const writer = writerId(event);
      if (
        !writer ||
        blocked(writer) ||
        this.store.ledger.isRetired(writer) ||
        this.store.ledger.contact(writer)?.state === 'blocked'
      )
        return null;
      if (
        size + length > FRAME_BUDGET ||
        event.signature !== expected ||
        event.actor !== a[1] ||
        (!whole && this.signature(row.scope, r.origin, event.seq) !== expected)
      )
        break;
      size += length;
      rows.push(event);
      expected = event.previous;
    }
    return rows.length ? { request: { origin: r.origin, seq: r.seq, signature: r.signature }, rows } : null;
  }
  receive(row, page, blocked = () => false) {
    const r = page?.request,
      a = this.request(row, r),
      events = page.rows;
    check(
      Array.isArray(events) &&
        events.length > 0 &&
        events.length <= MAX_ROWS &&
        Buffer.byteLength(JSON.stringify(events)) <= FRAME_BUDGET
    );
    const c = this.cursor(row, r.origin);
    if (!c || r.seq !== c.seq || r.signature !== c.signature) return { origin: r.origin, next: c };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let seq = r.seq,
        sig = r.signature;
      for (const raw of events) {
        // Reuse the journal canonicalization and Ed25519 verification before trusting a predecessor.
        const event = verifyEvent(raw, row.scope),
          id = writerId(event);
        check(
          id &&
            !blocked(id) &&
            !this.store.ledger.isRetired(id) &&
            this.store.ledger.contact(id)?.state !== 'blocked' &&
            event.origin === a[0] &&
            event.actor === a[1] &&
            event.seq === seq &&
            event.signature === sig
        );
        this.record(row.scope, a[0], seq, sig);
        sig = event.previous;
        seq--;
        if (seq > 0) this.record(row.scope, a[0], seq, sig);
      }
      // A matching local predecessor already proves the locally committed prefix by its chain.
      if (seq > 0 && this.store.history.proof(row.scope, a[0], seq) === sig) {
        seq = 0;
        sig = '';
      }
      this.db
        .prepare('UPDATE proof_cursor SET next=?,signature=? WHERE scope=? AND origin=?')
        .run(seq, sig, row.scope, a[0]);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { origin: a[0], next: this.cursor(row, a[0]) };
  }
}
module.exports = { RoomProofs, cleanAnchors, stableAnchors, writerId };
