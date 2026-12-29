import { callLabel } from './call-window-language.js';
import { profileStorage } from './profile-storage.js';
import { t } from './i18n.js';
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const fraction = (value) => (Number.isFinite(value) ? clamp(value, 0, 1) : 0);

// Pointer capture keeps a drag alive outside the grip. A short tap on a folded
// palette still opens it. The desktop icon can be dragged immediately, while
// brushes embedded in the video require a hold to avoid accidental movement.
export function bindToolbarDrag(
  button,
  { hold = false, canStart = () => true, screenSpace = false, start, move, finish }
) {
  const doc = button.ownerDocument,
    win = doc.defaultView;
  let gesture,
    suppress = false;
  const xy = (event) => (screenSpace ? [event.screenX, event.screenY] : [event.clientX, event.clientY]);
  const begin = () => {
    if (!gesture || gesture.active) return;
    gesture.active = true;
    button.classList.add('wb-dragging');
    start();
  };
  const update = (event) => {
    const [x, y] = xy(event),
      dx = x - gesture.origin[0],
      dy = y - gesture.origin[1];
    if (
      !gesture.active &&
      hold &&
      Math.hypot(dx, dy) >= 4 &&
      (screenSpace || win.performance.now() - gesture.time >= 350)
    )
      begin();
    if (gesture.active) move(dx, dy, screenSpace ? { x, y } : undefined);
  };
  const end = (event, cancelled) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    if (!cancelled) update(event);
    const current = gesture;
    gesture = null;
    removeTracking();
    button.classList.remove('wb-dragging');
    try {
      if (button.hasPointerCapture(current.id)) button.releasePointerCapture(current.id);
    } catch {}
    suppress = current.active;
    if (current.active)
      finish(cancelled, !cancelled && screenSpace ? { x: event.screenX, y: event.screenY } : null);
  };
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || gesture) return;
    suppress = false;
    if (!canStart()) return;
    gesture = { id: event.pointerId, origin: xy(event), time: win.performance.now(), active: false };
    try {
      button.setPointerCapture(event.pointerId);
    } catch {}
    event.stopPropagation();
    doc.addEventListener('pointermove', onMove, true);
    doc.addEventListener('pointerup', onUp, true);
    doc.addEventListener('pointercancel', onCancel, true);
    win.addEventListener('blur', onBlur);
    if (!hold) begin();
  });
  function onMove(event) {
    if (!gesture || event.pointerId !== gesture.id) return;
    if (!(event.buttons & 1)) {
      end(event, false);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    update(event);
  }
  function onUp(event) {
    end(event, false);
  }
  function onCancel(event) {
    end(event, true);
  }
  function onBlur() {
    if (!gesture) return;
    // A native toolbar can lose mouse capture as Windows moves its HWND.
    // Keep the distance already dragged; do not treat that as a click or undo.
    const current = gesture;
    gesture = null;
    removeTracking();
    button.classList.remove('wb-dragging');
    suppress = current.active;
    if (current.active) finish(false);
  }
  function removeTracking() {
    doc.removeEventListener('pointermove', onMove, true);
    doc.removeEventListener('pointerup', onUp, true);
    doc.removeEventListener('pointercancel', onCancel, true);
    win.removeEventListener('blur', onBlur);
  }
  button.addEventListener(
    'click',
    (event) => {
      if (suppress && event.detail !== 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      suppress = false;
    },
    true
  );
  return () => {
    gesture = null;
    removeTracking();
  };
}

export class ToolbarPlacement {
  constructor(overlay, bar, grip, rotate, collapse, scope, onPosition, screenSpace = false) {
    this.overlay = overlay;
    this.bar = bar;
    this.onPosition = onPosition;
    this.key = 'turkcord.whiteboard.palette.' + scope;
    let saved;
    try {
      this.store = profileStorage(overlay.ownerDocument.defaultView);
      saved = JSON.parse(this.store.getItem(this.key));
    } catch {}
    this.x = fraction(saved?.x);
    this.y = fraction(saved?.y);
    this.vertical = saved?.vertical === true;
    this.folded = typeof saved?.folded === 'boolean' ? saved.folded : null;
    this.rotate = rotate;
    this.applyOrientation();
    rotate.addEventListener('click', () => {
      this.vertical = !this.vertical;
      this.applyOrientation();
      this.layout();
      this.save();
    });
    let origin, screenOrigin, dragged;
    const drag = {
      screenSpace,
      start: () => {
        dragged = false;
        origin = [this.x, this.y];
        const win = bar.ownerDocument.defaultView,
          rect = bar.getBoundingClientRect();
        screenOrigin = { x: win.screenX + rect.left, y: win.screenY + rect.top };
      },
      move: (dx, dy, pointer) => {
        if (screenSpace && Math.hypot(dx, dy) >= 4) dragged = true;
        if (this.moveOnDesktop?.(screenOrigin.x + dx, screenOrigin.y + dy, pointer)) return;
        const { w, h } = this.travel();
        this.position(origin[0] + dx / Math.max(1, w), origin[1] + dy / Math.max(1, h));
      },
      finish: (cancel, pointer) => {
        if (cancel) {
          if (!this.moveOnDesktop?.(screenOrigin.x, screenOrigin.y)) this.position(...origin);
        } else {
          this.save();
          if (dragged) this.onDesktopDrag?.(pointer);
        }
      },
    };
    this.clean = [
      bindToolbarDrag(grip, drag),
      bindToolbarDrag(collapse, {
        ...drag,
        hold: true,
        canStart: () => bar.classList.contains('wb-collapsed'),
      }),
    ];
    grip.addEventListener('keydown', (e) => {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 24 : 8,
        win = bar.ownerDocument.defaultView,
        rect = bar.getBoundingClientRect();
      if (
        this.moveOnDesktop?.(
          win.screenX + rect.left + delta[0] * step,
          win.screenY + rect.top + delta[1] * step
        )
      )
        return;
      const { w, h } = this.travel();
      this.position(this.x + (delta[0] * step) / Math.max(1, w), this.y + (delta[1] * step) / Math.max(1, h));
      this.save();
    });
    this.observer = new overlay.ownerDocument.defaultView.ResizeObserver(() => this.layout());
    this.observer.observe(overlay);
    this.observer.observe(bar);
  }
  applyOrientation() {
    this.bar.dataset.orientation = this.vertical ? 'vertical' : 'horizontal';
    this.bar.setAttribute('aria-orientation', this.bar.dataset.orientation);
    this.rotate.setAttribute('aria-pressed', String(this.vertical));
    callLabel(this.rotate, 'label', () => this.vertical ? t('Yatay araç çubuğuna geç') : t('Dikey araç çubuğuna geç'));
  }
  travel() {
    const margin = this.overlay.classList.contains('wb-small') ? 4 : 8;
    return {
      margin,
      w: Math.max(0, this.overlay.clientWidth - this.bar.offsetWidth - 2 * margin),
      h: Math.max(0, this.overlay.clientHeight - this.bar.offsetHeight - 2 * margin),
    };
  }
  layout() {
    if (this.overlay.hidden) return;
    const { margin, w, h } = this.travel();
    this.bar.style.left = margin + w * this.x + 'px';
    this.bar.style.top = margin + h * this.y + 'px';
    this.onLayout?.();
  }
  position(x, y) {
    this.x = fraction(x);
    this.y = fraction(y);
    this.layout();
    this.onPosition?.(this.x, this.y);
  }
  save() {
    try {
      this.store.setItem(
        this.key,
        JSON.stringify({ x: this.x, y: this.y, vertical: this.vertical, folded: this.folded })
      );
    } catch {}
  }
  close() {
    for (const fn of this.clean) fn();
    this.observer.disconnect();
  }
}
