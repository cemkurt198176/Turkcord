'use strict';

const { randomUUID, sign, verify } = require('node:crypto');
const { endpoint, publicKey } = require('./peer-contract.cjs');
const { msg } = require('./app/locale-format.mjs');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const policies = ['everyone', 'admins'];
const actions = ['promote', 'demote', 'invitePolicy', 'invite'];
const ttl = 48 * 3600000;
const fields = {
  policy: ['room', 'owner', 'revision', 'epoch', 'admins', 'joined', 'invitePolicy'],
  request: ['room', 'owner', 'id', 'actor', 'seq', 'term', 'base', 'operation', 'value', 'generation'],
  invitation: [
    'room',
    'owner',
    'inviter',
    'recipient',
    'request',
    'choice',
    'issued',
    'expires',
    'generation',
  ],
};

function check(ok) {
  if (!ok) throw Error(msg('Geçersiz alan üyeliği veya izin belgesi.'));
}
const sequence = (n) => Number.isSafeInteger(n) && n >= 0;
const member = (row, peer) => row.policy.members.some(([who]) => who === peer);
const denied = () => Error(msg('Sunucu izinleri değişti.'));
function bytes(kind, obj) {
  return Buffer.from(JSON.stringify(['turkcord.space.' + kind + '.v1', ...fields[kind].map((k) => obj[k])]));
}
function signed(ledger, kind, value) {
  return { ...value, sig: sign(null, bytes(kind, value), ledger.signingKey()).toString('base64') };
}
function authentic(kind, value, signer) {
  check(endpoint(signer) && typeof value.sig === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(value.sig));
  check(
    Object.keys(value).length === fields[kind].length + 1 &&
      fields[kind].every((k) => Object.hasOwn(value, k))
  );
  check(verify(null, bytes(kind, value), publicKey(signer), Buffer.from(value.sig, 'base64')));
}

class SpaceGovernance {
  constructor(store, roomId) {
    this.store = store;
    this.ledger = store.ledger;
    this.db = this.ledger.db;
    this.roomId = roomId;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS space_governance(room TEXT PRIMARY KEY,doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS governance_outbox(room TEXT,seq INTEGER,owner TEXT NOT NULL,request TEXT NOT NULL,
        result TEXT,PRIMARY KEY(room,seq)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS governance_receipts(room TEXT,actor TEXT,seq INTEGER NOT NULL,
        request TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(room,actor)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS sponsored_members(room TEXT,inviter TEXT,recipient TEXT,cert TEXT NOT NULL,
        PRIMARY KEY(room,inviter,recipient)) WITHOUT ROWID;`);
    // Eligibility is recreated from the owner's actual channel settings. A missing
    // template cannot turn a private pre-upgrade channel into a public channel.
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS space_governance_copy(room TEXT PRIMARY KEY,doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS space_invite_channels(scope TEXT PRIMARY KEY,rights INTEGER);
      CREATE TABLE IF NOT EXISTS space_invite_settings(room TEXT PRIMARY KEY,paused INTEGER NOT NULL,bans TEXT NOT NULL);`);
    // Keep an independent high-water mark with each database. A peer can return
    // proof that we signed a newer version, but cannot prove it was the last.
    for (const db of [this.db, store.db])
      db.exec(
        'CREATE TABLE IF NOT EXISTS space_governance_floor(room TEXT PRIMARY KEY,revision INTEGER NOT NULL,sig TEXT NOT NULL)'
      );
  }
  rows(id) {
    return [...this.store.rows.values()].filter(
      (r) =>
        r.policy.type !== 'group' &&
        !r.policy.deleted &&
        !r.policy.revoked &&
        this.roomId(r.policy.owner, r.policy.source) === id
    );
  }
  snapshot(id) {
    const row = this.db.prepare('SELECT doc FROM space_governance WHERE room=?').get(id);
    return row ? JSON.parse(row.doc) : null;
  }
  floor(room) {
    let highest = null;
    for (const db of [this.db, this.store.db]) {
      const row = db.prepare('SELECT revision,sig FROM space_governance_floor WHERE room=?').get(room);
      if (!row) continue;
      if (!highest || row.revision > highest.revision) highest = row;
      else if (row.revision === highest.revision && row.sig !== highest.sig)
        highest = { revision: row.revision, sig: '' };
    }
    return highest;
  }
  mark(db, room, revision, sig) {
    db.prepare(
      `INSERT INTO space_governance_floor VALUES(?,?,?) ON CONFLICT(room) DO UPDATE SET
      revision=excluded.revision,sig=CASE WHEN excluded.revision=revision THEN '' ELSE excluded.sig END
      WHERE excluded.revision>revision OR (excluded.revision=revision AND excluded.sig!=sig)`
    ).run(room, revision, sig);
  }
  hold(room, revision = 0, sig = '') {
    for (const db of [this.db, this.store.db]) this.mark(db, room, revision, sig);
  }
  knownRevision(room) {
    return Math.max(this.floor(room)?.revision || 0, this.snapshot(room)?.revision || 0);
  }
  held(room) {
    const floor = this.floor(room);
    if (!floor) return false;
    const local = this.snapshot(room);
    return (
      !local ||
      local.revision < floor.revision ||
      (local.revision === floor.revision && local.sig !== floor.sig)
    );
  }
  restore() {
    // Both encrypted databases can be restored independently. Retain the newest
    // verified policy, including a founder's previous decision to step down.
    for (const { room, doc: text } of this.store.db
      .prepare('SELECT room,doc FROM space_governance_copy')
      .all()) {
      const doc = JSON.parse(text),
        old = this.snapshot(room);
      check(room === doc.room);
      authentic('policy', doc, doc.owner);
      const rows = this.rows(room);
      if (rows.length) check(rows[0].policy.owner === doc.owner);
      if (!old || old.revision < doc.revision) this.save(doc, false);
    }
    for (const { room, doc: text } of this.db.prepare('SELECT room,doc FROM space_governance').all()) {
      const doc = JSON.parse(text);
      check(room === doc.room);
      authentic('policy', doc, doc.owner);
      this.mirror(doc);
    }
    const self = this.ledger.id;
    for (const item of this.db
      .prepare('SELECT request FROM governance_outbox WHERE owner=? AND result IS NULL ORDER BY room,seq')
      .all(self)) {
      const q = JSON.parse(item.request);
      this.ack(self, this.receive(self, q));
    }
  }
  describe(row) {
    if (!row || row.policy.type === 'group') return null;
    const p = row.policy,
      room = this.roomId(p.owner, p.source);
    const doc = this.snapshot(room);
    const held = p.owner === this.ledger.id && this.held(room);
    const admins = held ? [] : doc?.admins || [p.owner],
      invitePolicy = held ? 'admins' : doc?.invitePolicy || 'everyone';
    const joined =
      !held &&
      row.accepted &&
      !row.recoveryPending &&
      !p.deleted &&
      !p.revoked &&
      member(row, this.ledger.id);
    const canManage = Boolean(joined && admins.includes(this.ledger.id));
    const pending = this.db
      .prepare(
        `WITH latest AS (
           SELECT request,result,seq,row_number() OVER (
             PARTITION BY json_extract(request,'$.operation'),json_extract(request,'$.value') ORDER BY seq DESC
           ) AS position FROM governance_outbox WHERE room=?
         ) SELECT request,result FROM latest WHERE position=1 AND (result IS NULL OR result!='applied') ORDER BY seq DESC LIMIT 32`
      )
      .all(room)
      .map((e) => {
        const q = JSON.parse(e.request);
        return {
          id: q.id,
          operation: q.operation,
          target: q.value,
          value: q.value,
          status: e.result || 'queued',
        };
      });
    return {
      revision: doc?.revision || 0,
      epoch: doc?.epoch || 0,
      admins,
      joined: doc?.joined || [p.owner],
      invitePolicy,
      pending,
      recoveryPending: held,
      canManage,
      canInvite: Boolean(joined && (canManage || invitePolicy === 'everyone')),
    };
  }
  observe(sender, doc) {
    check(
      doc &&
        uuid.test(doc.room) &&
        endpoint(doc.owner) &&
        sequence(doc.revision) &&
        doc.revision > 0 &&
        sequence(doc.epoch) &&
        doc.epoch <= doc.revision &&
        Array.isArray(doc.joined) &&
        doc.joined.length > 0 &&
        doc.joined.length <= 2048 &&
        doc.joined.every(endpoint) &&
        new Set(doc.joined).size === doc.joined.length &&
        doc.joined.includes(doc.owner) &&
        Array.isArray(doc.admins) &&
        doc.admins.length > 0 &&
        doc.admins.length <= 64 &&
        doc.admins.every((id) => doc.joined.includes(id)) &&
        new Set(doc.admins).size === doc.admins.length &&
        policies.includes(doc.invitePolicy)
    );
    const rows = this.rows(doc.room);
    if (doc.owner === this.ledger.id) {
      check(
        sender !== doc.owner &&
          !this.blocked(sender) &&
          (this.ledger.trusted(sender) || this.hasIntroduction(doc.room, sender))
      );
      const authorized =
        rows.some((r) => r.policy.owner === doc.owner && member(r, sender)) ||
        [...this.store.hints.values()].some((r) => {
          if (r.policy.owner !== doc.owner || this.roomId(doc.owner, r.policy.source) !== doc.room)
            return false;
          const item = this.db
            .prepare('SELECT doc FROM owner_hints WHERE owner=? AND scope=?')
            .get(doc.owner, r.scope);
          return item && member(JSON.parse(item.doc), sender);
        });
      check(authorized);
      authentic('policy', doc, doc.owner);
      const old = this.snapshot(doc.room),
        floor = this.floor(doc.room);
      if (
        (old && (old.revision > doc.revision || old.sig === doc.sig)) ||
        (floor &&
          (floor.revision > doc.revision ||
            (floor.revision === doc.revision && (!floor.sig || floor.sig === doc.sig))))
      )
        return false;
      this.hold(doc.room, doc.revision, doc.sig);
      return true;
    }
    check(
      rows.some(
        (r) =>
          r.policy.owner === doc.owner &&
          member(r, this.ledger.id) &&
          (sender === doc.owner || (r.accepted && member(r, sender)))
      ) &&
        !this.blocked(sender) &&
        !this.blocked(doc.owner)
    );
    authentic('policy', doc, doc.owner);
    const old = this.snapshot(doc.room);
    if (old && old.revision >= doc.revision) {
      check(old.revision > doc.revision || old.sig === doc.sig);
      return false;
    }
    this.save(doc);
    return true;
  }
  mirror(doc) {
    this.store.db
      .prepare('INSERT OR REPLACE INTO space_governance_copy VALUES(?,?)')
      .run(doc.room, JSON.stringify(doc));
    if (doc.owner === this.ledger.id) this.mark(this.store.db, doc.room, doc.revision, doc.sig);
  }
  save(doc, mirror = true) {
    this.db.prepare('INSERT OR REPLACE INTO space_governance VALUES(?,?)').run(doc.room, JSON.stringify(doc));
    if (doc.owner === this.ledger.id) this.mark(this.db, doc.room, doc.revision, doc.sig);
    if (mirror) this.mirror(doc);
  }
  blocked(peer) {
    return this.ledger.contact(peer)?.state === 'blocked' || this.ledger.isRetired(peer);
  }
  configure(key, p, rights, paused, bans) {
    if (paused !== undefined || bans !== undefined)
      check(
        typeof paused === 'boolean' && Array.isArray(bans) && bans.length <= 2048 && bans.every(endpoint)
      );
    if (rights !== undefined) {
      check(rights === null || (Number.isInteger(rights) && rights >= 0 && rights <= 255));
      this.store.db
        .prepare(
          'INSERT INTO space_invite_channels VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET rights=excluded.rights WHERE rights IS NOT excluded.rights'
        )
        .run(key, rights);
    }
    if (paused !== undefined || bans !== undefined) {
      this.store.db
        .prepare(
          'INSERT INTO space_invite_settings VALUES(?,?,?) ON CONFLICT(room) DO UPDATE SET paused=excluded.paused,bans=excluded.bans WHERE paused!=excluded.paused OR bans!=excluded.bans'
        )
        .run(this.roomId(p.owner, p.source), Number(paused), JSON.stringify([...new Set(bans)].sort()));
    }
  }
  request(room, operation, value) {
    check(
      uuid.test(room) &&
        actions.includes(operation) &&
        (operation === 'invitePolicy' ? policies.includes(value) : endpoint(value))
    );
    const self = this.ledger.id;
    const row = this.rows(room).find((r) => r.accepted && member(r, self));
    if (!row) throw denied();
    const state = this.describe(row),
      owner = row.policy.owner;
    if (operation === 'invite' ? !state.canInvite || !this.ledger.trusted(value) : !state.canManage)
      throw denied();
    const term = owner === self ? 0 : this.store.participation.get(room, self)?.seq;
    check(sequence(term) && (owner === self || term > 0));
    const active = this.db
      .prepare('SELECT request FROM governance_outbox WHERE room=? AND result IS NULL')
      .all(room);
    const pending = active
      .map((v) => JSON.parse(v.request))
      .find(
        (q) => q.operation === operation && q.value === value && q.base === state.epoch && q.term === term
      );
    if (pending) {
      if (owner !== self) return { status: 'queued', id: pending.id, room };
      const result = this.receive(self, pending);
      this.ack(owner, result);
      return result;
    }
    check(active.length < 64);
    const seq =
      (this.db.prepare('SELECT max(seq) AS n FROM governance_outbox WHERE room=?').get(room).n || 0) + 1;
    check(sequence(seq));
    const request = signed(this.ledger, 'request', {
      room,
      owner,
      id: randomUUID(),
      actor: self,
      seq,
      term,
      base: state.epoch,
      operation,
      value,
      generation: operation === 'invite' ? this.ledger.generation(value) : null,
    });
    this.db
      .prepare('INSERT INTO governance_outbox VALUES(?,?,?,?,NULL)')
      .run(room, seq, owner, JSON.stringify(request));
    if (owner !== self) return { status: 'queued', id: request.id, room };
    const result = this.receive(self, request);
    this.ack(owner, result);
    return result;
  }
  targets() {
    return this.db
      .prepare('SELECT DISTINCT owner FROM governance_outbox WHERE result IS NULL')
      .all()
      .map((row) => row.owner);
  }
  queue(owner) {
    return this.db
      .prepare(
        'SELECT request FROM governance_outbox o WHERE owner=? AND result IS NULL AND seq = (SELECT min(seq) FROM governance_outbox WHERE room=o.room AND result IS NULL) ORDER BY room LIMIT 32'
      )
      .all(owner)
      .map((row) => JSON.parse(row.request));
  }
  receive(peer, q) {
    check(
      q &&
        q.owner === this.ledger.id &&
        q.actor === peer &&
        uuid.test(q.room) &&
        uuid.test(q.id) &&
        sequence(q.seq) &&
        q.seq > 0 &&
        sequence(q.term) &&
        sequence(q.base) &&
        actions.includes(q.operation) &&
        (q.operation === 'invitePolicy' ? policies.includes(q.value) : endpoint(q.value)) &&
        (q.operation === 'invite' ? uuid.test(q.generation) : q.generation === null)
    );
    authentic('request', q, peer);
    const rows = this.rows(q.room);
    // Reject unrelated traffic before allocating durable replay state.
    const result = { id: q.id, room: q.room, status: 'denied' };
    if (
      this.held(q.room) ||
      this.blocked(peer) ||
      !rows.some((r) => r.accepted && r.policy.owner === q.owner && member(r, peer))
    )
      return result;
    const old = this.db
      .prepare('SELECT * FROM governance_receipts WHERE room=? AND actor=?')
      .get(q.room, peer);
    if (old && old.seq >= q.seq) {
      if (old.seq === q.seq) {
        check(old.request === q.sig);
        return JSON.parse(old.result);
      }
      return { ...result, status: 'stale' };
    }
    const prior = this.snapshot(q.room);
    const joined = this.joinedMembers(q.room);
    const isJoined = (who) => joined.includes(who);
    const admins = (prior?.admins || [q.owner]).filter(isJoined);
    const policy = prior?.invitePolicy || 'everyone';
    const actorTerm = peer === q.owner ? 0 : this.store.participation.get(q.room, peer)?.seq;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (q.base !== (prior?.epoch || 0) || actorTerm !== q.term) result.status = 'stale';
      else if (
        isJoined(peer) &&
        q.operation === 'invite' &&
        (policy === 'everyone' || admins.includes(peer))
      ) {
        const cert = this.grant(rows, q);
        if (cert) Object.assign(result, { status: 'applied', sponsorship: cert });
      } else if (isJoined(peer) && admins.includes(peer) && q.operation !== 'invite') {
        const next = new Set(admins);
        if (q.operation === 'promote' && isJoined(q.value)) next.add(q.value);
        if (q.operation === 'demote') next.delete(q.value);
        if (
          next.size &&
          next.size <= 64 &&
          (q.operation === 'invitePolicy' || (isJoined(q.value) && !this.blocked(q.value)))
        ) {
          const invitePolicy = q.operation === 'invitePolicy' ? q.value : policy;
          if (next.size !== admins.length || invitePolicy !== policy) {
            this.save(
              signed(this.ledger, 'policy', {
                owner: q.owner,
                room: q.room,
                revision: (prior?.revision || 0) + 1,
                epoch: (prior?.epoch || 0) + 1,
                joined,
                admins: [...next].sort(),
                invitePolicy,
              }),
              false
            );
          }
          result.status = 'applied';
        }
      }
      this.db
        .prepare('INSERT OR REPLACE INTO governance_receipts VALUES(?,?,?,?,?)')
        .run(q.room, peer, q.seq, q.sig, JSON.stringify(result));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    const current = this.snapshot(q.room);
    if (current && current.revision !== prior?.revision) this.mirror(current);
    return result;
  }
  grant(rows, q) {
    const to = q.value;
    const settings = this.store.db.prepare('SELECT * FROM space_invite_settings WHERE room=?').get(q.room);
    if (
      to === q.owner ||
      to === q.actor ||
      this.blocked(to) ||
      !settings ||
      settings.paused ||
      JSON.parse(settings.bans).includes(to)
    )
      return null;
    const channels = [];
    for (const row of rows) {
      const eligibility = this.store.db
        .prepare('SELECT rights FROM space_invite_channels WHERE scope=?')
        .get(row.scope);
      if (!member(row, q.actor) || eligibility?.rights == null) continue;
      if (this.store.db.prepare('SELECT 1 FROM withdrawals WHERE scope=? AND peer=?').get(row.scope, to))
        continue;
      if (!member(row, to) && row.policy.members.length >= 64) return null;
      channels.push({ row, rights: eligibility.rights });
    }
    if (!channels.length) return null;
    this.store.grantDefaultChannels(channels, to);
    const issued = Date.now(),
      choice = this.store.participation.get(q.room, to)?.seq || 0;
    const cert = signed(this.ledger, 'invitation', {
      room: q.room,
      owner: q.owner,
      inviter: q.actor,
      recipient: to,
      request: q.id,
      choice,
      issued,
      expires: issued + ttl,
      generation: q.generation,
    });
    this.rememberSponsor(cert);
    return cert;
  }
  rememberSponsor(cert) {
    this.db
      .prepare('INSERT OR REPLACE INTO sponsored_members VALUES(?,?,?,?)')
      .run(cert.room, cert.inviter, cert.recipient, JSON.stringify(cert));
  }
  sponsorship(room, recipient) {
    const row = this.db
      .prepare('SELECT cert FROM sponsored_members WHERE room=? AND inviter=? AND recipient=?')
      .get(room, this.ledger.id, recipient);
    const cert = row && JSON.parse(row.cert);
    return cert && cert.expires > Date.now() && this.ledger.generation(recipient) === cert.generation
      ? cert
      : null;
  }
  sponsorships(recipient) {
    return this.db
      .prepare('SELECT room FROM sponsored_members WHERE inviter=? AND recipient=?')
      .all(this.ledger.id, recipient)
      .map((row) => this.sponsorship(row.room, recipient))
      .filter(Boolean);
  }
  joinedMembers(room) {
    const owner = this.ledger.id;
    const granted = new Set(this.rows(room).flatMap((r) => r.policy.members.map(([member]) => member)));
    const choices = new Map(this.store.participation.statuses(room).map((item) => [item.peer, item.state]));
    const confirmed = new Set(this.snapshot(room)?.joined || []);
    // The creator may have restored a channel database with missing decisions.
    // A missing row does not undo the last signed roster or an offline member's office.
    const joined = [...granted]
      .filter((p) => (choices.has(p) ? choices.get(p) === 'joined' : confirmed.has(p)))
      .sort();
    return [owner, ...joined.filter((p) => p !== owner).slice(0, 2047)];
  }
  refreshMembers(room, departed) {
    if (this.held(room)) return false;
    const previous = this.snapshot(room);
    const owner = this.ledger.id;
    const joined = this.joinedMembers(room);
    const admins = (previous?.admins || [owner]).filter((id) => id !== departed && joined.includes(id));
    if (!admins.length) {
      // Only a signed departure of the last administrator warrants returning
      // responsibility to the creator. Partial restoration is not a departure.
      if (previous && !(previous.admins.length === 1 && previous.admins[0] === departed)) return false;
      admins.push(owner);
    }
    if (
      previous &&
      !departed &&
      JSON.stringify(joined) === JSON.stringify(previous.joined) &&
      JSON.stringify(admins) === JSON.stringify(previous.admins)
    )
      return false;
    const removed = departed || previous?.joined.some((id) => !joined.includes(id));
    this.save(
      signed(this.ledger, 'policy', {
        owner,
        room,
        revision: (previous?.revision || 0) + 1,
        epoch: (previous?.epoch || 0) + (removed ? 1 : 0),
        admins,
        joined,
        invitePolicy: previous?.invitePolicy || 'everyone',
      })
    );
    return true;
  }
  hasIntroduction(room, peer) {
    if (this.blocked(peer)) return false;
    const candidates = this.db
      .prepare('SELECT cert FROM sponsored_members WHERE room=? AND recipient IN (?,?)')
      .all(room, peer, this.ledger.id);
    return candidates.some((row) => {
      const cert = JSON.parse(row.cert);
      return (
        cert.inviter !== cert.owner &&
        (cert.owner === this.ledger.id ? cert.recipient === peer : cert.owner === peer)
      );
    });
  }
  canUseIntroduction(room, owner) {
    if (this.blocked(owner)) return false;
    const self = this.ledger.id;
    const decision = this.store.participation.get(room, self);
    const rows = this.db
      .prepare('SELECT cert FROM sponsored_members WHERE room=? AND recipient=?')
      .all(room, self);
    return rows.some(({ cert: text }) => {
      const cert = JSON.parse(text);
      if (cert.owner !== owner || cert.inviter === owner) return false;
      return (
        decision?.state === 'joined' ||
        (cert.expires > Date.now() &&
          this.ledger.generation(cert.inviter) === cert.generation &&
          (!decision || decision.seq <= cert.choice))
      );
    });
  }
  verifySponsor(inviter, p, cert) {
    check(
      cert &&
        cert.owner === p.owner &&
        cert.room === this.roomId(p.owner, p.source) &&
        cert.recipient === this.ledger.id &&
        cert.inviter === inviter &&
        this.ledger.trusted(inviter) &&
        this.ledger.generation(inviter) === cert.generation &&
        !this.blocked(p.owner) &&
        uuid.test(cert.request) &&
        sequence(cert.choice) &&
        sequence(cert.issued) &&
        cert.expires === cert.issued + ttl &&
        cert.expires > Date.now() &&
        cert.issued <= Date.now() + 300000
    );
    authentic('invitation', cert, p.owner);
    const choice = this.store.participation.get(cert.room, this.ledger.id);
    check(!choice || choice.state === 'joined' || cert.choice >= choice.seq);
  }
  ack(owner, response) {
    check(
      response &&
        uuid.test(response.id) &&
        uuid.test(response.room) &&
        ['applied', 'denied', 'stale'].includes(response.status)
    );
    const pending = this.db
      .prepare(
        'SELECT seq,request FROM governance_outbox WHERE owner=? AND room=? AND result IS NULL ORDER BY seq LIMIT 1'
      )
      .get(owner, response.room);
    if (!pending) return false;
    const q = JSON.parse(pending.request);
    if (q.id !== response.id) return false;
    if (response.sponsorship) {
      const cert = response.sponsorship;
      check(
        q.operation === 'invite' &&
          response.status === 'applied' &&
          cert.owner === owner &&
          cert.room === q.room &&
          cert.request === q.id &&
          cert.inviter === this.ledger.id &&
          cert.recipient === q.value &&
          cert.generation === q.generation
      );
      authentic('invitation', cert, owner);
      this.rememberSponsor(cert);
    }
    this.db
      .prepare('UPDATE governance_outbox SET result=? WHERE room=? AND seq=?')
      .run(response.status, q.room, pending.seq);
    this.db
      .prepare('DELETE FROM governance_outbox WHERE room=? AND result IS NOT NULL AND seq<?')
      .run(q.room, pending.seq - 32);
    return true;
  }
}
module.exports = { SpaceGovernance };
