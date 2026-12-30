import { t, tp, getLanguage, msg } from './i18n.js';
import { getPreferences } from './settings-store.js';
import { settingsFilePicker } from './settings-nav.js';
import { peerState, confirmOwnedRecovery } from './embedded-peers.js';
import { hasDirectoryAdapter } from './rendezvous.js';
import { openSpaceInvitePicker } from './space-invite.js';
import { snapshotSpace, instantiateSpace } from './space-templates.js';
import {
  getSocialService,
  saveAttachment,
  loadAttachment,
  removeAttachment,
  attachmentInUse,
} from './social-service.mjs';
import { getProfile, listServers, saveServers } from './state.js';
import { emblemImage } from './brand.js';
import { readSpaceIcon } from './space-icon.mjs';
import { spaceAccess, changeSpaceAccess } from './space-governance.js';
import { canManageSpace } from './space-commands.js';
import {
  memberRoles,
  serverPermissions,
  serverCan,
  assignRole,
  removeRole,
  moderateMember,
  joinServer,
  recordAudit,
  createLocalInvite,
  autoModMatch,
} from './server-policy.js';

const pages = [
  ['overview', msg('Sunucu Profili')],
  ['tag', msg('Sunucu Etiketi')],
  ['onboarding', msg('Katılım')],
  ['emoji', msg('Emoji')],
  ['stickers', msg('Çıkartmalar')],
  ['sounds', msg('Ses Paneli')],
  ['members', msg('Üyeler')],
  ['roles', msg('Rolleri Yönet')],
  ['invites', msg('Davetler')],
  ['access', msg('Erişim')],
  ['integrations', msg('Entegrasyonlar')],
  ['moderation', msg('Güvenlik Kurulumu')],
  ['audit', msg('Denetim Kaydı')],
  ['bans', msg('Yasaklar')],
  ['automod', 'AutoMod'],
  ['community', msg('Topluluğu Etkinleştir')],
  ['template', msg('Sunucu Şablonu')],
];
const groups = {
  overview: msg('Genel'),
  emoji: msg('İçerik'),
  members: msg('Üye yönetimi'),
  moderation: msg('Güvenlik'),
  community: msg('Topluluk'),
};
const auditNames = {
  join: msg('Sunucuya katıldı'),
  kick: msg('Sunucudan atıldı'),
  ban: msg('Yasaklandı'),
  unban: msg('Yasak kaldırıldı'),
  voiceMute: msg('Sunucuda susturuldu'),
  voiceUnmute: msg('Sunucuda susturma kaldırıldı'),
  voiceDeafen: msg('Sunucuda sağırlaştırıldı'),
  voiceUndeafen: msg('Sunucuda sağırlaştırma kaldırıldı'),
  timeout: msg('Zaman aşımı uygulandı'),
  untimeout: msg('Zaman aşımı kaldırıldı'),
  role: msg('Rol düzenlendi'),
  assign: msg('Rol atandı'),
  removeRole: msg('Rol silindi'),
  quality: msg('Ses ve yayın kalitesi kaydedildi'),
  welcome: msg('Karşılama ayarları kaydedildi'),
  profile: msg('Sunucu profili güncellendi'),
};
function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function button(text, run, cls = 'st-btn') {
  const b = node('button', cls, text);
  b.type = 'button';
  b.onclick = run;
  return b;
}
function textField(value, max = 100) {
  const i = node('input', 'st-field');
  i.value = value || '';
  i.maxLength = max;
  return i;
}
function select(items, value) {
  const s = node('select', 'st-select');
  for (const [id, title] of items) {
    const opt = node('option', null, title);
    opt.value = id;
    s.append(opt);
  }
  s.value = value ?? items[0]?.[0] ?? '';
  return s;
}
function label(text, control) {
  const l = node('label', 'sgs-field', text);
  l.append(control.type === 'file' ? settingsFilePicker(control) : control);
  return l;
}
function submit(form, text, run, error) {
  const b = node('button', 'st-btn st-primary', text);
  b.type = 'submit';
  form.append(b);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (b.disabled) return;
    const focused = document.activeElement === b;
    b.disabled = true;
    try {
      await run();
    } catch (ex) {
      error(ex.message, true);
    } finally {
      b.disabled = false;
      if (focused && b.isConnected && document.activeElement === document.body)
        b.focus({ preventScroll: true });
    }
  };
  return b;
}
function check(text, initial) {
  const l = node('label', 'sgs-check'),
    i = node('input');
  i.type = 'checkbox';
  i.checked = Boolean(initial);
  l.append(i, document.createTextNode(text));
  return { l, i };
}
let openServer = null;
export function openServerSettings(serverId, { section = 'overview', onClose } = {}) {
  openServer?.();
  const service = getSocialService();
  if (!service.read().serverInfo[serverId]) service.server(serverId);
  const room = service.read().serverInfo[serverId];
  if (!spaceAccess(room).admin) return;
  const oldFocus = document.activeElement,
    layer = node('div', 'st-overlay sgs-layer'),
    box = node('div', 'st-modal sgs-full');
  const nav = node('nav', 'st-nav'),
    guildTitle = node('strong', 'sgs-guild'),
    links = node('div', 'st-sidebar-list');
  nav.setAttribute('aria-label', t('Sunucu ayarları'));
  nav.append(guildTitle, links);
  const main = node('div', 'st-main'),
    head = node('div', 'st-header'),
    title = node('h1', null, t('Sunucu Ayarları'));
  const closeButton = button('×', close, 'st-close');
  closeButton.setAttribute('aria-label', t('Kapat'));
  closeButton.title = t('Kapat (Esc)');
  head.append(title, closeButton);
  const scroll = node('div', 'st-scroll'),
    body = node('div', 'st-content sgs-body');
  const status = node('p', 'st-status');
  status.setAttribute('role', 'status');
  scroll.append(body);
  main.append(head, scroll, status);
  box.append(nav, main);
  box.tabIndex = -1;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', t('Sunucu Ayarları'));
  layer.append(box);
  const siblings = [...document.body.children].filter((n) => n instanceof HTMLElement && !n.inert);
  siblings.forEach((n) => (n.inert = true));
  document.body.append(layer);
  window.dispatchEvent(new Event('settings-visibility-change'));
  let page = pages.some(([k]) => k === section) ? section : 'overview',
    roleId = '',
    selectedMember = '';
  let timer = 0,
    confirmCard = null,
    displayedAccess = '';
  const previewUrls = new Set();
  let previewAudio = null;
  function clearPreviews() {
    previewAudio?.pause();
    previewAudio = null;
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls.clear();
  }
  function notify(message, error = false) {
    clearTimeout(timer);
    status.classList.toggle('st-error', error);
    status.textContent = message;
    if (message) timer = setTimeout(() => (status.textContent = ''), 5000);
  }
  function close() {
    if (!layer.isConnected) return;
    clearPreviews();
    clearTimeout(timer);
    openServer = null;
    window.removeEventListener('turkcord-language-change', languageChanged);
    window.removeEventListener('social-change', governanceChanged);
    layer.remove();
    window.dispatchEvent(new Event('settings-visibility-change'));
    siblings.forEach((n) => (n.inert = false));
    document.removeEventListener('keydown', keys, true);
    if (oldFocus instanceof HTMLElement) oldFocus.focus();
    window.dispatchEvent(new Event('social-change'));
    onClose?.();
  }
  function keys(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (confirmCard) {
        confirmCard.querySelector('button').click();
      } else close();
    }
    if (e.key === 'Tab') {
      const list = [
        ...(confirmCard || box).querySelectorAll('button,input,select,textarea,summary'),
      ].filter((n) => !n.disabled && n.getClientRects().length);
      if (!e.shiftKey && document.activeElement === list.at(-1)) {
        e.preventDefault();
        list[0]?.focus();
      }
      if (e.shiftKey && (document.activeElement === box || document.activeElement === list[0])) {
        e.preventDefault();
        list.at(-1)?.focus();
      }
    }
  }
  function confirm(title, description, action) {
    const overlay = node('div', 'st-dialog-layer'),
      d = node('div', 'st-dialog'),
      origin = document.activeElement;
    confirmCard = overlay;
    box.inert = true;
    d.setAttribute('role', 'alertdialog');
    d.setAttribute('aria-modal', 'true');
    d.setAttribute('aria-label', title);
    function dismiss() {
      overlay.remove();
      confirmCard = null;
      box.inert = false;
      (origin?.isConnected ? origin : box).focus({ preventScroll: true });
    }
    const cancel = button(t('Vazgeç'), dismiss);
    const ok = button(
      title,
      async () => {
        dismiss();
        try {
          await action();
        } catch (e) {
          notify(e.message, true);
        }
      },
      'st-btn st-primary'
    );
    const actions = node('div', 'st-dialog-actions');
    actions.append(cancel, ok);
    d.append(node('h2', null, title), node('p', null, description), actions);
    overlay.append(d);
    layer.append(overlay);
    cancel.focus();
  }
  function update(fn) {
    service.change((s) => {
      const room = s.serverInfo[serverId];
      if (!canManageSpace(room)) throw Error(t('Bu sunucuyu yönetme iznin yok.'));
      return fn(room, s);
    });
    window.dispatchEvent(new Event('social-change'));
    window.dispatchEvent(new Event('rendezvous-spaces'));
  }
  function group(title) {
    const g = node('section', 'st-section');
    g.append(node('h2', null, title));
    body.append(g);
    return g;
  }
  function line(parent, title, ...items) {
    const r = node('div', 'st-row'),
      controls = node('div', 'st-row-controls');
    controls.append(...items);
    r.append(node('span', 'st-row-label', title), controls);
    parent.append(r);
    return r;
  }
  const pendingAccessChanges = new Set();
  async function applyAccess(control, action, value) {
    const key = action === 'inviteMode' ? action : value;
    if (pendingAccessChanges.has(key)) return;
    pendingAccessChanges.add(key);
    control.disabled = true;
    let message, failed = false;
    try {
      const current = service.read().serverInfo[serverId];
      if (!current || !spaceAccess(current).admin) throw Error(t('Bu sunucuyu yönetme iznin yok.'));
      const result = await changeSpaceAccess(current, action, value, serverId);
      message = result.status === 'queued'
        ? t('Değişiklik sıraya alındı. Sunucu sahibi bağlandığında işlenecek.')
        : t('Değişiklikler kaydedildi.');
    } catch (error) {
      message = error.message;
      failed = true;
    } finally {
      pendingAccessChanges.delete(key);
    }
    if (layer.isConnected) {
      refresh();
      notify(message, failed);
    }
  }
  function refresh(keep = true) {
    const y = keep ? scroll.scrollTop : 0,
      fromNav = links.contains(document.activeElement),
      fromBody = body.contains(document.activeElement),
      controls = 'button,input,select,textarea,summary',
      index = fromBody ? [...body.querySelectorAll(controls)].indexOf(document.activeElement) : -1,
      s = service.read(),
      srv = s.serverInfo[serverId],
      meta = listServers().find((g) => g.id === serverId);
    const access = spaceAccess(srv);
    if (!srv || !meta || !access.admin) {
      close();
      return;
    }
    clearPreviews();
    displayedAccess = JSON.stringify(access);
    const allowedPages = canManageSpace(srv) ? pages : pages.filter(([id]) => id === 'members' || id === 'invites');
    if (!allowedPages.some(([id]) => id === page)) page = 'members';
    guildTitle.textContent = guildTitle.title = meta.name;
    notify('');
    body.replaceChildren();
    const prev = links.scrollTop;
    links.replaceChildren();
    for (const [id, name] of allowedPages) {
      if (groups[id]) links.append(node('div', 'st-grouplabel', t(groups[id])));
      const item = button(
        t(name),
        () => {
          if (page === id) return;
          page = id;
          refresh(false);
        },
        'st-navitem'
      );
      if (page === id) {
        item.classList.add('st-active');
        item.setAttribute('aria-current', 'page');
      }
      links.append(item);
    }
    links.scrollTop = prev;
    const current = links.querySelector('.st-active');
    current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const fn = {
      overview,
      roles,
      members,
      moderation,
      onboarding,
      audit,
      tag,
      emoji: assets,
      stickers: assets,
      sounds: assets,
      invites,
      access: accessPage,
      integrations,
      bans,
      automod,
      community,
      template,
    }[page];
    fn(s, srv, meta);
    scroll.scrollTop = y;
    if (fromNav || fromBody) {
      const target = keep && fromBody ? body.querySelectorAll(controls)[index] : null;
      (target || current).focus({ preventScroll: true });
    }
  }
  function overview(s, srv, meta) {
    const sec = group(t('Sunucu Profili')),
      f = node('form', 'sgs-form'),
      name = textField(meta.name),
      desc = node('textarea', 'st-field');
    if (srv.owner === 'me' && srv.channels.some(ch => ch.recoveryPending)) {
      const title = t('Kanal erişimini yeniden kur');
      const description = t('Bu kanalların adları bir üyeden kurtarıldı. Onayladığında kanallar sana özel açılır. Diğer üyelerin erişimini kanal ayarlarından verebilirsin.');
      sec.append(node('p', 'st-help', description), button(title, () =>
        confirm(title, description, async () => { await confirmOwnedRecovery(serverId); refresh(); })));
    }
    name.required = true;
    desc.maxLength = 1024;
    desc.value = srv.bio || '';
    f.append(label(t('Ad'), name), label(t('Açıklama'), desc));
    sec.append(f);
    for (const [key, text] of [
      ['icon', t('Simge')],
      ['banner', t('Afiş')],
    ]) {
      if (/^data:image\//.test(meta[key] || '')) {
        const img = node('img', 'st-server-preview');
        img.alt = text;
        img.src = meta[key];
        f.append(img);
      } else if (key === 'icon' && meta.emblem) {
        const img = emblemImage(meta.emblem);
        img.classList.add('st-server-preview');
        img.alt = text;
        f.append(img);
      }
      const file = node('input', 'st-field');
      file.type = 'file';
      file.accept = 'image/png,image/jpeg,image/gif,image/webp';
      file.name = key;
      f.append(label(text, file));
      if (meta[key] || (key === 'icon' && meta.emblem)) {
        const omit = check(`${t('Kaldır ·')} ` + text, false);
        omit.i.name = 'remove-' + key;
        f.append(omit.l);
      }
    }
    submit(
      f,
      t('Değişiklikleri Kaydet'),
      async () => {
        if (!name.value.trim()) throw Error(t('Bir sunucu adı gir.'));
        const fields = { name: name.value.trim() };
        for (const field of ['icon', 'banner']) {
          const file = f.elements.namedItem(field)?.files?.[0];
          if (f.elements.namedItem('remove-' + field)?.checked) {
            fields[field] = '';
            if (field === 'icon') fields.emblem = '';
            continue;
          }
          if (!file) continue;
          if (field === 'icon') {
            fields.icon = await readSpaceIcon(file);
            fields.emblem = '';
            continue;
          }
          if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type))
            throw Error(t('Desteklenen bir görsel biçimi seç.'));
          fields[field] = await new Promise((ok, fail) => {
            const reader = new FileReader();
            reader.onload = () => ok(reader.result);
            reader.onerror = fail;
            reader.readAsDataURL(file);
          });
          const img = new Image();
          img.src = fields[field];
          try {
            await img.decode();
          } catch {
            throw Error(t('Görsel okunamadı.'));
          }
        }
        if (!canManageSpace(service.read().serverInfo[serverId])) throw Error(t('Bu sunucuyu yönetme iznin yok.'));
        saveServers(listServers().map((g) => (g.id === serverId ? { ...g, ...fields } : g)));
        update((server) => {
          server.bio = desc.value.trim();
          recordAudit(server, 'profile', fields.name);
        });
        refresh();
        notify(t('Sunucu profili kaydedildi.'));
      },
      notify
    );
    quality(s, srv);
  }
  function roles(s, srv) {
    const section = group(t('Roller')),
      search = textField('');
    search.type = 'search';
    search.placeholder = t('Rolleri Ara');
    search.setAttribute('aria-label', t('Rolleri Ara'));
    const tools = node('div', 'sgs-tools');
    tools.append(
      search,
      button(t('Rol Oluştur'), () => {
        roleId = 'new';
        refresh();
      })
    );
    section.append(tools);
    const options = [
      ['@everyone', '@everyone'],
      ...srv.roles.map((r) => [r.id, r.name]),
      ['new', t('Yeni Rol')],
    ];
    if (!options.some(([k]) => k === roleId)) roleId = '@everyone';
    const picker = select(options, roleId);
    picker.onchange = () => {
      roleId = picker.value;
      refresh();
    };
    section.append(label(t('Rol'), picker));
    search.oninput = () => {
      for (const opt of picker.options)
        opt.hidden =
          opt.value !== 'new' &&
          !opt.textContent.toLocaleLowerCase(getLanguage()).includes(search.value.toLocaleLowerCase(getLanguage()));
    };
    const role = srv.roles.find((r) => r.id === roleId),
      everyone = roleId === '@everyone',
      f = node('form', 'sgs-form'),
      name = textField(role?.name || '');
    const color = node('input', 'st-color');
    color.type = 'color';
    color.value = role?.color || '#b95355';
    if (!everyone) {
      name.required = true;
      f.append(label(t('Rol Adı'), name), label(t('Rol Rengi'), color));
    }
    const controls = {};
    for (const [key, text] of Object.entries(serverPermissions)) {
      const value = everyone
        ? (srv.everyone?.[key] ?? ['view', 'send', 'react', 'connect', 'speak', 'stream'].includes(key))
        : (role?.permissions?.[key] ??
          (key === 'manageChannels' && role?.manage ? true : undefined) ??
          srv.everyone?.[key] ??
          ['view', 'send', 'react', 'connect', 'speak', 'stream'].includes(key));
      const toggle = check(t(text), value);
      controls[key] = toggle.i;
      f.append(toggle.l);
    }
    section.append(f);
    submit(
      f,
      t('Rolü Kaydet'),
      () => {
        const perms = Object.fromEntries(Object.entries(controls).map(([k, input]) => [k, input.checked]));
        if (!everyone && !name.value.trim()) throw Error(t('Bir rol adı gir.'));
        update((server) => {
          if (everyone) server.everyone = perms;
          else {
            const id = roleId === 'new' ? crypto.randomUUID() : roleId,
              newRole = {
                id,
                name: name.value.trim(),
                permissions: perms,
                manage: perms.manageChannels,
                color: color.value,
              };
            const index = server.roles.findIndex((r) => r.id === id);
            if (index >= 0) server.roles[index] = newRole;
            else server.roles.push(newRole);
            roleId = id;
          }
          recordAudit(server, 'role', everyone ? '@everyone' : name.value.trim());
        });
        refresh();
        notify(t('Rol kaydedildi.'));
      },
      notify
    );
    if (role)
      section.append(
        button(t('Rolü Sil'), () =>
          confirm(t('Rolü Sil'), t('{name} rolü tüm üye ve kanal atamalarından kaldırılacak.', { name: role.name }), () => {
            update((server) => {
              removeRole(server, role.id);
              recordAudit(server, 'removeRole', role.name);
            });
            roleId = '@everyone';
            refresh();
          })
        )
      );
  }
  function members(s, srv) {
    const sec = group(t('Üyeler'));
    const access = spaceAccess(srv);
    const peers = new Map(access.members.map(member => [member.id, member]));
    const self = access.self || peerState()?.id;
    const ownerOptions = canManageSpace(srv);
    const adminControls = (member) => {
      const action = member.admin ? 'demote' : 'promote';
      const lastAdmin = member.admin && access.admins.length <= 1;
      const title = !member.admin ? t('Yönetici yap')
        : member.id === self ? t('Yöneticiliği bırak') : t('Yöneticiliği kaldır');
      const control = button(title, () => applyAccess(control, action, member.id));
      const queued = access.pending.some(entry => entry.status === 'queued' && entry.target === member.id &&
        (entry.operation === 'promote' || entry.operation === 'demote'));
      control.dataset.governance = action;
      control.dataset.member = member.id;
      control.disabled = queued || lastAdmin || !member.joined || pendingAccessChanges.has(member.id);
      if (queued) {
        control.textContent = t('Bekliyor');
        control.title = t('Değişiklik sıraya alındı. Sunucu sahibi bağlandığında işlenecek.');
      } else if (lastAdmin) control.title = t('Yöneticiliği bırakmadan önce başka bir üyeyi yönetici yap.');
      return [node('span', 'st-value', member.admin ? t('Yönetici') : t('Üye')), control];
    };
    if (!srv.members.length && !peers.size) {
      sec.append(node('p', 'st-help', t('Bu sunucuda başka üye bulunmuyor.')));
      return;
    }
    for (const id of srv.members) {
      const p = id === 'me' ? getProfile() : s.people[id];
      if (!p) continue;
      const endpoint = id === 'me' ? self : p.endpoint;
      const member = peers.get(endpoint);
      if (member) peers.delete(endpoint);
      const governance = member?.joined ? adminControls(member) : [];
      if (id === (srv.owner || 'me')) {
        line(sec, p.name, node('span', 'st-value', t('Sunucu sahibi')), ...governance);
        continue;
      }
      if (!ownerOptions) {
        if (member?.joined) line(sec, p.name, ...governance);
        continue;
      }
      const picker = node('details'),
        summary = node('summary', 'st-btn'),
        current = memberRoles(srv, id);
      summary.textContent = current.map((role) => role.name).join(', ') || '@everyone';
      picker.append(summary);
      for (const role of srv.roles) {
        const choice = check(
          role.name,
          current.some((r) => r.id === role.id)
        );
        picker.append(choice.l);
        choice.i.addEventListener('change', () => {
          update((server) => {
            const ids = memberRoles(server, id)
              .map((r) => r.id)
              .filter((r) => r !== role.id);
            if (choice.i.checked) ids.push(role.id);
            assignRole(server, id, ids);
            summary.textContent =
              memberRoles(server, id)
                .map((r) => r.name)
                .join(', ') || '@everyone';
            recordAudit(server, 'assign', id);
          });
        });
      }
      line(
        sec,
        p.name,
        ...governance,
        picker,
        button(t('İzinleri Gör'), () => {
          selectedMember = id;
          page = 'moderation';
          refresh(false);
        })
      );
    }
    for (const member of peers.values())
      if (member.joined) line(sec, member.name || member.id, ...adminControls(member));
    if (access.admins.length === 1 && access.admins[0] === self)
      sec.append(node('p', 'st-help', t('Yöneticiliği bırakmadan önce başka bir üyeyi yönetici yap.')));
  }
  function moderation(s, srv) {
    const setup = group(t('Güvenlik Kurulumu'));
    const verified = select(
      [
        ['none', t('Yok')],
        ['low', t('Düşük')],
        ['medium', t('Orta')],
        ['high', t('Yüksek')],
        ['highest', t('En yüksek')],
      ],
      srv.verification || 'none'
    );
    verified.setAttribute('aria-label', t('Doğrulama Seviyesi'));
    verified.onchange = () => {
      update((server) => {
        server.verification = verified.value;
        recordAudit(server, msg('Doğrulama seviyesi güncellendi'), verified.selectedOptions[0].text);
      });
      notify(t('Doğrulama seviyesi kaydedildi.'));
    };
    line(setup, t('Doğrulama Seviyesi'), verified);
    const sec = group(t('Üye Yönetimi'));
    const members = srv.members.filter((id) => id !== (srv.owner || 'me'));
    if (!members.length) sec.append(node('p', 'st-help', t('Yönetilebilecek başka üye yok.')));
    else {
      if (!members.includes(selectedMember)) selectedMember = members[0];
      const id = selectedMember,
        n = s.people[id]?.name || id,
        picker = select(
          members.map((k) => [k, s.people[k]?.name || k]),
          id
        );
      picker.onchange = () => {
        selectedMember = picker.value;
        refresh();
      };
      sec.append(label(t('Üye'), picker));
      const timeout = (srv.timeouts?.[id] || 0) > Date.now();
      if (timeout)
        line(
          sec,
          t('Zaman aşımı bitişi'),
          node('span', 'st-value', new Date(srv.timeouts[id]).toLocaleString(getLanguage()))
        );
      const duration = select(
        [
          [1, t('1 dakika')],
          [5, t('5 dakika')],
          [10, t('10 dakika')],
          [60, t('1 saat')],
          [1440, t('1 gün')],
          [10080, t('1 hafta')],
        ],
        10
      );
      duration.setAttribute('aria-label', t('Zaman aşımı süresi'));
      line(
        sec,
        t('Zaman Aşımı'),
        ...(timeout ? [] : [duration]),
        button(timeout ? t('Kaldır') : t('Uygula'), () => {
          update((server) =>
            moderateMember(server, id, timeout ? 'untimeout' : 'timeout', Number(duration.value))
          );
          refresh();
        })
      );
      for (const [action, text] of [
        ['kick', t('Sunucudan At')],
        ['ban', t('Yasakla')],
      ])
        line(
          sec,
          text,
          button(text, () =>
            confirm(text, t('{name} için bu moderasyon işlemi uygulanacak.', { name: n }), () => {
              update((server) => moderateMember(server, id, action));
              refresh();
            })
          )
        );
      const ch = select(
          srv.channels.map((c) => [c.id, c.name]),
          srv.channels[0]?.id
        ),
        result = node('div', 'sgs-perms');
      ch.setAttribute('aria-label', t('Kanal'));
      const sync = () => {
        result.replaceChildren();
        for (const [k, l] of Object.entries(serverPermissions))
          line(
            result,
            t(l),
            node('span', 'st-value', serverCan(srv, id, k, ch.value) ? t('İzin verildi') : t('İzin yok'))
          );
      };
      sec.append(label(t('Geçerli Kanal İzinleri'), ch), result);
      ch.onchange = sync;
      sync();
    }
  }
  function bans(s, srv) {
    const bans = group(t('Yasaklar'));
    bans.append(node('p', 'st-help', tp('{count} yasaklı kullanıcı', srv.bans?.length || 0)));
    for (const id of srv.bans || [])
      line(
        bans,
        s.people[id]?.name || id,
        button(t('Yasağı Kaldır'), () => {
          update((server) => moderateMember(server, id, 'unban'));
          refresh();
        })
      );
  }
  function onboarding(s, srv) {
    const sec = group(t('Katılım')),
      f = node('form', 'sgs-form'),
      w = srv.welcome || {},
      enabled = check(t('Yeni üyeleri karşıla'), w.enabled);
    const channels = srv.channels
        .filter((c) => ['text', 'announcement'].includes(c.type))
        .map((c) => [c.id, c.name]),
      ch = select(channels, w.channel || channels[0]?.[0]);
    const safeRoles = srv.roles.filter(
      (r) => !r.manage && !['manageChannels', 'manageMessages', 'moderate'].some((p) => r.permissions?.[p])
    );
    const role = select([['', '@everyone'], ...safeRoles.map((r) => [r.id, r.name])], w.role || ''),
      msg = node('textarea', 'st-field');
    msg.maxLength = 400;
    msg.value = w.message ?? t('Hoş geldin, {member}!', { member: '{üye}' });
    f.append(
      enabled.l,
      label(t('Karşılama Kanalı'), ch),
      label(t('Başlangıç Rolü'), role),
      label(t('Karşılama Mesajı'), msg)
    );
    sec.append(f);
    submit(
      f,
      t('Değişiklikleri Kaydet'),
      () => {
        if (enabled.i.checked && !ch.value) throw Error(t('Önce bir metin kanalı oluştur.'));
        update((server) => {
          server.welcome = {
            enabled: enabled.i.checked,
            channel: ch.value,
            role: role.value,
            message: msg.value.trim(),
          };
          recordAudit(server, 'welcome', ch.selectedOptions[0]?.text || '');
        });
        notify(t('Katılım ayarları kaydedildi.'));
      },
      notify
    );
  }
  function quality(s, srv) {
    const section = group(t('Ses ve Yayın Kalitesi')),
      f = node('form', 'sgs-form'),
      prefs = srv.quality || {};
    const limits = (values, unit, saved) =>
      select([[0, t('Sınır yok')], ...values.map((x) => [x, x + unit])], saved ?? 0);
    const bitrate = limits([24, 32, 48, 64, 96, 128, 256, 384], ' kbps', prefs.bitrateKbps),
      height = limits([480, 720, 1080, 1440, 2160], 'p', prefs.height),
      fps = limits([15, 30, 60], ' FPS', prefs.fps);
    bitrate.name = 'bitrateKbps';
    height.name = 'height';
    fps.name = 'fps';
    f.append(label(t('Ses Bit Hızı'), bitrate), label(t('Yayın Çözünürlüğü'), height), label(t('Kare Hızı'), fps));
    section.append(f);
    submit(
      f,
      t('Değişiklikleri Kaydet'),
      () => {
        update((server) => {
          server.quality = { bitrateKbps: +bitrate.value, height: +height.value, fps: +fps.value };
          recordAudit(
            server,
            'quality',
            [bitrate, height, fps].map((s) => s.selectedOptions[0].textContent).join(' / ')
          );
        });
        notify(t('Kalite tercihleri kaydedildi.'));
      },
      notify
    );
  }
  function tag(s, srv) {
    const sec = group(t('Sunucu Etiketi')),
      f = node('form', 'sgs-form'),
      t = textField(srv.tag || '', 4);
    f.append(label(t('Etiket'), t));
    sec.append(f);
    submit(
      f,
      t('Değişiklikleri Kaydet'),
      () => {
        update((server) => {
          server.tag = t.value.trim();
          recordAudit(server, msg('Sunucu etiketi güncellendi'), server.tag);
        });
        refresh();
        notify(t('Sunucu etiketi kaydedildi.'));
      },
      notify
    );
    if (srv.tag) line(sec, t('Önizleme'), node('strong', 'st-value', srv.tag));
  }
  function assets(s, srv) {
    const kind = page,
      dict = {
        emoji: [t('Emoji'), t('Emoji Yükle')],
        stickers: [t('Çıkartmalar'), t('Çıkartma Yükle')],
        sounds: [t('Ses Paneli'), t('Ses Yükle')],
      };
    const audio = kind === 'sounds',
      [heading, upload] = dict[kind],
      sec = group(heading),
      f = node('form', 'sgs-form');
    const name = textField('', 40),
      file = node('input', 'st-field');
    name.required = true;
    file.type = 'file';
    file.required = true;
    file.accept = audio ? 'audio/*' : 'image/png,image/jpeg,image/gif,image/webp';
    f.append(label(t('Ad'), name), label(t('Dosya'), file));
    sec.append(f);
    submit(
      f,
      upload,
      async () => {
        const title = name.value.trim(),
          blob = file.files[0];
        if (!title || !blob) throw Error(t('Ad ve dosya seç.'));
        if (
          audio
            ? !blob.type.startsWith('audio/')
            : !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(blob.type)
        )
          throw Error(t('Desteklenen bir dosya türü seç.'));
        const attachment = await saveAttachment(blob);
        try {
          update((server) => {
            server.assets ??= {};
            (server.assets[kind] ??= []).push({ id: crypto.randomUUID(), name: title, attachment });
            recordAudit(server, msg('Öğe yüklendi'), title);
          });
        } catch (e) {
          await removeAttachment(attachment.key);
          throw e;
        }
        refresh();
        notify(t('Dosya kaydedildi.'));
      },
      notify
    );
    for (const asset of srv.assets?.[kind] || []) {
      const inline = node('div', 'sgs-asset'),
        preview = button(audio ? t('Dinle') : t('Önizleme'), async () => {
          try {
            const bytes = await loadAttachment(asset.attachment.key);
            if (!bytes) throw Error(t('Dosya bulunamadı.'));
            if (!inline.isConnected) return;
            const url = URL.createObjectURL(bytes);
            previewUrls.add(url);
            if (audio) {
              previewAudio?.pause();
              previewAudio = new Audio(url);
              await previewAudio.play();
            } else {
              const img = node('img', 'sgs-preview');
              img.alt = asset.name;
              img.src = url;
              inline.replaceChildren(img);
            }
          } catch (e) {
            notify(e.message, true);
          }
        });
      if (audio) preview.dataset.noButtonSound = '';
      const remove = button(t('Kaldır'), () =>
        confirm(t('Öğeyi Kaldır'), t('{name} sunucu koleksiyonundan kaldırılacak.', { name: asset.name }), () => {
          update((server) => {
            server.assets[kind] = server.assets[kind].filter((a) => a.id !== asset.id);
            recordAudit(server, msg('Öğe kaldırıldı'), asset.name);
          });
          if (!attachmentInUse(service.read(), asset.attachment.key))
            void removeAttachment(asset.attachment.key).catch(() => notify(t('Dosya depodan kaldırılamadı.'), true));
          refresh();
        })
      );
      line(sec, asset.name, preview, remove);
      sec.append(inline);
    }
  }
  function invites(s, srv) {
    const sec = group(t('Davetler')),
      f = node('form', 'sgs-form');
    const network = !hasDirectoryAdapter() && (peerState()?.id || srv.spaceGovernance);
    const access = spaceAccess(srv);
    if (network) {
      const who = select([['everyone', t('Tüm üyeler')], ['admins', t('Yalnızca yöneticiler')]], access.mode);
      const queued = access.pending.some(entry => entry.status === 'queued' && entry.operation === 'invitePolicy');
      who.dataset.governance = 'inviteMode';
      who.disabled = queued || pendingAccessChanges.has('inviteMode');
      who.onchange = () => applyAccess(who, 'inviteMode', who.value);
      sec.append(label(t('Kimler davet gönderebilir?'), who));
      if (queued) sec.append(node('p', 'st-help', t('Değişiklik sıraya alındı. Sunucu sahibi bağlandığında işlenecek.')));
    }
    if (canManageSpace(srv)) {
      line(
        sec,
        t('Davetler'),
        button(srv.invitesPaused ? t('Davetleri Sürdür') : t('Davetleri Duraklat'), () => {
          update((server) => (server.invitesPaused = !server.invitesPaused));
          refresh();
        })
      );
    }
    if (network) {
      const create = button(
        t('Davet Oluştur'),
        () => {
          close();
          openSpaceInvitePicker(serverId);
        },
        'st-btn st-primary'
      );
      create.disabled = !access.canInvite || !!srv.invitesPaused;
      sec.append(
        create,
        node(
          'p',
          'st-help',
          t('Kişisel davetler arkadaşının alan izinlerine bağlıdır. Kısa bağlantıyı veya çevrimdışı bağlantıyı paylaşabilirsin.')
        )
      );
      return;
    }
    const duration = select(
        [
          [60, t('1 saat')],
          [1440, t('1 gün')],
          [10080, t('7 gün')],
          [0, t('Süresiz')],
        ],
        1440
      ),
      uses = select(
        [
          [0, t('Sınırsız')],
          [1, '1'],
          [5, '5'],
          [10, '10'],
        ],
        0
      );
    f.append(label(t('Davet Süresi'), duration), label(t('Kullanım Sınırı'), uses));
    sec.append(f);
    submit(
      f,
      t('Davet Oluştur'),
      () => {
        update((server) => createLocalInvite(server, { minutes: +duration.value, maxUses: +uses.value }));
        refresh();
      },
      notify
    ).disabled = !!srv.invitesPaused;
    for (const invite of srv.invites || []) {
      const prefs = getPreferences(),
        hidden = prefs.streamer && prefs.streamerHideInvites;
      const code = node('code', 'st-value', hidden ? '••••••••' : invite.id);
      line(
        sec,
        tp('{count} kullanım', invite.uses),
        code,
        button(t('Kopyala'), async () => {
          try {
            await navigator.clipboard.writeText(invite.id);
            notify(t('Davet kodu kopyalandı.'));
          } catch {
            notify(t('Davet kodu kopyalanamadı.'), true);
          }
        }),
        button(t('İptal Et'), () => {
          update((server) => (server.invites = server.invites.filter((i) => i.id !== invite.id)));
          refresh();
        })
      );
    }
  }
  function accessPage(s, srv) {
    const sec = group(t('Erişim')),
      f = node('form', 'sgs-form');
    const mode = select(
      [
        ['invite', t('Davet ile')],
        ['review', t('Başvuru ile')],
      ],
      srv.admission || 'invite'
    );
    f.append(label(t('Üye Katılımı'), mode));
    sec.append(f);
    submit(
      f,
      t('Değişiklikleri Kaydet'),
      () => {
        update((server) => {
          server.admission = mode.value;
          recordAudit(server, msg('Erişim ayarları güncellendi'), mode.selectedOptions[0].text);
        });
        refresh();
        notify(t('Erişim ayarları kaydedildi.'));
      },
      notify
    );
    if (srv.admission !== 'review') return;
    const pending = srv.applications || [];
    for (const id of pending)
      line(
        sec,
        s.people[id]?.name || id,
        ...[
          [t('Kabul Et'), true],
          [t('Reddet'), false],
        ].map(([title, accept]) =>
          button(title, () => {
            update((server, state) => {
              if (accept) joinServer(state, serverId, id);
              server.applications = server.applications.filter((v) => v !== id);
              recordAudit(server, accept ? msg('Başvuru onaylandı') : msg('Başvuru reddedildi'), id);
            });
            refresh();
          })
        )
      );
  }
  function integrations(s, srv) {
    const sec = group(t('Entegrasyonlar')),
      f = node('form', 'sgs-form'),
      name = textField('', 60);
    name.required = true;
    const channels = srv.channels.filter((c) => ['text', 'announcement'].includes(c.type));
    const channel = select(
      channels.map((c) => [c.id, c.name]),
      channels[0]?.id
    );
    f.append(label(t('Yerel Entegrasyon Adı'), name), label(t('Bildirim Kanalı'), channel));
    sec.append(f);
    submit(
      f,
      t('Entegrasyon Ekle'),
      () => {
        if (!name.value.trim() || !channel.value) throw Error(t('Bir ad ve metin kanalı seç.'));
        update((server) => {
          (server.integrations ??= []).push({
            id: crypto.randomUUID(),
            name: name.value.trim(),
            channel: channel.value,
          });
          recordAudit(server, msg('Entegrasyon eklendi'), name.value.trim());
        });
        refresh();
        notify(t('Entegrasyon eklendi.'));
      },
      notify
    );
    for (const integration of srv.integrations || [])
      line(
        sec,
        integration.name,
        button(t('Kaldır'), () => {
          update(
            (server) =>
              (server.integrations = server.integrations.filter((item) => item.id !== integration.id))
          );
          refresh();
        })
      );
  }
  function automod(s, srv) {
    const sec = group('AutoMod'),
      f = node('form', 'sgs-form'),
      enabled = check(t('Anahtar kelime kuralını etkinleştir'), srv.autoMod?.enabled);
    const words = node('textarea', 'st-field');
    words.value = (srv.autoMod?.words || []).join('\n');
    words.maxLength = 2000;
    f.append(enabled.l, label(t('Engellenecek kelimeler (her satıra bir tane)'), words));
    sec.append(f);
    submit(
      f,
      t('Kuralı Kaydet'),
      () => {
        const terms = [
          ...new Set(
            words.value
              .split(/\r?\n/)
              .map((x) => x.trim())
              .filter(Boolean)
          ),
        ];
        if (enabled.i.checked && !terms.length) throw Error(t('En az bir kelime gir.'));
        update((server) => {
          server.autoMod = { enabled: enabled.i.checked, words: terms };
          recordAudit(server, msg('AutoMod kuralı güncellendi'), tp('{count} kelime', terms.length));
        });
        refresh();
        notify(t('Kural kaydedildi.'));
      },
      notify
    );
    const test = textField('', 500),
      result = node('output', 'st-value');
    sec.append(label(t('Kuralı Dene'), test), result);
    test.oninput = () => {
      result.textContent = test.value
        ? autoModMatch(srv, test.value, 'fixture')
          ? t('Mesaj engellenecek')
          : t('Mesaja izin verilecek')
        : '';
    };
  }
  function community(s, srv) {
    const sec = group(t('Topluluğu Etkinleştir')),
      f = node('form', 'sgs-form'),
      enabled = check(t('Topluluk sunucusu'), srv.community?.enabled);
    const candidates = srv.channels
        .filter((c) => ['text', 'announcement'].includes(c.type))
        .map((c) => [c.id, c.name]),
      rules = select(candidates, srv.community?.rules || candidates[0]?.[0]),
      news = select(candidates, srv.community?.news || candidates.at(-1)?.[0]);
    f.append(enabled.l, label(t('Kurallar Kanalı'), rules), label(t('Topluluk Güncellemeleri Kanalı'), news));
    sec.append(f);
    submit(
      f,
      t('Değişiklikleri Kaydet'),
      () => {
        if (enabled.i.checked && (!rules.value || !news.value)) throw Error(t('Bir metin kanalı oluştur.'));
        update((server) => {
          server.community = { enabled: enabled.i.checked, rules: rules.value, news: news.value };
          recordAudit(server, msg('Topluluk ayarı güncellendi'), enabled.i.checked ? t('Etkin') : t('Kapalı'));
        });
        refresh();
        notify(t('Topluluk ayarları kaydedildi.'));
      },
      notify
    );
    if (srv.community?.enabled) line(sec, t('Topluluk Durumu'), node('span', 'st-value', t('Etkin')));
  }
  function template(s, srv, meta) {
    const sec = group(t('Sunucu Şablonu')),
      f = node('form', 'sgs-form'),
      name = textField(t('{name} Şablonu', { name: meta.name }));
    name.required = true;
    f.append(label(t('Şablon Adı'), name));
    sec.append(f);
    submit(
      f,
      t('Şablon Oluştur'),
      () => {
        if (!name.value.trim()) throw Error(t('Bir ad gir.'));
        update((server) => {
          server.template = { name: name.value.trim(), ...snapshotSpace(server) };
          recordAudit(server, msg('Şablon oluşturuldu'), name.value.trim());
        });
        refresh();
        notify(t('Şablon oluşturuldu.'));
      },
      notify
    );
    const template = srv.template;
    if (!template) return;
    const use = node('form', 'sgs-form'),
      target = textField(template.name);
    target.required = true;
    use.append(label(t('Yeni Sunucu Adı'), target));
    sec.append(use);
    submit(
      use,
      t('Şablondan Sunucu Oluştur'),
      () => {
        if (!target.value.trim()) throw Error(t('Bir ad gir.'));
        const id = crypto.randomUUID(),
          record = { id, name: target.value.trim(), color: meta.color, icon: '' };
        service.change((state) => (state.serverInfo[id] = instantiateSpace(template)));
        try {
          saveServers([...listServers(), record]);
        } catch (e) {
          service.change((state) => {
            delete state.serverInfo[id];
          });
          throw e;
        }
        notify(t('Yeni sunucu oluşturuldu.'));
      },
      notify
    );
    line(
      sec,
      template.name,
      node('span', 'st-value', [tp('{count} kanal', template.channels.length), tp('{count} rol', template.roles.length)].join(' · ')),
      button(t('Şablonu Kaldır'), () => {
        update((server) => delete server.template);
        refresh();
      })
    );
  }
  function audit(s, srv) {
    const g = group(t('Denetim Kaydı'));
    for (const e of srv.audit || [])
      line(
        g,
        t(auditNames[e.event] || e.event),
        node('span', 'st-value', s.people[e.subject]?.name || e.subject),
        node('time', 'st-help', new Date(e.at).toLocaleString(getLanguage()))
      );
    if (!srv.audit?.length) g.append(node('p', 'st-help', t('Henüz bir yönetim işlemi yok.')));
  }
  const languageChanged = () => refresh();
  function governanceChanged() {
    if (!layer.isConnected) return;
    const currentRoom = service.read().serverInfo[serverId];
    const access = spaceAccess(currentRoom);
    if (!access.admin) return close();
    if ((page === 'members' || page === 'invites') && JSON.stringify(access) !== displayedAccess) refresh();
  }
  window.addEventListener('social-change', governanceChanged);
  window.addEventListener('turkcord-language-change', languageChanged);
  openServer = close;
  document.addEventListener('keydown', keys, true);
  layer.onmousedown = (e) => {
    if (e.target === layer) close();
  };
  refresh(false);
  box.focus();
  return close;
}
