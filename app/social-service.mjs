import { t } from './i18n.js';
import { categoryOf, categoriesOf, inheritCategory } from './space-categories.js';
import { roomFromTemplate } from './space-templates.js';
import { fileDigest } from './attachment-cache.js';
import { desktopVault, readVaultFile, writeVaultFile } from './profile-storage.js';
import { validateAttachmentFile } from './attachment-limits.mjs';
import { getPreferences, allowFriendRequest, incomingRoute } from './settings-store.js';

import { serverCan, autoModMatch } from './server-policy.js';

import { emptySocialState, migrateLegacySocial, socialKey } from './legacy-social.mjs';

export const createSocialState = emptySocialState;
export function defaultChannels() {
  return [{ id: 'genel', name: t('genel'), type: 'text' }];
}
const id = () => globalThis.crypto.randomUUID();

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const compare = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function directId(storage, state, peerId) {
  const own = JSON.parse(storage.getItem('turkcord.v1.profile'))?.peerId,
    peer = state.people[peerId]?.peerId;
  return uuid.test(own) && uuid.test(peer) ? [own, peer].sort().join(':') : id();
}

function queueControl(state, command) {
  const key = id();
  (state.outboundControls ??= {})[key] = { id: key, at: Date.now(), command };
}

function signalOutbox() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('rendezvous-outbox'));
}

function scopeExists(s, key) {
  const [kind, space, channel, ...extra] = key.split('/');
  if (extra.length) return false;
  if (kind === 'dm')
    return Boolean(space) && channel === undefined && s.conversations.some((c) => c.id === space);
  return (
    kind === 'server' &&
    Boolean(channel) &&
    Object.hasOwn(s.serverInfo, space) &&
    serverCan(s.serverInfo[space], 'me', 'view', channel)
  );
}

export function canSendConversation(s, dm) {
  return Boolean(
    dm &&
      !dm.archived &&
      dm.people.length &&
      dm.people.every(
        (id) =>
          s.people[id] &&
          s.relations[id] !== 'blocked' &&
          (dm.group || !s.people[id].endpoint || s.relations[id] === 'friend')
      )
  );
}

export function canActOnMessage(s, key, action) {
  if (!scopeExists(s, key)) return false;
  const [kind, space, channel] = key.split('/');
  if (kind === 'dm') {
    const dm = s.conversations.find((c) => c.id === space);
    return canSendConversation(s, dm);
  }
  const permission = {
    react: 'react',
    pin: 'manageMessages',
    thread: 'manageChannels',
    edit: 'send',
    delete: 'view',
    reply: 'send',
  }[action];
  return Boolean(permission && serverCan(s.serverInfo[space], 'me', permission, channel));
}

export class LocalSocialService {
  constructor(storage, { history = globalThis.window?.desktop?.history } = {}) {
    this.storage = storage;
    this.history = history;
  }
  publish(scope) {
    if (typeof window !== 'undefined')
      window.dispatchEvent(new CustomEvent('history-change', { detail: { scope } }));
  }
  stored() {
    migrateLegacySocial(this.storage);
    return JSON.parse(this.storage.getItem(socialKey));
  }
  read() {
    const s = this.stored();
    for (const key of Object.keys(s.messages)) if (!scopeExists(s, key)) delete s.messages[key];
    for (const scope of this.history?.run('scopes') || []) {
      if (!scopeExists(s, scope)) continue;
      const legacy = s.messages[scope] || [];
      let merged;
      Object.defineProperty(s.messages, scope, {
        enumerable: true,
        configurable: true,
        get: () => {
          if (!merged) merged = [...legacy, ...this.history.run('project', scope)].sort(compare);
          return merged;
        },
      });
    }
    return s;
  }
  page(scope, before = null, limit = 60) {
    const s = this.stored();
    if (!scopeExists(s, scope) || !Number.isInteger(limit) || limit < 1 || limit > 199)
      throw Error(t('Geçersiz sohbet sayfası.'));
    const legacy = (s.messages[scope] || [])
      .filter((m) => !before || compare(m, before) < 0)
      .sort(compare)
      .slice(-(limit + 1));
    const native = this.history?.run('page', scope, before, limit + 1) || [];
    const rows = [...legacy, ...native].sort(compare);
    return { rows: rows.slice(-limit), hasEarlier: rows.length > limit };
  }
  message(scope, msgId) {
    const s = this.stored();
    if (!scopeExists(s, scope)) return;
    return s.messages[scope]?.find((m) => m.id === msgId) || this.history?.run('message', scope, msgId);
  }
  // An authenticated directory/rendezvous adapter supplies this identity.
  // A local address request is never proof that the address belongs to a peer.
  recordPeer({ peerId, username, name }) {
    const handle = typeof username === 'string' ? username.trim().toLowerCase() : '';
    if (
      !uuid.test(peerId) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 60 ||
      !/^[a-z0-9._]{2,32}$/.test(handle) ||
      handle.includes('..') ||
      Object.hasOwn(Object.prototype, handle)
    )
      throw Error(t('Eş kimliği geçersiz.'));
    const own = JSON.parse(this.storage.getItem('turkcord.v1.profile'))?.peerId;
    if (peerId === own) throw Error(t('Kendi kimliğin zaten bu cihazda.'));
    this.change((s) => {
      s.people[peerId] = {
        status: 'offline',
        ...s.people[peerId],
        id: peerId,
        peerId,
        name: name.trim(),
        username: handle,
      };
      s.relations[peerId] ??= 'none';
    });
    return peerId;
  }
  queueJoin(input) {
    const code = input.trim();
    if (!/^[A-Za-z0-9_-]{6,96}$/.test(code) || Object.hasOwn(Object.prototype, code))
      throw Error(t('Geçerli bir davet kodu gir.'));
    const result = this.change((s) => {
      s.joinRequests ??= {};
      if (Object.hasOwn(s.joinRequests, code)) throw Error(t('Bu davet zaten sırada.'));
      s.joinRequests[code] = { id: id(), code, at: Date.now() };
      return code;
    });
    signalOutbox();
    return result;
  }
  cancelJoin(code) {
    this.change((s) => {
      const q = s.joinRequests?.[code];
      if (!q) return;
      if (q.dispatched || q.acknowledged) queueControl(s, { type: 'space.cancel', target: q.id });
      delete s.joinRequests[code];
    });
    signalOutbox();
  }
  // The host must authenticate the grant and authorize this profile before calling.
  applyMembershipGrant({ code, space, channels, revision }) {
    if (
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      !uuid.test(space?.id) ||
      !uuid.test(space.owner) ||
      typeof space.name !== 'string' ||
      !space.name.trim() ||
      space.name.length > 100 ||
      !Array.isArray(channels) ||
      channels.length > 1000
    )
      throw Error(t('Alan izni geçersiz.'));
    const seen = new Set(),
      types = ['text', 'voice', 'video', 'forum', 'thread', 'stage', 'announcement'];
    const safeChannels = channels.map((ch) => {
      if (
        !ch ||
        typeof ch.id !== 'string' ||
        !/^[A-Za-z0-9_-]{1,100}$/.test(ch.id) ||
        Object.hasOwn(Object.prototype, ch.id) ||
        seen.has(ch.id) ||
        !types.includes(ch.type) ||
        typeof ch.name !== 'string' ||
        !ch.name.trim() ||
        ch.name.length > 100
      )
        throw Error(t('Kanal izni geçersiz.'));
      seen.add(ch.id);
      return {
        id: ch.id,
        name: ch.name.trim(),
        type: ch.type,
        parent: ch.parent || '',
        readOnly: ch.canSend !== true,
      };
    });
    if (safeChannels.some((ch) => ch.parent && !seen.has(ch.parent))) throw Error(t('Konu kanalı bulunamadı.'));
    const own = JSON.parse(this.storage.getItem('turkcord.v1.profile'))?.peerId;
    if (!uuid.test(own)) throw Error(t('Yerel profil kimliği yok.'));
    const spaceId = space.id;
    this.change((s) => {
      if (revision <= (s.membershipVersions?.[spaceId] || 0)) return;
      const existing = s.serverInfo[spaceId];
      if (!Object.hasOwn(s.joinRequests || {}, code) && !existing?.joinedByGrant)
        throw Error(t('Bekleyen davet bulunamadı.'));
      if (existing && !existing.joinedByGrant) throw Error(t('Alan kimliği yerel bir alanla çakışıyor.'));
      const room = existing || { members: ['me'], roles: [], assignments: {} };
      Object.assign(room, {
        joinedByGrant: true,
        title: space.name.trim(),
        owner: space.owner === own ? 'me' : space.owner,
        channels: safeChannels,
      });
      s.serverInfo[spaceId] = room;
      (s.membershipVersions ??= {})[spaceId] = revision;
      if (s.joinRequests) delete s.joinRequests[code];
    });
    // The rail derives joined spaces from this same committed record.
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('servers-change'));
    return spaceId;
  }
  revokeMembershipGrant(spaceId, revision) {
    if (!uuid.test(spaceId) || !Number.isSafeInteger(revision) || revision < 1)
      throw Error(t('Geçersiz üyelik sürümü.'));
    this.change((s) => {
      if (revision <= (s.membershipVersions?.[spaceId] || 0)) return;
      if (s.serverInfo[spaceId] && !s.serverInfo[spaceId].joinedByGrant)
        throw Error(t('Yerel alan üyeliği çakışıyor.'));
      delete s.serverInfo[spaceId];
      (s.membershipVersions ??= {})[spaceId] = revision;
    });
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('servers-change'));
  }
  applyGroupGrant({ id: groupId, name = '', members, revision }) {
    if (
      !uuid.test(groupId) ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      typeof name !== 'string' ||
      name.length > 80 ||
      !Array.isArray(members) ||
      members.length > 100 ||
      members.some((p) => !uuid.test(p))
    )
      throw Error(t('Geçersiz grup üyeliği.'));
    const own = JSON.parse(this.storage.getItem('turkcord.v1.profile'))?.peerId;
    this.change((s) => {
      if (revision <= (s.groupVersions?.[groupId] || 0)) return;
      const group = s.conversations.find((c) => c.id === groupId);
      if (!members.includes(own)) {
        if (group) group.archived = true;
      } else {
        const people = [...new Set(members)].filter((id) => id !== own).sort();
        if (!people.length || people.some((p) => !Object.hasOwn(s.people, p)))
          throw Error(t('Grup üyelerinin kimlikleri doğrulanmalı.'));
        const detail = { id: groupId, name: name.trim(), people, group: true, archived: false };
        if (group) Object.assign(group, detail);
        else s.conversations.unshift(detail);
      }
      (s.groupVersions ??= {})[groupId] = revision;
    });
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('social-change'));
    return groupId;
  }
  confirmDispatched(username, peerId) {
    // Called after the real service accepts dispatch, before processing its remote response.
    this.change((s) => {
      const handle = username.trim().toLowerCase(),
        request = s.addressRequests[handle],
        peer = s.people[peerId];
      if (!request || peer?.username !== handle || peer.peerId !== peerId || s.relations[peerId] !== 'none')
        throw Error(t('Bu istek doğrulanmış kişiyle eşleşmiyor.'));
      s.relations[peerId] = 'outgoing';
      (s.requestNotes ??= {})[peerId] = request.note;
      delete s.addressRequests[handle];
    });
  }
  change(fn) {
    const state = this.stored();
    const result = fn(state);
    this.storage.setItem(socialKey, JSON.stringify(state));
    return result;
  }
  request(username, note = '', self = '') {
    const key = username.trim().toLowerCase();
    if (!/^[a-z0-9._]{2,32}$/.test(key) || key.includes('..') || Object.hasOwn(Object.prototype, key))
      throw Error(t('2–32 karakter kullan. Harf, sayı, nokta ve alt çizgi girebilirsin.'));
    if (key === self.toLowerCase() || key === 'me') throw Error(t('Kendine istek gönderemezsin.'));
    const result = this.change((s) => {
      const peer = Object.values(s.people).find((p) => p.username?.toLowerCase() === key || p.id === key);
      const relation = peer && s.relations[peer.id];
      if (relation === 'friend') throw Error(t('Zaten arkadaşsınız.'));
      if (relation === 'outgoing' || Object.hasOwn(s.addressRequests, key))
        throw Error(t('Bu kullanıcı için bekleyen bir istek var.'));
      if (relation === 'incoming') throw Error(t('Bu kullanıcının isteği Bekleyen sekmesinde.'));
      if (relation === 'blocked') throw Error(t('Önce bu kullanıcının engelini kaldır.'));
      s.addressRequests[key] = { id: id(), username: key, note: note.slice(0, 120), at: Date.now() };
      return key;
    });
    signalOutbox();
    return result;
  }
  cancelAddress(username) {
    this.change((s) => {
      const q = s.addressRequests[username];
      if (q?.dispatched) queueControl(s, { type: 'friend.cancel', target: q.id });
      delete s.addressRequests[username];
    });
    signalOutbox();
  }
  relation(person, relation) {
    this.change((s) => {
      if (!Object.hasOwn(s.people, person)) throw Error(t('Kullanıcı bulunamadı.'));
      if (
        !['none', 'friend', 'blocked'].includes(relation) ||
        (relation === 'friend' && s.relations[person] !== 'incoming')
      )
        throw Error(t('Bu ilişki değişikliği uygulanamaz.'));
      s.relations[person] = relation;
      if (s.people[person]?.peerId) queueControl(s, { type: 'friend.set', person, relation });
    });
    signalOutbox();
  }
  conversation(members, name = '') {
    const people = [...new Set(members)].sort();
    const result = this.change((s) => {
      if (!people.length || people.some((p) => !Object.hasOwn(s.people, p) || s.relations[p] === 'blocked'))
        throw Error(t('Geçerli üyeler seç.'));
      if (people.length === 1 && s.people[people[0]].endpoint && s.relations[people[0]] !== 'friend')
        throw Error(t('Önce arkadaşlık isteği onaylanmalı.'));
      const current =
        people.length === 1 &&
        s.conversations.find(
          (c) => !c.archived && !c.group && c.people.length === 1 && c.people[0] === people[0]
        );
      if (current) {
        delete current.hidden;
        return current.id;
      }
      const cid =
        people.length === 1
          ? s.people[people[0]].networkScope?.slice(3) || directId(this.storage, s, people[0])
          : id();
      const conversation = { id: cid, people, name: name.trim(), group: people.length > 1 };
      s.conversations.unshift(conversation);
      if (people.length > 1 && people.every((peer) => s.people[peer].peerId))
        queueControl(s, { type: 'group.create', groupId: cid, name: conversation.name, members: people });
      return conversation.id;
    });
    signalOutbox();
    return result;
  }
  send(key, body, { preserveDraft = false } = {}) {
    if (!body.text?.trim() && !body.sticker && !body.attachment && !body.animation) throw Error(t('Mesaj boş.'));
    const check = (s) => {
      if (!scopeExists(s, key)) throw Error(t('Sohbet bulunamadı.'));
      if (key.startsWith('server/')) {
        const [, space, channel] = key.split('/');
        if (!serverCan(s.serverInfo[space], 'me', 'send', channel))
          throw Error(t('Bu kanala mesaj gönderme iznin yok.'));
      }
      if (key.startsWith('dm/')) {
        const conv = s.conversations.find((c) => key === 'dm/' + c.id);
        if (!canSendConversation(s, conv)) throw Error(t('Bu sohbette mesaj gönderilemez.'));
      }
    };
    if (this.history) {
      const s = this.stored();
      check(s);
      const msgId = this.history.run('write', key, 'create', null, {
        ...body,
        text: body.text?.trim() || '',
      });
      this.publish(key);
      if (!preserveDraft && Object.hasOwn(s.drafts, key))
        this.change((s) => {
          delete s.drafts[key];
        });
      return msgId;
    }
    return this.change((s) => {
      check(s);
      const msg = {
        ...body,
        text: body.text?.trim() || '',
        id: id(),
        author: 'me',
        at: Date.now(),
        reactions: {},
      };
      (s.messages[key] ??= []).push(msg);
      if (!preserveDraft) delete s.drafts[key];
      return msg.id;
    });
  }
  messageAction(key, msgId, action, value) {
    const s = this.stored(),
      legacy = s.messages[key]?.some((m) => m.id === msgId);
    if (!canActOnMessage(s, key, action)) throw Error(t('Bu sohbette bu işleme izin verilmiyor.'));
    if (this.history && !legacy) {
      if (!scopeExists(s, key)) throw Error(t('Sohbet bulunamadı.'));
      const m = this.history.run('message', key, msgId);
      if (!m) throw Error(t('Mesaj bulunamadı.'));
      const payload = {
        edit: { text: value?.trim() },
        pin: { enabled: !m.pinned },
        react: { emoji: value, enabled: !(m.ownReactions || Object.keys(m.reactions || {})).includes(value) },
        delete: {},
        thread: { thread: value },
      }[action];
      if (payload) {
        this.history.run('write', key, action, msgId, payload);
        this.publish(key);
      }
      return;
    }
    this.change((s) => {
      const list = s.messages[key] || [];
      const m = list.find((m) => m.id === msgId);
      if (!m) throw Error(t('Mesaj bulunamadı.'));
      if (action === 'react') {
        m.reactions ??= {};
        if (m.reactions[value]) delete m.reactions[value];
        else m.reactions[value] = 1;
      }
      if (action === 'pin') m.pinned = !m.pinned;
      if (action === 'edit' && m.author === 'me' && value.trim()) {
        m.text = value.trim();
        m.edited = true;
      }
      if (action === 'thread') m.thread = value;
      if (action === 'delete' && m.author === 'me')
        s.messages[key] = list.filter((item) => item.id !== msgId);
    });
  }

  receive(event) {
    if (
      !['friend.request', 'friend.accept', 'message.created', 'channel.message', 'call.incoming'].includes(
        event.type
      )
    )
      throw Error(t('Bilinmeyen yerel olay.'));
    if (typeof event.id !== 'string' || !event.id || event.id.length > 120)
      throw Error(t('Geçersiz olay kimliği.'));
    const outcome = this.change((s) => {
      s.processedEvents ??= [];
      if (s.processedEvents.includes(event.id)) return 'duplicate';
      const person = event.person;
      if (!Object.hasOwn(s.people, person)) throw Error(t('Kullanıcı bulunamadı.'));
      const relation = s.relations[person],
        prefs = getPreferences(this.storage);
      const context = {
        blocked: relation === 'blocked',
        friend: relation === 'friend',
        mutual: Boolean(s.people[person].mutual),
        sharedServer: Object.values(s.serverInfo).some((server) => server.members.includes(person)),
      };
      let result = 'ignored';
      const addDM = (text, author) => {
        let c = s.conversations.find(
          (c) => !c.archived && !c.group && c.people.length === 1 && c.people[0] === person
        );
        if (!c) {
          const cid = directId(this.storage, s, person);
          c = { id: cid, people: [person], name: '' };
          s.conversations.unshift(c);
        }
        if (text?.trim()) {
          delete c.hidden;
          (s.messages['dm/' + c.id] ??= []).push({
            id: id(),
            author,
            text: text.trim(),
            at: Date.now(),
            reactions: {},
          });
        }
      };
      if (event.type === 'call.incoming') {
        result = relation === 'friend' ? 'ringing' : 'blocked';
        if (result === 'ringing')
          (s.callHistory ??= []).unshift({
            id: event.id,
            person,
            time: Date.now(),
            video: Boolean(event.video),
            status: 'missed',
          });
      } else if (event.type === 'channel.message') {
        const room = s.serverInfo[event.serverId];
        if (typeof event.text !== 'string' || !event.text.trim()) throw Error(t('Mesaj boş.'));
        const key = 'server/' + event.serverId + '/' + event.channelId;
        const ch = room?.channels.find((c) => c.id === event.channelId);
        const previous = (s.messages[key] || []).findLast((m) => m.author === person);
        const cooling = previous && Date.now() - previous.at < 1000 * (ch?.slowMode || 0);
        if (
          serverCan(room, person, 'send', event.channelId) &&
          !autoModMatch(room, event.text, person) &&
          !cooling
        ) {
          (s.messages[key] ??= []).push({
            id: id(),
            author: person,
            text: event.text.trim(),
            at: Date.now(),
            reactions: {},
          });
          result = 'posted';
        } else result = 'blocked';
      } else if (
        event.type === 'friend.request' &&
        relation === 'none' &&
        allowFriendRequest(context, prefs)
      ) {
        s.relations[person] = 'incoming';
        result = 'pending';
      } else if (event.type === 'friend.accept' && relation === 'outgoing') {
        s.relations[person] = 'friend';
        addDM(s.requestNotes?.[person], 'me');
        result = 'friend';
      } else if (event.type === 'message.created') {
        if (typeof event.text !== 'string' || !event.text.trim()) throw Error(t('Mesaj boş.'));
        const sharedServer = Object.values(s.serverInfo).some(
          (room) => room.members.includes(person) && room.allowMemberDM !== false
        );
        result = incomingRoute({ ...context, sharedServer }, prefs);
        if (result === 'requests' && s.acceptedDMs?.[person]) result = 'inbox';
        if (result === 'inbox') addDM(event.text, person);
        if (result === 'requests')
          (s.messageRequests ??= []).push({ id: event.id, person, text: event.text, at: Date.now() });
      }
      s.processedEvents.push(event.id);
      return result;
    });
    if (typeof window !== 'undefined')
      window.dispatchEvent(new CustomEvent('social-incoming', { detail: { event, result: outcome } }));
    return outcome;
  }
  resolveRequest(person, allow) {
    this.change((s) => {
      const requests = (s.messageRequests || []).filter((q) => q.person === person);
      if (allow && requests.length && s.relations[person] !== 'blocked') {
        let c = s.conversations.find(
          (c) => !c.archived && !c.group && c.people.length === 1 && c.people[0] === person
        );
        if (!c) {
          const cid = directId(this.storage, s, person);
          c = { id: cid, people: [person], name: '' };
          s.conversations.unshift(c);
        }
        delete c.hidden;
        const list = (s.messages['dm/' + c.id] ??= []);
        for (const q of requests)
          list.push({ id: id(), author: person, text: q.text, at: q.at, reactions: {} });
        (s.acceptedDMs ??= {})[person] = true;
      }
      s.messageRequests = (s.messageRequests || []).filter((q) => q.person !== person);
    });
  }

  server(id) {
    const records = JSON.parse(this.storage.getItem('turkcord.v1.servers') || '[]');
    const record = records.find((item) => item.id === id);
    const room = this.change(
      (s) =>
        (s.serverInfo[id] ??= record?.templateId
          ? roomFromTemplate(record.templateId, record.audience)
          : { channels: defaultChannels(), members: [], roles: [], assignments: {} })
    );
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('rendezvous-spaces'));
    return room;
  }
  channel(serverId, name, type, parent = '', categoryId = '') {
    if (!name.trim()) throw Error(t('Bir kanal adı gir.'));
    const channel = this.change((s) => {
      const channel = { id: id(), name: name.trim(), type, parent, categoryId };
      const room = s.serverInfo[serverId],
        group = categoriesOf(room).find((g) => g.id === categoryOf(channel));
      if (group && !parent) inheritCategory(channel, group);
      room.channels.push(channel);
      return channel.id;
    });
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('rendezvous-spaces'));
    return channel;
  }
}

function openBlobs() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('turkcord-attachments', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function saveLocalFile(file) {
  validateAttachmentFile(file);
  const digest = await fileDigest(file);
  const key = id(), api = desktopVault();
  const descriptor = { key, name: file.name, type: file.type, size: file.size, digest };
  if (api) {
    await writeVaultFile(api,key,file,digest);
    return descriptor;
  }
  const db = await openBlobs();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put(file, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
  return descriptor;
}
async function loadLocalFile(key) {
  const api = desktopVault();
  if (api) return readVaultFile(api,key);
  const db = await openBlobs();
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction('files').objectStore('files').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function removeLocalFile(key) {
  const api = desktopVault();
  if (api) return api.attachment('remove', key);
  const db = await openBlobs();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').delete(key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export const localAttachments = Object.freeze({
  save: saveLocalFile,
  load: loadLocalFile,
  remove: removeLocalFile,
});
let installedSocial,
  installedAttachments = localAttachments;

export function installSocialProviders({ social, attachments = localAttachments }) {
  const methods = [
    'read',
    'page',
    'message',
    'change',
    'request',
    'cancelAddress',
    'relation',
    'conversation',
    'send',
    'messageAction',
    'server',
    'channel',
    'receive',
    'resolveRequest',
  ];
  if (methods.some((method) => typeof social?.[method] !== 'function'))
    throw new TypeError('Incomplete social service');
  if (
    typeof attachments?.save !== 'function' ||
    typeof attachments?.load !== 'function' ||
    typeof attachments?.remove !== 'function'
  )
    throw new TypeError('Incomplete attachment service');
  installedSocial = social;
  installedAttachments = attachments;
}
export function getSocialService() {
  return (installedSocial ??= new LocalSocialService(localStorage));
}
export async function saveAttachment(file) {
  return installedAttachments.save(file);
}
export async function loadAttachment(key) {
  return installedAttachments.load(key);
}

export async function removeAttachment(key) {
  return installedAttachments.remove(key);
}
export function getAttachmentService() {
  return installedAttachments;
}
export function attachmentInUse(state, key) {
  return (
    Object.values(state.messages).some((list) => list.some((m) => m.attachment?.key === key)) ||
    Object.values(state.serverInfo).some((room) =>
      Object.values(room.assets || {}).some((list) => list.some((asset) => asset.attachment?.key === key))
    )
  );
}
