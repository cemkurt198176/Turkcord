import { getLanguage, msg, t } from './i18n.js';
// The shell owns application navigation and the persistent device dock.
// The active call can outlive any one mounted conversation or channel.

import { serverCan } from './server-policy.js';
import { showAudioPopover } from './audio-popover.js';
import { spaceCommands, canManageSpace, markSpacesRead } from './space-commands.js';
import { openSpaceSetup } from './space-setup.js';
import { emblems, currentEmblem, emblemImage } from './brand.js';
import { listServers, saveServers, getProfile, updateProfile, read, write } from './state.js';
import { mountSocial } from './social.js';
import { openSettings } from './settings.js';
import { getPreferences, applyPreferences } from './settings-store.js';
import { el, glyph, action, textButton, avatar, closePopover, popover, notify, modal } from './ui.js';
import {
  call,
  openCall,
  endCall,
  showCall,
  callStrip,
  toggleMute,
  toggleDeafen,
  floatingViewer,
  microphoneMuted,
  microphoneLabel,
} from './calls.js';
import { observeIncoming, showInbox } from './activity-feed.js';
import { switchIdentity } from './account-switch.js';
import { getSocialService } from './social-service.mjs';
import { playSound, readMediaPreferences, watchMediaPreferences } from './media-engine.js';
import {
  defaultShortcuts,
  floatingShortcutConflict,
  chordLabel,
  keyChord,
  shortcutAction,
  adjacentIndex,
} from './desktop-shortcuts.mjs';
const $ = (s) => document.getElementById(s);
let history = [{ type: 'home', tab: 'add' }],
  index = 0,
  cleanup = () => {},
  route = history[0];
function settings(section, options = {}) {
  closePopover();
  openSettings({
    section: typeof section === 'string' ? section : 'account',
    onClose: renderDock,
    ...options,
  });
}
function navigate(next, push = true) {
  closePopover();
  if (next.type === 'server') {
    if (!listServers().some((server) => server.id === next.serverId)) next = { type: 'home' };
    else if (next.channelId) {
      const room = getSocialService().read().serverInfo[next.serverId];
      if (!serverCan(room, 'me', 'view', next.channelId)) next = { type: 'server', serverId: next.serverId };
    }
  }
  if (push && JSON.stringify(next) !== JSON.stringify(history[index])) {
    history = history.slice(0, index + 1);
    history.push(next);
    index++;
  }
  route = next;
  renderPage();
}
function go(by) {
  if (history[index + by]) {
    index += by;
    navigate(history[index], false);
  }
}
function renderPage() {
  cleanup();
  $('view-header').classList.remove('call-heading');
  renderRail();
  const sidebar = $('sidebar'),
    header = $('view-header'),
    content = $('workspace');
  cleanup = mountSocial({
    sidebar,
    header,
    content,
    route,
    navigate,
    callState: call,
    openSettings: settings,
    openCall: join,
  });
  if (route.call && call.active) {
    showCall(header, content, settings, navigate);
  }
  floatingViewer.setCallView(Boolean(route.call && call.active));
  renderTitle();
  renderDock();
}
async function join(details) {
  const ok = await openCall(details);
  if (!ok) return;
  navigate(
    details.serverId
      ? { type: 'server', serverId: details.serverId, channelId: details.id, call: true }
      : { type: 'home', conversationId: details.id, call: true }
  );
}
function resumeCall() {
  if (call.active)
    navigate(
      call.info.serverId
        ? { type: 'server', serverId: call.info.serverId, channelId: call.info.id, call: true }
        : { type: 'home', conversationId: call.info.id, call: true }
    );
}
window.addEventListener('incoming-call-accept', (event) => {
  if (event.detail) void join(event.detail);
});
function renderTitle() {
  const title = $('window-title');
  title.replaceChildren(
    glyph(route.type === 'server' ? 'hash' : route.conversationId ? 'message-circle' : 'users', 14),
    document.createTextNode(
      route.type === 'server'
        ? listServers().find((s) => s.id === route.serverId)?.name || t('Sunucu')
        : route.conversationId
          ? t('Direkt Mesajlar')
          : t('Arkadaşlar')
    )
  );
  const back = action(t('Geri'), 'arrow-left', () => go(-1)),
    forward = action(t('İleri'), 'arrow-right', () => go(1));
  back.disabled = index === 0;
  forward.disabled = index === history.length - 1;
  $('history-tools').replaceChildren(back, forward);
}
function help() {
  const m = modal(t('Klavye Kısayolları'));
  for (const [key, , description] of defaultShortcuts)
    m.body.append(el('p', 'sg-doc', chordLabel(key) + '    ' + t(description)));
  for (const [key, description] of [
    ['Ctrl + F', t('Sohbette ara')],
    ['Ctrl + E', t('Emoji Seç')],
    ['Ctrl + G', t('GIF Seç')],
    ['Esc', t('Açık menüyü kapat')],
  ])
    m.body.append(el('p', 'sg-doc', key + '    ' + description));
}
function quickSwitch() {
  const state = getSocialService().read(),
    choices = [];
  for (const c of state.conversations.filter((c) => !c.hidden)) {
    const name = c.name || c.people.map((id) => state.people[id]?.name || id).join(', ');
    choices.push([name, { type: 'home', conversationId: c.id }]);
  }
  for (const server of listServers()) {
    choices.push([server.name, { type: 'server', serverId: server.id }]);
    for (const channel of state.serverInfo[server.id]?.channels || []) {
      if (!serverCan(state.serverInfo[server.id], 'me', 'view', channel.id)) continue;
      choices.push([
        server.name + ' · ' + channel.name,
        { type: 'server', serverId: server.id, channelId: channel.id },
      ]);
    }
  }
  const m = modal(t('Hızlı Geçiş')),
    search = el('input'),
    results = el('div', 'sh-quick-list');
  search.type = 'search';
  search.placeholder = t('Sohbet, sunucu veya kanal ara');
  search.setAttribute('aria-label', t('Hızlı Geçiş'));
  function render() {
    const query = search.value.toLocaleLowerCase(getLanguage()).trim();
    results.replaceChildren(
      ...choices
        .filter(([name]) => name.toLocaleLowerCase(getLanguage()).includes(query))
        .slice(0, 100)
        .map(([name, target]) =>
          textButton(name, () => {
            m.close();
            navigate(target);
          })
        )
    );
    if (!results.childElementCount) results.append(el('p', '', t('Sonuç yok.')));
  }
  search.oninput = render;
  search.onkeydown = (e) => {
    const first = results.querySelector('button');
    if (first && e.key === 'ArrowDown') {
      e.preventDefault();
      first.focus();
    }
    if (first && e.key === 'Enter') {
      e.preventDefault();
      first.click();
    }
  };
  results.onkeydown = (e) => {
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const buttons = [...results.querySelectorAll('button')],
      at = buttons.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && at === 0) search.focus();
    else buttons[adjacentIndex(buttons.length, at, e.key === 'ArrowUp' ? -1 : 1)]?.focus();
  };
  m.body.append(search, results);
  render();
  search.focus();
}
function cycleChannel(direction) {
  const current = [...document.querySelectorAll('#sidebar .sh-channel,#sidebar .sh-dm')];
  const index = adjacentIndex(
    current.length,
    current.findIndex((b) => b.classList.contains('selected')),
    direction
  );
  if (index < 0) return;
  const id = current[index].dataset.key;
  navigate(
    route.type === 'server'
      ? { type: 'server', serverId: route.serverId, channelId: id }
      : { type: 'home', conversationId: id }
  );
}
function cycleServer(direction) {
  const servers = [
    { type: 'home' },
    ...listServers().map((server) => ({ type: 'server', serverId: server.id })),
  ];
  if (servers.length < 2) return;
  const index = adjacentIndex(
    servers.length,
    servers.findIndex((s) => s.serverId === route.serverId),
    direction
  );
  navigate(servers[index]);
}
function activateSocialCommand(command) {
  const button = document.querySelector('[data-social="' + command + '"]');
  if (!button || button.disabled || !button.getClientRects().length) return false;
  button.click();
  return true;
}
function inbox() {
  showInbox(navigate);
}
function renderWindowTools() {
  $('window-tools').replaceChildren(
    action(t('Gelen Kutusu'), 'inbox', inbox),
    action(t('Yardım'), 'circle-help', help),
    action(t('Küçült'), 'minus', () => window.desktop.windowAction('minimize')),
    action(t('Ekranı kapla veya geri yükle'), 'square', () => window.desktop.windowAction('maximize')),
    action(t('Pencereyi kapat'), 'x', () => window.desktop.windowAction('close'))
  );
}
renderWindowTools();
window.addEventListener('turkcord-language-change', () => {
  renderWindowTools();
  renderTitle();
  renderRail();
  renderDock();
  if (route.call && call.active) showCall($('view-header'), $('workspace'), settings, navigate);
});
function serverMenu(anchor, s) {
  const folders = read('folders', []);
  const service = getSocialService(),
    room = service.read().serverInfo[s.id] || service.server(s.id);
  const items = [textButton(t('Sunucuyu aç'), () => navigate({ type: 'server', serverId: s.id }))];
  for (const [command, label] of spaceCommands(room)) {
    items.push(
      textButton(label, () => {
        closePopover();
        if (route.type !== 'server' || route.serverId !== s.id) navigate({ type: 'server', serverId: s.id });
        window.dispatchEvent(new CustomEvent('space-command', { detail: { serverId: s.id, command } }));
      })
    );
  }
  if (canManageSpace(room)) items.push(textButton(t('Sunucu adını düzenle'), () => serverForm(s)));
  items.push(textButton(t('Klasör oluştur'), () => folderForm(s.id)));
  for (const f of folders.filter((f) => !f.members.includes(s.id)))
    items.push(textButton(t('{folder} klasörüne taşı', { folder: f.name }), () => moveServer(s.id, f.id)));
  if (folders.some((f) => f.members.includes(s.id)))
    items.push(textButton(t('Klasörden çıkar'), () => moveServer(s.id, null)));
  showRailMenu(anchor, items);
}
function showRailMenu(anchor, items) {
  const menu = popover(anchor, items);
  menu.setAttribute('role', 'menu');
  for (const item of items) item.setAttribute('role', 'menuitem');
}
function editFolder(folder) {
  const m = modal(t('Klasör Ayarları')),
    form = el('form'),
    name = el('input'),
    color = el('input');
  const title = el('label', '', t('Klasör adı')),
    shade = el('label', '', t('Klasör rengi'));
  name.required = true;
  name.maxLength = 60;
  name.value = folder.name;
  color.type = 'color';
  color.value = folder.color || '#b95355';
  title.append(name);
  shade.append(color);
  const save = textButton(t('Kaydet'), () => {}, 'primary');
  save.type = 'submit';
  form.append(title, shade, save);
  form.onsubmit = (e) => {
    e.preventDefault();
    const title = name.value.trim();
    if (!title) return;
    write(
      'folders',
      read('folders', []).map((f) => (f.id === folder.id ? { ...f, name: title, color: color.value } : f))
    );
    m.close();
    renderRail();
  };
  m.body.append(form);
  name.focus();
  name.select();
}
function moveServer(serverId, folderId) {
  const folders = read('folders', []);
  for (const f of folders) {
    f.members = f.members.filter((v) => v !== serverId);
    if (f.id === folderId) f.members.push(serverId);
  }
  write(
    'folders',
    folders.filter((f) => f.members.length)
  );
  closePopover();
  renderRail();
}
function folderForm(id, other) {
  const m = modal(t('Klasör oluştur')),
    form = el('form'),
    label = el('label', '', t('Klasör adı')),
    name = el('input');
  name.required = true;
  name.maxLength = 60;
  name.value = t('Sunucular');
  label.append(name);
  form.append(label);
  const save = textButton(t('Oluştur'), () => {}, 'primary');
  save.type = 'submit';
  form.append(save);
  form.onsubmit = (e) => {
    e.preventDefault();
    const title = name.value.trim();
    if (!title) return;
    const folders = read('folders', []);
    const members = [...new Set([id, other].filter(Boolean))];
    for (const f of folders) f.members = f.members.filter((v) => !members.includes(v));
    folders.push({ id: crypto.randomUUID(), name: title, members, open: true });
    write(
      'folders',
      folders.filter((f) => f.members.length)
    );
    m.close();
    renderRail();
  };
  m.body.append(form);
  name.focus();
  name.select();
}
function serverForm(server) {
  if (!server) {
    openSpaceSetup((id) => navigate({ type: 'server', serverId: id }));
    return;
  }
  const m = modal(t('Sunucuyu düzenle')),
    form = el('form'),
    label = el('label', '', t('Sunucu adı')),
    name = el('input');
  name.required = true;
  name.maxLength = 100;
  name.value = server.name;
  label.append(name);
  form.append(label);
  const choices = el('fieldset', 'emblem-picker'),
    legend = el('legend', '', t('Sunucu simgesi'));
  choices.append(legend);
  for (const [title, mark] of [[msg('Baş harfler'), ''], ...emblems.slice(1)]) {
    const option = el('label', 'emblem-choice'),
      input = el('input');
    input.type = 'radio';
    input.name = 'emblem';
    input.value = mark;
    input.setAttribute('aria-label', t(title));
    input.checked = !server.icon && mark === (server.emblem || '');
    option.title = t(title);
    option.append(input, mark ? emblemImage(mark) : el('span', '', 'Aa'));
    choices.append(option);
  }
  const save = textButton(t('Kaydet'), () => {}, 'primary');
  save.type = 'submit';
  form.append(choices, save);
  form.onsubmit = (e) => {
    e.preventDefault();
    const title = name.value.trim();
    if (!title) return;
    const servers = listServers(),
      s = servers.find((v) => v.id === server.id);
    if (!s) return;
    const chosen = form.querySelector('input[name=emblem]:checked');
    s.name = title;
    if (chosen) {
      s.icon = '';
      s.emblem = chosen.value;
    }
    saveServers(servers);
    m.close();
    navigate({ type: 'server', serverId: s.id });
  };
  m.body.append(form);
  name.focus();
}
function discovery() {
  navigate({ type: 'home', tab: 'add' });
  document.querySelector('[data-social=discover]')?.click();
}
function railButton(label, icon, fn, selected = false) {
  const wrap = el('div', 'rail-item' + (selected ? ' active' : '')),
    b = action(label, icon, fn, 'rail-icon');
  wrap.append(b);
  return [wrap, b];
}
function serverItem(s) {
  const [wrap, b] = railButton(
    s.name,
    null,
    () => navigate({ type: 'server', serverId: s.id }),
    route.type === 'server' && route.serverId === s.id
  );
  const face = avatar(s);
  face.style.cssText += ';width:100%;height:100%;border-radius:inherit';
  if (s.emblem && !s.icon) {
    face.replaceChildren(emblemImage(s.emblem));
  } else if (s.mark && !s.icon) {
    face.replaceChildren(glyph(s.mark, 24));
    face.classList.add('guild-mark');
  } else if (s.icon) {
    face.querySelector('img')?.addEventListener(
      'error',
      () => {
        face.textContent = (s.name || '?')
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => part[0])
          .join('')
          .toLocaleUpperCase(getLanguage());
      },
      { once: true }
    );
  }
  b.append(face);
  const unread = read('guildUnread', {});
  if (unread[s.id] && s.id !== route.serverId && getPreferences().unreadBadge) {
    b.append(el('span', 'guild-badge', String(unread[s.id])));
  } else if (unread[s.id] && s.id === route.serverId) {
    delete unread[s.id];
    write('guildUnread', unread);
  }
  b.oncontextmenu = (e) => {
    e.preventDefault();
    serverMenu(b, s);
  };
  b.draggable = true;
  b.ondragstart = (e) => e.dataTransfer.setData('application/x-turkcord-server', s.id);
  b.ondragover = (e) => {
    if (e.dataTransfer.types.includes('application/x-turkcord-server')) e.preventDefault();
  };
  b.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const source = e.dataTransfer.getData('application/x-turkcord-server');
    if (source === s.id || !listServers().some((v) => v.id === source)) return;
    const existing = read('folders', []).find((f) => f.members.includes(s.id));
    if (existing) moveServer(source, existing.id);
    else folderForm(source, s.id);
  };
  return wrap;
}
function renderRail() {
  const rail = $('rail'),
    servers = listServers(),
    folders = read('folders', []);
  const [home, button] = railButton(
    t('Direkt Mesajlar'),
    null,
    () => navigate({ type: 'home' }),
    route.type === 'home'
  );
  button.append(emblemImage(currentEmblem(getPreferences().appIcon)[1]));
  button.classList.add('turkcord-home');
  rail.replaceChildren(home, el('div', 'rail-line'));
  const done = new Set();
  for (const s of servers) {
    const f = folders.find((f) => f.members.includes(s.id));
    if (!f) {
      rail.append(serverItem(s));
      continue;
    }
    if (done.has(f.id)) continue;
    done.add(f.id);
    const group = el('div', 'rail-folder'),
      btn = action(
        f.name,
        'folder',
        () => {
          f.open = !f.open;
          write('folders', folders);
          renderRail();
        },
        'rail-icon'
      );
    btn.setAttribute('aria-expanded', String(f.open));
    if (/^#[a-f0-9]{6}$/i.test(f.color)) btn.style.color = f.color;
    btn.oncontextmenu = (e) => {
      e.preventDefault();
      showRailMenu(btn, [
        textButton(t('Klasör Ayarları'), () => editFolder(f)),
        textButton(t('Klasörü Okundu Olarak İşaretle'), () => {
          markSpacesRead(f.members);
          closePopover();
          renderRail();
        }),
      ]);
    };
    btn.ondragover = (e) => {
      if (e.dataTransfer.types.includes('application/x-turkcord-server')) e.preventDefault();
    };
    btn.ondrop = (e) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('application/x-turkcord-server');
      if (servers.some((s) => s.id === id)) moveServer(id, f.id);
    };
    group.append(btn);
    if (f.open)
      for (const id of f.members) {
        const server = servers.find((s) => s.id === id);
        if (server) group.append(serverItem(server));
      }
    rail.append(group);
  }
  rail.append(
    railButton(t('Bir Sunucu Ekle'), 'plus', () => serverForm())[0],
    railButton(t('Keşfet'), 'compass', discovery)[0]
  );
}
const statusLabels = {
  online: msg('Çevrim içi'),
  idle: msg('Boşta'),
  dnd: msg('Rahatsız Etmeyin'),
  offline: msg('Görünmez'),
  invisible: msg('Görünmez'),
};
function accountMenu(anchor) {
  const p = getProfile(),
    head = el('h3', '', p.name),
    detail = el('p', '', p.username),
    items = [head, detail, textButton(t('Profilleri Düzenle'), () => settings('profile')), el('div', 'divider')];
  for (const [key, name] of Object.entries(statusLabels).filter(([k]) => k !== 'offline'))
    items.push(
      textButton((p.status === key ? '✓  ' : '') + t(name), () => {
        updateProfile({ status: key });
        closePopover();
      })
    );
  if (window.desktop?.accounts)
    items.push(
      el('div', 'divider'),
      textButton(t('Hesap Değiştir'), () => {
        closePopover();
        void switchIdentity();
      })
    );
  popover(anchor, items);
}
function renderDock() {
  const p = getProfile(),
    dock = $('userdock'),
    row = el('div', 'user-controls'),
    profile = action(t('Profil ve durum'), null, (e) => accountMenu(e.currentTarget), 'user-id'),
    av = avatar(p),
    labels = el('span');
  av.append(el('i', 'sg-presence ' + p.status));
  labels.append(el('strong', '', p.name), el('small', '', t(statusLabels[p.status] || msg('Çevrim içi'))));
  profile.dataset.key = 'me';
  profile.append(av, labels);
  const mic = action(
    microphoneLabel(),
    microphoneMuted() ? 'mic-off' : 'mic',
    toggleMute,
    microphoneMuted() ? 'off' : ''
  );
  const headphones = action(
    call.deaf ? t('Sağırlığı kaldır') : t('Sağırlaştır'),
    call.deaf ? 'headphone-off' : 'headphones',
    toggleDeafen,
    call.deaf ? 'off' : ''
  );
  const input = (e) => showAudioPopover(e.currentTarget, true, settings),
    output = (e) => showAudioPopover(e.currentTarget, false, settings);
  for (const [button, open] of [
    [profile, (e) => accountMenu(e.currentTarget)],
    [mic, input],
    [headphones, output],
  ]) {
    button.oncontextmenu = (e) => {
      e.preventDefault();
      open(e);
    };
    button.onkeydown = (e) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        open(e);
      }
    };
  }
  row.append(
    profile,
    mic,
    action(t('Mikrofon ayarları'), 'chevron-down', input, 'paired'),
    headphones,
    action(t('Ses çıkışı ayarları'), 'chevron-down', output, 'paired'),
    action(t('Kullanıcı Ayarları'), 'settings', () => settings('account'))
  );
  dock.replaceChildren();
  if (call.active) {
    dock.append(callStrip(resumeCall, settings));
  }
  $('sidewrap').style.paddingBottom = call.active ? '164px' : '68px';
  dock.append(row);
}
window.addEventListener('profile-change', () => {
  renderDock();
  const p = getProfile();
  void window.desktop?.describeAccount?.(p.name, p.username).catch(async (err) => {
    const c = await window.desktop.accounts(),
      prior = c.items.find((a) => a.id === c.active);
    if (prior && (getProfile().username !== prior.username || getProfile().name !== prior.name))
      updateProfile({ name: prior.name, username: prior.username });
    notify(err.message);
  });
});
function refreshSpaceAccess(event) {
  const state = getSocialService().read(),
    info = call.active && call.info;
  if (info?.serverId && !serverCan(state.serverInfo[info.serverId], 'me', 'connect', info.id)) {
    endCall(true);
    void playSound('disconnect').catch(() => {});
    renderDock();
    if (route.call) {
      navigate({ ...route, call: false }, false);
      return;
    }
  }
  if (route.type === 'server') {
    const room = state.serverInfo[route.serverId];
    if (!listServers().some((server) => server.id === route.serverId)) {
      navigate({ type: 'home' }, false);
      return;
    }
    if (route.channelId && !serverCan(room, 'me', 'view', route.channelId)) {
      navigate({ type: 'server', serverId: route.serverId }, false);
      return;
    }
    if (event.type === 'servers-change') {
      renderPage();
      return;
    }
  }
  if (event.type === 'servers-change') renderRail();
}
window.addEventListener('servers-change', refreshSpaceAccess);
window.addEventListener('social-change', refreshSpaceAccess);
window.addEventListener('social-incoming', (e) => {
  const { event, result } = e.detail;
  if (result === 'ringing') {
    const svc = getSocialService(),
      p = svc.read().people[event.person],
      prefs = getPreferences();
    const setStatus = (status) =>
      svc.change((s) => {
        const entry = s.callHistory?.find((x) => x.id === event.id);
        if (entry) entry.status = status;
      });
    if (getProfile().status === 'dnd') {
      setStatus('missed');
      return;
    }
    if (prefs.ringSound && !prefs.muteNotifications && !(prefs.streamer && prefs.streamerMute))
      void playSound('ring').catch(() => {});
    const m = modal(t('Gelen arama'));
    m.body.append(
      avatar(p),
      el('h3', '', p.name),
      textButton(t('Reddet'), () => {
        setStatus('declined');
        m.close();
      }),
      textButton(
        t('Katıl'),
        () => {
          setStatus('answered');
          m.close();
          void join({
            id: svc.conversation([p.id]),
            name: p.name,
            video: Boolean(event.video),
            remoteName: p.name,
          });
        },
        'primary'
      )
    );
    return;
  }
  observeIncoming(event, result, route);
  renderRail();
});
// Register only for a live call. Release the key while editing bindings so the
// recorder receives the actual keystroke, even when reassigning the same key.
let floatingKey = '',
  shortcutInCall = false,
  lastToggle = -Infinity;
function syncFloatingShortcut() {
  shortcutInCall = call.active;
  const media = readMediaPreferences();
  const key =
    call.active &&
    media.floatingShortcutEnabled &&
    !document.querySelector('.st-overlay') &&
    !floatingShortcutConflict(media.floatingShortcut, media, getPreferences())
      ? media.floatingShortcut
      : '';
  if (floatingKey === key) return;
  floatingKey = key;
  lastToggle = -Infinity;
  window.desktop
    ?.setFloatingShortcut?.(key)
    .catch(() => false)
    .then((registered) => {
      if (key && key === floatingKey && !registered)
        notify(
          t('{shortcut} başka bir uygulamada kullanılıyor. Kısayol yalnızca Turkcord içinde çalışacak.', { shortcut: chordLabel(key) })
        );
    });
}
function toggleFloatingWindow(key) {
  if (!call.active || !key || key !== floatingKey || document.querySelector('.st-overlay')) return;
  const now = performance.now();
  const repeated = now - lastToggle < 320;
  lastToggle = now;
  if (!repeated) floatingViewer.toggleWindow();
}
watchMediaPreferences(syncFloatingShortcut);
window.desktop?.onFloatingShortcut?.(toggleFloatingWindow);
window.addEventListener('settings-visibility-change', syncFloatingShortcut);
window.addEventListener('settings-change', (e) => {
  syncFloatingShortcut();
  renderRail();
  void window.desktop?.preferences(e.detail);
});
document.addEventListener(
  'keydown',
  (e) => {
    const media = readMediaPreferences();
    if (call.active && media.pushToTalk && keyChord(e) === media.shortcut) return;
    if (floatingKey && !e.defaultPrevented && !e.isComposing && keyChord(e) === floatingKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) toggleFloatingWindow(floatingKey);
      return;
    }
    const action = shortcutAction(e, getPreferences(), {
      editing: Boolean(e.target.closest?.('input,textarea,select,[contenteditable=true]')),
      dialog: Boolean(document.querySelector('[aria-modal=true],.sh-social-menu,.sg-pop')),
    });
    if (!action) return;
    const actions = {
      settings: () => settings('account'),
      quick: quickSwitch,
      mute: toggleMute,
      deafen: toggleDeafen,
      server: () => serverForm(),
      group: () => {
        if (!activateSocialCommand('group')) {
          navigate({ type: 'home' });
          activateSocialCommand('group');
        }
      },
      call: () => route.type === 'home' && activateSocialCommand('call'),
      resume: resumeCall,
      pins: () => activateSocialCommand('pins'),
      members: () => activateSocialCommand('members'),
      mentions: () => showInbox(navigate, 'mentions'),
      upload: () => activateSocialCommand('attach'),
      back: () => go(-1),
      forward: () => go(1),
      channelUp: () => cycleChannel(-1),
      channelDown: () => cycleChannel(1),
      serverUp: () => cycleServer(-1),
      serverDown: () => cycleServer(1),
      help,
    };
    e.preventDefault();
    e.stopImmediatePropagation();
    actions[action]?.();
  },
  true
);
window.addEventListener('call-change', () => {
  if (shortcutInCall !== call.active) syncFloatingShortcut();
  renderDock();
  if (route.call) {
    if (call.active) showCall($('view-header'), $('workspace'), settings, navigate);
    else navigate({ ...route, call: false });
  }
});
window.addEventListener('beforeunload', () => {
  cleanup();
  endCall(true);
});
applyPreferences(getPreferences());
void window.desktop?.preferences(getPreferences());
renderPage();

if (read('firstSpacePrompt', false)) {
  write('firstSpacePrompt', false);
  if (!listServers().length) serverForm();
}
