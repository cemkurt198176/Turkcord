import { t, getLanguage } from './i18n.js';
import { peerState, runPeer, publishSpace } from './embedded-peers.js';
import { spaceLink } from './peer-links.mjs';
import { modal, el, textButton, avatar, glyph } from './ui.js';
import { getPreferences } from './settings-store.js';
import { confirmAction } from './action-feedback.js';
import { getSocialService } from './social-service.mjs';
import { listServers } from './state.js';
import { copyFriendCode } from './peer-settings.js';
import { emblemImage } from './brand.js';
import { eligibleInviteSpaces, inviteRoster, currentInviteGrant, matchesInvite } from './invite-roster.mjs';
import { changeSpaceAccess, spaceAccess } from './space-governance.js';

function inviteDialog(title, icon, variant) {
  const dialog = modal(title);
  dialog.box.classList.add('tc-invite', variant);
  dialog.box.querySelector('h2').prepend(glyph(icon, 21));
  const error = el('p', 'tc-invite-error');
  error.setAttribute('role', 'alert');
  return { ...dialog, error };
}

function button(label, icon, onClick, style = '') {
  const b = textButton(label, onClick, style);
  b.prepend(glyph(icon, 16));
  return b;
}

function copyButton(label, write, error, action, style = 'primary') {
  const copy = button(
    label,
    'copy',
    async () => {
      copy.disabled = true;
      error.textContent = '';
      try {
        await write();
        if (!copy.isConnected) return;
        copy.replaceChildren(glyph('check', 17), t('Kopyalandı'));
        confirmAction(copy);
      } catch {
        copy.replaceChildren(glyph('copy', 16), label);
        error.textContent = t('Panoya kopyalanamadı. Tekrar dene.');
      } finally {
        copy.disabled = false;
      }
    },
    style
  );
  copy.dataset.social = action;
  return copy;
}

function linkCode(link) {
  const prefs = getPreferences();
  return el('code', 'tc-invite-code', prefs.streamer && prefs.streamerHideInvites ? '••••••••' : link);
}

export function showLocalInvite(code) {
  const { body, error } = inviteDialog(t('Sunucuya Davet Et'), 'user-round-plus', 'tc-invite-link');
  const copy = copyButton(t('Kodu Kopyala'), () => navigator.clipboard.writeText(code), error, 'copy');
  body.append(
    el('p', '', t('Kod bu cihazda saklanır. Arkadaşlarının katılabilmesi için sunucu bağlantısı gerekir.')),
    linkCode(code),
    copy,
    error
  );
  copy.focus();
}

const readState = (service) => service.stored?.() ?? service.read();

export async function sharePersonalInvite(source, member, recipient, service = getSocialService()) {
  // Publishing can remount the workspace. Keep the operation in an application dialog.
  const { body, layer, error } = inviteDialog(t('Kişisel Davet Bağlantısı'), 'send', 'tc-invite-link');
  const status = el('p', '', t('Davet hazırlanıyor…'));
  const controls = el('div', 'tc-invite-controls');
  status.setAttribute('role', 'status');
  body.append(status, controls, error);
  const grant = () => currentInviteGrant(readState(service), peerState(), source, member, recipient);
  let room;
  let sent = false;

  function linkButton(label, link, action, style) {
    return copyButton(label, () => navigator.clipboard.writeText(link), error, action, style);
  }

  function showShortLink() {
    const link = spaceLink(room.id);
    status.textContent = sent
      ? t('Davet sohbete eklendi. Arkadaşın bağlantı kurduğunda katılabilir.')
      : t('Erişim hazır ama mesaj gönderilemedi. Tekrar dene veya bağlantıyı arkadaşınla paylaş.');
    error.textContent = '';
    const copy = linkButton(t('Bağlantıyı Kopyala'), link, 'copy-room-invite');
    const offline = button(t('Çevrimdışı Davet Bağlantısı'), 'lock', () => display(0));
    offline.dataset.social = 'show-offline-room-invite';
    controls.replaceChildren(linkCode(link), copy, offline);
    if (!sent) controls.append(button(t('Mesajı Yeniden Gönder'), 'send', send));
    copy.focus();
  }

  async function display(page) {
    const previous = status.textContent;
    status.textContent = t('Çevrimdışı davet hazırlanıyor…');
    error.textContent = '';
    controls.inert = true;
    try {
      const invite = await runPeer('roomInvite', { id: room.id, recipient, page });
      if (!layer.isConnected) return;
      const expiry = new Date(invite.expires).toLocaleString(getLanguage());
      status.textContent = t('Arkadaşın sen çevrimdışıyken de katılabilir. Bağlantı {expiry} tarihine kadar geçerli.', { expiry });
      if (invite.pages > 1)
        status.textContent += ` ${t('Bölüm {value} / {pages} · {channels} kanal. Arkadaşın her bölümü ayrı ayrı açmalı.', { value: page + 1, pages: invite.pages, channels: invite.channels })}`;
      const copy = linkButton(
        invite.shortLink ? t('Kısa Davet Kodunu Kopyala') : t('Çevrimdışı Bağlantıyı Kopyala'),
        invite.shortLink || invite.link,
        'copy-offline-room-invite'
      );
      controls.replaceChildren(copy);
      if (invite.shortLink) {
        controls.prepend(linkCode(invite.shortLink));
        controls.append(
          linkButton(t('Tam Şifreli Bağlantıyı Kopyala'), invite.link, 'copy-full-room-invite', '')
        );
      }
      const nav = el('footer');
      if (page > 0) nav.append(button(t('Önceki bölüm'), 'arrow-left', () => display(page - 1)));
      if (page + 1 < invite.pages)
        nav.append(button(t('Sonraki bölüm'), 'arrow-right', () => display(page + 1)));
      if (nav.childElementCount) controls.append(nav);
      controls.append(button(t('Kısa bağlantıya dön'), 'arrow-left', showShortLink));
      controls.inert = false;
      copy.focus();
    } catch (e) {
      status.textContent = previous;
      error.textContent = e.message;
      controls.inert = false;
    }
  }

  async function send() {
    controls.replaceChildren();
    error.textContent = '';
    status.textContent = t('Davet gönderiliyor…');
    try {
      room = grant();
      if (!room) throw Error(t('Bu davet artık gönderilemiyor. Üyelik veya izinler değişti.'));
      const message = await runPeer('sendRoomInvite', { id: room.id, recipient });
      sent = true;
      window.dispatchEvent(new CustomEvent('history-change', { detail: { scope: message.scope } }));
      if (layer.isConnected) {
        showShortLink();
        confirmAction(status);
      }
    } catch (e) {
      if (!layer.isConnected) return;
      if (room && !sent && grant()) showShortLink();
      else status.textContent = e.message;
    }
  }

  try {
    const roster = inviteRoster(readState(service), peerState(), source);
    if (!roster.contacts.some((c) => c.actor === member && c.id === recipient))
      throw Error(roster.reason ? t(roster.reason) : t('Bu arkadaş artık davet edilemiyor.'));
    const space = readState(service).serverInfo[source];
    if (space?.joinedByGrant || !spaceAccess(space).admin) {
      const result = await changeSpaceAccess(space, 'invite', recipient, source);
      if (layer.isConnected) {
        status.textContent = result.status === 'queued'
          ? t('Davet sıraya alındı. Sunucu sahibi bağlandığında arkadaşına gönderilecek.')
          : t('Davet sohbete eklendi. Arkadaşın bağlantı kurduğunda katılabilir.');
        confirmAction(status);
      }
      return;
    }
    await publishSpace(source, [member]);
    await send();
  } catch (e) {
    status.textContent = e.message;
  }
}

function identity(item, isServer) {
  const face = avatar(item, isServer ? 'tc-invite-server' : '');
  face.setAttribute('aria-hidden', 'true');
  if (isServer && item.emblem && !item.icon) face.replaceChildren(emblemImage(item.emblem));
  const name = el('strong', '', item.name);
  name.title = item.name;
  name.dir = 'auto';
  const details = el('span', 'tc-invite-identity');
  details.append(name);
  if (!isServer && item.username) details.append(el('small', '', '@' + item.username));
  return [face, details];
}

function picker({ source, actor, endpoint, service }) {
  const reverse = !!actor;
  const dialog = inviteDialog(t('Sunucuya Davet Et'), 'user-round-plus', 'tc-invite-picker');
  const { body, error, layer } = dialog;
  const context = el('div', 'tc-invite-context');
  const search = el('div', 'tc-invite-search');
  const input = el('input');
  input.type = 'search';
  input.placeholder = reverse ? t('Sunucu ara') : t('Ad veya kullanıcı adı ara');
  input.setAttribute('aria-label', input.placeholder);
  input.autocomplete = 'off';
  search.append(glyph('search', 17), input);
  const count = el('div', 'tc-invite-count');
  count.setAttribute('role', 'status');
  const list = el('ul', 'tc-invite-list');
  list.setAttribute('aria-label', reverse ? t('Sunucular') : t('Arkadaşlar'));
  const empty = el('div', 'tc-invite-empty');
  const note = el('footer', 'tc-invite-note');
  note.append(glyph('lock', 14), t('Kişisel davet özel mesajla gönderilir.'));
  body.append(context, search, count, list, empty, note, error);

  let choices = [];
  let reason = '';
  let noFriends = false;

  function invite(item) {
    if (!layer.isConnected) return;
    dialog.close();
    void sharePersonalInvite(
      reverse ? item.id : source,
      reverse ? actor : item.actor,
      reverse ? endpoint : item.id,
      service
    );
  }

  function render() {
    const focus = list.contains(document.activeElement) && document.activeElement.dataset;
    const matches = choices.filter((item) => matchesInvite(item, input.value));
    const show = choices.length > 0;
    count.hidden = search.hidden = note.hidden = !show;
    list.hidden = !matches.length;
    empty.hidden = !!matches.length;
    count.textContent = show ? (reverse ? t('Sunucular') : t('Arkadaşlar')) + ' · ' + matches.length : '';
    list.replaceChildren();
    empty.replaceChildren();
    if (!matches.length) {
      const message = show ? t('Aramanla eşleşen sonuç yok.') : reason;
      const text = el('p', '', message);
      text.setAttribute('role', 'status');
      empty.append(glyph(show ? 'search' : 'users', 25), text);
      if (noFriends)
        empty.append(
          copyButton(t('Arkadaş bağlantımı kopyala'), () => copyFriendCode(), error, 'copy-peer-code')
        );
    }
    const key = reverse ? 'inviteSpace' : 'inviteMember';
    let selected;
    for (const item of matches) {
      const row = el('li', 'tc-invite-row');
      const action = button(t('Davet Et'), 'send', () => invite(item), 'primary');
      action.dataset[key] = reverse ? item.id : item.actor;
      action.setAttribute('aria-label', item.name + ` ${t('· Davet Et')}`);
      row.append(...identity(item, reverse), action);
      list.append(row);
      if (focus && focus[key] === action.dataset[key]) selected = action;
    }
    if (focus) (selected || (show ? input : dialog.box.querySelector('button'))).focus();
  }

  function refresh() {
    const state = readState(service);
    const servers = listServers();
    const snapshot = peerState();
    const target = reverse ? state.people[actor] : servers.find((s) => s.id === source);
    context.replaceChildren();
    if (target) context.append(...identity(target, !reverse));
    context.hidden = !target;
    if (reverse) {
      choices = eligibleInviteSpaces(state, snapshot, servers, actor, endpoint);
      reason = t('Bu arkadaşını davet edebileceğin bir sunucu yok.');
    } else {
      const roster = inviteRoster(state, snapshot, source);
      choices = roster.contacts.map((c) => ({
        ...state.people[c.actor],
        ...c.profile,
        actor: c.actor,
        id: c.id,
        name: c.profile?.name || state.people[c.actor]?.name || c.name || c.id.slice(0, 12),
      }));
      reason = roster.reason ? t(roster.reason) : '';
      noFriends = roster.noFriends;
    }
    choices.sort((a, b) => a.name.localeCompare(b.name, getLanguage()));
    render();
  }

  input.addEventListener('input', render);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') list.querySelector('button')?.focus();
  });
  const events = new AbortController();
  for (const type of ['social-change', 'servers-change', 'rendezvous-spaces'])
    window.addEventListener(type, refresh, { signal: events.signal });
  layer.addEventListener('dismiss', () => events.abort(), { once: true });
  refresh();
  if (choices.length) input.focus();
}

export function openSpaceInvitePicker(source, service = getSocialService()) {
  picker({ source, service });
}

export function openFriendInvitePicker(actor, endpoint, service = getSocialService()) {
  picker({ actor, endpoint, service });
}
