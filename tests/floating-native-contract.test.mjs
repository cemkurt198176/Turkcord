import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRID_WINDOW,
  FLOAT_ACTIONS,
  isFloatingWindowName,
  constrainFloatingBounds,
  checkedShape,
  resizeFloatingShape,
} from '../app/floating-native-contract.mjs';

test('floating windows can use negative monitor origins but cannot be lost off screen', () => {
  assert.ok(isFloatingWindowName(GRID_WINDOW));
  assert.ok(isFloatingWindowName('signalhouse-float-tile-12345678-1234-abcd-1234-123456789abc'));
  assert.equal(isFloatingWindowName('signalhouse-call'), false);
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
