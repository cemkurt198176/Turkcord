import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rectangle,
  normalizePattern,
  occupiedPattern,
  occupiedBounds,
  autoPattern,
  mostlyInShape,
  dockPlacement,
  clampBounds,
  shapeRectangles,
  shapeClipPath,
  toolbarRect,
  rankFeeds,
  assignCells,
  returnFeedOrder,
  floatingResizeZones,
  resizeFloatingBounds,
} from '../app/floating-layout.mjs';

test('custom grid allows arbitrary additions, bridge removal and independent islands', () => {
  const normalize = (cells) => normalizePattern({ columns: 3, rows: 3, cells }).cells;
  assert.deepEqual(normalize(['0:0', '2:2']), ['0:0', '2:2']);
  const path = ['0:0', '1:0', '1:1', '1:2'];
  assert.deepEqual(normalize(path.filter((key) => key !== '1:1')), ['0:0', '1:0', '1:2']);
  assert.deepEqual(normalizePattern({ columns: 2, rows: 2, cells: ['1:1', '0:0'] }).cells, ['0:0', '1:1']);
  assert.equal(normalizePattern({ columns: 2, rows: 2, cells: [] }), null);
  assert.equal(normalizePattern({ columns: 2, rows: 2, cells: ['0:0', '2:0'] }), null);
});

test('eight by eight layouts preserve remote corners, pin coordinates and empty pockets', () => {
  assert.equal(rectangle(8, 8).cells.length, 64);
  const pattern = { columns: 8, rows: 8, cells: ['0:0', '7:7'] };
  assert.deepEqual(occupiedPattern(pattern).pattern, pattern);
  assert.deepEqual(assignCells([{ key: 'pin' }], pattern, { pin: '7:7' })[1].item, { key: 'pin' });
  const rects = shapeRectangles(800, 835, 35, pattern);
  assert.deepEqual(rects, [
    { x: 0, y: 0, width: 100, height: 35 },
    { x: 0, y: 35, width: 100, height: 100 },
    { x: 700, y: 735, width: 100, height: 100 },
  ]);
  assert.equal(normalizePattern({ columns: 9, rows: 8, cells: ['0:0'] }), null);
});

test('auto starts with one row of three and uses fewer cells for small calls', () => {
  assert.deepEqual(autoPattern(620, 125, 12), rectangle(3, 1));
  assert.deepEqual(autoPattern(620, 125, 2), rectangle(2, 1));
  assert.deepEqual(autoPattern(620, 125, 1), rectangle(1, 1));
  assert.deepEqual(autoPattern(620, 125, 0), rectangle(1, 1));
  assert.deepEqual(autoPattern(218, 350, 12), rectangle(1, 3));
  assert.deepEqual(autoPattern(218, 120, 12), rectangle(1, 1));
});

test('auto grows one axis at a time when another 16:9 video fits', () => {
  assert.deepEqual(autoPattern(767, 215, 12), rectangle(3, 1));
  assert.deepEqual(autoPattern(768, 215, 12), rectangle(4, 1));
  assert.deepEqual(autoPattern(768, 216, 12), rectangle(4, 2));
  assert.deepEqual(autoPattern(767, 216, 12), rectangle(3, 2));
  assert.deepEqual(autoPattern(575, 215, 12), rectangle(2, 1));
  assert.deepEqual(autoPattern(900, 620, 12), rectangle(3, 4));
});

test('auto ignores small resize fluctuations and still reacts to feeds leaving', () => {
  const expanded = autoPattern(768, 216, 12);
  assert.deepEqual(autoPattern(757, 205, 12, expanded), expanded);
  const smaller = autoPattern(755, 203, 12, expanded);
  assert.deepEqual(smaller, rectangle(3, 1));
  assert.deepEqual(autoPattern(767, 215, 12, smaller), smaller);
  assert.deepEqual(autoPattern(768, 216, 12, smaller), expanded);
  assert.deepEqual(autoPattern(768, 216, 1, expanded), rectangle(1, 1));
});

test('a one-pixel resize cannot alternate between equally useful auto arrangements', () => {
  const square = autoPattern(1066, 300, 4);
  assert.deepEqual(square, rectangle(2, 2));
  assert.deepEqual(autoPattern(1067, 300, 4, square), square);
  const row = autoPattern(1100, 300, 4, square);
  assert.deepEqual(row, rectangle(4, 1));
  assert.deepEqual(autoPattern(1066, 300, 4, row), row);
  assert.deepEqual(autoPattern(1030, 300, 4, row), square);
});

test('auto keeps complete rectangles within its live video budget on large displays', () => {
  assert.deepEqual(autoPattern(3840, 2160, 24), rectangle(4, 4));
  assert.deepEqual(autoPattern(1200, 360, 24), rectangle(5, 3));
  assert.deepEqual(autoPattern(3840, 270, 24), rectangle(8, 2));
  assert.deepEqual(autoPattern(300, 2160, 24), rectangle(1, 8));
});

test('irregular native window geometry and snap ignore the unused cell', () => {
  const pattern = { columns: 2, rows: 2, cells: ['0:0', '1:0', '0:1'] };
  const rects = shapeRectangles(400, 300, 35, pattern);
  assert.equal(rects.length, 4);
  assert.deepEqual(rects[0], { x: 0, y: 0, width: 400, height: 35 });
  const grid = { x: 100, y: 100, width: 400, height: 300 };
  assert.equal(mostlyInShape({ x: 110, y: 260, width: 120, height: 110 }, grid, rects), true);
  assert.equal(mostlyInShape({ x: 360, y: 280, width: 120, height: 110 }, grid, rects), false);
  assert.deepEqual(shapeRectangles(400, 300, 35, rectangle(2, 2)), []);
  assert.equal(
    shapeClipPath(rects),
    'path("M0 0H400V35H0Z M0 35H200V168H0Z M200 35H400V168H200Z M0 168H200V300H0Z")'
  );
  assert.equal(shapeClipPath([]), '');
});

test('toolbar follows the widest occupied row while keeping holes below it clear', () => {
  const upright = { columns: 2, rows: 2, cells: ['1:0', '0:1', '1:1'] };
  const header = { x: 0, y: 0, width: 400, height: 35 };
  assert.deepEqual(toolbarRect(400, 300, 35, upright), header);
  const rects = shapeRectangles(400, 300, 35, upright);
  assert.deepEqual(rects[0], header);
  assert.equal(
    mostlyInShape({ x: 15, y: 38, width: 100, height: 30 }, { x: 0, y: 0, width: 400, height: 300 }, rects),
    false
  );
  assert.equal(
    mostlyInShape({ x: 220, y: 1, width: 100, height: 30 }, { x: 0, y: 0, width: 400, height: 300 }, rects),
    true
  );
  assert.match(shapeClipPath(rects), /^path\("M0 0H400V35H0Z /);
});

test('toolbar measures occupied cells only, excluding gaps and outer margins', () => {
  const split = {
    columns: 5,
    rows: 2,
    cells: ['0:0', '2:0', '3:0', '4:0', '0:1', '1:1', '2:1', '3:1', '4:1'],
  };
  assert.deepEqual(toolbarRect(500, 300, 35, split), { x: 0, y: 0, width: 500, height: 35 });
  const tied = { columns: 3, rows: 2, cells: ['0:0', '2:0', '0:1', '1:1', '2:1'] };
  assert.deepEqual(toolbarRect(450, 300, 35, tied), { x: 0, y: 0, width: 450, height: 35 });
  const islands = { columns: 5, rows: 2, cells: ['4:0', '0:1', '4:1'] };
  assert.deepEqual(toolbarRect(500, 300, 35, islands), { x: 300, y: 0, width: 200, height: 35 });
  const lower = { columns: 3, rows: 3, cells: ['1:1', '2:1', '2:2'] };
  const rects = shapeRectangles(450, 335, 35, lower);
  assert.deepEqual(rects[0], { x: 150, y: 100, width: 300, height: 35 });
  assert.equal(rects[0].y + rects[0].height, rects[1].y);
  assert.deepEqual(toolbarRect(218, 155, 35, rectangle(5, 5)), { x: 0, y: 0, width: 218, height: 35 });
});

test('docking chooses nearest edge, rotates the bar, and stays within the display work area', () => {
  const area = { x: -1280, y: 0, width: 1280, height: 760 };
  const left = dockPlacement({ x: -1267, y: 250, width: 118, height: 30 }, area);
  assert.equal(left.edge, 'left');
  assert.equal(left.vertical, true);
  assert.equal(left.bounds.x, area.x);
  assert.equal(left.bounds.width, 30);
  assert.equal(left.bounds.height, 118);
  const bottom = dockPlacement({ x: -700, y: 723, width: 30, height: 30 }, area);
  assert.equal(bottom.edge, 'bottom');
  assert.equal(bottom.vertical, false);
  assert.equal(bottom.bounds.y + bottom.bounds.height, 760);
  const top = dockPlacement({ x: -780, y: 22, width: 118, height: 30 }, area);
  assert.equal(top.edge, 'top');
  assert.equal(top.bounds.y, 0);
  const inside = dockPlacement({ x: -600, y: 340, width: 118, height: 30 }, area);
  assert.equal(inside.edge, null);
  assert.equal(inside.vertical, false);
  const fromBottom = dockPlacement({ x: area.x + 3, y: area.height - 30, width: 118, height: 30 }, area, {
    preferredEdge: 'left',
  });
  assert.equal(fromBottom.edge, 'left');
  assert.equal(fromBottom.vertical, true);
  const free = dockPlacement({ x: -600, y: 340, width: 118, height: 30 }, area, { preferredEdge: 'left' });
  assert.equal(free.edge, null);
  assert.deepEqual(clampBounds({ x: -1300, y: -20, width: 2000, height: 900 }, area), area);
});

test('speakers outrank idle feeds and floor noise preserves existing idle order', () => {
  const feeds = [
    { key: 'screen', lane: 'screen', speaking: 0 },
    { key: 'quiet', lane: 'camera', speaking: 0.005 },
    { key: 'alice', lane: 'camera', speaking: 0.32 },
    { key: 'bob', lane: 'camera', speaking: 0 },
  ];
  assert.deepEqual(
    rankFeeds(feeds, ['quiet', 'alice', 'screen']).map((item) => item.key),
    ['alice', 'quiet', 'screen', 'bob']
  );
  const ties = [
    { key: 'a', lane: 'camera', speaking: 0.006 },
    { key: 'b', lane: 'camera', speaking: 0 },
  ];
  assert.deepEqual(
    rankFeeds(ties, ['b', 'a']).map((item) => item.key),
    ['b', 'a']
  );
});

test('anchors preserve their cell while active speakers reorder only unanchored feeds', () => {
  const feeds = ['screen', 'alice', 'bob', 'charlie'].map((key) => ({
    key,
    lane: key === 'screen' ? 'screen' : 'camera',
    speaking: key === 'bob' ? 0.5 : 0,
  }));
  const anchors = { screen: '1:0', charlie: '0:1' };
  const ranked = rankFeeds(feeds, ['alice', 'screen', 'charlie', 'bob']);
  const keys = (list, pattern, lock) =>
    assignCells(list, pattern, lock).map(({ cell, item }) => [cell, item?.key]);
  assert.deepEqual(keys(ranked, rectangle(2, 2), anchors), [
    ['0:0', 'bob'],
    ['1:0', 'screen'],
    ['0:1', 'charlie'],
    ['1:1', 'alice'],
  ]);
  const custom = { columns: 2, rows: 2, cells: ['0:0', '0:1'] };
  assert.deepEqual(keys(ranked, custom, anchors), [
    ['0:0', 'screen'],
    ['0:1', 'charlie'],
  ]);
  assert.deepEqual(keys(ranked, rectangle(2, 2), anchors), [
    ['0:0', 'bob'],
    ['1:0', 'screen'],
    ['0:1', 'charlie'],
    ['1:1', 'alice'],
  ]);
  assert.deepEqual(keys(ranked, rectangle(2, 2), {}), [
    ['0:0', 'bob'],
    ['1:0', 'alice'],
    ['0:1', 'screen'],
    ['1:1', 'charlie'],
  ]);
});

test('returning detached feeds occupy an empty or targeted unanchored cell and stay visible on a full grid', () => {
  const cells = { columns: 2, rows: 2, cells: ['0:0', '1:0', '0:1'] };
  const feeds = ['alice', 'bob', 'charlie', 'dave'].map((key) => ({ key }));
  const prior = ['alice', 'bob', 'charlie'];
  const anchors = { alice: '0:0' };
  const existing = assignCells(feeds.slice(0, 3), cells, anchors);
  const next = returnFeedOrder('dave', existing, prior, anchors, '0:1');
  const lookup = new Map(feeds.map((feed) => [feed.key, feed]));
  assert.deepEqual(
    assignCells(
      next.map((key) => lookup.get(key)),
      cells,
      anchors
    ).map(({ item }) => item.key),
    ['alice', 'bob', 'dave']
  );
  const empty = assignCells(feeds.slice(0, 2), cells, anchors);
  assert.deepEqual(returnFeedOrder('dave', empty, ['alice', 'bob'], anchors, '1:0'), [
    'bob',
    'dave',
    'alice',
  ]);
  assert.equal(returnFeedOrder('dave', existing, prior, { alice: '0:0', bob: '1:0', charlie: '0:1' }), null);
});

test('resize zones cover every exposed side and both bottom corners, excluding empty shape pockets', () => {
  const full = floatingResizeZones(400, 300, []);
  assert.deepEqual(
    new Set(full.map((zone) => zone.direction)),
    new Set(['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'])
  );
  const pattern = { columns: 2, rows: 2, cells: ['1:0', '0:1', '1:1'] };
  const shape = shapeRectangles(400, 300, 35, pattern),
    zones = floatingResizeZones(400, 300, shape);
  assert.ok(zones.some((z) => z.direction === 'w' && z.x === 200 && z.y < 168));
  assert.ok(zones.some((z) => z.direction === 'w' && z.x === 0 && z.y >= 168));
  assert.ok(zones.some((z) => z.direction === 'sw' && z.x === 0 && z.y + z.height === 300));
  for (const zone of zones)
    assert.ok(
      shape.some(
        (r) =>
          zone.x + zone.width / 2 >= r.x &&
          zone.x + zone.width / 2 <= r.x + r.width &&
          zone.y + zone.height / 2 >= r.y &&
          zone.y + zone.height / 2 <= r.y + r.height
      )
    );
});

test('a resize can reach the full extent of a display above and left of the primary', () => {
  const displayBounds = { x: -1280, y: -900, width: 1280, height: 900 };
  const start = {
    x: -800,
    y: -400,
    width: 800,
    height: 400,
    displayBounds,
    workArea: { x: -1220, y: -860, width: 1220, height: 810 },
  };
  const minimum = { width: 218, height: 155 };
  assert.deepEqual(resizeFloatingBounds(start, 'nw', -600, -600, minimum), displayBounds);
  const top = { ...start, x: -1280, y: -900 };
  assert.deepEqual(resizeFloatingBounds(top, 'se', 600, 600, minimum), displayBounds);
});

test('edge and diagonal resizes preserve the opposite edges and honor minimum size', () => {
  const start = { x: 200, y: 100, width: 400, height: 300, workArea: { width: 1280, height: 760 } },
    minimum = { width: 218, height: 155 };
  const res = (dir, dx, dy) => resizeFloatingBounds(start, dir, dx, dy, minimum);
  assert.deepEqual(res('w', -80, 120), { x: 120, y: 100, width: 480, height: 300 });
  assert.deepEqual(res('e', 80, 120), { x: 200, y: 100, width: 480, height: 300 });
  assert.deepEqual(res('n', 100, -40), { x: 200, y: 60, width: 400, height: 340 });
  assert.deepEqual(res('s', 100, 60), { x: 200, y: 100, width: 400, height: 360 });
  assert.deepEqual(res('sw', -80, 60), { x: 120, y: 100, width: 480, height: 360 });
  assert.deepEqual(res('se', 80, 60), { x: 200, y: 100, width: 480, height: 360 });
  assert.deepEqual(res('ne', 80, -60), { x: 200, y: 40, width: 480, height: 360 });
  assert.deepEqual(res('nw', -80, -60), { x: 120, y: 40, width: 480, height: 360 });
  assert.deepEqual(res('nw', 1000, 1000), { x: 382, y: 245, width: 218, height: 155 });
});

test('custom shape footprint drops unused outer columns while retaining original editor coordinates', () => {
  const original = { columns: 5, rows: 3, cells: ['1:0', '2:0', '1:1', '2:1', '1:2', '2:2'] };
  const footprint = occupiedPattern(original);
  assert.deepEqual(footprint, { x: 1, y: 0, pattern: rectangle(2, 3) });
  assert.deepEqual(
    occupiedBounds(
      { x: 40, y: 80, width: 1000, height: 400, grip: { x: 210, y: 4, width: 140, height: 25 } },
      35,
      original
    ),
    { x: 240, y: 80, width: 400, height: 400, grip: { x: 10, y: 4, width: 140, height: 25 } }
  );
  const lower = { columns: 5, rows: 4, cells: ['2:1', '2:2', '3:2'] };
  assert.deepEqual(occupiedPattern(lower), {
    x: 2,
    y: 1,
    pattern: { columns: 2, rows: 2, cells: ['0:0', '0:1', '1:1'] },
  });
  assert.equal(original.columns, 5);
  assert.equal(original.cells[0], '1:0');
});

test('large detached tiles snap into smaller grids and intentional drops onto occupied cells', () => {
  const grid = { x: 300, y: 150, width: 220, height: 200 };
  const large = { x: 100, y: 30, width: 650, height: 440 };
  assert.equal(mostlyInShape(large, grid, [], 0.55, { fitSmaller: true, point: { x: 200, y: 160 } }), true);
  const partial = { x: 510, y: 170, width: 650, height: 440 };
  assert.equal(mostlyInShape(partial, grid, [], 0.55, { fitSmaller: true, point: { x: 515, y: 185 } }), true);
  const rects = shapeRectangles(220, 200, 35, { columns: 2, rows: 2, cells: ['1:0', '0:1', '1:1'] });
  assert.equal(
    mostlyInShape(large, grid, rects, 0.55, { fitSmaller: true, point: { x: 490, y: 220 } }),
    true
  );
  assert.equal(
    mostlyInShape(large, grid, rects, 0.55, { fitSmaller: true, point: { x: 350, y: 220 } }),
    false
  );
  assert.equal(
    mostlyInShape({ x: 100, y: 20, width: 650, height: 440 }, grid, rects, 0.55, {
      fitSmaller: false,
      point: { x: 200, y: 100 },
    }),
    false
  );
  assert.equal(
    mostlyInShape({ x: 900, y: 700, width: 650, height: 440 }, grid, rects, 0.55, {
      fitSmaller: true,
      point: { x: 950, y: 750 },
    }),
    false
  );
});
