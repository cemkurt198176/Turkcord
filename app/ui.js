import { getLanguage, t } from './i18n.js';
import { navigateMenu } from './chat-interactions.js';

export function el(tag, cls = '', text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function glyph(name, size = 20) {
  const span = el('span', 'sg-icon');
  span.setAttribute('aria-hidden', 'true');
  span.style.setProperty('--icon', "url('icons/" + name + ".svg')");
  span.style.setProperty('--size', size + 'px');
  return span;
}
export function action(label, icon, fn, cls = '') {
  const b = el('button', 'sg-action ' + cls);
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  if (icon) b.append(glyph(icon));
  b.addEventListener('click', fn);
  return b;
}
export function textButton(label, fn, cls = '') {
  const b = el('button', 'sg-btn ' + cls, label);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
export function avatar(person, cls = '') {
  const a = el('span', 'sg-avatar ' + cls);
  a.style.backgroundColor = person.color || '#546793';
  const src = person.avatar || person.icon;
  if (typeof src === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(src)) {
    const i = el('img');
    i.src = src;
    i.alt = '';
    a.append(i);
  } else
    a.textContent = (person.name || '?')
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0])
      .join('')
      .toLocaleUpperCase(getLanguage());
  return a;
}
// Pointer positions and client rects use viewport pixels. A fixed element's
// CSS offsets are relative to the zoomed document, including at 125% or 150%.
export function placeOverlay(node, left, top, above) {
  const zoom = node.currentCSSZoom || 1;
  const bounds = node.getBoundingClientRect();
  const edge = 6;
  if (above !== undefined && top + bounds.height > innerHeight - edge) {
    top = above - bounds.height - 4;
  }
  node.style.left = Math.max(edge, Math.min(left, innerWidth - bounds.width - edge)) / zoom + 'px';
  node.style.top = Math.max(edge, Math.min(top, innerHeight - bounds.height - edge)) / zoom + 'px';
}

export function cycleDialogFocus(e, box) {
  const cells = [
    ...box.querySelectorAll('button,input,select,textarea,a[href],[tabindex],[contenteditable="true"]'),
  ].filter(
    (n) =>
      n.tabIndex >= 0 &&
      !n.matches(':disabled') &&
      !n.closest('[inert]') &&
      n.getClientRects().length &&
      getComputedStyle(n).visibility !== 'hidden'
  );
  if (!cells.length) return;
  const first = cells[0],
    last = cells.at(-1);
  if (!box.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}

let pop = null;
export function closePopover() {
  pop?.remove();
  pop = null;
}
export function popover(anchor, contents) {
  closePopover();
  pop = el('section', 'sg-pop');
  pop.tabIndex = -1;
  pop.append(...contents);
  document.body.append(pop);
  const a = anchor.getBoundingClientRect();
  placeOverlay(pop, a.left, a.bottom + 4, a.top);
  pop.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePopover();
      anchor.focus?.({ preventScroll: true });
    } else if (!event.target.matches('input, textarea, select')) {
      navigateMenu(event, pop);
    }
  });
  pop.addEventListener('focusout', (event) => {
    if (event.relatedTarget && pop && !pop.contains(event.relatedTarget)) closePopover();
  });
  (pop.querySelector('button:enabled,input:enabled,select:enabled') || pop).focus({ preventScroll: true });
  return pop;
}
document.addEventListener(
  'pointerdown',
  (e) => {
    if (pop && !pop.contains(e.target)) closePopover();
  },
  true
);
window.addEventListener('resize', closePopover);
let timeout;
export function notify(message) {
  const n = document.querySelector('#notice');
  n.textContent = message;
  n.hidden = false;
  clearTimeout(timeout);
  timeout = setTimeout(() => {
    n.hidden = true;
  }, 4000);
}
export function modal(title, { canDismiss = () => true } = {}) {
  closePopover();
  const prior = document.activeElement,
    layer = el('div', 'sg-layer'),
    box = el('section', 'sg-dialog');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', title);
  const head = el('header', 'sg-dialog-head');
  head.append(el('h2', '', title), action(t('Kapat'), 'x', close));
  const body = el('div', 'sg-dialog-body');
  box.append(head, body);
  layer.append(box);
  document.body.append(layer);
  function close() {
    if (!layer.isConnected || !canDismiss()) return;
    layer.remove();
    document.removeEventListener('keydown', keys, true);
    prior?.focus();
    layer.dispatchEvent(new Event('dismiss'));
  }
  function keys(e) {
    if (pop || e.isComposing || !['Tab', 'Escape'].includes(e.key)) return;
    if ([...document.querySelectorAll('.sg-layer,.sh-social-dialog')].at(-1) !== layer) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
    if (e.key === 'Tab') cycleDialogFocus(e, box);
  }
  document.addEventListener('keydown', keys, true);
  layer.addEventListener('click', (e) => {
    if (e.target === layer) close();
  });
  head.querySelector('button').focus();
  return { layer, box, body, close };
}
