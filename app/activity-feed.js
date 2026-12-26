import { t, getLanguage } from './i18n.js';
import { getProfile, read, write } from './state.js';
import { getPreferences } from './settings-store.js';
import { getSocialService } from './social-service.mjs';
import { el, textButton, modal } from './ui.js';
import { playSound } from './media-engine.js';
import {
  serverAlertsEnabled,
  muted,
  notificationMention,
  spoilerPreview,
  ignoredPerson,
} from './chat-interactions.js';
import { serverCan } from './server-policy.js';
import { shouldSpeak, speakLocally } from './speech-notifications.mjs';

function visible(state, destination) {
  if (destination.serverId)
    return serverCan(state.serverInfo[destination.serverId], 'me', 'view', destination.channelId);
  return !destination.conversationId || state.conversations.some((c) => c.id === destination.conversationId);
}

export function observeIncoming(event, result, currentRoute) {
  if (!['posted', 'inbox', 'requests', 'pending', 'friend'].includes(result)) return;
  const state = getSocialService().read(),
    person = state.people[event.person];
  const destination =
    event.type === 'channel.message'
      ? { type: 'server', serverId: event.serverId, channelId: event.channelId }
      : result === 'pending' && !event.conversationId
        ? { type: 'home', tab: 'pending' }
        : result === 'requests'
          ? { type: 'home', tab: 'all' }
          : {
              type: 'home',
              conversationId:
                event.conversationId ||
                state.conversations.find((c) => c.people.length === 1 && c.people[0] === event.person)?.id,
            };
  if (!visible(state, destination)) return;
  const words = {
    pending: t('Arkadaşlık isteği'),
    friend: t('Arkadaşlık isteğini kabul etti'),
    requests: t('Mesaj isteği'),
  };
  const message = words[result] || spoilerPreview(event.text),
    personName = person?.name || t('Üye'),
    prefs = getPreferences();
  if (ignoredPerson(person, prefs)) return;
  const room = state.serverInfo[destination.serverId];
  const mention = notificationMention(message, getProfile().username, room);
  const entry = {
    id: event.id,
    personId: event.person,
    personName,
    message,
    time: Date.now(),
    destination,
    mention,
    read: false,
  };
  const selected = destination.conversationId
    ? destination.conversationId === currentRoute.conversationId
    : destination.channelId &&
      currentRoute.serverId === destination.serverId &&
      (currentRoute.channelId || document.querySelector('#sidebar .sh-channel.selected')?.dataset.key) ===
        destination.channelId;
  const onScreen = document.hasFocus() && selected;
  const conversation = state.conversations.find((c) => c.id === destination.conversationId);
  const alerts =
    serverAlertsEnabled(state.serverInfo[destination.serverId], destination.channelId, mention) &&
    !muted(conversation?.muted);
  if (onScreen || !alerts) entry.read = true;
  write('inbox', [entry, ...read('inbox', []).filter((n) => n.id !== entry.id)].slice(0, 200));
  if (!alerts) return;
  if (destination.serverId && !onScreen) {
    const unread = read('guildUnread', {});
    unread[destination.serverId] = (unread[destination.serverId] || 0) + 1;
    write('guildUnread', unread);
  }
  if (
    shouldSpeak(prefs, {
      message: ['posted', 'inbox'].includes(result),
      selected,
      status: getProfile().status,
    })
  )
    speakLocally(personName + ' dedi ki: ' + message, prefs.speechRate);
  if ((onScreen && !prefs.currentChat) || getProfile().status === 'dnd') return;
  if (prefs.messageSound && !prefs.muteNotifications && !(prefs.streamer && prefs.streamerMute))
    void playSound('message').catch(() => {});
  if (!document.hasFocus() && !(prefs.streamer && prefs.streamerQuiet))
    void window.desktop?.notify({
      title: personName,
      body:
        prefs.notificationPreview && !(prefs.streamer && prefs.streamerHideInfo) ? message : t('Yeni etkinlik'),
      toast: prefs.desktopNotifications,
      flash: prefs.taskbarFlash,
    });
}
export function showInbox(navigate, initialMode = 'all') {
  const m = modal(t('Gelen Kutusu')),
    tabs = el('div', 'inbox-tabs'),
    items = el('div', 'inbox-list');
  m.body.append(tabs, items);
  let mode = initialMode;
  function render() {
    const state = getSocialService().read(),
      entries = read('inbox', []).filter(
        (n) => visible(state, n.destination) && !ignoredPerson(state.people[n.personId], getPreferences())
      );
    tabs.replaceChildren();
    for (const [id, title] of [
      ['all', t('Tümü')],
      ['new', t('Okunmamışlar')],
      ['mentions', t('Bahsetmeler')],
    ])
      tabs.append(
        textButton(
          title,
          () => {
            mode = id;
            render();
          },
          mode === id ? 'primary' : ''
        )
      );
    items.replaceChildren();
    for (const n of entries.filter((n) => mode === 'all' || (mode === 'new' ? !n.read : n.mention))) {
      const b = textButton(
        '',
        () => {
          if (!visible(getSocialService().read(), n.destination)) {
            render();
            return;
          }
          n.read = true;
          write('inbox', entries);
          m.close();
          navigate(n.destination);
        },
        'inbox-entry'
      );
      b.append(
        el('strong', '', n.personName),
        el('span', '', spoilerPreview(n.message)),
        el('small', '', new Date(n.time).toLocaleString(getLanguage()))
      );
      items.append(b);
    }
    if (!items.childElementCount) items.append(el('p', '', t('Burada gösterilecek bildirim yok.')));
    if (entries.some((n) => !n.read))
      items.append(
        textButton(t('Tümünü okundu olarak işaretle'), () => {
          write(
            'inbox',
            entries.map((n) => ({ ...n, read: true }))
          );
          render();
        })
      );
  }
  const updates = new AbortController();
  for (const name of ['servers-change', 'social-change', 'inbox-change', 'settings-change'])
    window.addEventListener(name, render, { signal: updates.signal });
  m.layer.addEventListener('dismiss', () => updates.abort(), { once: true });
  render();
}
