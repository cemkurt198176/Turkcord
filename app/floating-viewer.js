import { percentLabel } from './media-units.js';
import { callLabel, watchCallLanguage } from './call-window-language.js';
import { t } from './i18n.js';
// Coordinates native window geometry and media tiles. Layout, visibility and
// pins are local preferences and never change another participant’s stream.

import { followWindowMotion } from './settings-store.js';
import { installButtonSounds } from './button-sounds.js';
import { BRUSH_SIDE, BRUSH_WINDOW, scaledFloatingGrip } from './floating-native-contract.mjs';
import { read, write } from './state.js';
import {
  MAX_DIMENSION,
  autoPattern,
  rectangle,
  normalizePattern,
  occupiedPattern,
  occupiedBounds,
  rankFeeds,
  promoteHiddenActivity,
  assignCells,
  returnFeedOrder,
  mostlyInShape,
  clampBounds,
  dockPlacement,
  toolbarRect,
  shapeRectangles,
  shapeClipPath,
  floatingResizeZones,
  resizeFloatingBounds,
} from './floating-layout.mjs';
import { activeAudioLevel, maintainPlayback } from './call-media.mjs';
import {
  decorateWhiteboard,
  stopOwnWhiteboard,
  toggleWhiteboard,
  whiteboardActive,
  sourceBrushesExpanded,
  toggleSourceBrushes,
  setBrushDockVisible,
  viewerBrushPanel,
} from './whiteboard.js';

const GRID = 'turkcord-float-grid',
  BRUSHES = 'local:brushes';
const PRESETS = [
  ['auto', 'Otomatik'],
  ['1x1', '1 × 1'],
  ['2x1', '2 × 1'],
  ['2x2', '2 × 2'],
  ['3x2', '3 × 2'],
  ['3x3', '3 × 3'],
  ['4x3', '4 × 3'],
];
const HEADER = 35,
  AUTO_START = { width: 620, height: 160 },
  MIN_GRID = { width: 218, height: 155 },
  MIN_TILE = { width: 100, height: 75 };
const DEFAULT_PREFS = {
  preset: 'auto',
  pattern: null,
  gridBounds: null,
  dockBounds: null,
  dockEdge: null,
  collapsed: false,
  transparency: 0,
  anchors: {},
  lockedTiles: [],
  gridLocked: false,
  tileBounds: {},
};
const CUSTOM_GRID = rectangle(MAX_DIMENSION, MAX_DIMENSION);
const VALID_CELL_KEYS = new Set(CUSTOM_GRID.cells);
const BAR_IDLE_MS = 4500;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hasVideo = (item) =>
  Boolean(item.stream?.getVideoTracks().some((track) => track.readyState === 'live'));
const remoteShare = (item) => item?.lane === 'screen' && !item.self;
const canDrawOnShare = (item) => remoteShare(item) && item.watching && hasVideo(item);
const validBounds = (b) =>
  b && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(b[key])) && b.width > 0 && b.height > 0;
const point = (e) => ({ x: e.screenX, y: e.screenY });
function cssToDip(record) {
  return {
    x: record.bounds && record.window.innerWidth ? record.bounds.width / record.window.innerWidth : 1,
    y: record.bounds && record.window.innerHeight ? record.bounds.height / record.window.innerHeight : 1,
  };
}
function headerDip(record) {
  return (
    (record.body?.getBoundingClientRect().top || record.bar?.getBoundingClientRect().height || HEADER) *
    cssToDip(record).y
  );
}
function windowGrip(record) {
  const element = record.mode === 'grid' ? record.root?.querySelector('.float-window-grip') : record.tile;
  if (!element || !record.bounds) return null;
  const rect = element.getBoundingClientRect(),
    scale = cssToDip(record);
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: Math.min(record.bounds.width - 1, Math.max(0, Math.round(rect.x * scale.x))),
    y: Math.min(record.bounds.height - 1, Math.max(0, Math.round(rect.y * scale.y))),
    width: Math.max(1, Math.round(rect.width * scale.x)),
    height: Math.max(1, Math.round(rect.height * scale.y)),
  };
}
function initialGridSize(record, area) {
  const scale = cssToDip(record);
  return {
    width: Math.min(area.width, Math.round(AUTO_START.width * scale.x)),
    height: Math.min(area.height, Math.max(MIN_GRID.height, Math.round(AUTO_START.height * scale.y))),
  };
}

function node(doc, tag, cls = '', text) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) callLabel(el, 'text', text);
  return el;
}
function button(doc, label, action, icon, fn) {
  const el = node(doc, 'button', 'float-button');
  el.type = 'button';
  callLabel(el, 'label', label);
  el.dataset.floatAction = action;
  if (icon) {
    const span = node(doc, 'span', 'float-icon');
    span.style.setProperty('--icon', "url('icons/" + icon + ".svg')");
    el.append(span);
  } else callLabel(el, 'text', label);
  if (action === 'close') {
    let pressed = false;
    el.addEventListener('pointerdown', (event) => {
      pressed = event.button === 0;
    });
    for (const type of ['pointercancel', 'pointerleave', 'blur'])
      el.addEventListener(type, () => {
        pressed = false;
      });
    el.onclick = (event) => {
      const deliberate = event.detail === 0 || pressed;
      pressed = false;
      if (deliberate) fn(event);
    };
  } else el.onclick = fn;
  return el;
}
function activeButton(el, value) {
  const active = Boolean(value);
  if (el.getAttribute('aria-pressed') === String(active)) return;
  el.classList.toggle('is-on', active);
  el.setAttribute('aria-pressed', String(active));
}
function reduceMotion(win) {
  return (
    document.documentElement.dataset.reducedMotion === 'true' ||
    win.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
function animateDrop(el) {
  if (!el?.isConnected || reduceMotion(el.ownerDocument.defaultView)) return;
  const turn = [-2.2, 0, 2.2][Math.floor(Math.random() * 3)];
  el.animate(
    [
      { transform: 'scale(.90) rotate(' + turn + 'deg)', opacity: 0.45 },
      { transform: 'scale(1.025) rotate(0)', opacity: 1, offset: 0.72 },
      { transform: 'scale(1)', opacity: 1 },
    ],
    { duration: 255, easing: 'cubic-bezier(.16,.83,.3,1)' }
  );
}

export function createFloatingViewer({
  sources,
  syncFeed,
  isActive,
  notice = () => {},
  onReturn = () => {},
  onToggleMute,
  onToggleCamera,
  onHangup,
  controlsState = () => ({}),
}) {
  const saved = read('floatingCall', {}),
    prefs = { ...DEFAULT_PREFS, ...saved };
  // A legacy unchecked editor option must not disable the viewer permanently.
  delete prefs.enabled;
  prefs.viewerEnabled = saved.viewerEnabled !== false;
  if (!PRESETS.some(([id]) => id === prefs.preset) && prefs.preset !== 'custom') prefs.preset = 'auto';
  prefs.pattern = normalizePattern(prefs.pattern);
  if (prefs.preset === 'custom' && !prefs.pattern) prefs.preset = 'auto';
  const legacyPins =
    Array.isArray(saved.pins) && !saved.anchors
      ? saved.pins.filter((key) => typeof key === 'string').slice(0, 40)
      : [];
  delete prefs.pins;
  prefs.anchors = Object.fromEntries(
    Object.entries(prefs.anchors || {})
      .filter(([, cell]) => VALID_CELL_KEYS.has(cell))
      .slice(0, 40)
  );
  prefs.transparency =
    Number.isInteger(saved.transparency) && saved.transparency >= 0 && saved.transparency <= 100
      ? saved.transparency
      : 0;
  prefs.lockedTiles = Array.isArray(prefs.lockedTiles)
    ? prefs.lockedTiles.filter((key) => typeof key === 'string').slice(0, 40)
    : [];
  prefs.gridLocked = Boolean(prefs.gridLocked);
  prefs.tileBounds =
    prefs.tileBounds && typeof prefs.tileBounds === 'object' && !Array.isArray(prefs.tileBounds)
      ? prefs.tileBounds
      : {};
  const save = () => write('floatingCall', prefs);
  // Hiding affects only this viewer for the current call. A camera and a
  // shared screen have distinct keys even when they belong to the same user.
  const windows = new Map(),
    detached = new Map(),
    hiddenFeeds = new Set();
  let grid = null,
    manual = false,
    dismissed = false,
    callView = true,
    mainVisible = true,
    mainFocused = document.hasFocus(),
    order = [],
    lastRank = 0,
    preferredFeed = null,
    preserveOrder = false,
    drag = null,
    stopping = false,
    stateTimer = null;
  let visibilityRevision = -1,
    lastMinimize = 0,
    auxiliaryFocused = false,
    holdingViewer = false;
  // A palette and its launcher are one presentation. Windows can focus their
  // owner on both expansion and folding, without the user visiting the call.
  let floatingBoardKey = null;
  const interacting = () =>
    Boolean(drag || [...windows.values()].some((record) => record.animating || record.pointerHeld));
  let liveTracks = new Map(),
    previousActivity = new Set(),
    remotePanel = null,
    preferredBoard = null;
  let priorRemoteBrush = null;
  const speechHold = new Map();
  const sourceFor = (key) => sources().find((item) => item.key === key);
  const mediaTrack = (item) => item.stream?.getVideoTracks().find((track) => track.readyState === 'live');
  // An announced share is a tile even before this viewer requests its stream.
  const live = () => sources().filter((item) => remoteShare(item) || hasVideo(item));
  const pinned = (key) => Object.hasOwn(prefs.anchors, key);
  const positionLocked = (record) =>
    record.mode === 'grid' ? prefs.gridLocked : prefs.lockedTiles.includes(record.key);
  const capable = () => typeof window.desktop?.floatingWindow === 'function';
  const native = async (record, action, extra = {}) => {
    if (record.closed || !capable()) return null;
    return window.desktop.floatingWindow({ name: record.name, action, ...extra });
  };
  const warn = (error) => {
    const reason = error?.message?.replace(/^Error invoking remote method 'floating-window': (?:Error: )?/, '');
    notice(reason ? t(reason) : t('Küçük pencere kullanılamadı.'));
  };

  function rememberBounds(record, bounds) {
    if (!validBounds(bounds)) return;
    const stored = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    const grip = windowGrip(record);
    if (grip && (record.mode === 'tile' || !prefs.collapsed)) stored.grip = grip;
    if (record.mode === 'grid') {
      if (prefs.collapsed) prefs.dockBounds = stored;
      else prefs.gridBounds = stored;
    } else if (!record.preview) {
      prefs.tileBounds[record.key] = stored;
      const keys = Object.keys(prefs.tileBounds);
      while (keys.length > 40) delete prefs.tileBounds[keys.shift()];
    }
    save();
  }
  async function getBounds(record) {
    const result = await native(record, 'bounds');
    if (result && validBounds(result)) record.bounds = result;
    return record.bounds;
  }
  async function move(record, bounds, grip = bounds.grip, gesture = {}) {
    if (record.closed) return record.bounds;
    record.pendingBounds = {
      bounds: {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      },
      grip,
      ...gesture,
    };
    if (!record.moving) {
      record.moving = (async () => {
        while (record.pendingBounds && !record.closed) {
          const target = record.pendingBounds;
          record.pendingBounds = null;
          const result = await native(record, 'move', target);
          if (result && validBounds(result)) {
            record.bounds = result;
            if (record.root && !record.animating) {
              if (record.mode === 'grid' && !drag?.state?.key) layout(record);
              scheduleShape(record);
            }
          }
        }
      })()
        .catch(warn)
        .finally(() => {
          record.moving = null;
        });
    }
    await record.moving;
    return record.bounds;
  }
  function shape(record) {
    if (record.key === BRUSHES && record.root && record.bounds && !record.closed) {
      // Windows can reserve a larger native frame even for a fixed-size popup.
      // Clip its hit region as well as its background to the actual launcher.
      if (record.tile) {
        applyShape(record, [{
          x: 0, y: 0,
          width: Math.min(record.bounds.width, BRUSH_SIDE),
          height: Math.min(record.bounds.height, BRUSH_SIDE),
        }], null);
      }
      return;
    }
    if (record.closed || record.mode !== 'grid' || !record.root || !record.bounds) return;
    visualShape(record);
    const rects =
      prefs.collapsed || record.editing || record.animating
        ? []
        : shapeRectangles(
            record.bounds.width,
            record.bounds.height,
            headerDip(record),
            record.visiblePattern
          );
    // Let a menu extend across empty pockets without making the rest of the
    // desktop underneath an irregular layout intercept mouse clicks.
    if (rects.length && record.menu) {
      const rect = record.menu.getBoundingClientRect(),
        scale = cssToDip(record);
      rects.push({
        x: rect.x * scale.x,
        y: rect.y * scale.y,
        width: rect.width * scale.x,
        height: rect.height * scale.y,
      });
    }
    const grip = prefs.collapsed || record.animating ? null : windowGrip(record);
    applyShape(record, rects, grip);
  }
  function applyShape(record, rects, grip) {
    const hash = JSON.stringify([rects, grip, record.window.devicePixelRatio]);
    if (hash === record.shapeHash) return;
    record.shapeHash = hash;
    void native(record, 'shape', { rects, grip }).catch((err) => {
      record.shapeHash = '';
      warn(err);
    });
  }
  function visualShape(record) {
    if (record.mode !== 'grid' || !record.root) return;
    const root = record.root,
      viewport = root.getBoundingClientRect();
    const header = record.body?.getBoundingClientRect().top - viewport.top;
    if (
      record.root.dataset.mode !== 'dock' &&
      record.bar &&
      Number.isFinite(header) &&
      viewport.width > 0 &&
      viewport.height > header
    ) {
      const placement = toolbarRect(
        viewport.width,
        viewport.height,
        header,
        record.editing ? null : record.visiblePattern
      );
      positionToolbar(record, placement);
    }
    const rects =
      prefs.collapsed || record.editing || record.animating || !Number.isFinite(header)
        ? []
        : shapeRectangles(viewport.width, viewport.height, header, record.visiblePattern);
    syncResizeHandles(record, viewport.width, viewport.height, rects);
    const path = shapeClipPath(rects);
    if (record.visualPath === path) return;
    record.visualPath = path;
    root.dataset.shaped = String(Boolean(path));
    root.style.clipPath = path;
  }
  function positionToolbar(record, placement) {
    const bar = record.bar,
      { x, y, width, height } = placement;
    const board = record.board && !record.board.hidden,
      brush = record.brushes && !record.brushes.hidden;
    const extras = Number(Boolean(board)) + Number(Boolean(brush));
    const density =
      width >= 238 + extras * 28
        ? 'wide'
        : width >= 156 + extras * 23
          ? 'compact'
          : width >= 90 + extras * 25
            ? 'menu'
            : width >= 60 + extras * 17
              ? 'small'
              : 'tiny';
    const hash = [x, y, width, height, density, extras].join('/');
    if (record.toolbarHash === hash && record.toolbarNode === bar) return;
    record.toolbarHash = hash;
    record.toolbarNode = bar;
    Object.assign(bar.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
    bar.dataset.toolbarDensity = density;
    bar.dataset.board = String(Boolean(board));
    bar.dataset.brush = String(Boolean(brush));
    const layoutButton = bar.querySelector('[data-float-action=layout]'),
      reduced = !['wide', 'compact'].includes(density);
    if (layoutButton) {
      callLabel(layoutButton, 'label', () => reduced ? t('Küçük Pencere Seçenekleri') : t('Izgara Düzeni'));
      layoutButton.firstElementChild?.style.setProperty(
        '--icon',
        "url('icons/" + (reduced ? 'ellipsis' : 'panels-top-left') + ".svg')"
      );
    }
  }
  function scheduleShape(record) {
    if (record.shapeTimer) return;
    record.shapeTimer = setTimeout(() => {
      record.shapeTimer = null;
      shape(record);
    }, 22);
  }
  async function show(record) {
    if (record.closed || record.visible) return;
    record.visible = true;
    const state = await native(record, 'show').catch((err) => {
      record.visible = false;
      warn(err);
    });
    if (record.closed || !record.visible) return;
    record.nativeVisible = state?.visible === true;
    if (record.key === BRUSHES && grid?.root) {
      updateBoardControls(grid);
      visualShape(grid);
    }
    if (record.mode === 'grid' || record.key === BRUSHES) {
      record.shapeHash = '';
      scheduleShape(record);
      if (record.mode === 'grid') resetBarFade(record);
    }
    syncBrushDock();
  }
  async function hide(record) {
    if (record.closed || !record.visible) return;
    closeFeedMenu(record);
    clearTimeout(record.fadeTimer);
    record.visible = false;
    record.nativeVisible = false;
    syncBrushDock();
    await native(record, 'hide').catch(() => {});
  }
  function dispose(record, expected = true) {
    if (!record || record.closed) return;
    record.closed = true;
    record.expectedClose = expected;
    clearTimeout(record.shapeTimer);
    clearTimeout(record.fadeTimer);
    if (record.mode === 'grid' && grid === record) grid = null;
    if (record.mode === 'tile' && detached.get(record.key) === record) detached.delete(record.key);
    windows.delete(record.name);
    syncBrushDock();
    clearTimeout(record.loadTimer);
    record.readyResolve?.();
    // Close via the window proxy as well; this also handles closing a window
    // before native registration has finished.
    try {
      record.window.close();
    } catch {}
  }
  function forget(record) {
    if (record.closed) return;
    if (record === grid) userCloseGrid(false);
    else dispose(record, false);
    if (!stopping) update();
  }
  function close() {
    remotePanel?.dockViewerBrushes(false);
    remotePanel = null;
    preferredBoard = null;
    priorRemoteBrush = null;
    hiddenFeeds.clear();
    stopping = true;
    floatingBoardKey = null;
    holdingViewer = false;
    manual = false;
    dismissed = false;
    drag = null;
    order = [];
    lastRank = 0;
    preferredFeed = null;
    preserveOrder = false;
    speechHold.clear();
    liveTracks.clear();
    previousActivity.clear();
    for (const record of [...windows.values()]) dispose(record);
    stopping = false;
  }
  // The expanded bar, collapsed dock and native close gesture have the same
  // lifetime. Hiding on focus change or closing one tile is only a layout change.
  function userCloseGrid(expected = true) {
    manual = false;
    dismissed = true;
    floatingBoardKey = null;
    holdingViewer = false;
    if (grid) dispose(grid, expected);
    stopOwnWhiteboard();
  }
  function createRecord(mode, key, options = {}) {
    const name = mode === 'grid' ? GRID : key === BRUSHES ? BRUSH_WINDOW : 'turkcord-float-tile-' + crypto.randomUUID();
    const child = window.open(
      new URL('call-popout.html', location.href).href,
      name,
      key === BRUSHES ? `popup,width=${BRUSH_SIDE},height=${BRUSH_SIDE}` : 'popup,width=740,height=450'
    );
    if (!child) {
      notice(t('Küçük arama penceresi açılamadı.'));
      return null;
    }
    const record = {
      name,
      mode,
      key,
      window: child,
      root: null,
      bounds: null,
      visible: false,
      nativeVisible: false,
      closed: false,
      tiles: new Map(),
      manual: Boolean(options.manual),
      preview: Boolean(options.preview),
      requestedBounds: options.bounds,
      shapeHash: '',
    };
    windows.set(name, record);
    if (mode === 'grid') grid = record;
    else detached.set(key, record);
    let started = false;
    record.ready = new Promise((resolve) => {
      record.readyResolve = resolve;
    });
    const loaded = () => {
      if (started || record.closed) return;
      let root;
      try {
        root = child.document.getElementById('floating-call');
      } catch {
        return;
      }
      if (!root) return;
      started = true;
      clearTimeout(record.loadTimer);
      void (async () => {
        record.root = root;
        record.doc = child.document;
        watchCallLanguage(record.doc);
        installButtonSounds(record.doc);
        followWindowMotion(record.doc);
        root.dataset.mode = mode === 'grid' ? 'grid' : 'tile';
        options.onDocument?.(record.doc);
        if (key !== BRUSHES) setupFeedMenu(record);
        const engage = () => {
          holdingViewer = true;
        };
        record.doc.addEventListener('keydown', engage, true);
        record.doc.addEventListener(
          'pointerdown',
          () => {
            engage();
            record.pointerHeld = true;
          },
          true
        );
        for (const type of ['pointerup', 'pointercancel'])
          record.doc.addEventListener(
            type,
            () => {
              record.pointerHeld = false;
            },
            true
          );
        child.addEventListener('blur', () => {
          record.pointerHeld = false;
        });
        child.addEventListener('beforeunload', () => forget(record), { once: true });
        child.addEventListener('resize', () => {
          if (record.closed) return;
          closeFeedMenu(record);
          layout(record);
          scheduleShape(record);
          if (!record.moving && !record.animating)
            void getBounds(record)
              .then(() => {
                record.shapeHash = '';
                layout(record);
                scheduleShape(record);
              })
              .catch(warn);
        });
        root.addEventListener(
          'pointerdown',
          (e) => {
            const overlay = e.target.closest('.whiteboard-overlay');
            if (!overlay) return;
            record.boardBusy = true;
            // A speaking-order FLIP can be underway when a participant starts
            // drawing. Freeze its current visual transform instead of letting
            // the canvas slide away from the captured pointer.
            const tile = overlay.closest('.floating-tile');
            record.boardAnimations = [
              ...new Set([
                ...(record.boardAnimations || []),
                ...(tile?.getAnimations?.().filter((animation) => animation.playState === 'running') || []),
              ]),
            ];
            for (const animation of record.boardAnimations)
              if (animation.playState === 'running') animation.pause();
          },
          true
        );
        const releaseBoard = () => {
          record.boardBusy = false;
          if (!record.doc.activeElement?.closest('.wb-text-editor')) resumeBoardAnimations(record);
        };
        record.doc.addEventListener('pointerup', releaseBoard, true);
        record.doc.addEventListener('pointercancel', releaseBoard, true);
        record.doc.addEventListener('focusout', (event) => {
          if (event.target.matches?.('.wb-text-editor')) queueMicrotask(releaseBoard);
        });
        child.addEventListener('blur', releaseBoard);
        await getBounds(record);
        if (record.closed) return;
        if (mode === 'grid') {
          if (!prefs.tightGridBounds) {
            if (prefs.preset === 'custom' && prefs.pattern && validBounds(prefs.gridBounds))
              prefs.gridBounds = occupiedBounds(prefs.gridBounds, HEADER * cssToDip(record).y, prefs.pattern);
            prefs.tightGridBounds = true;
            save();
          }
          // Only migrate the old untouched Auto size. Retain the position and
          // leave intentionally resized, locked and custom layouts as saved.
          if (!prefs.autoStartAdjusted && record.bounds?.workArea) {
            const prior = prefs.gridBounds;
            if (
              prefs.preset === 'auto' &&
              !prefs.gridLocked &&
              prior?.width === 620 &&
              prior.height === 390
            ) {
              const { x, y } = prior;
              prefs.gridBounds = { x, y, ...initialGridSize(record, record.bounds.workArea) };
            }
            prefs.autoStartAdjusted = true;
            save();
          }
          const requested = prefs.collapsed ? prefs.dockBounds : prefs.gridBounds;
          if (validBounds(requested)) await move(record, requested);
          else if (record.bounds) {
            const { workArea: area } = record.bounds;
            if (area) {
              const { width, height } =
                prefs.preset === 'auto'
                  ? initialGridSize(record, area)
                  : { width: Math.min(620, area.width), height: Math.min(390, area.height) };
              await move(record, {
                x: area.x + area.width - width - 26,
                y: area.y + area.height - height - 36,
                width,
                height,
              });
            }
          }
          if (prefs.collapsed && record.bounds?.workArea && !validBounds(prefs.dockBounds)) {
            const dock = dockPlacement(record.bounds, record.bounds.workArea);
            prefs.dockEdge = dock.edge;
            await move(record, dock.bounds);
          }
        } else {
          const requested = record.requestedBounds || prefs.tileBounds[key];
          if (validBounds(requested))
            await move(record, requested, requested.grip, { pointer: requested.pointer });
          else if (record.bounds) {
            const area = record.bounds.workArea;
            await move(
              record,
              area
                ? clampBounds({ x: record.bounds.x, y: record.bounds.y, width: 310, height: 205 }, area)
                : { ...record.bounds, width: 310, height: 205 }
            );
          }
          if (record.requestedBounds && record.requestedBounds !== requested)
            await move(record, record.requestedBounds, null, { pointer: record.requestedBounds.pointer });
        }
        layout(record);
        shape(record);
        if (visibleWanted(record)) await show(record);
        if (record.mode === 'tile') animateDrop(record.tile);
      })()
        .catch((error) => {
          warn(error);
          dispose(record);
        })
        .finally(() => record.readyResolve?.());
    };
    child.addEventListener('load', loaded, { once: true });
    let checks = 0;
    function check() {
      loaded();
      if (!started && !record.closed) {
        if (++checks >= 100) {
          notice(t('Küçük pencere yüklenemedi.'));
          dispose(record);
          return;
        }
        record.loadTimer = setTimeout(check, 40);
      }
    }
    check();
    return record;
  }
  function context() {
    return (
      !mainVisible ||
      !mainFocused ||
      auxiliaryFocused ||
      holdingViewer ||
      floatingBoardKey !== null ||
      !callView
    );
  }
  function visibleWanted(record) {
    if (!isActive() || (!prefs.viewerEnabled && !manual) || record.closed) return false;
    if (record.mode === 'grid') return manual || (context() && live().length > 0 && !dismissed);
    if (record.key === BRUSHES)
      return hasBrushTarget() && !sourcePaletteOpen() && (record.manual || record.preview || context());
    return record.manual || record.preview || (context() && Boolean(sourceFor(record.key)));
  }
  function syncVisibility(record) {
    if (!record.root || record.closed) return;
    if (visibleWanted(record)) void show(record);
    else void hide(record);
  }
  function update() {
    if (stopping || !capable()) return;
    if (!isActive() || (!prefs.viewerEnabled && !manual)) {
      if (windows.size) close();
      return;
    }
    if (
      floatingBoardKey !== null &&
      (!whiteboardActive(floatingBoardKey) ||
        (floatingBoardKey !== 'self:screen' && !canDrawOnShare(sourceFor(floatingBoardKey))))
    )
      floatingBoardKey = null;
    const contextual = context();
    // Subscribing and unsubscribing change tracks but do not announce a new
    // share. Keep an explicitly dismissed window closed across both changes.
    const current = new Map(
      live().map((item) => [item.key, remoteShare(item) ? item.key : mediaTrack(item)])
    );
    if (!contextual || [...current].some(([key, track]) => liveTracks.get(key) !== track)) dismissed = false;
    liveTracks = current;
    if ((manual || (contextual && current.size > 0 && !dismissed)) && !grid) createRecord('grid');
    for (const [key, record] of detached) {
      const available = key === BRUSHES ? hasBrushTarget() : sourceFor(key);
      if (!available) {
        dispose(record);
        continue;
      }
      if (record.root) layout(record);
      syncVisibility(record);
    }
    if (grid?.root) {
      if (!drag || drag.record !== grid || !drag.state?.key) layout(grid);
      syncVisibility(grid);
    }
  }
  function open(key) {
    if (!isActive() || !capable()) return;
    if (!prefs.viewerEnabled) {
      notice(t('Kayan pencereyi görüntü seçeneklerinden aktifleştir.'));
      return;
    }
    if (typeof key === 'string' && sourceFor(key)) {
      hiddenFeeds.delete(key);
      if (!pinned(key)) preferredFeed = key;
    }
    manual = true;
    dismissed = false;
    update();
  }
  function detach(key) {
    if (!isActive() || !capable() || !sourceFor(key)) return;
    if (!prefs.viewerEnabled) {
      notice(t('Kayan pencereyi görüntü seçeneklerinden aktifleştir.'));
      return;
    }
    if (pinned(key)) {
      notice(t('Önce görüntünün sabitlemesini kaldır.'));
      return;
    }
    hiddenFeeds.delete(key);
    const previous = detached.get(key);
    if (previous) {
      previous.manual = true;
      previous.preview = false;
      syncVisibility(previous);
      return;
    }
    createRecord('tile', key, { manual: true });
    if (grid?.root) layout(grid);
  }
  // A shortcut controls this presentation only. Leave the automatic opening
  // preference and other participants' layouts untouched.
  function toggleWindow() {
    if (!isActive() || !capable()) return;
    if (grid && (manual || grid.visible || visibleWanted(grid))) {
      userCloseGrid();
      return;
    }
    dismissed = false;
    manual = true;
    update();
  }
  function toggleEnabled() {
    prefs.viewerEnabled = !prefs.viewerEnabled;
    save();
    if (!prefs.viewerEnabled) {
      if (grid?.visible) userCloseGrid();
      close();
    } else {
      dismissed = false;
      update();
    }
    return prefs.viewerEnabled;
  }
  function returnToCall() {
    floatingBoardKey = null;
    holdingViewer = false;
    manual = false;
    dismissed = true;
    if (grid) {
      if (grid.editing) void closeEditor(grid);
      void hide(grid);
    }
    onReturn();
  }
  function setCallView(visible) {
    callView = Boolean(visible);
    update();
  }
  function applyVisibility(state) {
    if (!state || (Number.isFinite(state.revision) && state.revision <= visibilityRevision)) return;
    if (Number.isFinite(state.revision)) visibilityRevision = state.revision;
    // A fresh minimize starts a new presentation, even when the OS never
    // foregrounded the restored main window (for example on a second display).
    const minimizedAgain = Number.isFinite(state.minimizeRevision) && state.minimizeRevision > lastMinimize;
    if (minimizedAgain) lastMinimize = state.minimizeRevision;
    if ((mainVisible || minimizedAgain) && state.visible === false) dismissed = false;
    mainVisible = state.visible !== false;
    const returningFromAuxiliary = auxiliaryFocused && state.focused === true && !state.auxiliaryFocused;
    auxiliaryFocused = state.auxiliaryFocused === true;
    if (returningFromAuxiliary && !interacting()) holdingViewer = false;
    if (typeof state.focused === 'boolean') {
      if (state.focused && !mainFocused && !auxiliaryFocused && !holdingViewer) dismissed = false;
      mainFocused = state.focused;
    }
    if (!mainFocused && !auxiliaryFocused && !interacting()) holdingViewer = false;
    update();
  }
  function resumeMain() {
    if (!holdingViewer && !auxiliaryFocused) return;
    // Once opened from the floating controls, the drawing workspace remains
    // usable over the shared app. Input there can be the very next click after
    // a fold. The Return button, dismissal and board/call end release it.
    holdingViewer = false;
    auxiliaryFocused = false;
    mainFocused = true;
    update();
  }
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, resumeMain, true);
  try {
    if (window.desktop?.onWindowVisibility) {
      window.desktop.onWindowVisibility(applyVisibility);
    } else {
      window.addEventListener('blur', () => {
        mainFocused = false;
        update();
      });
      window.addEventListener('focus', () => {
        mainFocused = true;
        dismissed = false;
        update();
      });
    }
    window.desktop?.onFloatingWindowState?.((state) => {
      const record = windows.get(state.name);
      if (!record || record.closed) return;
      const restored = !record.visible && state.visible && !state.minimized;
      record.nativeVisible = record.visible = Boolean(state.visible && !state.minimized);
      if (validBounds(state.bounds)) {
        record.bounds = state.bounds;
        record.shapeHash = '';
        record.resizeHash = '';
        layout(record);
        scheduleShape(record);
      }
      syncBrushDock();
      if (restored && record.mode === 'grid') {
        record.shapeHash = '';
        scheduleShape(record);
        resetBarFade(record);
      }
      clearTimeout(stateTimer);
      stateTimer = setTimeout(() => {
        stateTimer = null;
        update();
      }, 80);
    });
    void window.desktop
      ?.windowVisibility?.()
      .then(applyVisibility)
      .catch(() => {});
  } catch {}
  window.addEventListener('pagehide', close);

  function updateBoardButton(
    el,
    available = controlsState().canManageBoard !== false &&
      live().some((item) => item.self && item.lane === 'screen')
  ) {
    const active = whiteboardActive();
    if (el.disabled !== !available) el.disabled = !available;
    if (el.getAttribute('aria-pressed') === String(active)) return;
    callLabel(el, 'label', () => active ? t('Beyaz Tahtayı Kapat') : t('Beyaz Tahtayı Aç'));
    activeButton(el, active);
  }
  function boardButton(doc) {
    const el = button(doc, () => t('Beyaz Tahtayı Aç'), 'whiteboard', 'pencil', (event) => {
      event.stopPropagation();
      if (
        controlsState().canManageBoard !== false &&
        live().some((item) => item.self && item.lane === 'screen')
      ) {
        if (!whiteboardActive()) floatingBoardKey = 'self:screen';
        toggleWhiteboard();
      }
    });
    updateBoardButton(el);
    return el;
  }
  function hasBrushTarget() {
    if (whiteboardActive()) return true;
    const key = remotePanel?.key || priorRemoteBrush?.key || preferredBoard;
    return Boolean(key && whiteboardActive(key) && canDrawOnShare(sourceFor(key)));
  }
  function shownBrush(record) {
    return record?.root?.dataset.mode === 'dock' ? record.dockBrush : record?.brushes;
  }
  function sourcePaletteOpen() {
    return whiteboardActive() && sourceBrushesExpanded();
  }
  function overToolbar(pointer) {
    if (!grid?.visible || !grid.bounds || !grid.root || !pointer) return false;
    const bar = prefs.collapsed ? grid.root : grid.bar;
    if (!bar?.isConnected) return false;
    const rect = bar.getBoundingClientRect(),
      scale = cssToDip(grid);
    const x = (pointer.x - grid.bounds.x) / scale.x,
      y = (pointer.y - grid.bounds.y) / scale.y;
    return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
  }
  function showBrushTarget(pointer) {
    if (!grid?.root) return;
    const over = overToolbar(pointer);
    if (over === grid.root.hasAttribute('data-brush-drop')) return;
    grid.root.toggleAttribute('data-brush-drop', over);
    resetBarFade(grid);
  }
  // The drawing session belongs to the share. Moving or closing its launcher
  // never stops drawing or clears strokes, even when the main grid is folded.
  function dockBrush() {
    const pill = detached.get(BRUSHES);
    if (pill) dispose(pill);
    if (grid?.root) {
      layout(grid);
      animateDrop(shownBrush(grid));
    }
  }
  window.addEventListener('whiteboard-brush-drop', ({ detail }) => {
    if (whiteboardActive() && overToolbar(detail)) dockBrush();
  });
  window.addEventListener('whiteboard-brush-close', dockBrush);
  window.addEventListener('whiteboard-brush-fold', ({ detail }) => {
    if (!whiteboardActive() || !grid?.visible || !Number.isFinite(detail?.x) || !Number.isFinite(detail?.y))
      return;
    const bounds = { width: BRUSH_SIDE, height: BRUSH_SIDE, x: detail.x, y: detail.y, pointer: detail };
    const pill = detached.get(BRUSHES);
    if (pill) {
      pill.requestedBounds = bounds;
      void move(pill, bounds, null, { pointer: detail });
      syncVisibility(pill);
    } else createRecord('tile', BRUSHES, { manual, bounds });
    layout(grid);
  });
  function selectRemotePanel() {
    const panels = [];
    if (!whiteboardActive()) {
      const collect = (entry) => {
        if (!canDrawOnShare(entry?.item) || !entry.content.isConnected) return;
        const panel = viewerBrushPanel(entry.content);
        if (panel) panels.push(panel);
      };
      for (const entry of grid?.tiles.values() || []) collect(entry);
      for (const record of detached.values()) if (record.visible) collect(record.entry);
    }
    const key = preferredBoard || remotePanel?.key || priorRemoteBrush?.key;
    const next =
      panels.find((panel) => panel.key === key) ||
      (panels.includes(remotePanel) ? remotePanel : panels[0]) ||
      null;
    if (next !== remotePanel) {
      if (remotePanel?.viewerDock)
        priorRemoteBrush = { key: remotePanel.key, expanded: remotePanel.brushesExpanded };
      remotePanel?.dockViewerBrushes(false);
      remotePanel = next;
    }
    if (
      priorRemoteBrush &&
      (!whiteboardActive(priorRemoteBrush.key) || !canDrawOnShare(sourceFor(priorRemoteBrush.key)))
    )
      priorRemoteBrush = null;
  }
  function reachableBrush(record, chip) {
    if (!record?.visible || !record.nativeVisible || !chip?.isConnected || chip.hidden) return false;
    const r = chip.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      chip.contains(record.doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    );
  }
  function syncBrushDock() {
    if (!whiteboardActive() && !remotePanel) {
      setBrushDockVisible(false);
      return;
    }
    const standalone = detached.get(BRUSHES);
    const available = reachableBrush(grid, shownBrush(grid)) || reachableBrush(standalone, standalone?.tile);
    // The expanded native palette replaces its launcher. The close button
    // still needs to know whether a visible bar can receive it on return.
    setBrushDockVisible(
      whiteboardActive() && (available || (sourcePaletteOpen() && grid?.nativeVisible === true))
    );
    if (!remotePanel) return;
    const viewerDock = available && !whiteboardActive();
    if (remotePanel.viewerDock === viewerDock) return;
    if (remotePanel.viewerDock)
      priorRemoteBrush = { key: remotePanel.key, expanded: remotePanel.brushesExpanded };
    const restore = viewerDock && priorRemoteBrush?.key === remotePanel.key && priorRemoteBrush.expanded;
    remotePanel.dockViewerBrushes(viewerDock);
    if (restore && !remotePanel.brushesExpanded) remotePanel.toggleViewerBrushes();
  }
  function brushExpanded() {
    return whiteboardActive() ? sourcePaletteOpen() : Boolean(remotePanel?.brushesExpanded);
  }
  function refreshBrushButton(el) {
    const expanded = brushExpanded();
    if (el.getAttribute('aria-expanded') === String(expanded)) return;
    callLabel(el, 'label', () => expanded ? t('Fırçaları Küçült') : t('Fırçaları Aç'));
    el.setAttribute('aria-expanded', String(expanded));
    activeButton(el, expanded);
  }
  function brushButton(doc) {
    const el = button(doc, () => t('Fırçaları Aç'), 'brushes', 'palette', async () => {
      const rect = el.getBoundingClientRect(),
        win = doc.defaultView;
      floatingBoardKey = whiteboardActive() ? 'self:screen' : (remotePanel?.key ?? null);
      if (whiteboardActive()) {
        const avoid =
          grid?.visible && grid.bounds
            ? { x: grid.bounds.x, y: grid.bounds.y, width: grid.bounds.width, height: grid.bounds.height }
            : undefined;
        const owner = windows.get(win.name);
        const scale = owner ? cssToDip(owner) : { x: 1, y: 1 };
        toggleSourceBrushes({
          x: win.screenX + rect.left * scale.x,
          y: win.screenY + rect.bottom * scale.y + 4,
          pointer: {
            x: win.screenX + (rect.left + rect.width / 2) * scale.x,
            y: win.screenY + (rect.top + rect.height / 2) * scale.y,
          },
          avoid,
        });
      } else if (grid && prefs.collapsed && grid.root?.contains(remotePanel?.container)) {
        const key = remotePanel.key;
        await expandGrid(grid);
        if (!prefs.collapsed && remotePanel?.key === key && !remotePanel.brushesExpanded)
          remotePanel.toggleViewerBrushes();
      } else remotePanel?.toggleViewerBrushes();
    });
    refreshBrushButton(el);
    return el;
  }
  function updateBoardControls(record) {
    selectRemotePanel();
    const available =
      controlsState().canManageBoard !== false && live().some((item) => item.self && item.lane === 'screen');
    if (record.board) {
      if (record.board.hidden === available) record.board.hidden = !available;
      updateBoardButton(record.board, available);
    }
    const pill = detached.get(BRUSHES);
    const hideBrush =
      !hasBrushTarget() || sourcePaletteOpen() || Boolean(pill?.nativeVisible && !pill.preview);
    for (const chip of [record.brushes, record.dockBrush]) {
      if (!chip) continue;
      if (chip.hidden !== hideBrush) chip.hidden = hideBrush;
      refreshBrushButton(chip);
    }
    syncBrushDock();
  }
  window.addEventListener('whiteboard-state', update);
  window.addEventListener('whiteboard-brushes', () => {
    const pill = detached.get(BRUSHES);
    if (pill) syncVisibility(pill);
    if (grid?.root && whiteboardActive()) {
      updateBoardControls(grid);
      visualShape(grid);
    }
    for (const record of windows.values())
      for (const el of record.root?.querySelectorAll('[data-float-action=brushes]') || [])
        refreshBrushButton(el);
    if (sourceBrushesExpanded() && whiteboardActive() && grid?.visible && !dismissed)
      floatingBoardKey = 'self:screen';
    if (floatingBoardKey === null || dismissed || !isActive()) return;
    // Confirm the actual native destination after a fold. A renderer in a
    // hidden popup can still lay out buttons and report nonempty DOM bounds.
    const launcher = detached.get(BRUSHES) || grid;
    if (!launcher?.root || launcher.closed) return;
    void native(launcher, 'bounds')
      .then((state) => {
        if (!state || launcher.closed || floatingBoardKey === null || !visibleWanted(launcher)) return;
        launcher.nativeVisible = state.visible === true;
        if (!launcher.nativeVisible) {
          launcher.visible = false;
          void show(launcher);
        }
        syncBrushDock();
      })
      .catch(warn);
  });

  function closeFeedMenu(record) {
    if (!record.menu) return;
    record.menu.remove();
    record.menu = null;
    shape(record);
  }
  function hideFeed(key) {
    if (!sourceFor(key)) return;
    hiddenFeeds.add(key);
    speechHold.delete(key);
    const tile = detached.get(key);
    if (tile) {
      dispose(tile);
      // The grid remains a recovery surface even if the last detached
      // stream was the only floating window left on screen.
      if (!grid?.visible) open();
    }
    update();
  }
  function restoreFeed(key) {
    if (!hiddenFeeds.delete(key) || !sourceFor(key)) return;
    if (!pinned(key)) preferredFeed = key;
    if (!grid?.visible) open(key);
    else update();
    // Auto layouts can grow to accommodate a restored feed. Only detach
    // when the resulting grid still has no space outside of pinned cells.
    if (grid?.visible && !pinned(key) && grid.assignment?.every(({ item }) => item && pinned(item.key)))
      detach(key);
  }
  function setupFeedMenu(record) {
    const { root, doc } = record;
    const close = () => closeFeedMenu(record);
    record.window.addEventListener('blur', close);
    doc.addEventListener(
      'pointerdown',
      (event) => {
        if (!record.menu?.contains(event.target)) close();
      },
      true
    );
    root.addEventListener(
      'contextmenu',
      (event) => {
        if (
          record.editing ||
          record.animating ||
          root.dataset.mode === 'dock' ||
          drag ||
          event.target.closest(
            'button:not(.stream-watch),input,textarea,.wb-toolbar,.wb-preset-panel,.wb-text-editor'
          )
        )
          return;
        const key = event.target.closest('.floating-tile')?.dataset.feed;
        const item = key && sourceFor(key);
        const hidden = sources().filter((feed) => hiddenFeeds.has(feed.key));
        if (!item && !hidden.length) return;
        event.preventDefault();
        event.stopPropagation();
        close();
        const menu = node(doc, 'div', 'float-feed-menu');
        menu.setAttribute('role', 'menu');
        callLabel(menu, 'aria-label', () => t('Görüntü seçenekleri'));
        function command(feed, action, label, run) {
          const row = node(doc, 'button', '', label);
          row.type = 'button';
          row.dataset.floatAction = action;
          row.dataset.feed = feed.key;
          row.setAttribute('role', 'menuitem');
          row.onclick = () => {
            close();
            run(feed.key);
          };
          menu.append(row);
        }
        if (remoteShare(item) && typeof item.setWatching === 'function')
          command(
            item,
            item.watching ? 'stop-watching' : 'watch-stream',
            item.watching ? t('Yayını izlemeyi bırak') : t('Yayını izle'),
            (key) => sourceFor(key)?.setWatching?.(!item.watching)
          );
        if (item)
          command(
            item,
            'hide-feed',
            item.lane === 'screen' ? t('Ekran paylaşımını gizle') : t('Kamerayı gizle'),
            hideFeed
          );
        // Also offer restores on occupied tiles. An automatic layout can be
        // completely full after the remaining cameras expand to fill the gap.
        for (const feed of hidden) {
          const label = feed.lane === 'screen' ? feed.name : feed.name + ' · ' + t('Kamera');
          command(feed, 'restore-feed', t("Geri getir · {name}", { name: label }), restoreFeed);
        }
        menu.onkeydown = (e) => {
          if (e.key === 'Escape' || e.key === 'Tab') {
            close();
            return;
          }
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          const items = [...menu.children],
            index = items.indexOf(doc.activeElement);
          items[(index + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length].focus();
        };
        doc.body.append(menu);
        record.menu = menu;
        const { width, height } = menu.getBoundingClientRect();
        menu.style.left = Math.max(2, Math.min(event.clientX, record.window.innerWidth - width - 2)) + 'px';
        menu.style.top = Math.max(2, Math.min(event.clientY, record.window.innerHeight - height - 2)) + 'px';
        shape(record);
        menu.firstElementChild.focus({ preventScroll: true });
      },
      true
    );
  }

  function makeTile(record, item, detachedTile = false) {
    const doc = record.doc,
      tile = node(doc, 'article', 'floating-tile' + (detachedTile ? ' detached-feed' : ''));
    tile.dataset.feed = item.key;
    const content = node(doc, 'div', 'floating-tile-content'),
      head = node(doc, 'div', 'float-tile-controls'),
      label = node(doc, 'span', 'float-tile-name', item.name);
    head.append(label);
    tile.append(content, head);
    const data = { tile, content, head, label, item: null, detached: detachedTile };
    const pin = button(doc, () => t('Görüntüyü Sabitle'), 'tile-pin', 'pin', () => {
      togglePin(data, record);
      layout(record);
    });
    data.pin = pin;
    head.append(pin);
    if (!detachedTile) {
      const pop = button(doc, () => t('Ayrı Pencereye Taşı'), 'detach', 'external-link', () => detach(item.key));
      head.append(pop);
      data.pop = pop;
      setupGridLift(record, item.key, data);
    } else {
      data.pop = button(doc, () => t('Izgaraya Yerleştir'), 'reattach', 'panels-top-left', () => reattach(record));
      head.append(
        data.pop,
        button(doc, () => t('Kapat'), 'close', 'x', () => {
          dispose(record);
          update();
        })
      );
    }
    if (remoteShare(item))
      tile.addEventListener(
        'pointerdown',
        () => {
          if (canDrawOnShare(data.item) && preferredBoard !== item.key && whiteboardActive(item.key)) {
            preferredBoard = item.key;
            if (grid) updateBoardControls(grid);
          }
        },
        true
      );
    refreshTile(data, item);
    return data;
  }
  function refreshTile(entry, item) {
    const media = syncFeed(entry.content, item);
    entry.media = media;
    if (entry.label.textContent !== item.name) entry.label.textContent = item.name;
    entry.tile.classList.toggle('speaking', activeAudioLevel(item.speaking));
    if (media?.tagName === 'VIDEO') maintainPlayback(media, item.lane === 'camera');
    const lane = item.lane || 'camera';
    if (entry.tile.dataset.lane !== lane) entry.tile.dataset.lane = lane;
    const locked = entry.detached ? prefs.lockedTiles.includes(item.key) : pinned(item.key);
    if (entry.tile.dataset.pinned !== String(locked)) {
      entry.tile.dataset.pinned = String(locked);
      activeButton(entry.pin, locked);
      callLabel(entry.pin, 'label', () => locked ? t('Sabitlemeyi Kaldır') : t('Görüntüyü Sabitle'));
      if (entry.pop) entry.pop.disabled = locked;
    }
    entry.item = item;
    decorateWhiteboard(entry.content, item);
  }
  function togglePin(entry, record) {
    const key = entry.item.key;
    if (entry.detached) {
      prefs.lockedTiles = prefs.lockedTiles.includes(key)
        ? prefs.lockedTiles.filter((item) => item !== key)
        : [key, ...prefs.lockedTiles].slice(0, 40);
    } else if (pinned(key)) {
      // Releasing an anchor keeps the displayed sequence until the next
      // genuine activity or membership change.
      retainVisibleOrder(record);
      delete prefs.anchors[key];
      lastRank = Date.now();
    } else {
      const cell = entry.tile.dataset.gridCell;
      if (!cell) return;
      for (const [other, anchor] of Object.entries(prefs.anchors))
        if (anchor === cell && !sourceFor(other)) delete prefs.anchors[other];
      prefs.anchors = Object.fromEntries([[key, cell], ...Object.entries(prefs.anchors)].slice(0, 40));
    }
    save();
  }
  function retainVisibleOrder(record) {
    const byCell = new Map(
      [...record.tiles.values()]
        .filter((entry) => entry.tile.parentNode === record.body)
        .map((entry) => [entry.tile.dataset.gridCell, entry.item.key])
    );
    const current = (record.pattern?.cells || []).map((cell) => byCell.get(cell)).filter(Boolean);
    order = [...current, ...order.filter((key) => !current.includes(key))];
  }
  function patternFor(record, count) {
    if (prefs.preset === 'auto') {
      const size = record.expandedViewport || AUTO_START;
      record.lastAutoPattern = autoPattern(size.width, size.height - HEADER, count, record.lastAutoPattern);
      return record.lastAutoPattern;
    }
    record.lastAutoPattern = null;
    if (prefs.preset === 'custom' && prefs.pattern) return prefs.pattern;
    const [columns, rows] = prefs.preset.split('x').map(Number);
    return rectangle(columns, rows);
  }
  function eligible() {
    const all = manual ? sources() : live();
    return all.filter(
      (item) => !hiddenFeeds.has(item.key) && (!detached.has(item.key) || detached.get(item.key)?.preview)
    );
  }
  function resumeBoardAnimations(record) {
    for (const animation of record.boardAnimations || [])
      if (animation.playState === 'paused') animation.play();
    record.boardAnimations = [];
  }
  function layout(record) {
    if (record.closed || !record.root) return;
    if (record.boardBusy || record.doc.activeElement?.closest('.wb-text-editor')) return;
    resumeBoardAnimations(record);
    if (record.mode === 'tile') {
      if (record.key === BRUSHES) layoutDetachedBrush(record);
      else layoutDetached(record);
      return;
    }
    if (record.animating) return;
    if (!record.body || (!prefs.collapsed && record.root.dataset.mode !== 'grid')) buildGrid(record);
    if (prefs.collapsed) {
      if (record.root.dataset.mode !== 'dock') renderDock(record);
    } else {
      record.expandedViewport = { width: record.window.innerWidth, height: record.window.innerHeight };
    }
    if (record.editing) {
      updateBoardControls(record);
      visualShape(record);
      return;
    }
    const list = eligible();
    const changed = list.length !== order.length || list.some((item) => !order.includes(item.key));
    const now = Date.now();
    const rankedActivity = list.map((item) => {
      const current = Number(item.speaking) || 0,
        last = speechHold.get(item.key);
      if (current >= 0.02) {
        speechHold.set(item.key, { level: current, until: now + 650 });
        return { ...item, speaking: current };
      }
      if (last && last.until > now) return { ...item, speaking: last.level };
      speechHold.delete(item.key);
      return { ...item, speaking: 0 };
    });
    const pattern = patternFor(record, list.length),
      priorPattern = record.pattern;
    if (!order.length) order = rankFeeds(rankedActivity).map((item) => item.key);
    else if (changed)
      order = [
        ...order.filter((key) => list.some((item) => item.key === key)),
        ...list.map((item) => item.key).filter((key) => !order.includes(key)),
      ];
    if (preferredFeed && order.includes(preferredFeed)) {
      order = [preferredFeed, ...order.filter((key) => key !== preferredFeed)];
      preferredFeed = null;
      preserveOrder = true;
    }
    const byKey = new Map(rankedActivity.map((item) => [item.key, item]));
    let ranked = order.map((key) => byKey.get(key)).filter(Boolean);
    if (preserveOrder) {
      preserveOrder = false;
      lastRank = now;
    } else if (!drag && now - lastRank > 850) {
      ranked = promoteHiddenActivity(ranked, pattern, prefs.anchors, previousActivity);
      previousActivity = new Set(
        ranked.filter((item) => activeAudioLevel(item.speaking)).map((item) => item.key)
      );
      order = ranked.map((item) => item.key);
      lastRank = now;
    }
    if (legacyPins.length && ranked.length) {
      const old = legacyPins.splice(0);
      const available = pattern.cells.filter((cell) => !Object.values(prefs.anchors).includes(cell));
      for (const key of old)
        if (ranked.some((item) => item.key === key) && available.length)
          prefs.anchors[key] = available.shift();
      save();
    }
    const assignment = assignCells(ranked, pattern, prefs.anchors);
    const assignmentHash = JSON.stringify(assignment.map(({ cell, item }) => [cell, item?.key]));
    const rearranged =
      record.assignmentHash !== assignmentHash ||
      !priorPattern ||
      priorPattern.columns !== pattern.columns ||
      priorPattern.rows !== pattern.rows;
    // Audio levels refresh five times a second. Avoid rebuilding every cell,
    // resize handle and native clipping region when only a speaker changes.
    const viewport = [
      record.window.innerWidth,
      record.window.innerHeight,
      prefs.collapsed,
      prefs.preset,
    ].join('/');
    if (!changed && !rearranged && ranked.length && record.viewport === viewport) {
      record.assignment = assignment;
      for (const { item } of assignment) if (item) refreshTile(record.tiles.get(item.key), item);
      const board = record.board.hidden,
        brush = record.brushes.hidden;
      updateBoardControls(record);
      if (board !== record.board.hidden || brush !== record.brushes.hidden) visualShape(record);
      return;
    }
    record.viewport = viewport;
    let before = null;
    if (rearranged && !prefs.collapsed && !drag && !record.boardBusy && !reduceMotion(record.window)) {
      before = new Map();
      for (const [key, entry] of record.tiles)
        if (entry.tile.parentNode === record.body) before.set(key, entry.tile.getBoundingClientRect());
    }
    const footprint = occupiedPattern(pattern);
    record.pattern = pattern;
    record.visiblePattern = footprint.pattern;
    record.patternOffset = footprint;
    record.assignmentHash = assignmentHash;
    record.assignment = assignment;
    const body = record.body;
    body.dataset.columns = String(footprint.pattern.columns);
    body.dataset.rows = String(footprint.pattern.rows);
    body.style.setProperty('--float-cols', footprint.pattern.columns);
    body.style.setProperty('--float-rows', footprint.pattern.rows);
    body.dataset.visibleCount = String(assignment.filter(({ item }) => item).length);
    const keep = new Set(),
      cells = new Set();
    for (const { cell, item } of assignment) {
      const [column, row] = cell
        .split(':')
        .map(Number)
        .map((value, index) => value - (index === 0 ? footprint.x : footprint.y));
      if (item) {
        keep.add(item.key);
        let entry = record.tiles.get(item.key);
        if (!entry) {
          entry = makeTile(record, item);
          record.tiles.set(item.key, entry);
          body.append(entry.tile);
          if (!prefs.collapsed) animateDrop(entry.tile);
        } else {
          if (entry.tile.parentNode !== body) {
            body.append(entry.tile);
            if (entry.media?.tagName === 'VIDEO') void entry.media.play().catch(() => {});
          }
          refreshTile(entry, item);
        }
        entry.tile.style.gridColumn = String(column + 1);
        entry.tile.style.gridRow = String(row + 1);
        entry.tile.dataset.gridCell = cell;
      } else if (prefs.preset !== 'auto') {
        cells.add(cell);
        let empty = record.empty.get(cell);
        if (!empty) {
          empty = node(record.doc, 'div', 'float-cell-empty');
          record.empty.set(cell, empty);
          body.append(empty);
        }
        empty.style.gridColumn = String(column + 1);
        empty.style.gridRow = String(row + 1);
      }
    }
    for (const [key, entry] of record.tiles)
      if (!keep.has(key)) {
        entry.tile.remove();
        // A smaller Auto grid may keep this entry for a later resize. Pause
        // its hidden video element while other views continue using the track.
        if (entry.media?.tagName === 'VIDEO' && !entry.media.paused) entry.media.pause();
        if (!list.some((item) => item.key === key)) {
          // Release only this renderer. Tracks also belong to the main call.
          if (entry.media?.tagName === 'VIDEO') entry.media.srcObject = null;
          record.tiles.delete(key);
        }
      }
    for (const [key, empty] of record.empty)
      if (!cells.has(key)) {
        empty.remove();
        record.empty.delete(key);
      }
    if (before) {
      for (const [key, rect] of before) {
        const entry = record.tiles.get(key);
        if (!entry || entry.tile.parentNode !== body) continue;
        entry.reflowAnimation?.cancel();
        const current = entry.tile.getBoundingClientRect(),
          dx = rect.left - current.left,
          dy = rect.top - current.top;
        if (Math.abs(dx) + Math.abs(dy) < 2) continue;
        entry.reflowAnimation = entry.tile.animate(
          [{ transform: 'translate3d(' + dx + 'px,' + dy + 'px,0)' }, { transform: 'translate3d(0,0,0)' }],
          { duration: 225, easing: 'cubic-bezier(.2,.8,.25,1)' }
        );
      }
    }
    if (!ranked.length) {
      let empty = body.querySelector('.float-no-video');
      if (!empty) {
        empty = node(record.doc, 'div', 'float-no-video');
        body.append(empty);
      }
      const hidden = sources().some((item) => hiddenFeeds.has(item.key));
      const message = hidden ? t('Gizlenen görüntüleri geri getirmek için sağ tıkla') : t('Görüntü bekleniyor');
      if (empty.textContent !== message) empty.textContent = message;
    } else body.querySelector('.float-no-video')?.remove();
    updateBoardControls(record);
    visualShape(record);
    scheduleShape(record);
  }
  // Fade the controls only. Keep the grid's video, pointer hit areas and
  // native window alive even at 100%, so hovering can immediately reveal it.
  function resetBarFade(record) {
    clearTimeout(record.fadeTimer);
    if (record.closed || !record.root) return;
    delete record.root.dataset.idle;
    record.root.style.setProperty('--bar-opacity', String(1 - prefs.transparency / 100));
    if (!prefs.transparency || !record.visible || record.editing) return;
    record.fadeTimer = setTimeout(() => {
      if (record.closed || !record.visible || record.editing) return;
      const bar = record.root.dataset.mode === 'dock' ? record.root : record.bar;
      if (
        bar.matches(':hover') ||
        record.pointerHeld ||
        bar.querySelector(':focus-visible') ||
        record.root.hasAttribute('data-brush-drop')
      ) {
        // Hover will schedule a fresh delay on leave. Captured pointers may
        // release outside the bar, so retry once the interaction settles.
        if (!bar.matches(':hover')) resetBarFade(record);
        return;
      }
      record.root.querySelector('.float-opacity-slider:not([hidden]) input')?.blur();
      record.root.dataset.idle = 'true';
    }, BAR_IDLE_MS);
  }
  function addTransparency(record, container) {
    const doc = record.doc;
    const control = button(doc, () => t('Çubuk saydamlığı'), 'transparency', null, () => {
      slider.hidden = false;
      input.value = String(prefs.transparency);
      updateLabel();
      input.focus({ preventScroll: true });
    });
    control.textContent = '◐';
    const slider = node(doc, 'label', 'float-opacity-slider'),
      input = node(doc, 'input'),
      amount = node(doc, 'output');
    input.type = 'range';
    input.min = '0';
    input.max = '100';
    callLabel(input, 'aria-label', () => t('Boştayken çubuk saydamlığı'));
    slider.hidden = true;
    slider.append(input, amount);
    const updateLabel = () => {
      const percentage = () => percentLabel(prefs.transparency / 100);
      callLabel(amount, 'text', percentage);
      callLabel(input, 'aria-valuetext', percentage);
      for (const button of record.root.querySelectorAll('[data-float-action=transparency]')) {
        callLabel(button, 'label', () => t("Çubuk saydamlığı · {percent}", { percent: percentage() }));
      }
    };
    input.oninput = () => {
      prefs.transparency = input.valueAsNumber;
      updateLabel();
      resetBarFade(record);
    };
    input.onchange = save;
    input.onblur = () => {
      slider.hidden = true;
    };
    input.onkeydown = (e) => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        input.blur();
        control.focus();
      }
    };
    container.append(control, slider);
    callLabel(control, 'label', () => t("Çubuk saydamlığı · {percent}", { percent: percentLabel(prefs.transparency / 100) }));
  }
  function watchBar(record, element, mode) {
    const reveal = () => {
      if (record.root.dataset.mode !== mode) return;
      clearTimeout(record.fadeTimer);
      delete record.root.dataset.idle;
    };
    const schedule = () => {
      if (record.root.dataset.mode === mode) resetBarFade(record);
    };
    element.addEventListener('pointerenter', reveal);
    element.addEventListener('pointerleave', schedule);
    element.addEventListener('focusin', reveal);
    element.addEventListener('focusout', schedule);
  }
  function buildGrid(record) {
    const doc = record.doc,
      root = record.root;
    // The dock is another view of this live window. Keep media elements and
    // drawing state connected throughout the animation and while docked.
    record.dockControls?.remove();
    record.dockControls = null;
    record.dockBrush = null;
    record.collapseAnimation?.cancel();
    record.collapseAnimation = null;
    root.dataset.mode = 'grid';
    root.className = 'float-root';
    delete root.dataset.edge;
    delete root.dataset.orientation;
    if (record.frame?.isConnected) {
      updateBoardControls(record);
      refreshWindowLock(record);
      resetBarFade(record);
      return;
    }
    root.replaceChildren();
    record.empty = new Map();
    const bar = node(doc, 'header', 'float-bar'),
      grip = node(doc, 'div', 'float-window-grip'),
      mark = node(doc, 'span', 'float-brand-mark');
    callLabel(grip, 'title', () => t('Pencereyi taşı'));
    grip.append(mark, node(doc, 'span', 'float-window-title', 'Turkcord'));
    bar.append(grip);
    const choose = button(doc, () => t('Izgara Düzeni'), 'layout', 'panels-top-left', () => toggleEditor(record));
    const lock = button(doc, () => t('Konumu Sabitle'), 'grid-lock', 'pin', () => {
      prefs.gridLocked = !prefs.gridLocked;
      save();
      refreshWindowLock(record);
    });
    record.lockButton = lock;
    const back = button(doc, () => t('Aramaya Dön'), 'return', 'monitor', returnToCall);
    const collapse = button(
      doc,
      () => t('Görünümü Küçült'),
      'collapse',
      'chevron-down',
      () => void collapseGrid(record)
    );
    const closeButton = button(doc, () => t('Kapat'), 'close', 'x', () => userCloseGrid());
    record.board = boardButton(doc);
    record.brushes = brushButton(doc);
    bar.append(record.board, record.brushes, choose, lock, back);
    addTransparency(record, bar);
    bar.append(collapse, closeButton);
    watchBar(record, bar, 'grid');
    watchBar(record, root, 'dock');
    setupGridLift(record, BRUSHES, { tile: record.brushes });
    const body = node(doc, 'section', 'floating-grid');
    const wrapper = node(doc, 'section', 'float-grid-frame');
    wrapper.append(body);
    root.append(bar, wrapper);
    record.body = body;
    record.frame = wrapper;
    record.bar = bar;
    record.resizeHandles = new Map();
    record.resizeHash = '';
    setupMoveGrip(grip, record, false);
    refreshWindowLock(record);
  }
  function syncResizeHandles(record, width, height, rects) {
    if (!record.resizeHandles) return;
    const disabled = record.mode === 'grid' && prefs.collapsed;
    const hash = JSON.stringify([width, height, rects, Boolean(disabled)]);
    if (hash === record.resizeHash) return;
    record.resizeHash = hash;
    const counts = new Map(),
      keep = new Set();
    for (const zone of disabled ? [] : floatingResizeZones(width, height, rects)) {
      const { direction, x, y, width, height } = zone;
      const index = counts.get(direction) || 0;
      counts.set(direction, index + 1);
      const key = direction + ':' + index;
      keep.add(key);
      let handle = record.resizeHandles.get(key);
      if (!handle) {
        handle = node(record.doc, 'div', 'float-resize-handle');
        handle.dataset.resizeDirection = direction;
        handle.setAttribute('role', 'separator');
        callLabel(handle, 'aria-label', () => t('Pencereyi yeniden boyutlandır'));
        setupResize(handle, record, record.mode === 'grid' ? MIN_GRID : MIN_TILE, direction);
        record.root.append(handle);
        record.resizeHandles.set(key, handle);
      }
      Object.assign(handle.style, {
        left: x + 'px',
        top: y + 'px',
        width: width + 'px',
        height: height + 'px',
      });
      handle.style.pointerEvents = '';
      handle.hidden = positionLocked(record);
    }
    for (const [key, handle] of record.resizeHandles)
      if (!keep.has(key)) {
        if (handle.classList.contains('is-dragging')) {
          handle.style.pointerEvents = 'none';
          continue;
        }
        handle.remove();
        record.resizeHandles.delete(key);
      }
  }
  function refreshWindowLock(record) {
    const locked = positionLocked(record);
    record.root.dataset.pinned = String(locked);
    for (const handle of record.resizeHandles?.values() || []) handle.hidden = locked;
    if (record.lockButton?.isConnected) {
      activeButton(record.lockButton, locked);
      callLabel(record.lockButton, 'label', () => locked ? t('Konum Sabitlemesini Kaldır') : t('Konumu Sabitle'));
    }
  }
  function layoutDetachedBrush(record) {
    if (record.tile) {
      refreshBrushButton(record.tile);
      return;
    }
    const { root, doc } = record;
    root.replaceChildren();
    root.className = 'float-root float-brush-detached';
    root.dataset.mode = 'brushes';
    record.tile = brushButton(doc);
    root.append(record.tile);
    const dockHint = () => t('Üst çubuğa geri koymak için sürükle veya sağ tıkla.');
    callLabel(record.tile, 'aria-description', dockHint);
    callLabel(record.tile, 'title', dockHint);
    record.tile.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      reattach(record);
    });
    record.tile.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        reattach(record);
      }
    });
    setupMoveGrip(record.tile, record, true);
    syncBrushDock();
  }
  function layoutDetached(record) {
    const item = sourceFor(record.key);
    if (!item) {
      dispose(record);
      return;
    }
    const doc = record.doc;
    if (!record.tile) {
      const root = record.root;
      root.replaceChildren();
      root.dataset.mode = 'tile';
      root.className = 'float-root float-detached-root';
      const entry = makeTile(record, item, true);
      record.entry = entry;
      record.tile = entry.tile;
      const frame = node(doc, 'section', 'float-single-frame');
      frame.append(entry.tile);
      root.append(frame);
      record.resizeHandles = new Map();
      record.resizeHash = '';
      setupMoveGrip(entry.tile, record, true);
    }
    const viewport = record.root.getBoundingClientRect();
    syncResizeHandles(record, viewport.width, viewport.height, []);
    refreshTile(record.entry, item);
    refreshWindowLock(record);
  }
  function reattach(record, event) {
    if (positionLocked(record)) {
      notice(t('Önce görüntünün sabitlemesini kaldır.'));
      return;
    }
    const key = record.key;
    if (key === BRUSHES) {
      if (!grid?.visible) open();
      dockBrush();
      return;
    }
    if (grid?.assignment && !prefs.collapsed) {
      const available = grid.assignment.filter(({ item }) => !item || !pinned(item.key));
      let target;
      if (event && grid.bounds && available.length) {
        const { x, y, width, height } = grid.bounds,
          top = headerDip(grid),
          pattern = grid.visiblePattern,
          offset = grid.patternOffset;
        const distance = ({ cell }) => {
          const [column, row] = cell.split(':').map(Number);
          const cx = x + ((column - offset.x + 0.5) * width) / pattern.columns,
            cy = y + top + ((row - offset.y + 0.5) * (height - top)) / pattern.rows;
          return Math.hypot(event.screenX - cx, event.screenY - cy);
        };
        target = [...available].sort((a, b) => distance(a) - distance(b))[0].cell;
      }
      const next = returnFeedOrder(key, grid.assignment, order, prefs.anchors, target);
      if (!next) {
        notice(
          t('Izgarada boş veya sabitlenmemiş hücre yok. Izgarayı genişlet veya bir görüntünün sabitlemesini kaldır.')
        );
        return;
      }
      order = next;
      preserveOrder = true;
    } else preferredFeed = key;
    record.preview = false;
    if (record.bounds) rememberBounds(record, record.bounds);
    dispose(record);
    if (!grid && isActive()) open();
    if (grid?.root) {
      layout(grid);
      animateDrop(grid.tiles.get(key)?.tile);
    }
  }
  function renderDock(record) {
    if (record.closed) return;
    const { root, doc } = record;
    root.dataset.mode = 'dock';
    root.dataset.edge = prefs.dockEdge || '';
    root.dataset.orientation = ['left', 'right'].includes(prefs.dockEdge) ? 'vertical' : 'horizontal';
    root.className = 'float-root float-dock';
    if (!record.dockControls) {
      const controls = node(doc, 'div', 'float-dock-controls');
      const grip = node(doc, 'div', 'float-window-grip float-dock-grip');
      callLabel(grip, 'title', () => t('Küçük pencereyi taşı'));
      grip.append(node(doc, 'span', 'float-grip-lines'));
      record.dockBrush = brushButton(doc);
      controls.append(grip, record.dockBrush);
      addTransparency(record, controls);
      controls.append(
        button(doc, () => t('Görünümü Genişlet'), 'expand', 'chevron-down', () => void expandGrid(record)),
        button(doc, () => t('Kapat'), 'close', 'x', () => userCloseGrid())
      );
      record.dockControls = controls;
      root.prepend(controls);
      setupMoveGrip(grip, record, false);
      setupGridLift(record, BRUSHES, { tile: record.dockBrush });
    }
    updateBoardControls(record);
    refreshWindowLock(record);
    visualShape(record);
    scheduleShape(record);
    resetBarFade(record);
  }
  async function animateBounds(record, target, expanding) {
    const start = (await getBounds(record)) || target,
      reduced = reduceMotion(record.window);
    const steps = reduced ? 1 : 9,
      keys = ['x', 'y', 'width', 'height'];
    for (let step = 1; step <= steps && !record.closed; step++) {
      const p = step / steps,
        t = expanding ? 1 - Math.pow(1 - p, 3) : Math.pow(p, 2.5);
      const next = Object.fromEntries(keys.map((key) => [key, start[key] + (target[key] - start[key]) * t]));
      await move(record, next);
      if (step < steps) await delay(17);
    }
  }
  async function collapseGrid(record) {
    if (record.animating || record.closed) return;
    record.animating = true;
    try {
      // A compact toolbar exposes its hidden actions in the temporary
      // editor rectangle. Shrinking from there must remember the actual
      // custom grid size, not the enlarged editor dimensions.
      if (record.editing) await closeEditor(record);
      visualShape(record);
      const bounds = await getBounds(record);
      if (!bounds?.workArea) return;
      prefs.gridBounds = {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        grip: windowGrip(record),
      };
      const dock = dockPlacement(bounds, bounds.displayBounds || bounds.workArea);
      prefs.dockEdge = dock.edge;
      prefs.collapsed = true;
      if (record.frame && !reduceMotion(record.window))
        record.collapseAnimation = record.frame.animate(
          [
            { opacity: 1, transform: 'scale(1)' },
            { opacity: 0, transform: 'scale(.88)' },
          ],
          { duration: 170, easing: 'cubic-bezier(.55,.02,.9,.55)', fill: 'forwards' }
        );
      await native(record, 'shape', { rects: [] });
      record.shapeHash = '[]';
      await animateBounds(record, dock.bounds, false);
      if (record.closed) return;
      renderDock(record);
      rememberBounds(record, record.bounds);
    } catch (error) {
      warn(error);
    } finally {
      record.animating = false;
      layout(record);
      scheduleShape(record);
    }
  }
  async function expandGrid(record) {
    if (!prefs.collapsed || record.animating || record.closed) return;
    record.animating = true;
    try {
      const current = await getBounds(record),
        area = current?.displayBounds || current?.workArea;
      if (!current || !area) return;
      const prior = validBounds(prefs.gridBounds)
        ? prefs.gridBounds
        : { ...initialGridSize(record, area), x: current.x, y: current.y };
      let target = { ...prior, width: prior.width, height: prior.height, x: current.x, y: current.y };
      const edge = prefs.dockEdge;
      if (prefs.gridLocked) target = { ...prior };
      else {
        if (edge === 'right') target.x = area.x + area.width - target.width;
        if (edge === 'bottom') target.y = area.y + area.height - target.height;
        if (edge === 'left') target.x = area.x;
        if (edge === 'top') target.y = area.y;
      }
      target = clampBounds(target, area, MIN_GRID.width, MIN_GRID.height);
      await animateBounds(record, target, true);
      if (record.closed) return;
      prefs.collapsed = false;
      buildGrid(record);
      rememberBounds(record, record.bounds);
      if (!reduceMotion(record.window))
        record.frame.animate(
          [
            { opacity: 0, transform: 'scale(.95)' },
            { opacity: 1, transform: 'scale(1)' },
          ],
          { duration: 175, easing: 'cubic-bezier(.18,.75,.3,1)' }
        );
    } catch (error) {
      warn(error);
    } finally {
      record.animating = false;
      layout(record);
      scheduleShape(record);
    }
  }

  // Pointer capture keeps tracking when a cursor crosses the native window's
  // shaped boundary or a detached feed moves to another monitor.
  function observeDrag(handle, record, callbacks) {
    handle.addEventListener('pointerdown', (event) => {
      const control = event.target.closest(
        'button,input,textarea,select,[contenteditable=true],.whiteboard-overlay'
      );
      if (
        event.button !== 0 ||
        (control && !(callbacks.button && control === handle)) ||
        record.animating ||
        drag ||
        record.closed
      )
        return;
      const start = record.bounds;
      if (!start) return;
      const state = callbacks.start(start, event);
      if (!state) return;
      event.preventDefault();
      drag = { record, state };
      // Some Windows child windows lose capture immediately, notably when
      // shown without taking focus. Document listeners still receive movement
      // over adjacent content and the release in that window.
      try {
        handle.setPointerCapture?.(event.pointerId);
      } catch {}
      handle.classList.add('is-dragging');
      const doc = record.doc,
        win = record.window,
        documents = new Set();
      let completed = false,
        lastEvent = event,
        inactivity = null;
      const matches = (e) =>
        e.pointerId === event.pointerId || (event.pointerType === 'mouse' && e.pointerType === 'mouse');
      const armTimeout = () => {
        clearTimeout(inactivity);
        inactivity = setTimeout(() => finish(lastEvent, true), 15000);
      };
      const moveHandler = (e) => {
        if (!matches(e)) return;
        lastEvent = e;
        if (!(e.buttons & 1)) {
          finish(e, false);
          return;
        }
        armTimeout();
        callbacks.move(state, e);
      };
      const finish = (e, canceled) => {
        if (completed || !matches(e)) return;
        completed = true;
        clearTimeout(inactivity);
        // A release can be delivered to a different popup from the press.
        // Consume its derived click across both endpoints, until a fresh press.
        if (state.moved) {
          for (const target of documents) {
            const clear = () => {
              target.removeEventListener('click', consume, true);
              target.removeEventListener('pointerdown', clear, true);
            };
            const consume = (click) => {
              if (click.detail > 0) {
                click.preventDefault();
                click.stopImmediatePropagation();
                clear();
              }
            };
            target.addEventListener('click', consume, true);
            target.addEventListener('pointerdown', clear, true);
            setTimeout(clear, 750);
          }
        }
        for (const target of documents) {
          target.removeEventListener('pointermove', moveHandler, true);
          target.removeEventListener('pointerup', upHandler, true);
          target.removeEventListener('pointercancel', cancelHandler, true);
          target.removeEventListener('pointerout', outHandler, true);
        }
        documents.clear();
        state.watchDocument = null;
        win.removeEventListener('blur', blurHandler);
        handle.removeEventListener('lostpointercapture', lostHandler);
        if (handle.hasPointerCapture?.(event.pointerId)) handle.releasePointerCapture(event.pointerId);
        handle.classList.remove('is-dragging');
        if (record.key === BRUSHES || state.key === BRUSHES) showBrushTarget(null);
        if (drag?.state === state) drag = null;
        if (record.closed && state.preview?.preview) dispose(state.preview);
        if (!record.closed)
          void Promise.resolve(callbacks.end(state, e, canceled))
            .catch(warn)
            .finally(update);
      };
      const upHandler = (e) => finish(e, false),
        cancelHandler = (e) => finish(e, true),
        blurHandler = () => {
          // A lifted tile may move the pointer into its own child window. If the
          // source blurs during that handoff, let the preview receive the release.
          if (!state.preview && !state.lifting && !state.moved) finish(lastEvent, true);
        };
      const outHandler = (e) => {
        if (!e.relatedTarget && e.buttons & 1 && matches(e)) moveHandler(e);
      };
      const lostHandler = (e) => {
        if (e.pointerId !== event.pointerId) return;
        if (e.buttons & 1) moveHandler(e);
        else armTimeout();
      };
      state.watchDocument = (target) => {
        if (completed || !target || documents.has(target)) return;
        documents.add(target);
        target.addEventListener('pointermove', moveHandler, true);
        target.addEventListener('pointerup', upHandler, true);
        target.addEventListener('pointercancel', cancelHandler, true);
        target.addEventListener('pointerout', outHandler, true);
      };
      state.watchDocument(doc);
      if (record.mode === 'tile' && grid?.doc) state.watchDocument(grid.doc);
      handle.addEventListener('lostpointercapture', lostHandler);
      win.addEventListener('blur', blurHandler);
      armTimeout();
    });
  }
  const deltaBounds = (state, event) => ({
    ...state.bounds,
    x: state.bounds.x + event.screenX - state.origin.x,
    y: state.bounds.y + event.screenY - state.origin.y,
  });
  function setupMoveGrip(handle, record, attachable) {
    observeDrag(handle, record, {
      button: record.key === BRUSHES,
      start: (bounds, event) =>
        positionLocked(record)
          ? null
          : {
              bounds,
              origin: point(event),
              moved: false,
              grip: record.mode === 'grid' && prefs.collapsed ? null : windowGrip(record),
            },
      move: (state, event) => {
        if (Math.hypot(event.screenX - state.origin.x, event.screenY - state.origin.y) < 3 && !state.moved)
          return;
        state.moved = true;
        if (record.key === BRUSHES) showBrushTarget(point(event));
        void move(record, deltaBounds(state, event), state.grip, { pointer: point(event) });
      },
      end: async (state, event, canceled) => {
        const distance = Math.hypot(event.screenX - state.origin.x, event.screenY - state.origin.y);
        if (!state.moved && (canceled || distance < 3)) return;
        const result = await move(record, canceled ? state.bounds : deltaBounds(state, event), state.grip, {
          pointer: canceled ? state.origin : point(event),
        });
        if (!result) return;
        if (
          attachable &&
          !canceled &&
          grid?.visible &&
          (!prefs.collapsed || record.key === BRUSHES) &&
          grid.bounds &&
          (record.key === BRUSHES ? overToolbar(point(event)) : mostlyInGrid(result, event, true))
        ) {
          reattach(record, event);
          if (record.closed) return;
        }
        if (record.mode === 'grid' && prefs.collapsed && !canceled && result.workArea) {
          const dx = event.screenX - state.origin.x,
            dy = event.screenY - state.origin.y;
          const preferredEdge =
            Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'top' : 'bottom';
          const dock = dockPlacement(result, result.displayBounds || result.workArea, { preferredEdge });
          prefs.dockEdge = dock.edge;
          await move(record, dock.bounds);
          renderDock(record);
          animateDrop(record.root);
        }
        rememberBounds(record, record.bounds);
      },
    });
  }
  function setupResize(handle, record, minimum, direction) {
    const targetBounds = (state, event) =>
      resizeFloatingBounds(
        state.bounds,
        direction,
        event.screenX - state.origin.x,
        event.screenY - state.origin.y,
        minimum
      );
    observeDrag(handle, record, {
      start: (bounds, event) =>
        positionLocked(record) ? null : { bounds, origin: point(event), grip: windowGrip(record) },
      move: (state, event) => {
        const target = targetBounds(state, event);
        void move(record, target, scaledFloatingGrip(state.grip, state.bounds, target), { userResize: true });
      },
      end: async (state, event, canceled) => {
        const target = canceled ? state.bounds : targetBounds(state, event);
        await move(record, target, scaledFloatingGrip(state.grip, state.bounds, target), {
          userResize: true,
        });
        record.resizeHash = '';
        layout(record);
        rememberBounds(record, record.bounds);
        scheduleShape(record);
      },
    });
  }
  function mostlyInGrid(tile, event, fitSmaller = false) {
    if (!grid?.bounds) return false;
    const b = grid.bounds,
      shape = prefs.collapsed ? [] : shapeRectangles(b.width, b.height, headerDip(grid), grid.visiblePattern);
    return mostlyInShape(tile, b, shape, 0.55, { point: event ? point(event) : null, fitSmaller });
  }
  function setupGridLift(record, key, entry) {
    const handle = entry.tile;
    observeDrag(handle, record, {
      button: key === BRUSHES,
      start: (bounds, event) => {
        if (pinned(key) || (key === BRUSHES && brushExpanded() && !prefs.collapsed)) return null;
        const rect = handle.getBoundingClientRect();
        return {
          bounds,
          origin: point(event),
          key,
          entry,
          preview: null,
          moved: false,
          offsetX: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
          offsetY: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
        };
      },
      move: (state, event) => gridTileDrag(record, state, event),
      end: (state, event, canceled) => finishGridTileDrag(record, state, event, canceled),
    });
  }
  function gridTileDrag(record, state, event) {
    const distance = Math.hypot(event.screenX - state.origin.x, event.screenY - state.origin.y);
    if (distance < 6 && !state.moved) return;
    state.moved = true;
    if (state.key === BRUSHES) showBrushTarget(point(event));
    state.entry.tile.classList.add('float-drag-ghost');
    if (!state.preview) {
      const rect = state.entry.tile.getBoundingClientRect(),
        scale = cssToDip(record);
      const brush = state.key === BRUSHES;
      const width = brush
        ? BRUSH_SIDE
        : Math.max(MIN_TILE.width, Math.round(rect.width * scale.x + 12));
      const height = brush
        ? BRUSH_SIDE
        : Math.max(MIN_TILE.height, Math.round(rect.height * scale.y + 12));
      state.lifting = true;
      state.preview = createRecord('tile', state.key, {
        manual,
        preview: true,
        bounds: {
          pointer: point(event),
          x: event.screenX - width * state.offsetX,
          y: event.screenY - height * state.offsetY,
          width,
          height,
        },
        onDocument: (doc) => state.watchDocument?.(doc),
      });
      state.lifting = false;
    }
    if (state.preview) {
      const p = state.preview,
        prior = p.bounds || p.requestedBounds;
      const target = {
        ...prior,
        pointer: point(event),
        x: event.screenX - prior.width * state.offsetX,
        y: event.screenY - prior.height * state.offsetY,
      };
      p.requestedBounds = target;
      if (p.root) void move(p, target, null, { pointer: target.pointer });
    }
  }
  async function finishGridTileDrag(record, state, event, canceled) {
    if (!state.moved && !canceled) gridTileDrag(record, state, event);
    state.entry.tile.classList.remove('float-drag-ghost');
    if (!state.moved) return;
    const preview = state.preview;
    if (preview) {
      if (preview.ready) await preview.ready;
      if (record.closed) {
        if (preview.preview) dispose(preview);
        return;
      }
      if (preview.closed) return;
      const prior = preview.bounds || preview.requestedBounds;
      const target = {
        ...prior,
        x: event.screenX - prior.width * state.offsetX,
        y: event.screenY - prior.height * state.offsetY,
      };
      await move(preview, target, null, { pointer: point(event) });
      const dropped =
        state.key === BRUSHES ? overToolbar(point(event)) : mostlyInGrid(preview.bounds || target, event);
      if (canceled || dropped) {
        dispose(preview);
        if (!canceled && state.key !== BRUSHES) reorderAt(record, state.key, event);
      } else {
        preview.preview = false;
        preview.manual = manual;
        rememberBounds(preview, preview.bounds);
        animateDrop(preview.tile);
      }
    } else if (!canceled && state.key !== BRUSHES) reorderAt(record, state.key, event);
    layout(record);
    if (!preview || preview.closed)
      animateDrop(state.key === BRUSHES ? shownBrush(record) : record.tiles.get(state.key)?.tile);
  }
  function reorderAt(record, key, event) {
    const scale = cssToDip(record),
      x = (event.screenX - record.bounds.x) / scale.x,
      y = (event.screenY - record.bounds.y) / scale.y;
    const target = record.doc.elementFromPoint(x, y)?.closest('.floating-tile[data-feed]')?.dataset.feed;
    if (target && target !== key && !pinned(target) && !pinned(key)) {
      retainVisibleOrder(record);
      const one = order.indexOf(key),
        two = order.indexOf(target);
      if (one >= 0 && two >= 0) {
        [order[one], order[two]] = [order[two], order[one]];
        lastRank = Date.now();
      }
    }
  }

  function toggleEditor(record) {
    if (record.editing) {
      closeEditor(record);
      return;
    }
    record.editing = true;
    record.root.dataset.editing = 'true';
    resetBarFade(record);
    visualShape(record);
    void native(record, 'shape', { rects: [] }).catch(warn);
    record.shapeHash = '[]';
    const doc = record.doc,
      panel = node(doc, 'section', 'float-layout-panel');
    callLabel(panel, 'aria-label', () => t('Izgara düzeni'));
    record.editor = panel;
    record.root.append(panel);
    const title = node(doc, 'header', 'float-layout-title');
    title.append(
      node(doc, 'strong', '', () => t('Izgara Düzeni')),
      button(doc, () => t('Düzeni Kapat'), 'close-layout', 'x', () => closeEditor(record))
    );
    panel.append(title);
    const presetRow = node(doc, 'div', 'float-layout-presets');
    panel.append(presetRow);
    for (const [id, title] of PRESETS) {
      const b = node(doc, 'button', 'float-preset', () => id === 'auto' ? t('Otomatik') : title);
      b.type = 'button';
      b.dataset.layoutPreset = id;
      if (id === 'auto') callLabel(b, 'title', () => t('Görüntü sayısını pencerenin boyutuna göre ayarla'));
      b.classList.toggle('selected', prefs.preset === id);
      b.onclick = () => {
        prefs.preset = id;
        save();
        closeEditor(record);
      };
      presetRow.append(b);
    }
    showPatternEditor(record, panel);
    const hidden = eligible().filter((item) => record.tiles.get(item.key)?.tile.parentNode !== record.body);
    if (hidden.length) {
      const selected = node(doc, 'select', 'float-overflow-select');
      const placeholder = node(doc, 'option', '', () => t('Gösterilecek görüntüyü seç'));
      placeholder.value = '';
      selected.append(placeholder);
      for (const item of hidden) {
        const option = node(doc, 'option', '', () => item.name + (item.lane === 'screen' ? ' · ' + t('Ekran') : ''));
        option.value = item.key;
        selected.append(option);
      }
      selected.onchange = () => {
        if (!selected.value) return;
        if (pinned(selected.value)) {
          notice(t('Bu görüntü başka bir hücreye sabitlenmiş. Izgarayı genişlet.'));
          return;
        }
        preferredFeed = selected.value;
        closeEditor(record);
      };
      panel.append(selected);
    }
    const state = controlsState(),
      tools = node(doc, 'footer', 'float-call-tools');
    if (onToggleMute) {
      const mute = button(
        doc,
        () => state.muted ? t('Susturmayı Kaldır') : t('Sustur'),
        'mute',
        state.muted ? 'mic-off' : 'mic',
        () => {
          onToggleMute();
          closeEditor(record);
        }
      );
      activeButton(mute, state.muted);
      tools.append(mute);
    }
    if (onToggleCamera) {
      const camera = button(
        doc,
        () => state.camera ? t('Kamerayı Kapat') : t('Kamerayı Aç'),
        'camera',
        state.camera ? 'video' : 'video-off',
        () => {
          onToggleCamera();
          closeEditor(record);
        }
      );
      activeButton(camera, state.camera);
      tools.append(camera);
    }

    if (onHangup) tools.append(button(doc, () => t('Bağlantıyı Kes'), 'hangup', 'phone-off', () => onHangup()));
    if (tools.children.length) panel.append(tools);
  }
  function closeEditor(record) {
    if (!record.editing) return;
    record.editing = false;
    record.root.dataset.editing = 'false';
    record.editor?.remove();
    record.editor = null;
    record.shapeHash = '';
    layout(record);
    rememberBounds(record, record.bounds);
    scheduleShape(record);
    resetBarFade(record);
  }
  function showPatternEditor(record, panel) {
    const doc = record.doc,
      editor = node(doc, 'section', 'float-pattern-editor');
    const canvas = node(doc, 'div', 'float-pattern-grid'),
      summary = node(doc, 'span', 'float-pattern-summary');
    callLabel(canvas, 'aria-label', () => t('Özel şekil'));
    canvas.setAttribute('role', 'group');
    // Keep saved anchors in editor coordinates. Only the occupied footprint
    // participates in sizing the actual window, even after reopening a layout.
    const { columns, rows, cells } = CUSTOM_GRID;
    let selected = new Set(prefs.pattern?.cells),
      painting = null,
      lastCell = '';
    const apply = node(doc, 'button', 'float-preset float-apply', () => t('Uygula'));
    apply.type = 'button';
    apply.dataset.floatAction = 'apply-layout';
    const clear = node(doc, 'button', 'float-preset', () => t('Temizle'));
    clear.type = 'button';
    clear.dataset.floatAction = 'clear-layout';
    clear.onclick = () => {
      selected.clear();
      paint();
    };
    const all = node(doc, 'button', 'float-preset', () => t('Tümü'));
    all.type = 'button';
    all.onclick = () => {
      selected = new Set(cells);
      paint();
    };
    apply.onclick = () => {
      const pattern = normalizePattern({ columns, rows, cells: [...selected] });
      if (!pattern) return;
      prefs.preset = 'custom';
      prefs.pattern = pattern;
      save();
      lastRank = 0;
      closeEditor(record);
    };
    function paint() {
      for (const cell of canvas.children) {
        const on = selected.has(cell.dataset.gridCell);
        cell.dataset.selected = String(on);
        cell.setAttribute('aria-pressed', String(on));
      }
      apply.disabled = !selected.size;
      if (!selected.size) {
        callLabel(summary, 'text', () => t('Hücreleri seç veya sürükle'));
        return;
      }
      const { pattern } = occupiedPattern({ cells: [...selected] });
      callLabel(summary, 'text', () => t("{cols} × {rows} · {count} hücre", { cols: pattern.columns, rows: pattern.rows, count: selected.size }));
    }
    function select(key, active) {
      if (active === selected.has(key)) return;
      if (active) selected.add(key);
      else selected.delete(key);
      paint();
    }
    canvas.style.setProperty('--pattern-cols', columns);
    for (const key of cells) {
      const cell = node(doc, 'button', 'float-pattern-cell');
      cell.type = 'button';
      cell.dataset.gridCell = key;
      const [x, y] = key.split(':').map(Number);
      callLabel(cell, 'aria-label', () => t("{col}. sütun, {row}. satır", { col: x + 1, row: y + 1 }));
      canvas.append(cell);
      // Keyboard and assistive clicks don't send the pointer-drag sequence.
      cell.onclick = (event) => {
        if (event.detail === 0) select(key, !selected.has(key));
      };
    }
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !e.target.dataset.gridCell) return;
      e.preventDefault();
      painting = !selected.has(e.target.dataset.gridCell);
      lastCell = e.target.dataset.gridCell;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {}
      select(lastCell, painting);
      doc.addEventListener('pointermove', paintMove, true);
      doc.addEventListener('pointerup', stop, true);
      doc.addEventListener('pointercancel', stop, true);
      record.window.addEventListener('blur', stop);
    });
    function paintMove(e) {
      if (painting === null) return;
      if (!(e.buttons & 1)) {
        stop();
        return;
      }
      const cell = doc.elementFromPoint(e.clientX, e.clientY);
      const key = canvas.contains(cell) ? cell.dataset.gridCell : null;
      if (key && key !== lastCell) {
        lastCell = key;
        select(key, painting);
      }
    }
    function stop() {
      painting = null;
      lastCell = '';
      doc.removeEventListener('pointermove', paintMove, true);
      doc.removeEventListener('pointerup', stop, true);
      doc.removeEventListener('pointercancel', stop, true);
      record.window.removeEventListener('blur', stop);
    }
    const footer = node(doc, 'footer', 'float-pattern-actions');
    footer.append(node(doc, 'strong', '', () => t('Özel Şekil')), summary, clear, all, apply);
    editor.append(canvas, footer);
    panel.append(editor);
    paint();
  }

  function refreshSharePreview() {
    const item = sourceFor('self:screen');
    if (!item) return;
    for (const record of windows.values()) {
      const entry = record.mode === 'tile' ? record.entry : record.tiles.get(item.key);
      if (entry?.item.key === item.key && entry.content.isConnected) refreshTile(entry, item);
    }
  }
  return {
    update,
    open,
    detach,
    close,
    toggleEnabled,
    toggleWindow,
    enabled: () => prefs.viewerEnabled,
    setCallView,
    refreshSharePreview,
  };
}
