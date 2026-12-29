import { getLanguage, languages, msg, setLanguage, t, tp } from './i18n.js';
import { characterPicker } from './character-picker.js';
import { emblems, currentEmblem, emblemImage } from './brand.js';
import { profileForServer } from './server-policy.js';
import { getSocialService } from './social-service.mjs';
import { getProfile, updateProfile, listServers } from './state.js';
import { applyPreferences, getPreferences, savePreferences } from './settings-store.js';
import {
  categories,
  profileCategory,
  resolveSection,
  searchSettings,
  settingsFilePicker,
  settingsGroups,
} from './settings-nav.js';
import {
  customActions,
  customBindings,
  defaultShortcuts,
  keyChord,
  chordLabel,
  acceptableCustomKey,
} from './desktop-shortcuts.mjs';
import { readMediaPreferences, updateMediaPreferences } from './media-engine.js';
import { speakLocally } from './speech-notifications.mjs';
import { confirmAction } from './action-feedback.js';
import { previewButtonSound } from './button-sounds.js';

const sheet = document.createElement('link');
sheet.rel = 'stylesheet';
sheet.href = new URL('./settings.css', import.meta.url).href;
if (![...document.styleSheets].some((s) => s.href === sheet.href)) document.head.append(sheet);
applyPreferences();

const glyphs = {
  person: 'M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm-9 9a9 8 0 0 1 18 0',
  search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  shield: 'M12 2l9 4v5c0 5-4 9-9 11-5-2-9-6-9-11V6zM12 8v5',
  messages:
    'M20 14a7 7 0 0 0 1-4c0-5-4-8-10-8s-10 4-10 9c0 2 1 4 3 6l-1 4 5-2 2 1m11-5a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
  bell: 'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 21h4',
  gem: 'M12 2l8 6v8l-8 6-8-6V8zM12 6l4 4v4l-4 4-4-4v-4z',
  monitor: 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 18v3m-4 0h8',
  game: 'M8 6h8c3 0 4 2 5 7l1 4c0 3-3 4-5 2l-3-3h-4l-3 3c-2 2-5 1-5-2l1-4c1-5 2-7 5-7Zm0 3v4m-2-2h4m5 1h.1m2-2h.1',
  layers: 'm2 8 10-5 10 5-10 5L2 8Zm0 4 10 5 10-5M2 16l10 5 10-5',
  code: 'm7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  exit: 'M10 3H4v18h6m-2-9h13m-5-5 5 5-5 5',
  speaker: 'M3 9h4l5-4v14l-5-4H3zM16 9a5 5 0 0 1 0 6M19 6a9 9 0 0 1 0 12',
  mic: 'M9 5a3 3 0 1 1 6 0v7a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3M8 22h8',
  palette: 'M12 2a10 10 0 1 0 0 20c3 0 3-2 2-4s1-3 3-3c7 0 6-13-5-13ZM6 10h.1M9 6h.1M15 6h.1M18 10h.1',
  access: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 5h.1M6 9l6 1 6-1m-6 2v3l3 5m-3-5-3 5',
  language: 'M2 5h12m-7-3v3m5 1c-1 6-5 10-10 12m2-9c2 4 4 7 8 8m1 4 5-12 5 12m-8-4h6',
  close: 'm5 5 14 14m0-14L5 19',
  next: 'm9 3 8 9-8 9',
  edit: 'm4 16 12-12 4 4L8 20l-5 1z',
};
function icon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'st-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', glyphs[kind] || glyphs.gem);
  svg.append(path);
  return svg;
}
function el(tag, cls, content) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (content !== undefined) node.textContent = content;
  return node;
}
function btn(label, action, cls = 'st-btn') {
  const b = el('button', cls, label);
  b.type = 'button';
  b.onclick = action;
  return b;
}
function avatar(profile) {
  const a = el('span', 'st-avatar');
  a.style.backgroundColor = profile.color || '#586074';
  if (/^data:image\/(?:png|webp|gif|jpeg);base64,/i.test(profile.avatar || '')) {
    const img = el('img');
    img.src = profile.avatar;
    img.alt = '';
    a.append(img);
  } else a.textContent = (profile.name || 'S').slice(0, 1).toLocaleUpperCase(getLanguage());
  if (['orbit', 'leaf', 'stars'].includes(profile.decoration))
    a.classList.add('st-deco-' + profile.decoration);
  return a;
}
function focusables(parent) {
  return [
    ...parent.querySelectorAll('button,input,select,textarea,summary,a[href],[tabindex="0"]'),
  ].filter(
    (n) => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length &&
      !n.matches('input[type="radio"]:not(:checked)')
  );
}
let current = null;

export function openSettings({ section = 'account', onClose, serverProfile = '' } = {}) {
  if (current) {
    if (serverProfile) current.selectServerProfile(serverProfile);
    current.go(section);
    return current.close;
  }
  const initiator = document.activeElement,
    overlay = el('div', 'st-overlay'),
    modal = el('div', 'st-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-label', t('Kullanıcı Ayarları'));
  modal.tabIndex = -1;
  const nav = el('aside', 'st-nav'),
    profileBtn = btn('', () => go('profile'), 'st-sbprofile');
  const searchLabel = el('label', 'st-search'),
    search = el('input');
  search.type = 'search';
  search.placeholder = t('Ayarlarda ara');
  search.setAttribute('aria-label', t('Ayarlarda ara'));
  searchLabel.append(icon('search'), search);
  const links = el('nav', 'st-sidebar-list');
  links.setAttribute('aria-label', t('Kullanıcı Ayarları'));
  nav.append(profileBtn, searchLabel, links);
  const main = el('div', 'st-main'),
    header = el('div', 'st-header'),
    title = el('h1');
  const dismiss = btn('', () => close(), 'st-close');
  dismiss.setAttribute('aria-label', t('Kapat'));
  dismiss.title = t('Kapat (Esc)');
  dismiss.append(icon('close'));
  const scroll = el('div', 'st-scroll'),
    content = el('div', 'st-content');
  header.append(title, dismiss);
  scroll.append(content);
  main.append(header, scroll);
  modal.append(nav, main);
  overlay.append(modal);
  const siblings = [...document.body.children].filter((n) => n instanceof HTMLElement && !n.inert);
  siblings.forEach((n) => (n.inert = true));
  document.body.append(overlay);
  window.dispatchEvent(new Event('settings-visibility-change'));
  const validProfileServer = (id) => (listServers().some((server) => server.id === id) ? id : '');
  let profileServer = validProfileServer(serverProfile),
    page = '',
    active = '',
    mediaDisposer,
    popup = null,
    mediaEpoch = 0,
    frame = 0,
    jumpPosition = null,
    helpId = 0;

  function renderProfileHeader() {
    const p = getProfile(),
      label = el('span'),
      sub = el('small', null, t('Profilleri Düzenle'));
    const pencil = icon('edit');
    pencil.style.width = '.85em';
    sub.append(pencil);
    label.append(el('strong', null, p.name), sub);
    profileBtn.replaceChildren(avatar(p), label);
  }
  function sectionButtons(item) {
    const [id, label, mark, sections] = item;
    const b = btn('', () => go(id), 'st-navitem' + (page === id ? ' st-active' : ''));
    b.append(icon(mark), el('span', null, t(label)));
    b.setAttribute('aria-expanded', String(id === page));
    links.append(b);
    if (page !== id) return;
    const list = el('div', 'st-subnav');
    for (const [sub, text] of sections) {
      const l = btn(t(text), () => go(sub), 'st-child');
      l.dataset.id = sub;
      list.append(l);
    }
    links.append(list);
  }
  function renderLinks() {
    const oldScroll = links.scrollTop;
    links.replaceChildren();
    if (search.value.trim()) {
      const results = searchSettings(search.value);
      for (const row of results) {
        const b = btn(
          '',
          () => {
            search.value = '';
            go(row.id);
          },
          'st-result'
        );
        b.append(el('strong', null, row.title), el('small', null, row.label));
        links.append(b);
      }
      if (!results.length) links.append(el('p', 'st-help', t('Sonuç bulunamadı.')));
    } else {
      if (page === 'profile') sectionButtons(profileCategory);
      for (const [group, items] of settingsGroups) {
        if (group) links.append(el('div', 'st-grouplabel', t(group)));
        items.forEach(sectionButtons);
      }
      const signOut = btn(
        t('Çıkış Yap'),
        () =>
          dialog(t('Çıkış Yap'), ({ card, submit }) => {
            card.append(
              el(
                'p',
                null,
                t('Bu cihazdaki oturumunu kapatmak istiyor musun? Yerel profilin ve mesajların cihazda saklanır.')
              )
            );
            submit(t('Çıkış Yap'), async () => {
              await window.desktop.lockAccount();
            });
          }),
        'st-navitem st-signout'
      );
      signOut.prepend(icon('exit'));
      links.append(signOut);
    }
    links.scrollTop = search.value.trim() ? 0 : oldScroll;
    mark(active);
  }
  function mark(id) {
    active = id;
    for (const node of links.querySelectorAll('.st-child')) {
      const sel = node.dataset.id === id;
      node.classList.toggle('st-selected', sel);
      if (sel) node.setAttribute('aria-current', 'location');
      else node.removeAttribute('aria-current');
    }
  }
  function go(destination) {
    const route = resolveSection(destination),
      fromNav = nav.contains(document.activeElement),
      changed = route.page !== page;
    page = route.page;
    active = route.section;
    search.value = '';
    renderLinks();
    if (changed) renderPage();
    jump(route.section);
    const item = links.querySelector(destination === page ? '.st-active' : '.st-selected');
    if (fromNav) item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function jump(id) {
    const target = [...content.querySelectorAll('[data-st-section],[data-media-section]')].find(
      (n) => n.dataset.stSection === id || n.dataset.mediaSection === id
    );
    if (!target) return;
    if (id === categories.find(([key]) => key === page)?.[3][0][0]) scroll.scrollTop = 0;
    else target.scrollIntoView({ block: 'start', inline: 'nearest' });
    jumpPosition = scroll.scrollTop;
    mark(id);
  }
  function trackScroll() {
    if (page === 'media') return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!overlay.isConnected || scroll.scrollTop === jumpPosition) return;
      jumpPosition = null;
      const sections = [...content.querySelectorAll('[data-st-section]')];
      if (!sections.length) return;
      const top = scroll.getBoundingClientRect().top + 38;
      const seen = sections.filter((s) => s.getBoundingClientRect().top <= top);
      if (scroll.scrollTop && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 2)
        mark(sections.at(-1).dataset.stSection);
      else mark((seen.at(-1) || sections[0]).dataset.stSection);
    });
  }
  function close() {
    if (!overlay.isConnected) return;
    ++mediaEpoch;
    mediaDisposer?.();
    cancelAnimationFrame(frame);
    popup?.close();
    window.removeEventListener('keydown', keys, true);
    window.removeEventListener('profile-change', renderProfileHeader);
    window.removeEventListener('turkcord-language-change', languageChanged);
    overlay.remove();
    window.dispatchEvent(new Event('settings-visibility-change'));
    siblings.forEach((n) => (n.inert = false));
    current = null;
    if (initiator instanceof HTMLElement && initiator.isConnected) initiator.focus();
    onClose?.();
  }
  function keys(e) {
    if (e.target?.matches?.('.mv-bind [data-recording="true"]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      const enlarged = popup?.card.querySelector('.char-zoom[aria-expanded="true"]');
      if (enlarged) enlarged.click();
      else if (popup) popup.close();
      else if (search.value) {
        search.value = '';
        renderLinks();
        search.focus();
      } else close();
      return;
    }
    if (e.key === 'Tab') {
      const list = focusables(popup?.card || modal),
        first = list[0],
        last = list.at(-1);
      if (
        (e.shiftKey && (document.activeElement === first || document.activeElement === modal)) ||
        (!e.shiftKey && document.activeElement === last)
      ) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
    if (popup) return;
    if (e.key === 'Enter' && document.activeElement === search) {
      links.querySelector('.st-result')?.click();
      e.preventDefault();
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && nav.contains(document.activeElement)) {
      const items = focusables(nav);
      const next = items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
      items[next]?.focus();
      e.preventDefault();
    }
  }
  function dialog(name, build) {
    popup?.close();
    const origin = document.activeElement,
      layer = el('div', 'st-dialog-layer'),
      card = el('form', 'st-dialog');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', name);
    card.append(el('h2', null, name));
    layer.append(card);
    overlay.append(layer);
    modal.inert = true;
    function done() {
      layer.remove();
      modal.inert = false;
      popup = null;
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus();
      else modal.focus();
    }
    popup = { close: done, card };
    const controls = el('div', 'st-dialog-actions'),
      error = el('div', 'st-error');
    error.setAttribute('role', 'alert');
    const api = {
      card,
      controls,
      done,
      error,
      submit(label, commit) {
        const submit = el('button', 'st-btn st-primary', label);
        submit.type = 'submit';
        controls.append(submit);
        card.onsubmit = async (e) => {
          e.preventDefault();
          if (submit.disabled) return;
          submit.disabled = true;
          try {
            const response = await commit();
            if (response) error.textContent = response;
            else {
              if (popup?.card === card) done();
              confirmAction(origin?.isConnected ? origin : null);
            }
          } catch {
            error.textContent =
              t('Değişiklik kaydedilemedi. Dosya boyutunu veya kullanılabilir alanı kontrol et.');
          } finally {
            submit.disabled = false;
          }
        };
      },
    };
    controls.append(btn(t('Kapat'), done));
    card.onsubmit = (e) => e.preventDefault();
    build(api);
    card.append(error, controls);
    (card.querySelector('input,textarea,select') || controls.firstElementChild)?.focus();
    layer.onmousedown = (e) => {
      if (e.target === layer) done();
    };
    return api;
  }
  function sectionNode(id, text) {
    const s = el('section', 'st-section');
    s.dataset.stSection = id;
    s.append(el('h2', null, text));
    content.append(s);
    return s;
  }
  function row(parent, text, control, help) {
    const r = el('div', 'st-row'),
      l = el('div', 'st-row-label', text),
      actions = el('div', 'st-row-controls');
    if (help) l.append(el('small', null, help));
    actions.append(...(Array.isArray(control) ? control : [control]));
    if (help) {
      const input = actions.querySelector('input, select, [role="switch"]');
      if (input) {
        l.lastChild.id = 'st-help-' + ++helpId;
        input.setAttribute('aria-describedby', l.lastChild.id);
      }
    }
    r.append(l, actions);
    parent.append(r);
    return r;
  }
  function choose(label, options, value, changed) {
    const s = el('select', 'st-select');
    s.setAttribute('aria-label', label);
    for (const [id, title] of options) {
      const o = el('option', null, title);
      o.value = id;
      s.append(o);
    }
    s.value = value;
    if (changed === setLanguage) s.dataset.language = '';
    s.onchange = () => changed(s.value);
    return s;
  }
  function toggle(parent, label, key, help) {
    const b = btn(
      '',
      () => {
        savePreferences({ [key]: !getPreferences()[key] });
        refresh();
      },
      'st-switch'
    );
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-checked', String(Boolean(getPreferences()[key])));
    row(parent, label, b, help);
  }
  function nativeSwitch(parent, label, help, read, write) {
    const status = el('span', 'st-error');
    status.setAttribute('role', 'status');
    const control = btn(
      '',
      async () => {
        control.disabled = true;
        status.textContent = '';
        try {
          show(await write(control.getAttribute('aria-checked') !== 'true'));
        } catch {
          status.textContent = t('Ayar kaydedilemedi.');
          control.disabled = false;
        }
      },
      'st-switch'
    );
    control.setAttribute('aria-label', label);
    control.setAttribute('role', 'switch');
    control.setAttribute('aria-checked', 'false');
    control.disabled = true;
    row(parent, label, [status, control], help);
    function show(value) {
      if (value === null) {
        status.textContent = t('Bu cihazda kullanılamıyor.');
        return;
      }
      control.setAttribute('aria-checked', String(value));
      control.disabled = false;
    }
    read()
      .then(show)
      .catch(() => {
        status.textContent = t('Ayar okunamadı.');
      });
  }
  function range(parent, label, key, min, max, unit, fallback, help, preview) {
    const initial = getPreferences()[key] ?? fallback;
    const input = el('input', 'st-range'),
      value = el('output', 'st-value');
    input.type = 'range';
    input.min = min;
    input.max = max;
    input.value = initial;
    input.setAttribute('aria-label', label);
    function showValue() {
      value.textContent = unit === '%' ? new Intl.NumberFormat(getLanguage(), { style: 'percent' }).format(Number(input.value) / 100) : input.value + unit;
      if (preview && input.value === '0') value.textContent = t('Kapalı');
      input.setAttribute('aria-valuetext', value.textContent);
      input.style.setProperty('--st-pct', ((Number(input.value) - min) / (max - min)) * 100 + '%');
      if (preview) preview.disabled = input.value === '0';
    }
    input.oninput = showValue;
    input.onchange = () => savePreferences({ [key]: Number(input.value) });
    showValue();
    row(parent, label, preview ? [input, value, preview] : [input, value], help);
    return input;
  }
  function soundButton(label, play) {
    const button = btn(label, play);
    button.dataset.noButtonSound = '';
    button.prepend(icon('speaker'));
    return button;
  }
  function actionLink(text, action) {
    const b = btn(text, action, 'st-action-row');
    b.append(icon('next'));
    return b;
  }
  function editField(label, value, save, { multiline = false, validate, max = 180 } = {}) {
    dialog(label, ({ card, submit }) => {
      const wrap = el('label', null, label),
        input = el(multiline ? 'textarea' : 'input', 'st-field');
      input.maxLength = max;
      input.value = value || '';
      input.autocomplete = 'off';
      if (multiline) input.rows = 4;
      wrap.append(input);
      card.append(wrap);
      submit(t('Kaydet'), () => {
        const v = input.value.trim();
        if (validate && !validate(v)) return t('Geçerli bir değer gir.');
        save(v);
        refresh();
      });
    });
  }
  function refresh() {
    const y = scroll.scrollTop,
      open = [...content.querySelectorAll('details')].map((d) => d.open);
    const origin = document.activeElement,
      key = origin?.getAttribute('aria-label') || origin?.textContent;
    renderPage();
    [...content.querySelectorAll('details')].forEach((d, i) => (d.open = Boolean(open[i])));
    scroll.scrollTop = y;
    renderProfileHeader();
    if (!popup && key) {
      const same = focusables(content).find((n) => (n.getAttribute('aria-label') || n.textContent) === key);
      same?.focus({ preventScroll: true });
    }
  }
  function account() {
    const p = getProfile(),
      info = sectionNode('info', t('Hesap Bilgileri'));
    const identity = el('div', 'st-identity'),
      names = el('div');
    names.append(el('strong', null, p.name), el('small', null, p.username));
    identity.append(avatar(p), names, btn(t('Profili düzenle'), () => go('profile'), 'st-btn st-primary'));
    info.append(identity);
    if (window.desktop?.peer)
      row(
        info,
        t('Eş ağı ve kimlik'),
        btn(t('Bağlantı ve yedekleme'), () => {
          close();
          void import('./peer-settings.js').then((m) => m.showPeerSettings());
        })
      );
    const security = sectionNode('security', t('Şifre ve Güvenlik'));
    nativeSwitch(
      security,
      t('Beni hatırla'),
      t('Bu Windows kullanıcısı için sonraki açılışta parolayı sormadan oturumunu geri yükler.'),
      async () => {
        const state = await window.desktop.rememberState();
        return state.available ? state.enabled : null;
      },
      (enabled) => window.desktop.setRemember(enabled)
    );
    row(
      security,
      t('Yerel Şifre'),
      btn(t('Şifreyi değiştir'), () =>
        dialog(t('Şifreyi Değiştir'), ({ card, submit }) => {
          const fields = [t('Mevcut şifre'), t('Yeni şifre'), t('Yeni şifreyi tekrarla')].map((text, index) => {
            const label = el('label', null, text),
              input = el('input', 'st-field');
            input.type = 'password';
            input.required = true;
            input.autocomplete = index ? 'new-password' : 'current-password';
            label.append(input);
            card.append(label);
            return input;
          });
          submit(t('Kaydet'), async () => {
            if (fields[1].value !== fields[2].value) return t('Yeni şifreler eşleşmiyor.');
            try {
              await window.desktop.changePassword(fields[0].value, fields[1].value);
              refresh();
            } catch (error) {
              return t(String(error.message).split('Error: ').at(-1));
            }
          });
        })
      )
    );
  }
  function radioRows(parent, label, key, options, fallback) {
    const group = el('div', 'st-radios');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', label);
    if (parent.querySelector('h2')?.textContent !== label)
      parent.append(el('h3', 'st-group-title', label));
    if (key === 'theme') group.classList.add('st-themes');
    parent.append(group);
    for (const [id, title] of options) {
      const choice = el('label', 'st-radio'),
        input = el('input');
      input.type = 'radio';
      input.name = 'settings-' + key;
      input.value = id;
      input.checked = (getPreferences()[key] ?? fallback) === id;
      input.onchange = () => savePreferences({ [key]: id });
      if (key === 'theme') {
        const swatch = el('span', 'st-swatch st-swatch-' + id);
        swatch.setAttribute('aria-hidden', 'true');
        choice.append(swatch);
      }
      choice.append(input, el('span', null, title));
      group.append(choice);
    }
  }
  function options(values) {
    return values.map((value) => [value, t(value)]);
  }
  function prefSelect(parent, label, key, items, fallback) {
    row(
      parent,
      label,
      choose(label, items, getPreferences()[key] ?? fallback ?? items[0][0], (v) =>
        savePreferences({ [key]: v })
      )
    );
  }
  function featureToggles(parent, items) {
    for (const [key, label] of items) toggle(parent, label, key);
  }
  function profile() {
    const service = getSocialService(),
      base = getProfile(),
      s = sectionNode('profile-main', t('Profil')),
      guilds = listServers();
    const guild = profileServer ? service.read().serverInfo[profileServer] : null,
      p = profileForServer(base, guild);
    const setProfile = (patch) => {
      if (!profileServer) return updateProfile(patch);
      if (!service.read().serverInfo[profileServer]) service.server(profileServer);
      service.change((state) => {
        const target = state.serverInfo[profileServer];
        target.localProfile = { ...target.localProfile, ...patch };
      });
      window.dispatchEvent(new Event('social-change'));
    };
    row(
      s,
      t('Profiller'),
      choose(
        t('Profil kapsamı'),
        [['', t('Kullanıcı Profili')], ...guilds.map((g) => [g.id, g.name])],
        profileServer,
        (v) => {
          profileServer = v;
          refresh();
        }
      )
    );
    if (guild?.localProfile && Object.keys(guild.localProfile).length)
      row(
        s,
        t('Sunucu Profili'),
        btn(t('Kullanıcı profiline sıfırla'), () => {
          service.change((state) => delete state.serverInfo[profileServer].localProfile);
          window.dispatchEvent(new Event('social-change'));
          refresh();
        })
      );
    const banner = el('div', 'st-profile-banner st-effect-' + (p.effect || 'none'));
    banner.style.backgroundColor = p.color || '#586074';
    s.append(banner);
    if (/^data:image\//.test(p.banner || '')) {
      const img = el('img');
      img.src = p.banner;
      img.alt = t('Profil afişi');
      banner.append(img);
    }
    const a = avatar(p);
    a.classList.add('st-avatar-preview');
    s.append(a);
    for (const [key, label, max] of [
      ['name', t('Görünen Ad'), 32],
      ['pronouns', t('Zamirler'), 40],
      ['about', t('Hakkımda'), 190],
    ]) {
      row(s, label, [
        el('span', 'st-value', p[key] || '—'),
        btn(t('Düzenle'), () =>
          editField(label, p[key], (v) => setProfile({ [key]: v }), {
            max,
            multiline: key === 'about',
            validate: key === 'name' ? Boolean : undefined,
          })
        ),
      ]);
    }
    const style = sectionNode('profile-style', t('Profil Özelleştirmesi'));
    for (const [key, label] of [
      ['avatar', t('Avatar')],
      ['banner', t('Profil Afişi')],
    ]) {
      const controls = [btn(t('Görsel yükle'), () => pickImage(label, (v) => setProfile({ [key]: v })))];
      if (key === 'avatar') {
        const chooseCharacter = btn(t('Karakter seç'), () =>
          dialog(t('Karakter seç'), (api) => characterPicker(api, p.avatar, (value) => {
            setProfile({ avatar: value });
            refresh();
          })), 'st-btn st-choose-character'
        );
        chooseCharacter.prepend(icon('palette'));
        controls.push(chooseCharacter);
      }
      if (p[key])
        controls.push(
          btn(t('Kaldır'), () => {
            setProfile({ [key]: '' });
            refresh();
          })
        );
      row(style, label, controls);
    }
    const picker = el('input', 'st-color');
    picker.type = 'color';
    picker.value = /^#[\da-f]{6}$/i.test(p.color || '') ? p.color : '#586074';
    picker.setAttribute('aria-label', t('Profil rengi'));
    picker.onchange = () => {
      setProfile({ color: picker.value });
      refresh();
    };
    row(style, t('Profil Rengi'), picker);
    for (const [key, label, values] of [
      [
        'decoration',
        t('Avatar Dekorasyonu'),
        [
          ['none', t('Yok')],
          ['orbit', t('Yörünge')],
          ['leaf', t('Yapraklar')],
          ['stars', t('Yıldızlar')],
        ],
      ],
      [
        'effect',
        t('Profil Efekti'),
        [
          ['none', t('Yok')],
          ['aurora', t('Kutup Işıkları')],
          ['sparkle', t('Parıltı')],
        ],
      ],
    ]) {
      row(
        style,
        label,
        choose(label, values, p[key] || 'none', (v) => {
          setProfile({ [key]: v });
          refresh();
        })
      );
    }
  }
  function pickImage(label, save) {
    dialog(label, ({ card, submit }) => {
      const l = el('label', null, t('PNG, JPEG, GIF veya WebP')),
        f = el('input', 'st-field');
      f.type = 'file';
      f.accept = 'image/png,image/jpeg,image/gif,image/webp';
      l.append(settingsFilePicker(f));
      card.append(l);
      submit(t('Kaydet'), async () => {
        const file = f.files[0];
        if (!file) return t('Bir görsel seç.');
        if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type))
          return t('Desteklenen bir görsel biçimi seç.');
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const img = new Image();
        img.src = data;
        try {
          await img.decode();
        } catch {
          return t('Görsel okunamadı.');
        }
        let result = data;
        if (file.size > 650000 && file.type !== 'image/gif') {
          const c = el('canvas'),
            ratio = Math.min(1, 1280 / Math.max(img.width, img.height));
          c.width = Math.max(1, Math.round(img.width * ratio));
          c.height = Math.max(1, Math.round(img.height * ratio));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          result = c.toDataURL('image/webp', 0.82);
        }
        save(result);
        refresh();
      });
    });
  }
  function catalog() {
    const prefs = getPreferences(),
      cat = categories.find(([key]) => key === page),
      sections = {};
    for (const [id, name] of cat[3]) sections[id] = sectionNode(id, t(name));
    const s = sections;
    switch (page) {
      case 'privacy': {
        const scopes = window.desktop?.history?.run('scopes') || [];
        row(s.data, t('Yerel mesaj geçmişi'), el('span', 'st-value', tp('{count} konuşma', scopes.length)));
        row(s.data, t('Ek dosyaları'), el('span', 'st-value', t('İndirildiğinde bu cihazda saklanır')));
        const status = el('span', 'st-value', '…');
        row(s.data, t('Eş bağlantısı'), status);
        import('./peer-runtime.js').then(({ connectionStatus }) => {
          if (!status.isConnected) return;
          const state = connectionStatus();
          status.textContent = state.configured
            ? tp('{count} etkin bağlantı', state.connected)
            : t('Çevrimdışı · bağlantı hizmeti ayarlanmadı');
        });

        row(
          s.data,
          t('Profil ve ayarları dışa aktar'),
          btn(t('JSON olarak kaydet'), () => {
            const blob = new Blob(
                [JSON.stringify({ profile: getProfile(), settings: getPreferences() }, null, 2)],
                { type: 'application/json' }
              ),
              url = URL.createObjectURL(blob);
            const a = el('a');
            a.href = url;
            a.download = 'turkcord-profil.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
          }),
          t('Bu profilin ve tercihlerin için JSON dosyası oluştur.')
        );
        row(
          s.data,
          t('Tüm yerel verileri yedekle'),
          btn(t('Yedekleme yönergeleri'), () =>
            dialog(t('Taşınabilir yedek'), ({ card }) => {
              card.append(
                el(
                  'p',
                  null,
                  t('Bu yedek tüm yerel profillerin sohbetlerini, eklerini, kimlik anahtarlarını ve parola doğrulama kayıtlarını içerir. ZIP şifresizdir. Güvendiğin bir diskte sakla.')
                ),
                el(
                  'p',
                  null,
                  t('Turkcord’u tamamen kapat. Taşınabilir uygulama klasöründe PowerShell aç ve aşağıdaki komutu çalıştır. Hedef olarak uygulamanın dışında bir klasör seç.')
                ),
                el(
                  'code',
                  null,
                  'powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\\Backup-LocalData.ps1'
                ),
                el(
                  'p',
                  null,
                  t('Geri yüklemek için ZIP dosyasındaki data klasörünü yeni bir taşınabilir kopyada Turkcord.exe dosyasının yanına çıkar. Uygulamayı özgün yerel parolanla aç.')
                )
              );
            })
          ),
          t('Kapalı uygulamanın data klasörünü doğrulanmış bir ZIP dosyasına kaydet.')
        );
        radioRows(
          s.visibility,
          t('Profil Gizliliği'),
          'profilePrivacy',
          [
            ['shared', t('Arkadaşlar ve Tüm Sunucular')],
            ['small', t('Sadece Arkadaşlar ve Küçük Sunucular')],
            ['friends', t('Sadece Arkadaşlar')],
          ],
          'shared'
        );
        break;
      }
      case 'permissions':
        s.filters.append(
          el(
            'p',
            'st-help',
            t('Gelen görsel ekleri otomatik taranmaz. Seçimin, göndericinin hassas olarak işaretlediği ve incelenmemiş tüm görseller için geçerlidir. Bulanıklaştır bir kapak gösterir. Engelle, bu görselin açılmasını ve indirilmesini önler. Eşlerdeki dosyalar yalnızca isteğinle alınır.')
          )
        );
        for (const [key, label] of [
          ['sensitiveFriend', t('Arkadaşlardan gelen direkt mesajlar')],
          ['sensitiveOther', t('Diğer kişilerden gelen direkt mesajlar')],
          ['sensitiveChannel', t('Sunucu kanallarındaki medya')],
        ])
          prefSelect(s.filters, label, key, options([msg('Bulanıklaştır'), msg('Engelle'), msg('Göster')]));
        radioRows(
          s.spam,
          t('Spam Filtreleri'),
          'spamLevel',
          [
            ['nonfriend', t('Arkadaş olmayan kişilerden gelen mesajları filtrele (Önerilen)')],
            ['all', t('Tüm spam içeriklerini filtrele')],
            ['none', t('Spam içeriklerini filtreleme')],
          ],
          'nonfriend'
        );
        featureToggles(s.dm, [
          ['directMessages', t('Direkt Mesajlar')],
          ['messageRequests', t('Mesaj istekleri')],
          ['personalMessages', t('Kişiselleştirilmiş mesajları göster')],
        ]);
        featureToggles(s.friends, [
          ['friendEveryone', t('Herkes')],
          ['friendMutual', t('Arkadaşların arkadaşları')],
          ['friendServer', t('Sunucu üyeleri')],
        ]);
        toggle(s['linked-games'], t('Bağlı Oyunlarda Mesajlaşma'), 'linkedMessaging');
        row(
          s.blocked,
          t('Yoksayılanlar'),
          btn(t('Göster'), () => manageList(t('Yoksayılanlar'), 'ignoredUsers'))
        );
        row(s.blocked, t('Engellenenler'), btn(t('Göster'), blockedDialog));
        break;
      case 'notifications':
        featureToggles(s.desktop, [
          ['desktopNotifications', t('Masaüstü Bildirimlerini Etkinleştir')],
          ['taskbarFlash', t('Görev Çubuğu Yanıp Sönmesini Etkinleştir')],
        ]);
        toggle(
          s.desktop,
          t('Bildirimlerde mesaj önizlemesini göster'),
          'notificationPreview',
          t('Kapalıyken masaüstü bildirimlerinde mesaj içeriğini gizle.')
        );
        radioRows(
          s.desktop,
          t('Metinden Sese Bildirimler'),
          'speechNotifications',
          [
            ['all', t('Tüm kanallar')],
            ['current', t('Yalnızca seçili kanal')],
            ['never', t('Hiçbir zaman')],
          ],
          'never'
        );
        const samples = [
          ['tap', t('Düğme')],
          ['navigate', t('Sekme değiştir')],
          ['open', t('Aç')],
          ['close', t('Kapat')],
          ['on', t('Etkinleştir')],
          ['off', t('Devre dışı bırak')],
          ['confirm', t('Onayla')],
          ['tool', t('Çizim aracı')],
        ];
        let nextSample = 0;
        const sampleName = el('small', null, '');
        sampleName.setAttribute('role', 'status');
        const preview = soundButton(t('Dinle'), (event) => {
          if (!event.isTrusted) return;
          const [group, label] = samples[nextSample];
          void previewButtonSound(Number(volume.value), group);
          sampleName.textContent = label + ' (' + (nextSample + 1) + '/' + samples.length + ')';
          nextSample = (nextSample + 1) % samples.length;
        });
        const volume = range(
          s['button-sounds'],
          t('Ses düzeyi'),
          'buttonSoundVolume',
          0,
          100,
          '%',
          18,
          t('Her işlem için farklı bir ahşap sesi duyarsın. Dinle’ye her basışında sıradaki sesi deneyebilirsin. Kapatmak için sesi sıfıra indir.'),
          preview
        );
        volume.setAttribute('aria-label', t('Düğme sesleri'));
        volume.closest('.st-row').querySelector('.st-row-label').append(sampleName);
        preview.setAttribute('aria-label', t('Düğme sesini dinle'));
        featureToggles(s['notice-sounds'], [
          ['muteNotifications', t('Tüm Bildirim Seslerini Kapat')],
          ['winterSounds', t('Kış Ses Paketini etkinleştir')],
          ['messageSound', t('Yeni Mesaj')],
          ['ringSound', t('Gelen Çaldırma')],
        ]);
        row(s['notice-sounds'], t('Mesaj sesi önizlemesi'), soundButton(t('Sesi Ön İzle'), previewTone));
        toggle(s.badges, t('Okunmamış Mesaj Rozetini Etkinleştir'), 'unreadBadge');
        const advanced = el('details'),
          summary = el('summary', null, t('Gelişmiş Bildirim Ayarlarını Göster'));
        advanced.append(summary);
        s['notice-advanced'].append(advanced);
        featureToggles(advanced, [
          ['friendOnline', t('Çevrim içi arkadaşlar')],
          ['profileUpdated', t('Arkadaşlar profilini güncelledi')],
          ['eventSoon', t('Bir sunucuda yaklaşan bir etkinlik var')],
          ['currentChat', t('Şu anda okuduğum kanalda yeni bir mesaj var')],
        ]);
        prefSelect(
          advanced,
          t('Birisi mesajlarıma tepki verdiğinde'),
          'reactionAlert',
          options([msg('Tümü'), msg('Arkadaşlar'), msg('Hiçbiri')])
        );
        break;
      case 'appearance':
        radioRows(
          s.theme,
          t('Tema'),
          'theme',
          [
            ['system', t('Sistem temasını kullan')],
            ['light', t('Açık tema')],
            ['ash', t('Kül')],
            ['dark', t('Koyu tema')],
            ['midnight', t('Oniks')],
          ],
          'dark'
        );
        const [iconName, iconId] = currentEmblem(prefs.appIcon);
        row(s['app-icon'], t('Simge seçimi'), [
          emblemImage(iconId),
          choose(
            t('Uygulama Simgesi'),
            emblems.map(([name]) => [name, t(name)]),
            iconName,
            (v) => {
              savePreferences({ appIcon: v });
              refresh();
            }
          ),
        ]);
        featureToggles(s.messages, [
          ['embeds', t('Eklemeleri ve bağlantı ön izlemelerini göster')],
          ['reactions', t('Emoji tepkilerini göster')],
          ['splitThreads', t('Alt başlıkları bölünmüş görünümde aç')],
        ]);
        radioRows(
          s.messages,
          t('Sohbet Mesajlarının Görünümü'),
          'messageDisplay',
          [
            ['default', t('Varsayılan')],
            ['compact', t('Kompakt')],
          ],
          'default'
        );
        prefSelect(
          s.messages,
          t('Spoiler içeriği göster'),
          'spoilers',
          options([msg('Tıklandığında'), msg('Yönettiğim sunucularda'), msg('Her zaman')])
        );
        featureToggles(s['chat-box'], [
          ['sendButton', t('Mesaj Gönder butonunu göster')],
          ['emojiConversion', t('Mesajındaki ifadeleri otomatik olarak emojiye dönüştür.')],
          ['stickerAutocomplete', t('Otomatik tamamlama sonuçlarında çıkartma göster')],
          ['typingPreview', t('Yazarken emojileri, bahsedeceğin kişileri ve markdown sentaksını ön izle')],
        ]);
        prefSelect(s.typing, t('Animasyon'), 'typingAnimation', options([msg('Varsayılan'), msg('Yok')]));
        prefSelect(s.typing, t('Yazıyor metni'), 'typingText', options([msg('Varsayılan'), msg('Gizli')]));
        radioRows(
          s['search-scope'],
          t('Ara'),
          'searchScope',
          [
            ['dm', t("Sadece seçili DM'de arar")],
            ['all', t("Tüm DM'lerimi arar")],
          ],
          'dm'
        );
        featureToggles(s.streamer, [
          ['streamer', t('Yayıncı Modunu Etkinleştir')],
          ['streamerHideInfo', t('Kişisel bilgilerimi gizle')],
          ['streamerHideInvites', t('Sunucularıma davet bağlantılarını gizle')],
          ['streamerMute', t('Tüm ses efektlerini kapat')],
          ['streamerQuiet', t('Bildirimleri devre dışı bırak')],
          ['streamerHideWindow', t('Ekran kaydında Turkcord penceresini gizle')],
        ]);
        break;
      case 'accessibility':
        range(s.readability, t('Sohbet metninin boyutu'), 'fontScale', 12, 24, 'px');
        range(s.readability, t('Yakınlaştırma seviyesi'), 'zoom', 75, 150, '%');
        const gap = prefs.density === 'Sıkışık' ? 4 : prefs.density === 'Geniş' ? 16 : 10;
        range(s.readability, t('Mesaj Grupları Arasındaki Boşluk'), 'messageGroupGap', 0, 24, 'px', gap);
        const sample = el('p', 'st-chat-preview', t('Merhaba! Sohbet metni bu boyutta görünür.'));
        s.readability.append(sample);
        toggle(s.readability, t('Bağlantıların altını her zaman çiz'), 'underlineLinks');
        radioRows(
          s.density,
          t('Görsel Yoğunluk'),
          'density',
          options([msg('Geniş'), msg('Varsayılan'), msg('Sıkışık')]),
          msg('Varsayılan')
        );
        range(s.color, t('Doygunluk'), 'saturation', 0, 100, '%');
        toggle(s.color, t('Açık/kapalı göstergelerini göster'), 'switchIndicators');
        toggle(
          s.color,
          t('Karşıtlık ayarlarını senkronize et'),
          'syncContrast',
          t('Windows’un yüksek karşıtlık tercihini izle.')
        );
        if (!prefs.syncContrast) toggle(s.color, t('Yüksek Karşıtlık Modunu Etkinleştir'), 'highContrast');
        toggle(
          s.motion,
          t('Bilgisayarla senkronize et'),
          'syncMotion',
          t('Hareketi azaltmak için Windows’un animasyon tercihini izle.')
        );
        if (!prefs.syncMotion) toggle(s.motion, t("Azaltılmış Hareketlilik'i etkinleştir"), 'reducedMotion');
        toggle(
          s.motion,
          t('Turkcord’a odaklanıldığında GIF’ler oynasın'),
          'autoplayGifs',
          t('Pencere arka plandayken veya hareket azaltıldığında ilk kare gösterilir.')
        );
        toggle(s.motion, t('Hareketli emoji oynat.'), 'animateEmoji');
        range(s.reader, t('Metin Okuma Hızı'), 'speechRate', 50, 200, '%');
        row(
          s.reader,
          t('Ses ve Ekran Okuyucu'),
          btn(t('Önizleme'), () => {
            if (!speakLocally(t('Sohbet mesajlarını bu hızda dinleyebilirsin.'), getPreferences().speechRate))
              dialog(t('Önizleme'), ({ card }) =>
                card.append(el('p', null, t('Bu cihazda yerel konuşma sesi bulunamadı.')))
              );
          })
        );
        break;
      case 'language':
        row(s.time, t('Uygulama dili'), choose(t('Uygulama dili'), languages.map(({ code, name }) => [code, name]), getLanguage(), setLanguage));
        radioRows(
          s.time,
          t('Saat Biçimi'),
          'timeFormat',
          [
            ['auto', t('Otomatik')],
            ['12', t('12 saatlik')],
            ['24', t('24 saatlik')],
          ],
          '24'
        );
        const clock = el('output', 'st-value');
        const setClock = () =>
          (clock.textContent = new Date().toLocaleTimeString(
            getLanguage(),
            getPreferences().timeFormat === 'auto' ? {} : { hour12: getPreferences().timeFormat === '12' }
          ));
        setClock();
        s.time.addEventListener('change', setClock);
        row(s.time, t('Saat önizlemesi'), clock);
        break;
      case 'system':
        for (const [key, label, help] of [
          ['startup', t('Bilgisayarını açtığında Turkcord otomatik olarak açılsın')],
          ['startMinimized', t('Turkcord’u küçültülmüş olarak başlat')],
          [
            'closeToTray',
            t('Kapat düğmesi Turkcord’u sistem tepsisine küçültsün'),
            t('Kapalıyken Kapat düğmesi uygulamadan çıkar. Tepsi simgesinin menüsünden her zaman çıkabilirsin.'),
          ],
          [
            'minimizeToTray',
            t('Küçült düğmesi Turkcord’u sistem tepsisine küçültsün'),
            t('Kapalıyken küçültülmüş pencere görev çubuğunda kalır.'),
          ],
        ])
          nativeSwitch(
            s.general,
            label,
            help,
            async () => (await window.desktop.desktopBehavior())[key],
            async (enabled) => (await window.desktop.setDesktopBehavior(key, enabled))[key]
          );
        row(
          s.binds,
          t('Özel Tuş Atamaları'),
          btn(t('Bir Tuş Ata'), () => bindKey()),
          t('Bu kısayollar Turkcord penceresi etkin olduğunda çalışır.')
        );
        customBindings(prefs).forEach((binding, index) =>
          row(s.binds, t(customActions[binding.action]), [
            btn(binding.enabled ? t('Etkin') : t('Devre Dışı'), () => {
              if (!binding.enabled && reservedForFloatingWindow(binding.key)) {
                dialog(t('Kısayol kullanımda'), ({ card }) => card.append(el('p', null, floatingConflict)));
                return;
              }
              const bindings = customBindings(getPreferences());
              bindings[index].enabled = !binding.enabled;
              savePreferences({ customBindings: bindings });
              refresh();
            }),
            btn(chordLabel(binding.key), () => bindKey(index)),
            btn(t('Kaldır'), () => {
              savePreferences({
                customBindings: customBindings(getPreferences()).filter((_, i) => i !== index),
              });
              refresh();
            }),
          ])
        );
        row(
          s.binds,
          t('Bas-Konuş'),
          btn(chordLabel(readMediaPreferences().shortcut), () => go('voice')),
          t('Ses ve Görüntü ayarlarından etkinleştir.')
        );
        const media = readMediaPreferences();
        row(
          s.binds,
          t('Kayan pencere kısayolu'),
          btn(media.floatingShortcutEnabled ? chordLabel(media.floatingShortcut) : t('Kapalı · {key}', { key: chordLabel(media.floatingShortcut) }), () =>
            go('floating-shortcut')
          ),
          t('Ses ve Görüntü ayarlarında düzenle.')
        );
        for (const [key, , description] of defaultShortcuts)
          row(s['default-binds'], t(description), el('kbd', 'st-value', chordLabel(key)));
        row(s['default-binds'], t('Ayarları kapat'), el('kbd', 'st-value', 'Esc'));
        row(s.helper, t('Sistem Yardımcısı'), el('span', 'st-value', t('Taşınabilir çalışma modu')));
        toggle(
          s['system-advanced'],
          t('Donanım İvmesini Etkinleştir'),
          'hardwareAcceleration',
          t('Yerel başlatma tercihi.')
        );
        row(
          s['system-advanced'],
          t('Performans İzini Yakala'),
          btn(t('Yakala'), () =>
            dialog(t('Performans İzi'), ({ card }) => {
              const status = el(
                'p',
                null,
                t('Üç saniye boyunca Turkcord’un işlem ve çizim sürelerini kaydeder. Kayıt profilinde şifreli saklanır. Kaydet’i seçerek bir kopyasını dışa aktarabilirsin.')
              );
              status.setAttribute('role', 'status');
              const start = btn(t('Kaydı başlat'), async () => {
                start.disabled = true;
                status.textContent = t('Performans kaydı alınıyor…');
                try {
                  const result = await window.desktop.capturePerformanceTrace();
                  status.textContent =
                    t('Kayıt tamamlandı · {size} KB · {file}', { size: Math.ceil(result.bytes / 1024), file: result.file });
                  start.replaceWith(btn(t('Kaydet'), () => window.desktop.revealPerformanceTrace().catch(() => {
                    status.textContent = t('Performans kaydı tamamlanamadı.');
                  })));
                } catch {
                  status.textContent = t('Performans kaydı tamamlanamadı.');
                  start.disabled = false;
                }
              });
              card.append(status, start);
            })
          )
        );
        break;
      case 'games':
        row(
          s.registered,
          prefs.activeGame || t('Oyun tespit edilemedi'),
          prefs.activeGame
            ? btn(t('Etkinliği bitir'), () => {
                savePreferences({ activeGame: '' });
                refresh();
              })
            : btn(t('Oyun ekle'), () => manageList(t('Kayıtlı Oyunlar'), 'games'))
        );
        row(
          s['game-list'],
          t('Kayıtlı Oyunlar'),
          btn(t('Oyun ekle'), () => manageList(t('Kayıtlı Oyunlar'), 'games'))
        );
        for (const name of prefs.games || [])
          row(s['game-list'], name, [
            btn(t('Etkinlik başlat'), () => {
              savePreferences({ activeGame: name, gameStartedAt: Date.now() });
              refresh();
            }),
            btn(t('Kaldır'), () => {
              const { activeGame, games } = getPreferences();
              savePreferences({
                games: games.filter((g) => g !== name),
                activeGame: activeGame === name ? '' : activeGame,
              });
              refresh();
            }),
          ]);
        row(
          s['game-list'],
          t('İlgili Ayarlar'),
          actionLink(t('Etkinlik Gizliliği'), () => go('activity'))
        );
        break;
      case 'activity':
        featureToggles(s['share-activity'], [
          ['activityShare', t('Etkinliğimi paylaş')],
          ['presenceShare', t('Çevrimiçi olduğumda paylaş')],
          ['statusShare', t('Özel durumumu güncellediğimde paylaş')],
          ['streamShare', t('Yayın yapmaya başladığımda paylaş')],
        ]);
        radioRows(
          s['share-where'],
          t('Etkinliği Paylaştığım Yerler'),
          'activityAudience',
          options([
            msg('Tüm sunucularda paylaş'),
            msg('200 veya daha az üyesi olan sunucularda paylaş'),
            msg('Herhangi bir sunucuda paylaşma'),
          ]),
          msg('Tüm sunucularda paylaş')
        );
        for (const guild of listServers()) toggle(s['share-where'], guild.name, 'serverShare.' + guild.id);
        featureToggles(s['join-activity'], [
          ['allowFriendJoin', t('Arkadaşlarımın oyunuma katılmalarına izin ver')],
          ['allowVoiceJoin', t('Ses kanalı katılımcılarının oyunuma katılmasına izin ver')],
        ]);
        break;
      case 'overlay':
        toggle(
          s['overlay-main'],
          t('Arayüzü Etkinleştir'),
          'gameOverlay',
          t('Yerel oyun arayüzü önizlemesini aç.')
        );
        featureToggles(s.widgets, [
          ['widgetVoice', t('Ses')],
          ['widgetActivity', t('Etkinlik durumu')],
          ['widgetMessages', t('Mesajlar')],
          ['widgetVideo', t('Video')],
          ['widgetActions', t('Hızlı İşlemler')],
        ]);
        if (prefs.gameOverlay) {
          const image = el('div', 'st-overlay-preview');
          for (const [k, l] of [
            ['widgetVoice', t('Ses')],
            ['widgetActivity', t('Etkinlik durumu')],
            ['widgetMessages', t('Mesajlar')],
            ['widgetVideo', t('Video')],
            ['widgetActions', t('Hızlı İşlemler')],
          ])
            if (prefs[k]) image.append(el('span', 'st-widget', l));
          s.widgets.append(image);
        }
        range(s['voice-widget'], t('Görüntülenen Maksimum Kullanıcı'), 'widgetLimit', 1, 10, '');
        prefSelect(
          s['voice-widget'],
          t('Adları Görüntüle'),
          'widgetNames',
          options([msg('Her zaman'), msg('Konuşurken'), msg('Hiçbir zaman')])
        );
        toggle(s['overlay-notices'], t('Bildirimler'), 'overlayNotifications');
        break;
      case 'developer':
        toggle(s['dev-mode'], t('Geliştirici modu'), 'developerMode');
        if (prefs.developerMode)
          row(s['dev-mode'], t('Yerel Kullanıcı Kimliği'), el('code', 'st-value', getProfile().peerId));
        break;
    }
  }
  function blockedDialog() {
    const svc = getSocialService(),
      data = svc.read();
    dialog(t('Engellenenler'), ({ card, submit, done }) => {
      for (const [id, relation] of Object.entries(data.relations)) {
        if (relation !== 'blocked') continue;
        row(
          card,
          data.people[id]?.name || id,
          btn(t('Engeli kaldır'), async () => {
            if (data.people[id]?.endpoint) await (await import('./embedded-peers.js')).relation(id, 'none');
            else svc.relation(id, 'none');
            window.dispatchEvent(new Event('social-change'));
            done();
            blockedDialog();
          })
        );
      }
      const people = Object.entries(data.people).filter(
        ([id]) => data.relations[id] !== 'blocked' && id !== 'me' && id !== getProfile().id
      );
      if (!people.length) return;
      const select = choose(
        t('Kullanıcı'),
        people.map(([id, p]) => [id, p.name]),
        people[0][0],
        () => {}
      );
      const label = el('label', null, t('Kullanıcı'));
      label.append(select);
      card.append(label);
      submit(t('Engelle'), async () => {
        if (data.people[select.value]?.endpoint)
          await (await import('./embedded-peers.js')).relation(select.value, 'blocked');
        else svc.relation(select.value, 'blocked');
        window.dispatchEvent(new Event('social-change'));
      });
    });
  }
  function manageList(title, key) {
    dialog(title, ({ card, submit, done }) => {
      for (const value of getPreferences()[key] || [])
        row(
          card,
          value,
          btn(t('Kaldır'), () => {
            savePreferences({ [key]: getPreferences()[key].filter((v) => v !== value) });
            done();
            refresh();
            manageList(title, key);
          })
        );
      const label = el('label', null, t('Ad')),
        input = el('input', 'st-field');
      input.maxLength = 80;
      label.append(input);
      card.append(label);
      submit(t('Ekle'), () => {
        const name = input.value.trim();
        if (!name) return t('Bir ad gir.');
        savePreferences({ [key]: [...new Set([...(getPreferences()[key] || []), name])] });
        refresh();
      });
    });
  }
  const floatingConflict = t('Bu tuş kayan pencereye atanmış. Önce Ses ve Görüntü ayarlarından kısayolu değiştir.');
  function reservedForFloatingWindow(key) {
    const media = readMediaPreferences();
    return media.floatingShortcutEnabled && key === media.floatingShortcut;
  }
  function bindKey(index = -1) {
    dialog(t('Özel Tuş Atamaları'), ({ card, submit }) => {
      const bindings = customBindings(getPreferences()),
        prior = bindings[index];
      const action = choose(
        t('Tuş Ataması Eylemi'),
        [...Object.entries(customActions).map(([id, name]) => [id, t(name)]), ['ptt', t('Bas-Konuş')]],
        prior?.action || 'mute',
        () => {}
      );
      let key = prior?.key || '';
      const capture = btn(key ? chordLabel(key) : t('Bir tuşa bas'), () => capture.focus());
      capture.onkeydown = (e) => {
        if (['Tab', 'Escape'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key) && action.value !== 'ptt') return;
        const next = keyChord(e);
        if (!next) return;
        key = next;
        capture.textContent = chordLabel(key);
      };
      card.append(action, capture);
      submit(t('Kaydet'), () => {
        if (!key) return t('Bir tuş seç.');
        if (reservedForFloatingWindow(key)) return floatingConflict;
        if (action.value === 'ptt') {
          updateMediaPreferences({ pushToTalk: true, shortcut: key });
          if (prior) savePreferences({ customBindings: bindings.filter((_, i) => i !== index) });
          refresh();
          return;
        }
        if (!acceptableCustomKey(key)) return t('Bir değiştirici (Ctrl, Alt, Shift) veya F tuşu kullan.');
        if (bindings.some((binding, i) => i !== index && binding.key === key))
          return t('Bu tuş kombinasyonu zaten atanmış.');
        if (bindings.length >= 32 && !prior) return t('En fazla 32 özel tuş ataması kaydedilebilir.');
        const binding = { action: action.value, key, enabled: prior?.enabled !== false };
        if (prior) bindings[index] = binding;
        else bindings.push(binding);
        savePreferences({ customBindings: bindings });
        refresh();
      });
    });
  }
  async function previewTone() {
    const ctx = new AudioContext(),
      osc = ctx.createOscillator(),
      gain = ctx.createGain();
    try {
      await ctx.resume();
      const now = ctx.currentTime;
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.09);
      gain.gain.setValueAtTime(0.035, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.onended = () => ctx.close();
      osc.start();
      osc.stop(now + 0.23);
    } catch {
      await ctx.close();
    }
  }
  function renderPage() {
    const epoch = ++mediaEpoch;
    mediaDisposer?.();
    mediaDisposer = undefined;
    const [, name, glyph] = categories.find(([key]) => key === page);
    title.replaceChildren(icon(glyph), t(name));
    content.replaceChildren();
    scroll.scrollTop = 0;
    content.classList.toggle('st-media', page === 'media');
    if (page === 'media') {
      import('./media.js')
        .then(({ mountMediaSettings }) => {
          if (mediaEpoch !== epoch) return;
          mediaDisposer = mountMediaSettings(content, {
            section: active,
            locale: getLanguage(),
            onSectionChange: mark,
          });
          const sounds = content.querySelector('[data-media-section="sounds"]');
          sounds?.querySelector('h2')?.after(actionLink(t('Düğme sesleri'), () => go('button-sounds')));
          jump(active);
        })
        .catch(() => {
          if (mediaEpoch === epoch) content.append(el('p', 'st-error', t('Medya ayarları yüklenemedi.')));
        });
      return;
    }
    if (page === 'account') account();
    else if (page === 'profile') profile();
    else catalog();
  }
  overlay.onmousedown = (e) => {
    if (e.target === overlay) close();
  };
  search.addEventListener('input', renderLinks);
  scroll.addEventListener('scroll', trackScroll, { passive: true });
  window.addEventListener('keydown', keys, true);
  window.addEventListener('profile-change', renderProfileHeader);
  function languageChanged() {
    modal.setAttribute('aria-label', t('Kullanıcı Ayarları'));
    links.setAttribute('aria-label', t('Kullanıcı Ayarları'));
    search.placeholder = t('Ayarlarda ara');
    search.setAttribute('aria-label', search.placeholder);
    dismiss.setAttribute('aria-label', t('Kapat'));
    dismiss.title = t('Kapat (Esc)');
    const hadLanguageFocus = document.activeElement?.closest('.st-row')?.contains(content.querySelector('[data-language]'));
    refresh();
    renderLinks();
    if (hadLanguageFocus) content.querySelector('[data-language]')?.focus({ preventScroll: true });
  }
  window.addEventListener('turkcord-language-change', languageChanged);
  renderProfileHeader();
  current = {
    go,
    close,
    selectServerProfile: (id) => {
      profileServer = validProfileServer(id);
      if (page === 'profile') refresh();
    },
  };
  go(section);
  modal.focus();
  return close;
}
