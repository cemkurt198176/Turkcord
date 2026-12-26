// The board is an ephemeral, stream-owner sequenced object collection. All
// coordinates are normalized to the actual shared video's content rectangle.
export const MAX_BOARD_OBJECTS = 256;
export const MAX_BOARD_BYTES = 768 * 1024;
export const MAX_STROKE_POINTS = 384;
export const MAX_BOARD_PARTS = 64;
export const MAX_BOARD_PACKET = 60 * 1024;
export const MAX_BOARD_OBJECT_BYTES = 16 * 1024;
export const MAX_ERASURE_PATHS = 40;
export const MAX_ERASURE_POINTS = 160;
export const MAX_ERASURE_TOTAL_POINTS = 640;
export const STROKE_TOOLS = Object.freeze(['pen', 'brush', 'highlighter']);
export const BRUSH_PRESETS = Object.freeze([
  'pencil',
  'ink',
  'round',
  'flat',
  'calligraphy',
  'marker',
  'airbrush',
  'spray',
  'chalk',
]);
// Older peers render the standard preset and can still edit the stroke.
export const BRUSH_TIPS = Object.freeze({
  brushpen: 'ink',
  charcoal: 'chalk',
  bristle: 'flat',
  wash: 'airbrush',
});
export const SHAPE_TOOLS = Object.freeze(['line', 'arrow', 'rectangle', 'ellipse', 'text']);
const tools = new Set([...STROKE_TOOLS, ...SHAPE_TOOLS]);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const id = (value) => typeof value === 'string' && uuid.test(value);
const counter = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0x7fffffff;
const coordinate = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
const round = (value) => Math.round(value * 10000) / 10000;
// Every committed edit replaces an object. Cache only immutable, validated
// objects so a drag across many strokes never re-encodes all existing ink.
const objectBytes = new WeakMap();

// Erasure coordinates live in an object's own padded reference frame. The
// frame travels with a shape as its geometry moves or resizes.
export function cleanBoardErasure(value) {
  if (
    !plain(value) ||
    !Number.isFinite(value.rx) ||
    !Number.isFinite(value.ry) ||
    value.rx < 0.0001 ||
    value.ry < 0.0001 ||
    value.rx > 8 ||
    value.ry > 8 ||
    !Array.isArray(value.points) ||
    value.points.length < 1 ||
    value.points.length > MAX_ERASURE_POINTS
  )
    return null;
  const points = [];
  for (const p of value.points) {
    if (!Array.isArray(p) || p.length !== 2 || p.some((n) => !Number.isFinite(n) || n < -64 || n > 65))
      return null;
    points.push(p.map(round));
  }
  return { rx: round(value.rx), ry: round(value.ry), points };
}

export function cleanBoardObject(value) {
  if (
    !plain(value) ||
    !id(value.id) ||
    !tools.has(value.type) ||
    typeof value.color !== 'string' ||
    !/^#[a-fA-F0-9]{6}$/.test(value.color) ||
    !Number.isFinite(value.width) ||
    value.width < 0.0005 ||
    value.width > 0.12 ||
    !Array.isArray(value.points) ||
    value.points.length < 1 ||
    value.points.length > MAX_STROKE_POINTS
  )
    return null;
  const points = [];
  for (const point of value.points) {
    if (
      !Array.isArray(point) ||
      point.length < 2 ||
      point.length > 3 ||
      !coordinate(point[0]) ||
      !coordinate(point[1]) ||
      (point.length === 3 && !coordinate(point[2]))
    )
      return null;
    points.push([round(point[0]), round(point[1]), round(point[2] ?? 0.5)]);
  }
  if (!STROKE_TOOLS.includes(value.type) && points.length !== 2) return null;
  if (
    value.type === 'text' &&
    (typeof value.text !== 'string' ||
      value.text.length > 280 ||
      !value.text.trim() ||
      /[\u0000-\u0008\u000b-\u001f]/.test(value.text))
  )
    return null;
  const object = {
    id: value.id,
    type: value.type,
    color: value.color.toLowerCase(),
    width: round(value.width),
    points,
    ...(value.type === 'text' ? { text: value.text } : {}),
  };
  if (value.stroke !== undefined) {
    if (!STROKE_TOOLS.includes(value.type) || !id(value.stroke)) return null;
    object.stroke = value.stroke;
  }
  if (value.preset !== undefined) {
    if (!STROKE_TOOLS.includes(value.type) || !BRUSH_PRESETS.includes(value.preset)) return null;
    object.preset = value.preset;
  }
  if (value.tip !== undefined) {
    if (
      typeof value.tip !== 'string' ||
      !Object.hasOwn(BRUSH_TIPS, value.tip) ||
      BRUSH_TIPS[value.tip] !== object.preset
    )
      return null;
    object.tip = value.tip;
  }
  if (value.penPressure === true && STROKE_TOOLS.includes(value.type)) object.penPressure = true;
  if (value.opacity !== undefined) {
    if (!Number.isFinite(value.opacity) || value.opacity < 0.1 || value.opacity > 1) return null;
    object.opacity = round(value.opacity);
  }
  if (value.erasures !== undefined) {
    if (!Array.isArray(value.erasures) || value.erasures.length > MAX_ERASURE_PATHS) return null;
    const masks = value.erasures.map(cleanBoardErasure);
    if (
      masks.some((mask) => !mask) ||
      masks.reduce((sum, mask) => sum + mask.points.length, 0) > MAX_ERASURE_TOTAL_POINTS
    )
      return null;
    if (masks.length) object.erasures = masks;
  }
  const bytes = byteLength(object);
  if (bytes > MAX_BOARD_OBJECT_BYTES) return null;
  for (const point of points) Object.freeze(point);
  Object.freeze(points);
  if (object.erasures) {
    for (const mask of object.erasures) {
      for (const point of mask.points) Object.freeze(point);
      Object.freeze(mask.points);
      Object.freeze(mask);
    }
    Object.freeze(object.erasures);
  }
  objectBytes.set(object, bytes);
  return Object.freeze(object);
}

export function cleanBoardEdit(value) {
  if (!plain(value)) return null;
  let edit = null;
  if (value.action === 'delete' && id(value.id)) edit = { action: 'delete', id: value.id };
  if (value.action === 'put') {
    const object = cleanBoardObject(value.object);
    if (object) edit = { action: 'put', object };
  }
  if (value.action === 'mask' && id(value.id)) {
    const mask = cleanBoardErasure(value.mask);
    if (mask) edit = { action: 'mask', id: value.id, mask };
  }
  if (!edit) return null;
  if (Object.hasOwn(value, 'expect')) {
    const expect = value.expect === null ? null : cleanBoardObject(value.expect),
      target = edit.object?.id || edit.id;
    if (value.expect !== null && (!expect || expect.id !== target)) return null;
    edit.expect = expect;
  }
  return edit;
}

export function cleanBoardAnnouncement(value) {
  if (
    !plain(value) ||
    !counter(value.serial) ||
    !counter(value.revision) ||
    !(value.epoch === null || id(value.epoch))
  )
    return null;
  if (value.epoch === null && value.revision !== 0) return null;
  return {
    serial: value.serial,
    epoch: value.epoch,
    revision: value.revision,
    ...(value.epoch && typeof value.inkInVideo === 'boolean' ? { inkInVideo: value.inkInVideo } : {}),
  };
}

export function cleanBoardPacket(packet) {
  if (!plain(packet) || typeof packet.type !== 'string') return null;
  if (packet.type === 'state') {
    const state = cleanBoardAnnouncement(packet);
    return state ? { type: 'state', ...state } : null;
  }
  if (!counter(packet.serial) || !id(packet.epoch)) return null;
  const base = { type: packet.type, serial: packet.serial, epoch: packet.epoch };
  if (packet.type === 'request') return base;
  if (packet.type === 'reject') return id(packet.op) ? { ...base, op: packet.op } : null;
  if (packet.type === 'submit' || packet.type === 'commit') {
    const edit = cleanBoardEdit(packet.edit);
    if (!id(packet.op) || !edit) return null;
    if (packet.type === 'commit') {
      if (edit.action === 'mask') return null;
      const before = packet.before === null ? null : cleanBoardObject(packet.before),
        target = edit.object?.id || edit.id;
      if (
        !counter(packet.revision) ||
        packet.revision === 0 ||
        (packet.before !== null && (!before || before.id !== target))
      )
        return null;
      return { ...base, op: packet.op, edit, revision: packet.revision, before };
    }
    return { ...base, op: packet.op, edit };
  }
  if (packet.type === 'preview') {
    const object = cleanBoardObject(packet.object);
    return object ? { ...base, object } : null;
  }
  if (packet.type === 'snapshot') {
    if (
      !counter(packet.revision) ||
      !counter(packet.index) ||
      !counter(packet.count) ||
      packet.count < 1 ||
      packet.count > MAX_BOARD_PARTS ||
      packet.index >= packet.count ||
      !Array.isArray(packet.objects) ||
      packet.objects.length > MAX_BOARD_OBJECTS
    )
      return null;
    const objects = packet.objects.map(cleanBoardObject);
    if (objects.some((object) => !object) || byteLength(objects) > MAX_BOARD_PACKET) return null;
    return { ...base, revision: packet.revision, index: packet.index, count: packet.count, objects };
  }
  return null;
}

export function validBoardSignal(data) {
  return (
    plain(data) &&
    data.kind === 'board' &&
    id(data.from) &&
    id(data.to) &&
    cleanBoardPacket(data.packet) !== null &&
    byteLength(data) <= MAX_BOARD_PACKET
  );
}

export function boardBytes(objects) {
  // JSON array brackets and the comma between consecutive items use one byte each.
  let bytes = 2,
    separator = 0;
  for (const object of objects) {
    bytes += separator + (objectBytes.get(object) ?? byteLength(object));
    separator = 1;
  }
  return bytes;
}
export function applyBoardEdit(objects, edit) {
  const id = edit.object?.id || edit.id;
  if (
    Object.hasOwn(edit, 'expect') &&
    JSON.stringify(objects.get(id) || null) !== JSON.stringify(edit.expect)
  )
    return false;
  if (edit.action === 'delete') {
    objects.delete(edit.id);
    return true;
  }
  const prior = objects.get(id);
  let object = edit.object;
  if (edit.action === 'mask') {
    if (!prior) return false;
    const masks = prior.erasures || [];
    const encoded = JSON.stringify(edit.mask);
    if (masks.some((mask) => JSON.stringify(mask) === encoded)) return true;
    object = cleanBoardObject({ ...prior, erasures: [...masks, edit.mask] });
    if (!object) return false;
  }
  if (!prior && objects.size >= MAX_BOARD_OBJECTS) return false;
  objects.set(id, object);
  if (boardBytes(objects.values()) <= MAX_BOARD_BYTES) return true;
  if (prior) objects.set(prior.id, prior);
  else objects.delete(id);
  return false;
}

// Each packet fits comfortably within Iroh's bounded signalling envelope.
export function splitBoardSnapshot(objects) {
  const parts = [[]];
  let size = 2;
  for (const object of objects) {
    const bytes = byteLength(object) + 1;
    if (size + bytes > 32 * 1024 && parts.at(-1).length) {
      parts.push([]);
      size = 2;
    }
    parts.at(-1).push(object);
    size += bytes;
  }
  return parts;
}
