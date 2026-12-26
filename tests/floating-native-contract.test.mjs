import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRID_WINDOW,
  FLOAT_ACTIONS,
  isFloatingWindowName,
  constrainFloatingBounds,
  floatingPlacement,
  scaledFloatingGrip,
  checkedShape,
  resizeFloatingShape,
} from '../app/floating-native-contract.mjs';

test('floating windows can use negative monitor origins but cannot be lost off screen', () => {
  assert.ok(isFloatingWindowName(GRID_WINDOW));
  assert.ok(isFloatingWindowName('turkcord-float-tile-12345678-1234-abcd-1234-123456789abc'));
  assert.equal(isFloatingWindowName('turkcord-call'), false);
  assert.equal(FLOAT_ACTIONS.includes('top'), false);
  const area = { x: -1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(constrainFloatingBounds({ x: -2100, y: 1400, width: 460, height: 28 }, area), {
    x: -1920,
    y: 1012,
    width: 460,
    height: 28,
  });
  assert.deepEqual(constrainFloatingBounds({ x: 0, y: 0, width: 4000, height: 4000 }, area), { ...area });
  assert.throws(() => constrainFloatingBounds({ x: NaN, y: 0, width: 80, height: 80 }, area));
});

test('native shape keeps an L-shaped grid and excludes holes', () => {
  const bounds = { width: 400, height: 300 };
  const shape = [
    { x: 0, y: 0, width: 400, height: 50 },
    { x: 0, y: 50, width: 200, height: 250 },
  ];
  assert.deepEqual(checkedShape(shape, bounds), shape);
  assert.deepEqual(checkedShape([{ x: -5, y: 10, width: 30, height: 30 }], bounds), [
    { x: 0, y: 10, width: 25, height: 30 },
  ]);
  assert.deepEqual(checkedShape([], bounds), []);
  assert.throws(() => checkedShape([{ x: 500, y: 0, width: 10, height: 10 }], bounds));
  assert.throws(() => checkedShape(Array(161).fill(shape[0]), bounds));
});

test('native resizing preserves the region cut-outs while the renderer recomputes its layout', () => {
  const previous = { width: 400, height: 300 },
    next = { width: 600, height: 450 };
  const shape = [
    { x: 0, y: 0, width: 400, height: 30 },
    { x: 0, y: 30, width: 200, height: 270 },
    { x: 200, y: 30, width: 200, height: 135 },
  ];
  assert.deepEqual(resizeFloatingShape(shape, previous, next), [
    { x: 0, y: 0, width: 600, height: 45 },
    { x: 0, y: 45, width: 300, height: 405 },
    { x: 300, y: 45, width: 300, height: 203 },
  ]);
  assert.deepEqual(resizeFloatingShape([], previous, next), []);
});

test('a wide floating window can move past mid-screen while its grip remains reachable', () => {
  const area = { x: 0, y: 0, width: 1280, height: 760 };
  const grip = { x: 8, y: 4, width: 300, height: 27 };
  assert.deepEqual(constrainFloatingBounds({ x: 850, y: 60, width: 900, height: 450 }, area, grip), {
    x: 850,
    y: 60,
    width: 900,
    height: 450,
  });
  const edge = constrainFloatingBounds({ x: 1400, y: -300, width: 900, height: 450 }, area, grip);
  assert.deepEqual(edge, { x: 1208, y: -4, width: 900, height: 450 });
  const irregularGrip = { x: 450, y: 100, width: 140, height: 27 };
  assert.deepEqual(
    constrainFloatingBounds({ x: -900, y: 100, width: 900, height: 450 }, area, irregularGrip),
    { x: -526, y: 100, width: 900, height: 450 }
  );
});

const primary = {
  id: 0,
  scaleFactor: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 40, width: 1920, height: 1040 },
};
const left = {
  id: 2,
  scaleFactor: 1.5,
  bounds: { x: -1280, y: -100, width: 1280, height: 720 },
  workArea: { x: -1280, y: -100, width: 1280, height: 680 },
};
const monitors = [primary, left];
const handle = { x: 0, y: 0, width: 180, height: 28 };

test('drag follows the pointer across a mixed-DPI seam without snapping the grip', () => {
  const bounds = { x: -12, y: 50, width: 800, height: 480 };
  for (const [x, display] of [
    [-1, left],
    [0, primary],
  ]) {
    const placement = floatingPlacement(bounds, monitors, { grip: handle, pointer: { x, y: 60 } });
    assert.deepEqual(placement, { display, bounds });
  }
  // A subsequent edge resize must keep the display where the drag ended.
  const resized = floatingPlacement({ ...bounds, width: 1500 }, monitors, {
    grip: handle,
    displayId: left.id,
  });
  assert.equal(resized.display.id, left.id);
  assert.equal(resized.bounds.width, 1280);
});

test('a tile crossing to a smaller monitor shrinks around the captured pointer', () => {
  const bounds = { x: -1600, y: -280, width: 1920, height: 1080 };
  const grip = { x: 0, y: 0, width: bounds.width, height: bounds.height };
  const pointer = { x: -640, y: 260 };
  const placement = floatingPlacement(bounds, monitors, { grip, pointer });
  assert.deepEqual(placement, { display: left, bounds: left.bounds });
});

test('a docked strip can cross a vertical seam and return to either physical edge', () => {
  const above = { ...left, bounds: { x: 0, y: -720, width: 1280, height: 720 } };
  const strip = { x: 150, y: -14, width: 240, height: 28 };
  const crossing = floatingPlacement(strip, [primary, above], { pointer: { x: 180, y: -1 } });
  assert.deepEqual(crossing, { display: above, bounds: strip });
  const top = { ...strip, y: 0 };
  assert.deepEqual(floatingPlacement(top, monitors).bounds, top);
  const bottom = { ...strip, x: -640, y: 592 };
  assert.deepEqual(floatingPlacement(bottom, monitors).bounds, bottom);
});

test('a detached video uses the whole tile as a grip and can reach a high-DPI display above the primary', () => {
  const bounds = { x: -720, y: -100, width: 600, height: 310 };
  const grip = { x: 0, y: 0, width: 600, height: 310 };
  assert.deepEqual(floatingPlacement(bounds, monitors, { grip }), { display: left, bounds });
  const edge = floatingPlacement({ ...bounds, y: -580 }, monitors, { grip, pointer: { x: -650, y: -99 } });
  assert.equal(edge.bounds.y, -378);
});

test('an unplug or a stale saved grip recovers the window inside a live work area', () => {
  const stale = { x: -1130, y: -10, width: 1280, height: 720 };
  for (const displayId of [undefined, left.id]) {
    const recovered = floatingPlacement(stale, [primary], { grip: handle, displayId });
    assert.deepEqual(recovered.bounds, { ...stale, x: 0, y: 40 });
    assert.equal(recovered.display.id, primary.id);
  }
  const moved = { x: 0, y: 0, width: 2200, height: 1400 };
  assert.deepEqual(floatingPlacement(moved, [primary], { displayId: left.id }).bounds, primary.workArea);
  assert.deepEqual(floatingPlacement(moved, [primary], { displayId: primary.id }).bounds, primary.bounds);
});

test('display selection rejects invalid pointers and keeps tiny resized grips inside their window', () => {
  const bounds = { x: 0, y: 0, width: 640, height: 360 };
  assert.throws(() => floatingPlacement(bounds, []));
  assert.throws(() => floatingPlacement(bounds, monitors, { pointer: { x: Infinity, y: 50 } }));
  assert.throws(() => floatingPlacement(bounds, monitors, { pointer: { x: 0, y: -100001 } }));
  const corner = { x: 639, y: 359, width: 1, height: 1 };
  assert.deepEqual(scaledFloatingGrip(corner, bounds, { width: 28, height: 28 }), {
    x: 27,
    y: 27,
    width: 1,
    height: 1,
  });
});
