import { t } from './i18n.js';
import { emblems } from './brand.js';

export const MAX_SPACE_ICON_URI = 24 * 1024;
export const MAX_SPACE_ICON_DIMENSION = 256;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_SOURCE_DIMENSION = 8192;
const emblemIds = new Set(['', ...emblems.map(([, id]) => id)]);
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const defaultColor = '#583739';

const text = (bytes, offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));

// Validate the raster header and its dimensions before it is handed to a
// browser decoder. The actual input size is bounded separately. No URLs, SVG,
// or arbitrary asset paths are part of the network icon format.
function dimensions(type, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'image/png') {
    if (
      bytes.length < 33 ||
      view.getUint32(0) !== 0x89504e47 ||
      view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 ||
      text(bytes, 12, 4) !== 'IHDR'
    )
      return null;
    return [view.getUint32(16), view.getUint32(20)];
  }
  if (type === 'image/gif') {
    if (bytes.length < 14 || !['GIF87a', 'GIF89a'].includes(text(bytes, 0, 6))) return null;
    return [view.getUint16(6, true), view.getUint16(8, true)];
  }
  if (type === 'image/jpeg') {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    for (let offset = 2; offset + 3 < bytes.length; ) {
      if (bytes[offset++] !== 0xff) return null;
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) return null;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) return null;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker))
        return length >= 8 ? [view.getUint16(offset + 5), view.getUint16(offset + 3)] : null;
      offset += length;
    }
    return null;
  }
  if (type === 'image/webp') {
    if (
      bytes.length < 25 ||
      text(bytes, 0, 4) !== 'RIFF' ||
      text(bytes, 8, 4) !== 'WEBP' ||
      view.getUint32(4, true) !== bytes.length - 8
    )
      return null;
    const chunk = text(bytes, 12, 4),
      length = view.getUint32(16, true);
    if (length + 20 > bytes.length) return null;
    if (chunk === 'VP8X' && length === 10 && bytes.length >= 30) {
      const u24 = (offset) => bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
      return [u24(24) + 1, u24(27) + 1];
    }
    if (chunk === 'VP8L' && length >= 5 && bytes[20] === 0x2f) {
      const packed = view.getUint32(21, true);
      return [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
    }
    if (
      chunk === 'VP8 ' &&
      length >= 10 &&
      bytes.length >= 30 &&
      bytes[23] === 0x9d &&
      bytes[24] === 1 &&
      bytes[25] === 0x2a
    )
      return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
  }
  return null;
}

function validDimensions(type, bytes, max) {
  const size = dimensions(type, bytes);
  return size && size.every((value) => Number.isInteger(value) && value >= 1 && value <= max) ? size : null;
}

function safePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pixels = false;
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const length = view.getUint32(offset),
      kind = text(bytes, offset + 4, 4),
      end = offset + 12 + length;
    if (end > bytes.length || ['acTL', 'fcTL', 'fdAT'].includes(kind)) return false;
    if (kind === 'IDAT' && length) pixels = true;
    if (kind === 'IEND') return pixels && length === 0 && end === bytes.length;
    offset = end;
  }
  return false;
}

function safeGif(bytes, [width, height]) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const palette = (flags) => (flags & 128 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let offset = 13 + palette(bytes[10]),
    frames = 0;
  function blocks() {
    while (offset < bytes.length) {
      const size = bytes[offset++];
      if (!size) return true;
      offset += size;
    }
    return false;
  }
  while (offset < bytes.length) {
    const kind = bytes[offset++];
    if (kind === 0x3b) return frames > 0 && offset === bytes.length;
    if (kind === 0x21) {
      if (offset >= bytes.length) return false;
      offset++;
      if (!blocks()) return false;
      continue;
    }
    if (kind !== 0x2c || offset + 9 >= bytes.length || ++frames > 120) return false;
    const x = view.getUint16(offset, true),
      y = view.getUint16(offset + 2, true),
      w = view.getUint16(offset + 4, true),
      h = view.getUint16(offset + 6, true);
    if (!w || !h || x + w > width || y + h > height) return false;
    offset += 9 + palette(bytes[offset + 8]);
    if (offset >= bytes.length || bytes[offset] < 2 || bytes[offset] > 8) return false;
    offset++;
    if (!blocks()) return false;
  }
  return false;
}

function safeWebp(bytes, [width, height]) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pixels = false;
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const kind = text(bytes, offset, 4),
      length = view.getUint32(offset + 4, true),
      start = offset + 8,
      end = start + length + (length % 2);
    if (end > bytes.length || ['ANIM', 'ANMF'].includes(kind)) return false;
    if (kind === 'VP8X' && (length !== 10 || bytes[start] & 2)) return false;
    if (kind === 'VP8 ' || kind === 'VP8L') {
      if (pixels) return false;
      let actual;
      if (
        kind === 'VP8 ' &&
        length >= 10 &&
        bytes[start + 3] === 0x9d &&
        bytes[start + 4] === 1 &&
        bytes[start + 5] === 0x2a
      )
        actual = [view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff];
      if (kind === 'VP8L' && length >= 5 && bytes[start] === 0x2f) {
        const packed = view.getUint32(start + 1, true);
        actual = [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
      }
      if (!actual || actual[0] !== width || actual[1] !== height) return false;
      pixels = true;
    }
    offset = end;
    if (offset === bytes.length) return pixels;
  }
  return false;
}

function dataParts(uri, maxLength) {
  if (typeof uri !== 'string' || uri.length > maxLength) return null;
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    if (btoa(binary) !== match[2]) return null;
    return { type: match[1], bytes: Uint8Array.from(binary, (ch) => ch.charCodeAt(0)) };
  } catch {
    return null;
  }
}

export function validSpaceIcon(uri) {
  if (uri === '') return true;
  const data = dataParts(uri, MAX_SPACE_ICON_URI);
  if (!data) return false;
  const size = validDimensions(data.type, data.bytes, MAX_SPACE_ICON_DIMENSION);
  if (!size) return false;
  if (data.type === 'image/png') return safePng(data.bytes);
  if (data.type === 'image/gif') return safeGif(data.bytes, size);
  if (data.type === 'image/webp') return safeWebp(data.bytes, size);
  return data.bytes.at(-2) === 0xff && data.bytes.at(-1) === 0xd9;
}

export function cleanAppearanceFields(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !emblemIds.has(value.emblem) ||
    !validSpaceIcon(value.icon) ||
    (value.icon && value.emblem) ||
    typeof value.color !== 'string' ||
    !/^#[a-f0-9]{6}$/.test(value.color)
  )
    throw Error(t('Sunucu simgesi veya görünümü geçersiz.'));
  return { emblem: value.emblem, icon: value.icon, color: value.color };
}

export function cleanSpaceAppearance(value) {
  if (!Number.isSafeInteger(value?.rev) || value.rev < 1) throw Error(t('Sunucu simgesi sürümü geçersiz.'));
  return { rev: value.rev, ...cleanAppearanceFields(value) };
}

// Revisions are space-wide, independent of each channel's membership revision.
// The tie-break is deterministic even if a signing owner supplied conflicting
// documents with the same appearance revision.
export function newestAppearance(prior, next) {
  if (!next) return prior;
  if (
    !prior ||
    next.rev > prior.rev ||
    (next.rev === prior.rev && JSON.stringify(next) > JSON.stringify(prior))
  )
    return next;
  return prior;
}

async function thumbnail(url) {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    throw Error(t('Görsel okunamadı.'));
  }
  const width = image.naturalWidth,
    height = image.naturalHeight,
    source = Math.min(width, height);
  if (!source || width > MAX_SOURCE_DIMENSION || height > MAX_SOURCE_DIMENSION)
    throw Error(t('Görsel boyutları çok büyük.'));
  const canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d');
  for (const size of [256, 192, 128, 96, 64]) {
    const side = Math.min(source, size);
    canvas.width = canvas.height = side;
    ctx.drawImage(image, (width - source) / 2, (height - source) / 2, source, source, 0, 0, side, side);
    for (const quality of [0.88, 0.72, 0.55, 0.42]) {
      const result = canvas.toDataURL('image/webp', quality);
      if (validSpaceIcon(result)) return result;
    }
  }
  throw Error(t('Simge aktarım boyutuna sığmıyor.'));
}

export async function readSpaceIcon(file) {
  if (!file || !imageTypes.has(file.type)) throw Error(t('PNG, JPEG, WebP veya GIF biçiminde bir simge seç.'));
  if (file.size > MAX_SOURCE_BYTES) throw Error(t('Sunucu simgesi dosyası en fazla 8 MB olabilir.'));
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!validDimensions(file.type, bytes, MAX_SOURCE_DIMENSION))
    throw Error(t('Görsel biçimi veya boyutları geçersiz.'));
  const url = URL.createObjectURL(file);
  try {
    if (
      file.type === 'image/gif' &&
      (bytes.length * 4) / 3 + 32 <= MAX_SPACE_ICON_URI &&
      validDimensions(file.type, bytes, MAX_SPACE_ICON_DIMENSION)
    ) {
      const image = new Image();
      image.src = url;
      await image.decode();
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(Error(t('Görsel okunamadı.')));
        reader.readAsDataURL(file);
      });
      if (validSpaceIcon(data)) return data;
    }
    return await thumbnail(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Previously stored larger icons are rendered locally as before. Publish a
// bounded thumbnail for peers without re-writing or losing the owner's file.
export async function replicatedAppearance(meta = {}) {
  let icon = '';
  if (validSpaceIcon(meta.icon)) icon = meta.icon;
  else if (meta.icon) {
    const data = dataParts(meta.icon, Math.ceil((MAX_SOURCE_BYTES * 4) / 3) + 40);
    if (data && validDimensions(data.type, data.bytes, MAX_SOURCE_DIMENSION)) {
      try {
        icon = await thumbnail(meta.icon);
      } catch {}
    }
  }
  return cleanAppearanceFields({
    icon,
    emblem: !icon && emblemIds.has(meta.emblem) ? meta.emblem : '',
    color:
      typeof meta.color === 'string' && /^#[a-f0-9]{6}$/i.test(meta.color)
        ? meta.color.toLowerCase()
        : defaultColor,
  });
}
