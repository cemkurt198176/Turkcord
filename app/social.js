// Renders home, DM and space views from the social service. Keep transient
// UI state here and route persisted mutations through the service or peer layer.

import {
  peerState,
  runPeer,
  requestPeerFriend,
  relation as networkRelation,
  makeGroup,
  publishSpace,
  setRoomChoice,
} from './embedded-peers.js';
import { copyFriendCode, invitations } from './peer-settings.js';
import { confirmAction } from './action-feedback.js';
import { notify } from './ui.js';
import { isFriendLink, isSpaceLink, SPACE_LINK_PREFIX, spaceIdentity } from './peer-links.mjs';
import { exactUsernameMatch, normalizeFriendQuery } from './friend-lookup.mjs';
import { mountGifPlayback } from './gif-playback.js';
import { createThreadPanel } from './thread-panel.js';
import { categoryOf, categoriesOf, updateCategory } from './space-categories.js';
import { spaceCommands, canManageSpace, visibleChannels, markSpacesRead } from './space-commands.js';
import { memberRoles, assignRole, recordAudit, moderateMember } from './server-policy.js';
import { sharePersonalInvite } from './space-invite.js';

import {
  canActOnMessage,
  canSendConversation,
  getSocialService,
  saveAttachment,
  loadAttachment,
  removeAttachment,
  attachmentInUse,
} from './social-service.mjs';
import { avatar, icon, reactionArt, reactionGlyphs, statuses, sticker, x } from './social-icons.js';
import { getProfile, listServers, read, write } from './state.js';

import { createLocalInvite, profileForServer, serverCan } from './server-policy.js';
import { getPreferences, savePreferences } from './settings-store.js';
import { hasDirectoryAdapter } from './rendezvous.js';
import { isImageAttachment, imagePolicy, imageRevealKey } from './incoming-images.js';
import { addAttachmentFiles, attachmentSizeLabel, AUTO_PREVIEW_BYTES } from './attachment-limits.mjs';
import {
  attachmentPreviewType,
  automaticAttachmentPreview,
  createAttachmentPreview,
  downloadAttachmentBlob,
} from './attachment-preview.js';
import { cachedAttachment } from './attachment-channel.js';
import { voiceParticipants } from './peer-runtime.js';
const date = new Intl.DateTimeFormat('tr-TR', { year: 'numeric', month: 'long', day: 'numeric' });
import {
  messageAddress,
  parseMessageAddress,
  messageTime,
  navigateMenu,
  spoilerPreview,
  ignoredPerson,
  muted,
  muteExpiry,
  muteDurations,
  notificationModes,
  forwardText,
  forwardedContent,
  splitChatFormatting,
} from './chat-interactions.js';
const tabNames = {
  online: 'Çevrim içi',
  all: 'Tümü',
  pending: 'Bekleyen',
  blocked: 'Engellenenler',
  add: 'Arkadaş Ekle',
};
const channelIcons = {
  text: 'hash',
  announcement: 'announcement',
  voice: 'voice',
  video: 'camera',
  stage: 'stage',
  forum: 'forum',
  thread: 'thread',
};
const click = (action, attrs = '') => `data-social="${action}" ${attrs}`;
const keyAttr = (value) => `data-key="${x(value)}"`;
const ib = (action, label, glyph, attrs = '') =>
  `<button type="button" class="sh-ib" title="${x(label)}" aria-label="${x(label)}" ${click(action, attrs)}>${icon(glyph)}</button>`;
const btn = (action, label, attrs = '', cls = '') =>
  `<button type="button" class="sh-button ${cls}" ${click(action, attrs)}>${label}</button>`;
const textLines = (text) =>
  String(text || '')
    .split(
      /((?:https?:\/\/|turkcord:\/\/message\/)[^\s<>"']+|tc:\/\/f\/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])|tc:\/\/s\/[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])|\bT[CS]-[0-9A-HJKMNP-TV-Z]{6}-[0-9A-HJKMNP-TV-Z]{6}\b|@[\w.ığüşöç]+)/giu
    )
    .map((part) =>
      parseMessageAddress(part)
        ? btn('go-to-message', 'Mesaja git', keyAttr(part), 'sh-link')
        : /^https?:\/\//i.test(part)
          ? `<button type="button" class="sh-link" ${click('link', keyAttr(part))}>${x(part)}</button>`
          : isFriendLink(part) || isSpaceLink(part)
            ? btn(
                'compact-peer-link',
                isFriendLink(part) ? 'Arkadaş Ekle' : 'Sunucuya Katıl',
                keyAttr(part),
                'sh-inline-invite sh-primary'
              )
            : part.startsWith('@')
              ? `<span class="sh-mention">${x(part)}</span>`
              : x(part).replace(/\n/g, '<br>')
    )
    .join('');

const pendingRequest = (dm) => ['incoming', 'outgoing'].includes(dm?.friendRequest?.state);
function directInviteLink(message) {
  const link = message?.text?.trim();
  if (typeof link !== 'string' || !link.startsWith(SPACE_LINK_PREFIX)) return null;
  try {
    return { id: spaceIdentity(link), link };
  } catch {
    return null;
  }
}

const fetchPeerFile = async (scope, id, attachment, onProgress) =>
  (await import('./peer-runtime.js')).downloadPeerAttachment(scope, id, attachment, onProgress);
export function mountSocial({
  sidebar,
  header,
  content,
  route,
  navigate,
  openSettings,
  openCall,
  callState,
  service = getSocialService(),
  fetchFile = fetchPeerFile,
}) {
  const events = new AbortController(),
    previewNodes = new Map(),
    transfers = new Map(),
    transferErrors = new Map();
  const serverId = route.serverId,
    home = route.type !== 'server' || !listServers().some((server) => server.id === serverId);
  if (!home && !service.read().serverInfo[serverId]) service.server(serverId);
  const gifs = mountGifPlayback(events.signal);
  let tab = Object.hasOwn(tabNames, route.tab) ? route.tab : 'add',
    replyId = '',
    popup = null,
    menu = null,
    search = '',
    aside = '',
    relationSearch = '',
    flash = '',
    pendingFiles = [],
    sending = false,
    sendProgress = '';
  let requestQuery = '',
    requestBusy = false,
    foundFriends = [];
  let closed = false,
    drawId = 0,
    timeFormat,
    menuOrigin;
  const pageCursors = [null],
    revealedSpoilers = new Set(),
    revealedIgnored = new Set(),
    revealed = new Set(),
    remotePreviews = new Map();
  let visibleRows = [];
  let memberVisible = localStorage.getItem('signalhouse.members.visible') !== 'false';
  const self = (s) => {
    const p = profileForServer(getProfile(), home ? undefined : (s || service.read()).serverInfo[serverId]);
    return {
      ...p,
      id: 'me',
      name: p.displayName || p.name || 'Ben',
      status: p.status || 'online',
      bio: p.about || p.bio || '',
      color: p.color || '#688780',
    };
  };
  const getPerson = (s, id) =>
    id === 'me' ? self(s) : s.people[id] || { id, name: id || 'Bilinmeyen kişi', status: 'offline' };
  const serverName = () => listServers().find((a) => a.id === serverId)?.name || 'Sunucu';
  const convName = (s, c) => c.name || c.people.map((id) => getPerson(s, id).name).join(', ');
  const info = (s) => s.serverInfo[serverId];
  const channel = (s) => {
    const channels = visibleChannels(info(s));
    return (
      channels.find((c) => c.id === route.channelId) ||
      channels.find((c) => ['text', 'announcement', 'forum', 'thread'].includes(c.type)) ||
      channels[0]
    );
  };
  const conversation = (s) => s.conversations.find((c) => c.id === route.conversationId);
  const scope = (s) =>
    home ? 'dm/' + (conversation(s)?.id || '') : 'server/' + serverId + '/' + (channel(s)?.id || '');
  const navChannel = (id) => navigate({ type: 'server', serverId, channelId: id });
  let splitId = route.threadId || '',
    threadPanel = null;
  function closeThread(clearSelection = true) {
    if (clearSelection) delete route.threadId;
    splitId = '';
    threadPanel?.dispose();
    threadPanel?.element.remove();
    threadPanel = null;
    content.classList.remove('sh-split-active');
  }
  function chooseChannel(id) {
    const s = service.read(),
      ch = visibleChannels(info(s)).find((c) => c.id === id);
    if (!ch) return;
    if (ch.type !== 'thread' || !ch.parent || !getPreferences().splitThreads) {
      navChannel(id);
      return;
    }
    if (channel(s)?.id !== ch.parent || route.call) {
      navigate({ type: 'server', serverId, channelId: ch.parent, threadId: id });
      return;
    }
    dismissPopup();
    closeThread();
    splitId = id;
    route.threadId = id;
    aside = '';
    render();
    threadPanel?.focus();
  }
  function updateThreadPanel(s) {
    if (!splitId) return;
    const ch = info(s)?.channels.find((c) => c.id === splitId);
    if (!ch || ch.parent !== channel(s)?.id || !serverCan(info(s), 'me', 'view', ch.id)) {
      closeThread();
      return;
    }
    threadPanel ??= createThreadPanel({
      serverId,
      threadId: ch.id,
      service,
      getPerson,
      formatted,
      fetchFile,
      gifs,
      ensureScope: async (key) => {
        if (peerState() && !peerState().rooms.some((r) => r.local === key)) await publishSpace(serverId);
      },
      expand: () => navChannel(ch.id),
      close: () => {
        closeThread();
        content.querySelector('[name=body]')?.focus();
      },
    });
    content.classList.add('sh-split-active');
    content.append(threadPanel.element);
    threadPanel.refresh(s);
  }
  const navDM = (id) => navigate({ type: 'home', conversationId: id });
  async function openFriendRequest(code, recipientLabel = '') {
    const previous = peerState()?.contacts || [];
    const chat = await requestPeerFriend(code, '', recipientLabel);
    if (closed) return;
    requestQuery = '';
    foundFriends = [];
    flash = '';
    if (chat) navDM(chat);
    else navigate({ type: 'home', tab: 'pending' });
    const existing = chat && previous.find((c) => c.scope === 'dm/' + chat)?.state;
    if (existing === 'friend' || existing === 'outgoing') return;
    notify(
      existing === 'incoming'
        ? 'İstek kabul edildi. Artık arkadaşsınız.'
        : 'Arkadaşlık isteğin gönderim sırasına alındı.'
    );
    confirmAction(document.querySelector('#notice'));
  }
  async function selectDirectoryPerson(person) {
    const related = peerState()?.contacts.find((contact) => contact.id === person.id);
    if (related && ['friend', 'outgoing'].includes(related.state) && related.scope) {
      navDM(related.scope.slice(3));
      return;
    }
    await openFriendRequest('turkcord:friend:' + person.id, person.name || person.username);
  }
  const on = (el, type, fn) => el.addEventListener(type, fn, { signal: events.signal });
  function dismissMenu() {
    menu?.remove();
    menu = null;
  }
  function dismissPopup() {
    if (!popup) return;
    const p = popup;
    popup = null;
    p.remove();
  }
  function modal(title, body, wide = false) {
    dismissMenu();
    dismissPopup();
    popup = document.createElement('div');
    popup.className = 'sh-social-dialog';
    popup.innerHTML = `<section role="dialog" aria-modal="true" aria-label="${x(title)}" class="${wide ? 'wide' : ''}"><header><h2>${x(title)}</h2>${ib('dismiss', 'Kapat', 'close')}</header>${body}</section>`;
    document.body.append(popup);
    gifs.bindBuiltins(popup);
    popup.addEventListener('click', (e) => {
      if (e.target === popup) dismissPopup();
      else handle(e);
    });
    popup.addEventListener('submit', submit);
    popup.querySelector('input:not([type=checkbox]),textarea,button')?.focus();
    return popup;
  }
  function context(items, left, top) {
    dismissMenu();
    menu = document.createElement('div');
    menu.className = 'sh-social-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = items;
    document.body.append(menu);
    menu.style.left = Math.max(4, Math.min(left, innerWidth - menu.offsetWidth - 5)) + 'px';
    menu.style.top = Math.max(4, Math.min(top, innerHeight - menu.offsetHeight - 5)) + 'px';
    menu.addEventListener('click', handle);
    menu.addEventListener('keydown', (e) => navigateMenu(e, menu));
    menuOrigin = document.activeElement;
    menu.querySelector('button')?.focus();
  }
  const actionItem = (a, label, data = '', cls = '') =>
    `<button class="${cls}" role="menuitem" ${click(a, data)}>${label}</button>`;
  const menuDivider = '<div role="separator"></div>';
  const voiceTypes = new Set(['voice', 'video', 'stage']);
  const localCallScope = () =>
    callState?.active
      ? callState.info.serverId
        ? 'server/' + callState.info.serverId + '/' + callState.info.id
        : 'dm/' + callState.info.id
      : null;
  const voiceGlyph = (name, title) =>
    `<span class="sg-icon sh-voice-state" style="--icon:url('icons/${name}.svg');--size:14px" title="${x(title)}" aria-label="${x(title)}"></span>`;
  function channelVoiceMembers(s, key) {
    const peers = voiceParticipants(key);
    if (localCallScope() === key)
      peers.unshift({
        id: 'me',
        name: self(s).name,
        self: true,
        connected: true,
        muted: callState.muted || callState.deaf || !callState.mic,
        deaf: callState.deaf,
        camera: Boolean(callState.camera),
        screen: Boolean(callState.shared),
      });
    return peers;
  }
  function voiceMemberRow(s, key, peer) {
    const person = peer.self ? self(s) : s.people[peer.id] || { id: peer.id, name: peer.name };
    const connecting = !peer.connected && localCallScope() === key;
    const tools =
      (peer.muted ? voiceGlyph('mic-off', 'Mikrofon kapalı') : '') +
      (peer.deaf ? voiceGlyph('headphone-off', 'Sağırlaştırılmış') : '') +
      (peer.camera ? voiceGlyph('video', 'Kamera açık') : '') +
      (peer.screen ? voiceGlyph('monitor-up', 'Ekran paylaşıyor') : '');
    return `<button class="sh-call-member" ${click('profile', keyAttr(peer.id))} data-call-scope="${x(key)}" data-call-connected="${Boolean(peer.connected)}" data-call-muted="${Boolean(peer.muted)}" data-call-deaf="${Boolean(peer.deaf)}" data-call-camera="${Boolean(peer.camera)}" data-call-screen="${Boolean(peer.screen)}" title="${x(person.name)}">${avatar(person, 24, false)}<span class="sh-call-member-name">${x(person.name)}${connecting ? '<small>Bağlanıyor…</small>' : ''}</span><span class="sh-call-member-icons">${tools}</span></button>`;
  }

  function channelGroups(s) {
    const server = info(s),
      channels = visibleChannels(server),
      selectedChannel = channel(s),
      groups = categoriesOf(server);
    return groups
      .filter((group) => canManageSpace(server) || channels.some((c) => categoryOf(c) === group.id))
      .map((group) => {
        const key = group.storageKey || group.id;
        const collapsed = localStorage.getItem('signalhouse.collapsed.' + serverId + key) === 'true';
        return (
          `<div class="sh-channel-heading" data-category="${x(group.id)}"><button ${click('collapse', keyAttr(key))}>${x(group.name)} ${icon(collapsed ? 'right' : 'down', 13)}</button>${canManageSpace(server) ? ib('new-channel', 'Kanal Oluştur', 'plus', keyAttr(group.id === 'voice' ? 'voice' : 'text') + ` data-category="${x(group.id)}"`) : ''}</div>` +
          (collapsed
            ? ''
            : channels
                .filter((c) => categoryOf(c) === group.id)
                .map((c) => {
                  const selected = selectedChannel?.id === c.id,
                    key = 'server/' + serverId + '/' + c.id,
                    connected = localCallScope() === key;
                  const participants = voiceTypes.has(c.type) ? channelVoiceMembers(s, key) : [];
                  return `<div class="sh-channel-wrap ${selected ? 'is-active' : ''}"><button class="sh-channel ${muted(server.mutedChannels?.[c.id]) ? 'is-muted' : ''} ${selected ? 'selected' : ''} ${c.parent ? 'is-thread' : ''}" ${click('channel', keyAttr(c.id))}>${icon(channelIcons[c.type])}<span>${x(c.name)}</span>${connected ? '<small class="sh-connected">●</small>' : ''}</button><div class="sh-channel-tools">${canManageSpace(server) ? ib('invite', 'Davet Et', 'userplus', keyAttr(c.id)) + ib('channel-settings', 'Kanalı Düzenle', 'settings', keyAttr(c.id)) : ''}</div></div>${participants.map((peer) => voiceMemberRow(s, key, peer)).join('')}`;
                })
                .join(''))
        );
      })
      .join('');
  }

  function side(s) {
    if (home)
      return `<div class="sh-side-head">${btn('quick', 'Sohbet bul ya da başlat', '', 'sh-find')}</div><div class="sh-side-scroll">
      <button class="sh-nav ${!conversation(s) ? 'selected' : ''}" ${click('friends')}>${icon('friends')}Arkadaşlar</button>
      <div class="sh-side-label">Direkt Mesajlar ${ib('group', 'Direkt Mesaj Oluştur', 'plus')}</div>
      ${s.conversations
        .filter((c) => !c.hidden)
        .map(
          (c) =>
            `<button class="sh-dm ${c.id === route.conversationId ? 'selected' : ''} ${muted(c.muted) ? 'is-muted' : ''}" ${click('dm', keyAttr(c.id))}>${c.archived ? icon('book', 32) : avatar(getPerson(s, c.people[0]), 36, c.people.length === 1)}<span>${x(convName(s, c))}${pendingRequest(c) ? '<small>Arkadaşlık isteği</small>' : c.people.length > 1 ? `<small>${c.people.length + 1} Üye</small>` : ''}</span></button>`
        )
        .join('')}</div>`;
    return `<div class="sh-side-head sh-server-head">${btn('server-menu', `${x(serverName())}${icon('down', 16)}`, '', 'sh-server-name')}${canManageSpace(info(s)) ? ib('invite', 'Davet Et', 'userplus') : ''}</div><div class="sh-side-scroll">
      <button class="sh-nav" ${click('events')}>${icon('event')}Etkinlikler</button><hr>
      ${channelGroups(s)}</div>`;
  }
  function top(s) {
    const c = channel(s),
      dm = conversation(s);
    if (home && !dm)
      return `<div class="sh-header sh-friends-header"><button type="button" class="sh-friends-home" aria-label="Arkadaşlar" ${click('friends')}>${icon('friends')}Arkadaşlar</button><i></i>${['online', 'all', 'pending', ...(tab === 'blocked' ? ['blocked'] : []), 'add'].map((t) => `<button class="sh-tab ${t === tab ? 'active' : ''} ${t === 'add' ? 'accent' : ''}" ${click('tab', keyAttr(t))}>${tabNames[t]}</button>`).join('')}<span class="sh-grow"></span>${ib('friends-menu', 'Diğer arkadaş işlemleri', 'more')}${ib('group', 'Yeni Grup Mesajı', 'userplus')}</div>`;
    if (home && pendingRequest(dm))
      return `<div class="sh-header"><strong>${icon('friends')}${x(convName(s, dm))}</strong><small>Arkadaşlık isteği</small><span class="sh-grow"></span>${ib('profile', 'Profili Görüntüle', 'friends', keyAttr(dm.people[0]))}</div>`;
    return `<div class="sh-header"><strong>${icon(home ? 'chat' : channelIcons[c?.type] || 'hash')}${x(home ? convName(s, dm) : c?.name || 'Kanallar')}</strong>${!home && c?.topic ? `<small class="sh-topic">${x(c.topic)}</small>` : ''}<span class="sh-grow"></span>
      ${home ? (canSendConversation(s, dm) ? ib('call', 'Sesli Arama Başlat', 'call') + ib('video', 'Görüntülü Arama Başlat', 'camera') : '') : ib('threads', 'Konular', 'thread') + ib('notify', 'Bildirim Ayarları', 'bell')}${ib('pins', 'Sabitlenen Mesajlar', 'pin')}${ib('members', home ? 'Üyeleri Göster' : 'Üye Listesini Göster', 'friends')}
      <button class="sh-search-open" ${click('search')}>${home ? 'Ara' : 'Sunucuda ara'} ${icon('search', 16)}</button></div>`;
  }
  function activity(s, peers = Object.values(s.people).filter((p) => s.relations[p.id] === 'friend')) {
    const active = peers.filter((p) => p?.activity?.name && p.status && p.status !== 'offline');
    return (
      active
        .map(
          (p) =>
            `<button class="sh-activity-card" ${click('profile', keyAttr(p.id))}><span>${avatar(p, 34)}<span><b>${x(p.name)}</b><small>${x(p.activity.name)}</small></span></span></button>`
        )
        .join('') || '<p class="sh-muted">Şu anda gösterilecek etkinlik yok.</p>'
    );
  }
  function showSpaces() {
    const requests = Object.values(service.read().joinRequests || {}),
      previous = invitations(true);
    const status = peerState(),
      answers = new Map();
    for (const r of status?.rooms || [])
      if (r.owner === status.id)
        for (const reply of r.responses || []) {
          if (reply.state !== 'joined')
            answers.set(r.id + reply.peer, {
              title: r.title,
              name: status.people.find((p) => p.id === reply.peer)?.name || reply.peer.slice(0, 12),
              state: reply.state,
            });
        }
    modal(
      'Alanlarım',
      `<div class="sh-quick-list">${
        listServers()
          .map((server) => btn('open-server', icon('compass') + ' ' + x(server.name), keyAttr(server.id)))
          .join('') || '<p>Bu cihazda henüz alan yok.</p>'
      }</div>
      ${previous.length ? '<h3>Önceki davetler</h3>' + previous.map((r) => `<div class="sh-editor-actions">${x(r.title)} ${btn('rejoin-peer-room', 'Yeniden Katıl', keyAttr(r.id))}</div>`).join('') : ''}
      ${[...answers.values()].map((reply) => `<p>${x(reply.title)} · ${x(reply.name)} ${reply.state === 'left' ? 'ayrıldı' : 'daveti reddetti'}.</p>`).join('')}
      <form data-form="join"><label>Davet kodu<input name="code" maxlength="360000" required autocomplete="off"></label><p>Arkadaşının Turkcord davet bağlantısını yapıştır.</p><footer><button class="sh-primary">Sunucuya Katıl</button></footer></form>
      ${requests.map((q) => `<div class="sh-editor-actions"><code>${x(q.code)}</code> · ${q.acknowledged ? 'Üyelik onayı bekleniyor' : 'Bekliyor'} ${q.attempts >= 5 ? btn('retry-control', 'Yeniden Dene') : ''} ${btn('cancel-join', 'İptal Et', keyAttr(q.code))}</div>`).join('')}`
    );
  }
  function peopleRows(s) {
    const rows = Object.keys(s.people).filter((id) => {
      const r = s.relations[id];
      const match =
        tab === 'online'
          ? r === 'friend' && ['online', 'idle', 'dnd'].includes(s.people[id].status)
          : tab === 'all'
            ? r === 'friend'
            : tab === 'pending'
              ? ['incoming', 'outgoing'].includes(r)
              : r === 'blocked';
      return (
        match &&
        (s.people[id].name + ' ' + id)
          .toLocaleLowerCase('tr')
          .includes(relationSearch.toLocaleLowerCase('tr'))
      );
    });
    const queued =
      tab === 'pending'
        ? Object.values(s.addressRequests).filter((q) => q.username.includes(relationSearch.toLowerCase()))
        : [];
    const queuedRows = queued
      .map(
        (q) =>
          `<div class="sh-friend-row"><span><b>${isFriendLink(q.username) ? 'Arkadaşlık isteği' : x(q.username)}</b><small>${q.attempts >= 5 ? 'Gönderim beklemede' : 'Bu cihazda bekliyor'}</small></span>${q.attempts >= 5 ? btn('retry-control', 'Yeniden Dene') : ''}<span class="sh-grow"></span>${ib('cancel-address', 'İsteği İptal Et', 'close', keyAttr(q.username))}</div>`
      )
      .join('');
    const invites =
      tab === 'pending'
        ? invitations()
            .map(
              (r) =>
                `<div class="sh-friend-row"><span><b>${x(r.title)}</b><small>Alan veya grup daveti</small></span>${btn('join-peer-room', 'Katıl', keyAttr(r.id))}${btn('decline-peer-room', 'Reddet', keyAttr(r.id))}</div>`
            )
            .join('')
        : '';
    return `${invites}<h4>${tabNames[tab]} — ${rows.length + queued.length}</h4>${queuedRows}${
      rows
        .map((id) => {
          const p = s.people[id],
            r = s.relations[id],
            connection = peerState()?.contacts.find((c) => c.actor === id);
          return `<div class="sh-friend-row"><button ${click('profile', keyAttr(id))}>${avatar(p, 40)}<span><b>${x(p.name)}</b><small>${x(r === 'outgoing' && connection?.connectionError ? connection.connectionError : { incoming: 'Gelen arkadaşlık isteği', outgoing: 'Gönderilen arkadaşlık isteği', blocked: 'Engellendi' }[r] || statuses[p.status])}</small></span></button><span class="sh-grow"></span>${r === 'outgoing' && connection?.connectionError ? btn('retry-peer', 'Yeniden Dene', keyAttr(id)) : ''}
      ${['incoming', 'outgoing'].includes(r) && connection?.scope ? ib('dm', 'İsteği Görüntüle', 'chat', keyAttr(connection.scope.slice(3))) : ''}${r === 'friend' ? ib('start-dm', 'Mesaj Gönder', 'chat', keyAttr(id)) + ib('person-menu', 'Diğer', 'more', keyAttr(id)) : r === 'incoming' ? ib('accept', 'Kabul Et', 'check', keyAttr(id)) + ib('remove-relation', 'Yoksay', 'close', keyAttr(id)) : ib('remove-relation', r === 'blocked' ? 'Engeli Kaldır' : 'İsteği İptal Et', 'close', keyAttr(id))}</div>`;
        })
        .join('') || (queued.length ? '' : '<p class="sh-empty">Burada gösterilecek kimse yok.</p>')
    }`;
  }
  function friends(s) {
    return `<div class="sh-friends"><main>${
      tab === 'add'
        ? `<section class="sh-add-section"><h2>Arkadaş Ekle</h2><p>Arkadaşının Turkcord kullanıcı adını gir. İsteğini Bekleyen sekmesinden takip edebilirsin.</p>
    <form data-form="request" class="sh-request" aria-busy="${requestBusy}"><img class="sh-friend-robot" src="./assets/friend-robot.png" alt="" draggable="false"><div><input name="username" aria-label="Kullanıcı adı" placeholder="Kullanıcı adı" value="${x(requestQuery)}" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="8192" ${requestBusy ? 'readonly' : ''}><button class="sh-primary" ${requestBusy || !requestQuery.trim() ? 'disabled' : ''}>${requestBusy ? 'Gönderiliyor…' : 'Arkadaşlık İsteği Gönder'}</button></div></form>
    <small role="status" class="sh-request-status">${x(flash)}</small>${foundFriends.length ? `<div class="sh-friend-list sh-directory-results"><h4>Eşleşen kişiler</h4>${foundFriends.map((person) => `<div class="sh-friend-row"><span><b>${x(person.name || person.username)}</b>${person.username ? `<small>@${x(person.username)}</small>` : ''}</span><span class="sh-grow"></span>${btn('request-found-friend', person.friend ? 'Sohbeti Aç' : 'İstek Gönder', keyAttr(person.id), 'sh-primary')}</div>`).join('')}</div>` : ''}
    <footer>${btn('copy-peer-code', icon('copy', 16) + ' Davet bağlantımı kopyala')}</footer></section>`
        : `<section class="sh-list"><input class="sh-filter" aria-label="Arkadaş ara" placeholder="Ara" value="${x(relationSearch)}"><div class="sh-friend-list">${peopleRows(s)}</div></section>`
    }</main><aside class="sh-active"><h2>Şimdi Aktif</h2>${activity(s)}</aside></div>`;
  }
  function attachmentState(s, m, stream = scope(s)) {
    const policy = imagePolicy(stream, m, s.relations[m.author], getPreferences());
    return policy === 'conceal' && revealed.has(imageRevealKey(stream, m)) ? 'show' : policy;
  }
  function attachment(s, m) {
    const att = m.attachment;
    if (!att) return '';
    const key = keyAttr(m.id),
      state = attachmentState(s, m);
    if (state === 'block')
      return '<div class="sh-attachment sh-media-cover">Görsel içerik ayarlarınla engellendi.</div>';
    if (state === 'conceal')
      return (
        '<div class="sh-attachment sh-media-cover"><span>' +
        (att.sensitive ? 'Hassas olarak işaretlenmiş görsel' : 'İncelenmemiş görsel') +
        '</span>' +
        btn('reveal-image', 'Görseli göster', key) +
        '</div>'
      );
    const identity = imageRevealKey(scope(s), m),
      spec = attachmentPreviewType(att),
      busy = transfers.get(identity),
      status = busy || transferErrors.get(identity) || '';
    const previewAction = spec?.kind === 'image' ? 'preview-image' : 'preview-media';
    const previewNeeded = spec && getPreferences().embeds && (att.remote || !automaticAttachmentPreview(att));
    const attrs = key + (busy ? ' disabled' : '');
    return (
      '<div class="sh-attachment" data-file-id="' +
      x(m.id) +
      '">' +
      '<div class="sh-file-actions">' +
      btn(
        'download',
        icon('clip') +
          ' <span>' +
          x(att.name) +
          '<small>' +
          x(attachmentSizeLabel(att.size)) +
          '</small></span>',
        attrs,
        'sh-download-file'
      ) +
      (previewNeeded ? btn(previewAction, 'Ön izlemeyi yükle', attrs) : '') +
      '</div><p class="sh-file-status" role="status">' +
      x(status) +
      '</p></div>'
    );
  }
  function rememberPreview(key, blob) {
    remotePreviews.delete(key);
    while (
      remotePreviews.size &&
      (remotePreviews.size >= 3 ||
        [...remotePreviews.values()].reduce((n, b) => n + b.size, blob.size) > 100 * 1024 * 1024)
    )
      remotePreviews.delete(remotePreviews.keys().next().value);
    remotePreviews.set(key, blob);
  }
  function updateTransfer(key, id, text) {
    transfers.set(key, text);
    for (const box of content.querySelectorAll('[data-file-id]'))
      if (box.dataset.fileId === id) {
        const state = box.querySelector('.sh-file-status');
        if (state) state.textContent = text;
        for (const b of box.querySelectorAll(
          '[data-social=download],[data-social=preview-image],[data-social=preview-media]'
        ))
          b.disabled = true;
      }
  }
  function queueFiles(files) {
    if (sending || !content.querySelector('form.sh-composer')) return;
    try {
      pendingFiles = addAttachmentFiles(pendingFiles, files);
      sendProgress = '';
      render();
      content.querySelector('[name=body]')?.focus();
    } catch (error) {
      sendProgress = error.message;
      render();
    }
  }
  function formatted(text) {
    return splitChatFormatting(text)
      .map((part) => {
        const tag = part.startsWith('**')
          ? 'strong'
          : part.startsWith('__')
            ? 'u'
            : part.startsWith('~~')
              ? 'del'
              : part.startsWith('`')
                ? 'code'
                : '';
        if (!tag) return textLines(part);
        const n = tag === 'code' ? 1 : 2;
        if (part.length <= 2 * n || part.slice(-n) !== part.slice(0, n)) return textLines(part);
        return '<' + tag + '>' + x(part.slice(n, -n)) + '</' + tag + '>';
      })
      .join('');
  }
  function formattedMessage(s, m) {
    const mode = getPreferences().spoilers;
    const always =
      mode === 'Her zaman' ||
      (mode === 'Yönettiğim sunucularda' &&
        !home &&
        serverCan(info(s), 'me', 'manageMessages', channel(s).id));
    return (m.text || '')
      .split(/(\|\|[\s\S]+?\|\|)/g)
      .map((part, i) => {
        if (i % 2 === 0) return formatted(part);
        if (always || revealedSpoilers.has(m.id + '/' + i)) return formatted(part.slice(2, -2));
        return btn('show-spoiler', 'Spoiler', keyAttr(m.id) + ' data-part="' + i + '"', 'sh-spoiler');
      })
      .join('');
  }
  function friendRequestCard(s, dm) {
    const request = dm?.friendRequest,
      person = dm?.people[0];
    if (!request || !person) return '';
    const state = request.state,
      name = getPerson(s, person).name,
      author = request.outgoing ? self(s) : getPerson(s, person);
    const description = request.outgoing
      ? `${name} adlı kişiye arkadaşlık isteği gönderdin.`
      : `${name} sana arkadaşlık isteği gönderdi.`;
    const status =
      {
        incoming: 'Kabul etmen bekleniyor',
        outgoing: 'Karşı tarafın kabul etmesi bekleniyor',
        friend: 'Arkadaşlık isteği kabul edildi',
        blocked: 'Engellendi',
        retired: 'Kimlik iptal edildi',
        removed: 'Arkadaşlık isteği artık etkin değil',
      }[state] || 'Geçmiş istek';
    const actions =
      state === 'incoming'
        ? btn('accept', 'Kabul Et', keyAttr(person), 'sh-primary') +
          btn('remove-relation', 'Reddet', keyAttr(person))
        : state === 'outgoing'
          ? btn('remove-relation', 'İsteği İptal Et', keyAttr(person)) +
            btn('retry-peer', 'Yeniden Dene', keyAttr(person))
          : '';
    const dateText = Number.isFinite(new Date(request.at).getTime())
      ? messageTime(request.at, timeFormat)
      : '';
    return `<article data-friend-request="${x(request.id)}" class="sh-message sh-request-message"><div class="sh-author-av">${avatar(author, 40, false)}</div><div class="sh-message-body"><div class="sh-author"><b>${x(author.name)}</b> <time>${x(dateText)}</time></div><div class="sh-invite-card"><strong>${icon('userplus', 20)} Arkadaşlık İsteği</strong><p>${x(description)}</p>${request.note ? `<p class="sh-invite-note">${x(request.note)}</p>` : ''}<small>${x(status)}</small>${actions ? `<div class="sh-invite-actions">${actions}</div>` : ''}</div></div></article>`;
  }
  function spaceInviteCard(s, m) {
    const dm = conversation(s),
      invite = directInviteLink(m);
    if (!home || !dm || dm.group || !invite) return '';
    const snapshot = peerState(),
      outgoing = m.author === 'me';
    const owner = outgoing ? snapshot?.id : s.people[m.author]?.endpoint,
      recipient = outgoing ? s.people[dm.people[0]]?.endpoint : snapshot?.id;
    const rows = (snapshot?.rooms || []).filter(
      (r) => r.id === invite.id && r.owner === owner && r.type !== 'group'
    );
    const grants = rows.filter((r) => r.until > Date.now() && r.members.some(([id]) => id === recipient));
    const joined = !outgoing && grants.some((r) => r.accepted),
      revoked = Boolean(rows.length && !grants.length);
    const title = grants[0]?.title || rows.find((r) => r.title)?.title || 'Sunucu Daveti';
    const usable = !revoked && s.relations[dm.people[0]] === 'friend';
    const description = revoked
      ? 'Bu davetin erişimi geri alındı.'
      : outgoing
        ? 'Arkadaşına bir sunucu daveti gönderdin.'
        : joined
          ? 'Bu sunucuya zaten katıldın.'
          : grants.length
            ? 'Bu sunucuya katılmaya davetlisin.'
            : 'İmzalı erişim henüz ulaşmamış olabilir.';
    const ownSpace = outgoing ? rows[0]?.source : null;
    const action = outgoing
      ? ownSpace
        ? btn('open-server', 'Sunucuya Git', keyAttr(ownSpace), 'sh-primary')
        : ''
      : joined
        ? btn('open-server', 'Sunucuya Git', keyAttr(invite.id), 'sh-primary')
        : usable
          ? btn('join-space-invite', 'Katıl', keyAttr(invite.link), 'sh-primary')
          : '';
    return `<div data-space-invite="${x(invite.id)}" class="sh-invite-card"><strong>${icon('compass', 22)} ${x(title)}</strong><p>${x(description)}</p>${action ? `<div class="sh-invite-actions">${action}</div>` : ''}</div>`;
  }
  function message(s, m, compact = false) {
    const p = getPerson(s, m.author),
      key = keyAttr(m.id),
      link = spoilerPreview(m.text).match(/https?:\/\/[^\s<>"']+/i)?.[0];
    const forwarded = forwardedContent(m.text);
    const compactDisplay = getPreferences().messageDisplay === 'compact';
    if (m.author !== 'me' && ignoredPerson(p, getPreferences()) && !revealedIgnored.has(m.id))
      return `<article class="sh-message sh-system"><span>Yoksayılan mesaj</span>${btn('show-ignored', 'Göster', key)}</article>`;
    const source =
      m.reply && (visibleRows.find((q) => q.id === m.reply) || service.message(scope(s), m.reply));
    const quoted = source && !ignoredPerson(getPerson(s, source.author), getPreferences()) ? source : null;
    if (m.kind === 'join')
      return `<article class="sh-message sh-system" tabindex="0" data-message="${x(m.id)}"><strong>→</strong><div><span>${x(m.text)} </span><button ${click('profile', keyAttr(m.author))}>${x(p.name)}</button>. <time>${messageTime(m.at, timeFormat)}</time><p>${btn('wave', reactionArt('👋') + ' &nbsp; Selam vermek için el salla!', key)}</p></div></article>`;
    return `<article tabindex="0" data-message="${x(m.id)}" class="sh-message ${compact ? 'compact' : ''}">
      ${!compact && !compactDisplay ? `<button class="sh-author-av" aria-label="${x(p.name)}" ${click('profile', keyAttr(m.author))}>${avatar(p, 40, false)}</button>` : ''}
      <div class="sh-message-body">${m.reply ? `<div class="sh-quote">${icon('reply', 14)} ${quoted ? `<b>${x(getPerson(s, quoted.author).name)}</b> ${x(spoilerPreview(quoted.text).slice(0, 100))}` : 'Orijinal mesaj silindi'}</div>` : ''}
      ${!compact || compactDisplay ? `<div class="sh-author"><button ${click('profile', keyAttr(m.author))}>${x(p.name)}</button> <time>${messageTime(m.at, timeFormat)}</time></div>` : ''}
      ${forwarded !== null ? `<div class="sh-forward-label">${icon('forward', 14)} İletildi</div>` : ''}
      <div class="sh-msg-text">${spaceInviteCard(s, m) || formattedMessage(s, forwarded === null ? m : { ...m, text: forwarded })}${m.edited ? ' <small>(düzenlendi)</small>' : ''}${typeof m.delivered === 'boolean' ? ` <small class="sh-delivery">${m.delivered ? 'Teslim edildi' : 'Teslim bekliyor'}</small>` : ''}</div>
      ${link && URL.canParse(link) && getPreferences().embeds ? `<div class="sh-link-preview"><small>${x(new URL(link).hostname)}</small>${btn('link', x(new URL(link).pathname === '/' ? new URL(link).hostname : new URL(link).pathname), keyAttr(link))}</div>` : ''}
      ${m.thread ? btn('channel', icon('thread', 16) + ' Konuyu Aç', keyAttr(m.thread)) : ''}${m.animation && ['orbit', 'bloom', 'wave'].includes(m.animation) ? `<img class="sh-inline-gif" data-builtin-gif="${x(m.animation)}" alt="Hareketli GIF">` : ''}${m.sticker ? sticker(m.sticker) : ''}${attachment(s, m)}
      <div class="sh-reacts">${Object.entries(getPreferences().reactions ? m.reactions || {} : {})
        .map(([v, n]) => btn('reaction', reactionArt(v) + ' ' + x(n), key + ` data-emoji="${x(v)}"`))
        .join('')}</div></div>
      <div class="sh-msg-tools">${canActOnMessage(s, scope(s), 'react') ? ib('emote', 'Tepki Ekle', 'smile', key) : ''}${canActOnMessage(s, scope(s), 'reply') ? ib('reply', 'Yanıtla', 'reply', key) : ''}${canForward(s, m) ? ib('forward', 'İlet', 'forward', key) : ''}${ib('msg-menu', 'Diğer', 'more', key)}</div></article>`;
  }
  function timeline(s) {
    const key = scope(s),
      c = channel(s),
      dm = conversation(s),
      pending = home && pendingRequest(dm);
    const page = pending ? { rows: [], hasEarlier: false } : service.page(key, pageCursors.at(-1)),
      list = page.rows;
    visibleRows = list;
    const marker = read('unreadMarkers', {})[key];
    const blocked = home && dm?.people.some((id) => s.relations[id] === 'blocked');
    const readOnly = !home && !serverCan(info(s), 'me', 'send', c.id);
    return `<main class="sh-chat"><div class="sh-timeline" role="log" aria-label="Mesajlar" data-message-display="${getPreferences().messageDisplay === 'compact' ? 'compact' : 'default'}"><div class="sh-timeline-start"><span>${icon(home ? 'chat' : channelIcons[c?.type], 32)}</span><h2>${x(home ? convName(s, dm) : '#' + c.name)}</h2><p>${page.hasEarlier ? btn('earlier', 'Daha önceki mesajlar') : home ? 'Bu sohbetin başlangıcı.' : 'Bu kanalın başlangıcındasın.'}</p></div>
      ${home ? friendRequestCard(s, dm) : ''}${list
        .map((m, i) => {
          const prev = list[i - 1],
            newDay = !prev || date.format(prev.at) !== date.format(m.at);
          return (
            (newDay ? `<div class="sh-day"><span>${date.format(m.at)}</span></div>` : '') +
            (m.id === marker
              ? `<div class="sh-unread-line">Okunmamış mesajlar ${btn('clear-marker', 'Okundu olarak işaretle')}</div>`
              : '') +
            message(
              s,
              m,
              !newDay &&
                prev.author === m.author &&
                !m.reply &&
                !m.kind &&
                !prev.kind &&
                m.at - prev.at < 300000
            )
          );
        })
        .join('')}${pageCursors.length > 1 ? btn('later', 'Daha yeni mesajlar') : ''}</div>
      ${
        dm?.archived
          ? `<div class="sh-compose-disabled">Yerel arşiv${s.drafts[key] ? '<p>Taslak · ' + x(s.drafts[key]) + '</p>' : ''}</div>`
          : readOnly
            ? '<div class="sh-compose-disabled">Bu kanalda mesaj gönderme iznin yok.</div>'
            : blocked
              ? '<div class="sh-compose-disabled">Engellenen bir kullanıcı bu sohbette.</div>'
              : home && !canSendConversation(s, dm)
                ? '<div class="sh-compose-disabled">Mesaj göndermek için önce arkadaşlık isteği kabul edilmeli.</div>'
                : `<form class="sh-composer" data-form="message">${replyId ? `<div class="sh-reply-bar">Yanıtlanan mesaj · ${x(getPerson(s, list.find((m) => m.id === replyId)?.author).name)} ${ib('cancel-reply', 'Yanıtı İptal Et', 'close')}</div>` : ''}
      ${pendingFiles.length ? `<div class="sh-pending-files">${pendingFiles.map(({ file, sensitive }, index) => `<div class="sh-pending-file">${icon('clip', 19)}<span title="${x(file.name)}">${x(file.name)} <small>${x(attachmentSizeLabel(file.size))}</small></span>${isImageAttachment(file) ? `<label><input name="sensitive" data-file-index="${index}" type="checkbox" ${sensitive ? 'checked' : ''} ${sending ? 'disabled' : ''}> Hassas görsel</label>` : ''} ${ib('remove-file', 'Eki Kaldır', 'close', keyAttr(index) + (sending ? ' disabled' : ''))}</div>`).join('')}</div>` : ''}
      ${sendProgress ? `<p class="sh-attachment-progress" role="status">${x(sendProgress)}</p>` : ''}
      <div class="sh-compose-line">${ib('attach', 'Dosya Ekle', 'plus', sending ? 'disabled' : '')}<input type="file" class="sh-file" multiple hidden><textarea rows="1" name="body" aria-label="Mesaj yaz" ${sending ? 'readonly' : ''} placeholder="${x(home ? convName(s, dm) : '#' + c.name)} kanalına mesaj gönder">${x(s.drafts[key] || '')}</textarea>
      ${ib('gif', 'GIF Seç', 'gif', sending ? 'disabled' : '')}${ib('stickers', 'Çıkartmalar', 'sticker', sending ? 'disabled' : '')}${ib('emoji', 'Emoji Seç', 'smile', sending ? 'disabled' : '')}${getPreferences().sendButton !== false || pendingFiles.length ? ib('send', 'Mesaj Gönder', 'send', sending ? 'disabled' : '') : ''}</div></form>`
      }</main>`;
  }
  function members(s) {
    const people = home ? conversation(s)?.people || [] : info(s).members;
    const inVoice = new Map();
    if (!home)
      for (const channel of visibleChannels(info(s)).filter((c) => voiceTypes.has(c.type))) {
        const key = 'server/' + serverId + '/' + channel.id;
        for (const peer of channelVoiceMembers(s, key))
          inVoice.set(peer.id, { ...peer, scope: key, channel: channel.name });
      }
    else if (conversation(s))
      for (const peer of channelVoiceMembers(s, scope(s)))
        inVoice.set(peer.id, { ...peer, scope: scope(s), channel: 'Sesli arama' });
    return `<aside class="sh-members">${
      !home
        ? `<h4>Etkinlik</h4>${activity(
            s,
            people.map((id) => s.people[id])
          )}`
        : ''
    }${[true, false]
      .map((active) => {
        const users = [...new Set(['me', ...people.filter((id) => s.people[id])])].filter(
          (id) => (inVoice.has(id) || getPerson(s, id).status !== 'offline') === active
        );
        return users.length
          ? `<h4>${active ? 'Çevrim içi' : 'Çevrim dışı'} — ${users.length}</h4>${users
              .map((id) => {
                const p = getPerson(s, id),
                  voice = inVoice.get(id);
                return `<button class="sh-member ${active ? '' : 'offline'}" ${click('profile', keyAttr(id))}${voice ? ` data-in-voice="true" data-call-scope="${x(voice.scope)}"` : ''}>${avatar(p, 32)}<span class="sh-member-label"><span>${x(p.name)}</span>${voice ? `<small>${icon('voice', 12)} ${x(voice.channel)}</small>` : ''}</span>${!home && id === (info(s).owner || 'me') ? '<span class="sh-owner-mark" role="img" aria-label="Sunucu sahibi" title="Sunucu sahibi"></span>' : ''}</button>`;
              })
              .join('')}`
          : '';
      })
      .join('')}</aside>`;
  }
  function panel(s) {
    const list = s.messages[scope(s)] || [];
    return `<aside class="sh-panel"><header><h3>${{ pins: 'Sabitlenen Mesajlar', search: 'Mesajları Ara', threads: 'Konular' }[aside]}</h3>${ib('close-aside', 'Kapat', 'close')}</header>
      ${
        aside === 'threads'
          ? visibleChannels(info(s))
              .filter((q) => q.parent === channel(s).id)
              .map((c) => btn('channel', '# ' + x(c.name), keyAttr(c.id)))
              .join('') + (canManageSpace(info(s)) ? btn('new-thread', 'Konu Oluştur') : '')
          : `${aside === 'search' ? `<input class="sh-message-filter" value="${x(search)}" placeholder="Bu sohbette ara" aria-label="Mesaj ara">` : ''}<div class="sh-results">${results(s, list)}</div>`
      }</aside>`;
  }

  function searchMatches(s) {
    const prefs = getPreferences(),
      term = search.trim().toLocaleLowerCase('tr');
    if (!term) return [];
    const select = (key) =>
      home
        ? prefs.searchScope === 'all'
          ? key.startsWith('dm/')
          : key === scope(s)
        : key.startsWith('server/' + serverId + '/') && serverCan(info(s), 'me', 'view', key.split('/')[2]);
    return Object.keys(s.messages)
      .filter(select)
      .flatMap((key) =>
        s.messages[key]
          .filter((m) => m.text.toLocaleLowerCase('tr').includes(term))
          .map((m) => ({ ...m, scopeKey: key }))
      )
      .sort((a, b) => b.at - a.at);
  }
  function mentionSuggest(box) {
    const form = box.closest('form'),
      source = box.value;
    form.querySelector('.sh-typing-preview')?.remove();
    if (
      getPreferences().typingPreview &&
      /(?:\*\*.+\*\*|__.+__|~~.+~~|`.+`|@[\p{L}\w.]+|\|\|.+\|\|)/u.test(source)
    ) {
      const p = document.createElement('output');
      p.className = 'sh-typing-preview';
      p.setAttribute('aria-label', 'Mesaj ön izlemesi');
      p.innerHTML = formatted(spoilerPreview(source));
      form.append(p);
    }
    const typed = box.value.slice(0, box.selectionStart).match(/(?:^|\s)@([\w.ığüşöç]*)$/iu);
    let list = content.querySelector('.sh-mention-menu');
    if (!typed) {
      const token = source.slice(0, box.selectionStart).match(/(?:^|\s):([\p{L}\w-]*)$/u);
      const suggestions = [
        ['moon', 'Ay'],
        ['sprout', 'Filiz'],
        ['spark', 'Kıvılcım'],
        ['wave', 'El salla'],
      ];
      const matches =
        token && getPreferences().stickerAutocomplete
          ? suggestions.filter(([id, label]) =>
              (id + ' ' + label).toLocaleLowerCase('tr').includes(token[1].toLocaleLowerCase('tr'))
            )
          : [];
      if (!matches.length) {
        list?.remove();
        return;
      }
      if (!list) {
        list = document.createElement('div');
        list.className = 'sh-mention-menu';
        form.append(list);
      }
      list.innerHTML = matches
        .map(([id, label]) => btn('suggest-sticker', sticker(id) + ' ' + x(label), keyAttr(id)))
        .join('');
      return;
    }
    const s = service.read(),
      ids = home ? conversation(s)?.people || [] : info(s).members;
    const matches = ids
      .filter((id) =>
        (getPerson(s, id).username + ' ' + getPerson(s, id).name)
          .toLocaleLowerCase('tr')
          .includes(typed[1].toLocaleLowerCase('tr'))
      )
      .slice(0, 6);
    if (!matches.length) {
      list?.remove();
      return;
    }
    if (!list) {
      list = document.createElement('div');
      list.className = 'sh-mention-menu';
      box.closest('form').append(list);
    }
    list.innerHTML = matches
      .map((person) =>
        btn(
          'mention',
          avatar(getPerson(s, person), 24, false) + ' ' + x(getPerson(s, person).name),
          keyAttr(person)
        )
      )
      .join('');
  }

  function results(s, list) {
    const found = (aside === 'pins' ? list.filter((m) => m.pinned) : searchMatches(s)).filter(
      (m) => !ignoredPerson(getPerson(s, m.author), getPreferences())
    );
    return (
      found
        .map(
          (m) =>
            `<button class="sh-result" ${click('jump', keyAttr(m.id) + ` data-scope="${x(m.scopeKey || scope(s))}"`)}><b>${x(getPerson(s, m.author).name)}</b><small>${messageTime(m.at, timeFormat)}</small><p>${x(spoilerPreview(m.text) || (m.attachment ? (attachmentState(s, m, m.scopeKey || scope(s)) === 'show' ? m.attachment.name : 'Gizli görsel') : 'Çıkartma'))}</p></button>`
        )
        .join('') || '<p class="sh-muted">Gösterilecek mesaj yok.</p>'
    );
  }
  function workspace(s) {
    if (home && !conversation(s)) return friends(s);
    const c = channel(s);
    if (!home && !c)
      return `<section class="sh-forum"><h2>Görüntülenebilen kanal yok</h2>${canManageSpace(info(s)) ? btn('new-channel', 'Kanal Oluştur', '', 'sh-primary') : ''}</section>`;
    if (!home && ['voice', 'video', 'stage'].includes(c?.type) && !serverCan(info(s), 'me', 'connect', c.id))
      return '<section class="sh-voice-start"><p>Bu ses kanalına bağlanma iznin yok.</p></section>';
    if (!home && ['voice', 'video', 'stage'].includes(c?.type))
      return `<section class="sh-voice-start"><div>${icon(channelIcons[c.type], 48)}<h1>${x(c.name)}</h1>${btn('call', c.type === 'stage' ? 'Sahneye Katıl' : 'Sese Katıl', '', 'sh-primary')}${btn('video', icon('camera') + ' Görüntülü Katıl')}</div></section>`;
    if (!home && c?.type === 'forum')
      return `<section class="sh-forum"><header><h2>${icon('forum', 24)} ${x(c.name)}</h2>${canManageSpace(info(s)) ? btn('new-thread', 'Yeni Gönderi', '', 'sh-primary') : ''}</header>${
        visibleChannels(info(s))
          .filter((t) => t.parent === c.id)
          .map((t) =>
            btn(
              'channel',
              `${icon('thread')} ${x(t.name)} <small>${(s.messages['server/' + serverId + '/' + t.id] || []).length} mesaj</small>`,
              keyAttr(t.id)
            )
          )
          .join('') || '<p>İlk gönderiyi oluştur.</p>'
      }</section>`;
    return `<div class="sh-workspace">${timeline(s)}${aside ? panel(s) : memberVisible && (!home || conversation(s).people.length > 1) ? members(s) : ''}</div>`;
  }
  let sidebarMarkup = '',
    memberMarkup = '';
  function render(stick = false) {
    if (closed) return;
    const generation = ++drawId,
      s = service.read(),
      old = content.querySelector('.sh-timeline'),
      oldTop = old?.scrollTop || 0,
      low = !old || old.scrollHeight - oldTop - old.clientHeight < 60;
    timeFormat = getPreferences().timeFormat;
    const sidePos = sidebar.querySelector('.sh-side-scroll')?.scrollTop || 0;
    const focusedThreadElement = threadPanel?.element.contains(document.activeElement)
      ? document.activeElement
      : null;
    const focusedRequest =
      document.activeElement?.closest?.('.sh-request') &&
      ['username', 'note'].includes(document.activeElement.name)
        ? {
            name: document.activeElement.name,
            start: document.activeElement.selectionStart,
            end: document.activeElement.selectionEnd,
          }
        : null;
    const nextSidebar = side(s);
    if (nextSidebar !== sidebarMarkup) {
      sidebarMarkup = nextSidebar;
      sidebar.innerHTML = sidebarMarkup;
      sidebar.querySelector('.sh-side-scroll').scrollTop = sidePos;
    }
    if (route.call && content.querySelector('.call-stage,.call-room,.call-view,[data-call]')) return;
    header.innerHTML = top(s);
    content.innerHTML = workspace(s);
    memberMarkup = '';
    gifs.bindBuiltins(content);
    updateThreadPanel(s);
    if (focusedThreadElement?.isConnected) focusedThreadElement.focus({ preventScroll: true });
    if (focusedRequest) {
      const field = content.querySelector('.sh-request [name="' + focusedRequest.name + '"]');
      if (field) {
        field.focus({ preventScroll: true });
        field.setSelectionRange(focusedRequest.start, focusedRequest.end);
      }
    }
    sidebar.querySelector('.sh-side-scroll').scrollTop = sidePos;
    const tl = content.querySelector('.sh-timeline');
    if (tl) tl.scrollTop = stick || low ? tl.scrollHeight : oldTop;
    const retained = new Set();
    for (const box of content.querySelectorAll('[data-file-id]')) {
      const m = visibleRows.find((row) => row.id === box.dataset.fileId);
      const spec = attachmentPreviewType(m?.attachment);
      if (!m || !spec || !getPreferences().embeds || attachmentState(s, m) !== 'show') continue;
      const stream = scope(s),
        identity = imageRevealKey(stream, m),
        previous = previewNodes.get(identity),
        requested = remotePreviews.get(identity);
      if (previous && spec.kind !== 'image') {
        retained.add(identity);
        box.prepend(previous.element);
        box.querySelector('[data-social=preview-media]')?.remove();
        continue;
      }
      if (!requested && !automaticAttachmentPreview(m.attachment)) continue;
      const preview =
        requested ||
        (m.attachment.remote
          ? cachedAttachment(stream, m.id, m.attachment)
          : loadAttachment(m.attachment.key));
      Promise.resolve(preview)
        .then((blob) => {
          if (!blob || closed || generation !== drawId || (!requested && blob.size > AUTO_PREVIEW_BYTES))
            return;
          const view = createAttachmentPreview(blob, m.attachment, {
            gifs,
            onLoad: () => {
              if ((low || stick) && tl) tl.scrollTop = tl.scrollHeight;
            },
          });
          if (view) {
            box.prepend(view.element);
            previewNodes.set(identity, view);
            box.querySelector('[data-social=preview-image],[data-social=preview-media]')?.remove();
          }
        })
        .catch(() => {
          if (!closed && generation === drawId && box.isConnected) {
            const status = box.querySelector('.sh-file-status');
            if (status) status.textContent = 'Ön izleme açılamadı.';
          }
        });
    }
    for (const [identity, view] of previewNodes)
      if (!retained.has(identity)) {
        view.dispose();
        previewNodes.delete(identity);
      }
  }

  function profile(person, full = false) {
    const s = service.read(),
      p = getPerson(s, person),
      r = s.relations[person];
    const c = Object.hasOwn(s.people, person) || person === 'me';
    if (!c) return;
    const assigned = home ? [] : memberRoles(info(s), person);
    const mutual = listServers().filter((server) => s.serverInfo[server.id]?.members.includes(person));
    modal(
      full ? 'Kullanıcı Profili' : 'Profil',
      `<div class="sh-banner sh-effect-${x(p.effect || 'none')}" style="--banner:${/^#[a-f\d]{6}$/i.test(p.color) ? p.color : '#687d9b'}">${/^data:image\/(?:png|webp|gif|jpeg);base64,/i.test(p.banner || '') ? `<img alt="Profil afişi" src="${x(p.banner)}">` : ''}</div><div class="sh-profile-card">${avatar(p, 76)}
      <h2>${x(p.name)}</h2>${full && p.endpoint ? `<p><b>Kimlik parmak izi</b><br><code class="peer-fingerprint">${x(p.endpoint.match(/.{8}/g).join(' '))}</code></p>` : ''}<small>${x(p.username || person)} · ${x(statuses[p.status] || 'Çevrim dışı')}</small>${p.pronouns ? `<p>${x(p.pronouns)}</p>` : ''}${assigned.length ? `<h4>Roller</h4><p>${assigned.map((r) => x(r.name)).join(', ')}</p>` : ''}${p.bio ? `<h4>Hakkımda</h4><p>${textLines(p.bio)}</p>` : ''}
      ${person !== 'me' && !(getPreferences().streamer && getPreferences().streamerHideInfo) ? `<h4>Not</h4>${btn('person-note', x(s.personNotes?.[person] || 'Not ekle'), keyAttr(person))}` : ''}
      ${full ? `<h4>Ortak Sunucular — ${mutual.length}</h4>${mutual.map((server) => btn('open-server', x(server.name), keyAttr(server.id))).join('')}` : btn('full-profile', 'Tam Profili Görüntüle', keyAttr(person))}
      <footer>${person === 'me' ? btn('customize', 'Profili Düzenle') : r === 'blocked' ? btn('remove-relation', 'Engeli Kaldır', keyAttr(person)) : canMessagePerson(s, person) ? btn('start-dm', 'Mesaj Gönder', keyAttr(person), 'sh-primary') : r === 'incoming' ? btn('accept', 'Arkadaşlık İsteğini Kabul Et', keyAttr(person), 'sh-primary') : r === 'outgoing' ? btn('remove-relation', 'İsteği İptal Et', keyAttr(person)) : btn('add-known-friend', 'Arkadaş Ekle', keyAttr(person), 'sh-primary')}${person !== 'me' && r !== 'blocked' ? btn('block', 'Engelle', keyAttr(person)) : ''}</footer></div>`,
      full
    );
  }
  function canManageMember(room, id) {
    return (
      id !== 'me' &&
      canManageSpace(room) &&
      id !== room?.owner &&
      room.members.includes(id) &&
      serverCan(room, 'me', 'moderate')
    );
  }
  function canMessagePerson(s, id) {
    return s.relations[id] !== 'blocked' && (!s.people[id]?.endpoint || s.relations[id] === 'friend');
  }
  function ownedInviteSpaces(s) {
    return listServers().filter(
      (room) => canManageSpace(s.serverInfo[room.id]) && !s.serverInfo[room.id]?.invitesPaused
    );
  }
  function personItems(s, id) {
    const attrs = keyAttr(id),
      mine = id === 'me',
      person = getPerson(s, id);
    if (!mine && !Object.hasOwn(s.people, id)) return '';
    const relation = s.relations[id],
      items = [actionItem('full-profile', 'Profili Görüntüle', attrs), menuDivider];
    if (mine) items.push(actionItem('customize', 'Profili Düzenle'));
    else {
      if (canMessagePerson(s, id))
        items.push(
          actionItem('start-dm', 'Mesaj Gönder', attrs),
          actionItem('voice-person', 'Sesli Ara', attrs),
          actionItem('video-person', 'Görüntülü Ara', attrs)
        );
      if (relation !== 'blocked' && content.querySelector('[name=body]'))
        items.push(actionItem('mention-person', 'Bahset', attrs));
      if (relation === 'friend' && person.endpoint && ownedInviteSpaces(s).length)
        items.push(actionItem('invite-person', 'Sunucuya Davet Et', attrs));
      if (person.endpoint && (!relation || relation === 'none'))
        items.push(actionItem('add-known-friend', 'Arkadaş Ekle', attrs));
      if (relation === 'outgoing')
        items.push(actionItem('remove-relation', 'Arkadaşlık İsteğini İptal Et', attrs));
      items.push(
        menuDivider,
        actionItem(
          'toggle-ignore',
          ignoredPerson(person, getPreferences()) ? 'Yoksaymayı Bırak' : 'Yoksay',
          attrs
        )
      );
      if (!(getPreferences().streamer && getPreferences().streamerHideInfo))
        items.push(actionItem('person-note', s.personNotes?.[id] ? 'Notu Düzenle' : 'Not Ekle', attrs));
      if (relation === 'friend') items.push(actionItem('confirm-remove', 'Arkadaşlıktan Çıkar', attrs));
      if (relation === 'incoming') items.push(actionItem('accept', 'Arkadaşlık İsteğini Kabul Et', attrs));
      items.push(
        relation === 'blocked'
          ? actionItem('remove-relation', 'Engeli Kaldır', attrs)
          : actionItem('confirm-block', 'Engelle', attrs, 'danger')
      );
    }
    if (!home && canManageMember(info(s), id)) {
      items.push(menuDivider);
      if (info(s).roles.length) items.push(actionItem('member-roles', 'Rolleri Yönet', attrs));
      items.push(
        actionItem(
          'moderate-time',
          info(s).timeouts?.[id] > Date.now() ? 'Zaman Aşımını Kaldır' : 'Zaman Aşımı Uygula',
          attrs
        )
      );
      items.push(
        actionItem('moderate-kick', 'Sunucudan At', attrs, 'danger'),
        actionItem('moderate-ban', 'Sunucudan Yasakla', attrs, 'danger')
      );
    }
    if (person.username)
      items.push(menuDivider, actionItem('copy', 'Kullanıcı Adını Kopyala', keyAttr(person.username)));
    if (getPreferences().developerMode)
      items.push(actionItem('copy', 'Kullanıcı Kimliğini Kopyala', keyAttr(mine ? getProfile().peerId : id)));
    return items.join('');
  }
  function conversationMenu(s, id, left, top) {
    const dm = s.conversations.find((c) => c.id === id);
    if (!dm) return;
    const items = [
      actionItem('dm', 'Sohbeti Aç', keyAttr(id)),
      actionItem('dm-mark-read', 'Okundu Olarak İşaretle', keyAttr(id)),
      actionItem(
        'dm-toggle-mute',
        muted(dm.muted) ? 'Sohbetin Susturmasını Kaldır' : 'Sohbeti Sustur',
        keyAttr(id)
      ),
      actionItem('dm-mute-duration', 'Susturma Süresi', keyAttr(id)),
    ];
    if (!dm.group && !dm.archived && dm.people.length === 1) items.push(personItems(s, dm.people[0]));
    if (dm.group && !dm.archived)
      items.push(
        actionItem('call-group', 'Sesli Arama Başlat', keyAttr(id)),
        actionItem('video-group', 'Görüntülü Arama Başlat', keyAttr(id))
      );
    if (dm.group && dm.embeddedRoom && !dm.archived)
      items.push(actionItem('leave-peer-group', 'Gruptan Ayrıl', keyAttr(dm.embeddedRoom)));
    items.push(actionItem('close-dm', 'Sohbeti Kapat', keyAttr(id)));
    if (getPreferences().developerMode)
      items.push(actionItem('copy', 'Kanal Kimliğini Kopyala', keyAttr(id)));
    context(items.join(''), left, top);
  }
  function markUnread(s, id) {
    const key = scope(s),
      msg = service.message(key, id);
    if (!msg) return;
    write('unreadMarkers', { ...read('unreadMarkers', {}), [key]: id });
    const route = home
      ? { type: 'home', conversationId: conversation(s).id }
      : { type: 'server', serverId, channelId: channel(s).id };
    const markerId = 'mark:' + key;
    const entries = read('inbox', []).filter((n) => n.id !== markerId);
    write(
      'inbox',
      [
        {
          id: markerId,
          personName: getPerson(s, msg.author).name,
          message: spoilerPreview(msg.text) || 'Mesaj',
          time: msg.at,
          destination: { ...route, messageId: id },
          mention: false,
          read: false,
        },
        ...entries,
      ].slice(0, 200)
    );
    render();
  }
  function chooseMute(target, id) {
    modal(
      'Susturma Süresi',
      `<form data-form="mute-duration" data-target="${target}" ${keyAttr(id)}><label>Süre<select name="duration">${muteDurations.map(([value, title]) => `<option value="${value}">${title}</option>`).join('')}</select></label><footer><button class="sh-primary">Sustur</button></footer></form>`
    );
  }
  function forwardChoices(s) {
    const choices = s.conversations
      .filter(
        (c) =>
          !c.archived &&
          canActOnMessage(s, 'dm/' + c.id, 'reply') &&
          (c.group || c.people.every((id) => canMessagePerson(s, id)))
      )
      .map((c) => ['dm/' + c.id, convName(s, c)]);
    for (const server of listServers()) {
      const room = s.serverInfo[server.id];
      for (const ch of visibleChannels(room)) {
        if (
          ['text', 'announcement', 'forum', 'thread'].includes(ch.type) &&
          serverCan(room, 'me', 'send', ch.id)
        )
          choices.push(['server/' + server.id + '/' + ch.id, server.name + ' · #' + ch.name]);
      }
    }
    return choices;
  }
  function canForward(s, m) {
    return (
      m &&
      !m.kind &&
      !(home && directInviteLink(m)) &&
      (m.author === 'me' ||
        !ignoredPerson(getPerson(s, m.author), getPreferences()) ||
        revealedIgnored.has(m.id)) &&
      (!m.attachment || attachmentState(s, m) === 'show') &&
      (m.text || m.sticker || m.animation || m.attachment)
    );
  }
  function forwardDialog(s, m) {
    if (!canForward(s, m)) throw Error('Bu mesajı iletmeden önce içeriğini görüntüle.');
    const choices = forwardChoices(s);
    if (!choices.length) throw Error('İletebileceğin sohbet bulunamadı.');
    modal(
      'Mesajı İlet',
      `<form data-form="forward" ${keyAttr(m.id)}><p>En fazla beş sohbet seç.</p><div class="sh-picker">${choices.map(([key, title]) => `<label>${x(title)}<input type="checkbox" name="destination" value="${x(key)}"></label>`).join('')}</div><label>İsteğe bağlı not<textarea name="note" maxlength="500" rows="2"></textarea></label><p class="sh-muted">Mesajın mevcut içeriği kopyalanacak.</p><footer><button class="sh-primary">İlet</button></footer></form>`
    );
  }
  function messageMenu(s, id, left, top) {
    const m = service.message(scope(s), id);
    if (!m) return;
    const k = keyAttr(id),
      can = (a) => canActOnMessage(s, scope(s), a);
    const spec = attachmentPreviewType(m.attachment),
      shown = m.attachment && attachmentState(s, m) === 'show';
    const fileActions = shown
      ? actionItem('download', 'Dosyayı İndir', k) +
        actionItem('copy-file-name', 'Dosya Adını Kopyala', k) +
        (spec && getPreferences().embeds
          ? actionItem(spec.kind === 'image' ? 'preview-image' : 'preview-media', 'Ön İzleme', k)
          : '') +
        menuDivider
      : '';
    context(
      fileActions +
        (can('reply') ? actionItem('reply', 'Yanıtla', k) : '') +
        (can('react') ? actionItem('emote', 'Tepki Ekle', k) : '') +
        (canForward(s, m) ? actionItem('forward', 'İlet', k) : '') +
        (can('pin') ? actionItem('pin', m.pinned ? 'Sabitlemeyi Kaldır' : 'Mesajı Sabitle', k) : '') +
        (!home && can('thread') ? actionItem('new-thread', 'Konu Oluştur', k) : '') +
        actionItem('mark-unread', 'Okunmadı Olarak İşaretle', k) +
        (m.text ? actionItem('copy-text', 'Metni Kopyala', k) : '') +
        actionItem('copy-address', 'Mesaj Bağlantısını Kopyala', k) +
        (getPreferences().developerMode ? actionItem('copy', 'Mesaj Kimliğini Kopyala', k) : '') +
        (m.author === 'me' && can('edit') ? actionItem('edit', 'Mesajı Düzenle', k) : '') +
        (m.author === 'me' && can('delete') ? actionItem('confirm-delete', 'Mesajı Sil', k, 'danger') : ''),
      left,
      top
    );
  }
  function showChannelForm(thread, type = 'text', origin = '', category = '') {
    const s = service.read(),
      c = channel(s);
    modal(
      thread ? 'Konu Oluştur' : 'Kanal Oluştur',
      `<form data-form="channel" data-parent="${x(thread ? c.id : '')}" data-origin="${x(origin)}"><label>${thread ? 'Başlık' : 'Kanal Adı'}<input name="name" required maxlength="100" autofocus></label>${
        thread
          ? '<input type="hidden" name="type" value="thread"><label>İlk Mesaj<textarea name="intro" rows="3"></textarea></label>'
          : `<label>Kategori<select name="category">${[['', 'Kanal türüne göre'], ...categoriesOf(info(s)).map((g) => [g.id, g.name])].map(([key, title]) => `<option value="${x(key)}" ${key === category ? 'selected' : ''}>${x(title)}</option>`).join('')}</select></label><label>Kanal Türü<select name="type">${[
              ['text', 'Metin'],
              ['voice', 'Ses'],
              ['video', 'Görüntü'],
              ['forum', 'Forum'],
              ['announcement', 'Duyuru'],
              ['stage', 'Sahne'],
            ]
              .map(([v, n]) => `<option value="${v}" ${v === type ? 'selected' : ''}>${n}</option>`)
              .join('')}</select></label>`
      }<footer><button class="sh-primary">Oluştur</button></footer></form>`
    );
  }
  function groupForm() {
    const s = service.read();
    if (!Object.values(s.people).some((p) => s.relations[p.id] === 'friend')) {
      modal(
        'Arkadaşlarını Seç',
        '<p>Bir sohbet başlatmak için önce bir arkadaş ekle.</p>' + btn('tab', 'Arkadaş Ekle', keyAttr('add'))
      );
      return;
    }
    modal(
      'Arkadaşlarını Seç',
      `<form data-form="group"><p>Grup sohbeti ve araması için en az iki arkadaş seç. Davetler Arkadaşlar → Bekleyen bölümünde görünür.</p><label>Grup adı (isteğe bağlı)<input name="name" maxlength="80"></label><div class="sh-picker">${Object.values(
        s.people
      )
        .filter((p) => s.relations[p.id] === 'friend')
        .map(
          (p) =>
            `<label>${avatar(p, 30)} ${x(p.name)}<input name="people" value="${x(p.id)}" type="checkbox"></label>`
        )
        .join('')}</div><footer><button class="sh-primary">DM Oluştur</button></footer></form>`
    );
  }
  function putEmoji(value) {
    const box = content.querySelector('[name=body]');
    if (!box) return;
    box.setRangeText(value, box.selectionStart, box.selectionEnd, 'end');
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
  }
  function showNotice(message) {
    modal('Bildirim', `<p>${x(message)}</p>${btn('dismiss', 'Tamam')}`);
  }
  function toast(msg) {
    const node = document.createElement('div');
    node.className = 'sh-toast';
    node.setAttribute('role', 'status');
    node.textContent = msg;
    content.append(node);
    setTimeout(() => node.remove(), 3200);
  }
  function eventList() {
    const s = service.read(),
      events = info(s).events || [];
    modal(
      'Sunucu Etkinlikleri',
      `<div class="sh-modal-list">${events.map((ev) => `<article><b>${x(ev.name)}</b><small>${x(new Date(ev.at).toLocaleString('tr-TR'))}</small>${btn('rsvp', ev.going ? 'İlgileniyorum ✓' : 'İlgileniyorum', keyAttr(ev.id))}</article>`).join('') || '<p>Planlanmış etkinlik yok.</p>'}</div>
    ${canManageSpace(info(s)) ? `<form data-form="event"><label>Etkinlik adı<input name="name" required maxlength="90"></label><label>Başlangıç zamanı<input name="at" type="datetime-local" required></label><footer><button class="sh-primary">Etkinlik Oluştur</button></footer></form>` : ''}`
    );
  }
  function quick() {
    const s = service.read();
    const choices = [
      ...s.conversations.map((c) => ['dm', c.id, convName(s, c)]),
      ...listServers().map((server) => ['open-server', server.id, server.name]),
    ];
    const p = modal(
      'Sohbet bul ya da başlat',
      `<input class="sh-quick-search" placeholder="Sohbet veya sunucu ara" aria-label="Ara"><div class="sh-quick-list">${choices.map(([act, id, name]) => btn(act, x(name), keyAttr(id))).join('')}</div>`
    );
    p.querySelector('input').focus();
    p.querySelector('input').addEventListener('input', (e) => {
      for (const b of p.querySelectorAll('.sh-quick-list button'))
        b.hidden = !b.textContent.toLocaleLowerCase('tr').includes(e.target.value.toLocaleLowerCase('tr'));
    });
  }
  async function handle(e) {
    const b = e.target.closest('[data-social]');
    if (!b) return;
    e.preventDefault();
    return runCommand(b.dataset.social, b.dataset.key || '', b.getBoundingClientRect(), b);
  }
  async function runCommand(a, id, rect, b) {
    const s = service.read(),
      k = scope(s),
      left = rect.left,
      top = rect.bottom,
      items = info(s),
      c = channel(s),
      dm = conversation(s);
    dismissMenu();
    try {
      if (
        items &&
        !canManageSpace(items) &&
        [
          'category',
          'new-channel',
          'server-settings',
          'channel-settings',
          'channel-delete',
          'channel-clone',
          'edit-category',
          'invite',
          'new-thread',
        ].includes(a)
      )
        throw Error('Bu alanı yönetme iznin yok.');
      switch (a) {
        case 'dismiss':
          dismissPopup();
          return;
        case 'friends':
          navigate({ type: 'home', tab: 'online' });
          return;
        case 'tab':
          dismissPopup();
          navigate({ type: 'home', tab: id });
          return;
        case 'quick':
          quick();
          return;
        case 'inbox-requests': {
          modal(
            'Mesaj İstekleri',
            `<div class="sh-modal-list">${(s.messageRequests || []).map((q) => `<article><b>${x(getPerson(s, q.person).name)}</b><p>${textLines(q.text)}</p>${btn('allow-dm', 'Kabul Et', keyAttr(q.person))}${btn('decline-dm', 'Yoksay', keyAttr(q.person))}</article>`).join('') || '<p>Bekleyen mesaj isteği yok.</p>'}</div>`
          );
          return;
        }
        case 'allow-dm':
        case 'decline-dm':
          service.resolveRequest(id, a === 'allow-dm');
          dismissPopup();
          render();
          return;
        case 'friends-menu':
          context(
            actionItem('inbox-requests', 'Mesaj İstekleri') +
              actionItem('tab', 'Engellenenler', keyAttr('blocked')) +
              actionItem('tab', 'Bekleyen', keyAttr('pending')),
            left,
            top
          );
          return;
        case 'dm':
          service.change((s) => {
            const c = s.conversations.find((c) => c.id === id);
            if (c) delete c.hidden;
          });
          navDM(id);
          return;
        case 'group':
          groupForm();
          return;
        case 'discover':
          showSpaces();
          return;
        case 'retry-control':
          window.dispatchEvent(new Event('rendezvous-retry'));
          return;
        case 'retry-peer':
          await runPeer('sync');
          showNotice('Bağlantı yeniden deneniyor.');
          return;
        case 'cancel-join':
          service.cancelJoin(id);
          showSpaces();
          return;
        case 'open-server':
          navigate({ type: 'server', serverId: id });
          return;
        case 'channel': {
          const ch = visibleChannels(items).find((v) => v.id === id);
          if (!ch) return;
          chooseChannel(id);
          if (serverCan(items, 'me', 'connect', id) && ['voice', 'video', 'stage'].includes(ch.type))
            openCall({ id: ch.id, name: ch.name, serverId, video: ch.type === 'video' });
          return;
        }
        case 'close-dm': {
          service.change((s) => {
            const chat = s.conversations.find((c) => c.id === id);
            if (chat) chat.hidden = true;
          });
          if (route.conversationId === id) navigate({ type: 'home' });
          else render();
          return;
        }
        case 'dm-mark-read': {
          if (!s.conversations.some((c) => c.id === id)) return;
          const markers = read('unreadMarkers', {});
          delete markers['dm/' + id];
          write('unreadMarkers', markers);
          write(
            'inbox',
            read('inbox', []).map((entry) =>
              entry.destination?.conversationId === id ? { ...entry, read: true } : entry
            )
          );
          render();
          toast('Okundu olarak işaretlendi.');
          return;
        }
        case 'dm-toggle-mute': {
          service.change((s) => {
            const chat = s.conversations.find((c) => c.id === id);
            if (chat) chat.muted = !muted(chat.muted);
          });
          render();
          return;
        }
        case 'dm-mute-duration':
          chooseMute('dm', id);
          return;
        case 'member-roles': {
          if (!canManageMember(items, id)) return;
          const selected = new Set(memberRoles(items, id).map((r) => r.id));
          const choices = items.roles
            .map(
              (role) =>
                `<label><input type="checkbox" name="role" value="${x(role.id)}" ${selected.has(role.id) ? 'checked' : ''}> ${x(role.name)}</label>`
            )
            .join('');
          modal(
            'Rolleri Yönet',
            `<form data-form="member-roles" ${keyAttr(id)}><p>${x(getPerson(s, id).name)}</p>${choices}<footer><button class="sh-primary">Kaydet</button></footer></form>`
          );
          return;
        }
        case 'moderate-time':
        case 'moderate-kick':
        case 'moderate-ban': {
          if (!canManageMember(items, id)) return;
          const action =
            a === 'moderate-time'
              ? items.timeouts?.[id] > Date.now()
                ? 'untimeout'
                : 'timeout'
              : a.slice(9);
          const title = {
            timeout: 'Zaman Aşımı Uygula',
            untimeout: 'Zaman Aşımını Kaldır',
            ban: 'Sunucudan Yasakla',
            kick: 'Sunucudan At',
          }[action];
          const duration =
            action === 'timeout'
              ? '<label>Süre<select name="minutes"><option value="5">5 dakika</option><option value="10" selected>10 dakika</option><option value="60">1 saat</option><option value="1440">1 gün</option></select></label>'
              : '';
          modal(
            title,
            `<form data-form="moderate" ${keyAttr(id)} data-operation="${action}"><p>${x(getPerson(s, id).name)}</p>${duration}<footer>${btn('dismiss', 'Vazgeç')}<button class="sh-danger">${title}</button></footer></form>`
          );
          return;
        }
        case 'voice-person':
        case 'video-person': {
          if (!canMessagePerson(s, id)) return;
          const chat = service.conversation([id]);
          openCall({ id: chat, name: getPerson(s, id).name, video: a === 'video-person' });
          return;
        }
        case 'call-group':
        case 'video-group': {
          const chat = s.conversations.find((c) => c.id === id);
          if (chat && !chat.archived)
            openCall({ id: chat.id, name: convName(s, chat), video: a === 'video-group' });
          return;
        }
        case 'toggle-ignore': {
          const person = s.people[id];
          if (!person) return;
          const prefs = getPreferences(),
            list = prefs.ignoredUsers || [];
          const names = [person.id, person.username].map((s) => s.toLowerCase());
          savePreferences({
            ignoredUsers: ignoredPerson(person, prefs)
              ? list.filter((v) => typeof v === 'string' && !names.includes(v.trim().toLowerCase()))
              : [...list, person.username],
          });
          return;
        }
        case 'show-ignored':
          revealedIgnored.add(id);
          render();
          return;
        case 'person-note': {
          const dialog = modal(
            'Kişisel Not',
            `<form data-form="note" ${keyAttr(id)}><label>Yalnızca sen görebilirsin<textarea name="note" maxlength="256">${x(s.personNotes?.[id] || '')}</textarea></label><footer><button class="sh-primary">Kaydet</button></footer></form>`
          );
          dialog.querySelector('textarea').focus();
          return;
        }
        case 'confirm-remove':
        case 'confirm-block': {
          const title = a === 'confirm-remove' ? 'Arkadaşlıktan Çıkar' : 'Engelle';
          modal(
            title,
            `<p>${x(getPerson(s, id).name)} için bu işlemi onayla.</p><footer>${btn('dismiss', 'Vazgeç')}${btn(a === 'confirm-remove' ? 'remove-relation' : 'block', title, keyAttr(id), 'sh-danger')}</footer>`
          );
          return;
        }
        case 'copy-peer-code':
          await copyFriendCode();
          notify('Davet bağlantın kopyalandı.');
          confirmAction(b);
          return;
        case 'request-found-friend': {
          const person = foundFriends.find((result) => result.id === id);
          if (!person || requestBusy) return;
          requestBusy = true;
          try {
            await selectDirectoryPerson(person);
          } finally {
            requestBusy = false;
            render();
          }
          return;
        }
        case 'compact-peer-link': {
          const friend = isFriendLink(id),
            title = friend ? 'Arkadaş Ekle' : 'Sunucuya Katıl';
          modal(
            title,
            `<p>${friend ? 'Bu kullanıcıya bir arkadaşlık isteği göndermek ister misin?' : 'Bu sunucuya katılmak ister misin?'}</p><footer>${btn('confirm-peer-link', friend ? 'Arkadaşlık İsteği Gönder' : 'Katıl', keyAttr(id), 'sh-primary')}</footer>`
          );
          return;
        }
        case 'confirm-peer-link': {
          if (isFriendLink(id)) {
            await openFriendRequest(id);
            dismissPopup();
            return;
          }
          const joined = await setRoomChoice(id, true);
          dismissPopup();
          navigate({ type: 'server', serverId: joined });
          return;
        }
        case 'join-space-invite': {
          const invite = directInviteLink({ text: id });
          if (!invite) return;
          const joined = await setRoomChoice(invite.link, true);
          navigate({ type: 'server', serverId: joined });
          return;
        }
        case 'join-peer-room':
        case 'rejoin-peer-room': {
          await setRoomChoice(id, true);
          const group = service
            .read()
            .conversations.find((chat) => chat.embeddedRoom === id && !chat.archived);
          if (group) navDM(group.id);
          else if (a === 'rejoin-peer-room') showSpaces();
          else render();
          return;
        }
        case 'decline-peer-room':
          await setRoomChoice(id, false);
          render();
          return;
        case 'leave-peer-space':
        case 'leave-peer-group': {
          const rid = a === 'leave-peer-space' ? serverId : id;
          const room = peerState()?.rooms.find(
            (r) => r.id === rid && r.accepted && r.owner !== peerState()?.id
          );
          if (!room) return;
          const title = room.type === 'group' ? 'Gruptan Ayrıl' : 'Sunucudan Ayrıl';
          modal(
            title,
            `<p>${x(room.title)} üyeliğinden ayrılmak istiyor musun?</p><footer>${btn('dismiss', 'Vazgeç')}${btn('confirm-peer-leave', 'Ayrıl', keyAttr(rid), 'sh-danger')}</footer>`
          );
          return;
        }
        case 'confirm-peer-leave': {
          const active = callState?.active && callState.info;
          const callScope =
            active && (active.serverId ? 'server/' + active.serverId + '/' + active.id : 'dm/' + active.id);
          const endsCall = callScope && peerState()?.rooms.some((r) => r.id === id && r.local === callScope);
          await setRoomChoice(id, false);
          if (endsCall) (await import('./calls.js')).endCall(true);
          dismissPopup();
          navigate({ type: 'home' });
          return;
        }
        case 'start-dm':
          if (canMessagePerson(s, id)) navDM(service.conversation([id]));
          return;
        case 'mention-person': {
          const p = s.people[id];
          if (p?.username) putEmoji('@' + p.username + ' ');
          return;
        }
        case 'add-known-friend': {
          const peer = s.people[id];
          if (!peer?.endpoint || s.relations[id] === 'blocked') return;
          await runPeer('request', { code: 'turkcord:friend:' + peer.endpoint, note: '' });
          dismissPopup();
          render();
          toast('Arkadaşlık isteği gönderildi.');
          return;
        }
        case 'invite-person': {
          const peer = s.people[id];
          if (s.relations[id] !== 'friend' || !peer?.endpoint) return;
          modal(
            'Sunucuya Davet Et',
            `<form data-form="invite-person" ${keyAttr(id)}><p>${x(peer.name)} için bir sunucu seç.</p><label>Sunucu<select name="space">${ownedInviteSpaces(
              s
            )
              .map((room) => `<option value="${x(room.id)}">${x(room.name)}</option>`)
              .join(
                ''
              )}</select></label><footer><button class="sh-primary">Davet Gönder</button></footer></form>`
          );
          return;
        }
        case 'profile': {
          profile(id);
          if (!popup) return;
          popup.classList.add('sh-profile-pop');
          const card = popup.querySelector('section');
          const pos = Math.min(rect.right + 8, innerWidth - card.offsetWidth - 8);
          card.style.left = Math.max(8, pos) + 'px';
          card.style.top = Math.max(8, Math.min(rect.top, innerHeight - card.offsetHeight - 8)) + 'px';
          return;
        }
        case 'full-profile':
          profile(id, true);
          return;
        case 'customize':
          dismissPopup();
          openSettings('profile');
          return;
        case 'cancel-address':
          service.cancelAddress(id);
          render();
          return;
        case 'accept':
          if (s.people[id]?.endpoint) await networkRelation(id, 'friend');
          else service.relation(id, 'friend');
          dismissPopup();
          render();
          notify('İstek kabul edildi. Artık arkadaşsınız.');
          confirmAction(document.querySelector('#notice'));
          return;
        case 'remove-relation':
          if (s.people[id]?.endpoint) await networkRelation(id, 'none');
          else service.relation(id, 'none');
          dismissPopup();
          render();
          return;
        case 'block':
          if (s.people[id]?.endpoint) await networkRelation(id, 'blocked');
          else service.relation(id, 'blocked');
          dismissPopup();
          render();
          return;
        case 'person-menu':
          context(personItems(s, id), left, top);
          return;
        case 'members':
          if (home && dm?.people.length === 1) {
            profile(dm.people[0]);
            return;
          }
          closeThread();
          memberVisible = !memberVisible;
          aside = '';
          localStorage.setItem('signalhouse.members.visible', String(memberVisible));
          render();
          return;
        case 'pins':
        case 'threads':
        case 'search':
          closeThread();
          aside = aside === a ? '' : a;
          render();
          content.querySelector('.sh-message-filter')?.focus();
          return;
        case 'close-aside':
          aside = '';
          render();
          return;
        case 'earlier': {
          const first = visibleRows[0];
          if (first) pageCursors.push({ at: first.at, id: first.id });
          render(true);
          return;
        }
        case 'later': {
          if (pageCursors.length > 1) pageCursors.pop();
          render();
          return;
        }
        case 'jump': {
          if (b.dataset.scope !== k) {
            const [kind, id, room] = b.dataset.scope.split('/');
            navigate(
              kind === 'dm'
                ? { type: 'home', conversationId: id, messageId: b.dataset.key }
                : { type: 'server', serverId: id, channelId: room, messageId: b.dataset.key }
            );
            return;
          }
          if (!visibleRows.some((m) => m.id === id)) {
            const target = service.message(k, id);
            if (!target) return;
            pageCursors.push({ at: target.at, id: target.id + '~' });
            render();
          }
          const item = [...content.querySelectorAll('[data-message]')].find(
            (el) => el.dataset.message === id
          );
          item?.scrollIntoView({ block: 'center' });
          item?.animate([{ background: '#7376ce70' }, { background: 'transparent' }], { duration: 1400 });
          return;
        }
        case 'call':
        case 'video':
          if (home ? !canSendConversation(s, dm) : !c || !serverCan(items, 'me', 'connect', c.id)) return;
          openCall({
            id: home ? dm.id : c.id,
            name: home ? convName(s, dm) : c.name,
            serverId: home ? undefined : serverId,
            video: a === 'video',
          });
          return;
        case 'channel-delete':
        case 'channel-settings': {
          const { openChannelSettings } = await import('./channel-settings.js');
          if (!closed)
            openChannelSettings(serverId, id, {
              confirmDeletion: a === 'channel-delete',
              onClose: render,
              onDelete: (next) =>
                navChannel(info(service.read()).channels.some((ch) => ch.id === c?.id) ? c.id : next),
            });
          return;
        }
        case 'mention': {
          const box = content.querySelector('[name=body]'),
            match = box.value.slice(0, box.selectionStart).match(/@[\w.ığüşöç]*$/iu);
          if (match)
            box.setRangeText(
              '@' + (s.people[id]?.username || id) + ' ',
              box.selectionStart - match[0].length,
              box.selectionEnd,
              'end'
            );
          box.dispatchEvent(new Event('input', { bubbles: true }));
          box.focus();
          return;
        }
        case 'collapse': {
          const key = 'signalhouse.collapsed.' + serverId + id;
          localStorage.setItem(key, String(localStorage.getItem(key) !== 'true'));
          render();
          return;
        }
        case 'server-menu':
          context(
            spaceCommands(items)
              .map(([key, title]) => actionItem(key, title))
              .join(''),
            left,
            top
          );
          return;
        case 'toggle-mute':
          service.change((s) => {
            const room = info(s);
            if (id) {
              room.mutedChannels ??= {};
              room.mutedChannels[id] = !muted(room.mutedChannels[id]);
            } else room.muted = !muted(room.muted);
          });
          render();
          return;
        case 'mute-duration':
          chooseMute(id ? 'channel' : 'server', id);
          return;
        case 'mark-read':
          markSpacesRead([serverId], id);
          render();
          toast('Okundu olarak işaretlendi.');
          return;
        case 'privacy':
          modal(
            'Gizlilik Ayarları',
            `<form data-form="space-privacy"><label class="sh-check"><input name="dm" type="checkbox" ${items.allowMemberDM !== false ? 'checked' : ''}> Sunucu üyelerinden direkt mesajlara izin ver</label><footer><button class="sh-primary">Kaydet</button></footer></form>`
          );
          return;
        case 'channel-clone': {
          const original = items.channels.find((v) => v.id === id);
          if (!original) return;
          modal(
            'Kanalı Kopyala',
            `<form data-form="channel-clone" ${keyAttr(id)}><label>Kanal Adı<input name="name" required maxlength="100" value="${x(original.name)}"></label><footer><button class="sh-primary">Kanal Oluştur</button></footer></form>`
          );
          return;
        }
        case 'invite': {
          if (info(s)?.joinedByGrant) {
            showNotice('İmzalı davet bağlantısını alan sahibi oluşturabilir.');
            return;
          }
          const contacts = peerState()?.contacts.filter((c) => c.state === 'friend') || [];
          if (contacts.length) {
            modal(
              'Sunucuya Davet Et',
              `<form data-form="share-space"><label>Arkadaş seç<select name="member">${contacts.map((c) => `<option value="${x(c.actor)}">${x(c.name || c.id.slice(0, 12))}</option>`).join('')}</select></label><p>Seçtiğin kişi için imzalı kanal erişimi gönderilir.</p><footer><button class="sh-primary">Davet Gönder</button></footer></form>`
            );
            return;
          }
          if (peerState() && !hasDirectoryAdapter()) {
            modal(
              'Sunucuya Davet Et',
              `<p>Önce arkadaş bağlantını paylaş. Arkadaşlık isteği kabul edildiğinde buradan o kişiyi sunucuya davet edebilirsin.</p><footer>${btn('copy-peer-code', 'Arkadaş bağlantımı kopyala')}</footer>`
            );
            return;
          }
          const invite = service.change((s) => {
            const invite = createLocalInvite(info(s));
            if (id) invite.channelId = id;
            return invite;
          });
          window.dispatchEvent(new Event('rendezvous-spaces'));
          modal(
            'Sunucuya Davet Et',
            `<p>Bu davet kodu cihazında saklanır. Arkadaşlarının katılabilmesi için sunucu bağlantısı gerekir.</p><code>${getPreferences().streamer && getPreferences().streamerHideInvites ? '••••••••' : x(invite.id)}</code><footer>${btn('copy', 'Kodu Kopyala', keyAttr(invite.id))}</footer>`
          );
          return;
        }
        case 'new-channel':
          showChannelForm(false, id || 'text', '', b?.dataset.category || '');
          return;
        case 'edit-category': {
          const group = categoriesOf(items).find((g) => g.id === id);
          if (!group) return;
          const roleRows = (field, label) =>
            items.roles.length
              ? `<fieldset><legend>${label}</legend>${items.roles.map((role) => `<label class="sh-check"><input type="checkbox" name="${field}" value="${x(role.id)}" ${group[field]?.includes(role.id) ? 'checked' : ''}> ${x(role.name)}</label>`).join('')}</fieldset>`
              : '';
          modal(
            'Kategori Ayarları',
            `<form data-form="edit-category" ${keyAttr(id)}><label>Kategori Adı<input name="name" required maxlength="100" value="${x(group.name)}"></label><h3>İzinler</h3><label class="sh-check"><input type="checkbox" name="private" ${group.private ? 'checked' : ''}> Özel Kategori</label>${roleRows('viewerRoles', 'Kategoriyi Görüntüleyebilen Roller')}<label class="sh-check"><input type="checkbox" name="readOnly" ${group.readOnly ? 'checked' : ''}> Yalnızca yöneticiler mesaj gönderebilir</label>${roleRows('speakerRoles', 'Mesaj Gönderebilen Roller')}<footer><button class="sh-primary">Değişiklikleri Kaydet</button></footer></form>`
          );
          return;
        }
        case 'category':
          modal(
            'Kategori Oluştur',
            `<form data-form="category"><label>Kategori Adı<input name="name" required maxlength="100"></label><footer><button class="sh-primary">Kategori Oluştur</button></footer></form>`
          );
          return;
        case 'new-thread':
          showChannelForm(true, 'thread', id);
          return;
        case 'events':
          eventList();
          return;
        case 'rsvp':
          service.change((s) => {
            const ev = info(s).events.find((q) => q.id === id);
            ev.going = !ev.going;
          });
          eventList();
          return;
        case 'server-settings': {
          const { openServerSettings } = await import('./server-settings.js');
          if (!closed) openServerSettings(serverId, { onClose: render });
          return;
        }
        case 'notify': {
          const mode = id
            ? items.notificationOverrides?.[id] || ''
            : items.notifications || notificationModes[0];
          modal(
            'Bildirim Ayarları',
            `<form data-form="notify" ${keyAttr(id)}><label>Bildirim düzeyi<select name="mode">${id ? `<option value="" ${mode === '' ? 'selected' : ''}>Sunucu varsayılanı</option>` : ''}${notificationModes.map((v) => `<option ${v === mode ? 'selected' : ''}>${v}</option>`).join('')}</select></label>${id ? '' : `<label class="sh-check"><input type="checkbox" name="suppressEveryone" ${items.notificationOptions?.suppressEveryone ? 'checked' : ''}> @everyone ve @here bildirimlerini engelle</label>`}<footer><button class="sh-primary">Kaydet</button></footer></form>`
          );
          return;
        }
        case 'link':
          if (/^https?:\/\//i.test(id) && URL.canParse(id))
            modal(
              new URL(id).hostname,
              `<p class="sh-url">${x(id)}</p><footer>${btn('copy', 'Bağlantıyı Kopyala', keyAttr(id))}</footer>`
            );
          return;
        case 'copy': {
          await navigator.clipboard.writeText(id);
          dismissPopup();
          toast('Panoya kopyalandı.');
          return;
        }
        case 'copy-text':
        case 'copy-address': {
          const m = service.message(k, id);
          if (!m) return;
          await navigator.clipboard.writeText(a === 'copy-text' ? m.text : messageAddress(k, id));
          toast('Panoya kopyalandı.');
          return;
        }
        case 'go-to-message': {
          const target = parseMessageAddress(id),
            r = target?.route;
          if (
            !r ||
            (r.serverId && !serverCan(s.serverInfo[r.serverId], 'me', 'view', r.channelId)) ||
            !service.message(target.scope, r.messageId)
          )
            throw Error('Bu mesaj bu profilde bulunamadı.');
          navigate(r);
          return;
        }
        case 'show-spoiler':
          revealedSpoilers.add(id + '/' + b.dataset.part);
          render();
          return;
        case 'mark-unread':
          markUnread(s, id);
          return;
        case 'clear-marker': {
          const markers = read('unreadMarkers', {});
          delete markers[k];
          write('unreadMarkers', markers);
          write(
            'inbox',
            read('inbox', []).map((n) => (n.id === 'mark:' + k ? { ...n, read: true } : n))
          );
          render();
          return;
        }
        case 'reply':
          if (!canActOnMessage(s, k, 'reply')) return;
          replyId = id;
          render();
          content.querySelector('[name=body]')?.focus();
          return;
        case 'cancel-reply':
          replyId = '';
          render();
          return;
        case 'server-asset': {
          const asset = Object.values(items?.assets || {})
            .flat()
            .find((v) => v.id === id);
          if (!asset?.attachment) return;
          service.send(k, { text: '', attachment: asset.attachment, reply: replyId });
          replyId = '';
          render(true);
          return;
        }
        case 'emote':
        case 'emoji':
          context(
            `<div class="sh-emoji-grid">${reactionGlyphs.map((g) => actionItem(a === 'emote' ? 'reaction' : 'insert', reactionArt(g), keyAttr(id) + ` data-emoji="${g}"`)).join('')}</div>` +
              (a === 'emoji' && !home
                ? (items.assets?.emoji || [])
                    .map((v) => actionItem('server-asset', x(v.name), keyAttr(v.id)))
                    .join('')
                : ''),
            left,
            top
          );
          return;
        case 'reaction':
          service.messageAction(k, id, 'react', b.dataset.emoji);
          render();
          return;
        case 'insert':
          putEmoji(b.dataset.emoji);
          return;
        case 'stickers':
          context(
            `<div class="sh-sticker-grid">${['moon', 'sprout', 'spark', 'wave'].map((code) => actionItem('sticker', sticker(code), keyAttr(code))).join('')}</div>` +
              (!home
                ? (items.assets?.stickers || [])
                    .map((v) => actionItem('server-asset', x(v.name), keyAttr(v.id)))
                    .join('')
                : ''),
            left,
            top
          );
          return;
        case 'suggest-sticker': {
          const box = content.querySelector('[name=body]'),
            match = box?.value.slice(0, box.selectionStart).match(/:[\p{L}\w-]*$/u);
          if (!match || !getPreferences().stickerAutocomplete) return;
          const text =
            box.value.slice(0, box.selectionStart - match[0].length) + box.value.slice(box.selectionEnd);
          service.send(k, { text: text.trim(), sticker: id, reply: replyId });
          replyId = '';
          render(true);
          return;
        }
        case 'wave':
        case 'sticker':
          service.send(k, {
            text: '',
            sticker: a === 'wave' ? 'wave' : id,
            reply: a === 'wave' ? id : replyId,
          });
          replyId = '';
          render(true);
          return;
        case 'gif':
          modal(
            'GIF Seç',
            `<div class="sh-gif-grid">${['orbit', 'bloom', 'wave'].map((name, i) => btn('send-gif', `<img alt="${['Yörünge', 'Çiçek', 'Dalgalar'][i]}" data-builtin-gif="${name}">`, keyAttr(name))).join('')}</div>${btn('pick-gif', 'Dosyadan GIF Seç')}`
          );
          return;
        case 'send-gif':
          service.send(k, { text: '', animation: id, sticker: null, reply: replyId });
          replyId = '';
          dismissPopup();
          render(true);
          return;
        case 'pick-gif':
        case 'attach': {
          dismissPopup();
          const input = content.querySelector('.sh-file');
          if (input && !sending) {
            input.accept = a === 'pick-gif' ? 'image/gif' : '';
            input.click();
          }
          return;
        }
        case 'remove-file':
          if (!sending) {
            pendingFiles.splice(Number(id), 1);
            sendProgress = '';
            render();
          }
          return;
        case 'send':
          content.querySelector('.sh-composer').requestSubmit();
          return;
        case 'msg-menu':
          messageMenu(s, id, left, top);
          return;
        case 'forward':
          forwardDialog(s, service.message(k, id));
          return;
        case 'pin': {
          const msg = service.message(k, id);
          if (!msg || !canActOnMessage(s, k, 'pin')) return;
          const label = msg.pinned ? 'Sabitlemeyi Kaldır' : 'Mesajı Sabitle';
          modal(
            label,
            `<p>${msg.pinned ? 'Bu mesajın sabitlemesini kaldırmak' : 'Bu mesajı sabitlemek'} istiyor musun?</p><p class="sh-forward-preview">${x(spoilerPreview(msg.text).slice(0, 240) || 'Ekli mesaj')}</p><footer>${btn('dismiss', 'İptal Et')}${btn('pin-commit', label, keyAttr(id) + ` data-enabled="${!msg.pinned}"`, 'sh-primary')}</footer>`
          );
          return;
        }
        case 'pin-commit': {
          const msg = service.message(k, id);
          if (!msg || !canActOnMessage(s, k, 'pin')) return;
          if (Boolean(msg.pinned) !== (b.dataset.enabled === 'true')) service.messageAction(k, id, 'pin');
          dismissPopup();
          render();
          return;
        }
        case 'edit': {
          const m = service.message(k, id);
          modal(
            'Mesajı Düzenle',
            `<form data-form="edit" ${keyAttr(id)}><textarea name="body" required>${x(m.text)}</textarea><footer><button class="sh-primary">Kaydet</button></footer></form>`
          );
          return;
        }
        case 'confirm-delete':
          modal(
            'Mesajı Sil',
            `<p>Bu mesajı silmek istiyor musun?</p>${btn('delete', 'Mesajı Sil', keyAttr(id), 'sh-danger')}`
          );
          return;
        case 'delete': {
          const msg = service.message(k, id);
          service.messageAction(k, id, 'delete');
          dismissPopup();
          render();
          if (msg?.author === 'me' && msg.attachment && !attachmentInUse(service.read(), msg.attachment.key))
            await removeAttachment(msg.attachment.key);
          return;
        }
        case 'reveal-image': {
          const m = service.message(k, id);
          if (!m?.attachment || attachmentState(s, m) !== 'conceal') return;
          revealed.add(imageRevealKey(k, m));
          render();
          return;
        }
        case 'copy-file-name': {
          const m = service.message(k, id);
          if (m?.attachment && attachmentState(s, m) === 'show')
            await navigator.clipboard.writeText(m.attachment.name);
          return;
        }
        case 'preview-image':
        case 'preview-media':
        case 'download': {
          const m = service.message(k, id);
          if (!m?.attachment || attachmentState(s, m) !== 'show') return;
          const att = m.attachment,
            identity = imageRevealKey(k, m),
            preview = a !== 'download';
          if (preview && (!attachmentPreviewType(att) || !getPreferences().embeds)) return;
          if (transfers.has(identity)) return;
          transferErrors.delete(identity);
          updateTransfer(identity, id, att.remote ? 'Dosya indiriliyor…' : 'Dosya açılıyor…');
          let blob;
          try {
            blob =
              remotePreviews.get(identity) ||
              (att.remote
                ? await fetchFile(k, id, att, (done, total) =>
                    updateTransfer(
                      identity,
                      id,
                      'Dosya indiriliyor… ' + (total ? Math.round((done / total) * 100) : 100) + '%'
                    )
                  )
                : await loadAttachment(att.key));
            if (!blob) throw Error('Ek dosyası bulunamadı.');
          } catch (error) {
            transferErrors.set(identity, error.message);
            return;
          } finally {
            transfers.delete(identity);
            render();
          }
          const current = service.message(k, id),
            fresh = service.read();
          if (
            closed ||
            scope(fresh) !== k ||
            !current?.attachment ||
            imageRevealKey(k, current) !== imageRevealKey(k, m) ||
            attachmentState(fresh, current) !== 'show'
          )
            return;
          if (preview) {
            if (getPreferences().embeds) {
              rememberPreview(identity, blob);
              render();
            }
            return;
          }
          if (attachmentPreviewType(att) && getPreferences().embeds && blob.size <= AUTO_PREVIEW_BYTES) {
            rememberPreview(identity, blob);
            render();
          }
          downloadAttachmentBlob(blob, att.name);
          return;
        }
      }
    } catch (err) {
      showNotice(err.message);
    }
  }
  async function submit(e) {
    const f = e.target;
    if (!f.dataset.form) return;
    e.preventDefault();
    const s = service.read(),
      k = scope(s),
      d = new FormData(f);
    try {
      if (f.dataset.form === 'invite-person') {
        const fresh = service.read(),
          person = f.dataset.key,
          peer = fresh.people[person],
          source = String(d.get('space'));
        if (
          fresh.relations[person] !== 'friend' ||
          !peer?.endpoint ||
          !ownedInviteSpaces(fresh).some((r) => r.id === source)
        )
          throw Error('Bu daveti gönderme iznin yok.');
        dismissPopup();
        await sharePersonalInvite(source, person, peer.endpoint);
        return;
      }
      if (f.dataset.form === 'forward') {
        if (f.dataset.sending) return;
        const msg = service.message(k, f.dataset.key),
          destinations = [...new Set(d.getAll('destination'))];
        const available = new Set(forwardChoices(service.read()).map(([key]) => key));
        if (
          !canForward(s, msg) ||
          !destinations.length ||
          destinations.length > 5 ||
          destinations.some((key) => !available.has(key))
        )
          throw Error('Geçerli 1–5 sohbet seç.');
        f.dataset.sending = 'true';
        const submit = f.querySelector('button[type=submit],footer button');
        if (submit) submit.disabled = true;
        let attachment,
          completed = 0;
        try {
          if (msg.attachment) {
            const att = msg.attachment,
              blob = att.remote ? await fetchFile(k, msg.id, att) : await loadAttachment(att.key);
            if (!blob) throw Error('Ek dosyası bulunamadı.');
            attachment = await saveAttachment(new File([blob], att.name, { type: att.type }));
            if (att.sensitive) attachment.sensitive = true;
          }
          const fresh = service.read(),
            current = service.message(k, msg.id);
          if (
            closed ||
            !f.isConnected ||
            !canForward(fresh, current) ||
            JSON.stringify(current.attachment) !== JSON.stringify(msg.attachment)
          )
            throw Error('Kaynak mesaj artık kullanılamıyor.');
          const body = {
            text: forwardText(msg.text, d.get('note')),
            sticker: msg.sticker,
            animation: msg.animation,
            attachment,
          };
          for (const target of destinations) {
            if (
              target.startsWith('server/') &&
              peerState() &&
              !peerState().rooms.some((r) => r.local === target)
            ) {
              const space = target.split('/')[1],
                room = service.read().serverInfo[space];
              if (canManageSpace(room)) await publishSpace(space);
            }
            if (closed || !f.isConnected) throw Error('İletme penceresi kapandı.');
            service.send(target, body, { preserveDraft: true });
            completed++;
          }
        } catch (error) {
          if (attachment && !completed) await removeAttachment(attachment.key);
          if (completed) {
            dismissPopup();
            render();
            toast(`${completed} sohbet iletildi. ${error.message}`);
            return;
          }
          throw error;
        } finally {
          if (submit) submit.disabled = false;
          delete f.dataset.sending;
        }
        dismissPopup();
        render();
        toast('Mesaj iletildi.');
        return;
      }
      if (
        ['channel', 'category', 'edit-category', 'event', 'channel-clone'].includes(f.dataset.form) &&
        !canManageSpace(info(s))
      )
        throw Error('Bu alanı yönetme iznin yok.');
      switch (f.dataset.form) {
        case 'space-privacy':
          service.change((s) => {
            info(s).allowMemberDM = d.has('dm');
          });
          dismissPopup();
          return;
        case 'channel-clone': {
          const name = String(d.get('name')).trim();
          if (!name) throw Error('Bir kanal adı gir.');
          const channelId = service.change((s) => {
            const room = info(s),
              source = room.channels.find((ch) => ch.id === f.dataset.key);
            if (!source) throw Error('Kanal bulunamadı.');
            const fresh = { id: crypto.randomUUID(), name };
            for (const prop of [
              'type',
              'topic',
              'categoryId',
              'parent',
              'private',
              'viewerRoles',
              'readOnly',
              'speakerRoles',
              'slowMode',
            ])
              if (Object.hasOwn(source, prop)) fresh[prop] = structuredClone(source[prop]);
            room.channels.splice(room.channels.indexOf(source) + 1, 0, fresh);
            return fresh.id;
          });
          window.dispatchEvent(new Event('rendezvous-spaces'));
          navChannel(channelId);
          return;
        }
        case 'member-roles':
        case 'moderate': {
          const id = f.dataset.key;
          service.change((s) => {
            const room = info(s);
            if (!canManageMember(room, id)) throw Error('Bu üyeyi yönetme iznin yok.');
            if (f.dataset.form === 'member-roles') {
              assignRole(room, id, d.getAll('role'));
              recordAudit(room, 'member.roles', id);
            } else moderateMember(room, id, f.dataset.operation, Number(d.get('minutes') || 10));
          });
          dismissPopup();
          window.dispatchEvent(new Event('social-change'));
          window.dispatchEvent(new Event('rendezvous-spaces'));
          return;
        }
        case 'note': {
          const person = f.dataset.key;
          if (!Object.hasOwn(s.people, person)) return;
          service.change((s) => {
            const notes = (s.personNotes ??= {});
            const value = String(d.get('note') || '')
              .trim()
              .slice(0, 256);
            if (value) notes[person] = value;
            else delete notes[person];
          });
          profile(person, true);
          return;
        }
        case 'join': {
          const code = String(d.get('code')).trim();
          if (isSpaceLink(code)) await setRoomChoice(code, true);
          else service.queueJoin(code);
          showSpaces();
          return;
        }
        case 'share-space': {
          const member = String(d.get('member')),
            recipient = peerState()?.contacts.find((c) => c.actor === member && c.state === 'friend');
          if (!recipient) throw Error('Davet için onaylanmış bir arkadaş seç.');
          dismissPopup();
          await sharePersonalInvite(serverId, member, recipient.id);
          return;
        }
        case 'request': {
          const code = String(d.get('username')).trim();
          if (requestBusy || !code) return;
          requestQuery = code;
          requestBusy = true;
          foundFriends = [];
          flash = '';
          render();
          if (peerState()) {
            try {
              if (isFriendLink(code)) await openFriendRequest(code);
              else {
                const results = await runPeer('searchPeers', normalizeFriendQuery(code));
                if (closed) return;
                const exact = exactUsernameMatch(code, results);
                if (exact) await selectDirectoryPerson(exact);
                else {
                  foundFriends = results;
                  flash = results.length
                    ? 'İstek göndermek istediğin kişiyi seç.'
                    : 'Bu kullanıcı adıyla kimse bulunamadı. Yazımı kontrol et.';
                }
              }
            } catch (error) {
              flash = error.message;
            } finally {
              requestBusy = false;
              render();
            }
            return;
          }
          requestBusy = false;
          if (!hasDirectoryAdapter()) {
            flash = 'Bağlantı henüz hazır değil. Biraz sonra yeniden dene.';
            render();
            return;
          }
          const user = service.request(normalizeFriendQuery(code), '', self().username || 'me');
          requestQuery = '';
          flash = user + ' için istek bu cihazda sıraya alındı.';
          render();
          confirmAction(content.querySelector('.sh-request-status'));
          return;
        }
        case 'group':
          navDM(
            peerState()
              ? await makeGroup(d.getAll('people'), String(d.get('name')))
              : service.conversation(d.getAll('people'), String(d.get('name')))
          );
          return;
        case 'message': {
          if (sending) return;
          let text = String(d.get('body') || '');
          if (getPreferences().emojiConversion) text = text.replace(/(^|\s):\)(?=\s|$)/g, '$1🙂');
          if (!text.trim() && !pendingFiles.length) return;
          const selection = pendingFiles.slice(),
            reply = replyId;
          sending = true;
          sendProgress = selection.length ? 'Dosyalar hazırlanıyor…' : '';
          render();
          let sent = 0;
          try {
            if (!home && peerState() && !peerState().rooms.some((r) => r.local === k))
              await publishSpace(serverId);
            for (const row of selection.length ? selection : [null]) {
              let attachment;
              if (row) {
                sendProgress =
                  'Dosya hazırlanıyor ' + (sent + 1) + ' / ' + selection.length + ' · ' + row.file.name;
                render();
                attachment = await saveAttachment(row.file);
                if (row.sensitive && isImageAttachment(attachment)) attachment.sensitive = true;
              }
              try {
                service.send(
                  k,
                  { text: sent ? '' : text, attachment, reply: sent ? '' : reply },
                  { preserveDraft: sent > 0 }
                );
              } catch (error) {
                if (attachment) await removeAttachment(attachment.key);
                throw error;
              }
              sent++;
              pendingFiles.shift();
              replyId = '';
            }
            sendProgress = '';
          } catch (error) {
            sendProgress = (sent && selection.length ? sent + ' dosya gönderildi. ' : '') + error.message;
          } finally {
            sending = false;
            if (!closed) {
              render(true);
              content.querySelector('[name=body]')?.focus();
            }
          }
          return;
        }
        case 'edit-category': {
          const name = String(d.get('name')).trim();
          if (!name) throw Error('Bir kategori adı gir.');
          service.change((s) =>
            updateCategory(info(s), f.dataset.key, {
              name,
              private: d.has('private'),
              readOnly: d.has('readOnly'),
              viewerRoles: d.getAll('viewerRoles'),
              speakerRoles: d.getAll('speakerRoles'),
            })
          );
          window.dispatchEvent(new Event('rendezvous-spaces'));
          dismissPopup();
          render();
          return;
        }
        case 'category':
          service.change((s) => {
            (info(s).categories ??= []).push({ id: crypto.randomUUID(), name: d.get('name').trim() });
          });
          dismissPopup();
          render();
          return;
        case 'channel': {
          const created = service.channel(
            serverId,
            String(d.get('name')),
            String(d.get('type')),
            f.dataset.parent,
            d.has('category') ? String(d.get('category')) : channel(s)?.categoryId || ''
          );
          if (d.get('intro')?.trim())
            service.send('server/' + serverId + '/' + created, { text: d.get('intro') });
          if (f.dataset.origin) service.messageAction(k, f.dataset.origin, 'thread', created);
          chooseChannel(created);
          return;
        }
        case 'edit':
          service.messageAction(k, f.dataset.key, 'edit', String(d.get('body')));
          dismissPopup();
          render();
          return;
        case 'event':
          service.change((s) => {
            (info(s).events ??= []).push({
              id: crypto.randomUUID(),
              name: String(d.get('name')).trim(),
              at: new Date(d.get('at')).getTime(),
              going: true,
            });
          });
          eventList();
          return;

        case 'notify': {
          const mode = d.get('mode'),
            ch = f.dataset.key;
          if (mode !== '' && !notificationModes.includes(mode)) throw Error('Bildirim düzeyi geçersiz.');
          service.change((s) => {
            const room = info(s);
            if (ch) {
              if (!visibleChannels(room).some((c) => c.id === ch)) throw Error('Kanal bulunamadı.');
              room.notificationOverrides ??= {};
              if (mode === '') delete room.notificationOverrides[ch];
              else room.notificationOverrides[ch] = mode;
            } else {
              room.notifications = mode;
              (room.notificationOptions ??= {}).suppressEveryone = d.has('suppressEveryone');
            }
          });
          dismissPopup();
          render();
          return;
        }
        case 'mute-duration': {
          const expiry = muteExpiry(d.get('duration')),
            id = f.dataset.key;
          service.change((s) => {
            if (f.dataset.target === 'dm') {
              const dm = s.conversations.find((c) => c.id === id);
              if (!dm) throw Error('Sohbet bulunamadı.');
              dm.muted = expiry;
            } else {
              const room = info(s);
              if (!room) throw Error('Sunucu bulunamadı.');
              if (f.dataset.target === 'channel') {
                if (!visibleChannels(room).some((c) => c.id === id)) throw Error('Kanal bulunamadı.');
                (room.mutedChannels ??= {})[id] = expiry;
              } else if (f.dataset.target === 'server') room.muted = expiry;
            }
          });
          dismissPopup();
          render();
          return;
        }
      }
    } catch (err) {
      delete f.dataset.sending;
      if (f.dataset.form === 'request') {
        content.querySelector('.sh-request-status').textContent = err.message;
      } else showNotice(err.message);
    }
  }
  on(window, 'history-change', (event) => {
    if (!(event.detail?.remote || event.detail?.inbound)) return;
    const incoming = event.detail.scope;
    if (
      incoming?.startsWith('dm/') &&
      service.read().conversations.some((c) => c.hidden && 'dm/' + c.id === incoming)
    ) {
      service.change((s) => {
        delete s.conversations.find((c) => 'dm/' + c.id === incoming).hidden;
      });
      refreshSidebar();
    }
    if (threadPanel?.scope === incoming) {
      if (!threadPanel.refresh()) closeThread();
      return;
    }
    if (incoming !== scope(service.read())) return;
    const box = content.querySelector('[name=body]'),
      selection = box === document.activeElement && [box.selectionStart, box.selectionEnd];
    render();
    if (selection) {
      const next = content.querySelector('[name=body]');
      next?.focus({ preventScroll: true });
      next?.setSelectionRange(...selection);
    }
  });
  const roots = [sidebar, header, content];
  for (const [i, el] of roots.entries()) {
    el.classList.add(['sh-social-side', 'sh-social-top', 'sh-social-main'][i]);
    on(el, 'click', handle);
  }
  on(content, 'submit', submit);
  const refreshSidebar = () => {
    const s = service.read(),
      next = side(s);
    if (next !== sidebarMarkup) {
      const scroll = sidebar.querySelector('.sh-side-scroll')?.scrollTop || 0;
      sidebarMarkup = next;
      sidebar.innerHTML = next;
      sidebar.querySelector('.sh-side-scroll').scrollTop = scroll;
    }
    const panel = content.querySelector('.sh-members');
    if (panel && !route.call) {
      const nextMembers = members(s);
      if (nextMembers !== memberMarkup) {
        const scroll = panel.scrollTop;
        memberMarkup = nextMembers;
        panel.outerHTML = nextMembers;
        content.querySelector('.sh-members').scrollTop = scroll;
      }
    }
  };
  const refreshPreferences = () => (route.call ? refreshSidebar() : render());
  on(window, 'profile-change', refreshPreferences);
  on(window, 'call-change', refreshSidebar);
  let knownRelations = JSON.stringify(service.stored().relations);
  function refreshPermissions() {
    threadPanel?.resetReveals();
    revealedSpoilers.clear();
    revealedIgnored.clear();
    revealed.clear();
    remotePreviews.clear();
    refreshPreferences();
  }
  on(window, 'social-change', () => {
    const relations = JSON.stringify(service.stored().relations);
    if (relations === knownRelations) refreshPreferences();
    else {
      knownRelations = relations;
      refreshPermissions();
    }
  });
  on(window, 'settings-change', refreshPermissions);
  on(content, 'input', (e) => {
    const v = e.target.value;
    if (e.target.name === 'sensitive' && pendingFiles[Number(e.target.dataset.fileIndex)])
      pendingFiles[Number(e.target.dataset.fileIndex)].sensitive = e.target.checked;
    if (e.target.name === 'username') {
      requestQuery = v;
      const b = e.target.form.querySelector('button');
      b.disabled = requestBusy || !v.trim();
      if (foundFriends.length || flash) {
        foundFriends = [];
        flash = '';
        render();
      }
    }
    if (e.target.name === 'body') {
      service.change((s) => {
        s.drafts[scope(s)] = v;
      });
      e.target.style.height = 'auto';
      e.target.style.height = Math.min(e.target.scrollHeight, 150) + 'px';
      mentionSuggest(e.target);
    }
    if (e.target.classList.contains('sh-filter')) {
      relationSearch = v;
      content.querySelector('.sh-friend-list').innerHTML = peopleRows(service.read());
    }
    if (e.target.classList.contains('sh-message-filter')) {
      search = v;
      const s = service.read();
      content.querySelector('.sh-results').innerHTML = results(s, s.messages[scope(s)] || []);
    }
  });
  on(content, 'change', (e) => {
    if (e.target.classList.contains('sh-file') && e.target.files.length) queueFiles(e.target.files);
  });
  on(content, 'dragover', (e) => {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = content.querySelector('form.sh-composer') && !sending ? 'copy' : 'none';
    }
  });
  on(content, 'drop', (e) => {
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      if (!e.target.closest('.sh-thread-panel')) queueFiles(e.dataTransfer.files);
    }
  });
  on(content, 'paste', (e) => {
    if (e.target.matches('form.sh-composer textarea') && e.clipboardData?.files?.length) {
      e.preventDefault();
      queueFiles(e.clipboardData.files);
    }
  });
  on(content, 'keydown', (e) => {
    if (e.target.name === 'body' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      e.target.form.requestSubmit();
    }
  });
  on(window, 'space-command', (e) => {
    if (home || e.detail?.serverId !== serverId) return;
    const rect = sidebar.getBoundingClientRect();
    if (spaceCommands(info(service.read())).some(([key]) => key === e.detail.command))
      void runCommand(e.detail.command, '', rect);
  });
  on(window, 'call-person-profile', (e) => {
    const person = e.detail?.person,
      s = service.read();
    if (callState?.active && (person === 'me' || Object.hasOwn(s.people, person))) profile(person, true);
  });
  function channelContext(e) {
    if (home || e.defaultPrevented) return;
    const atKeyboard = e.type === 'keydown' || (!e.clientX && !e.clientY);
    const origin = e.target.closest('button,.sh-channel-heading');
    const bounds = origin?.getBoundingClientRect();
    const left = atKeyboard ? (bounds?.left || 0) + 8 : e.clientX,
      top = atKeyboard ? (bounds?.top || 0) + 8 : e.clientY;
    const participant = e.target.closest('.sh-call-member');
    if (participant) {
      e.preventDefault();
      if (localCallScope() === participant.dataset.callScope)
        window.dispatchEvent(
          new CustomEvent('call-participant-menu', {
            detail: { person: participant.dataset.key, anchor: participant, x: left, y: top },
          })
        );
      else context(personItems(service.read(), participant.dataset.key), left, top);
      return;
    }
    if (e.target.closest('.sh-server-head')) {
      e.preventDefault();
      const room = info(service.read());
      context(
        spaceCommands(room)
          .map(([key, title]) => actionItem(key, title))
          .join(''),
        left,
        top
      );
      return;
    }
    const heading = e.target.closest('.sh-channel-heading');
    if (heading) {
      e.preventDefault();
      const room = info(service.read()),
        id = heading.dataset.category;
      const group = categoriesOf(room).find((g) => g.id === id);
      if (!group) return;
      const actions = [
        actionItem('collapse', 'Kategoriyi Daralt / Genişlet', keyAttr(group.storageKey || id)),
      ];
      if (canManageSpace(room))
        actions.push(
          actionItem(
            'new-channel',
            'Kanal Oluştur',
            keyAttr(id === 'voice' ? 'voice' : 'text') + ` data-category="${x(id)}"`
          ),
          actionItem('edit-category', 'Kategori Düzenle', keyAttr(id))
        );
      context(actions.join(''), left, top);
      return;
    }
    const row = e.target.closest('.sh-channel-wrap'),
      target = row?.querySelector('[data-social=channel]');
    if (!target) return;
    e.preventDefault();
    const id = target.dataset.key,
      room = info(service.read()),
      attr = keyAttr(id);
    if (!visibleChannels(room).some((c) => c.id === id)) return;
    const choices = [
      ['mark-read', 'Okundu Olarak İşaretle'],
      ['toggle-mute', muted(room.mutedChannels?.[id]) ? 'Kanalın Susturmasını Kaldır' : 'Kanalı Sustur'],
      ['mute-duration', 'Susturma Süresi'],
      ['notify', 'Bildirim Ayarları'],
    ];
    if (canManageSpace(room))
      choices.push(
        ['invite', 'Davet Oluştur'],
        ['channel-settings', 'Kanalı Düzenle'],
        ['channel-clone', 'Kanalı Kopyala'],
        ['channel-delete', 'Kanalı Sil']
      );
    if (getPreferences().developerMode) choices.push(['copy', 'Kanal Kimliğini Kopyala']);
    context(
      choices
        .map(([key, title]) => actionItem(key, title, attr, key === 'channel-delete' ? 'danger' : ''))
        .join(''),
      left,
      top
    );
    menuOrigin = origin;
  }
  on(sidebar, 'contextmenu', channelContext);
  on(sidebar, 'keydown', (e) => {
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) channelContext(e);
  });
  function contextual(e) {
    if (e.defaultPrevented) return;
    const target = e.target.closest('[data-social=dm],[data-social=profile],.sh-friend-row,[data-message]');
    if (!target) return;
    const rect = target.getBoundingClientRect(),
      atKeyboard = e.type === 'keydown' || (!e.clientX && !e.clientY);
    const left = atKeyboard ? rect.left + 8 : e.clientX,
      top = atKeyboard ? rect.top + 8 : e.clientY,
      s = service.read();
    const person = target.matches('.sh-friend-row')
      ? target.querySelector('[data-social=profile]')
      : target.matches('[data-social=profile]')
        ? target
        : null;
    if (person) {
      e.preventDefault();
      context(personItems(s, person.dataset.key), left, top);
    } else if (target.dataset.social === 'dm') {
      e.preventDefault();
      conversationMenu(s, target.dataset.key, left, top);
    } else if (target.dataset.message) {
      e.preventDefault();
      messageMenu(s, target.dataset.message, left, top);
    }
    if (e.defaultPrevented) menuOrigin = person || target;
  }
  for (const root of [content, sidebar]) {
    on(root, 'contextmenu', contextual);
    on(root, 'keydown', (e) => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) contextual(e);
    });
  }
  on(content, 'keydown', (e) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.target.matches('input,textarea,select,[contenteditable=true]')
    )
      return;
    if (!e.target.matches('[data-message]')) return;
    const row = e.target,
      id = row.dataset.message,
      s = service.read(),
      key = scope(s);
    if (e.altKey && e.key === 'Enter') {
      e.preventDefault();
      markUnread(s, id);
      return;
    }
    if (e.ctrlKey && e.code === 'KeyC' && !window.getSelection()?.toString()) {
      const msg = service.message(key, id);
      if (msg?.text) {
        e.preventDefault();
        void navigator.clipboard.writeText(msg.text).then(
          () => toast('Panoya kopyalandı.'),
          () => toast('Kopyalanamadı.')
        );
      }
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const rows = [...content.querySelectorAll('[data-message]')],
        next = rows[rows.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        e.preventDefault();
        next.focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      content.querySelector('[name=body]')?.focus();
      return;
    }
    const action = { r: 'reply', '+': 'emote', p: 'pin', e: 'edit', Backspace: 'confirm-delete' }[e.key];
    if (!action) return;
    e.preventDefault();
    const pos = row.getBoundingClientRect();
    messageMenu(s, id, pos.left + 8, pos.top + 8);
    const item = menu?.querySelector('[data-social="' + action + '"]');
    if (item) item.click();
    else dismissMenu();
  });
  on(document, 'keydown', (e) => {
    if (
      e.defaultPrevented ||
      route.call ||
      popup ||
      menu ||
      document.querySelector('[aria-modal=true]') ||
      !e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      e.metaKey
    )
      return;
    const action = { KeyF: 'search', KeyE: 'emoji', KeyG: 'gif' }[e.code];
    if (!action) return;
    const button = (action === 'search' ? header : content).querySelector('[data-social="' + action + '"]');
    if (button) {
      e.preventDefault();
      button.click();
    }
  });
  on(document, 'pointerdown', (e) => {
    if (menu && !menu.contains(e.target)) dismissMenu();
    if (popup?.classList.contains('sh-profile-pop') && !popup.contains(e.target)) dismissPopup();
  });
  on(document, 'keydown', (e) => {
    if (e.key === 'Escape') {
      if (menu) {
        e.preventDefault();
        e.stopImmediatePropagation();
        dismissMenu();
        menuOrigin?.focus?.({ preventScroll: true });
      } else if (popup) {
        e.stopImmediatePropagation();
        dismissPopup();
      } else if (aside) {
        aside = '';
        render();
      }
    }
    if (popup && e.key === 'Tab') {
      const cells = [...popup.querySelectorAll('button:not(:disabled),input,select,textarea')].filter(
        (el) => el.offsetParent
      );
      if (!cells.length) return;
      const first = cells[0],
        last = cells.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
  render();
  if (route.messageId) {
    if (!visibleRows.some((m) => m.id === route.messageId)) {
      const msg = service.message(scope(service.read()), route.messageId);
      if (msg) {
        pageCursors.push({ at: msg.at, id: msg.id + '~' });
        render();
      }
    }
    const m = [...content.querySelectorAll('[data-message]')].find(
      (el) => el.dataset.message === route.messageId
    );
    m?.scrollIntoView({ block: 'center' });
  }
  return () => {
    closed = true;
    closeThread(false);
    events.abort();
    dismissMenu();
    dismissPopup();
    for (const view of previewNodes.values()) view.dispose();
    previewNodes.clear();
    remotePreviews.clear();
    for (const [i, el] of roots.entries())
      el.classList.remove(['sh-social-side', 'sh-social-top', 'sh-social-main'][i]);
  };
}
