// Trusted main-renderer boundary. All positions are in Windows logical pixels.
export const GRID_WINDOW = 'signalhouse-float-grid';
export const MAX_FLOAT_WINDOWS = 25;
export const FLOAT_ACTIONS = Object.freeze(['bounds', 'move', 'shape', 'show', 'hide', 'close']);
export const isFloatingWindowName = (name) =>
  name === GRID_WINDOW ||
  (typeof name === 'string' &&
    /^signalhouse-float-tile-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name));

export function checkedBounds(value) {
  if (
    !value ||
    !['x', 'y', 'width', 'height'].every(
      (key) => Number.isFinite(value[key]) && Math.abs(value[key]) < 100000
    )
  )
    throw Error('Açılır pencere konumu geçersiz.');
  if (value.width < 1 || value.height < 1) throw Error('Açılır pencere boyutu geçersiz.');
  return Object.fromEntries(['x', 'y', 'width', 'height'].map((key) => [key, Math.round(value[key])]));
}

export function constrainFloatingBounds(value, area, grip = null) {
  const b = checkedBounds(value);
  const width = Math.min(area.width, Math.max(28, b.width)),
    height = Math.min(area.height, Math.max(28, b.height));
  if (grip) {
    // An expanded viewer may overlap a display edge. Retain a usable part of
    // its actual drag surface, even when the rest of the shaped window is offscreen.
    const [original] = checkedShape([grip], b);
    const x = Math.min(width - 1, Math.round((original.x * width) / b.width));
    const y = Math.min(height - 1, Math.round((original.y * height) / b.height));
    const anchor = {
      x,
      y,
      width: Math.max(1, Math.round((original.width * width) / b.width)),
      height: Math.max(1, Math.round((original.height * height) / b.height)),
    };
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

export function checkedShape(input, bounds) {
  if (!Array.isArray(input) || input.length > 160) throw Error('Açılır pencere şekli geçersiz.');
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
  if (!result.length) throw Error('Açılır pencere şekli boş.');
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
