import { categoryOf, categoriesOf, inheritCategory } from './space-categories.js';
import { canManageSpace } from './space-commands.js';
import { peerState } from './embedded-peers.js';
import { hasDirectoryAdapter } from './rendezvous.js';
import { openSpaceInvitePicker } from './space-invite.js';

import { getSocialService, attachmentInUse, removeAttachment } from './social-service.mjs';
import { createLocalInvite, recordAudit } from './server-policy.js';
import { icon, x } from './social-icons.js';

const sections = ['Genel Görünüm', 'İzinler', 'Davetler', 'Entegrasyonlar'];
const slowSeconds = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
const duration = (n) =>
  !n ? 'Kapalı' : n < 60 ? n + ' saniye' : n < 3600 ? n / 60 + ' dakika' : n / 3600 + ' saat';

export function openChannelSettings(
  serverId,
  channelId,
  { onClose, onDelete, confirmDeletion = false } = {}
) {
  const service = getSocialService(),
    state = () => service.read(),
    room = () => state().serverInfo[serverId];
  const current = () => room()?.channels.find((c) => c.id === channelId);
  if (!current() || !canManageSpace(room())) return;
  const layer = document.createElement('div'),
    focus = document.activeElement,
    events = new AbortController();
  const previous = [...document.body.children].filter((n) => n instanceof HTMLElement && !n.inert);
  layer.className = 'sh-channel-editor sh-social-dialog';
  layer.setAttribute('role', 'dialog');
  layer.setAttribute('aria-modal', 'true');
  layer.setAttribute('aria-label', 'Kanal Ayarları');
  previous.forEach((n) => (n.inert = true));
  document.body.append(layer);
  let page = sections[0],
    confirmation = confirmDeletion,
    notice = '';
  const action = (act, label, id = '', cls = '') =>
    `<button type="button" class="sh-button ${cls}" data-editor="${act}" data-key="${x(id)}">${label}</button>`;
  const field = (label, control) => `<label>${label}${control}</label>`;
  const submit = (label) => `<footer><button class="sh-primary">${label}</button></footer>`;
  function change(fn) {
    service.change((s) => {
      const r = s.serverInfo[serverId];
      if (!canManageSpace(r)) throw Error('Bu alanı yönetme iznin yok.');
      const c = r.channels.find((v) => v.id === channelId);
      if (!c) throw Error('Kanal bulunamadı.');
      fn(s, r, c);
    });
    window.dispatchEvent(new Event('rendezvous-spaces'));
  }
  function close(deleted = false) {
    events.abort();
    layer.remove();
    previous.forEach((n) => (n.inert = false));
    focus?.focus?.({ preventScroll: true });
    if (deleted) onDelete?.(room().channels[0]?.id);
    else onClose?.();
  }
  function overview(c, r) {
    const groups = [['', 'Kanal türüne göre'], ...categoriesOf(r).map((g) => [g.id, g.name])];
    return `<form data-form="overview">${field('Kanal Adı', `<input name="name" required maxlength="100" value="${x(c.name)}">`)}${field('Kanal Konusu', `<textarea name="topic" maxlength="1024" rows="4">${x(c.topic || '')}</textarea>`)}
      ${field('Yavaş Mod', `<select name="slow">${slowSeconds.map((n) => `<option value="${n}" ${Number(c.slowMode || 0) === n ? 'selected' : ''}>${duration(n)}</option>`).join('')}</select>`)}
      ${field('Kategori', `<select name="category">${groups.map(([id, n]) => `<option value="${x(id)}" ${c.categoryId === id ? 'selected' : ''}>${x(n)}</option>`).join('')}</select>`)}<label class="sh-check"><input type="checkbox" name="sync"> Kategorinin izinlerini eşitle</label>${submit('Değişiklikleri Kaydet')}</form>`;
  }
  function permissions(c, r) {
    const check = (name, label, checked, value = 'on') =>
      `<label class="sh-check"><input name="${name}" value="${x(value)}" type="checkbox" ${checked ? 'checked' : ''}> ${x(label)}</label>`;
    return `<form data-form="permissions"><h3>Kanal İzinleri</h3>${action('sync-category', 'Kategori İzinleriyle Eşitle')}${check('private', 'Özel Kanal', c.private)}${r.roles.length ? `<h4>Kanalı Görüntüleyebilen Roller</h4>${r.roles.map((v) => check('viewer', v.name, c.viewerRoles?.includes(v.id), v.id)).join('')}` : ''}
      ${check('readOnly', 'Yalnızca yöneticiler mesaj gönderebilir', c.readOnly)}${r.roles.length ? `<h4>Mesaj Gönderebilen Roller</h4>${r.roles.map((v) => check('speaker', v.name, c.speakerRoles?.includes(v.id), v.id)).join('')}` : ''}${submit('Değişiklikleri Kaydet')}</form>`;
  }
  function invites(c, r) {
    if (peerState() && !hasDirectoryAdapter())
      return `<div class="sh-editor-actions">${action('pause', r.invitesPaused ? 'Davetlere Devam Et' : 'Davetleri Duraklat')}${r.invitesPaused ? '' : action('invite', 'Davet Oluştur', '', 'sh-primary')}</div><p>Arkadaş seçerek kişisel kısa alan daveti gönderebilirsin. Kanalın erişim izinleri geçerlidir.</p>`;
    const rows = (r.invites || []).filter((v) => v.channelId === channelId);
    return `<div class="sh-editor-actions">${action('pause', r.invitesPaused ? 'Davetlere Devam Et' : 'Davetleri Duraklat')}${action('invite', 'Davet Oluştur', '', 'sh-primary')}</div><h4>Kullanımlar</h4>${rows.map((v) => `<div class="sh-invite-row"><code>${x(v.id)}</code><span>${v.uses}/${v.maxUses || '∞'}</span>${action('revoke', 'İptal Et', v.id)}</div>`).join('') || '<p class="sh-muted">Bu kanalda etkin davet yok.</p>'}`;
  }
  function integrations(c) {
    return `<form data-form="hook"><h3>Webhooklar</h3><p>Yapılandırma bu cihazda saklanır. Mesaj almak için sunucu bağlantısı gerekir.</p>${field('Ad', '<input name="name" maxlength="60" required>')}${submit('Webhook Oluştur')}</form>${(c.hooks || []).map((h) => `<div class="sh-editor-actions"><span>${x(h.name)}</span>${action('remove-hook', 'Kaldır', h.id)}</div>`).join('')}`;
  }
  function render() {
    const c = current(),
      r = room();
    if (!c) {
      close(true);
      return;
    }
    const builders = [overview, permissions, invites, integrations];
    layer.innerHTML = `<div class="sh-editor-body"><aside><small>${x(c.name)}</small><nav role="tablist">${sections.map((title) => `<button type="button" role="tab" aria-selected="${page === title}" data-editor="page" data-key="${x(title)}">${title}</button>`).join('')}</nav>${action('delete-prompt', 'Kanalı Sil', '', 'sh-delete')}</aside>
      <article><header><h2>${x(page)}</h2>${action('close', icon('close'), '', 'sh-editor-close')}</header><main>${confirmation ? `<h3>Kanalı Sil</h3><p>${x(c.name)} kanalını, bağlı konularını ve mesajlarını silmek istiyor musun?</p>${action('delete-confirm', 'Kanalı Sil', '', 'sh-danger')} ${action('cancel', 'Vazgeç')}` : builders[sections.indexOf(page)](c, r)}<p class="sh-editor-status" role="status">${x(notice)}</p></main></article></div>`;
  }
  layer.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-editor]');
    if (!b) return;
    const k = b.dataset.key;
    try {
      switch (b.dataset.editor) {
        case 'close':
          close();
          return;
        case 'page':
          page = k;
          confirmation = false;
          notice = '';
          break;
        case 'sync-category':
          change((s, r, c) => {
            const group = categoriesOf(r).find((g) => g.id === categoryOf(c));
            if (group) inheritCategory(c, group);
          });
          notice = 'Kategori izinleri eşitlendi.';
          break;
        case 'delete-prompt':
          confirmation = true;
          break;
        case 'cancel':
          confirmation = false;
          break;
        case 'delete-confirm': {
          const orphanKeys = new Set();
          change((s, r) => {
            const removed = new Set([channelId]);
            for (let i = 0; i < r.channels.length; i++) {
              for (const q of r.channels) if (removed.has(q.parent)) removed.add(q.id);
            }
            r.channels = r.channels.filter((v) => !removed.has(v.id));
            r.invites = (r.invites || []).filter((v) => !removed.has(v.channelId));
            for (const id of removed) {
              if (r.mutedChannels) delete r.mutedChannels[id];
              if (r.notificationOverrides) delete r.notificationOverrides[id];
              const scope = 'server/' + serverId + '/' + id;
              for (const m of s.messages[scope] || []) if (m.attachment) orphanKeys.add(m.attachment.key);
              delete s.messages[scope];
              delete s.drafts[scope];
            }
            for (const group of Object.values(s.messages))
              for (const m of group) if (removed.has(m.thread)) delete m.thread;
            recordAudit(r, 'channel-deleted', channelId);
          });
          close(true);
          const snapshot = state();
          await Promise.all(
            [...orphanKeys].filter((key) => !attachmentInUse(snapshot, key)).map(removeAttachment)
          );
          return;
        }
        case 'invite':
          if (peerState() && !hasDirectoryAdapter()) {
            close();
            openSpaceInvitePicker(serverId);
            return;
          }
          change((s, r) => {
            const v = createLocalInvite(r);
            v.channelId = channelId;
          });
          break;
        case 'pause':
          change((s, r) => {
            r.invitesPaused = !r.invitesPaused;
          });
          break;
        case 'revoke':
          change((s, r) => {
            r.invites = (r.invites || []).filter((v) => v.channelId !== channelId || v.id !== k);
          });
          break;
        case 'remove-hook':
          change((s, r, c) => {
            c.hooks = c.hooks.filter((h) => h.id !== k);
          });
          break;
      }
    } catch (error) {
      notice = error.message;
    }
    render();
  });
  layer.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target,
      d = new FormData(f);
    try {
      change((s, r, c) => {
        if (f.dataset.form === 'overview') {
          const name = d.get('name').trim();
          if (!name) throw Error('Bir kanal adı gir.');
          Object.assign(c, {
            name,
            topic: d.get('topic').trim(),
            slowMode: Number(d.get('slow')),
            categoryId: d.get('category'),
            categorySynced: c.categoryId === d.get('category') ? c.categorySynced : false,
          });
          if (d.has('sync')) {
            const group = categoriesOf(r).find((g) => g.id === categoryOf(c));
            if (group) inheritCategory(c, group);
          }
        }
        if (f.dataset.form === 'permissions')
          Object.assign(c, {
            categorySynced: false,
            private: !!d.get('private'),
            readOnly: !!d.get('readOnly'),
            viewerRoles: d.getAll('viewer'),
            speakerRoles: d.getAll('speaker'),
          });
        if (f.dataset.form === 'hook') {
          const id = 'hook-' + crypto.randomUUID(),
            name = d.get('name').trim();
          if (!name) throw Error('Bir ad gir.');
          (c.hooks ??= []).push({ id, name });
        }
        recordAudit(r, 'channel-' + f.dataset.form, c.id);
      });
    } catch (error) {
      notice = error.message;
      const box = layer.querySelector('.sh-editor-status');
      if (box) box.textContent = notice;
    }
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (confirmation) {
          confirmation = false;
          render();
        } else close();
      }
      if (e.key === 'Tab') {
        const nodes = [...layer.querySelectorAll('button,input,textarea,select')];
        const first = nodes[0],
          last = nodes.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    { signal: events.signal, capture: true }
  );
  render();
  layer.querySelector('.sh-editor-close').focus();
  return close;
}
