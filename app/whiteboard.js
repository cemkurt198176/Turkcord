import { profileStorage } from './profile-storage.js';
import { percentLabel } from './media-units.js';
import { callLabel } from './call-window-language.js';
import { t, msg } from './i18n.js';
// Coordinates local gestures, painting and the shared board. Keep live previews
// local until a gesture commits to the synchronized object history.

import { BRUSH_TIPS, MAX_STROKE_POINTS, MAX_ERASURE_POINTS, STROKE_TOOLS } from './whiteboard-protocol.mjs';
import { SELF_BOARD, WhiteboardSync } from './whiteboard-sync.mjs';
import { areaErasureEdits, boardObjectBounds as bounds } from './whiteboard-geometry.mjs';
import { brushes, paintEraserPreview, paintWhiteboardObject, opacityFor } from './whiteboard-paint.mjs';
import { setWhiteboardIcon } from './whiteboard-icons.mjs';
import { DesktopWhiteboard, forgetWhiteboardSource, toolsInCapture } from './whiteboard-source.js';
import { ToolbarPlacement } from './whiteboard-toolbar.js';
import { notify } from './ui.js';
import { getProfile } from './state.js';

const desktopBoard = new DesktopWhiteboard();
window.addEventListener('whiteboard-source-error', (event) => notify(event.detail));
const mounts = new Set(),
  byContainer = new WeakMap();
const sync = new WhiteboardSync({
  change: (key) => {
    for (const instance of mounts) {
      if (instance.key === key) instance.scheduleRefresh();
    }
  },
});
window.desktop?.onSourceBoardInk?.((lease, on) => {
  if (desktopBoard.current?.lease === lease) sync.setInkInVideo(on === true);
});
let localTrack = null,
  brushDockVisible = false,
  sourceExpanded = false;
export const sourceBrushesExpanded = () => sourceExpanded && !desktopBoard.needsWindow();
export function setBrushDockVisible(visible) {
  if (brushDockVisible === visible) return;
  brushDockVisible = visible;
  desktopBoard.current?.instance?.updateDockVisibility();
}
export function toggleSourceBrushes(anchor) {
  if (!whiteboardActive()) return;
  const reopen = desktopBoard.needsWindow();
  sourceExpanded = reopen || !sourceExpanded;
  if (reopen) openDesktopBoard();
  if (sourceExpanded) desktopBoard.anchorTools(anchor);
  const instance = desktopBoard.current?.instance;
  if (instance) {
    instance.hidePresets();
    instance.placement.folded = !sourceExpanded;
    instance.setCollapsed(!sourceExpanded);
  }
  if (sourceExpanded) desktopBoard.presentTools();
  window.dispatchEvent(new Event('whiteboard-brushes'));
}
export const configureWhiteboardTransport = (transport) => sync.configure(transport);
export function setWhiteboardCall(session) {
  if (sync.session === session) return;
  desktopBoard.close();
  forgetWhiteboardSource(localTrack);
  sync.sessionChanged(session);
  localTrack = null;
}
export function setWhiteboardScreen(track) {
  if (track === localTrack) return;
  const next = track || null;
  desktopBoard.close();
  forgetWhiteboardSource(localTrack);
  localTrack = next;
  sync.screenChanged(next);
  if (next)
    next.addEventListener(
      'ended',
      () => {
        if (localTrack === next) setWhiteboardScreen(null);
      },
      { once: true }
    );
}
export const whiteboardAnnouncement = () => sync.announcement();
export const receiveWhiteboardAnnouncement = (key, value) => sync.observe(key, value);
export const receiveWhiteboardPacket = (key, packet, canHost) => sync.receive(key, packet, canHost);
export const dropWhiteboardPeer = (key) => sync.forget(key);
export const whiteboardActive = (key = SELF_BOARD) => sync.boards.has(key);
export const whiteboardState = (key) => sync.state(key);
function openDesktopBoard() {
  const track = localTrack;
  void desktopBoard.open(track, (root, onMode, controlsRoot, onControlsLayout, screenshot, onInkLayout) => {
    const instance = new WhiteboardOverlay(root, {
      key: SELF_BOARD,
      lane: 'screen',
      stream: new MediaStream([track]),
      sourceSurface: true,
      onMode,
      controlsRoot,
      onControlsLayout,
      screenshot,
      onInkLayout,
    });
    mounts.add(instance);
    return instance;
  });
}
// Only the sharer may end this board. Disabling it publishes a new, empty
// board state to all viewers and releases both native drawing windows.
export function stopOwnWhiteboard() {
  if (!whiteboardActive()) return;
  sourceExpanded = false;
  sync.enable(false);
  desktopBoard.close();
  window.dispatchEvent(new Event('whiteboard-state'));
}
export function toggleWhiteboard() {
  if (whiteboardActive()) {
    stopOwnWhiteboard();
    return false;
  }
  sourceExpanded = false;
  const active = sync.enable(true);
  if (active) openDesktopBoard();
  window.dispatchEvent(new Event('whiteboard-state'));
  return active;
}
setInterval(() => {
  sync.tick();
  for (const instance of mounts)
    if (!instance.container.isConnected || instance.container.ownerDocument.defaultView?.closed)
      instance.close();
}, 1200);
window.addEventListener(
  'pagehide',
  () => {
    setWhiteboardCall(null);
    for (const instance of [...mounts]) instance.close();
  },
  { once: true }
);

const labels = {
  view: msg('Görüntü kontrolü'),
  select: msg('Seç ve taşı'),
  pen: msg('Kalem'),
  brush: msg('Fırça'),
  highlighter: msg('Fosforlu kalem'),
  eraser: msg('Nesneyi tamamen sil'),
  'area-eraser': msg('Alan silgisi (kısmi silme)'),
  text: msg('Metin'),
  line: msg('Çizgi'),
  arrow: msg('Ok'),
  rectangle: msg('Dikdörtgen'),
  ellipse: msg('Elips'),
};
const marks = Object.fromEntries(Object.keys(labels).map((key) => [key, 'icon:' + key]));
const palette = ['#ffffff', '#161619', '#e05255', '#f5cd64', '#62ceac', '#7fc8ff', '#b29df9'];
const limit = (value) => Math.max(0, Math.min(1, value));
function node(doc, tag, cls = '', text) {
  const element = doc.createElement(tag);
  if (cls) element.className = cls;
  if (text !== undefined) callLabel(element, 'text', text);
  return element;
}
function button(doc, label, mark, handler) {
  const element = node(doc, 'button', 'wb-button');
  setWhiteboardIcon(element, mark);
  element.type = 'button';
  callLabel(element, 'label', label);
  element.addEventListener('click', (event) => {
    event.stopPropagation();
    handler();
  });
  return element;
}
function contained(point, object, pad = 0.018) {
  const b = bounds(object);
  return (
    point[0] >= b.x - pad && point[0] <= b.right + pad && point[1] >= b.y - pad && point[1] <= b.bottom + pad
  );
}
function distance(point, a, b) {
  const vx = b[0] - a[0],
    vy = b[1] - a[1],
    length = vx * vx + vy * vy;
  const t = length ? limit(((point[0] - a[0]) * vx + (point[1] - a[1]) * vy) / length) : 0;
  return Math.hypot(point[0] - a[0] - t * vx, point[1] - a[1] - t * vy);
}
function hits(point, object) {
  if (!contained(point, object, Math.max(0.018, object.width))) return false;
  if (['rectangle', 'ellipse', 'text'].includes(object.type)) return true;
  const points = object.points,
    threshold = Math.max(0.014, object.width);
  if (points.length === 1) return distance(point, points[0], points[0]) <= threshold;
  return points.some((value, index) => index > 0 && distance(point, points[index - 1], value) <= threshold);
}
function combinedBounds(parts) {
  const boxes = parts.map(bounds);
  return {
    x: Math.min(...boxes.map((b) => b.x)),
    y: Math.min(...boxes.map((b) => b.y)),
    right: Math.max(...boxes.map((b) => b.right)),
    bottom: Math.max(...boxes.map((b) => b.bottom)),
  };
}
function moved(object, dx, dy, b = bounds(object)) {
  dx = Math.max(-b.x, Math.min(1 - b.right, dx));
  dy = Math.max(-b.y, Math.min(1 - b.bottom, dy));
  return { ...object, points: object.points.map(([x, y, p]) => [limit(x + dx), limit(y + dy), p]) };
}
function resized(object, point, b = bounds(object)) {
  const width = Math.max(0.002, b.right - b.x),
    height = Math.max(0.002, b.bottom - b.y);
  const sx = Math.max(0.006, point[0] - b.x) / width,
    sy = Math.max(0.006, point[1] - b.y) / height;
  return {
    ...object,
    points: object.points.map(([x, y, p]) => [limit(b.x + (x - b.x) * sx), limit(b.y + (y - b.y) * sy), p]),
  };
}
function installStyles(doc) {
  if (doc.querySelector('link[data-whiteboard-style]')) return;
  const link = node(doc, 'link');
  link.rel = 'stylesheet';
  link.href = new URL('./whiteboard.css', import.meta.url).href;
  link.dataset.whiteboardStyle = 'true';
  doc.head.append(link);
}

class WhiteboardOverlay {
  constructor(container, item) {
    this.container = container;
    this.doc = container.ownerDocument;
    this.win = this.doc.defaultView;
    this.key = item.key;
    this.item = item;
    this.sourcePreview =
      this.key === SELF_BOARD && !item.sourceSurface && this.win.name.startsWith('turkcord-float-');
    const profile = getProfile(),
      profileKey = profile.peerId || profile.username || 'local';
    const pressureKey = 'turkcord.whiteboard.pressure.' + profileKey;
    this.tool = 'pen';
    this.color = '#e05255';
    this.width = 0.006;
    this.eraserWidth = 0.048;
    this.opacity = 1;
    this.presets = { pen: 'ink', brush: 'round', highlighter: 'marker' };
    this.opacityByStyle = new Map();
    this.selected = null;
    this.draft = null;
    this.pointer = null;
    this.previewAt = 0;
    this.closed = false;
    this.compact = false;
    installStyles(this.doc);
    this.overlay = node(this.doc, 'div', 'whiteboard-overlay');
    this.overlay.dataset.whiteboardOwner = item.key;
    this.overlay.hidden = true;
    this.canvas = node(this.doc, 'canvas', 'wb-canvas');
    this.canvas.tabIndex = this.sourcePreview ? -1 : 0;
    callLabel(this.canvas, 'aria-label', () => t('Paylaşılan ekran çizim alanı'));
    this.scratch = node(this.doc, 'canvas');
    this.scratch.width = 1;
    this.scratch.height = 1;
    this.committedLayer = node(this.doc, 'canvas');
    this.committedLayer.width = 1;
    this.committedLayer.height = 1;
    if (item.sourceSurface) {
      // Keep native capture and screenshot readback available while Windows
      // transitions between the transparent drawing and control windows.
      for (const canvas of [this.canvas, this.scratch, this.committedLayer])
        canvas.getContext('2d', { willReadFrequently: true });
    }
    this.cachedObjects = [];
    this.eraserCursor = node(this.doc, 'div', 'wb-eraser-cursor');
    this.eraserCursor.hidden = true;
    this.eraserCursor.setAttribute('aria-hidden', 'true');
    this.toolbar = node(this.doc, 'div', 'wb-toolbar');
    this.toolbar.setAttribute('role', 'toolbar');
    callLabel(this.toolbar, 'aria-label', () => t('Beyaz tahta araçları'));
    this.tools = node(this.doc, 'div', 'wb-tools');
    this.toolButtons = new Map();
    for (const [tool, label] of Object.entries(labels)) {
      const b = button(this.doc, () => t(label), marks[tool], () => this.choose(tool));
      b.dataset.wbTool = tool;
      b.setAttribute('aria-pressed', 'false');
      this.tools.append(b);
      this.toolButtons.set(tool, b);
    }
    this.presetPanel = node(this.doc, 'div', 'wb-preset-panel');
    this.presetPanel.hidden = true;
    callLabel(this.presetPanel, 'aria-label', () => t('Fırça stilleri'));
    this.presetButtons = new Map();
    for (const tool of STROKE_TOOLS) {
      const b = this.toolButtons.get(tool);
      callLabel(b, 'title', () => t(labels[tool]) + ' · ' + t('Fırça stilleri için sağ tıkla veya Shift+F10'));
      b.setAttribute('aria-haspopup', 'dialog');
      b.setAttribute('aria-expanded', 'false');
      b.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.showPresets(b);
      });
      b.addEventListener('keydown', (event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          event.stopPropagation();
          this.showPresets(b);
          this.presetPanel.querySelector('button')?.focus();
        }
      });
    }
    this.presetPanel.setAttribute('role', 'dialog');
    for (const [preset, style] of Object.entries(brushes)) {
      const b = button(this.doc, () => t(style.label), 'icon:' + style.icon, () => this.choosePreset(preset));
      b.classList.add('wb-preset');
      b.dataset.wbBrush = preset;
      b.setAttribute('aria-pressed', 'false');
      const sample = node(this.doc, 'canvas', 'wb-sample');
      sample.width = 80;
      sample.height = 24;
      sample.setAttribute('aria-hidden', 'true');
      const preview = {
        id: 'swatch',
        type: style.tool,
        preset: BRUSH_TIPS[preset] || preset,
        tip: preset,
        color: '#ead4cd',
        width: 0.12,
        opacity: style.opacity,
        penPressure: true,
        points: [
          [0.04, 0.68, 0.08],
          [0.24, 0.34, 0.55],
          [0.5, 0.46, 1],
          [0.76, 0.62, 0.62],
          [0.95, 0.3, 0.2],
        ],
      };
      paintWhiteboardObject(sample.getContext('2d'), preview, 80, 24, this.scratch);
      b.append(node(this.doc, 'span', 'wb-preset-label', () => t(style.label)), sample);
      this.presetPanel.append(b);
      this.presetButtons.set(preset, b);
    }
    const pressureLabel = node(this.doc, 'label', 'wb-pressure', () => t('Kalem basıncı'));
    this.pressure = node(this.doc, 'select');
    callLabel(this.pressure, 'aria-label', () => t('Kalem basıncı'));
    for (const [value, label] of [
      ['natural', msg('Doğal')],
      ['light', msg('Hafif dokunuş')],
      ['firm', msg('Sert dokunuş')],
      ['fixed', msg('Sabit')],
    ]) {
      const option = node(this.doc, 'option', '', () => t(label));
      option.value = value;
      this.pressure.append(option);
    }
    try {
      this.pressure.value = profileStorage(this.win).getItem(pressureKey) || 'natural';
    } catch {}
    this.pressure.onchange = () => {
      try {
        profileStorage(this.win).setItem(pressureKey, this.pressure.value);
      } catch {}
    };
    pressureLabel.append(this.pressure);
    this.presetPanel.prepend(pressureLabel);
    this.colors = node(this.doc, 'div', 'wb-colors');
    for (const color of palette) {
      const b = button(this.doc, () => t("Renk {color}", { color }), '', () => this.setColor(color));
      b.classList.add('wb-color');
      b.style.background = color;
      b.dataset.wbColor = color;
      this.colors.append(b);
    }
    const custom = node(this.doc, 'input', 'wb-color-picker');
    custom.type = 'color';
    custom.value = this.color;
    callLabel(custom, 'title', () => t('Özel renk'));
    callLabel(custom, 'aria-label', () => t('Özel renk'));
    custom.addEventListener('change', () => this.setColor(custom.value));
    this.colors.append(custom);
    this.colorInput = custom;
    const width = node(this.doc, 'input', 'wb-width');
    width.type = 'range';
    width.min = '.002';
    width.max = '.12';
    width.step = '.001';
    width.value = String(this.width);
    width.addEventListener('input', () => {
      if (this.tool === 'area-eraser') this.eraserWidth = +width.value;
      else this.width = +width.value;
      this.updateReadouts();
    });
    this.widthInput = width;
    width.addEventListener('change', () => this.editSelected((object) => ({ ...object, width: this.width })));
    const sizeLabel = node(this.doc, 'label', 'wb-control');
    this.widthLabel = node(this.doc, 'span', 'wb-control-label', () => t('Boyut'));
    this.widthDisplay = node(this.doc, 'output', 'wb-control-value');
    sizeLabel.append(this.widthLabel, width, this.widthDisplay);
    const opacity = node(this.doc, 'input', 'wb-opacity');
    opacity.type = 'range';
    opacity.min = '.1';
    opacity.max = '1';
    opacity.step = '.05';
    opacity.value = '1';
    callLabel(opacity, 'title', () => t('Opaklık'));
    callLabel(opacity, 'aria-label', () => t('Opaklık'));
    opacity.addEventListener('input', () => {
      this.opacity = +opacity.value;
      this.opacityByStyle.set(this.styleKey(), this.opacity);
      this.updateReadouts();
    });
    opacity.addEventListener('change', () =>
      this.editSelected((object) => ({ ...object, opacity: this.opacity }))
    );
    this.opacityInput = opacity;
    this.opacityDisplay = node(this.doc, 'output', 'wb-control-value');
    const opacityLabel = node(this.doc, 'label', 'wb-control');
    opacityLabel.append(node(this.doc, 'span', 'wb-control-label', () => t('Opaklık')), opacity, this.opacityDisplay);
    this.deleteButton = button(this.doc, () => t('Seçili nesneyi sil'), 'icon:trash', () => this.removeSelected());
    this.deleteButton.dataset.wbDelete = 'true';
    this.undoButton = button(this.doc, () => t('Geri al'), 'icon:undo', () => sync.history(this.key, 'undo'));
    this.undoButton.dataset.wbUndo = 'true';
    this.redoButton = button(this.doc, () => t('Yinele'), 'icon:redo', () => sync.history(this.key, 'redo'));
    this.redoButton.dataset.wbRedo = 'true';
    this.details = node(this.doc, 'div', 'wb-details');
    this.details.append(
      this.tools,
      this.colors,
      sizeLabel,
      opacityLabel,
      this.undoButton,
      this.redoButton,
      this.deleteButton
    );
    if (item.screenshot) {
      const label = () => t('Ekran görüntüsünü kopyala');
      const copy = button(this.doc, label, 'icon:snapshot', async () => {
        if (copy.disabled) return;
        copy.disabled = true;
        try {
          await item.screenshot(this.canvas, Boolean(sync.state(this.key)?.inkInVideo));
          this.announce(t('Ekran görüntüsü panoya kopyalandı.'));
        } catch (error) {
          this.announce(error.message || t('Ekran görüntüsü alınamadı.'));
        } finally {
          copy.disabled = false;
        }
      });
      copy.dataset.wbSnapshot = 'true';
      this.details.append(copy);
    }
    const collapse = button(this.doc, () => t('Çizim araçlarını gizle'), 'icon:collapse', () => {
      // Capture the bar before folding hides the native tools window. Only a
      // manually moved palette should leave a floating icon in its place.
      let foldedAt;
      if (item.sourceSurface && this.brushesExpanded && this.sourceMoved && brushDockVisible) {
        const win = this.toolbar.ownerDocument.defaultView,
          rect = this.toolbar.getBoundingClientRect();
        foldedAt = { x: win.screenX + rect.left, y: win.screenY + rect.top };
      }
      this.hidePresets();
      this.placement.folded = !this.toolbar.classList.contains('wb-collapsed');
      this.setCollapsed(this.placement.folded);
      this.placement.save();
      if (foldedAt) window.dispatchEvent(new CustomEvent('whiteboard-brush-fold', { detail: foldedAt }));
      if (this.item.sourceSurface && !this.placement.folded) desktopBoard.presentTools();
    });
    collapse.classList.add('wb-collapse');
    collapse.setAttribute('aria-expanded', 'true');
    this.collapseButton = collapse;
    this.status = node(this.doc, 'div', 'wb-status');
    this.status.hidden = true;
    this.status.setAttribute('role', 'status');
    const grip = button(this.doc, () => t('Araç çubuğunu taşı'), 'icon:grip', () => {});
    grip.classList.add('wb-grip');
    const rotate = button(this.doc, () => t('Dikey araç çubuğuna geç'), 'icon:orientation', () => {});
    rotate.classList.add('wb-rotate');
    const handles = node(this.doc, 'div', 'wb-handles');
    handles.append(grip, rotate, collapse);
    if (item.sourceSurface) {
      this.closeButton = button(this.doc, () => t('Fırçaları kapat ve üst çubuğa döndür'), 'icon:close', () => {
        if (!brushDockVisible || !this.brushesExpanded) return;
        this.hidePresets();
        this.placement.folded = true;
        this.setCollapsed(true);
        this.placement.save();
        window.dispatchEvent(new Event('whiteboard-brush-close'));
      });
      this.closeButton.classList.add('wb-close');
      this.closeButton.hidden = true;
      handles.append(this.closeButton);
    }
    this.toolbar.append(handles, this.details);
    this.overlay.append(this.canvas, this.eraserCursor, this.status);
    container.append(this.overlay);
    this.controls = item.controlsRoot || this.overlay;
    if (item.controlsRoot) this.controls.classList.add('whiteboard-overlay', 'wb-source-controls');
    this.controls.append(this.toolbar, this.presetPanel);
    const surface = item.sourceSurface
      ? 'source'
      : this.win.name.startsWith('turkcord-float')
        ? 'floating'
        : 'call';
    this.placement = new ToolbarPlacement(
      this.controls,
      this.toolbar,
      grip,
      rotate,
      collapse,
      profileKey + '.' + surface,
      undefined,
      Boolean(item.sourceSurface)
    );
    if (item.sourceSurface) {
      this.placement.folded = !sourceExpanded;
      this.placement.moveOnDesktop = (x, y, pointer) => desktopBoard.moveTools(x, y, pointer);
      this.placement.onDesktopDrag = (pointer) => {
        if (this.brushesExpanded) this.sourceMoved = true;
        else if (pointer) window.dispatchEvent(new CustomEvent('whiteboard-brush-drop', { detail: pointer }));
      };
    }
    this.placement.onLayout = () => {
      this.positionPresets();
      item.onControlsLayout?.();
    };
    this.presetPanel.onkeydown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.hidePresets();
        this.presetAnchor?.focus();
      }
    };
    this.overlay.addEventListener(
      'pointerdown',
      (event) => {
        if (
          !this.presetPanel.hidden &&
          !this.presetPanel.contains(event.target) &&
          !this.toolbar.contains(event.target)
        )
          this.hidePresets();
      },
      true
    );
    this.overlay.addEventListener('click', (event) => event.stopPropagation());
    this.overlay.addEventListener('dblclick', (event) => event.stopPropagation());
    this.overlay.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.canvas.addEventListener('pointerdown', (event) => this.down(event));
    this.canvas.addEventListener('pointermove', (event) => this.updateEraserCursor(event));
    this.canvas.addEventListener('pointerleave', () => {
      if (this.pointer === null) this.eraserCursor.hidden = true;
    });
    this.canvas.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && this.tool === 'select') {
        const selected = this.selectedObject();
        if (selected?.type === 'text') {
          event.preventDefault();
          event.stopPropagation();
          this.textEditor(selected);
        }
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        this.removeSelected();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
        this.selected = null;
        this.render();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        event.stopPropagation();
        sync.history(this.key, event.shiftKey ? 'redo' : 'undo');
      }
    });
    this.observer = new this.win.ResizeObserver(() => this.fit());
    this.observer.observe(container);
    this.choose(item.sourceSurface || this.sourcePreview ? 'view' : 'pen');
    this.update(item);
  }
  update(item) {
    this.item = item;
    const video = this.container.querySelector('video');
    if (video !== this.video) {
      this.videoEvents?.abort();
      this.video = video;
      if (video) {
        this.videoEvents = new this.win.AbortController();
        for (const event of ['loadedmetadata', 'resize'])
          video.addEventListener(event, () => this.fit(), { signal: this.videoEvents.signal });
      }
    }
    this.refresh();
  }
  frame(callback) {
    // The desktop ink surface owns its unthrottled scheduler even while the call window is in the background.
    return this.item.sourceSurface
      ? this.win.setTimeout(callback, 12)
      : this.win.requestAnimationFrame(callback);
  }
  cancelFrame(id) {
    if (this.item.sourceSurface) this.win.clearTimeout(id);
    else this.win.cancelAnimationFrame(id);
  }
  scheduleRefresh() {
    const state = sync.state(this.key);
    // History changes are interactive state, and must be available even when
    // Chromium throttles canvas frames in an unfocused participant window.
    this.updateControls(state);
    if (!state || state.epoch !== this.epoch) {
      this.refresh();
      return;
    }
    if (!this.refreshFrame)
      this.refreshFrame = this.frame(() => {
        this.refreshFrame = null;
        this.refresh();
      });
  }
  scheduleRender() {
    if (this.item.sourceSurface && performance.now() - (this.lastInkPaint || 0) >= 12) {
      this.lastInkPaint = performance.now();
      this.render();
      return;
    }
    if (!this.renderFrame)
      this.renderFrame = this.frame(() => {
        this.renderFrame = null;
        this.render();
      });
  }
  refresh() {
    if (this.closed) return;
    const state = sync.state(this.key);
    if (!state || !this.item.stream) {
      if (!this.overlay.hidden) {
        this.finishText(false);
        this.overlay.hidden = true;
        this.cancel();
        this.selected = null;
      }
      return;
    }
    if (state.epoch !== this.epoch) {
      this.epoch = state.epoch;
      this.cancel();
      this.selected = null;
      this.finishText(false);
    }
    // Native source controls are excluded from OS capture. Do not draw a
    // second toolbar into the application pixels that are being transmitted.
    this.overlay.hidden =
      this.key === SELF_BOARD && !this.item.sourceSurface && toolsInCapture(localTrack, this.win);
    if (this.overlay.hidden) return;
    this.overlay.dataset.ready = String(state.ready);
    if (this.selected && !state.objects.some((object) => object.id === this.selected) && !this.draft)
      this.selected = null;
    this.fit();
  }
  fit() {
    if (this.overlay.hidden || (!this.video && !this.item.sourceSurface)) return;
    const outer = this.container.getBoundingClientRect(),
      rect = this.video?.getBoundingClientRect() || outer;
    if (!rect.width || !rect.height) return;
    const settings = this.item.stream?.getVideoTracks?.()[0]?.getSettings?.();
    const vw = this.video?.videoWidth || settings?.width || rect.width;
    const vh = this.video?.videoHeight || settings?.height || rect.height;
    const scale = Math.min(rect.width / vw, rect.height / vh),
      width = vw * scale,
      height = vh * scale;
    Object.assign(this.overlay.style, {
      left: rect.left - outer.left + (rect.width - width) / 2 + 'px',
      top: rect.top - outer.top + (rect.height - height) / 2 + 'px',
      width: width + 'px',
      height: height + 'px',
    });
    const compact = width < 350 || height < 200;
    if (compact !== this.compact) {
      this.compact = compact;
      this.overlay.classList.toggle('wb-small', compact);
      this.controls.classList.toggle('wb-small', compact);
      this.setCollapsed(this.placement.folded ?? compact);
    }
    const dpr = Math.min(2, this.win.devicePixelRatio || 1),
      w = Math.max(1, Math.round(width * dpr)),
      h = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    if (this.editor) this.layoutText();
    this.updateReadouts();
    this.render();
  }
  render() {
    const ctx = this.canvas.getContext('2d'),
      width = this.canvas.width,
      height = this.canvas.height;
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const state = sync.state(this.key);
    if (!state) return;
    if (this.item.onInkLayout && this.tool === 'view') {
      const box = this.canvas.getBoundingClientRect(),
        scale = Math.min(box.width, box.height);
      const rects = [...state.objects, ...state.previews].map((o) => {
        const b = bounds(o),
          p = Math.max(14, scale * o.width * 5);
        return {
          x: box.x + b.x * box.width - p,
          y: box.y + b.y * box.height - p,
          width: (b.right - b.x) * box.width + 2 * p,
          height: (b.bottom - b.y) * box.height + 2 * p,
        };
      });
      if (!this.status.hidden) {
        const { x, y, width, height } = this.status.getBoundingClientRect();
        rects.push({ x, y, width, height });
      }
      this.item.onInkLayout(rects);
    }
    const previews = new Set(state.previews.map((object) => object.id));
    const embedded = state.inkInVideo && !this.item.sourceSurface;
    const drafts = this.draftParts || (this.draft ? [this.draft] : []),
      editing = new Set(drafts.map((part) => part.id));
    if (this.editor) editing.add(this.editor.object.id);
    const stable = embedded
      ? []
      : state.objects.filter((object) => !editing.has(object.id) && !previews.has(object.id));
    // Reuse committed pixels during both pen and eraser gestures. A preview
    // never serializes the board or replays textures from earlier strokes.
    const layer = this.committedLayer,
      changed =
        layer.width !== width ||
        layer.height !== height ||
        this.cachedObjects.length !== stable.length ||
        stable.some((object, i) => object !== this.cachedObjects[i]);
    if (changed) {
      if (layer.width !== width) layer.width = width;
      if (layer.height !== height) layer.height = height;
      const base = layer.getContext('2d');
      base.clearRect(0, 0, width, height);
      for (const object of stable) paintWhiteboardObject(base, object, width, height, this.scratch);
      this.cachedObjects = stable;
    }
    ctx.drawImage(layer, 0, 0);
    if (this.areaPath) paintEraserPreview(ctx, this.areaPath, this.eraserWidth, width, height);
    if (!embedded)
      for (const object of state.previews) {
        if (!editing.has(object.id)) paintWhiteboardObject(ctx, object, width, height, this.scratch);
      }
    for (const part of drafts) paintWhiteboardObject(ctx, part, width, height, this.scratch);
    const selection = this.updateControls(state);
    if (selection && this.tool === 'select' && !this.editor) {
      const b = combinedBounds(this.draftParts || this.pieces(selection)),
        pad = Math.max(4, this.win.devicePixelRatio * 3);
      ctx.save();
      ctx.strokeStyle = '#fff';
      ctx.fillStyle = '#efe7e6';
      ctx.lineWidth = 1.5 * this.win.devicePixelRatio;
      ctx.shadowColor = '#000';
      ctx.shadowBlur = 3;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(
        b.x * width - pad,
        b.y * height - pad,
        (b.right - b.x) * width + pad * 2,
        (b.bottom - b.y) * height + pad * 2
      );
      ctx.setLineDash([]);
      ctx.fillRect(b.right * width + pad - 4, b.bottom * height + pad - 4, 9, 9);
      ctx.restore();
    }
  }
  updateControls(state) {
    const selection =
      this.draft?.id === this.selected
        ? this.draft
        : state?.objects.find((object) => object.id === this.selected);
    this.deleteButton.disabled = !selection;
    this.undoButton.disabled = !state?.canUndo;
    this.redoButton.disabled = !state?.canRedo;
    return selection;
  }
  selectedObject() {
    return sync.state(this.key)?.objects.find((object) => object.id === this.selected);
  }
  styleKey() {
    return this.presets[this.tool] || this.tool;
  }
  showPresets(anchor) {
    this.presetAnchor?.setAttribute('aria-expanded', 'false');
    this.presetAnchor = anchor;
    this.presetPanel.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    this.positionPresets();
    this.item.onControlsLayout?.();
  }
  positionPresets() {
    if (this.presetPanel.hidden || !this.presetAnchor) return;
    const host = this.controls.getBoundingClientRect(),
      anchor = this.presetAnchor.getBoundingClientRect(),
      panel = this.presetPanel;
    const below = anchor.bottom - host.top + 4,
      above = anchor.top - host.top - panel.offsetHeight - 4;
    panel.style.left =
      Math.max(2, Math.min(anchor.left - host.left, host.width - panel.offsetWidth - 2)) + 'px';
    panel.style.top =
      Math.max(
        2,
        Math.min(
          below + panel.offsetHeight <= host.height ? below : above,
          host.height - panel.offsetHeight - 2
        )
      ) + 'px';
  }
  hidePresets() {
    this.presetPanel.hidden = true;
    this.presetAnchor?.setAttribute('aria-expanded', 'false');
    this.item.onControlsLayout?.();
  }
  choosePreset(preset) {
    const style = brushes[preset];
    if (!style) return;
    this.presets[style.tool] = preset;
    this.hidePresets();
    this.choose(style.tool);
  }
  updateReadouts() {
    const size = this.tool === 'area-eraser' ? this.eraserWidth : this.width;
    this.widthDisplay.textContent =
      Math.max(
        1,
        Math.round(
          (size * Math.min(this.canvas.width, this.canvas.height)) / (this.win.devicePixelRatio || 1)
        )
      ) + ' px';
    callLabel(this.opacityDisplay, 'text', () => percentLabel(this.opacity));
  }
  announce(text) {
    this.status.textContent = text;
    this.status.hidden = false;
    this.win.clearTimeout(this.statusTimer);
    this.statusTimer = this.win.setTimeout(() => {
      this.status.hidden = true;
    }, 2800);
  }
  get brushesExpanded() {
    return !this.toolbar.classList.contains('wb-collapsed');
  }
  dockViewerBrushes(dock) {
    if (this.closed || this.viewerDock === dock) return;
    this.viewerDock = dock;
    if (dock) {
      this.hidePresets();
      this.placement.folded = true;
      this.setCollapsed(true);
    } else this.updateDockVisibility();
  }
  toggleViewerBrushes() {
    this.hidePresets();
    this.placement.folded = this.brushesExpanded;
    this.setCollapsed(this.placement.folded);
  }
  updateDockVisibility() {
    if (this.closeButton) this.closeButton.hidden = !brushDockVisible || !this.brushesExpanded;
    this.toolbar.hidden =
      this.sourcePreview ||
      (Boolean(this.item.sourceSurface ? brushDockVisible : this.viewerDock) && !this.brushesExpanded);
    this.item.onControlsLayout?.();
  }
  setCollapsed(collapsed) {
    if (this.item.sourceSurface && !collapsed && !this.brushesExpanded) this.sourceMoved = false;
    this.toolbar.classList.toggle('wb-collapsed', collapsed);
    const style = brushes[this.presets[this.tool]];
    if (collapsed && this.item.sourceSurface) this.collapseButton.replaceChildren();
    else
      setWhiteboardIcon(
        this.collapseButton,
        collapsed ? (style ? 'icon:' + style.icon : marks[this.tool]) : 'icon:collapse'
      );
    callLabel(this.collapseButton, 'label', () => collapsed ? t('Araç çubuğunu genişlet') : t('Araç çubuğunu küçült'));
    this.collapseButton.setAttribute('aria-expanded', String(!collapsed));
    this.collapseButton.dataset.wbCurrentTool = this.tool;
    const expanded = !collapsed;
    const sourceChanged = this.item.sourceSurface && sourceExpanded !== expanded;
    // Retain the independent tool window's placement for this board. A fold
    // hides the palette only while a reachable floating launcher takes over.
    if (this.item.sourceSurface) sourceExpanded = expanded;
    this.updateDockVisibility();
    if (sourceChanged || this.viewerDock) window.dispatchEvent(new Event('whiteboard-brushes'));
    this.placement.layout();
  }
  choose(tool) {
    this.finishText(true);
    if (this.item.sourceSurface) {
      if (tool !== 'view') this.lastDrawTool = tool;
      this.item.onMode(tool !== 'view');
    }
    this.cancel();
    this.hidePresets();
    this.tool = tool;
    this.canvas.classList.toggle('wb-pass-through', tool === 'view');
    this.canvas.style.cursor =
      tool === 'text'
        ? 'text'
        : tool === 'select'
          ? 'move'
          : tool === 'eraser'
            ? 'cell'
            : tool === 'area-eraser'
              ? 'none'
              : tool === 'view'
                ? 'default'
                : 'crosshair';
    for (const [name, b] of this.toolButtons) b.setAttribute('aria-pressed', String(name === tool));
    const style = brushes[this.presets[tool]];
    this.opacity = this.opacityByStyle.get(this.styleKey()) ?? style?.opacity ?? 1;
    this.opacityInput.value = String(this.opacity);
    this.opacityInput.disabled = ['area-eraser', 'eraser', 'view'].includes(tool);
    this.widthInput.value = String(tool === 'area-eraser' ? this.eraserWidth : this.width);
    this.widthInput.disabled = ['eraser', 'view'].includes(tool);
    callLabel(this.widthLabel, 'text', () => tool === 'area-eraser' ? t('Silgi') : t('Boyut'));
    callLabel(this.widthInput, 'label', () => tool === 'area-eraser' ? t('Silgi boyutu') : t('Çizgi kalınlığı'));
    for (const [preset, b] of this.presetButtons)
      b.setAttribute('aria-pressed', String(this.presets[tool] === preset));
    if (style) setWhiteboardIcon(this.toolButtons.get(tool), 'icon:' + style.icon);
    this.updateReadouts();
    this.setCollapsed(this.placement.folded ?? this.compact);
    if (tool !== 'select') this.selected = null;
    this.render();
  }
  setColor(color) {
    this.color = color;
    this.colorInput.value = color;
    this.editSelected((object) => ({ ...object, color }));
  }
  editSelected(fn) {
    const object = this.selectedObject();
    if (this.tool === 'select' && object)
      sync.submitMany(
        this.key,
        this.pieces(object).map((part) => ({ action: 'put', object: fn(part) }))
      );
  }
  removeSelected() {
    const object = this.selectedObject();
    if (object)
      sync.submitMany(
        this.key,
        this.pieces(object).map((part) => ({ action: 'delete', id: part.id }))
      );
    this.selected = null;
    this.render();
  }
  textEditor(object) {
    const input = node(this.doc, 'textarea', 'wb-text-editor');
    input.maxLength = 280;
    input.rows = 1;
    input.value = object.text || '';
    input.spellcheck = false;
    callLabel(input, 'aria-label', () => t('Tahta metni'));
    input.style.color = object.color;
    input.style.opacity = String(opacityFor(object));
    const events = new this.win.AbortController();
    this.editor = { input, object, events };
    input.addEventListener('input', () => this.layoutText());
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        this.finishText(event.key === 'Enter');
        this.canvas.focus({ preventScroll: true });
      }
    });
    // The native toolbar can be in a separate window. Finish on focus loss
    // as well as a click outside, including controls that cancel pointerdown.
    input.addEventListener('blur', () => this.finishText(true), { signal: events.signal });
    this.win.addEventListener('blur', () => this.finishText(true), { signal: events.signal });
    this.doc.addEventListener(
      'pointerdown',
      (event) => {
        if (event.target !== input && event.target !== this.canvas) this.finishText(true);
      },
      { capture: true, signal: events.signal }
    );
    this.overlay.append(input);
    this.layoutText();
    this.render();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }
  layoutText() {
    const { input, object } = this.editor,
      box = bounds(object);
    const { width, height } = this.canvas.getBoundingClientRect();
    if (!width || !height) return;
    const font = Math.max(4, object.width * Math.min(width, height) * 7);
    // Let the invisible field expand with its text. Only shift the anchor
    // when an edge would hide the caret or a line of type.
    Object.assign(input.style, {
      fontSize: font + 'px',
      minWidth: Math.min(width, Math.max(font, (box.right - box.x) * width)) + 'px',
      minHeight: Math.min(height, Math.max(font * 1.17 + 2, (box.bottom - box.y) * height)) + 'px',
      maxWidth: Math.max(width * (1 - box.x), width * 0.28) + 'px',
    });
    const rect = input.getBoundingClientRect();
    input.style.left = Math.max(0, Math.min(box.x * width, width - rect.width)) + 'px';
    input.style.top = Math.max(0, Math.min(box.y * height, height - rect.height)) + 'px';
  }
  finishText(save) {
    if (!this.editor) return;
    const { input, object, events } = this.editor;
    this.editor = null;
    events.abort();
    const text = input.value.trim(),
      board = sync.state(this.key);
    if (save && text && text !== object.text && board?.ready && board.epoch === this.epoch) {
      const box = this.canvas.getBoundingClientRect(),
        rect = input.getBoundingClientRect();
      if (box.width && box.height) {
        const point = (x, y) => [limit((x - box.left) / box.width), limit((y - box.top) / box.height), 0.5];
        const points = [point(rect.left, rect.top), point(rect.right, rect.bottom)];
        // A changed or deleted shared note must not be overwritten by a stale editor.
        const edit = {
          action: 'put',
          object: { ...object, points, text },
          expect: object.text ? object : null,
        };
        if (!sync.submit(this.key, edit)) this.announce(t('Metin kaydedilemedi.'));
      }
    }
    input.remove();
    if (!this.closed) this.render();
  }
  point(event) {
    const rect = this.gestureRect || this.canvas.getBoundingClientRect();
    let pressure = 0.5;
    if (event.pointerType === 'pen' && Number.isFinite(event.pressure) && this.pressure.value !== 'fixed') {
      pressure = limit(event.pressure);
      if (this.pressure.value === 'light') pressure = Math.sqrt(pressure);
      if (this.pressure.value === 'firm') pressure *= pressure;
      if (event.type === 'pointerup' && event.pressure === 0)
        pressure = this.draft?.points.at(-1)?.[2] ?? 0.5;
    }
    return [
      limit((event.clientX - rect.left) / rect.width),
      limit((event.clientY - rect.top) / rect.height),
      pressure,
    ].map((v) => Math.round(v * 10000) / 10000);
  }
  updateEraserCursor(event) {
    if (this.tool !== 'area-eraser' || this.overlay.hidden) {
      this.eraserCursor.hidden = true;
      return;
    }
    const rect = this.gestureRect || this.canvas.getBoundingClientRect(),
      size = this.eraserWidth * Math.min(rect.width, rect.height);
    const x = event.clientX - rect.left,
      y = event.clientY - rect.top;
    this.eraserCursor.hidden = x < 0 || y < 0 || x > rect.width || y > rect.height || size < 1;
    Object.assign(this.eraserCursor.style, {
      width: size + 'px',
      height: size + 'px',
      left: x + 'px',
      top: y + 'px',
    });
  }
  areaEdits() {
    return areaErasureEdits(
      sync.state(this.key)?.objects || [],
      this.areaPath || [],
      this.eraserWidth,
      this.canvas.width,
      this.canvas.height
    );
  }
  extendArea(point) {
    const prev = this.areaPath.at(-1),
      minimum = Math.min(0.002, this.eraserWidth * 0.1);
    if (Math.hypot(point[0] - prev[0], point[1] - prev[1]) >= minimum) {
      if (this.areaPath.length >= MAX_ERASURE_POINTS)
        this.areaPath = this.areaPath.filter(
          (_, index) => index % 2 === 0 || index === this.areaPath.length - 1
        );
      this.areaPath.push(point.slice(0, 2));
      this.scheduleRender();
    }
  }
  find(point) {
    return sync.state(this.key)?.objects.findLast((object) => hits(point, object));
  }
  pieces(object) {
    return object?.stroke
      ? (sync.state(this.key)?.objects || []).filter((o) => o.stroke === object.stroke)
      : object
        ? [object]
        : [];
  }
  erase(point) {
    const object = this.find(point);
    if (!object || this.erased.has(object.id)) return;
    const parts = this.pieces(object);
    for (const part of parts) this.erased.add(part.id);
    sync.submitMany(
      this.key,
      parts.map((part) => ({ action: 'delete', id: part.id }))
    );
  }
  commitSegment() {
    const draft = this.draft;
    if (!sync.submitMany(this.key, [{ action: 'put', object: draft }], draft.stroke)) {
      this.announce(t('Tahta dolu. Yeni çizgilere yer açmak için bir nesneyi sil.'));
      this.cancel();
      return false;
    }
    return true;
  }
  down(event) {
    if (event.button !== 0 || this.pointer !== null || !sync.state(this.key)?.ready || this.tool === 'view')
      return;
    event.preventDefault();
    event.stopPropagation();
    if (this.editor) {
      this.finishText(true);
      return;
    }
    this.canvas.focus({ preventScroll: true });
    const point = this.point(event);
    if (this.tool === 'text') {
      const existing = sync
        .state(this.key)
        .objects.findLast((object) => object.type === 'text' && contained(point, object, 0));
      this.textEditor(
        existing || {
          id: crypto.randomUUID(),
          type: 'text',
          color: this.color,
          width: this.width,
          opacity: this.opacity,
          points: [point, point],
        }
      );
      return;
    }
    this.pointer = event.pointerId;
    this.gestureRect = this.canvas.getBoundingClientRect();
    this.start = point;
    // A native child window can lose its canvas target during a layout update.
    // Keep tracking the active pointer in its own document even when the
    // window manager drops capture or a sibling becomes the hit-test target.
    this.gestureEvents = new this.win.AbortController();
    const listenerOptions = { capture: true, signal: this.gestureEvents.signal };
    this.doc.addEventListener('pointermove', (event) => this.move(event), listenerOptions);
    this.doc.addEventListener('pointerup', (event) => this.up(event), listenerOptions);
    this.doc.addEventListener(
      'pointercancel',
      (event) => {
        if (event.pointerId === this.pointer) {
          this.cancel();
          this.render();
        }
      },
      listenerOptions
    );
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      /* The document receives the remaining events. */
    }
    if (this.tool === 'eraser') {
      this.erased = new Set();
      this.erase(point);
      return;
    }
    if (this.tool === 'area-eraser') {
      this.areaPath = [point.slice(0, 2)];
      this.updateEraserCursor(event);
      this.render();
      return;
    }
    if (this.tool === 'select') {
      const selected = this.selectedObject(),
        b = selected && combinedBounds(this.pieces(selected));
      this.resizeSelection = Boolean(b && Math.hypot(point[0] - b.right, point[1] - b.bottom) < 0.035);
      const object = this.resizeSelection ? selected : this.find(point);
      this.selected = object?.id || null;
      this.original = object || null;
      this.draft = object || null;
      if (object) {
        this.originalParts = this.pieces(object);
        this.groupBounds = combinedBounds(this.originalParts);
        this.width = object.width;
        this.opacity = opacityFor(object);
        this.widthInput.value = this.width;
        this.opacityInput.value = this.opacity;
        this.updateReadouts();
      }
      this.render();
      return;
    }
    const chosen = this.presets[this.tool],
      base = BRUSH_TIPS[chosen];
    this.draft = {
      id: crypto.randomUUID(),
      type: this.tool,
      color: this.color,
      width: this.width,
      opacity: this.opacity,
      ...(STROKE_TOOLS.includes(this.tool)
        ? {
            preset: base || chosen,
            ...(base ? { tip: chosen } : {}),
            ...(event.pointerType === 'pen' ? { penPressure: true } : {}),
          }
        : {}),
      points: STROKE_TOOLS.includes(this.tool) ? [point] : [point, point],
    };
    this.render();
  }
  move(event) {
    if (event.pointerId !== this.pointer) return;
    event.preventDefault();
    event.stopPropagation();
    const point = this.point(event);
    if (this.tool === 'eraser') {
      this.erase(point);
      return;
    }
    if (this.tool === 'area-eraser') {
      this.extendArea(point);
      this.updateEraserCursor(event);
      return;
    }
    if (!this.draft) return;
    if (this.tool === 'select' && this.original) {
      this.draftParts = this.originalParts.map((part) =>
        this.resizeSelection
          ? resized(part, point, this.groupBounds)
          : moved(part, point[0] - this.start[0], point[1] - this.start[1], this.groupBounds)
      );
      this.draft = this.draftParts.find((part) => part.id === this.selected);
    } else if (STROKE_TOOLS.includes(this.tool)) {
      const samples = event.getCoalescedEvents?.() || [];
      for (const sample of [...samples, event]) {
        const next = sample === event ? point : this.point(sample);
        const points = this.draft.points,
          prior = points.at(-1);
        if (Math.hypot(next[0] - prior[0], next[1] - prior[1]) < 0.00025) {
          continue;
        }
        if (points.length >= MAX_STROKE_POINTS) {
          const part = this.draft;
          part.stroke ??= part.id;
          if (!this.commitSegment()) return;
          this.draft = { ...part, id: crypto.randomUUID(), points: [prior] };
        }
        this.draft.points.push(next);
      }
    } else this.draft.points[1] = point;
    if (performance.now() - this.previewAt > 140) {
      this.previewAt = performance.now();
      sync.preview(this.key, this.draft);
    }
    this.scheduleRender();
  }
  up(event) {
    if (event.pointerId !== this.pointer) return;
    this.move(event);
    event.stopPropagation();
    const draft = this.draft,
      parts = this.draftParts || (draft ? [draft] : []),
      erasures = this.areaPath ? this.areaEdits() : null;
    this.cancel();
    if (erasures?.length && !sync.submitMany(this.key, erasures)) this.announce(t('Silgi sınırına ulaşıldı.'));
    if (
      parts.length &&
      !sync.submitMany(
        this.key,
        parts.map((object) => ({ action: 'put', object })),
        STROKE_TOOLS.includes(this.tool) ? draft.stroke : undefined
      )
    )
      this.announce(t('Tahtaya kaydedilemedi.'));
    this.render();
  }
  cancel() {
    this.gestureEvents?.abort();
    this.gestureEvents = null;
    try {
      if (this.pointer !== null && this.canvas.hasPointerCapture?.(this.pointer))
        this.canvas.releasePointerCapture(this.pointer);
    } catch {
      /* A detached canvas has already released capture. */
    }
    this.pointer = null;
    this.gestureRect = null;
    this.draftParts = null;
    this.originalParts = null;
    this.draft = null;
    this.original = null;
    this.erased = null;
    this.areaPath = null;
    if (this.eraserCursor) this.eraserCursor.hidden = true;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.finishText(false);
    this.cancel();
    this.videoEvents?.abort();
    this.observer.disconnect();
    this.placement.close();
    this.overlay.remove();
    mounts.delete(this);
    if (this.refreshFrame) this.cancelFrame(this.refreshFrame);
    this.win.clearTimeout(this.statusTimer);
    if (this.renderFrame) this.cancelFrame(this.renderFrame);
    this.committedLayer.width = 1;
    this.committedLayer.height = 1;
    this.scratch.width = 1;
    this.scratch.height = 1;
    this.cachedObjects = [];
    if (byContainer.get(this.container) === this) byContainer.delete(this.container);
  }
}

// Keep the media element as the first child so the existing feed and floating
// viewer continue to reuse live video objects. The overlay is its own sibling.
export function viewerBrushPanel(container) {
  const panel = byContainer.get(container);
  return panel &&
    panel.key !== SELF_BOARD &&
    whiteboardActive(panel.key) &&
    !panel.overlay.hidden &&
    !panel.closed
    ? panel
    : null;
}
export function decorateWhiteboard(container, item) {
  let instance = byContainer.get(container);
  const visible = item.lane === 'screen' && (item.self || (item.watching && item.stream));
  if (instance && (!visible || instance.key !== item.key)) {
    instance.close();
    instance = null;
  }
  if (!visible) return;
  if (!instance) {
    instance = new WhiteboardOverlay(container, item);
    mounts.add(instance);
    byContainer.set(container, instance);
  } else instance.update(item);
}
