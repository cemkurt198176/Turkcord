import { t } from './i18n.js';
// Routes authenticated call presence and signaling to the WebRTC sessions.
// A conversation may stay open in the sidebar without an active media link.

import {
  forgetPeerScreen,
  installConnectionProvider,
  peerScreenWatching,
  refreshPeerMedia,
} from './peer-runtime.js';
import { attachFileChannel } from './attachment-channel.js';
import { loadAttachment } from './social-service.mjs';
import { modal, el, textButton } from './ui.js';
import { getProfile } from './state.js';
import { playSound } from './media-engine.js';
import { permits, permitsLane, permitsReceive, mediaGrantKey, MEDIA_HEARTBEAT_MS } from './peer-rights.mjs';
import {
  configureWhiteboardTransport,
  setWhiteboardCall,
  whiteboardAnnouncement,
  receiveWhiteboardAnnouncement,
  receiveWhiteboardPacket,
  dropWhiteboardPeer,
} from './whiteboard.js';
import { parseFilePacket, PacketFilePipe } from './file-signal.mjs';
import { VoiceRoster, voiceState, voiceStateChanged } from './voice-roster.mjs';

const token = (value) => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const fresh = () => crypto.randomUUID();
const sound = (id) => void playSound(id).catch(() => {});

export function createEmbeddedMedia({ run, getStatus, service, nativeBridge = true, onIncoming, onStageAccepted, onDirectEnd }) {
  const calls = new Map(),
    files = new Map(),
    rings = new Map(),
    pulsePending = new Set();
  const roster = new VoiceRoster();
  let active = null,
    listener,
    closed = false,
    ringing,
    stagePrompt,
    nextFilePart = 0,
    lastJoinStamp = 0;
  function members(scope) {
    const s = getStatus();
    if (!s?.id || s.retired) return new Map();
    const dm = s.contacts.find((c) => c.scope === scope && c.state === 'friend');
    if (dm)
      return new Map([
        [s.id, 63],
        [dm.id, 63],
      ]);
    const room = s.rooms.find((r) => r.local === scope && r.accepted && r.until > Date.now());
    if (!room) return new Map();
    const blocked = new Set(
      [
        ...s.contacts.filter((c) => ['blocked', 'retired'].includes(c.state)),
        ...(s.people || []).filter((p) => p.blocked),
      ].map((c) => c.id)
    );
    for (const row of room.responses || []) if (row.state !== 'joined') blocked.add(row.peer);
    return new Map(room.members.filter(([id]) => !blocked.has(id)));
  }
  function allowed(scope, id, action) {
    const s = getStatus(),
      list = members(scope);
    if (!list.has(s?.id) || !list.has(id) || id === s.id) return false;
    return action === 'exchange' || (permits(list.get(s.id), 'connect') && permits(list.get(id), 'connect'));
  }
  // Reuse a single permission map per synchronous roster pass. Never cache
  // this beyond the pass, since grants may change between network events.
  function mediaAccess(scope) {
    const status = getStatus(),
      self = status?.id,
      grants = members(scope);
    const type = status?.rooms.find((r) => r.local === scope)?.type || 'dm';
    const local = grants.get(self),
      canConnect = permits(local, 'connect');
    return {
      grants,
      type,
      canConnect,
      allows: (id) => canConnect && id !== self && permits(grants.get(id), 'connect'),
      key: (id) => mediaGrantKey(type, local, grants.get(id)),
    };
  }
  function transmit(id, scope, data) {
    if (closed || !allowed(scope, id, data.kind === 'file' ? 'exchange' : 'media'))
      return Promise.reject(Error(t('Bu bağlantı için yetki yok.')));
    return run('signal', { id, scope, data });
  }
  function contact(id) {
    return getStatus()?.contacts.find((c) => c.id === id);
  }
  function person(id) {
    return contact(id) || getStatus()?.people?.find((p) => p.id === id);
  }
  function peerName(id) {
    return person(id)?.name || id.slice(0, 12);
  }
  function relayRoute(id) {
    const path = person(id)?.route?.path;
    return path === 'https-relay' || (!path && getStatus()?.coordination?.relay === 'ready');
  }
  const heartbeatMs = (id) => (relayRoute(id) ? 12000 : 6000);
  function freshPeer(id, entry, now = Date.now()) {
    if (!entry) return false;
    // A signaling request can span directory lookup, direct timeout and
    // relay fallback while WebRTC still carries audio. A route change must
    // not halve the deadline for a live stream midway through that retry.
    const remote = calls.get(id);
    const established =
      remote?.link?.connected &&
      (entry === remote || (entry.scope === active?.scope && entry.session === remote.nonce));
    return now - entry.last < (established ? MEDIA_HEARTBEAT_MS : relayRoute(id) ? 44000 : 22000);
  }
  const boardKey = (id) => (person(id)?.actor || id) + ':screen';
  function boardPeers() {
    if (!active) return [];
    const access = mediaAccess(active.scope);
    return [...calls.keys()].filter((id) => access.allows(id) && freshPeer(id, calls.get(id)));
  }
  configureWhiteboardTransport({
    peers: () => boardPeers().map(boardKey),
    send: (key, packet) => {
      const id = boardPeers().find((peer) => boardKey(peer) === key),
        remote = calls.get(id),
        current = active;
      if (!id || !remote || !current) throw Error(t('Tahta katılımcısı bağlantıda değil.'));
      return transmit(id, current.scope, { kind: 'board', from: current.nonce, to: remote.nonce, packet });
    },
  });
  function stamp(scope) {
    return getStatus()?.rooms.find((r) => r.local === scope)?.rev ?? 0;
  }
  function stopPeer(id) {
    const entry = calls.get(id);
    calls.delete(id);
    if (entry) forgetPeerScreen(entry.actor);
    entry?.link?.life.abort();
    dropWhiteboardPeer(boardKey(id));
  }
  async function pulse(id, reply = false) {
    const snapshot = active;
    if (!snapshot || !allowed(snapshot.scope, id, 'media')) return;
    snapshot.recipients.add(id);
    const key = snapshot.nonce + id + (reply ? '!' : '');
    if (pulsePending.has(key)) return;
    pulsePending.add(key);
    // A skipped pulse is still due as soon as the previous send finishes.
    snapshot.sent.set(id, Date.now());
    const remote = calls.get(id),
      actor = remote?.actor || person(id)?.actor || id,
      watching = peerScreenWatching(actor),
      watchSession = watching ? remote?.screenSession || null : null,
      sentPresence = snapshot.presence,
      sentSession = snapshot.screenSession;
    try {
      await transmit(id, snapshot.scope, {
        kind: 'call',
        session: snapshot.nonce,
        ack: remote?.nonce || null,
        screenSession: sentSession,
        watchScreen: watching,
        watchSession,
        started: snapshot.started,
        sequence: ++snapshot.sequence,
        presence: snapshot.presence,
        stageSpeaker: snapshot.stageSpeaker,
        board: whiteboardAnnouncement(),
      });
    } catch {
    } finally {
      pulsePending.delete(key);
      if (
        active === snapshot &&
        (snapshot.presence !== sentPresence ||
          snapshot.screenSession !== sentSession ||
          watching !== peerScreenWatching(actor) ||
          (watching && watchSession !== (calls.get(id)?.screenSession || null)))
      )
        void pulse(id, reply);
    }
  }
  function end() {
    const previous = active;
    stagePrompt?.close();
    setWhiteboardCall(null);
    active = null;
    if (previous)
      for (const id of new Set([...previous.recipients, ...calls.keys()])) {
        void transmit(id, previous.scope, { kind: 'call', leave: previous.nonce }).catch(() => {});
      }
    for (const id of [...calls.keys()]) stopPeer(id);
  }
  function makeLink(id, scope, remote, round, bridgeMode = false) {
    remote.rounds ??= new Set();
    if (remote.rounds.has(round)) return remote.link?.round === round ? remote.link : null;
    remote.rounds.add(round);
    if (remote.rounds.size > 128) remote.rounds.delete(remote.rounds.values().next().value);
    const previous = remote.link;
    const life = new AbortController(),
      local = active.nonce;
    const link = { round, bridgeMode, life, queue: [], deliver: null };
    remote.link = link;
    previous?.life.abort();
    const send = (packet) =>
      transmit(id, scope, { kind: 'offer', from: local, to: remote.nonce, round, packet });
    const authorize = ({ action, scope: requested }) => {
      if (
        action !== 'media' ||
        life.signal.aborted ||
        requested !== scope ||
        active?.nonce !== local ||
        calls.get(id) !== remote ||
        !freshPeer(id, remote)
      )
        return false;
      const access = mediaAccess(scope);
      return access.allows(id) && remote.grant === access.key(id);
    };
    const signal = {
      send,
      subscribe(fn) {
        link.deliver = fn;
        for (const packet of link.queue.splice(0)) fn(packet);
        return () => {
          link.deliver = null;
        };
      },
    };
    const finish = () => {
      if (remote.link !== link) return;
      remote.retryDelay = Math.min(30000, (remote.retryDelay || 1500) * 2);
      remote.retry = Date.now() + remote.retryDelay;
      remote.link = null;
      life.abort();
    };
    void (async () => {
      const prefs = await run('preferences');
      if (!authorize({ action: 'media', scope }) || !listener) return finish();
      // The endpoint key is stable for room members who are not personal contacts.
      const displayName = peerName(id);
      const offerer = getStatus().id < id;
      const bridgeArgs = { id, scope, round };
      listener({
        scope,
        purpose: 'call',
        offerer,
        localCall: local,
        remoteCall: remote.nonce,
        remoteId: remote.actor,
        signalEndpoint: id,
        displayName,
        get expiresAt() {
          return remote.last + MEDIA_HEARTBEAT_MS;
        },
        signal,
        authorize,
        revoked: life.signal,
        iceServers: prefs.iceServers || [],
        bridgeMode,
        mediaBridge: nativeBridge
          ? {
              open: () => run('mediaBridgeOpen', bridgeArgs),
              close: () => run('mediaBridgeClose', bridgeArgs),
              status: () => run('mediaBridgeStatus', bridgeArgs),
            }
          : undefined,
        requestBridge: () => {
          if (!offerer || bridgeMode || remote.link !== link || !authorize({ action: 'media', scope }))
            return;
          makeLink(id, scope, remote, fresh(), true);
        },
        connected: () => {
          link.connected = true;
          remote.retryDelay = 1500;
        },
        lanesAllowed: (lane, side) => {
          const grants = members(scope),
            self = getStatus().id;
          const [source, target] = side === 'send' ? [self, id] : [id, self];
          return permitsLane(grants.get(source), lane) && permitsReceive(grants.get(target), lane);
        },
        wantsLane: (lane) => !['screen', 'system'].includes(lane) || remote.watchScreen === true,
        stageSpeaker: () =>
          getStatus()?.rooms.find((r) => r.local === scope)?.type === 'stage'
            ? Boolean(remote.stageSpeaker && permits(members(scope).get(id), 'speak'))
            : undefined,
        ended: finish,
      });
    })().catch(finish);
    return link;
  }
  function update() {
    if (closed) return;
    const now = Date.now();
    if (ringing?.id && !allowed(ringing.scope, ringing.id, 'media')) ringing.close();
    for (const [k, v] of files) {
      if (
        v.last + 120000 < now ||
        v.revision !== stamp(v.scope) ||
        !allowed(v.scope, v.id, 'exchange') ||
        !v.file.ready
      ) {
        v.file.close();
        files.delete(k);
      }
    }
    for (const [id, time] of rings) if (time + 45000 < now) rings.delete(id);
    const permissions = new Map();
    function accessFor(scope) {
      if (!permissions.has(scope)) permissions.set(scope, mediaAccess(scope));
      return permissions.get(scope);
    }
    if (
      roster.prune((entry) => {
        const access = accessFor(entry.scope);
        return (
          access.allows(entry.id) &&
          freshPeer(entry.id, entry, now) &&
          access.key(entry.id) === entry.revision
        );
      }, now)
    )
      refreshPeerMedia();
    if (!active) return;
    const { scope } = active,
      access = accessFor(scope);
    for (const [id, r] of calls) {
      if (!access.allows(id) || !freshPeer(id, r, now) || access.key(id) !== r.grant) stopPeer(id);
    }
    if (!access.canConnect) return;
    // Send to existing participants first if the transport queue fills up
    // while discovering a large room's idle or offline members.
    const recipients = new Set([...calls.keys(), ...access.grants.keys()]);
    for (const id of recipients)
      if (access.allows(id)) {
        const r = calls.get(id);
        if (r?.acked && !r.link && getStatus().id < id && (r.retry || 0) <= now)
          makeLink(id, scope, r, fresh());
        if (!active.sent.has(id) || active.sent.get(id) + heartbeatMs(id) <= now) void pulse(id);
      }
  }
  async function showRing(id, scope, session) {
    if (active?.scope === scope || ringing || closed || (rings.get(id) || 0) + 45000 > Date.now()) return;
    rings.set(id, Date.now());
    if (getProfile().status === 'dnd') return;
    const parts = scope.split('/');
    const name = getStatus().rooms.find((r) => r.local === scope)?.name || peerName(id);
    if (onIncoming) {
      const request = {
        id, scope, session, name: peerName(id),
        allowed: () => !closed && allowed(scope, id, 'media'),
        decline() {
          if (ringing !== request) return;
          if (token(session)) void transmit(id, scope, { kind: 'call', decline: session }).catch(() => {});
          request.close();
        },
        close() {
          if (ringing !== request) return;
          clearTimeout(expiry);
          ringing = null;
          onIncoming(null);
        },
      };
      const expiry = setTimeout(request.close, 30000);
      ringing = request;
      onIncoming(request);
      return;
    }
    const dialog = modal(t('Sesli arama daveti'));
    const info = parts.length === 3 ? { serverId: parts[1], id: parts[2], name } : { id: parts[1], name };
    ringing = { scope, close: dialog.close };
    sound('ring');
    const expiry = setTimeout(() => dialog.close(), 30000);
    dialog.layer.addEventListener(
      'dismiss',
      () => {
        clearTimeout(expiry);
        ringing = null;
      },
      { once: true }
    );
    dialog.body.append(
      el('p', '', t("{sender} seni {call} görüşmesine davet etti.", { sender: peerName(id), call: name })),
      textButton(t('Reddet'), dialog.close),
      textButton(
        t('Katıl'),
        async () => {
          dialog.close();
          if (!closed && allowed(scope, id, 'media'))
            window.dispatchEvent(
              new CustomEvent('incoming-call-accept', { detail: { ...info, incoming: true } })
            );
        },
        'primary'
      )
    );
  }
  function stageRoom(scope) {
    return getStatus()?.rooms.find((room) => room.local === scope && room.accepted && room.type === 'stage');
  }
  function stagePeer(scope, actor) {
    if (!active || active.scope !== scope) return null;
    const status = getStatus(),
      room = stageRoom(scope);
    if (!room || room.owner !== status?.id) return null;
    const id = [...calls.keys()].find((key) => (person(key)?.actor || key) === actor);
    const entry = id && calls.get(id);
    if (
      !entry ||
      !entry.acked ||
      entry.stageSpeaker ||
      !freshPeer(id, entry) ||
      !allowed(scope, id, 'media') ||
      !permits(members(scope).get(id), 'speak')
    )
      return null;
    return { id, entry };
  }
  function stageInvitation(id, scope, data, remote) {
    const room = stageRoom(scope),
      self = getStatus()?.id;
    if (
      !room ||
      room.owner !== id ||
      !remote ||
      !remote.acked ||
      active.stageSpeaker ||
      stagePrompt ||
      !freshPeer(id, remote) ||
      !permits(members(scope).get(self), 'speak') ||
      data.from !== remote.nonce ||
      data.to !== active.nonce ||
      !token(data.stageInvite)
    )
      return;
    remote.stageInvites ??= new Set();
    if (remote.stageInvites.has(data.stageInvite) || remote.stageInvites.size >= 8) return;
    remote.stageInvites.add(data.stageInvite);
    const nonce = active.nonce,
      dialog = modal(t('Konuşmaya Davet Edildin'));
    stagePrompt = dialog;
    const expiry = setTimeout(dialog.close, 30000);
    dialog.layer.addEventListener(
      'dismiss',
      () => {
        clearTimeout(expiry);
        stagePrompt = null;
      },
      { once: true }
    );
    sound('speakInvite');
    dialog.body.append(
      el('p', '', t("{sender} seni sahnede konuşmaya davet etti.", { sender: peerName(id) })),
      textButton(t('Reddet'), dialog.close),
      textButton(
        t('Konuşmaya Başla'),
        async () => {
          dialog.close();
          if (
            active?.nonce !== nonce ||
            calls.get(id) !== remote ||
            !allowed(scope, id, 'media') ||
            !permits(members(scope).get(self), 'speak')
          )
            return;
          if (onStageAccepted) onStageAccepted(scope);
          else (await import('./calls.js')).acceptStageInvitation(scope);
        },
        'primary'
      )
    );
  }
  function fileLink(id, scope) {
    if (!allowed(scope, id, 'exchange')) return null;
    const key = JSON.stringify([scope, id]);
    let v = files.get(key);
    if (v && v.file.ready && v.revision === stamp(scope)) {
      v.last = Date.now();
      return v;
    }
    if (v) {
      v.file.close();
      files.delete(key);
    }
    if (files.size >= 32) return null;
    const revision = stamp(scope);
    const pipe = new PacketFilePipe(async (payload) => {
      // Share a transfer budget between all peers so a fast local file cannot crowd out signaling.
      const slot = Math.max(performance.now(), nextFilePart);
      nextFilePart = slot + Math.max(14, Math.ceil(payload.length / 900));
      if (slot > performance.now())
        await new Promise((resolve) => setTimeout(resolve, slot - performance.now()));
      if (closed || pipe.readyState !== 'open') throw Error(t('Dosya bağlantısı kapandı.'));
      if (revision !== stamp(scope)) throw Error(t('Dosya izni değişti.'));
      v.last = Date.now();
      return transmit(id, scope, { kind: 'file', payload });
    });
    const file = attachFileChannel(pipe, {
      scope,
      history: { run: (op, ...args) => window.desktop.history.run('sharedMessage', ...args) },
      authorize: () => revision === stamp(scope) && allowed(scope, id, 'exchange'),
      loadLocal: loadAttachment,
      packetFallback: true,
    });
    v = { id, scope, last: Date.now(), pipe, file, revision };
    files.set(key, v);
    return v;
  }
  function receive({ id, scope, data }) {
    if (closed || !data) return;
    if (data.kind === 'file') {
      if (!allowed(scope, id, 'exchange') || !parseFilePacket(data.payload)) return;
      const link = fileLink(id, scope);
      link?.pipe.receive(data.payload);
      return;
    }
    const access = mediaAccess(scope);
    if (!access.allows(id)) return;
    if (data.kind === 'ring') {
      void showRing(id, scope, data.session);
      return;
    }
    if (data.kind === 'call' && !data.stageInvite) {
      if (data.decline) {
        if (active?.scope === scope && active.nonce === data.decline && contact(id)?.scope === scope && !calls.get(id)?.acked)
          onDirectEnd?.(scope);
        return;
      }
      if (data.leave) {
        if (
          ringing?.id === id &&
          ringing.scope === scope &&
          (ringing.session === data.leave || roster.list(scope).some((entry) => entry.id === id && entry.session === data.leave))
        ) ringing.close();
        const removed = roster.leave(id, scope, data.leave);
        const endedDirect = active?.scope === scope && data.leave === calls.get(id)?.nonce && contact(id)?.scope === scope;
        if (active?.scope === scope && data.leave === calls.get(id)?.nonce) stopPeer(id);
        if (removed) refreshPeerMedia();
        if (endedDirect) onDirectEnd?.(scope);
        return;
      }
      const grant = access.key(id);
      const observed = roster.heartbeat(id, scope, data, { revision: grant });
      if (!observed.accepted) return;
      if (active?.scope !== scope) {
        if (calls.has(id)) stopPeer(id);
        if (observed.changed) refreshPeerMedia();
        return;
      }
      let r = calls.get(id);
      const changed = !freshPeer(id, r) || r.nonce !== data.session || r.grant !== grant;
      if (changed) {
        stopPeer(id);
        r = {
          actor: person(id)?.actor || id,
          nonce: data.session,
          last: Date.now(),
          acked: false,
          grant,
          link: null,
          watchScreen: false,
          stageSpeaker: false,
        };
        calls.set(id, r);
      }
      const speaker = data.stageSpeaker === true && permits(access.grants.get(id), 'speak');
      // An omitted presence field is not a stop. A fresh share ID revokes the
      // previous choice even when a short stop/start skipped a heartbeat.
      const screenSession = token(data.screenSession) ? data.screenSession : null;
      const newShare = screenSession !== null && screenSession !== r.screenSession;
      const announced = data.presence?.screen;
      const screenChanged = typeof announced === 'boolean' && announced !== r.screen;
      if (newShare || announced === false) {
        forgetPeerScreen(r.actor);
        r.screenSession = screenSession;
      }
      if (screenChanged) r.screen = announced;
      // Older viewers only sent watchScreen. Once a client uses the new
      // fields, never apply a stale request to a different share or call.
      r.sessionAware ||= 'watchSession' in data || 'screenSession' in data;
      const currentRequest =
        active.screenSession && data.watchSession === active.screenSession && data.ack === active.nonce;
      const requested = data.watchScreen === undefined
        ? r.watchScreen
        : data.watchScreen === true && (!r.sessionAware || Boolean(currentRequest));
      const resumed = r.watchScreen !== requested || r.stageSpeaker !== speaker;
      r.watchScreen = requested;
      r.stageSpeaker = speaker;
      r.last = Date.now();
      r.acked ||= data.ack === active.nonce;
      if (permitsLane(access.grants.get(id), 'screen'))
        receiveWhiteboardAnnouncement(boardKey(id), data.board);
      else dropWhiteboardPeer(boardKey(id));
      if (resumed || observed.changed || newShare || screenChanged) refreshPeerMedia();
      if (changed) void pulse(id, true);
      update();
      return;
    }
    if (active?.scope !== scope) return;
    const r = calls.get(id);
    if (data.kind === 'call' && data.stageInvite) {
      stageInvitation(id, scope, data, r);
      return;
    }
    if (data.kind === 'board') {
      if (
        !freshPeer(id, r) ||
        r.grant !== access.key(id) ||
        data.from !== r.nonce ||
        data.to !== active.nonce
      )
        return;
      receiveWhiteboardPacket(boardKey(id), data.packet, permitsLane(access.grants.get(id), 'screen'));
      return;
    }
    if (
      data.kind !== 'offer' ||
      !freshPeer(id, r) ||
      data.to !== active.nonce ||
      data.from !== r.nonce ||
      !token(data.round) ||
      !data.packet ||
      typeof data.packet !== 'object'
    )
      return;
    const offerer = getStatus().id < id;
    if (!offerer && data.packet.description?.type === 'offer' && r.link?.round !== data.round) {
      makeLink(id, scope, r, data.round, data.packet.bridgeMode === true);
    }
    const link = r.link;
    if (!link || link.round !== data.round) return;
    if (link.deliver) link.deliver(data.packet);
    else if (link.queue.length < 48) link.queue.push(data.packet);
  }
  const provider = {
    subscribe(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    participants(scope) {
      const access = mediaAccess(scope),
        { grants } = access,
        stage = access.type === 'stage';
      if (!access.canConnect) return [];
      return roster
        .list(scope)
        .filter(
          (entry) =>
            access.allows(entry.id) && freshPeer(entry.id, entry) && access.key(entry.id) === entry.revision
        )
        .map((entry) => {
          const peer = person(entry.id),
            rights = grants.get(entry.id),
            remote = scope === active?.scope ? calls.get(entry.id) : null;
          return {
            id: remote?.actor || peer?.actor || entry.id,
            name: peerName(entry.id),
            muted: entry.state.muted || !permitsLane(rights, 'voice'),
            deaf: entry.state.deaf || !permitsReceive(rights, 'voice'),
            camera: permitsLane(rights, 'camera') && (entry.mediaPresence ? entry.state.camera : undefined),
            screen:
              permitsLane(rights, 'screen') &&
              (remote?.screen ?? (entry.mediaPresence ? entry.state.screen : undefined)),
            stageSpeaker: stage ? entry.speaker && permits(rights, 'speak') : undefined,
          };
        });
    },
    setCall(scope, { ring = true, stageSpeaker = false, presence = {}, screenSession = null } = {}) {
      if (scope === active?.scope) return;
      end();
      if (!scope) return;
      if (ringing?.scope === scope) {
        ringing.close();
        ring = false;
      }
      lastJoinStamp = Math.max(Date.now(), lastJoinStamp + 1);
      active = {
        scope,
        nonce: fresh(),
        started: lastJoinStamp,
        sequence: 0,
        presence: voiceState(presence),
        sent: new Map(),
        recipients: new Set(),
        screenSession,
        stageSpeaker: Boolean(stageSpeaker),
      };
      setWhiteboardCall(active.nonce);
      update();
      if (!ring) return;
      const status = getStatus(),
        friend = status?.contacts.find((c) => c.scope === scope && c.state === 'friend');
      const group = status?.rooms.find((r) => r.local === scope && r.type === 'group' && r.accepted);
      // Joining an ongoing group conversation should never ring everyone again.
      const targets = friend
        ? [friend.id]
        : group && !provider.participants(scope).length
          ? [...members(scope).keys()].filter((id) => allowed(scope, id, 'media'))
          : [];
      if (targets.length) sound('ring');
      for (const id of targets) void transmit(id, scope, { kind: 'ring', ...(onDirectEnd ? { session: active.nonce } : {}) }).catch(() => {});
    },
    invite(scope, actor) {
      const friend = getStatus()?.contacts.find((c) => c.id === actor || c.actor === actor);
      if (!friend || !allowed(scope, friend.id, 'media')) throw Error(t('Kişinin odaya katılma izni yok.'));
      sound('ring');
      return transmit(friend.id, scope, { kind: 'ring' });
    },
    canInviteStage(scope, actor) {
      return Boolean(stagePeer(scope, actor));
    },
    inviteStage(scope, actor) {
      const target = stagePeer(scope, actor);
      if (!target) throw Error(t('Bu katılımcı konuşmaya davet edilemiyor.'));
      return transmit(target.id, scope, {
        kind: 'call',
        stageInvite: fresh(),
        from: active.nonce,
        to: target.entry.nonce,
      });
    },
    setStageSpeaker(scope, speaker) {
      if (!active || active.scope !== scope || active.stageSpeaker === speaker) return;
      active.stageSpeaker = speaker;
      for (const [id] of members(scope))
        if (allowed(scope, id, 'media')) {
          active.sent.delete(id);
          void pulse(id, true);
        }
    },
    setPresence(scope, presence, screenSession) {
      if (!active || active.scope !== scope) return;
      const next = voiceState(presence);
      if (!voiceStateChanged(active.presence, next) && active.screenSession === screenSession) return;
      if (active.screenSession !== screenSession) {
        active.screenSession = screenSession;
        for (const remote of calls.values()) if (remote.sessionAware) remote.watchScreen = false;
      }
      active.presence = next;
      for (const [id] of members(scope))
        if (allowed(scope, id, 'media')) {
          active.sent.delete(id);
          void pulse(id, true);
        }
    },
    setWatching(scope, actor) {
      if (!active || active.scope !== scope) return;
      const id = [...members(scope).keys()].find(
        (key) => key === actor || (calls.get(key)?.actor || person(key)?.actor) === actor
      );
      if (!id || !allowed(scope, id, 'media')) return;
      active.sent.delete(id);
      void pulse(id, true);
    },
    fileLinks(scope, author) {
      const ids = [...members(scope).keys()].filter((id) => id !== getStatus().id);
      const priority = (id) => Number(Boolean(person(id)?.online)) * 2 + Number(person(id)?.actor === author);
      ids.sort((a, b) => priority(b) - priority(a));
      return ids
        .slice(0, 24)
        .map((id) => fileLink(id, scope)?.file)
        .filter(Boolean);
    },
  };
  installConnectionProvider(provider);
  const timer = setInterval(update, 2000);
  return {
    receive,
    update,
    localAccess(scope) {
      const { grants, canConnect, type } = mediaAccess(scope);
      const id = getStatus()?.id;
      return {
        connect: canConnect,
        speak: permitsLane(grants.get(id), 'voice'),
        stream: permitsLane(grants.get(id), 'camera'),
        stage: type === 'stage',
        stageOwner: type === 'stage' && stageRoom(scope)?.owner === id,
      };
    },
    close() {
      if (closed) return;
      end();
      roster.clear();
      closed = true;
      clearInterval(timer);
      ringing?.close();
      for (const v of files.values()) v.file.close();
      files.clear();
      installConnectionProvider(null);
    },
  };
}
