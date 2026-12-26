import { t } from './i18n.js';
export const FRIEND_LINK_PREFIX = 'tc://f/';
export const SPACE_LINK_PREFIX = 'tc://s/';
const SHORT_ALPHABET = '[0-9A-HJKMNP-TV-Z]';
export function shortPeerCode(value, prefix) {
  if (typeof value !== 'string') return null;
  const normal = value.trim().toUpperCase().replaceAll('-', '');
  return new RegExp('^' + prefix + SHORT_ALPHABET + '{12}$').test(normal)
    ? normal.slice(prefix.length)
    : null;
}
export function shortPeerLink(prefix, code) {
  if (!new RegExp('^' + SHORT_ALPHABET + '{12}$').test(code)) throw Error(t('Kısa bağlantı kodu geçersiz.'));
  return prefix + '-' + code.slice(0, 6) + '-' + code.slice(6);
}

function encodeHex(hex) {
  const bytes = hex.match(/../g).map((pair) => Number.parseInt(pair, 16));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function decodeHex(code, byteLength) {
  if (
    typeof code !== 'string' ||
    code.length !== Math.ceil((byteLength * 8) / 6) ||
    !/^[A-Za-z0-9_-]+$/.test(code)
  )
    throw Error(t('Bağlantı kodu geçersiz.'));
  const base = code.replaceAll('-', '+').replaceAll('_', '/');
  const hex = Array.from(atob(base), (byte) => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  if (hex.length !== byteLength * 2 || encodeHex(hex) !== code) throw Error(t('Bağlantı kodu geçersiz.'));
  return hex;
}

export function friendLink(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error(t('Arkadaş kimliği geçersiz.'));
  return FRIEND_LINK_PREFIX + encodeHex(id);
}
export function friendIdentity(link) {
  if (!link.startsWith(FRIEND_LINK_PREFIX)) throw Error(t('Arkadaş bağlantısı geçersiz.'));
  return decodeHex(link.slice(FRIEND_LINK_PREFIX.length), 32);
}

export function spaceLink(id) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw Error(t('Alan kimliği geçersiz.'));
  return SPACE_LINK_PREFIX + encodeHex(id.replaceAll('-', ''));
}
export function spaceIdentity(link) {
  if (!link.startsWith(SPACE_LINK_PREFIX)) throw Error(t('Alan bağlantısı geçersiz.'));
  const hex = decodeHex(link.slice(SPACE_LINK_PREFIX.length), 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export const isFriendLink = (link) =>
  typeof link === 'string' &&
  (link.startsWith(FRIEND_LINK_PREFIX) ||
    link.startsWith('turkcord:friend:') ||
    Boolean(shortPeerCode(link, 'TC')));
export const isSpaceLink = (link) =>
  typeof link === 'string' &&
  (link.startsWith(SPACE_LINK_PREFIX) ||
    link.startsWith('turkcord://join/') ||
    Boolean(shortPeerCode(link, 'TS')));
