import { msg } from './locale-format.mjs';
// Trusted main-renderer boundary. All positions are in Windows logical pixels.
export const GRID_WINDOW = 'turkcord-float-grid';
export const BRUSH_WINDOW = 'turkcord-float-tile-00000000-0000-4000-8000-000000000016';
export const BRUSH_SIDE = 25;
export const brushWindowOptions = Object.freeze({
  width: BRUSH_SIDE, height: BRUSH_SIDE, minWidth: BRUSH_SIDE, minHeight: BRUSH_SIDE,
  maxWidth: BRUSH_SIDE, maxHeight: BRUSH_SIDE, transparent: true, backgroundColor: '#00000000',
});
export const MAX_FLOAT_WINDOWS = 25;
export const FLOAT_ACTIONS = Object.freeze(['bounds', 'move', 'shape', 'show', 'hide', 'close']);
export const isFloatingWindowName = (name) =>
  name === GRID_WINDOW ||
  (typeof name === 'string' &&
    /^turkcord-float-tile-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name));

export function checkedBounds(value) {
  if (
    !value ||
    !['x', 'y', 'width', 'height'].every(
      (key) => Number.isFinite(value[key]) && Math.abs(value[key]) < 100000
    )
  )
    throw Error(msg('Açılır pencere konumu geçersiz.'));
  if (value.width < 1 || value.height < 1) throw Error(msg('Açılır pencere boyutu geçersiz.'));
  return Object.fromEntries(['x', 'y', 'width', 'height'].map((key) => [key, Math.round(value[key])]));
}

export function scaledFloatingGrip(grip, previous, next) {
  if (!grip) return null;
  const [original] = checkedShape([grip], previous);
  const x = Math.min(next.width - 1, Math.round((original.x * next.width) / previous.width));
  const y = Math.min(next.height - 1, Math.round((original.y * next.height) / previous.height));
  return {
    x,
    y,
    width: Math.min(next.width - x, Math.max(1, Math.round((original.width * next.width) / previous.width))),
    height: Math.min(
      next.height - y,
      Math.max(1, Math.round((original.height * next.height) / previous.height))
    ),
  };
}

export function constrainFloatingBounds(value, area, grip = null, pointer = null, minimumSide = 28) {
  const b = checkedBounds(value);
  const width = Math.min(area.width, Math.max(minimumSide, b.width)),
    height = Math.min(area.height, Math.max(minimumSide, b.height));
  // When entering a smaller monitor forces a resize, keep the same part
  // of the window under the user's pointer.
  if (pointer && (width !== b.width || height !== b.height)) {
    b.x = Math.round(pointer.x - ((pointer.x - b.x) * width) / b.width);
    b.y = Math.round(pointer.y - ((pointer.y - b.y) * height) / b.height);
  }
  if (grip) {
    // An expanded viewer may overlap a display edge. Retain a usable part of
    // its actual drag surface, even when the rest of the shaped window is offscreen.
    const anchor = scaledFloatingGrip(grip, b, { width, height });
    const visibleWidth = Math.min(64, anchor.width, width),
      visibleHeight = Math.min(32, anchor.height, height);
    return {
      x: Math.min(
        area.x + area.width - anchor.x - visibleWidth,
        Math.max(area.x - anchor.x - anchor.width + visibleWidth, b.x)
      ),
      y: Math.min(
        area.y + area.height - anchor.y - visibleHeight,
        Math.max(area.y - anchor.y - anchor.height + visibleHeight, b.y)
      ),
      width,
      height,
    };
  }
  return {
    x: Math.min(area.x + area.width - width, Math.max(area.x, b.x)),
    y: Math.min(area.y + area.height - height, Math.max(area.y, b.y)),
    width,
    height,
  };
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
}

function distanceSquared(point, area) {
  const dx = Math.max(0, area.x - point.x, point.x - (area.x + area.width - 1));
  const dy = Math.max(0, area.y - point.y, point.y - (area.y + area.height - 1));
  return dx * dx + dy * dy;
}

// Electron reports the desktop in DIPs, including negative origins. Do not
// multiply coordinates by the scale factor of the monitor being left.
export function floatingPlacement(value, displays, { grip, pointer, displayId, minimumSide } = {}) {
  const bounds = checkedBounds(value);
  const local = grip ? checkedShape([grip], bounds)[0] : null;
  const handle = local ? { ...local, x: bounds.x + local.x, y: bounds.y + local.y } : bounds;
  const point = pointer
    ? checkedBounds({ x: pointer.x, y: pointer.y, width: 1, height: 1 })
    : { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  if (!displays.length) throw Error(msg('Ekran bulunamadı.'));

  // Follow the pointer on a drag, even when most of the video is still on
  // another monitor. During a resize, keep the same monitor while reachable.
  let display,
    bestArea = -1,
    bestDistance = Infinity,
    covered = 0;
  for (const candidate of displays) {
    const area = overlap(handle, candidate.bounds);
    covered += area;
    const score = pointer ? 0 : area;
    const distance = distanceSquared(point, candidate.bounds);
    if (score > bestArea || (score === bestArea && distance < bestDistance)) {
      display = candidate;
      bestArea = score;
      bestDistance = distance;
    }
  }
  const prior = displays.find((candidate) => candidate.id === displayId);
  if (!pointer && prior && overlap(handle, prior.bounds)) display = prior;

  // Rehome the whole window after an unplug or a stale saved placement.
  // Normal moves can reach every physical edge, including the taskbar side.
  if (!pointer && (!covered || (displayId != null && !prior))) {
    return { display, bounds: constrainFloatingBounds(bounds, display.workArea, null, null, minimumSide) };
  }
  const next = constrainFloatingBounds(bounds, display.bounds, local, pointer && point, minimumSide);
  // A handle spanning a seam is already reachable. Clamping it to one
  // monitor would make the window jump when the cursor crosses that seam.
  if (
    covered >= handle.width * handle.height &&
    overlap(handle, display.bounds) &&
    next.width === bounds.width &&
    next.height === bounds.height
  ) {
    return { display, bounds };
  }
  return { display, bounds: next };
}

export function checkedShape(input, bounds) {
  if (!Array.isArray(input) || input.length > 160) throw Error(msg('Açılır pencere şekli geçersiz.'));
  if (!input.length) return [];
  const result = [];
  for (const raw of input) {
    const r = checkedBounds(raw),
      x = Math.max(0, r.x),
      y = Math.max(0, r.y);
    const right = Math.min(bounds.width, r.x + r.width),
      bottom = Math.min(bounds.height, r.y + r.height);
    if (right > x && bottom > y) result.push({ x, y, width: right - x, height: bottom - y });
  }
  if (!result.length) throw Error(msg('Açılır pencere şekli boş.'));
  return result;
}

// Keep the window cut-outs intact when Windows changes native bounds before
// the renderer has laid out its cells at the new size.
export function resizeFloatingShape(rects, previous, next) {
  if (!rects.length) return [];
  const scaleX = next.width / previous.width,
    scaleY = next.height / previous.height;
  const resized = rects
    .map((rect) => {
      const x = Math.round(rect.x * scaleX),
        y = Math.round(rect.y * scaleY);
      return {
        x,
        y,
        width: Math.round((rect.x + rect.width) * scaleX) - x,
        height: Math.round((rect.y + rect.height) * scaleY) - y,
      };
    })
    .filter((rect) => rect.width > 0 && rect.height > 0);
  return checkedShape(resized, next);
}
