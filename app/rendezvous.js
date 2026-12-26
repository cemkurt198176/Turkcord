import { t } from './i18n.js';
import { ownerCatalog } from './owner-catalog.js';
import { getSocialService } from './social-service.mjs';

const delays = [1000, 3000, 10000, 30000];
const version = (n) => Number.isSafeInteger(n) && n > 0;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function receive(service, event) {
  if (!event || !version(event.revision)) throw Error(t('Geçersiz bağlantı güncellemesi.'));
  const { revision } = event;
  switch (event.type) {
    case 'membership': {
      const cached = service.stored(),
        q = cached.joinRequests?.[event.code];
      if (!cached.serverInfo[event.space?.id]?.joinedByGrant && (!q || !q.id || q.id !== event.requestId))
        return;
      service.applyMembershipGrant(event);
      return;
    }
    case 'revoked':
      service.revokeMembershipGrant(event.spaceId, revision);
      return;
    case 'group':
      service.applyGroupGrant(event);
      return;
    case 'peer': {
      const p = event.peer;
      if (!p || !uuid.test(p.peerId)) throw Error(t('Geçersiz eş.'));
      if ((service.stored().peerVersions?.[p.peerId] || 0) >= revision) return;
      service.recordPeer(p);
      service.change((s) => {
        (s.peerVersions ??= {})[p.peerId] = revision;
        const person = s.people[p.peerId];
        person.status = ['online', 'idle', 'dnd'].includes(p.status) ? p.status : 'offline';
        person.activity =
          p.activity?.name && typeof p.activity.name === 'string'
            ? { name: p.activity.name.slice(0, 120) }
            : null;
      });
      return;
    }
    case 'roster': {
      if (!uuid.test(event.spaceId) || !Array.isArray(event.members) || event.members.length > 10000)
        throw Error(t('Geçersiz üye listesi.'));
      service.change((s) => {
        const room = s.serverInfo[event.spaceId];
        if (!room || (room.rosterRevision || 0) >= revision) return;
        if (room.joinedByGrant && event.membershipRevision !== s.membershipVersions?.[event.spaceId]) return;
        if (!event.members.every((id) => uuid.test(id) && Object.hasOwn(s.people, id)))
          throw Error(t('Üye kimlikleri önce doğrulanmalı.'));
        room.members = [...new Set(['me', ...event.members])];
        room.rosterRevision = revision;
      });
      return;
    }
    case 'friend.request':
    case 'friend.accept':
    case 'friend.remove': {
      if (!uuid.test(event.person) || !uuid.test(event.id)) throw Error(t('Geçersiz arkadaşlık olayı.'));
      const s = service.stored();
      if ((s.friendVersions?.[event.person] || 0) >= revision) return;
      if (!Object.hasOwn(s.people, event.person)) throw Error(t('Kişinin kimliği önce doğrulanmalı.'));
      if (
        event.type === 'friend.accept' &&
        s.relations[event.person] === 'none' &&
        Object.hasOwn(s.addressRequests, s.people[event.person].username)
      )
        throw Error(t('Gönderim onayı bekleniyor.'));
      if (event.type === 'friend.remove') {
        service.change((s) => {
          if (s.relations[event.person] !== 'blocked') s.relations[event.person] = 'none';
        });
      } else {
        service.receive(event);
      }
      service.change((s) => {
        (s.friendVersions ??= {})[event.person] = revision;
      });
      return;
    }
    default:
      throw Error(t('Desteklenmeyen bağlantı güncellemesi.'));
  }
}

async function prepareSpaceCommands(service) {
  const s = service.stored(),
    catalog = JSON.parse(service.storage.getItem('turkcord.v1.servers')) || [];
  for (const entry of catalog) {
    const spaceId = entry.id,
      room = s.serverInfo[spaceId];
    if (!uuid.test(spaceId) || !room || room.joinedByGrant || (room.owner && room.owner !== 'me')) continue;
    const owner = JSON.parse(service.storage.getItem('turkcord.v1.profile'))?.peerId;
    let body;
    try {
      body = ownerCatalog(spaceId, entry.name, owner, room);
    } catch {
      body = { spaceId, policyVersion: 1, suspended: true };
    }
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));
    const stamp = Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, '0')).join('');
    if (s.publishedSpaces?.[spaceId]?.stamp === stamp) continue;
    service.change((current) => {
      const prior = current.publishedSpaces?.[spaceId];
      if (prior?.stamp === stamp) return;
      const revision = (prior?.revision || 0) + 1;
      const id = crypto.randomUUID();
      const queue = (current.outboundControls ??= {});
      // A newer catalog supersedes its older pending command, including after a lost ack.
      for (const row of Object.values(queue))
        if (row.command.type === 'space.publish' && row.command.spaceId === spaceId) delete queue[row.id];
      queue[id] = { id, at: Date.now(), command: { type: 'space.publish', revision, ...body } };
      (current.publishedSpaces ??= {})[spaceId] = { revision, stamp };
    });
  }
}

// The injected adapter must already have authenticated its service and bound this session to
// the active local peer. Signals delivered here are control records; message bytes use WebRTC.
export function connectSocialControl(
  service,
  adapter,
  { events = globalThis.window, now = Date.now, onError = () => {} } = {}
) {
  const life = new AbortController();
  let active = null,
    timer = null,
    queued = false,
    spacesDirty = true;
  const rows = (s) => [
    ...Object.values(s.addressRequests || {}).map((q) => ({ q, kind: 'address' })),
    ...Object.values(s.joinRequests || {}).map((q) => ({ q, kind: 'join' })),
    ...Object.values(s.outboundControls || {}).map((q) => ({ q, kind: 'control' })),
  ];
  const lookup = (s, kind, q) =>
    kind === 'address'
      ? s.addressRequests[q.username]
      : kind === 'join'
        ? s.joinRequests?.[q.code]
        : s.outboundControls?.[q.id];
  function update(kind, q, fn) {
    service.change((s) => {
      const current = lookup(s, kind, q);
      if (current && current.id === q.id) fn(current, s);
    });
  }
  function notify() {
    events?.dispatchEvent(new Event('social-change'));
  }
  function schedule(milliseconds) {
    clearTimeout(timer);
    if (!life.signal.aborted)
      timer = setTimeout(() => {
        void flush();
      }, milliseconds);
  }
  async function drain() {
    if (spacesDirty) {
      spacesDirty = false;
      await prepareSpaceCommands(service);
    }
    if (life.signal.aborted) return;
    const available = rows(service.stored()).filter(
      ({ q }) => !q.acknowledged && (q.attempts || 0) <= delays.length
    );
    let sendCount = 0,
      next = Infinity;
    for (const { q, kind } of available) {
      if (life.signal.aborted) return;
      if ((q.nextAttempt || 0) > now()) {
        next = Math.min(next, q.nextAttempt);
        continue;
      }
      if (sendCount++ >= 16) {
        next = now();
        break;
      }
      if (!q.id) {
        update(kind, q, (item) => {
          item.id = crypto.randomUUID();
        });
        next = now();
        continue;
      }
      const command =
        kind === 'address'
          ? { id: q.id, type: 'friend.request', username: q.username }
          : kind === 'join'
            ? { id: q.id, type: 'space.join', code: q.code }
            : { id: q.id, ...q.command };
      let timeout;
      try {
        const deadline = new AbortController(),
          signal = AbortSignal.any([life.signal, deadline.signal]);
        const abort = new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(Error(t('İstek zaman aşımına uğradı.'))), {
            once: true,
          });
        });
        timeout = setTimeout(() => deadline.abort(), 8000);
        update(kind, q, (item) => {
          item.dispatched = true;
        });
        const ack = await Promise.race([adapter.submit(command, { signal }), abort]);
        if (life.signal.aborted) return;
        if (ack?.id !== q.id) throw Error(t('İstek onayı eşleşmiyor.'));
        const current = lookup(service.stored(), kind, q);
        if (!current || current.id !== q.id) continue;
        if (kind === 'address') {
          if (ack.peer?.username?.toLowerCase() !== q.username) throw Error(t('İstek sahibi eşleşmiyor.'));
          service.recordPeer(ack.peer);
          service.confirmDispatched(q.username, ack.peer.peerId);
        } else if (kind === 'join') {
          if (ack.grant) service.applyMembershipGrant({ ...ack.grant, code: q.code });
          else
            update(kind, q, (item) => {
              item.acknowledged = true;
            });
        } else
          update(kind, q, (_, s) => {
            delete s.outboundControls[q.id];
          });
        notify();
      } catch (error) {
        if (life.signal.aborted) return;
        update(kind, q, (item) => {
          item.attempts = (item.attempts || 0) + 1;
          if (item.attempts <= delays.length) {
            item.nextAttempt = now() + delays[item.attempts - 1];
            next = Math.min(next, item.nextAttempt);
          }
        });
        onError(error);
      } finally {
        clearTimeout(timeout);
      }
    }
    if (next !== Infinity) schedule(Math.max(0, next - now()));
  }
  function flush() {
    if (life.signal.aborted) return Promise.resolve();
    if (active) {
      queued = true;
      return active;
    }
    active = drain()
      .catch(onError)
      .finally(() => {
        active = null;
        if (queued) {
          queued = false;
          schedule(0);
        }
      });
    return active;
  }
  function retry() {
    service.change((s) => {
      for (const { q } of rows(s)) {
        delete q.attempts;
        delete q.nextAttempt;
      }
    });
    return flush();
  }
  const unsubscribe = adapter.subscribeControl((event) => {
    if (life.signal.aborted) return;
    receive(service, event);
    notify();
  });
  events?.addEventListener('rendezvous-outbox', flush, { signal: life.signal });
  events?.addEventListener('rendezvous-retry', retry, { signal: life.signal });
  function metadataChanged() {
    spacesDirty = true;
    void flush();
  }
  for (const event of ['rendezvous-spaces', 'servers-change', 'social-change'])
    events?.addEventListener(event, metadataChanged, { signal: life.signal });
  const ready = adapter.subscribeReady?.(flush);
  schedule(0);
  return {
    flush,
    retry,
    close() {
      life.abort();
      clearTimeout(timer);
      unsubscribe?.();
      ready?.();
    },
  };
}

let current,
  generation = 0;
export const hasDirectoryAdapter = () => Boolean(current);
export async function installRendezvousAdapter(adapter = null) {
  const attempt = ++generation;
  current?.close();
  current = null;
  const { installConnectionProvider } = await import('./peer-runtime.js');
  if (attempt !== generation) return;
  installConnectionProvider(null);
  const service = getSocialService();
  if (Object.values(service.stored().people).some((p) => p.status !== 'offline' || p.activity))
    service.change((s) => {
      for (const person of Object.values(s.people)) {
        person.status = 'offline';
        delete person.activity;
      }
    });
  if (!adapter) return;
  if (
    typeof adapter.submit !== 'function' ||
    typeof adapter.subscribeControl !== 'function' ||
    typeof adapter.subscribe !== 'function'
  )
    throw TypeError(t('Bağlantı bağdaştırıcısı eksik.'));
  current = connectSocialControl(service, adapter, {
    onError: (error) => window.dispatchEvent(new CustomEvent('peer-error', { detail: error.message })),
  });
  try {
    installConnectionProvider(adapter);
  } catch (error) {
    current.close();
    current = null;
    throw error;
  }
  return current;
}
