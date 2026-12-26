import { cleanBoardErasure } from './whiteboard-protocol.mjs';

// Hit testing runs for every pointer sample. Immutable protocol objects keep
// their bounds until replaced; drawing drafts change with every pen sample.
const cachedBounds = new WeakMap();
export function boardObjectBounds(object) {
  const cached = cachedBounds.get(object);
  if (cached) return cached;
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const [px, py] of object.points) {
    x = Math.min(x, px);
    right = Math.max(right, px);
    y = Math.min(y, py);
    bottom = Math.max(bottom, py);
  }
  const result = { x, y, right, bottom };
  if (Object.isFrozen(object) && Object.isFrozen(object.points))
    cachedBounds.set(object, Object.freeze(result));
  return result;
}

// Keep a nonzero reference frame even for a vertical line or single pen dab.
// Masks use this frame, so ordinary edits to position and dimensions retain
// the erased portions of the original object.
export function boardObjectFrame(object) {
  const b = boardObjectBounds(object),
    width = Math.max(0.03, b.right - b.x),
    height = Math.max(0.03, b.bottom - b.y);
  return { x: (b.x + b.right - width) / 2, y: (b.y + b.bottom - height) / 2, width, height };
}

function intersects(a, b, rect) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  let low = 0,
    high = 1;
  for (const [p, q] of [
    [-dx, a[0] - rect.left],
    [dx, rect.right - a[0]],
    [-dy, a[1] - rect.top],
    [dy, rect.bottom - a[1]],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const ratio = q / p;
    if (p < 0) low = Math.max(low, ratio);
    else high = Math.min(high, ratio);
    if (low > high) return false;
  }
  return true;
}

// Conservative geometric intersection with the object's rendered extent.
// A mask may cross an empty area of a shape, but isolated compositing removes
// only actual pixels from that shape and never affects another object.
export function areaErasureEdits(objects, path, diameter, width, height) {
  if (!path.length || width <= 0 || height <= 0) return [];
  const base = Math.min(width, height),
    rx = (diameter * base) / (2 * width),
    ry = (diameter * base) / (2 * height);
  const edits = [];
  for (const object of objects) {
    const frame = boardObjectFrame(object);
    const pad = Math.max(0.01, object.width * 2.7);
    const rect = {
      left: frame.x - rx - pad,
      top: frame.y - ry - pad,
      right: frame.x + frame.width + rx + pad,
      bottom: frame.y + frame.height + ry + pad,
    };
    if (!path.some((p, i) => intersects(path[Math.max(0, i - 1)], p, rect))) continue;
    const mask = cleanBoardErasure({
      rx: rx / frame.width,
      ry: ry / frame.height,
      points: path.map((p) => [(p[0] - frame.x) / frame.width, (p[1] - frame.y) / frame.height]),
    });
    if (mask) edits.push({ action: 'mask', id: object.id, mask });
  }
  return edits;
}

export function maskBoardPoint(object, maskPoint) {
  const frame = boardObjectFrame(object);
  return [frame.x + maskPoint[0] * frame.width, frame.y + maskPoint[1] * frame.height];
}
