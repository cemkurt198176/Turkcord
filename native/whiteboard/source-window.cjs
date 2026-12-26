const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

const CANVAS = 'turkcord-board-canvas',
  TOOLS = 'turkcord-board-switch';
const names = new Set([CANVAS, TOOLS]);
const hwnd = (win) => win.getNativeWindowHandle().readBigUInt64LE().toString();
const sameRect = (a, b) => a && b && ['x', 'y', 'width', 'height'].every((k) => a[k] === b[k]);

function validRegions(value, max) {
  return (
    value &&
    [value.width, value.height].every((n) => Number.isFinite(n) && n > 0) &&
    Array.isArray(value.rects) &&
    value.rects.length <= max &&
    value.rects.every(
      (r) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0
    )
  );
}
function displayRegions(layout, bounds) {
  if (!layout) return [];
  const sx = bounds.width / layout.width,
    sy = bounds.height / layout.height;
  return layout.rects
    .map((r) => {
      const x = Math.max(0, Math.floor(r.x * sx)),
        y = Math.max(0, Math.floor(r.y * sy));
      const right = Math.min(bounds.width, Math.ceil((r.x + r.width) * sx)),
        bottom = Math.min(bounds.height, Math.ceil((r.y + r.height) * sy));
      return { x, y, width: right - x, height: bottom - y };
    })
    .filter((r) => r.width > 0 && r.height > 0);
}
const emptyRegion = { x: 0, y: 0, width: 1, height: 1 };

function desktopPoint(point) {
  if (!point || ![point.x, point.y].every((n) => Number.isFinite(n) && Math.abs(n) < 100000)) return null;
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

function paletteStart(anchor, width, height, area, avoid) {
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const inside = ({ x, y }) => ({
    x: clamp(x, area.x, area.x + area.width - width),
    y: clamp(y, area.y, area.y + area.height - height),
  });
  const first = inside(anchor);
  if (!avoid) return first;
  const overlap = (p) =>
    Math.max(0, Math.min(avoid.x + avoid.width, p.x + width) - Math.max(avoid.x, p.x)) *
    Math.max(0, Math.min(avoid.y + avoid.height, p.y + height) - Math.max(avoid.y, p.y));
  if (!overlap(first)) return first;
  const candidates = [
    { x: anchor.x, y: avoid.y - height - 4 },
    { x: anchor.x, y: avoid.y + avoid.height + 4 },
    { x: avoid.x - width - 4, y: anchor.y },
    { x: avoid.x + avoid.width + 4, y: anchor.y },
  ].map(inside);
  const distance = (p) => Math.hypot(p.x - anchor.x, p.y - anchor.y);
  return [first, ...candidates].sort((a, b) => overlap(a) - overlap(b) || distance(a) - distance(b))[0];
}

class SourceWindows {
  constructor(
    screen,
    { privacy = () => false, onInkInVideo = () => {}, createFilter, onFilterEnd = () => {} } = {}
  ) {
    this.screen = screen;
    this.privacy = privacy;
    this.onInkInVideo = onInkInVideo;
    this.createFilter = createFilter;
    this.onFilterEnd = onFilterEnd;
    this.extraTools = new Set();
    this.floatWindows = new Set();
    this.windows = new Map();
    this.updateDisplay = () => {
      // The logical rectangles can stay the same while the pixel regions change.
      this.lastShape = this.lastInk = '';
      this.alignDisplay();
    };
    for (const name of ['display-added', 'display-removed', 'display-metrics-changed'])
      screen.on(name, this.updateDisplay);
  }
  reset() {
    clearImmediate(this.stackTask);
    this.stackTask = null;
    if (this.filter) this.endFilter(this.source.token);
    this.publishInk(false);
    this.source = null;
    this.windowPixels = null;
    this.bounds = null;
    this.lastBounds = null;
    this.floatAnchor = null;
    this.floatLauncher = null;
    this.floatDisplayId = null;
    this.floatAvoid = null;
    this.floatPosition = null;
    this.toolsParented = false;
    this.ready = false;
    this.draw = false;
    this.controls = null;
    this.ink = null;
    this.lastInk = '';
    this.lastShape = '';
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.stdin.end();
      worker.kill();
    }
    const children = [...this.windows.values()];
    this.windows.clear();
    for (const child of children) if (!child.isDestroyed()) child.destroy();
    this.refreshToolPrivacy();
  }
  prepare(source) {
    this.reset();
    if (!source) return false;
    if (source.id.startsWith('screen:') && !source.displayId) {
      const displays = this.screen.getAllDisplays();
      if (displays.length !== 1) return false;
      source = { ...source, displayId: String(displays[0].id) };
    }
    if (!/^window:\d+:\d+$/.test(source.id) && !source.id.startsWith('screen:')) return false;
    this.source = source;
    this.refreshToolPrivacy();
    return true;
  }
  canOpen(name) {
    return Boolean(this.source && names.has(name) && !this.windows.has(name));
  }
  owns(win) {
    return [...this.windows.values()].includes(win);
  }
  privateTools(win) {
    if (!this.source?.id.startsWith('screen:')) return false;
    return (win === this.windows.get(TOOLS) || this.extraTools.has(win)) && !this.filter?.included?.has(win);
  }
  refreshToolPrivacy() {
    for (const win of [this.windows.get(TOOLS), ...this.extraTools]) {
      if (win && !win.isDestroyed())
        win.setContentProtection(Boolean(this.privacy() || this.privateTools(win)));
    }
  }
  keepControlsOnTop(win) {
    if (process.platform !== 'win32' || !win.hookWindowMessage) return;
    let pending = null;
    const repair = () => {
      pending = null;
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || win.isAlwaysOnTop()) return;
      win.setAlwaysOnTop(true, 'screen-saver');
      this.queueInkStack();
    };
    const check = () => {
      if (!pending) pending = setImmediate(repair);
    };
    // A non-activating show or a focus transfer while folding can change the
    // Win32 z-order without hiding the window or notifying the renderer.
    win.setAlwaysOnTop(true, 'screen-saver');
    win.hookWindowMessage(0x0047, check); // WM_WINDOWPOSCHANGED
    win.on('show', check);
    win.on('restore', check);
    win.once('closed', () => clearImmediate(pending));
  }
  addFloatWindow(win) {
    this.keepControlsOnTop(win);
    this.floatWindows.add(win);
    this.syncAnchorWindows();
    for (const event of ['show', 'restore']) win.on(event, () => this.queueInkStack());
    win.once('closed', () => {
      this.floatWindows.delete(win);
      this.syncAnchorWindows();
    });
  }
  queueInkStack() {
    const canvas = this.windows.get(CANVAS);
    if (!this.draw || !this.bounds || !canvas || this.raising || this.stackTask) return;
    this.stackTask = setImmediate(() => {
      this.stackTask = null;
      if (canvas === this.windows.get(CANVAS) && this.draw && this.bounds) this.raiseControls();
    });
  }
  raiseControls() {
    const ink = this.windows.get(CANVAS),
      tools = this.windows.get(TOOLS);
    if (this.raising || !ink || ink.isDestroyed() || !ink.isVisible()) return;
    this.raising = true;
    try {
      // Windows can raise an already-visible ink HWND when the pen activates it.
      // Keep input on the canvas in grid cutouts; no holes are cut in the ink.
      const bounds = ink.getBounds();
      for (const win of this.floatWindows) {
        if (win.isDestroyed() || !win.isVisible() || win.isMinimized()) continue;
        const b = win.getBounds();
        if (
          b.x < bounds.x + bounds.width &&
          b.x + b.width > bounds.x &&
          b.y < bounds.y + bounds.height &&
          b.y + b.height > bounds.y
        )
          win.moveTop();
      }
      if (tools && !tools.isDestroyed() && tools.isVisible()) tools.moveTop?.();
    } finally {
      this.raising = false;
    }
  }
  syncAnchorWindows() {
    if (!this.worker?.stdin.writable) return;
    const ids = [...this.floatWindows].filter((win) => !win.isDestroyed()).map(hwnd);
    this.worker.stdin.write(ids.join(' ') + '\n');
  }
  addToolWindow(win) {
    this.extraTools.add(win);
    win.once('closed', () => {
      this.extraTools.delete(win);
      this.filter?.included.delete(win);
      this.updateFilterWindows();
    });
    this.refreshToolPrivacy();
    this.updateFilterWindows();
  }
  updateFilterWindows() {
    const filter = this.filter;
    if (!filter?.committed) return;
    filter.updates = filter.updates
      .then(async () => {
        if (filter !== this.filter) return;
        const windows = [this.windows.get(TOOLS), ...this.extraTools].filter((w) => w && !w.isDestroyed());
        await filter.transport.setExcluded(windows);
        if (filter !== this.filter) return;
        filter.included = new Set(windows);
        this.refreshToolPrivacy();
      })
      .catch(() => {
        if (filter === this.filter) this.endFilter(filter.token);
      });
  }
  async startFilter(token, { fps } = {}) {
    if (
      !this.ready ||
      this.source?.token !== token ||
      !this.source.id.startsWith('screen:') ||
      !this.bounds ||
      !this.createFilter ||
      this.filter
    )
      return false;
    const tools = this.windows.get(TOOLS);
    if (!tools || tools.isDestroyed()) return false;
    const windows = [tools, ...this.extraTools].filter((w) => !w.isDestroyed());
    const display = this.screen.getAllDisplays().find((d) => String(d.id) === this.source.displayId);
    if (!display) return false;
    const box = display.bounds,
      point = this.screen.dipToScreenPoint({
        x: box.x + Math.floor(box.width / 2),
        y: box.y + Math.floor(box.height / 2),
      });
    const filter = {
      token,
      windows,
      displayBounds: { ...box },
      scaleFactor: display.scaleFactor,
      rotation: display.rotation,
      included: new Set(),
      committed: false,
      updates: Promise.resolve(),
    };
    this.filter = filter;
    try {
      filter.transport = this.createFilter({
        token,
        screenPoint: point,
        fps: Math.min(120, Math.max(1, Math.round(Number(fps) || 30))),
        exclude: windows,
        onFailure: () => {
          if (filter === this.filter) this.endFilter(token);
        },
      });
      if (filter !== this.filter) {
        filter.transport.close();
        return false;
      }
      await filter.transport.ready;
      if (filter !== this.filter) return false;
      filter.ready = true;
      return true;
    } catch {
      if (filter === this.filter) this.endFilter(token);
      return false;
    }
  }
  commitFilter(token) {
    const filter = this.filter;
    if (!filter?.ready || filter.token !== token) return false;
    filter.committed = true;
    filter.included = new Set(filter.windows.filter((w) => !w.isDestroyed()));
    this.refreshToolPrivacy();
    if (
      this.extraTools.size + 1 !== filter.included.size ||
      [...this.extraTools].some((w) => !filter.included.has(w))
    )
      this.updateFilterWindows();
    return true;
  }
  endFilter(token) {
    const filter = this.filter;
    if (!filter || filter.token !== token) return;
    // Reinstate capture protection before the renderer may publish the regular display again.
    this.filter = null;
    this.refreshToolPrivacy();
    filter.transport?.close();
    this.onFilterEnd(token);
  }
  publishInk(visible) {
    const baked = Boolean(visible && this.source?.id.startsWith('screen:') && !this.privacy());
    if (baked !== Boolean(this.baked)) {
      this.baked = baked;
      this.onInkInVideo(this.source?.token, baked);
    }
  }
  options() {
    return {
      frame: false,
      transparent: true,
      thickFrame: false,
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      roundedCorners: false,
      width: 180,
      height: 44,
      backgroundColor: '#00000000',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: undefined,
        zoomFactor: 1,
        backgroundThrottling: false,
      },
    };
  }
  attach(name, win) {
    this.windows.set(name, win);
    win.removeMenu();
    win.setContentProtection(Boolean(this.privacy() || this.privateTools(win)));
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.on('content-bounds-updated', (event) => event.preventDefault());
    win.once('closed', () => {
      if (this.windows.get(name) === win) this.reset();
    });
    if (name === CANVAS) {
      win.setIgnoreMouseEvents(true);
      win.on('focus', () => this.queueInkStack());
      // WM_WINDOWPOSCHANGED also covers a z-order change without a focus
      // transition. Defer repositioning siblings until Windows finishes it.
      win.hookWindowMessage?.(0x0047, () => this.queueInkStack());
    }
    if (name === TOOLS) {
      this.keepControlsOnTop(win);
      for (const event of ['hide', 'show', 'restore']) win.on(event, () => this.queueInkStack());
    }
    if (name === TOOLS) win.setShape([{ x: 0, y: 0, width: 1, height: 1 }]);
    if (this.windows.size === 2) {
      this.windows.get(TOOLS).setParentWindow(this.windows.get(CANVAS));
      this.toolsParented = true;
    }
  }
  start(token) {
    if (this.ready || !this.source || this.source.token !== token || this.windows.size !== 2) return false;
    this.ready = true;
    if (this.source.id.startsWith('screen:')) this.alignDisplay();
    else {
      const id = this.source.id.split(':')[1];
      const worker = spawn(
        path.join(__dirname, 'WindowAnchor.exe'),
        [id, hwnd(this.windows.get(CANVAS)), hwnd(this.windows.get(TOOLS))],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
      );
      this.worker = worker;
      const ended = () => {
        if (this.worker === worker) this.reset();
      };
      worker.on('error', ended);
      worker.once('exit', ended);
      worker.stdin.on('error', () => {});
      this.syncAnchorWindows();
      createInterface({ input: worker.stdout }).on('line', (line) => {
        if (this.worker !== worker) return;
        this.windowPixels = null;
        if (/^-?\d+ -?\d+ \d+ \d+$/.test(line)) {
          const [x, y, width, height] = line.split(' ').map(Number);
          this.windowPixels = { x, y, width, height };
        }
        this.alignDisplay();
      });
    }
    return true;
  }
  alignDisplay() {
    if (!this.ready || !this.source) return;
    if (this.source.id.startsWith('window:')) {
      // WindowAnchor only reports changes in physical pixels. A DPI change can
      // leave those untouched. Even with the window covered, rehome the tools.
      this.place(this.windowPixels && this.screen.screenToDipRect(null, this.windowPixels));
      return;
    }
    const display = this.screen
      .getAllDisplays()
      .find((display) => String(display.id) === this.source.displayId);
    const filter = this.filter;
    if (
      filter &&
      (!display ||
        !sameRect(filter.displayBounds, display.bounds) ||
        filter.scaleFactor !== display.scaleFactor ||
        filter.rotation !== display.rotation)
    )
      this.endFilter(filter.token);
    this.place(display?.bounds || null);
  }
  place(bounds) {
    this.bounds = bounds;
    const canvas = this.windows.get(CANVAS),
      tools = this.windows.get(TOOLS);
    if (!this.ready || !canvas || !tools) return;
    if (bounds) this.lastBounds = bounds;
    if (!bounds && !this.lastBounds && this.floatAnchor) {
      // The captured app may already be covered when its board first opens.
      // Give the hidden layout canvas a real viewport for the independent palette.
      this.lastBounds = this.screen.getDisplayNearestPoint(this.floatLauncher).workArea;
      canvas.setBounds(this.lastBounds);
    }
    // A floating palette must survive a covered or hidden source. Making it
    // owned by the ink HWND also brings the full-screen canvas above the grid
    // whenever Windows activates the palette.
    const parented = !this.floatAnchor;
    if (parented !== this.toolsParented) {
      tools.setParentWindow(parented ? canvas : null);
      this.toolsParented = parented;
    }
    const showCanvas = Boolean(bounds && !canvas.isVisible());
    if (bounds) {
      if (!sameRect(canvas.getBounds(), bounds)) {
        canvas.setBounds(bounds);
        this.lastInk = '';
      }
      this.shapeCanvas();
      if (showCanvas) canvas.showInactive();
    } else if (canvas.isVisible()) canvas.hide();
    if (this.controls?.rects.length && (bounds || this.floatAnchor)) {
      this.placeTools();
      if (!tools.isVisible()) tools.showInactive();
    } else if (tools.isVisible()) tools.hide();
    if (showCanvas) this.raiseControls();
    this.publishInk(Boolean(bounds));
  }
  setFloatingTools(token, anchor) {
    if (!this.source || this.source.token !== token) return;
    const origin = desktopPoint(anchor);
    if (anchor !== null && !origin) return;
    const rect = anchor?.avoid;
    this.floatAvoid =
      rect &&
      [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
      rect.width > 0 &&
      rect.height > 0
        ? rect
        : null;
    this.floatAnchor = origin;
    this.floatLauncher = desktopPoint(anchor?.pointer) || origin;
    this.floatPosition = null;
    this.place(this.bounds);
  }
  moveFloatingTools(token, point) {
    const origin = desktopPoint(point);
    if (!this.floatAnchor || this.source?.token !== token || !origin) return;
    this.floatPosition = origin;
    this.placeTools(desktopPoint(point.pointer));
  }
  setControls(token, shape) {
    if (this.source?.token !== token || !validRegions(shape, 2)) return;
    this.controls = shape;
    const tools = this.windows.get(TOOLS);
    if (!shape.rects.length) {
      if (tools?.isVisible()) tools.hide();
      this.queueInkStack();
      return;
    }
    if (!this.ready || (!this.bounds && !this.floatAnchor)) return;
    this.placeTools();
    if (shape.present === true) {
      // A click on the launcher is an explicit handoff from the drawing
      // surface. A non-activating show can leave keyboard focus on the ink.
      tools.show();
      tools.moveTop();
      tools.webContents.invalidate();
    } else if (!tools.isVisible()) tools.showInactive();
  }
  setInk(token, shape) {
    if (this.source?.token !== token || !validRegions(shape, 300)) return;
    this.ink = shape;
    if (this.ready && this.bounds) this.shapeCanvas();
  }
  shapeCanvas() {
    const rects = this.draw ? [] : displayRegions(this.ink, this.bounds);
    if (!this.draw && !rects.length) rects.push(emptyRegion);
    const signature = JSON.stringify(rects);
    if (signature === this.lastInk) return;
    this.windows.get(CANVAS).setShape(rects);
    this.lastInk = signature;
  }
  placeTools(pointer) {
    // At a monitor seam the grip may already be on the next display while
    // the palette's upper-left corner is still on the previous one.
    const display =
      this.floatAnchor &&
      this.screen.getDisplayNearestPoint(pointer || this.floatPosition || this.floatLauncher);
    // Let a manual drag reach every edge, including the taskbar side. On
    // launch or after losing a monitor, keep all controls in the work area.
    const manual = this.floatPosition && (pointer || display?.id === this.floatDisplayId);
    const area = (manual && display?.bounds) || display?.workArea;
    const basis = this.bounds || this.lastBounds || area;
    if (!basis) return;
    const rects = displayRegions(this.controls, basis);
    if (!rects.length) return;
    const left = Math.min(...rects.map((r) => r.x)),
      top = Math.min(...rects.map((r) => r.y));
    const width = Math.max(...rects.map((r) => r.x + r.width)) - left,
      height = Math.max(...rects.map((r) => r.y + r.height)) - top;
    const tools = this.windows.get(TOOLS),
      box = { x: basis.x + left, y: basis.y + top, width, height };
    if (area) {
      this.floatDisplayId = display.id;
      // Source-layout dimensions may settle several frames after expansion.
      // Place using the current size; a user drag supplies an absolute desktop
      // position independent of the captured application's dimensions.
      const start =
        this.floatPosition ||
        paletteStart(this.floatAnchor, rects[0].width, rects[0].height, area, this.floatAvoid);
      box.x = Math.max(area.x, Math.min(area.x + area.width - width, start.x - (rects[0].x - left)));
      box.y = Math.max(area.y, Math.min(area.y + area.height - height, start.y - (rects[0].y - top)));
      // Keep later layout and preset changes anchored to the reachable bar.
      if (this.floatPosition)
        this.floatPosition = { x: box.x + rects[0].x - left, y: box.y + rects[0].y - top };
    }
    const previous = tools.getBounds();
    if (!sameRect(previous, box)) {
      tools.setBounds(box);
      if (previous.width !== width || previous.height !== height) this.lastShape = '';
    }
    const shape = rects.map((r) => ({ ...r, x: r.x - left, y: r.y - top }));
    // Windows stores a hit region in device pixels. Reapply it when dragging
    // between different scales even if the palette keeps its logical size.
    const signature = JSON.stringify([display?.scaleFactor, shape]);
    if (signature !== this.lastShape) {
      tools.setShape(shape);
      this.lastShape = signature;
    }
  }
  async toolsImage(token) {
    if (!this.ready || this.source?.token !== token || !this.bounds || this.privacy()) return;
    const tools = this.windows.get(TOOLS),
      source = this.bounds,
      rect = tools.getBounds();
    if (!tools.isVisible()) return { hidden: true };
    const image = await tools.webContents.capturePage();
    if (this.source?.token !== token || this.privacy() || image.isEmpty()) return;
    return {
      png: image.toPNG(),
      inCapture: this.source.id.startsWith('screen:') && !this.privateTools(tools),
      x: (rect.x - source.x) / source.width,
      y: (rect.y - source.y) / source.height,
      width: rect.width / source.width,
      height: rect.height / source.height,
    };
  }
  mode(token, draw) {
    if (!this.ready || this.source?.token !== token) return;
    this.draw = draw === true;
    this.windows.get(CANVAS)?.setIgnoreMouseEvents(!this.draw);
    this.place(this.bounds);
    this.queueInkStack();
  }
}
module.exports = { SourceWindows };
