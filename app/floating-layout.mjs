import { msg } from './locale-format.mjs';
export const MAX_DIMENSION = 8;
const MAX_AUTO_TILES = 16;
const AUTO_TILE_WIDTH = 192;
const AUTO_TILE_HEIGHT = 108;
const AUTO_RESIZE_MARGIN = 12;
const round = (value) => Math.round(value);
const clamp = (value, lo, hi) => Math.min(Math.max(value, lo), hi);
const integer = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
export const cellKey = (column, row) => column + ':' + row;
const cellParts = (key) => String(key).split(':').map(Number);

export function rectangle(columns, rows) {
  if (!integer(columns, 1, MAX_DIMENSION) || !integer(rows, 1, MAX_DIMENSION))
    throw Error(msg('Geçersiz ızgara boyutu.'));
  const cells = [];
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) cells.push(cellKey(column, row));
  return { columns, rows, cells };
}

export function normalizePattern(value) {
  if (
    !value ||
    !integer(value.columns, 1, MAX_DIMENSION) ||
    !integer(value.rows, 1, MAX_DIMENSION) ||
    !Array.isArray(value.cells)
  )
    return null;
  const all = rectangle(value.columns, value.rows).cells;
  const supplied = new Set(value.cells);
  const cells = all.filter((key) => supplied.has(key));
  if (!cells.length || cells.length !== supplied.size) return null;
  return { columns: value.columns, rows: value.rows, cells };
}

// Keep the editor's original cell coordinates for saved anchors, but render
// the shape within its occupied footprint, without empty outer rows.
export function occupiedPattern(pattern) {
  const points = pattern.cells.map(cellParts);
  const x = Math.min(...points.map((p) => p[0])),
    y = Math.min(...points.map((p) => p[1]));
  const columns = Math.max(...points.map((p) => p[0])) - x + 1,
    rows = Math.max(...points.map((p) => p[1])) - y + 1;
  return { x, y, pattern: { columns, rows, cells: points.map(([col, row]) => cellKey(col - x, row - y)) } };
}

// Upgrade saved sizes from the old, uncropped transparent window envelope.
export function occupiedBounds(bounds, header, pattern) {
  const rects = shapeRectangles(bounds.width, bounds.height, header, pattern);
  if (!rects.length) return bounds;
  const x = Math.min(...rects.map((r) => r.x)),
    y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width)),
    bottom = Math.max(...rects.map((r) => r.y + r.height));
  const visible = { x: bounds.x + x, y: bounds.y + y, width: right - x, height: bottom - y };
  if (bounds.grip) {
    const g = bounds.grip,
      gx = Math.max(x, g.x),
      gy = Math.max(y, g.y);
    const gr = Math.min(right, g.x + g.width),
      gb = Math.min(bottom, g.y + g.height);
    if (gr > gx && gb > gy) visible.grip = { x: gx - x, y: gy - y, width: gr - gx, height: gb - gy };
  }
  return visible;
}

// Add a row or column as soon as its videos fit. Allow a little slack before
// removing it so a small pointer wobble or DPI rounding won't shuffle feeds.
function fitTracks(size, minimum, previous) {
  const fit = clamp(Math.floor(size / minimum), 1, MAX_DIMENSION);
  return previous === fit + 1 && size >= previous * minimum - AUTO_RESIZE_MARGIN ? previous : fit;
}

export function autoPattern(width, height, count, previous = null) {
  const available = Math.max(1, Math.min(MAX_AUTO_TILES, Math.trunc(count) || 1));
  const maxColumns = fitTracks(width, AUTO_TILE_WIDTH, previous?.columns);
  const maxRows = fitTracks(height, AUTO_TILE_HEIGHT, previous?.rows);
  let best = null,
    visible = 0,
    score = -Infinity;
  for (let columns = 1; columns <= Math.min(maxColumns, available); columns++) {
    // The automatic layout uses whole rectangles. Limit their actual slot
    // count so rounding up the last row cannot exceed the live video budget.
    const rows = Math.min(maxRows, Math.ceil(available / columns), Math.floor(MAX_AUTO_TILES / columns));
    const capacity = Math.min(available, columns * rows);
    if (capacity < visible) continue;
    const tileWidth = width / columns,
      tileHeight = height / rows;
    const pixels = Math.min(tileWidth, (tileHeight * 16) / 9) * Math.min(tileHeight, (tileWidth * 9) / 16);
    // At equal feed counts, prefer the existing arrangement until another
    // improves the usable video area by more than two percent.
    const sameShape = previous?.columns === columns && previous.rows === rows;
    const value = pixels * (capacity / (columns * rows)) * (sameShape ? 1.02 : 1);
    if (capacity > visible || value > score) {
      visible = capacity;
      score = value;
      best = { columns, rows };
    }
  }
  return rectangle(best?.columns || 1, best?.rows || 1);
}

export function intersect(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
}
export function mostlyInside(tile, grid, ratio = 0.55) {
  return tile.width > 0 && tile.height > 0 && intersect(tile, grid) / (tile.width * tile.height) >= ratio;
}

export function mostlyInShape(tile, grid, rects, ratio = 0.55, { point = null, fitSmaller = false } = {}) {
  if (tile.width <= 0 || tile.height <= 0 || grid.width <= 0 || grid.height <= 0) return false;
  const contains = (rect, x, y) =>
    x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
  const occupied = rects.length ? rects : [{ x: 0, y: 0, width: grid.width, height: grid.height }];
  // A deliberate release within the visible shape is a valid drop at any
  // detached-window size. A release in a transparent pocket is not a drop.
  if (point && contains(grid, point.x, point.y))
    return occupied.some((rect) => contains(rect, point.x - grid.x, point.y - grid.y));
  if (!fitSmaller && !rects.length) return mostlyInside(tile, grid, ratio);
  // Once detached, a large window can cover most of a small target without
  // fitting inside it. Count only occupied regions, excluding the holes.
  const overlap = occupied.reduce(
    (sum, rect) => sum + intersect(tile, { ...rect, x: rect.x + grid.x, y: rect.y + grid.y }),
    0
  );
  const targetArea = occupied.reduce((sum, rect) => sum + rect.width * rect.height, 0);
  const denominator = fitSmaller ? Math.min(tile.width * tile.height, targetArea) : tile.width * tile.height;
  return denominator > 0 && overlap / denominator >= ratio;
}

export function clampBounds(bounds, area, minWidth = 1, minHeight = 1) {
  if (!area) return Object.fromEntries(['x', 'y', 'width', 'height'].map((key) => [key, round(bounds[key])]));
  const width = round(clamp(bounds.width, Math.min(minWidth, area.width), area.width));
  const height = round(clamp(bounds.height, Math.min(minHeight, area.height), area.height));
  return {
    width,
    height,
    x: round(clamp(bounds.x, area.x, area.x + area.width - width)),
    y: round(clamp(bounds.y, area.y, area.y + area.height - height)),
  };
}

export function dockPlacement(
  bounds,
  area,
  { threshold = 34, barLength = 118, barSize = 30, preferredEdge = null } = {}
) {
  const distances = [
    ['left', Math.abs(bounds.x - area.x)],
    ['right', Math.abs(area.x + area.width - bounds.x - bounds.width)],
    ['top', Math.abs(bounds.y - area.y)],
    ['bottom', Math.abs(area.y + area.height - bounds.y - bounds.height)],
  ].sort((a, b) => a[1] - b[1]);
  const preferred = distances.find(([edge]) => edge === preferredEdge);
  const edge =
    preferred && preferred[1] <= threshold
      ? preferred[0]
      : distances[0][1] <= threshold
        ? distances[0][0]
        : null;
  const vertical = edge === 'left' || edge === 'right',
    width = vertical ? barSize : barLength,
    height = vertical ? barLength : barSize;
  const centerX = bounds.x + bounds.width / 2,
    centerY = bounds.y + bounds.height / 2;
  const result = { x: centerX - width / 2, y: centerY - height / 2, width, height };
  if (edge === 'left') result.x = area.x;
  if (edge === 'right') result.x = area.x + area.width - width;
  if (edge === 'top') result.y = area.y;
  if (edge === 'bottom') result.y = area.y + area.height - height;
  return { edge: edge || null, vertical, bounds: clampBounds(result, area) };
}

// Count occupied cells in the widest row. Gaps between separate islands
// shouldn't lengthen the bar. Align it with the top row and keep it within
// the occupied footprint so the toolbar never creates a detached window.
export function toolbarRect(width, height, toolbarHeight, pattern) {
  const top = clamp(round(toolbarHeight), 1, height),
    fullWidth = round(width),
    innerHeight = height - top;
  const valid = normalizePattern(pattern);
  if (!valid || valid.cells.length === valid.columns * valid.rows)
    return { x: 0, y: 0, width: fullWidth, height: top };
  const [first, row] = cellParts(valid.cells[0]),
    counts = Array(valid.rows).fill(0);
  let end = 0;
  for (const key of valid.cells) {
    const [column, y] = cellParts(key);
    counts[y]++;
    end = Math.max(end, column + 1);
  }
  const columns = Math.max(...counts),
    start = Math.min(first, end - columns);
  const occupiedWidth =
    round(((start + columns) * width) / valid.columns) - round((start * width) / valid.columns);
  // Very small windows still need room for the grip and menu.
  const barWidth = Math.min(fullWidth, Math.max(84, occupiedWidth));
  const x = Math.min(round((start * width) / valid.columns), fullWidth - barWidth);
  return { x, y: round((row * innerHeight) / valid.rows), width: barWidth, height: top };
}

// Native setShape uses integer, window-relative DIPs. Reserve only the
// actual toolbar run and selected cells, leaving every unused pocket clear.
export function shapeRectangles(width, height, toolbarHeight, pattern) {
  const valid = normalizePattern(pattern);
  if (!valid || valid.cells.length === valid.columns * valid.rows || width <= 0 || height <= toolbarHeight)
    return [];
  const top = clamp(round(toolbarHeight), 1, height),
    innerHeight = height - top;
  const result = [toolbarRect(width, height, toolbarHeight, valid)];
  for (const key of valid.cells) {
    const [column, row] = cellParts(key);
    const x = round((column * width) / valid.columns),
      nextX = round(((column + 1) * width) / valid.columns);
    const y = top + round((row * innerHeight) / valid.rows),
      nextY = top + round(((row + 1) * innerHeight) / valid.rows);
    if (nextX > x && nextY > y) result.push({ x, y, width: nextX - x, height: nextY - y });
  }
  return result;
}

// Keep the compositor surface clear in exactly the same union of cells as
// the native input region. CSS pixels are supplied by the child viewport,
// independently of the Windows DIP geometry used by setShape.
export function shapeClipPath(rectangles) {
  if (!rectangles.length) return '';
  return (
    'path("' +
    rectangles.map(({ x, y, width, height }) => `M${x} ${y}H${x + width}V${y + height}H${x}Z`).join(' ') +
    '")'
  );
}

// Derive resize hit areas from the union of the actual visible rectangles.
// Shared cell edges are interior; only the exposed contour receives handles.
export function floatingResizeZones(width, height, rectangles) {
  if (width <= 0 || height <= 0) return [];
  const rects = rectangles.length ? rectangles : [{ x: 0, y: 0, width, height }];
  const xs = [...new Set(rects.flatMap((r) => [r.x, r.x + r.width]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap((r) => [r.y, r.y + r.height]))].sort((a, b) => a - b);
  const occupied = ys
    .slice(0, -1)
    .map((y, row) =>
      xs
        .slice(0, -1)
        .map((x, col) =>
          rects.some(
            (r) => x >= r.x && xs[col + 1] <= r.x + r.width && y >= r.y && ys[row + 1] <= r.y + r.height
          )
        )
    );
  const groups = new Map();
  function edge(direction, fixed, start, end) {
    const key = direction + ':' + fixed;
    if (!groups.has(key)) groups.set(key, { direction, fixed, spans: [] });
    groups.get(key).spans.push([start, end]);
  }
  for (let row = 0; row < occupied.length; row++)
    for (let col = 0; col < occupied[row].length; col++) {
      if (!occupied[row][col]) continue;
      const x = xs[col],
        right = xs[col + 1],
        y = ys[row],
        bottom = ys[row + 1];
      if (!occupied[row - 1]?.[col]) edge('n', y, x, right);
      if (!occupied[row + 1]?.[col]) edge('s', bottom, x, right);
      if (!occupied[row][col - 1]) edge('w', x, y, bottom);
      if (!occupied[row][col + 1]) edge('e', right, y, bottom);
    }
  const segments = [];
  for (const { direction, fixed, spans } of groups.values()) {
    let [start, end] = spans[0];
    for (const [nextStart, nextEnd] of spans.slice(1)) {
      if (nextStart === end) end = nextEnd;
      else {
        segments.push({ direction, fixed, start, end });
        start = nextStart;
        end = nextEnd;
      }
    }
    segments.push({ direction, fixed, start, end });
  }
  const horizontal = segments.filter((s) => s.direction === 'n' || s.direction === 's');
  const vertical = segments.filter((s) => s.direction === 'w' || s.direction === 'e');
  const corners = [];
  for (const h of horizontal)
    for (const v of vertical) {
      const x = v.direction === 'w' ? h.start : h.end,
        y = h.direction === 'n' ? v.start : v.end;
      if (x !== v.fixed || y !== h.fixed) continue;
      const size = Math.min(16, h.end - h.start, v.end - v.start);
      corners.push({
        direction: h.direction + v.direction,
        x: x - (v.direction === 'e' ? size : 0),
        y: y - (h.direction === 's' ? size : 0),
        width: size,
        height: size,
      });
    }
  const thickness = 6;
  const sides = segments.map(({ direction, fixed, start, end }) => {
    if (direction === 'n' || direction === 's')
      return {
        direction,
        x: start,
        y: fixed - (direction === 's' ? thickness : 0),
        width: end - start,
        height: thickness,
      };
    return {
      direction,
      x: fixed - (direction === 'e' ? thickness : 0),
      y: start,
      width: thickness,
      height: end - start,
    };
  });
  return [...corners.sort((a, b) => Number(b.direction === 'se') - Number(a.direction === 'se')), ...sides];
}

export function resizeFloatingBounds(bounds, direction, dx, dy, minimum) {
  const west = direction.includes('w'),
    east = direction.includes('e');
  const north = direction.includes('n'),
    south = direction.includes('s');
  // An intentional resize can use the strip reserved by a taskbar or dock.
  // Geometry is already in desktop logical pixels, even on a scaled display.
  const area = bounds.displayBounds || bounds.workArea;
  const maxWidth = area?.width || Infinity,
    maxHeight = area?.height || Infinity;
  const width =
    west || east
      ? clamp(bounds.width + (west ? -dx : dx), Math.min(bounds.width, minimum.width, maxWidth), maxWidth)
      : bounds.width;
  const height =
    north || south
      ? clamp(
          bounds.height + (north ? -dy : dy),
          Math.min(bounds.height, minimum.height, maxHeight),
          maxHeight
        )
      : bounds.height;
  return {
    x: west ? bounds.x + bounds.width - width : bounds.x,
    y: north ? bounds.y + bounds.height - height : bounds.y,
    width,
    height,
  };
}

export function rankFeeds(feeds, prior = []) {
  const order = new Map(prior.map((key, index) => [key, index]));
  const speaking = (item) => {
    const level = Number.isFinite(item.speaking) ? Math.max(0, item.speaking) : item.speaking ? 1 : 0;
    return level >= 0.02 ? level : 0;
  };
  return feeds
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const one = a.item,
        two = b.item;
      const active = (speaking(two) > 0) - (speaking(one) > 0);
      if (active) return active;
      if (speaking(one) > 0 && speaking(two) > 0 && Math.abs(speaking(one) - speaking(two)) > 0.15)
        return speaking(two) - speaking(one);
      if (order.has(one.key) || order.has(two.key))
        return (
          (order.get(one.key) ?? prior.length + a.index) - (order.get(two.key) ?? prior.length + b.index)
        );
      if ((one.lane === 'screen') !== (two.lane === 'screen'))
        return Number(two.lane === 'screen') - Number(one.lane === 'screen');
      return (order.get(one.key) ?? prior.length + a.index) - (order.get(two.key) ?? prior.length + b.index);
    })
    .map(({ item }) => item);
}

// Anchors are occupied cell coordinates in the chosen shape, not a priority
// ranking. If a smaller or different shape temporarily excludes an anchor,
// use the nearest remaining cell and restore the original coordinate when
// that shape is available again.
export function assignCells(feeds, pattern, anchors = {}) {
  const cells = pattern.cells,
    byKey = new Map(feeds.map((feed) => [feed.key, feed]));
  const used = new Set(),
    assigned = new Map(),
    fallback = [];
  for (const [key, cell] of Object.entries(anchors || {})) {
    if (!byKey.has(key)) continue;
    if (cells.includes(cell) && !assigned.has(cell)) {
      assigned.set(cell, byKey.get(key));
      used.add(key);
    } else fallback.push([key, cell]);
  }
  for (const [key, cell] of fallback) {
    const [x, y] = cellParts(cell),
      free = cells.filter((candidate) => !assigned.has(candidate));
    if (!free.length) break;
    const distance = (candidate) => {
      const [cx, cy] = cellParts(candidate);
      return Math.abs(cx - x) + Math.abs(cy - y);
    };
    free.sort((a, b) => distance(a) - distance(b));
    assigned.set(free[0], byKey.get(key));
    used.add(key);
  }
  const ordered = feeds.filter((feed) => !used.has(feed.key));
  let index = 0;
  for (const cell of cells)
    if (!assigned.has(cell) && index < ordered.length) assigned.set(cell, ordered[index++]);
  return cells.map((cell) => ({ cell, item: assigned.get(cell) || null }));
}

// Only hidden active feeds can take a slot. A newly active feed can take
// the quietest unlocked slot during overlap. Continued overlapping speech
// does not alternate two feeds back and forth.
export function promoteHiddenActivity(feeds, pattern, anchors, previousActivity) {
  const assignment = assignCells(feeds, pattern, anchors);
  const visible = new Set(assignment.filter((slot) => slot.item).map((slot) => slot.item.key));
  const slots = assignment
    .filter(({ item }) => item && !Object.hasOwn(anchors, item.key))
    .reverse()
    .sort((one, two) => (one.item.speaking || 0) - (two.item.speaking || 0));
  if (!slots.length) return feeds;
  const hidden = feeds
    .filter((item) => !visible.has(item.key) && item.speaking >= 0.02)
    .sort(
      (one, two) =>
        Number(previousActivity.has(one.key)) - Number(previousActivity.has(two.key)) ||
        two.speaking - one.speaking
    );
  const result = feeds.slice();
  for (const newcomer of hidden) {
    if (!slots.length || (slots[0].item.speaking >= 0.02 && previousActivity.has(newcomer.key))) break;
    const slot = slots.shift();
    const a = result.indexOf(slot.item),
      b = result.indexOf(newcomer);
    result[a] = newcomer;
    result[b] = slot.item;
  }
  return result;
}

// Keep the unaffected visible cells in their current order. A returning feed
// replaces an unanchored occupant only when no unanchored cell is empty.
export function returnFeedOrder(key, assignment, prior, anchors, targetCell) {
  const mutable = assignment.filter(({ item }) => !item || !Object.hasOwn(anchors, item.key));
  if (!mutable.length) return null;
  const empty = mutable.findIndex(({ item }) => !item);
  const target = mutable.findIndex(({ cell }) => cell === targetCell);
  const index = empty >= 0 ? empty : Math.max(0, target);
  const visible = mutable.map(({ item }, i) => (i === index ? key : item?.key)).filter(Boolean);
  return [...visible, ...prior.filter((item) => item !== key && !visible.includes(item))];
}
