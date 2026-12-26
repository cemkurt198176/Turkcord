import { t, getLanguage, msg } from './i18n.js';
// Message addresses are meaningful only inside a profile that already has the conversation.
export function messageAddress(scope, messageId) {
  return 'turkcord://message/' + [...scope.split('/'), messageId].map(encodeURIComponent).join('/');
}

export function parseMessageAddress(text) {
  if (!text.startsWith('turkcord://message/')) return;
  const parts = text.slice('turkcord://message/'.length).split('/');
  try {
    const values = parts.map(decodeURIComponent);
    if (values.some((value) => !value || value.length > 128 || /[/\\?#\s]/.test(value))) return;
    const [kind, id, third, fourth] = values;
    if (kind === 'dm' && values.length === 3)
      return { scope: 'dm/' + id, route: { type: 'home', conversationId: id, messageId: third } };
    if (kind === 'server' && values.length === 4)
      return {
        scope: ['server', id, third].join('/'),
        route: { type: 'server', serverId: id, channelId: third, messageId: fourth },
      };
  } catch {
    /* Invalid percent encoding in pasted text. */
  }
}

const clocks = new Map();
export function messageTime(timestamp, preference) {
  const format = ['12', '24'].includes(preference) ? preference : 'auto';
  const cacheKey = getLanguage() + format;
  if (!clocks.has(cacheKey)) {
    const options = { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' };
    if (format !== 'auto') options.hourCycle = format === '12' ? 'h12' : 'h23';
    clocks.set(cacheKey, new Intl.DateTimeFormat(getLanguage(), options));
  }
  return clocks.get(cacheKey).format(timestamp);
}

export const notificationModes = [msg('Tüm Mesajlar'), msg('Yalnızca @bahsetmeler'), msg('Hiçbiri')];
export const muteDurations = [
  ['15', msg('15 dakika')],
  ['60', msg('1 saat')],
  ['180', msg('3 saat')],
  ['480', msg('8 saat')],
  ['1440', msg('24 saat')],
  ['always', msg('Ben açana kadar')],
];
export function muted(value, now = Date.now()) {
  return value === true || (Number.isFinite(value) && value > now);
}
export function muteExpiry(duration, now = Date.now()) {
  if (!muteDurations.some(([id]) => id === duration)) throw Error(t('Geçersiz susturma süresi.'));
  return duration === 'always' ? true : now + Number(duration) * 60000;
}
export function serverAlertsEnabled(room, channelId, mentioned, now = Date.now()) {
  if (!room) return true;
  if (muted(room.muted, now) || muted(room.mutedChannels?.[channelId], now)) return false;
  const mode = room.notificationOverrides?.[channelId] || room.notifications;
  return mode !== 'Hiçbiri' && (mode !== 'Yalnızca @bahsetmeler' || mentioned);
}
export function notificationMention(text, username, room) {
  const targets =
    String(text || '')
      .match(/@[\p{L}\p{N}_.-]+/gu)
      ?.map((token) => token.slice(1).toLowerCase()) || [];
  return (
    Boolean(username && targets.includes(username.toLowerCase())) ||
    Boolean(
      room &&
        !room.notificationOptions?.suppressEveryone &&
        targets.some((token) => token === 'everyone' || token === 'here')
    )
  );
}

export function spoilerPreview(text) {
  return String(text || '').replace(/\|\|([\s\S]+?)\|\|/g, '▰▰▰');
}

const forwardPrefix = '↪ İletildi\n';
export function forwardedContent(text) {
  if (text === forwardPrefix.trimEnd()) return '';
  return typeof text === 'string' && text.startsWith(forwardPrefix) ? text.slice(forwardPrefix.length) : null;
}
export function forwardText(text, note = '') {
  const content = forwardedContent(text) ?? String(text || '');
  const caption = String(note || '').trim();
  return forwardPrefix + (caption ? caption + '\n\n' : '') + content;
}

export function ignoredPerson(person, preferences) {
  if (!person || !Array.isArray(preferences.ignoredUsers)) return false;
  const keys = [person.id, person.username].filter(Boolean).map((s) => s.toLowerCase());
  return preferences.ignoredUsers.some((s) => typeof s === 'string' && keys.includes(s.trim().toLowerCase()));
}

export function navigateMenu(event, menu) {
  const items = [...menu.querySelectorAll('button:not(:disabled)')];
  if (!items.length) return;
  const index = items.indexOf(document.activeElement);
  const next = {
    Home: 0,
    End: items.length - 1,
    ArrowDown: (index + 1) % items.length,
    ArrowUp: (index - 1 + items.length) % items.length,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next].focus();
}
// Match compact peer links before inline underlining: base64url identifiers
// can themselves contain pairs of underscores.
export function splitChatFormatting(text) {
  return String(text || '').split(
    /(tc:\/\/f\/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])|tc:\/\/s\/[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|`[^`\n]+`)/g
  );
}
