const { msg } = require('./app/locale-format.mjs');
// A room policy is signed by its owner. Membership changes and a recipient’s
// decision to join are separate events that can arrive in either order.

'use strict';
const { sign, verify } = require('node:crypto');
const { endpoint, digest, publicKey, actor, eventKey } = require('./peer-contract.cjs');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const segment = /^[a-zA-Z0-9_-]{1,100}$/;
const kinds = new Set(['group', 'text', 'announcement', 'voice', 'stage', 'video', 'forum', 'thread']);
const PERMANENT = Number.MAX_SAFE_INTEGER;
const ARCHIVE_LIMIT = 128;
const { RoomProofs, cleanAnchors, stableAnchors, writerId } = require('./peer-room-proofs.cjs');
const { SpaceGovernance } = require('./peer-space-governance.cjs');
const { cleanAppearanceFields, cleanSpaceAppearance, newestAppearance } = require('./app/space-icon.mjs');
function check(ok) {
  if (!ok) throw Error(msg('Geçersiz alan üyeliği veya izin belgesi.'));
}
function roomId(owner, source) {
  const h = digest('turkcord.room.v1/' + owner + '/' + source);
  return [h.slice(0, 8), h.slice(8, 12), '8' + h.slice(13, 16), 'b' + h.slice(17, 20), h.slice(20, 32)].join(
    '-'
  );
}
function clean(p) {
  check(
    p?.v === 1 && endpoint(p.owner) && uuid.test(p.source) && segment.test(p.channel) && kinds.has(p.type)
  );
  check(
    typeof p.title === 'string' && p.title.length <= 100 && typeof p.name === 'string' && p.name.length <= 100
  );
  check(Number.isSafeInteger(p.rev) && p.rev > 0 && Number.isSafeInteger(p.until) && p.until === PERMANENT);
  check(Array.isArray(p.members) && p.members.length <= 64);
  const seen = new Set();
  const members = p.members
    .map((pair) => {
      check(
        Array.isArray(pair) &&
          pair.length === 2 &&
          endpoint(pair[0]) &&
          !seen.has(pair[0]) &&
          Number.isInteger(pair[1]) &&
          pair[1] >= 0 &&
          pair[1] <= 255
      );
      seen.add(pair[0]);
      return [...pair];
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
  const result = {
    v: 1,
    owner: p.owner,
    source: p.source,
    channel: p.channel,
    type: p.type,
    title: p.title,
    name: p.name,
    rev: p.rev,
    until: p.until,
    members,
  };
  if (p.deleted !== undefined) {
    check(
      p.deleted === true &&
        !p.revoked &&
        members.length === 1 &&
        members[0][0] === p.owner &&
        members[0][1] === 63
    );
    result.deleted = true;
  }
  if (p.appearance !== undefined) {
    check(p.type !== 'group' && !p.revoked);
    result.appearance = cleanSpaceAppearance(p.appearance);
  }
  if (p.archive !== undefined) {
    check(Array.isArray(p.archive) && p.archive.length <= ARCHIVE_LIMIT && !p.revoked);
    const seen = new Set();
    result.archive = p.archive.map((entry) => {
      check(
        Array.isArray(entry) &&
          entry.length === 3 &&
          typeof entry[0] === 'string' &&
          uuid.test(entry[0]) &&
          Number.isSafeInteger(entry[1]) &&
          entry[1] > 0 &&
          typeof entry[2] === 'string' &&
          /^[a-zA-Z0-9+/]{86}==$/.test(entry[2])
      );
      const key = entry[0] + '/' + entry[1];
      check(!seen.has(key));
      seen.add(key);
      return [...entry];
    });
  }
  if (p.anchors !== undefined) {
    check(!p.revoked);
    result.anchors = cleanAnchors(p.anchors);
  }
  if (p.revoked !== undefined) {
    check(endpoint(p.revoked) && p.members.length === 0 && p.title === '' && p.name === '');
    result.revoked = p.revoked;
  }
  return result;
}
function bytes(p) {
  return Buffer.from('turkcord.membership.v1\n' + JSON.stringify(p));
}
function scope(p) {
  const id = roomId(p.owner, p.source);
  return p.type === 'group' ? 'dm/ng.' + id : 'server/' + id + '/' + p.channel;
}
function localScope(p, self) {
  if (p.owner !== self) return scope(p);
  return p.type === 'group' ? 'dm/' + p.source : 'server/' + p.source + '/' + p.channel;
}
function signedPolicy(doc) {
  const p = clean(doc?.policy);
  check(
    typeof doc.signature === 'string' &&
      doc.signature.length === 88 &&
      verify(null, bytes(p), publicKey(p.owner), Buffer.from(doc.signature, 'base64'))
  );
  return p;
}
function carrierBytes(p, carrier) {
  return Buffer.from(JSON.stringify(['turkcord.room.carrier.v1', scope(p), p.rev, carrier]));
}
function checkCarrier(p, carrier, sig) {
  check(
    endpoint(carrier) &&
      typeof sig === 'string' &&
      sig.length === 88 &&
      verify(null, carrierBytes(p, carrier), publicKey(p.owner), Buffer.from(sig, 'base64'))
  );
}
function present(p, id) {
  return p?.members.some(([member]) => member === id);
}
function positive(p, id) {
  return p?.members.some(([member, rights]) => member === id && rights > 0);
}
class RoomStore {
  constructor(file, ledger, history = null) {
    this.ledger = ledger;
    this.history = history;
    this.db = ledger.openDatabase(file);
    this.page = new Map();
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA max_page_count=65536; CREATE TABLE IF NOT EXISTS rooms(scope TEXT PRIMARY KEY,doc TEXT NOT NULL,accepted INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS deliveries(peer TEXT,scope TEXT,doc TEXT NOT NULL,PRIMARY KEY(peer,scope));'
    );
    this.proofs = new RoomProofs(this);
    this.governance = new SpaceGovernance(this, roomId);
    this.participation = new Participation(this);
    this.participation.restoreChoices();
    // Keep the latest owner-signed policies alongside the identity as well as in
    // the room database. Losing one file must not reauthorize a revoked member.
    ledger.db.exec(
      'CREATE TABLE IF NOT EXISTS authored_rooms(owner TEXT,scope TEXT,rev INTEGER NOT NULL,doc TEXT NOT NULL,PRIMARY KEY(owner,scope)) WITHOUT ROWID'
    );
    ledger.db.exec(
      'CREATE TABLE IF NOT EXISTS member_room_heads(identity TEXT,scope TEXT,rev INTEGER NOT NULL,signature TEXT NOT NULL,PRIMARY KEY(identity,scope)) WITHOUT ROWID'
    );
    ledger.db.exec(
      'CREATE TABLE IF NOT EXISTS owner_hints(owner TEXT,scope TEXT,rev INTEGER NOT NULL,doc TEXT NOT NULL,PRIMARY KEY(owner,scope)) WITHOUT ROWID'
    );
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS withdrawals(peer TEXT,scope TEXT,doc TEXT NOT NULL,PRIMARY KEY(peer,scope)) WITHOUT ROWID;'
    );
    this.reload();
    this.restoreOwnerCheckpoints();
    for (const [key, row] of this.rows) {
      if (row.policy.owner !== ledger.id) {
        check(scope(signedPolicy(row)) === key);
        this.rememberMemberHead(key, row);
      }
    }
    this.governance.restore();
  }
  rememberMemberHead(key, doc) {
    this.ledger.db
      .prepare(
        'INSERT INTO member_room_heads VALUES(?,?,?,?) ON CONFLICT(identity,scope) DO UPDATE SET rev=excluded.rev,signature=excluded.signature WHERE excluded.rev>member_room_heads.rev'
      )
      .run(this.ledger.id, key, doc.policy.rev, doc.signature);
  }
  memberHead(key) {
    return this.ledger.db
      .prepare('SELECT rev,signature FROM member_room_heads WHERE identity=? AND scope=?')
      .get(this.ledger.id, key);
  }
  checkpoint(key, doc) {
    this.ledger.db
      .prepare(
        'INSERT INTO authored_rooms VALUES(?,?,?,?) ON CONFLICT(owner,scope) DO UPDATE SET rev=excluded.rev,doc=excluded.doc WHERE excluded.rev>authored_rooms.rev'
      )
      .run(this.ledger.id, key, doc.policy.rev, JSON.stringify(doc));
    this.ledger.db
      .prepare('DELETE FROM owner_hints WHERE owner=? AND scope=? AND rev < ?')
      .run(this.ledger.id, key, doc.policy.rev);
  }
  restoreOwnerCheckpoints() {
    const self = this.ledger.id;
    for (const [key, row] of this.rows) {
      if (row.policy.owner !== self) continue;
      const doc = { policy: row.policy, signature: row.signature };
      check(scope(signedPolicy(doc)) === key);
      this.checkpoint(key, doc);
    }
    let restored = false;
    for (const item of this.ledger.db
      .prepare('SELECT scope,doc,rev FROM authored_rooms WHERE owner=?')
      .all(self)) {
      const current = this.rows.get(item.scope);
      if (this.recoveryRev(item.scope) >= item.rev) continue;
      if (current && current.policy.rev >= item.rev) {
        if (current.policy.rev === item.rev && current.signature !== JSON.parse(item.doc).signature)
          this.quarantine(item.scope, { policy: current.policy, signature: current.signature });
        continue;
      }
      this.restoreOwnerRow(item);
      restored = true;
    }
    if (restored) this.reload();
  }
  restoreOwnerRow(item) {
    const doc = JSON.parse(item.doc),
      policy = signedPolicy(doc);
    check(policy.owner === this.ledger.id && scope(policy) === item.scope && policy.rev === item.rev);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM deliveries WHERE scope=?').run(item.scope);
      this.db
        .prepare('DELETE FROM withdrawals WHERE scope=? AND peer IN (SELECT value FROM json_each(?))')
        .run(item.scope, JSON.stringify(policy.members.map(([member]) => member)));
      this.save(doc, true);
      for (const [member] of policy.members)
        if (member !== policy.owner) this.enqueue(member, item.scope, doc);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  statusRows() {
    return [...this.rows.values(), ...this.hints.values()];
  }
  recoveryRev(key) {
    return (
      this.ledger.db.prepare('SELECT rev FROM owner_hints WHERE scope=? AND owner=?').get(key, this.ledger.id)
        ?.rev || 0
    );
  }
  quarantine(key, doc) {
    const self = this.ledger.id;
    if (this.recoveryRev(key) >= doc.policy.rev) return false;
    check(
      this.ledger.db.prepare('SELECT count(*) AS n FROM owner_hints WHERE owner=?').get(self).n < 2048 ||
        this.recoveryRev(key)
    );
    this.ledger.db
      .prepare('INSERT OR REPLACE INTO owner_hints VALUES(?,?,?,?)')
      .run(self, key, doc.policy.rev, JSON.stringify(doc));
    if (doc.policy.type !== 'group') {
      const room = roomId(self, doc.policy.source);
      if (!this.governance.snapshot(room)) this.governance.hold(room);
    }
    this.db.prepare('DELETE FROM deliveries WHERE scope=?').run(key);
    this.reload();
    return true;
  }
  reload() {
    this.rows = new Map();
    this.local = new Map();
    this.hints = new Map();
    for (const row of this.db.prepare('SELECT * FROM rooms').all()) {
      const doc = JSON.parse(row.doc),
        r = {
          ...doc,
          accepted: !!row.accepted,
          local: localScope(doc.policy, this.ledger.id),
          scope: row.scope,
        };
      if (doc.policy.owner === this.ledger.id && this.recoveryRev(row.scope) >= doc.policy.rev) {
        this.db.prepare('DELETE FROM deliveries WHERE scope=?').run(row.scope);
        continue;
      }
      if (doc.policy.owner !== this.ledger.id) {
        const choice = this.participation.get(
          roomId(doc.policy.owner, doc.policy.source),
          this.ledger.id
        )?.state;
        if (choice === 'left' || choice === 'declined') r.accepted = false;
        const head = this.memberHead(row.scope);
        if (
          head &&
          (head.rev > doc.policy.rev || (head.rev === doc.policy.rev && head.signature !== doc.signature))
        ) {
          this.db.prepare('DELETE FROM deliveries WHERE scope=?').run(row.scope);
          continue;
        }
      }
      this.rows.set(row.scope, r);
      this.local.set(r.local, r);
    }
    for (const { scope: key, doc } of this.ledger.db
      .prepare('SELECT scope,doc FROM owner_hints WHERE owner=?')
      .all(this.ledger.id)) {
      if (this.rows.has(key)) continue;
      const { policy } = JSON.parse(doc);
      const row = {
        scope: key,
        local: localScope(policy, this.ledger.id),
        accepted: true,
        recoveryPending: true,
        policy: { ...policy, members: [[this.ledger.id, 63]] },
      };
      this.hints.set(key, row);
      this.local.set(row.local, row);
    }
  }
  save(doc, accepted) {
    this.proofs.observe(scope(doc.policy), doc.policy.anchors);
    this.db
      .prepare('INSERT OR REPLACE INTO rooms VALUES(?,?,?)')
      .run(scope(doc.policy), JSON.stringify(doc), Number(Boolean(accepted)));
  }
  historical(row, event, blocked = () => false) {
    if (this.proofs.allowed(row, event, blocked)) return true;
    if (!row?.accepted || row.policy.until <= Date.now() || event?.scope !== row.scope) return false;
    // Previously issued snapshots can still carry individually signed event permits.
    if (
      !row.policy.archive?.some(
        ([origin, seq, sig]) => origin === event.origin && seq === event.seq && sig === event.signature
      )
    )
      return false;
    const id = writerId(event);
    return Boolean(id && !blocked(id));
  }
  proofNeed(row, events, blocked) {
    return this.proofs.need(row, events, blocked);
  }
  proofPage(row, request, blocked) {
    return this.proofs.page(row, request, blocked);
  }
  receiveProof(row, page, blocked) {
    return this.proofs.receive(row, page, blocked);
  }
  publish(
    {
      source,
      channel,
      type,
      title,
      name,
      members,
      appearance,
      deleted,
      confirmRecovery,
      expectedRevision,
      inviteRights,
      invitePaused,
      inviteBans,
    },
    delegatedGrant = false
  ) {
    check(uuid.test(source) && Array.isArray(members));
    const owner = this.ledger.id,
      now = Date.now();
    let visual;
    if (type === 'group') check(appearance === undefined);
    else {
      for (const row of this.rows.values())
        if (row.policy.owner === owner && row.policy.source === source && row.policy.type !== 'group')
          visual = newestAppearance(visual, row.policy.appearance);
      if (appearance !== undefined) {
        const requested = cleanAppearanceFields(appearance);
        if (!visual || JSON.stringify(requested) !== JSON.stringify(cleanAppearanceFields(visual)))
          visual = { rev: (visual?.rev || 0) + 1, ...requested };
      }
    }
    const p = clean({
      v: 1,
      owner,
      source,
      channel,
      type,
      title,
      name,
      members,
      rev: 1,
      until: PERMANENT,
      ...(deleted !== undefined ? { deleted } : {}),
      ...(visual ? { appearance: visual } : {}),
    });
    check(p.members.some(([id, rights]) => id === owner && rights === 63));
    const key = scope(p),
      current = this.rows.get(key)?.policy,
      hint =
        !current &&
        this.ledger.db.prepare('SELECT doc FROM owner_hints WHERE scope=? AND owner=?').get(key, owner),
      prior = current || (hint && JSON.parse(hint.doc).policy);
    if (expectedRevision !== undefined) check(expectedRevision === (prior?.rev || 0));
    if (hint) check(confirmRecovery === true && p.members.length === 1 && p.members[0][0] === owner);
    if (current?.deleted) return;
    const same =
      current &&
      prior.until > now + 86400000 &&
      JSON.stringify({ ...prior, rev: 1, until: 0, archive: undefined, anchors: undefined }) ===
        JSON.stringify({ ...p, until: 0 });
    const room = roomId(owner, source);
    if (p.type !== 'group' && this.governance.held(room)) {
      if (same) return;
      throw Error(msg('Sunucu izinleri değişti.'));
    }
    if (p.type !== 'group' && !delegatedGrant) {
      const governance = this.governance.snapshot(room);
      if (governance && !governance.admins.includes(owner)) {
        if (same) return;
        throw Error(msg('Sunucu izinleri değişti.'));
      }
    }
    if (same) {
      if (p.type !== 'group') {
        this.governance.configure(key, p, inviteRights, invitePaused, inviteBans);
        if (!this.governance.snapshot(room)) this.governance.refreshMembers(room);
      }
      return;
    }
    if (!prior) check(this.rows.size < 2048);
    p.rev = hint ? Math.max(Date.now(), prior.rev + 1) : (prior?.rev || 0) + 1;
    check(Number.isSafeInteger(p.rev));
    if (prior?.archive?.length) p.archive = prior.archive;
    const anchors = this.proofs.checkpoint(key, prior, p);
    if (anchors.length) p.anchors = anchors;
    const seal = (policy) => ({
      policy,
      signature: sign(null, bytes(policy), this.ledger.signingKey()).toString('base64'),
    });
    const doc = seal(p),
      {
        archive: oldPermits,
        anchors: oldAnchors,
        appearance: oldAppearance,
        deleted: deletedMarker,
        ...masked
      } = p;
    // Include former members so that withdrawing access also wakes delivery.
    const recipients = new Set([...(prior?.members || []), ...p.members].map(([id]) => id));
    recipients.delete(owner);
    this.db.exec('SAVEPOINT publish_room');
    try {
      if (p.type !== 'group' && !hint)
        this.governance.configure(key, p, inviteRights, invitePaused, inviteBans);
      this.save(doc, true);
      const withdrawn = new Map();
      for (const id of recipients)
        if (!present(p, id))
          withdrawn.set(id, seal({ ...masked, title: '', name: '', members: [], revoked: id }));
      for (const id of recipients) {
        if (!present(p, id)) {
          this.enqueue(id, key, withdrawn.get(id));
          this.db
            .prepare('INSERT OR REPLACE INTO withdrawals VALUES(?,?,?)')
            .run(id, key, JSON.stringify(withdrawn.get(id)));
          continue;
        }
        this.db.prepare('DELETE FROM withdrawals WHERE peer=? AND scope=?').run(id, key);
        let forwards = [];
        if (positive(prior, id) && positive(p, id)) {
          // Preserve still-pending withdrawals when a newer policy overtakes a queued update.
          const previous = this.delivery(id, key);
          forwards = (previous?.forward || []).filter(
            (f) => !present(p, f.policy.revoked) && !withdrawn.has(f.policy.revoked)
          );
          if (withdrawn.size) {
            const carrier = sign(null, carrierBytes(p, id), this.ledger.signingKey()).toString('base64');
            forwards.push(...[...withdrawn.values()].map((item) => ({ ...item, carrier })));
          }
        }
        this.enqueue(id, key, forwards.length ? { ...doc, forward: forwards.slice(-64) } : doc);
      }
      this.db.exec('RELEASE publish_room');
    } catch (error) {
      this.db.exec('ROLLBACK TO publish_room; RELEASE publish_room');
      throw error;
    }
    this.checkpoint(key, doc);
    this.reload();
    if (p.type !== 'group' && !delegatedGrant) this.governance.refreshMembers(room);
    return recipients;
  }
  grantDefaultChannels(channels, recipient) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const { row, rights } of channels) {
        const p = row.policy;
        if (!present(p, recipient))
          this.publish(
            {
              source: p.source,
              channel: p.channel,
              type: p.type,
              title: p.title,
              name: p.name,
              members: [...p.members, [recipient, rights]],
              expectedRevision: p.rev,
            },
            true
          );
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      this.reload();
      throw error;
    }
  }
  accept(id) {
    this.choose(id, true);
  }
  leave(id) {
    this.choose(id, false);
  }
  // Called only after verification of the signed recipient envelope and its expiry.
  importInvitation(owner, id, choice, docs) {
    const self = this.ledger.id,
      existing = this.participation.get(id, self);
    check(this.ledger.trusted(owner) && docs.length > 0 && docs.length <= 32);
    if (existing && existing.state !== 'joined' && choice < existing.seq)
      throw Error(msg('Bu davetten sonra alandan ayrıldın veya daveti reddettin. Yeni bir davet iste.'));
    const seen = new Set(),
      updates = [];
    let additions = 0;
    for (const doc of docs) {
      const p = signedPolicy(doc),
        key = scope(p),
        prior = this.rows.get(key);
      const head = this.memberHead(key);
      if (head && !prior) check(p.rev > head.rev || (p.rev === head.rev && head.signature === doc.signature));
      check(
        p.owner === owner &&
          roomId(owner, p.source) === id &&
          p.type !== 'group' &&
          !p.revoked &&
          present(p, self) &&
          p.members.some(([who, rights]) => who === owner && rights === 63) &&
          !seen.has(key)
      );
      seen.add(key);
      let effective = { policy: p, signature: doc.signature };
      if (prior) {
        if (prior.policy.rev === p.rev) check(prior.signature === doc.signature);
        if (prior.policy.rev >= p.rev) {
          if (!present(prior.policy, self)) throw Error(msg('Bu kanalın davet izni geri alındı.'));
          effective = { policy: prior.policy, signature: prior.signature };
        } else {
          stableAnchors(prior.policy.anchors, p.anchors);
          if (prior.policy.archive?.length) {
            const permits = new Set((p.archive || []).map((item) => JSON.stringify(item)));
            check(prior.policy.archive.every((item) => permits.has(JSON.stringify(item))));
          }
        }
      } else additions++;
      updates.push([key, effective, prior]);
    }
    check(this.rows.size + additions <= 2048);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, doc, prior] of updates) {
        this.save(doc, true);
        if (prior && prior.policy.rev < doc.policy.rev)
          this.db.prepare('DELETE FROM deliveries WHERE scope=?').run(key);
      }
      if (existing?.state !== 'joined') this.participation.record(owner, id, self, 'joined');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    for (const [key, doc] of updates) this.rememberMemberHead(key, doc);
    this.participation.rememberChoice(id);
    this.reload();
  }
  choose(id, join) {
    const self = this.ledger.id;
    const rows = [...this.rows.values()].filter(
      (r) => r.policy.owner !== self && roomId(r.policy.owner, r.policy.source) === id
    );
    const granted = rows.filter((r) => r.policy.until > Date.now() && present(r.policy, self));
    check(granted.length);
    const owner = granted[0].policy.owner;
    if (join) check(!this.governance.blocked(owner));
    if (join && !this.ledger.trusted(owner) && this.governance.hasIntroduction(id, owner))
      check(this.governance.canUseIntroduction(id, owner));
    const existing = this.participation.get(id, self);
    const state = join
      ? 'joined'
      : granted.some((r) => r.accepted) || existing?.state === 'left'
        ? 'left'
        : 'declined';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of join ? granted : rows) {
        this.db.prepare('UPDATE rooms SET accepted=? WHERE scope=?').run(Number(join), r.scope);
        if (!join) this.db.prepare('DELETE FROM deliveries WHERE scope=?').run(r.scope);
      }
      if (existing?.state !== state) this.participation.record(granted[0].policy.owner, id, self, state);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.participation.rememberChoice(id);
    this.reload();
  }
  delivery(peer, key) {
    const row = this.db.prepare('SELECT doc FROM deliveries WHERE peer=? AND scope=?').get(peer, key);
    return row ? JSON.parse(row.doc) : null;
  }
  enqueue(peer, key, doc) {
    const old = this.delivery(peer, key);
    if (old && old.policy.rev >= doc.policy.rev) return;
    this.db.prepare('INSERT OR REPLACE INTO deliveries VALUES(?,?,?)').run(peer, key, JSON.stringify(doc));
  }
  targets() {
    return this.db
      .prepare(
        'SELECT peer FROM deliveries UNION SELECT owner AS peer FROM participation WHERE peer=? AND pending=1 ORDER BY peer'
      )
      .all(this.ledger.id)
      .map((row) => row.peer);
  }
  receiveSponsored(inviter, doc, cert) {
    const p = signedPolicy(doc),
      self = this.ledger.id;
    check(
      p.type !== 'group' &&
        !p.deleted &&
        !p.revoked &&
        p.owner !== self &&
        present(p, self) &&
        present(p, inviter) &&
        inviter !== self
    );
    this.governance.verifySponsor(inviter, p, cert);
    const changed = this.receive(inviter, { policy: p, signature: doc.signature }, cert);
    this.governance.rememberSponsor(cert);
    return changed;
  }
  receive(peer, doc, sponsorship = null) {
    const p = signedPolicy(doc),
      self = this.ledger.id,
      key = scope(p),
      prior = this.rows.get(key),
      direct = p.owner === peer;
    check(endpoint(peer) && p.until > Date.now());
    if (p.owner === self) {
      check(
        peer !== self &&
          (this.ledger.trusted(peer) || this.governance.hasIntroduction(roomId(p.owner, p.source), peer)) &&
          !p.revoked &&
          present(p, peer) &&
          p.members.some(([id, rights]) => id === self && rights === 63)
      );
      // Only a locally retained checkpoint can vouch for current access. An
      // old backup on a friend's device can prove authorship, not freshness.
      if (prior) {
        if (p.rev > prior.policy.rev || (p.rev === prior.policy.rev && doc.signature !== prior.signature))
          return this.quarantine(key, { policy: p, signature: doc.signature });
        if (p.rev === prior.policy.rev || present(prior.policy, peer)) return false;
        // The returned, originally authored grant establishes that this peer
        // may receive a targeted withdrawal even after an outbox was lost.
        const { appearance, archive, anchors, deleted, ...masked } = prior.policy;
        const policy = { ...masked, title: '', name: '', members: [], revoked: peer };
        const withdrawal = {
          policy,
          signature: sign(null, bytes(policy), this.ledger.signingKey()).toString('base64'),
        };
        this.db
          .prepare('INSERT OR REPLACE INTO withdrawals VALUES(?,?,?)')
          .run(peer, key, JSON.stringify(withdrawal));
        this.enqueue(peer, key, withdrawal);
        return true;
      }
      const checkpoint = this.ledger.db
        .prepare('SELECT scope,doc,rev FROM authored_rooms WHERE owner=? AND scope=?')
        .get(self, key);
      if (
        checkpoint &&
        checkpoint.rev >= p.rev &&
        this.recoveryRev(key) < checkpoint.rev &&
        (checkpoint.rev > p.rev || JSON.parse(checkpoint.doc).signature === doc.signature)
      ) {
        this.restoreOwnerRow(checkpoint);
        this.reload();
        return true;
      }
      return this.quarantine(key, { policy: p, signature: doc.signature });
    }
    if (p.revoked !== undefined) check(p.revoked === self);
    const head = this.memberHead(key);
    if (head && p.rev < head.rev) return false;
    if (head && p.rev === head.rev) check(doc.signature === head.signature);
    if (direct)
      check(
        this.ledger.trusted(peer) ||
          this.governance.hasIntroduction(roomId(p.owner, p.source), peer) ||
          (p.revoked === self && prior)
      );
    else if (sponsorship) {
      this.governance.verifySponsor(peer, p, sponsorship);
      check(present(p, self) && present(p, peer) && !p.revoked && !p.deleted && p.type !== 'group');
    } else {
      const matchedHead =
        !prior &&
        head?.signature === doc.signature &&
        this.participation.get(roomId(p.owner, p.source), self)?.state === 'joined';
      check((matchedHead || prior?.policy.owner === p.owner) && peer !== self);
      if (p.revoked === self) checkCarrier(p, peer, doc.carrier);
      else {
        check(
          this.ledger.contact?.(p.owner)?.state !== 'blocked' &&
            this.ledger.contact?.(peer)?.state !== 'blocked'
        );
        check(
          (matchedHead || (prior.accepted && positive(prior.policy, peer) && present(prior.policy, self))) &&
            positive(p, peer) &&
            present(p, self)
        );
      }
    }
    if (prior && prior.policy.rev > p.rev) return false;
    const duplicate = prior?.policy.rev === p.rev;
    if (duplicate) {
      check(prior.signature === doc.signature);
      if (!direct || !doc.forward?.length) return false;
    }
    check(prior || this.rows.size < 2048);
    check(
      p.members.length === 0
        ? p.revoked === self && (direct || Boolean(prior))
        : present(p, self) && p.members.some(([a, r]) => a === p.owner && r === 63)
    );
    if (p.members.length) stableAnchors(prior?.policy.anchors, p.anchors);
    if (p.members.length && prior?.policy.archive?.length) {
      const anchors = new Map((p.archive || []).map(([origin, seq, sig]) => [origin + '/' + seq, sig]));
      check(prior.policy.archive.every(([origin, seq, sig]) => anchors.get(origin + '/' + seq) === sig));
    }
    const joined = [...this.rows.values()].some(
      (r) =>
        r.policy.source === p.source && r.policy.owner === p.owner && r.accepted && present(r.policy, self)
    );
    const choice = this.participation.get(roomId(p.owner, p.source), self)?.state;
    const accepted =
      p.members.length > 0 &&
      choice !== 'left' &&
      choice !== 'declined' &&
      (prior?.accepted || joined || (!prior && choice === 'joined'));
    const verified = { policy: p, signature: doc.signature };
    const forwards = [];
    if (doc.forward !== undefined) {
      check(direct && Array.isArray(doc.forward) && doc.forward.length <= 64);
      if (prior?.accepted && positive(prior.policy, self) && positive(p, self)) {
        for (const f of doc.forward) {
          const tomb = signedPolicy(f);
          check(
            tomb.owner === p.owner &&
              scope(tomb) === key &&
              tomb.rev <= p.rev &&
              endpoint(tomb.revoked) &&
              !present(p, tomb.revoked)
          );
          checkCarrier(tomb, self, f.carrier);
          forwards.push({ policy: tomb, signature: f.signature, carrier: f.carrier });
        }
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.save(verified, accepted);
      if (!duplicate && accepted && prior?.accepted && positive(prior.policy, self) && positive(p, self)) {
        for (const [member] of p.members)
          if (member !== self && member !== peer && member !== p.owner && present(prior.policy, member))
            this.enqueue(member, key, verified);
      }
      for (const tomb of forwards) this.enqueue(tomb.policy.revoked, key, tomb);
      // A host may not continue advertising a stale private roster after its own withdrawal.
      if (!accepted) this.db.prepare('DELETE FROM deliveries WHERE scope=?').run(key);
      else
        for (const row of this.db.prepare('SELECT peer,doc FROM deliveries WHERE scope=?').all(key)) {
          if (!present(p, row.peer) && !JSON.parse(row.doc).policy.revoked)
            this.db.prepare('DELETE FROM deliveries WHERE scope=? AND peer=?').run(key, row.peer);
        }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.rememberMemberHead(key, verified);
    this.reload();
    return true;
  }
  queue(id) {
    const count = this.db.prepare('SELECT count(*) AS n FROM deliveries WHERE peer=?').get(id).n;
    if (!count) {
      this.page.delete(id);
      return [];
    }
    const offset = (this.page.get(id) || 0) % count;
    this.page.set(id, offset + 8);
    return this.db
      .prepare('SELECT doc FROM deliveries WHERE peer=? ORDER BY scope LIMIT 8 OFFSET ?')
      .all(id, offset)
      .map((r) => JSON.parse(r.doc));
  }
  ack(peer, key, rev) {
    const doc = this.delivery(peer, key);
    if (doc && doc.policy.rev === rev)
      this.db.prepare('DELETE FROM deliveries WHERE scope=? AND peer=?').run(key, peer);
  }
  rights(row, id) {
    if (!row?.accepted || row.recoveryPending || row.policy.deleted || row.policy.until <= Date.now())
      return null;
    return row.policy.members.find(([key]) => key === id)?.[1] ?? null;
  }
  close() {
    this.db.close();
  }
}
// A user's decision never edits the owner's authorization document. Only the deciding
// identity can advertise its intent, over an authenticated direct transport to the owner.
function choiceBytes(owner, room, peer, state, seq) {
  return Buffer.from(JSON.stringify(['turkcord.participation.v1', owner, room, peer, state, seq]));
}
class Participation {
  constructor(store) {
    this.store = store;
    this.db = store.db;
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS participation(room TEXT NOT NULL,peer TEXT NOT NULL,owner TEXT NOT NULL,state TEXT NOT NULL,seq INTEGER NOT NULL,sig TEXT NOT NULL,pending INTEGER NOT NULL,PRIMARY KEY(room,peer)) WITHOUT ROWID;'
    );
    this.getStmt = this.db.prepare('SELECT * FROM participation WHERE room=? AND peer=?');
    this.putStmt = this.db.prepare('INSERT OR REPLACE INTO participation VALUES(?,?,?,?,?,?,?)');
    store.ledger.db.exec(
      'CREATE TABLE IF NOT EXISTS my_room_choices(identity TEXT,room TEXT,owner TEXT,state TEXT,seq INTEGER,sig TEXT,PRIMARY KEY(identity,room)) WITHOUT ROWID'
    );
  }
  rememberChoice(room) {
    const identity = this.store.ledger.id,
      note = this.get(room, identity);
    if (!note) return;
    this.store.ledger.db
      .prepare(
        'INSERT INTO my_room_choices VALUES(?,?,?,?,?,?) ON CONFLICT(identity,room) DO UPDATE SET owner=excluded.owner,state=excluded.state,seq=excluded.seq,sig=excluded.sig WHERE excluded.seq>my_room_choices.seq'
      )
      .run(identity, room, note.owner, note.state, note.seq, note.sig);
  }
  restoreChoices() {
    const identity = this.store.ledger.id,
      ledger = this.store.ledger.db;
    const valid = (n) =>
      verify(
        null,
        choiceBytes(n.owner, n.room, identity, n.state, n.seq),
        publicKey(identity),
        Buffer.from(n.sig, 'base64')
      );
    for (const note of this.db.prepare('SELECT * FROM participation WHERE peer=?').all(identity)) {
      if (valid(note)) this.rememberChoice(note.room);
    }
    for (const note of ledger.prepare('SELECT * FROM my_room_choices WHERE identity=?').all(identity)) {
      const current = this.get(note.room, identity);
      if ((!current || note.seq > current.seq) && valid(note))
        this.putStmt.run(note.room, identity, note.owner, note.state, note.seq, note.sig, 1);
    }
  }
  get(room, peer) {
    return this.getStmt.get(room, peer);
  }
  record(owner, room, peer, state) {
    const seq = Math.max(Date.now(), (this.get(room, peer)?.seq || 0) + 1);
    const sig = sign(
      null,
      choiceBytes(owner, room, peer, state, seq),
      this.store.ledger.signingKey()
    ).toString('base64');
    this.putStmt.run(room, peer, owner, state, seq, sig, 1);
  }
  queue(owner) {
    return this.db
      .prepare(
        'SELECT room,state,seq,sig FROM participation WHERE owner=? AND peer=? AND pending=1 ORDER BY seq LIMIT 8'
      )
      .all(owner, this.store.ledger.id);
  }
  ack(owner, room, seq) {
    this.db
      .prepare('UPDATE participation SET pending=0 WHERE owner=? AND peer=? AND room=? AND seq=?')
      .run(owner, this.store.ledger.id, room, seq);
  }
  receive(peer, n) {
    const owner = this.store.ledger.id;
    check(
      endpoint(peer) &&
        peer !== owner &&
        uuid.test(n?.room) &&
        ['joined', 'left', 'declined'].includes(n.state) &&
        Number.isSafeInteger(n.seq) &&
        n.seq > 0 &&
        typeof n.sig === 'string' &&
        n.sig.length === 88
    );
    check(
      verify(
        null,
        choiceBytes(owner, n.room, peer, n.state, n.seq),
        publicKey(peer),
        Buffer.from(n.sig, 'base64')
      )
    );
    const old = this.get(n.room, peer);
    if (old && old.seq >= n.seq) {
      if (old.seq === n.seq) check(old.sig === n.sig);
      return false;
    }
    if (
      ![...this.store.rows.values()].some(
        (r) =>
          r.policy.owner === owner && roomId(owner, r.policy.source) === n.room && present(r.policy, peer)
      )
    )
      return false;
    this.putStmt.run(n.room, peer, owner, n.state, n.seq, n.sig, 0);
    if (this.store.governance.rows(n.room).length)
      this.store.governance.refreshMembers(
        n.room,
        n.state !== 'joined' || (old && old.seq + 1 < n.seq) ? peer : undefined
      );
    return true;
  }
  statuses(room) {
    return this.db
      .prepare('SELECT peer,state FROM participation WHERE room=? AND owner=? ORDER BY peer')
      .all(room, this.store.ledger.id);
  }
}
module.exports = { RoomStore, scope, roomId };
