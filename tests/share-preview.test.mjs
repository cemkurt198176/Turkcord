import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lostDisplay,
  outsideDisplays,
  insideOwnCapture,
  setPreviewCoverage,
  setPreviewSource,
} from '../app/share-preview.mjs';

test('only local mirrors use bounded playback on the captured surface', () => {
  const monitors = [
    { id: 11, bounds: { x: -2560, y: -180, width: 2560, height: 1080 } },
    { id: 23, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  ];
  const track = { getSettings: () => ({ displaySurface: 'monitor' }) };
  const item = { self: true, lane: 'screen', stream: { getVideoTracks: () => [track] } };
  const rect = (x, width) => ({ x, y: 10, width, height: 360 });
  assert.deepEqual(outsideDisplays(rect(-620, 620), monitors), ['23']);
  assert.deepEqual(outsideDisplays(rect(-619, 620), monitors), []);
  assert.deepEqual(outsideDisplays(rect(0, 620), monitors), ['11']);
  assert.ok(insideOwnCapture(item, 'main'));
  setPreviewSource(track, 'display', '11');
  setPreviewCoverage({ main: [], grid: ['11'], detached: [] });
  assert.ok(insideOwnCapture(item, 'main'));
  assert.ok(!insideOwnCapture(item, 'grid'));
  assert.ok(insideOwnCapture(item, 'detached'));
  assert.ok(insideOwnCapture(item, 'new-window'));
  setPreviewSource(track, 'display', '');
  assert.ok(insideOwnCapture(item, 'grid'));
  setPreviewSource(track, 'grid', null);
  assert.ok(insideOwnCapture(item, 'grid'));
  assert.ok(!insideOwnCapture(item, 'main'));
  assert.ok(!insideOwnCapture({ ...item, self: false }, 'grid'));
  assert.ok(!insideOwnCapture({ ...item, lane: 'camera' }, 'grid'));
  setPreviewSource(track, null, null);
  assert.ok(!insideOwnCapture(item, 'grid'));
});

test('unplugging a monitor leaves other screens and window shares active', () => {
  const track = {};
  setPreviewSource(track, 'display', '42');
  assert.equal(lostDisplay(track, 71), false);
  assert.equal(lostDisplay(track, 42), true);
  setPreviewSource(track, 'main', null);
  assert.equal(lostDisplay(track, 42), false);
  setPreviewSource(track, 'display', '');
  assert.equal(lostDisplay(track, 42), true);
});
