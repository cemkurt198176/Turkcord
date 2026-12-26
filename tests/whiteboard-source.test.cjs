const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { SourceWindows } = require('../native/whiteboard/source-window.cjs');

test('display overlay follows the selected monitor and hides when it disconnects', () => {
  const left = { id: 7, bounds: { x: -1536, y: -80, width: 1536, height: 864 } };
  const right = { id: 21, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  let displays = [right, left];
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => displays });
  const events = [];
  const controller = new SourceWindows(screen, { onInkInVideo: (...args) => events.push(args) });
  assert.equal(controller.prepare({ id: 'screen:0:0', displayId: '', token: 'a' }), false);
  assert.equal(controller.prepare({ id: 'screen:1:0', displayId: '7', token: 'b' }), true);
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
  const canvas = windowProbe('turkcord-board-canvas'),
    chip = windowProbe('turkcord-board-switch');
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
