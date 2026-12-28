import { t, msg } from './i18n.js';
import { categoryOf, categoriesOf, inheritCategory } from './space-categories.js';
import { canManageSpace } from './space-commands.js';
import { peerState } from './embedded-peers.js';
import { hasDirectoryAdapter } from './rendezvous.js';
import { openSpaceInvitePicker } from './space-invite.js';

import { getSocialService, attachmentInUse, removeAttachment } from './social-service.mjs';
import { createLocalInvite, recordAudit } from './server-policy.js';
import { icon, x } from './social-icons.js';
import { getPreferences } from './settings-store.js';

const sections = [msg('Genel Görünüm'), msg('İzinler'), msg('Davetler'), msg('Entegrasyonlar')];
const slowSeconds = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
const duration = (n) =>
  !n ? t('Kapalı') : n < 60 ? n + ' saniye' : n < 3600 ? n / 60 + ' dakika' : n / 3600 + ' saat';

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
  layer.className = 'sh-channel-editor sh-social-dialog st-overlay';
  layer.setAttribute('role', 'dialog');
  layer.setAttribute('aria-modal', 'true');
  layer.setAttribute('aria-label', t('Kanal Ayarları'));
  previous.forEach((n) => (n.inert = true));
  document.body.append(layer);
  window.dispatchEvent(new Event('settings-visibility-change'));
  let page = sections[0],
    confirmation = confirmDeletion,
    notice = '',
    failed = false;
  const action = (act, label, id = '', cls = '') =>
    `<button type="button" class="sh-button st-btn ${cls}" data-editor="${act}" data-key="${x(id)}">${label}</button>`;
  const field = (label, control) => `<label class="sgs-field">${label}${control}</label>`;
  const submit = (label) => `<footer><button class="sh-primary st-btn st-primary">${label}</button></footer>`;
  function change(fn) {
    service.change((s) => {
      const r = s.serverInfo[serverId];
      if (!canManageSpace(r)) throw Error(t('Bu alanı yönetme iznin yok.'));
      const c = r.channels.find((v) => v.id === channelId);
      if (!c) throw Error(t('Kanal bulunamadı.'));
      fn(s, r, c);
    });
    window.dispatchEvent(new Event('rendezvous-spaces'));
  }
  function close(deleted = false) {
    if (!layer.isConnected) return;
    events.abort();
    layer.remove();
    window.dispatchEvent(new Event('settings-visibility-change'));
    previous.forEach((n) => (n.inert = false));
    focus?.focus?.({ preventScroll: true });
    if (deleted) onDelete?.(room()?.channels[0]?.id);
    else onClose?.();
  }
  function overview(c, r) {
    const groups = [['', t('Kanal türüne göre')], ...categoriesOf(r).map((g) => [g.id, g.name])];
    return `<form data-form="overview" class="sgs-form">
      ${field(t('Kanal Adı'), `<input class="st-field" name="name" required maxlength="100" value="${x(c.name)}">`)}
      ${field(t('Kanal Konusu'), `<textarea class="st-field" name="topic" maxlength="1024" rows="4" placeholder="${t('Kanalın ne için kullanıldığını yaz.')}">${x(c.topic || '')}</textarea>`)}
      <div class="sgs-columns">
        ${field(t('Yavaş Mod'), `<select class="st-select" name="slow">${slowSeconds.map((n) => `<option value="${n}" ${Number(c.slowMode || 0) === n ? 'selected' : ''}>${duration(n)}</option>`).join('')}</select>`)}
        ${field(t('Kategori'), `<select class="st-select" name="category">${groups.map(([id, n]) => `<option value="${x(id)}" ${c.categoryId === id ? 'selected' : ''}>${x(n)}</option>`).join('')}</select>`)}
      </div>
      <label class="sh-check sgs-check"><input type="checkbox" name="sync"> ${t('Kategori izinleriyle eşitle')}</label>
      ${submit(t('Değişiklikleri Kaydet'))}</form>`;
  }
  function permissions(c, r) {
    const check = (name, label, checked, value = 'on') =>
      `<label class="sh-check sgs-check"><input name="${name}" value="${x(value)}" type="checkbox" ${checked ? 'checked' : ''}> ${x(label)}</label>`;
    return `<form data-form="permissions"><h3>${t('Kanal İzinleri')}</h3>${action('sync-category', t('Kategori İzinleriyle Eşitle'))}${check('private', t('Özel Kanal'), c.private)}${r.roles.length ? `<h4>${t('Kanalı Görüntüleyebilen Roller')}</h4>${r.roles.map((v) => check('viewer', v.name, c.viewerRoles?.includes(v.id), v.id)).join('')}` : ''}
      ${check('readOnly', t('Yalnızca yöneticiler mesaj gönderebilir'), c.readOnly)}${r.roles.length ? `<h4>${t('Mesaj Gönderebilen Roller')}</h4>${r.roles.map((v) => check('speaker', v.name, c.speakerRoles?.includes(v.id), v.id)).join('')}` : ''}${submit(t('Değişiklikleri Kaydet'))}</form>`;
  }
  function invites(c, r) {
    const actions = `<div class="sh-editor-actions">
      ${action('pause', r.invitesPaused ? t('Davetlere Devam Et') : t('Davetleri Duraklat'))}
      ${r.invitesPaused ? '' : action('invite', t('Davet Oluştur'), '', 'sh-primary st-primary')}
    </div>`;
    if (peerState() && !hasDirectoryAdapter())
      return actions + `<p>${t('Bir arkadaşına kişisel davet gönderebilirsin. Kanalın erişim izinleri geçerlidir.')}</p>`;
    const rows = (r.invites || []).filter((v) => v.channelId === channelId);
    const prefs = getPreferences(),
      hidden = prefs.streamer && prefs.streamerHideInvites;
    return actions + `<h3>${t('Davet kodları')}</h3>` + (rows.map((v) => `
      <div class="sh-invite-row">
        <code>${hidden ? '••••••••' : x(v.id)}</code>
        <span>${t('{uses}/{value} kullanım', { uses: x(v.uses), value: x(v.maxUses || '∞') })}</span>
        ${action('copy', t('Kopyala'), v.id)}
        ${action('revoke', t('İptal Et'), v.id)}
      </div>`).join('') || `<p class="sh-muted">${t('Bu kanalda etkin davet yok.')}</p>`);
  }
  function integrations(c) {
    return `<form data-form="hook" class="sgs-form"><h3>${t('Webhooklar')}</h3><p>${t('Yapılandırma bu cihazda saklanır. Mesaj almak için sunucu bağlantısı gerekir.')}</p>${field(t('Ad'), '<input class="st-field" name="name" maxlength="60" required>')}${submit(t('Webhook Oluştur'))}</form>${(c.hooks || []).map((h) => `<div class="sh-editor-actions"><span>${x(h.name)}</span>${action('remove-hook', t('Kaldır'), h.id)}</div>`).join('')}`;
  }
  function render(source) {
    const c = current(),
      r = room();
    if (!c) {
      close(true);
      return;
    }
    const builders = [overview, permissions, invites, integrations];
    const tabs = sections.map((title, i) => `<button type="button" id="channel-tab-${i}"
      class="st-navitem${page === title ? ' st-active' : ''}" role="tab" aria-selected="${page === title}"
      aria-controls="channel-panel" tabindex="${page === title ? 0 : -1}"
      data-editor="page" data-key="${x(title)}">${x(t(title))}</button>`).join('');
    const index = sections.indexOf(page);
    const previousTop = layer.querySelector('.st-scroll')?.scrollTop || 0;
    layer.innerHTML = `<div class="sh-editor-body st-modal">
      <aside class="st-nav">
        <strong class="sgs-guild" title="${x(c.name)}">${x(c.name)}</strong>
        <div class="st-sidebar-list">
          <nav role="tablist" aria-label="${t('Kanal ayarları')}" aria-orientation="vertical">${tabs}</nav>
          <button type="button" class="sh-delete st-navitem st-signout" data-editor="delete-prompt">${t('Kanalı Sil')}</button>
        </div>
      </aside>
      <article class="st-main">
        <header class="st-header"><h2>${confirmation ? t('Kanalı Sil') : x(t(page))}</h2>
          <button type="button" class="sh-editor-close st-close" data-editor="close" aria-label="${t('Kapat')}" title="${t('Kapat (Esc)')}">${icon('close')}</button>
        </header>
        <main class="st-scroll"><div class="st-content">
          <section class="st-section" id="channel-panel" role="tabpanel" aria-labelledby="channel-tab-${index}">
            ${confirmation ? `<p>${t('{name} kanalını, bağlı konularını ve mesajlarını silmek istiyor musun?', { name: x(c.name) })}</p>
            <div class="st-dialog-actions">${action('cancel', t('Vazgeç'))}${action('delete-confirm', t('Kanalı Sil'), '', 'sh-danger st-primary')}</div>` : builders[index](c, r)}
          </section>
        </div></main>
        <p class="sh-editor-status st-status${failed ? ' st-error' : ''}" role="status">${x(notice)}</p>
      </article>
    </div>`;
    const selected = layer.querySelector('[aria-selected="true"]');
    let target = selected;
    if (confirmation) target = layer.querySelector('[data-editor="cancel"]');
    else if (source && source.dataset.editor !== 'page') {
      layer.querySelector('.st-scroll').scrollTop = previousTop;
      const match = [...layer.querySelectorAll('button')].find((item) =>
        item.dataset.editor === source.dataset.editor && item.dataset.key === source.dataset.key);
      target = match || selected;
    }
    target.focus();
  }
  layer.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-editor]');
    if (!b) return;
    const k = b.dataset.key;
    notice = '';
    failed = false;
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
          notice = t('Kategori izinleri eşitlendi.');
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
            r.deletedChannels = [...new Set([...(r.deletedChannels || []), ...removed])];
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
        case 'copy':
          try {
            await navigator.clipboard.writeText(k);
            notice = t('Davet kodu kopyalandı.');
          } catch {
            throw Error(t('Davet kodu kopyalanamadı.'));
          }
          if (!b.isConnected) return;
          break;
        case 'invite':
          if (room().invitesPaused) throw Error(t('Davetler duraklatıldı.'));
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
      failed = true;
    }
    render(b);
  });
  layer.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target,
      d = new FormData(f);
    try {
      change((s, r, c) => {
        if (f.dataset.form === 'overview') {
          const name = d.get('name').trim();
          if (!name) throw Error(t('Bir kanal adı gir.'));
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
          if (!name) throw Error(t('Bir ad gir.'));
          (c.hooks ??= []).push({ id, name });
        }
        recordAudit(r, 'channel-' + f.dataset.form, c.id);
      });
      failed = false;
      notice = f.dataset.form === 'hook' ? t('Webhook oluşturuldu.') : t('Değişiklikler kaydedildi.');
      render(e.submitter);
    } catch (error) {
      notice = error.message;
      const box = layer.querySelector('.sh-editor-status');
      if (box) {
        box.classList.add('st-error');
        box.textContent = notice;
      }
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
      if (e.target.matches?.('[role="tab"]') && ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const index = sections.indexOf(page);
        const delta = ['ArrowUp', 'ArrowLeft'].includes(e.key) ? -1 : 1;
        page = e.key === 'Home' ? sections[0] : e.key === 'End' ? sections.at(-1) :
          sections[(index + delta + sections.length) % sections.length];
        confirmation = false;
        notice = '';
        render();
      }
      if (e.key === 'Tab') {
        const nodes = [...layer.querySelectorAll('button,input,textarea,select')].filter((n) => !n.disabled && n.tabIndex >= 0);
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
  window.addEventListener('turkcord-language-change', () => render(), { signal: events.signal });
  render();
  return close;
}
