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
      .toLocaleUpperCase('tr');
  return a;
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
  const a = anchor.getBoundingClientRect(),
    width = pop.offsetWidth,
    height = pop.offsetHeight;
  pop.style.left = Math.max(6, Math.min(innerWidth - width - 6, a.left)) + 'px';
  pop.style.top = Math.max(6, a.bottom + height + 6 < innerHeight ? a.bottom + 3 : a.top - height - 4) + 'px';
  pop.focus();
  return pop;
}
document.addEventListener(
  'pointerdown',
  (e) => {
    if (pop && !pop.contains(e.target)) closePopover();
  },
  true
);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePopover();
});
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
  head.append(el('h2', '', title), action('Kapat', 'x', close));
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
    if ([...document.querySelectorAll('.sg-layer')].at(-1) !== layer) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
    if (e.key === 'Tab') {
      const focusable = [...box.querySelectorAll('button,input,select,textarea,[tabindex="0"]')].filter(
        (n) =>
          !n.disabled &&
          !n.closest('[inert]') &&
          n.getClientRects().length &&
          getComputedStyle(n).visibility !== 'hidden'
      );
      if (!focusable.length) return;
      const first = focusable[0],
        last = focusable.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
  document.addEventListener('keydown', keys, true);
  layer.addEventListener('click', (e) => {
    if (e.target === layer) close();
  });
  head.querySelector('button').focus();
  return { layer, box, body, close };
}
