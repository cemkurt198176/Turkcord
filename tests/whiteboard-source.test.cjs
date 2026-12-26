const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { SourceWindows } = require('../native/whiteboard/source-window.cjs');

function attachWindows(controller) {
  function windowProbe(name) {
    const win = Object.assign(new EventEmitter(), {
      webContents: new EventEmitter(),
      removeMenu() {},
      setContentProtection(value) {
        this.protected = value;
      },
      setParentWindow(parent) {
        this.parent = parent;
      },
      setShape(rects) {
        this.shape = rects;
        this.shapeUpdates = (this.shapeUpdates || 0) + 1;
      },
      setAlwaysOnTop() {},
      setIgnoreMouseEvents(value) {
        this.ignoreMouse = value;
      },
      setBounds(b) {
        this.bounds = b;
      },
      getBounds() {
        return this.bounds || {};
      },
      isVisible() {
        return this.visible;
      },
      showInactive() {
        this.visible = true;
      },
      hide() {
        this.visible = false;
      },
      isDestroyed() {
        return Boolean(this.closed);
      },
      destroy() {
        this.closed = true;
        this.emit('closed');
      },
    });
    controller.attach(name, win);
    return win;
  }
  return { canvas: windowProbe('turkcord-board-canvas'), chip: windowProbe('turkcord-board-switch') };
}

test('display overlay follows the selected monitor and hides when it disconnects', () => {
  const left = { id: 7, bounds: { x: -1536, y: -80, width: 1536, height: 864 } };
  const right = { id: 21, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  let displays = [right, left];
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => displays });
  const events = [];
  const controller = new SourceWindows(screen, { onInkInVideo: (...args) => events.push(args) });
  assert.equal(controller.prepare({ id: 'screen:0:0', displayId: '', token: 'a' }), false);
  assert.equal(controller.prepare({ id: 'screen:1:0', displayId: '7', token: 'b' }), true);
  const { canvas, chip } = attachWindows(controller);
  assert.equal(controller.start('stale'), false);
  const shape = { width: 768, height: 432, rects: [{ x: 8, y: 4, width: 30, height: 22 }] };
  controller.setControls('b', shape);
  assert.equal(controller.start('b'), true);
  assert.deepEqual(canvas.bounds, left.bounds);
  assert.deepEqual(chip.bounds, { x: left.bounds.x + 16, y: left.bounds.y + 8, width: 60, height: 44 });
  assert.equal(canvas.protected, false);
  assert.equal(chip.protected, true);
  assert.equal(chip.parent, canvas);
  assert.ok(canvas.ignoreMouse && chip.visible);
  assert.deepEqual(events, [['b', true]]);
  const expected = [{ x: 0, y: 0, width: 60, height: 44 }];
  assert.deepEqual(canvas.shape, [{ x: 0, y: 0, width: 1, height: 1 }]);
  controller.setInk('b', { width: 1536, height: 864, rects: [{ x: 121, y: 233, width: 42, height: 14 }] });
  assert.deepEqual(canvas.shape, [{ x: 121, y: 233, width: 42, height: 14 }]);
  assert.deepEqual(chip.shape, expected);
  controller.setControls('stale', { ...shape, rects: [] });
  assert.deepEqual(chip.shape, expected);
  controller.mode('b', true);
  assert.ok(!canvas.ignoreMouse && chip.visible);
  assert.deepEqual(canvas.shape, []);
  displays = [right];
  screen.emit('display-removed');
  assert.ok(!canvas.visible && !chip.visible);
  displays = [left, right];
  screen.emit('display-added');
  assert.ok(canvas.visible && chip.visible);
  controller.mode('b', false);
  assert.ok(canvas.ignoreMouse && chip.visible);
  assert.deepEqual(events, [
    ['b', true],
    ['b', false],
    ['b', true],
  ]);
  controller.reset();
  assert.ok(canvas.closed && chip.closed);
  displays = [right];
  assert.ok(controller.prepare({ id: 'screen:0:0', displayId: '', token: 'c' }));
  assert.equal(controller.source.displayId, '21');
});

test('brush grip crosses a DPI seam before the palette corner and stays on its new display', () => {
  const left = {
    id: 7,
    scaleFactor: 1.5,
    bounds: { x: -1280, y: -144, width: 1280, height: 720 },
    workArea: { x: -1280, y: -144, width: 1280, height: 680 },
  };
  const right = {
    id: 21,
    scaleFactor: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 32, width: 1920, height: 1048 },
  };
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => [left, right],
    getDisplayNearestPoint: ({ x }) => (x < 0 ? left : right),
  });
  const board = new SourceWindows(screen);
  board.prepare({ id: 'screen:1:0', displayId: '21', token: 'share' });
  const { canvas, chip } = attachWindows(board);
  board.start('share');
  const controls = { width: 1920, height: 1080, rects: [{ x: 8, y: 4, width: 120, height: 44 }] };
  board.setControls('share', controls);
  board.setFloatingTools('share', { x: -900, y: -112 });
  const shapes = chip.shapeUpdates;
  board.moveFloatingTools('share', { x: -8, y: -5, pointer: { x: 3, y: 7 } });
  assert.deepEqual(chip.bounds, { x: 0, y: 0, width: 120, height: 44 });
  assert.equal(chip.shapeUpdates, shapes + 1);
  board.setControls('share', controls);
  assert.deepEqual(chip.bounds, { x: 0, y: 0, width: 120, height: 44 });
  board.moveFloatingTools('share', { x: 1880, y: 1060, pointer: { x: 1892, y: 1072 } });
  assert.deepEqual(chip.bounds, { x: 1800, y: 1036, width: 120, height: 44 });
  assert.equal(chip.shapeUpdates, shapes + 1);
  board.moveFloatingTools('share', { x: -45, y: 540, pointer: { x: -30, y: 555 } });
  assert.deepEqual(chip.bounds, { x: -120, y: 532, width: 120, height: 44 });
  assert.deepEqual(canvas.bounds, right.bounds);
  assert.ok(chip.protected && !canvas.protected);
  board.reset();
});

test('window share recalculates logical bounds and rescues a detached palette while covered', () => {
  const top = { id: 7, scaleFactor: 1.5, workArea: { x: 0, y: -900, width: 1440, height: 900 } };
  const bottom = {
    id: 21,
    scaleFactor: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 40, width: 1920, height: 1040 },
  };
  let connected = true;
  const screen = Object.assign(new EventEmitter(), {
    getDisplayNearestPoint: ({ y }) => (connected && y < 0 ? top : bottom),
    screenToDipRect: (_, pixels) => ({
      ...pixels,
      width: pixels.width / bottom.scaleFactor,
      height: pixels.height / bottom.scaleFactor,
    }),
  });
  const board = new SourceWindows(screen);
  board.prepare({ id: 'window:1:0', token: 'share' });
  const { canvas, chip } = attachWindows(board);
  // Simulate the last WindowAnchor report without launching a Windows process.
  board.ready = true;
  board.windowPixels = { x: 100, y: 100, width: 1200, height: 900 };
  board.alignDisplay();
  assert.deepEqual(canvas.bounds, board.windowPixels);
  bottom.scaleFactor = 1.5;
  screen.emit('display-metrics-changed');
  assert.deepEqual(canvas.bounds, { x: 100, y: 100, width: 800, height: 600 });
  board.windowPixels = null;
  board.alignDisplay();
  board.setControls('share', { width: 800, height: 600, rects: [{ x: 8, y: 4, width: 120, height: 44 }] });
  board.setFloatingTools('share', { x: 100, y: 4, pointer: { x: 113, y: -12 } });
  assert.deepEqual(chip.bounds, { x: 100, y: -44, width: 120, height: 44 });
  assert.ok(chip.visible && !canvas.visible);
  board.moveFloatingTools('share', { x: 500, y: -900 });
  assert.equal(chip.bounds.y, -900);
  connected = false;
  screen.emit('display-removed');
  assert.deepEqual(chip.bounds, { x: 500, y: 40, width: 120, height: 44 });
  assert.ok(chip.visible && !canvas.visible);
  board.reset();
});

test('a folded desktop brush distinguishes a click, a quick drag and a cancelled drag', async () => {
  const { bindToolbarDrag } = await import('../app/whiteboard-toolbar.js');
  const win = Object.assign(new EventTarget(), { performance: { now: () => 0 } });
  const doc = Object.assign(new EventTarget(), { defaultView: win });
  const button = Object.assign(new EventTarget(), {
    ownerDocument: doc,
    classList: { add() {}, remove() {} },
    setPointerCapture() {},
    hasPointerCapture: () => false,
  });
  const ends = [];
  let lastMove;
  const cleanup = bindToolbarDrag(button, {
    hold: true,
    screenSpace: true,
    start() {},
    move: (dx, dy, point) => {
      lastMove = { dx, dy, point };
    },
    finish: (cancel, point) => ends.push({ cancel, point }),
  });
  function send(type, screenX) {
    const target = type === 'pointerdown' ? button : doc;
    target.dispatchEvent(
      Object.assign(new Event(type), { button: 0, buttons: 1, pointerId: 7, screenX, screenY: -10 })
    );
  }
  send('pointerdown', -8);
  send('pointerup', -7);
  assert.equal(ends.length, 0);
  send('pointerdown', -8);
  send('pointermove', 19);
  send('pointerup', 22);
  assert.deepEqual(lastMove, { dx: 30, dy: 0, point: { x: 22, y: -10 } });
  assert.deepEqual(ends, [{ cancel: false, point: { x: 22, y: -10 } }]);
  send('pointerdown', 22);
  send('pointermove', -12);
  send('pointercancel', -12);
  assert.deepEqual(ends[1], { cancel: true, point: null });
  cleanup();
});
