const { msg } = require('./app/locale-format.mjs');
// Coordinates signed room state, direct delivery and mailbox fallback. The
// network worker owns sockets while this process resolves access to local history.

'use strict';
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');
const { EventEmitter } = require('node:events');
const { HistoryStore } = require('./sync-store.cjs');
const { PeerLedger } = require('./peer-ledger.cjs');
const referral = require('./peer-referral.cjs');
const { RoomStore, scope: roomScope, roomId } = require('./peer-rooms.cjs');
const roomInvites = require('./peer-room-invite.cjs');
const { TransportProcess } = require('./transport-process.cjs');
const { CoordinationClient, friendCode } = require('./native/transport/coordination.cjs');
const configuredCoordination = require('./native/transport/coordination-config.json').url;
const { CONNECT, STREAM, MEDIA_HEARTBEAT_MS, mediaGrantKey } = require('./app/peer-rights.mjs');
const { validBoardSignal } = require('./app/whiteboard-protocol.mjs');
const { validFileSignal, fileRelaySlot } = require('./app/file-signal.mjs');
const {
  FRIEND_LINK_PREFIX,
  SPACE_LINK_PREFIX,
  friendLink,
  friendIdentity,
  spaceLink,
  spaceIdentity,
  shortPeerCode,
  shortPeerLink,
} = require('./app/peer-links.mjs');
const { endpoint, actor, digest, directScope, eventKey, operations, frames } = require('./peer-contract.cjs');
const { SignalRoutes, privatePacket, WIRE } = require('./native/signal/routes.cjs');
const signalIssue = {
  legacy: msg('Eski sürümle şifreli mesaj ve dosya alışverişi yapılamıyor. İki cihazda da Turkcord’u güncelle.'),
  pending: msg('Şifreli bağlantı bekleniyor. İki cihazda da Turkcord’un güncel sürümünü aç.'),
  identity: msg('Arkadaşının şifreleme kimliği değişti. Parmak izini kendisiyle doğrula, sonra arkadaşlıktan çıkarıp yeniden ekle.'),
};
const { normalizeZone } = require('./native/transport/srv-discovery.cjs');
const { normalizeFriendQuery } = require('./app/friend-lookup.mjs');
const MAX_WIRE = 196608,
  MAX_ACTIVE = 8;
const fail = () => {
  throw Error(msg('Eş bağlantısı veya kapsam için izin yok.'));
};
const control = (s, n) => typeof s === 'string' && s.length <= n && !/[\x00-\x1f]/u.test(s);
const mediaToken = (value) =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
function checkedPreferences(p) {
  if (
    !p ||
    typeof p.mdns !== 'boolean' ||
    typeof p.discovery !== 'boolean' ||
    !(
      p.relayMode === 'default' ||
      p.relayMode === 'disabled' ||
      (Array.isArray(p.relayMode) &&
        p.relayMode.length > 0 &&
        p.relayMode.length <= 4 &&
        p.relayMode.every((url) => {
          try {
            const u = new URL(url);
            return (
              url.length <= 300 &&
              u.protocol === 'https:' &&
              !u.username &&
              !u.password &&
              !u.search &&
              !u.hash &&
              u.pathname === '/'
            );
          } catch {
            return false;
          }
        }))
    )
  )
    throw Error(msg('Geçersiz keşif veya aktarım ayarı.'));
  const iceServers = p.iceServers ?? [];
  if (!Array.isArray(iceServers) || iceServers.length > 8) fail();
  for (const s of iceServers) {
    if (
      !s ||
      !control(s.urls, 300) ||
      !/^(stun|turn|turns):[^\s/@#]+$/.test(s.urls) ||
      !control(s.username || '', 128) ||
      !control(s.credential || '', 512)
    )
      fail();
  }
  return {
    mdns: p.mdns,
    discovery: p.discovery,
    dnsZone: normalizeZone(p.dnsZone),
    relayMode: p.relayMode,
    iceServers,
    publicDirectory: p.publicDirectory !== false,
    coordinationRelay: p.coordinationRelay !== false,
  };
}
class PeerNetwork extends EventEmitter {
  constructor(folder, profile, protection, options = {}) {
    super();
    mkdirSync(folder, { recursive: true });
    this.folder = folder;
    this.profile = profile;
    this.options = options;
    const { protect, unprotect, openDatabase } = protection;
    this.ledger = new PeerLedger(join(folder, 'identity.sqlite'), { name: profile.name, protect, unprotect, openDatabase });
    this.settings = this.ledger.openDatabase(join(folder, 'options.sqlite'));
    this.settings.exec('CREATE TABLE IF NOT EXISTS options(k TEXT PRIMARY KEY,v TEXT NOT NULL)');
    this.protection = protection;
    const saved = this.get('network');
    if (saved?.iceProtected) {
      saved.iceServers = JSON.parse(unprotect(Buffer.from(saved.iceProtected, 'base64')).toString());
    }
    this.prefs = checkedPreferences(
      saved || {
        mdns: true,
        discovery: true,
        relayMode: 'default',
        iceServers: options.relayMode === 'disabled' ? [] : [{ urls: 'stun:stun.cloudflare.com:3478' }],
      }
    );
    this.hints = new Map();
    this.seen = new Map();
    this.routes = new Map();
    this.busy = new Set();
    this.retry = new Map();
    this.rate = new Map();
    this.connectionErrors = new Map();
    this.relayPreferred = new Map();
    this.wakePending = new Set();
    this.mediaCalls = new Map();
    this.mediaRoundTombstones = new Map();
    this.coordinationUrl =
      options.coordinationUrl ?? (options.relayMode === 'disabled' ? '' : configuredCoordination);
    this.position = new Map();
    this.state = 'starting';
    this.lastError = '';
    this.presence = 'online';
    this.closed = false;
    this.running = null;
    this.backoff = 1000;
    this.openJournal();
    this.runCoordination();
    this.runTransport();
    this.timer = setInterval(() => this.tick(), 2000);
    this.timer.unref?.();
  }
  get(k) {
    const row = this.settings.prepare('SELECT v FROM options WHERE k=?').get(k);
    return row ? JSON.parse(row.v) : null;
  }
  set(k, v) {
    this.settings.prepare('INSERT OR REPLACE INTO options VALUES(?,?)').run(k, JSON.stringify(v));
  }
  retire() {
    const contacts = new Set();
    for (const r of this.rooms.rows.values())
      if (r.accepted) for (const [id] of r.policy.members) if (id !== this.ledger.id) contacts.add(id);
    const status = this.ledger.retire([...contacts]);
    void this.coordination?.unpublish();
    this.seen.clear();
    this.retry.clear();
    this.kick(true);
    this.emitUpdate();
    return status;
  }
  openJournal() {
    const id = this.ledger.id;
    this.signalRoutes = new SignalRoutes(this);
    this.history = new HistoryStore(
      join(this.folder, 'journal-' + id + '.sqlite'),
      actor(id),
      this.ledger.signingKey(),
      this.ledger.openDatabase
    );
    this.mail = new (require('./peer-mail-runtime.cjs').MailRuntime)(this);
    void this.mail.ready().catch(() => {});
    this.settings.exec(
      'CREATE TABLE IF NOT EXISTS receipts(peer TEXT,scope TEXT,origin TEXT,seq INTEGER NOT NULL,PRIMARY KEY(peer,scope,origin))'
    );
    this.rooms = new RoomStore(join(this.folder, 'rooms-' + id + '.sqlite'), this.ledger, this.history);
  }
  emitUpdate() {
    if (this.closed || this.notice) return;
    this.notice = setTimeout(() => {
      this.notice = null;
      if (!this.closed) this.emit('event', { type: 'status' });
    }, 100);
  }
  runCoordination() {
    if (
      this.closed ||
      this.coordination ||
      !this.coordinationUrl ||
      (!this.prefs.publicDirectory && !this.prefs.coordinationRelay)
    )
      return;
    const client = new CoordinationClient(this.coordinationUrl, this.ledger, {
      allowLocal: this.options.allowLocalCoordination,
    });
    this.coordination = client;
    client.on('packet', ({ peerId, payload }) => {
      if (!this.closed && client === this.coordination && this.prefs.coordinationRelay)
        void this.receive(peerId, payload).catch(() => {});
    });
    client.on('state', () => {
      if (client !== this.coordination || this.closed) return;
      if (client.ready) this.retry.clear();
      this.emitUpdate();
      this.kick();
    });
    this.tickCoordination();
  }
  tickCoordination() {
    const client = this.coordination;
    if (!client) return;
    if (this.prefs.coordinationRelay) client.tick();
    if (this.prefs.publicDirectory && !this.ledger.isRetired()) {
      const address = this.transport?.address || this.address;
      const relay = address?.relay || null;
      if (relay !== this.lastAdvertisedRelay) {
        this.lastAdvertisedRelay = relay;
        client.nextPublish = 0;
      }
      void client.publish(this.get('selfProfile')?.data || this.profile, address);
    }
  }
  async findPeers(query) {
    if (typeof query !== 'string' || query.length > 100) fail();
    const q = normalizeFriendQuery(query);
    if (!q) return [];
    if (!this.coordination)
      throw Error(
        msg('Kullanıcı adı araması için dizine bağlanılamadı. Arkadaşının davet bağlantısını kullanabilirsin.')
      );
    const records = await this.coordination.search(q),
      results = new Map();
    const known = this.status(),
      people = new Map([...known.people, ...known.contacts].map((p) => [p.id, p]));
    for (const r of records)
      if (r.id !== this.ledger.id && !this.isBlocked(r.id)) {
        this.coordination.cacheHint(r.id, r.address, Date.now() + 60000);
        results.set(r.id, {
          id: r.id,
          name: r.name,
          username: r.username,
          code: shortPeerLink('TC', r.code),
          online: people.get(r.id)?.online || false,
          friend: this.ledger.trusted(r.id),
        });
      }
    return [...results.values()]
      .sort(
        (a, b) =>
          Number(normalizeFriendQuery(b.username) === q) - Number(normalizeFriendQuery(a.username) === q)
      )
      .slice(0, 20);
  }
  runTransport() {
    if (this.closed || this.running || this.transport) return;
    const t = new TransportProcess({ ...this.prefs, ...this.options });
    this.transport = t;
    t.on('packet', ({ peerId, payload }) => {
      if (!this.closed && t === this.transport) void this.receive(peerId, payload).catch(() => {});
    });
    t.on('discovered', ({ peerId }) => {
      if (this.ledger.trusted(peerId) || this.ledger.targets().includes(peerId)) {
        this.retry.delete(peerId);
        this.kick();
      }
    });
    t.on('address', () => {
      this.tickCoordination();
      this.emitUpdate();
    });
    t.on('error', () => {
      if (t === this.transport) this.restartLater(t);
    });
    t.on('stopped', () => {
      if (t === this.transport) this.restartLater(t);
    });
    const seed = this.ledger.transportSeed();
    this.running = Promise.resolve()
      .then(() => t.start(seed))
      .then((info) => {
        if (this.closed || t !== this.transport) return;
        if (info.id !== this.ledger.id) throw Error(msg('Uç nokta kimliği eşleşmiyor.'));
        this.address = info.address;
        this.state = 'ready';
        this.backoff = 1000;
        this.lastError = '';
        this.emitUpdate();
        this.kick();
      })
      .catch(() => {
        if (t === this.transport) this.restartLater(t);
      })
      .finally(() => {
        seed.fill(0);
        this.running = null;
      });
  }
  restartLater(t) {
    if (t !== this.transport || this.closed) return;
    this.mediaCalls.clear();
    this.transport = null;
    this.address = null;
    this.state = 'offline';
    this.lastError = msg('Ağ bağlantısı yeniden deneniyor.');
    this.nextStart = Date.now() + this.backoff;
    this.backoff = Math.min(30000, this.backoff * 2);
    void Promise.resolve(t.close()).catch(() => {});
    this.emitUpdate();
  }
  code() {
    return this.ledger.isRetired()
      ? ''
      : this.coordination?.directoryReady && this.prefs.publicDirectory
        ? shortPeerLink('TC', friendCode(this.ledger.id))
        : friendLink(this.ledger.id);
  }
  addressCode() {
    const base = this.ledger.friendCode();
    if (!base) return '';
    const address = this.transport?.address || this.address;
    return address ? base + '#' + Buffer.from(JSON.stringify(address)).toString('base64url') : base;
  }
  contact(id) {
    return this.ledger.contact(id);
  }
  isBlocked(id) {
    return this.ledger.isRetired(id) || this.contact(id)?.state === 'blocked';
  }
  scopeInfo(scope) {
    const row = this.rooms.rows.get(scope) || this.rooms.local.get(scope) || this.rooms.hints?.get(scope);
    if (row) return { scope: row.scope, local: row.local, row };
    if (typeof scope === 'string' && scope.startsWith('dm/n1.')) {
      const peer = this.ledger.contacts().find((c) => directScope(c.id, this.ledger.id) === scope)?.id;
      if (peer) return { scope, local: scope, peer };
    }
    return null;
  }
  rights(info, id) {
    if (this.ledger.isRetired() || !info || (id !== this.ledger.id && this.isBlocked(id))) return null;
    if (info.row) return this.rooms.rights(info.row, id);
    return this.ledger.trusted(info.peer) && (id === info.peer || id === this.ledger.id) ? 63 : null;
  }
  common(id) {
    if (this.ledger.isRetired() || this.isBlocked(id)) return [];
    const result = [];
    if (this.ledger.trusted(id)) {
      const scope = directScope(this.ledger.id, id);
      result.push({ scope, local: scope, peer: id });
    }
    for (const row of this.rooms.rows.values())
      if (
        this.participating(row, id) &&
        this.rooms.rights(row, id) !== null &&
        this.rooms.rights(row, this.ledger.id) !== null
      )
        result.push({ scope: row.scope, local: row.local, row });
    return result;
  }
  participating(row, id) {
    if (row.policy.owner !== this.ledger.id) return true;
    const state = this.rooms.participation.get(roomId(row.policy.owner, row.policy.source), id)?.state;
    return state !== 'left' && state !== 'declined';
  }
  roomPeers(room) {
    const peers = new Set();
    for (const { policy } of this.rooms.rows.values()) {
      if (roomId(policy.owner, policy.source) !== room) continue;
      peers.add(policy.owner);
      for (const [id] of policy.members) peers.add(id);
    }
    return peers;
  }
  spaceRow(id) {
    for (const row of this.rooms.rows.values()) {
      if (row.policy.type !== 'group' && roomId(row.policy.owner, row.policy.source) === id &&
          this.rooms.rights(row, this.ledger.id) !== null) return row;
    }
    return null;
  }
  canShowProfile(id) {
    if (this.ledger.trusted(id)) return true;
    const share = this.get('privacy')?.share;
    return share === 'friends'
      ? false
      : this.common(id).some((s) => s.row && (share !== 'small' || s.row.policy.members.length <= 16));
  }
  member(info, id, op) {
    const rights = this.rights(info, id);
    if (rights === null) return false;
    const bit = {
      create: 1,
      edit: 1,
      delete: 1,
      react: 2,
      pin: 4,
      thread: 8,
      media: CONNECT,
      stream: STREAM,
    }[op];
    return bit !== undefined && (rights & bit) !== 0;
  }
  mediaKey(scope, id) {
    return scope + '\0' + id;
  }
  mediaAuthorized(info, id) {
    return (
      !!info &&
      endpoint(id) &&
      id !== this.ledger.id &&
      (!info.row || this.participating(info.row, id)) &&
      this.member(info, id, 'media') &&
      this.member(info, this.ledger.id, 'media')
    );
  }
  mediaGrant(info, id) {
    return info.row
      ? mediaGrantKey(info.row.policy.type, this.rights(info, this.ledger.id), this.rights(info, id))
      : null;
  }
  mediaCurrent(call, now = Date.now()) {
    const info = this.scopeInfo(call.scope);
    // Incoming packets still require the current signed room revision. Keep
    // existing media sockets only if this pair's live authorization matches.
    return (
      this.mediaAuthorized(info, call.id) &&
      this.mediaGrant(info, call.id) === call.grant &&
      (info.peer ? this.ledger.generation(call.id) : null) === call.generation &&
      (!call.local || now - call.local.at < MEDIA_HEARTBEAT_MS) &&
      (!call.remote || now - call.remote.at < MEDIA_HEARTBEAT_MS)
    );
  }
  forgetMediaRound(call, round) {
    const state = call.rounds.get(round);
    if (!state) return;
    call.rounds.delete(round);
    if (this.mediaRoundTombstones.size >= 2048)
      this.mediaRoundTombstones.delete(this.mediaRoundTombstones.keys().next().value);
    this.mediaRoundTombstones.set(call.id + ':' + round, Date.now() + MEDIA_HEARTBEAT_MS);
    if (state.opening || state.opened) void this.transport?.closeMediaBridge(call.id, round).catch(() => {});
  }
  closeMediaRounds(call) {
    for (const round of call.rounds.keys()) this.forgetMediaRound(call, round);
  }
  pruneMediaCalls() {
    const now = Date.now();
    for (const [key, until] of this.mediaRoundTombstones)
      if (until <= now) this.mediaRoundTombstones.delete(key);
    for (const [key, call] of this.mediaCalls)
      if (!this.mediaCurrent(call)) {
        this.closeMediaRounds(call);
        this.mediaCalls.delete(key);
      }
  }
  noteMediaSignal(info, id, data, outbound) {
    if (!['call', 'offer'].includes(data.kind)) return;
    const key = this.mediaKey(info.scope, id),
      side = outbound ? 'local' : 'remote',
      other = outbound ? 'remote' : 'local';
    let call = this.mediaCalls.get(key);
    if (call && !this.mediaCurrent(call)) {
      this.closeMediaRounds(call);
      this.mediaCalls.delete(key);
      call = null;
    }
    if (data.kind === 'call') {
      if (mediaToken(data.leave) && data.leave === call?.[side]?.nonce) {
        this.closeMediaRounds(call);
        this.mediaCalls.delete(key);
        return;
      }
      if (!mediaToken(data.session)) return;
      const sequenced = data.started !== undefined || data.sequence !== undefined;
      if (
        sequenced &&
        (!Number.isSafeInteger(data.started) ||
          data.started <= 0 ||
          !Number.isSafeInteger(data.sequence) ||
          data.sequence <= 0)
      )
        return;
      const prior = call?.[side];
      if (prior?.nonce === data.session) {
        if (prior.started !== null && prior.started !== undefined && data.started !== prior.started) return;
        if (
          prior.sequence !== null &&
          prior.sequence !== undefined &&
          (!sequenced || data.sequence <= prior.sequence)
        )
          return;
      } else if (
        prior &&
        sequenced &&
        prior.started !== null &&
        prior.started !== undefined &&
        data.started <= prior.started
      )
        return;
      if (!call) {
        this.pruneMediaCalls();
        const remoteOnly = [...this.mediaCalls].filter(([, entry]) => !entry.local);
        if (!outbound && remoteOnly.length >= 24) return;
        if (this.mediaCalls.size >= 48) {
          if (!outbound || !remoteOnly.length) return;
          const [oldKey, oldCall] = remoteOnly[0];
          this.closeMediaRounds(oldCall);
          this.mediaCalls.delete(oldKey);
        }
        call = {
          scope: info.scope,
          id,
          grant: this.mediaGrant(info, id),
          generation: info.peer ? this.ledger.generation(id) : null,
          rounds: new Map(),
        };
        this.mediaCalls.set(key, call);
      }
      if (call[side]?.nonce !== data.session) this.closeMediaRounds(call);
      call[side] = {
        nonce: data.session,
        at: Date.now(),
        started: sequenced ? data.started : null,
        sequence: sequenced ? data.sequence : null,
      };
      return;
    }
    const sideOffers = outbound ? this.ledger.id < id : id < this.ledger.id;
    if (
      !call?.local ||
      !call.remote ||
      data.from !== call[side].nonce ||
      data.to !== call[other].nonce ||
      !mediaToken(data.round) ||
      data.packet?.bridgeMode !== true ||
      data.packet.description?.type !== (sideOffers ? 'offer' : 'answer')
    )
      return;
    let state = call.rounds.get(data.round);
    if (!state) {
      if (
        this.mediaRoundTombstones.has(id + ':' + data.round) ||
        [...this.mediaCalls.values()].some(
          (otherCall) => otherCall !== call && otherCall.id === id && otherCall.rounds.has(data.round)
        )
      )
        return;
      if (call.rounds.size >= 4) {
        const inactive = [...call.rounds].find(([, candidate]) => !candidate.opened && !candidate.opening);
        if (!inactive) return;
        this.forgetMediaRound(call, inactive[0]);
      }
      state = { local: false, remote: false, opened: false, opening: null };
      call.rounds.set(data.round, state);
    }
    state[side] = true;
  }
  async mediaBridge(op, arg) {
    const { id, scope, round } = arg || {};
    if (!endpoint(id) || !mediaToken(round)) fail();
    const info = this.scopeInfo(scope),
      key = info && this.mediaKey(info.scope, id),
      call = this.mediaCalls.get(key),
      state = call?.rounds.get(round);
    if (op === 'mediaBridgeClose') {
      if (state) this.forgetMediaRound(call, round);
      return true;
    }
    if (
      !state?.local ||
      !state.remote ||
      !this.mediaCurrent(call) ||
      !this.transport ||
      this.state !== 'ready'
    )
      fail();
    if (op === 'mediaBridgeStatus') return state.opened ? this.transport.mediaBridgeStatus(id, round) : null;
    if (state.opening) return state.opening;
    if (state.opened) return state.opened;
    const transport = this.transport;
    state.opening = (async () => {
      let hint = this.get('address/' + id) || undefined;
      if (!hint && this.coordination?.ready) hint = (await this.coordination.hint(id)) || undefined;
      if (
        this.closed ||
        transport !== this.transport ||
        !this.mediaCurrent(call) ||
        call.rounds.get(round) !== state
      )
        fail();
      const bridge = await transport.openMediaBridge(id, round, hint);
      if (
        this.closed ||
        transport !== this.transport ||
        !this.mediaCurrent(call) ||
        call.rounds.get(round) !== state
      ) {
        await transport.closeMediaBridge(id, round).catch(() => {});
        fail();
      }
      state.opened = bridge;
      return bridge;
    })();
    try {
      return await state.opening;
    } finally {
      state.opening = null;
    }
  }
  peers() {
    if (this.ledger.isRetired()) return this.ledger.targets();
    const ids = new Set([
      ...(this.rooms.targets?.() || []).filter((id) => !this.isBlocked(id)),
      ...(this.rooms.governance?.targets() || []).filter((id) => !this.isBlocked(id)),
      ...this.ledger.targets(),
      ...this.ledger
        .contacts()
        .filter((c) => c.state === 'friend')
        .map((c) => c.id),
    ]);
    for (const r of this.rooms.rows.values())
      if (this.rooms.rights(r, this.ledger.id) !== null)
        for (const [id] of r.policy.members) if (!this.isBlocked(id)) ids.add(id);
    ids.delete(this.ledger.id);
    return [...ids];
  }
  status() {
    const endpoints = new Set();
    for (const r of this.rooms.rows.values()) for (const [id] of r.policy.members) endpoints.add(id);
    const people = [...endpoints].map((id) => ({
      id,
      actor: actor(id),
      blocked: this.isBlocked(id),
      online:
        Date.now() - (this.seen.get(id)?.at || 0) < 35000 && this.seen.get(id)?.presence !== 'invisible',
      presence: this.seen.get(id)?.presence || 'offline',
      profile: this.get('profile/' + id)?.data,
      name: this.seen.get(id)?.name || this.contact(id)?.name || id.slice(0, 12),
      route: this.routes.get(id) || null,
    }));
    return {
      id: this.ledger.id,
      retired: this.ledger.isRetired(),
      actor: actor(this.ledger.id),
      code: this.code(),
      fullCode: this.ledger.isRetired() ? '' : friendLink(this.ledger.id),
      addressCode: this.addressCode(),
      transport: this.coordination?.ready ? 'ready' : this.state,
      error: this.lastError,
      coordination: {
        configured: Boolean(this.coordinationUrl),
        directoryReady: Boolean(this.coordination?.directoryReady),
        relay: this.coordination?.phase || 'offline',
      },
      people,
      contacts: this.ledger
        .contacts()
        .map((c) => ({
          ...c,
          request: this.ledger.requestCard(c.id),
          profile: this.get('profile/' + c.id)?.data,
          name: this.seen.get(c.id)?.name || c.name,
          actor: actor(c.id),
          scope: directScope(this.ledger.id, c.id),
          online:
            Date.now() - (this.seen.get(c.id)?.at || 0) < 35000 &&
            this.seen.get(c.id)?.presence !== 'invisible',
          presence: this.seen.get(c.id)?.presence || 'offline',
          route: this.routes.get(c.id) || null,
          connectionError: signalIssue[this.signalRoutes?.issues.get(c.id)] || this.connectionErrors.get(c.id) || null,
        })),
      rooms: this.rooms.statusRows().map((r) => ({
        id: roomId(r.policy.owner, r.policy.source),
        scope: r.scope,
        local: r.local,
        title: r.policy.title,
        name: r.policy.name,
        type: r.policy.type,
        owner: r.policy.owner,
        channel: r.policy.channel,
        source: r.policy.source,
        ...(r.policy.type !== 'group' ? { governance: this.rooms.governance.describe(r) } : {}),
        choice:
          this.rooms.participation.get(roomId(r.policy.owner, r.policy.source), this.ledger.id)?.state ||
          null,
        responses:
          r.policy.owner === this.ledger.id
            ? this.rooms.participation.statuses(roomId(r.policy.owner, r.policy.source))
            : [],
        accepted: r.accepted && r.policy.until > Date.now(),
        rev: r.policy.rev,
        ...(r.recoveryPending ? { recoveryPending: true } : {}),
        ...(r.policy.deleted ? { deleted: true } : {}),
        until: r.policy.until,
        members: r.policy.members,
        ...(r.policy.appearance ? { appearance: r.policy.appearance } : {}),
      })),
    };
  }
  async command(op, arg) {
    let joinedRoomId, requestedPeerId, affected;
    if (this.closed || !operations.includes(op)) fail();
    if (
      this.ledger.isRetired() &&
      ![
        'status',
        'preferences',
        'sync',
        'rooms',
        'mailConfig',
        'privacy',
        'setPresence',
        'setProfile',
        'configure',
      ].includes(op)
    )
      throw Error(msg('Bu eş kimliği iptal edildi. Yeni bir yerel profil oluştur.'));
    switch (op) {
      case 'status':
        return this.status();
      case 'searchPeers':
        return this.findPeers(arg);
      case 'mailConfig':
        await this.mail.ready();
        return this.mail.config();
      case 'configureMail':
        return this.mail.configure(arg);
      case 'setProfile':
        require('./peer-profile.cjs').publish(this, arg);
        if (this.coordination) this.coordination.nextPublish = 0;
        break;
      case 'createIntroduction':
        return referral.issue(this.ledger, arg?.requester, arg?.recipient);
      case 'privacy':
        this.set('privacy', {
          everyone: arg?.everyone === true,
          mutual: arg?.mutual === true,
          server: arg?.server === true,
          share: ['friends', 'small'].includes(arg?.share) ? arg.share : 'shared',
        });
        break;
      case 'preferences':
        return this.prefs;
      case 'configure': {
        const prefs = checkedPreferences(arg);
        const prior = this.prefs;
        this.set('network', {
          ...prefs,
          iceServers: [],
          iceProtected: this.protection
            .protect(Buffer.from(JSON.stringify(prefs.iceServers)))
            .toString('base64'),
        });
        this.prefs = prefs;
        if (this.transport) this.restartLater(this.transport);
        this.nextStart = 0;
        if (
          prior.publicDirectory !== prefs.publicDirectory ||
          prior.coordinationRelay !== prefs.coordinationRelay
        ) {
          const old = this.coordination;
          this.coordination = null;
          if (old) {
            if (prior.publicDirectory && !prefs.publicDirectory)
              void old.unpublish().finally(() => old.close());
            else old.close();
          }
          this.runCoordination();
        }
        break;
      }
      case 'setPresence':
        if (!['online', 'idle', 'dnd', 'invisible', 'offline'].includes(arg)) fail();
        this.presence = arg === 'offline' ? 'invisible' : arg;
        break;
      case 'request': {
        const raw = typeof arg === 'string' ? arg : arg?.code,
          note = typeof arg === 'object' ? arg?.note || '' : '';
        const recipientLabel = arg?.recipientLabel ?? '';
        if (
          typeof raw !== 'string' ||
          raw.length > 8192 ||
          typeof note !== 'string' ||
          note.length > 120 ||
          typeof recipientLabel !== 'string' ||
          recipientLabel.length > 100
        )
          fail();
        let [code, hint, ...extra] = raw.trim().split('#');
        if (extra.length) fail();
        const short = shortPeerCode(code, 'TC');
        if (short) {
          if (hint !== undefined) fail();
          const known = this.peers().find((id) => friendCode(id) === short);
          let record;
          if (known) record = { id: known };
          else if (this.coordination) record = await this.coordination.resolve(short);
          else throw Error(msg('Kısa kod için eş bulma hizmeti gerekli. Tam arkadaş bağlantısını kullan.'));
          code = 'turkcord:friend:' + record.id;
          if (record.address) this.set('address/' + record.id, record.address);
        }
        if (code.startsWith(FRIEND_LINK_PREFIX)) {
          if (hint !== undefined) fail();
          code = 'turkcord:friend:' + friendIdentity(code);
        }
        const id = code.slice(-64);
        if (!endpoint(id)) fail();
        const existing = this.contact(id)?.state;
        if (existing === 'friend' || (existing === 'outgoing' && !hint?.startsWith('i.'))) {
          requestedPeerId = id;
          break;
        }
        const accepting = this.contact(id)?.state === 'incoming';
        if (hint?.startsWith('i.')) this.ledger.request(code, hint.slice(2), note);
        else if (hint) {
          if (!/^[A-Za-z0-9_-]+$/.test(hint)) fail();
          const address = JSON.parse(Buffer.from(hint, 'base64url'));
          if (!address || typeof address !== 'object') fail();
          require('./native/transport/contract.cjs').destination(id, address);
          this.ledger.request(code, undefined, note);
          this.set('address/' + id, address);
        } else this.ledger.request(code, undefined, note, recipientLabel.trim());
        await this.signalRoutes?.localFriendChange('friendChosen',id,this.contact(id)?.generation);
        // A newly sent request already authenticates its note in the ledger.
        // Only a note typed while accepting a prior request is a subsequent DM.
        this.set('intro/' + id, accepting ? note.trim() : '');
        requestedPeerId = id;
        break;
      }
      case 'accept':
        this.ledger.accept(arg);
        await this.signalRoutes?.localFriendChange('friendChosen',arg,this.contact(arg)?.generation);
        affected = [arg];
        break;
      case 'block': {
        if (!this.contact(arg) && this.common(arg).some((s) => s.row)) this.ledger.blockRoomMember(arg);
        else this.ledger.block(arg);
        this.set('profile/' + arg, null);
        this.set('intro/' + arg, '');
        this.seen.delete(arg);
        affected = [arg];
        break;
      }
      case 'remove':
        this.set('intro/' + arg, '');
        if (this.isBlocked(arg)) this.ledger.unblock(arg);
        else {
          const previous = this.ledger.generation(arg);
          this.ledger.remove(arg);
          await this.signalRoutes?.localFriendChange('friendRemoved',arg,previous);
        }
        this.seen.delete(arg);
        affected = [arg];
        break;
      case 'sync':
        this.retry.clear();
        break;
      case 'exportIdentity':
        return this.ledger.exportIdentity();
      case 'restoreIdentity': {
        if (this.history.scopes().length || this.rooms.rows.size)
          throw Error(msg('Kurtarma için kullanılmamış bir yerel profil aç.'));
        this.ledger.restoreIdentity(arg?.pem, arg?.recoveryCode, this.options.usernameOwner);
        await this.signalRoutes.close();
        this.coordination?.close();
        this.coordination = null;
        const t = this.transport;
        if (t) this.restartLater(t);
        this.mail.close();
        this.history.close();
        this.rooms.close();
        this.openJournal();
        this.seen.clear();
        this.retry.clear();
        this.nextStart = 0;
        this.runCoordination();
        break;
      }
      case 'rooms':
        return this.status().rooms;
      case 'spaceGovernance': {
        const { id, operation, target, value } = arg || {};
        const row = this.spaceRow(id);
        if (!row || (operation === 'invite' && !this.ledger.trusted(target))) fail();
        const result = this.rooms.governance.request(id, operation, operation === 'invitePolicy' ? value : target);
        if (result.sponsorship) this.writeSponsoredInvite(result.sponsorship);
        this.wakePeers(new Set([row.policy.owner, ...this.roomPeers(id), ...this.rooms.targets()]));
        this.emitUpdate();
        return result;
      }
      case 'publishRoom':
        affected = this.rooms.publish(arg);
        if (!affected) return this.status();
        break;
      case 'roomInvite': {
        const row = this.spaceRow(arg?.id);
        if (!row || !this.rooms.governance.describe(row).canInvite) fail();
        const invite = await roomInvites.createInvite(this.rooms, arg);
        if (this.coordination) {
          try {
            invite.shortLink = shortPeerLink(
              'TS',
              await this.coordination.shortenInvite(arg.recipient, invite.link, invite.expires)
            );
          } catch {}
        }
        return invite;
      }
      case 'sendRoomInvite': {
        const { id, recipient } = arg || {};
        const row = this.spaceRow(id);
        if (!endpoint(recipient) || !this.ledger.trusted(recipient) || !row ||
            !this.rooms.governance.describe(row).canInvite) fail();
        const link = spaceLink(id);
        const grants = [...this.rooms.rows.values()].filter(
          (r) =>
            r.accepted &&
            r.policy.owner === this.ledger.id &&
            r.policy.type !== 'group' &&
            r.policy.until > Date.now() &&
            roomId(r.policy.owner, r.policy.source) === id &&
            r.policy.members.some(([member]) => member === recipient)
        );
        if (!grants.length) throw Error(msg('Bu arkadaş için paylaşılabilir kanal yok.'));
        const scope = directScope(this.ledger.id, recipient),
          choice = this.rooms.participation.get(id, recipient)?.seq || 0;
        // The signed direct journal retries offline delivery. Repeated clicks for
        // the same current friendship, grant versions and recipient response
        // return the original message instead of creating duplicates.
        const intent =
          'space-invite/' +
          digest(
            JSON.stringify([
              id,
              recipient,
              this.ledger.generation(recipient),
              choice,
              grants.map((r) => [r.scope, r.policy.rev]).sort((a, b) => a[0].localeCompare(b[0])),
            ])
          );
        const messageId = this.history.write(scope, 'create', null, { text: link }, intent);
        this.wakePeers([recipient]);
        this.emitUpdate();
        return { messageId, scope, link };
      }
      case 'joinRoom': {
        if (typeof arg !== 'string') fail();
        const short = shortPeerCode(arg, 'TS');
        if (short) {
          if (!this.coordination) throw Error(msg('Kısa davet için eş bulma hizmeti gerekli.'));
          arg = await this.coordination.resolveInvite(short);
        }
        if (arg.startsWith(SPACE_LINK_PREFIX)) {
          const id = spaceIdentity(arg);
          const grant = [...this.rooms.rows.values()].find(
            (r) =>
              r.policy.type !== 'group' &&
              roomId(r.policy.owner, r.policy.source) === id &&
              !this.isBlocked(r.policy.owner) &&
              (this.ledger.trusted(r.policy.owner) || this.rooms.governance.canUseIntroduction(id, r.policy.owner)) &&
              r.policy.members.some(([member]) => member === this.ledger.id)
          );
          if (!grant)
            throw Error(
              msg('İmzalı davetin henüz ulaşmadı. Davet gönderen çevrim içiyken tekrar dene veya ondan çevrimdışı davet bağlantısını iste.')
            );
          this.rooms.accept(id);
          joinedRoomId = id;
        } else if (arg.startsWith(roomInvites.PREFIX))
          joinedRoomId = await roomInvites.importInvite(this.rooms, arg);
        else if (arg.startsWith('turkcord://join/')) {
          const match = /^turkcord:\/\/join\/([a-f0-9]{64})\/([0-9a-f-]{36})$/.exec(arg);
          if (
            !match ||
            !this.ledger.trusted(match[1]) ||
            ![...this.rooms.rows.values()].some(
              (r) => r.policy.owner === match[1] && roomId(r.policy.owner, r.policy.source) === match[2]
            )
          )
            throw Error(msg('Bu bağlantı için imzalı davetin henüz ulaşmadı.'));
          this.rooms.accept(match[2]);
          joinedRoomId = match[2];
        } else {
          this.rooms.accept(arg);
          joinedRoomId = arg;
        }
        affected = this.roomPeers(joinedRoomId);
        break;
      }
      case 'leaveRoom':
        this.rooms.leave(arg);
        affected = this.roomPeers(arg);
        break;
      case 'mediaBridgeOpen':
      case 'mediaBridgeClose':
      case 'mediaBridgeStatus':
        return this.mediaBridge(op, arg);
      case 'sealDataChannel':
      case 'openDataChannel':
        return this.signalRoutes.channel(arg, op === 'sealDataChannel');
      case 'signal': {
        const { id, scope, data } = arg || {},
          info = this.scopeInfo(scope);
        if (
          !endpoint(id) ||
          id === this.ledger.id ||
          !info ||
          (info.row && !this.participating(info.row, id)) ||
          this.rights(info, id) === null ||
          this.rights(info, this.ledger.id) === null
        )
          fail();
        if (
          !this.validSignal(data) ||
          (data.kind !== 'file' &&
            (!this.member(info, id, 'media') || !this.member(info, this.ledger.id, 'media')))
        )
          fail();
        this.noteMediaSignal(info, id, data, true);
        return this.send(id, 'signal', {
          scope: info.scope,
          revision: info.row?.policy.rev || 0,
          generation: info.peer ? this.ledger.generation(id) : null,
          data,
        });
      }
    }
    this.pruneMediaCalls();
    if (requestedPeerId) affected = [requestedPeerId];
    if (affected) this.wakePeers(affected);
    else this.kick(true);
    this.emitUpdate();
    const status = this.status();
    if (joinedRoomId) status.joinedRoomId = joinedRoomId;
    if (requestedPeerId) status.requestedPeerId = requestedPeerId;
    return status;
  }
  validSignal(data) {
    if (data?.kind === 'board') return validBoardSignal(data);
    if (data?.kind === 'file') return validFileSignal(data);
    return (
      data &&
      ['call', 'offer', 'ring'].includes(data.kind) &&
      Buffer.byteLength(JSON.stringify(data)) <= 65536
    );
  }
  assertFileRoute(id, body) {
    const info = this.scopeInfo(body.scope);
    if (
      this.closed ||
      !info ||
      (info.row && (!this.participating(info.row, id) || body.revision !== info.row.policy.rev)) ||
      (info.peer && body.generation !== this.ledger.generation(id)) ||
      this.rights(info, id) === null ||
      this.rights(info, this.ledger.id) === null
    )
      fail();
  }
  async paceFileRelay(id, body) {
    const slot = fileRelaySlot(this.nextFileRelay, performance.now());
    if (!slot) throw Error(msg('Dosya aktarım sırası dolu. Daha sonra tekrar dene.'));
    this.nextFileRelay = slot.next;
    if (slot.wait > 0) await new Promise((resolve) => setTimeout(resolve, slot.wait));
    this.assertFileRoute(id, body);
  }
  async send(id, kind, body) {
    const t = this.transport,
      coord = this.prefs.coordinationRelay ? this.coordination : null;
    if (this.closed || (!t && !coord?.ready)) throw Error(msg('Eş ağı çevrim dışı.'));
    if (
      (this.ledger.isRetired() || this.ledger.isRetired(id)) &&
      !(kind === 'ledger' && ['retire', 'ack'].includes(body?.kind))
    )
      fail();
    if (this.isBlocked(id) && kind !== 'ledger') fail();
    let packet = { v: 1, kind, body };
    const now = Date.now(),
      file = kind === 'signal' && body?.data?.kind === 'file';
    const privateContent = privatePacket(kind, body);
    const authorizeSend = () => {
      if (this.closed || (privateContent && (this.isBlocked(id) || this.ledger.isRetired()))) fail();
      if (kind === 'space-governance' && body.snapshot) {
        const row = this.governanceScope(id, body.scope);
        const room = row && roomId(row.policy.owner, row.policy.source);
        if (!room || room !== body.snapshot.room || this.rooms.governance.held(room) ||
            body.snapshot.revision !== this.rooms.governance.knownRevision(room))
          fail();
      }
      if (kind === 'space-governance' && body.grant &&
          !this.validSponsoredGrant(id, body.certificate, body.grant)) fail();
      if (file || (kind === 'signal' && body?.data?.kind === 'board')) this.assertFileRoute(id, body);
      if (kind === 'history') {
        const info = this.common(id).find(s => s.scope === body.scope);
        if (!info || (info.row?.policy.rev || 0) !== body.rev ||
            (info.peer && body.generation !== this.ledger.generation(id))) fail();
      }
    };
    let metric, error;
    authorizeSend();
    if (privateContent) {
      packet = { v: 1, kind: 'signal-content', body: await this.signalRoutes.seal(id, WIRE, [kind,body]) };
    }
    const relayFirst = coord?.ready && this.relayPreferred.get(id) > now;
    if (relayFirst) {
      if (file) await this.paceFileRelay(id, body);
      authorizeSend();
      try {
        metric = await coord.send(id, packet);
      } catch (e) {
        error = e;
        this.relayPreferred.delete(id);
      }
    }
    if (!metric && t && this.state === 'ready' && !this.options.forceHttpsRelay) {
      let hint = this.get('address/' + id) || undefined;
      if (!hint && this.coordination?.ready) hint = (await this.coordination.hint(id)) || undefined;
      authorizeSend();
      try {
        metric = await t.send(id, packet, hint);
      } catch (e) {
        error = e;
      }
    }
    if (!metric && coord?.ready && !relayFirst) {
      if (file) await this.paceFileRelay(id, body);
      authorizeSend();
      try {
        metric = await coord.send(id, packet);
        this.relayPreferred.set(id, Date.now() + 60000);
      } catch (e) {
        error = e;
      }
    }
    if (!metric) {
      if (!this.closed) {
        this.connectionErrors.set(id, msg('Bağlantı deneniyor. Arkadaşın uygulamayı açık tutmalı.'));
        this.emitUpdate();
      }
      throw error || Error(msg('Eş bağlantısı kurulamadı.'));
    }
    if (!this.closed) {
      this.connectionErrors.delete(id);
      this.routes.set(id, {
        path: metric.path || 'unknown',
        rttMs: metric.rttMs ?? null,
        lostPackets: metric.lostPackets ?? null,
      });
    }
    return true;
  }
  // Scheduling one invitation must not restart every offline peer's retry
  // loop. A write during an in-flight pump still gets a follow-up inventory.
  wakePeers(ids) {
    if (this.closed) return;
    for (const id of ids) {
      if (id === this.ledger.id) continue;
      this.retry.delete(id);
      if (this.busy.has(id)) this.wakePending.add(id);
    }
    this.nextPoll = 0;
    this.kick();
  }
  kick(force = false) {
    if (this.closed) return;
    if (force) {
      this.nextPoll = 0;
      for (const id of this.busy) this.wakePending.add(id);
    }
    if (!this.tickTimer)
      this.tickTimer = setTimeout(() => {
        this.tickTimer = null;
        this.tick();
      }, 25);
  }
  tick() {
    if (this.closed) return;
    const now = Date.now();
    this.tickCoordination();
    this.pruneMediaCalls();
    if (!this.transport && now >= (this.nextStart || 0)) this.runTransport();
    if (this.state !== 'ready' && !this.coordination?.ready) return;
    if (now >= (this.nextExpiry || 0)) {
      for (const [id, p] of this.seen)
        if (now - p.at >= 35000) {
          this.seen.delete(id);
          this.emitUpdate();
        }
      for (const [id, p] of this.rate) if (now - p.start > 60000) this.rate.delete(id);
      this.nextExpiry = now + 5000;
    }
    if (this.nextPoll > now) return;
    this.nextPoll = now + 2000;
    const peers = this.peers(),
      start = (this.nextPeer || 0) % Math.max(1, peers.length);
    for (let i = 0; i < peers.length && this.busy.size < MAX_ACTIVE; i++) {
      const index = (start + i) % peers.length,
        id = peers[index],
        prior = this.retry.get(id);
      if (this.busy.has(id) || prior?.next > now) continue;
      this.nextPeer = index + 1;
      this.busy.add(id);
      void this.pump(id)
        .then(
          () => {
            if (!this.closed)
              this.retry.set(id, {
                next: Date.now() + (this.routes.get(id)?.path === 'https-relay' ? 20000 : 8000),
                wait: 2000,
              });
          },
          () => {
            const wait = Math.min(60000, (prior?.wait || 1000) * 2);
            this.retry.set(id, { next: Date.now() + wait, wait });
          }
        )
        .finally(() => {
          this.busy.delete(id);
          // A message or membership edit committed while this peer's inventory
          // was in flight must trigger a new advertisement when the pump exits.
          if (this.wakePending.delete(id) && !this.closed) {
            this.retry.delete(id);
            this.nextPoll = 0;
            this.kick();
          }
        });
    }
  }
  governanceScope(id, scope) {
    const row = this.rooms.rows.get(scope);
    if (!row || row.policy.type === 'group' || this.isBlocked(row.policy.owner) ||
        !this.participating(row, id) || this.rooms.rights(row, id) === null ||
        this.rooms.rights(row, this.ledger.id) === null) return null;
    return row;
  }
  returnedGovernanceScope(id, scope) {
    const hint = this.rooms.hints?.get(scope);
    if (!hint || hint.policy.type === 'group' || this.isBlocked(id)) return null;
    // The safe UI representation of a quarantined channel omits its roster.
    // Only its previously verified signed copy identifies eligible returners.
    const record = this.ledger.db.prepare('SELECT doc FROM owner_hints WHERE owner=? AND scope=?')
      .get(this.ledger.id, scope);
    const policy = record && JSON.parse(record.doc).policy;
    return policy?.owner === this.ledger.id && policy.members.some(([who]) => who === id) ? hint : null;
  }
  validSponsoredGrant(peer, certificate, grant) {
    const row = this.governanceScope(peer, roomScope(grant.policy));
    if (!row || row.signature !== grant.signature || certificate.room !== roomId(row.policy.owner, row.policy.source) ||
        this.ledger.generation(peer) !== certificate.generation) return false;
    return this.rooms.governance.sponsorship(certificate.room, peer)?.sig === certificate.sig;
  }
  writeSponsoredInvite(certificate) {
    const peer = certificate.recipient;
    if (this.isBlocked(certificate.owner) || certificate.generation !== this.ledger.generation(peer)) return;
    this.history.write(directScope(this.ledger.id, peer), 'create', null,
      { text: spaceLink(certificate.room) }, 'sponsored-invite/' + certificate.request);
  }
  async sendSponsoredInvites(peer) {
    if (!this.ledger.trusted(peer)) return;
    const certs = this.rooms.governance.sponsorships(peer);
    if (!certs.length) return;
    const receipts = this.sponsorReceipts();
    receipts.prune.run(Date.now());
    let remaining = 8;
    for (const certificate of certs) {
      if (certificate.generation !== this.ledger.generation(peer) || this.isBlocked(certificate.owner)) continue;
      const { room, request } = certificate;
      this.writeSponsoredInvite(certificate);
      if (certificate.owner === this.ledger.id) continue; // Owner grants have their own durable delivery queue.
      for (const row of this.rooms.rows.values()) {
        if (row.policy.owner !== certificate.owner || roomId(row.policy.owner, row.policy.source) !== room ||
            !this.governanceScope(peer, row.scope)) continue;
        const receipt = receipts.read.get(peer, row.scope);
        if (receipt?.request === request && receipt.rev >= row.policy.rev) continue;
        const grant = { policy: row.policy, signature: row.signature };
        await this.send(peer, 'space-governance', { certificate, grant });
        if (--remaining === 0) return;
      }
    }
  }
  sponsorReceipts() {
    const db = this.rooms.db;
    if (this.sponsorReceiptStore?.db === db) return this.sponsorReceiptStore;
    db.exec(`CREATE TABLE IF NOT EXISTS sponsored_receipts(peer TEXT,scope TEXT,request TEXT,rev INTEGER,
      expires INTEGER,PRIMARY KEY(peer,scope)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS sponsored_receipts_expiry ON sponsored_receipts(expires);`);
    this.sponsorReceiptStore = {
      db,
      read: db.prepare('SELECT request,rev FROM sponsored_receipts WHERE peer=? AND scope=?'),
      save: db.prepare('INSERT OR REPLACE INTO sponsored_receipts VALUES(?,?,?,?,?)'),
      prune: db.prepare('DELETE FROM sponsored_receipts WHERE expires < ?'),
    };
    return this.sponsorReceiptStore;
  }
  async receiveSpaceGovernance(peer, body) {
    const gov = this.rooms.governance;
    if (!body || !gov) return;
    if (body.request) {
      const result = gov.receive(peer, body.request);
      if (!result) return;
      this.emitUpdate();
      await this.send(peer, 'space-governance', { result });
      if (result.status === 'applied') this.wakePeers(this.roomPeers(result.room));
    } else if (body.result) {
      if (gov.ack(peer, body.result)) {
        if (body.result.sponsorship) this.writeSponsoredInvite(body.result.sponsorship);
        this.emitUpdate();
        if (body.result.sponsorship) this.wakePeers([body.result.sponsorship.recipient]);
      }
    } else if (body.certificate && body.grant) {
      if (!this.ledger.trusted(peer) || this.isBlocked(body.certificate.owner)) return;
      if (this.rooms.receiveSponsored(peer, body.grant, body.certificate)) this.emitUpdate();
      await this.send(peer, 'space-governance', {
        granted: roomScope(body.grant.policy), inviteId: body.certificate.request, rev: body.grant.policy.rev,
      });
    } else if (typeof body.granted === 'string') {
      const row = this.governanceScope(peer, body.granted);
      if (!row || row.policy.rev !== body.rev || !this.ledger.trusted(peer)) return;
      const cert = gov.sponsorship(roomId(row.policy.owner, row.policy.source), peer);
      if (!cert || body.inviteId !== cert.request || cert.generation !== this.ledger.generation(peer)) return;
      this.sponsorReceipts().save.run(peer, row.scope, cert.request, body.rev, cert.expires);
    } else {
      const row = this.governanceScope(peer, body.getScope || body.scope) ||
        (!body.getScope && body.snapshot && this.returnedGovernanceScope(peer, body.scope));
      if (!row) return;
      const room = roomId(row.policy.owner, row.policy.source);
      if (body.getScope) {
        const snapshot = gov.snapshot(room);
        if (snapshot && !gov.held(room) && snapshot.revision === gov.knownRevision(room))
          await this.send(peer, 'space-governance', { snapshot, scope: row.scope });
      } else if (body.snapshot?.room === room && gov.observe(peer, body.snapshot)) {
        this.emitUpdate();
        this.wakePeers(this.roomPeers(room));
      }
    }
  }
  async pump(id) {
    const intro = this.get('intro/' + id);
    if (intro && this.ledger.trusted(id)) {
      // Stable note id prevents duplicates if the app stops between journal and preference writes.
      const k = 'intro/' + this.ledger.generation(id);
      this.history.write(directScope(this.ledger.id, id), 'create', null, { text: intro }, k);
      this.set('intro/' + id, '');
    }
    for (const frame of this.ledger.pending(id, 12)) {
      if (
        frame.referral !== undefined &&
        !referral.inspect(this.ledger, frame.referral, this.ledger.id, id)
      ) {
        this.ledger.remove(id);
        this.set('intro/' + id, '');
        this.emitUpdate();
        break;
      }
      await this.send(id, 'ledger', frame);
    }
    if (this.closed || this.ledger.isRetired() || this.isBlocked(id)) return;
    for (const note of this.rooms.participation.queue(id)) await this.send(id, 'leave', note);
    for (const request of this.rooms.governance.queue(id))
      await this.send(id, 'space-governance', { request });
    await this.sendSponsoredInvites(id);
    for (const doc of this.rooms.queue(id)) await this.send(id, 'room', doc);
    try {
      await this.mail.pump(id);
    } catch {
      this.mailError = msg('Şifreli posta şu anda kullanılamıyor.');
    }
    if (this.closed) return;
    const scopes = this.common(id);
    if (!scopes.length) return;
    const start = (this.position.get(id) || 0) % scopes.length;
    const inventory = [];
    const governanceVersions = new Map();
    for (let i = 0; i < Math.min(scopes.length, 12); i++) {
      const info = scopes[(start + i) % scopes.length],
        key = id + '|' + info.scope;
      let heads = this.history.heads(info.scope, this.position.get(key) || '');
      if (!heads.length) heads = this.history.heads(info.scope);
      this.position.set(key, heads.length === 32 ? heads.at(-1).origin : '');
      let governanceVersion;
      if (info.row && info.row.policy.type !== 'group') {
        const room = roomId(info.row.policy.owner, info.row.policy.source);
        if (!governanceVersions.has(room)) {
          const doc = this.rooms.governance.snapshot(room);
          governanceVersions.set(room, this.rooms.governance.held(room) ? undefined : {
            governanceRevision: doc?.revision || 0, governanceTag: doc?.sig,
          });
        }
        governanceVersion = governanceVersions.get(room);
      }
      inventory.push({
        scope: info.scope,
        rev: info.row?.policy.rev || 0,
        ...governanceVersion,
        ...(info.row ? { policyTag: info.row.signature } : {}),
        ...(info.row?.policy.owner === this.ledger.id
          ? {
              choiceSeq:
                this.rooms.participation.get(roomId(this.ledger.id, info.row.policy.source), id)?.seq || 0,
            }
          : {}),
        heads: heads.map(({ origin, seq }) => [origin, seq]),
      });
    }
    this.position.set(id, start + inventory.length);
    const profile = this.get('selfProfile'),
      canShow = this.canShowProfile(id);
    await this.send(id, 'hello', {
      name: this.profile.name,
      friendship: this.ledger.generation(id),
      presence: this.presence,
      inventory,
      roomSync: 1,
      signalVersion: 1,
      signalSession: Boolean(await this.signalRoutes?.hasStoredSession(id)),
      profileTag: canShow ? profile?.tag : null,
    });
  }
  async receive(id, p) {
    if (
      !endpoint(id) ||
      id === this.ledger.id ||
      p?.v !== 1 ||
      !frames.includes(p.kind) ||
      Buffer.byteLength(JSON.stringify(p)) > MAX_WIRE
    )
      return;
    const now = Date.now();
    let rate = this.rate.get(id);
    if (!rate || now - rate.start >= 1000) {
      if (!rate && this.rate.size >= 2048) return;
      rate = { start: now, count: 0, bytes: 0 };
      this.rate.set(id, rate);
    }
    if (++rate.count > 180 || (rate.bytes += Buffer.byteLength(JSON.stringify(p))) > 2 * 1024 * 1024) return;
    if (p.kind === 'signal-keys') return this.signalRoutes.handshake(id, p.body);
    if (p.kind === 'signal-content') {
      const inner = await this.signalRoutes.open(id, WIRE, p.body);
      if (!Array.isArray(inner) || inner.length !== 2 || !privatePacket(inner[0],inner[1]) || !inner[1]) return;
      p = { kind: inner[0], body: inner[1] };
    } else if (privatePacket(p.kind,p.body)) return;
    return this.receivePacket(id, p);
  }
  async receivePacket(id, p) {
    const now = Date.now();
    const b = p.body;
    if (p.kind === 'ledger') {
      const privacy = this.get('privacy');
      if (
        b?.kind === 'request' &&
        privacy &&
        !privacy.everyone &&
        !['outgoing', 'friend'].includes(this.contact(id)?.state) &&
        !(privacy.server && this.common(id).some((s) => s.row)) &&
        !(privacy.mutual && b.referral !== undefined)
      )
        return;
      const knownPeer =
        b?.kind === 'retire' &&
        [...this.rooms.rows.values()].some(
          (r) => r.accepted && r.policy.members.some(([member]) => member === id)
        );
      const { reply, changed } = this.ledger.receive(id, b, { knownPeer });
      if (b.kind === 'retire') {
        this.seen.delete(id);
        this.routes.delete(id);
      }
      if (changed) {
        this.pruneMediaCalls();
        this.emitUpdate();
        this.wakePeers([id]);
      }
      if (reply) await this.send(id, 'ledger', reply);
      return;
    }
    if (this.ledger.isRetired() || this.ledger.isRetired(id)) return;
    if (p.kind === 'hello' && mediaToken(b?.friendship)) {
      const withdrawal = this.ledger.friendWithdrawal(id, b.friendship);
      if (withdrawal) {
        await this.send(id, 'ledger', withdrawal);
        return;
      }
      if (this.ledger.canReconcileFriend(id, b.friendship)) {
        await this.send(id, 'friend-sync', { get: b.friendship });
      }
    }
    if (this.isBlocked(id)) return;
    if (p.kind === 'space-governance') {
      await this.receiveSpaceGovernance(id, b);
      return;
    }
    if (p.kind === 'friend-sync') {
      if (mediaToken(b?.get)) {
        const proof = this.ledger.friendshipProof(id, b.get);
        if (proof) await this.send(id, 'friend-sync', { proof });
      } else if (this.ledger.reconcileFriend(id, b?.proof)) {
        this.emitUpdate();
        this.wakePeers([id]);
      }
      return;
    }
    if (p.kind === 'leave') {
      if (typeof b?.ack === 'string' && b.ack.length === 36 && Number.isSafeInteger(b.seq)) {
        this.rooms.participation.ack(id, b.ack, b.seq);
        return;
      }
      if (this.rooms.participation.receive(id, b)) {
        this.pruneMediaCalls();
        this.emitUpdate();
        this.wakePeers(new Set([id, ...this.roomPeers(b.room)]));
      }
      await this.send(id, 'leave', { ack: b.room, seq: b.seq });
      return;
    }
    if (p.kind === 'room') {
      if (this.ledger.isRetired(b?.policy?.owner)) return;
      if (typeof b?.wantPolicy === 'string') {
        if (b.wantPolicy.length > 150 || !Number.isSafeInteger(b.rev)) return;
        const row = this.rooms.rows.get(b.wantPolicy);
        const selfRights = this.rooms.rights(row, this.ledger.id);
        const peerRights = this.rooms.rights(row, id);
        if (
          row &&
          row.policy.rev === b.rev &&
          peerRights !== null && selfRights !== null &&
          (row.policy.owner === id || row.policy.owner === this.ledger.id || (peerRights > 0 && selfRights > 0)) &&
          this.participating(row, id) &&
          !this.isBlocked(row.policy.owner)
        )
          await this.send(id, 'room', { policy: row.policy, signature: row.signature });
        return;
      }
      if (b.ack) {
        this.rooms.ack(id, b.ack, b.rev);
        return;
      }
      if (this.rooms.receive(id, b)) {
        this.pruneMediaCalls();
        this.emitUpdate();
        // A forwarded update may enqueue withdrawals for former members.
        this.wakePeers([id, ...this.rooms.targets()]);
      }
      await this.send(id, 'room', { ack: roomScope(b.policy), rev: b.policy.rev });
      return;
    }
    if (p.kind === 'mail') {
      await this.mail.receive(id, b);
      return;
    }
    const common = this.common(id);
    if (!common.length) return;
    if (p.kind === 'session-ready') {
      if (b?.ack === false) await this.send(id,'session-ready',{ ack: true });
      return;
    }
    if (p.kind === 'profile') {
      if (b?.get) {
        const doc = this.get('selfProfile');
        if (doc?.tag === b.get && this.canShowProfile(id)) await this.send(id, 'profile', doc);
      } else require('./peer-profile.cjs').receive(this, id, b);
      return;
    }
    if (p.kind === 'hello') {
      if (
        !Array.isArray(b.inventory) ||
        b.inventory.length > 12 ||
        !control(b.name, 60) ||
        !['online', 'idle', 'invisible', 'dnd'].includes(b.presence)
      )
        return;
      const previous = this.seen.get(id);
      this.seen.set(id, { at: now, presence: b.presence, name: b.name });
      if (this.signalRoutes) {
        if (b.signalVersion === 1) void this.signalRoutes.warm(id,b.signalSession).catch(() => {});
        else this.signalRoutes.issue(id,'legacy');
      }
      if (!previous || previous.presence !== b.presence || previous.name !== b.name) this.emitUpdate();
      if (
        typeof b.profileTag === 'string' &&
        /^[a-f0-9]{64}$/.test(b.profileTag) &&
        b.profileTag !== this.get('profile/' + id)?.tag
      )
        await this.send(id, 'profile', { get: b.profileTag });
      const compared = new Set();
      for (const ad of b.inventory) {
        if (this.closed) break;
        if (!ad || typeof ad.scope !== 'string' || ad.scope.length > 150) continue;
        const info = common.find((s) => s.scope === ad.scope);
        const governanceRow = Number.isSafeInteger(ad.governanceRevision) && ad.governanceRevision >= 0
          ? info?.row || this.returnedGovernanceScope(id, ad.scope)
          : null;
        if (governanceRow && governanceRow.policy.type !== 'group') {
          const room = roomId(governanceRow.policy.owner, governanceRow.policy.source);
          if (!compared.has(room)) {
            compared.add(room);
            const snapshot = this.rooms.governance.snapshot(room);
            const knownRevision = this.rooms.governance.knownRevision(room);
            const conflictingOwnerCopy = snapshot && governanceRow.policy.owner === this.ledger.id &&
              !this.rooms.governance.held(room) && snapshot.revision === ad.governanceRevision &&
              typeof ad.governanceTag === 'string' && ad.governanceTag.length === 88 && ad.governanceTag !== snapshot.sig;
            if (info && snapshot?.revision === knownRevision && knownRevision > ad.governanceRevision &&
                !this.rooms.governance.held(room))
              await this.send(id, 'space-governance', { snapshot, scope: ad.scope });
            else if (ad.governanceRevision > knownRevision || conflictingOwnerCopy)
              await this.send(id, 'space-governance', { getScope: ad.scope });
          }
        }
        if (Number.isSafeInteger(ad.rev) && ad.rev > 0) {
          const known = this.rooms.rows.get(ad.scope);
          if (
            b.roomSync === 1 &&
            known?.policy.owner === id &&
            Number.isSafeInteger(ad.choiceSeq) &&
            ad.choiceSeq >= 0
          ) {
            const room = roomId(id, known.policy.source);
            const choice = this.rooms.participation.get(room, this.ledger.id);
            if (choice && choice.seq > ad.choiceSeq)
              await this.send(id, 'leave', { room, state: choice.state, seq: choice.seq, sig: choice.sig });
          }
          const knownRevision = known?.policy.rev || this.rooms.recoveryRev(ad.scope);
          const divergentOwnerCopy =
            known?.policy.owner === this.ledger.id &&
            knownRevision === ad.rev &&
            typeof ad.policyTag === 'string' &&
            ad.policyTag.length === 88 &&
            ad.policyTag !== known.signature;
          if (
            b.roomSync === 1 &&
            (ad.rev > knownRevision || divergentOwnerCopy) &&
            (ad.scope.startsWith('server/') || ad.scope.startsWith('dm/ng.'))
          ) {
            await this.send(id, 'room', { wantPolicy: ad.scope, rev: ad.rev });
            continue;
          } else if (
            known?.policy.owner === this.ledger.id &&
            !known.policy.members.some(([who]) => who === id)
          ) {
            const withdrawal = this.rooms.db
              .prepare('SELECT doc FROM withdrawals WHERE peer=? AND scope=?')
              .get(id, ad.scope);
            if (withdrawal) {
              const doc = JSON.parse(withdrawal.doc);
              if (doc.policy.rev >= ad.rev) await this.send(id, 'room', doc);
            } else if (b.roomSync === 1 && ad.rev < known.policy.rev && this.ledger.trusted(id))
              await this.send(id, 'room', { wantPolicy: ad.scope, rev: ad.rev });
          } else if (info?.row?.policy.rev > ad.rev && info.row.policy.owner === this.ledger.id) {
            await this.send(id, 'room', { policy: info.row.policy, signature: info.row.signature });
          }
        }
        if (
          !info ||
          (info.row?.policy.rev || 0) !== ad.rev ||
          !Array.isArray(ad.heads) ||
          ad.heads.length > 32
        )
          continue;
        for (const item of ad.heads) {
          if (!Array.isArray(item) || !Number.isSafeInteger(item[1]) || item[1] < 1) continue;
          const [origin, seq] = item,
            after = this.history.head(info.scope, origin);
          if (after < seq)
            await this.send(id, 'want', {
              scope: info.scope,
              rev: ad.rev,
              generation: info.peer ? this.ledger.generation(id) : null,
              origin,
              after,
              proof: this.history.proof(info.scope, origin, after),
            });
          else if (after === seq && origin !== this.history.origin)
            await this.send(id, 'receipt', {
              scope: info.scope,
              rev: ad.rev,
              generation: info.peer ? this.ledger.generation(id) : null,
              origin,
              seq,
              proof: this.history.proof(info.scope, origin, seq),
            });
        }
      }
      return;
    }
    const info = common.find((s) => s.scope === b?.scope);
    if (
      !info ||
      (info.row?.policy.rev || 0) !== (b.rev ?? b.revision) ||
      (info.peer && b.generation !== this.ledger.generation(id))
    )
      return;
    if (b.archive) {
      if (!info.row) return;
      const envelope = { scope: info.scope, rev: info.row.policy.rev };
      if (p.kind === 'want') {
        const page = this.rooms.proofPage(info.row, b.archive);
        if (page) await this.send(id, 'history', { ...envelope, archive: page });
      } else if (p.kind === 'history') {
        const progress = this.rooms.receiveProof(info.row, b.archive);
        if (!progress) return;
        if (progress.next) await this.send(id, 'want', { ...envelope, archive: progress.next });
        else {
          const origin = progress.origin,
            after = this.history.head(info.scope, origin);
          await this.send(id, 'want', {
            ...envelope,
            origin,
            after,
            proof: this.history.proof(info.scope, origin, after),
          });
        }
      }
      return;
    }
    if (p.kind === 'want') {
      if (
        !Number.isSafeInteger(b.after) ||
        b.after < 0 ||
        b.proof !== this.history.proof(info.scope, b.origin, b.after)
      )
        return;
      const batch = this.history.batch(info.scope, b.origin, b.after);
      const boundary = batch.findIndex((e) => !this.allowedEvent(info, e));
      const rows = boundary < 0 ? batch : batch.slice(0, boundary);
      if (rows.length)
        await this.send(id, 'history', {
          scope: info.scope,
          rev: b.rev,
          generation: b.generation,
          rows,
          head: this.history.head(info.scope, b.origin),
        });
    } else if (p.kind === 'receipt') {
      if (
        b.origin === this.history.origin &&
        Number.isSafeInteger(b.seq) &&
        b.seq > 0 &&
        this.history.proof(info.scope, b.origin, b.seq) === b.proof &&
        b.proof
      )
        this.recordAck(id, info.scope, b.origin, b.seq);
    } else if (p.kind === 'history') {
      if (!Array.isArray(b.rows) || b.rows.length > 32 || !b.rows.length) return;
      const first = b.rows[0];
      if (
        b.rows.some((e) => e.origin !== first.origin || e.clock > 2 ** 46) ||
        this.history.db
          .prepare('SELECT page_count*page_size AS bytes FROM pragma_page_count,pragma_page_size')
          .get().bytes >
          1024 ** 3
      )
        return;
      if (b.rows.some((e) => !this.allowedEvent(info, e))) {
        const archive = info.row && this.rooms.proofNeed(info.row, b.rows);
        if (archive) await this.send(id, 'want', { scope: info.scope, rev: b.rev, archive });
        return;
      }
      if (
        !this.history.head(info.scope, first.origin) &&
        this.history.db
          .prepare('SELECT count(*) AS n FROM heads WHERE actor=? AND scope=?')
          .get(first.actor, info.scope).n >= 8
      )
        return;
      if (this.history.apply(info.scope, b.rows) > 0) {
        const msg = b.rows.findLast((row) => row.op === 'create');
        this.emit('event', {
          type: 'history',
          scope: info.local,
          peer: id,
          message: msg && { id: msg.target, text: msg.payload.text, author: msg.actor },
        });
      }
      const seq = this.history.head(info.scope, first.origin),
        proof = this.history.proof(info.scope, first.origin, seq);
      await this.send(id, 'receipt', {
        scope: info.scope,
        rev: b.rev,
        generation: b.generation,
        origin: first.origin,
        seq,
        proof,
      });
      if (Number.isSafeInteger(b.head) && b.head > seq)
        await this.send(id, 'want', {
          scope: info.scope,
          rev: b.rev,
          generation: b.generation,
          origin: first.origin,
          after: seq,
          proof,
        });
    } else if (p.kind === 'signal' && this.validSignal(b.data)) {
      if (
        b.data.kind !== 'file' &&
        (!this.member(info, id, 'media') || !this.member(info, this.ledger.id, 'media'))
      )
        return;
      this.noteMediaSignal(info, id, b.data, false);
      this.emit('event', { type: 'signal', id, scope: info.local, data: b.data });
    }
  }
  allowedEvent(info, event) {
    const ids = info.peer ? [this.ledger.id, info.peer] : info.row.policy.members.map(([id]) => id);
    return (
      ids.some(
        (id) =>
          actor(id) === event.actor && eventKey(id) === event.publicKey && this.member(info, id, event.op)
      ) || Boolean(info.row && this.rooms.historical(info.row, event, (id) => this.isBlocked(id)))
    );
  }
  recordAck(peer, scope, origin, seq) {
    const changed = this.settings
      .prepare(
        'INSERT INTO receipts VALUES(?,?,?,?) ON CONFLICT(peer,scope,origin) DO UPDATE SET seq=excluded.seq WHERE excluded.seq>receipts.seq'
      )
      .run(peer, scope, origin, seq).changes;
    if (changed && !this.closed)
      this.emit('event', { type: 'receipt', scope: this.scopeInfo(scope)?.local || scope });
  }
  journal(op, args, info) {
    if (['page', 'project', 'message'].includes(op)) {
      const value = this.history[op](info.scope, ...args.slice(1)),
        rows = op === 'message' ? (value ? [value] : []) : value;
      if (info.peer) {
        const receipt =
          this.settings
            .prepare('SELECT seq FROM receipts WHERE peer=? AND scope=? AND origin=?')
            .get(info.peer, info.scope, this.history.origin)?.seq || 0;
        for (const row of rows)
          if (row.author === 'me') row.delivered = Number(row.id.split(':')[2]) <= receipt;
      }
      return value;
    }
    if (['heads', 'proof', 'batch', 'head'].includes(op))
      return this.history[op](info.scope, ...args.slice(1));
    if (op !== 'write' || !this.member(info, this.ledger.id, args[1])) fail();
    const value = this.history.write(info.scope, ...args.slice(1));
    this.wakePeers(info.peer ? [info.peer] : info.row.policy.members.map(([id]) => id));
    return value;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    void this.signalRoutes.close().catch(() => {});
    clearInterval(this.timer);
    clearTimeout(this.notice);
    clearTimeout(this.tickTimer);
    this.mediaCalls.clear();
    this.mediaRoundTombstones.clear();
    this.coordination?.close();
    this.coordination = null;
    const t = this.transport;
    this.transport = null;
    void Promise.resolve(t?.close()).catch(() => {});
    this.mail.close();
    this.rooms.close();
    this.history.close();
    this.ledger.close();
    this.settings.close();
    this.removeAllListeners();
  }
}
module.exports = { PeerNetwork, checkedPreferences };
