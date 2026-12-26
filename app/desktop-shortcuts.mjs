import { msg } from './locale-format.mjs';
export const customActions = Object.freeze({
  mute: msg('Sessize al'),
  deafen: msg('Sağırlaştır'),
  quick: msg('Hızlı Geçiş'),
  settings: msg('Kullanıcı Ayarları'),
  call: msg('Sesli Arama Başlat'),
  resume: msg('Etkin ses kanalına dön'),
  server: msg('Sunucu Oluştur veya Katıl'),
  group: msg('Yeni Grup Mesajı'),
  pins: msg('Sabitlenen Mesajlar'),
  members: msg('Üye Listesini Göster'),
  mentions: msg('Bahsetmeler'),
  upload: msg('Dosya Ekle'),
});
export const defaultShortcuts = Object.freeze([
  ['Control+Comma', 'settings', msg('Kullanıcı Ayarları')],
  ['Control+KeyK', 'quick', msg('Hızlı Geçiş')],
  ['Control+Shift+KeyM', 'mute', msg('Mikrofonu aç / kapat')],
  ['Control+Shift+KeyD', 'deafen', msg('Sağırlaştır / dinle')],
  ['Control+Shift+KeyN', 'server', msg('Sunucu Oluştur veya Katıl')],
  ['Control+Shift+KeyT', 'group', msg('Yeni Grup Mesajı')],
  ['Control+BracketLeft', 'call', msg('Sesli Arama Başlat')],
  ['Control+Alt+KeyA', 'resume', msg('Etkin ses kanalına dön')],
  ['Control+KeyP', 'pins', msg('Sabitlenen Mesajlar')],
  ['Control+KeyU', 'members', msg('Üye Listesini Göster')],
  ['Control+KeyI', 'mentions', msg('Bahsetmeler')],
  ['Control+Shift+KeyU', 'upload', msg('Dosya Ekle')],
  ['Alt+ArrowLeft', 'back', msg('Geri')],
  ['Alt+ArrowRight', 'forward', msg('İleri')],
  ['Alt+ArrowUp', 'channelUp', msg('Önceki kanala geç')],
  ['Alt+ArrowDown', 'channelDown', msg('Sonraki kanala geç')],
  ['Control+Alt+ArrowUp', 'serverUp', msg('Önceki sunucuya geç')],
  ['Control+Alt+ArrowDown', 'serverDown', msg('Sonraki sunucuya geç')],
  ['Control+Slash', 'help', msg('Klavye Kısayolları')],
  ['Control+Shift+KeyH', 'help', msg('Yardım')],
]);
const modifiers = ['Control', 'Alt', 'Shift', 'Meta'];
const validCode =
  /^(?:Key[A-Z]|Digit[0-9]|Space|Control(?:Left|Right)|Alt(?:Left|Right)|Shift(?:Left|Right)|Meta(?:Left|Right)|F(?:[1-9]|1[0-2])|Arrow(?:Up|Down|Left|Right)|Comma|Period|Slash|Bracket(?:Left|Right)|Minus|Equal|Backquote|Semicolon|Quote|Backslash)$/;
export function normalizeChord(value) {
  if (typeof value !== 'string') return '';
  const parts = value.replace(/^Ctrl(?=\+)/, 'Control').split('+'),
    code = parts.pop();
  if (
    !validCode.test(code) ||
    parts.some((p) => !modifiers.includes(p)) ||
    new Set(parts).size !== parts.length
  )
    return '';
  if (parts.some((p) => code.startsWith(p) && ['Left', 'Right'].some((side) => code === p + side))) return '';
  return [...modifiers.filter((p) => parts.includes(p)), code].join('+');
}
export function keyChord(event) {
  return normalizeChord(
    [
      ...modifiers.filter(
        (modifier, i) =>
          [event.ctrlKey, event.altKey, event.shiftKey, event.metaKey][i] &&
          ![modifier + 'Left', modifier + 'Right'].includes(event.code)
      ),
      event.code,
    ].join('+')
  );
}
export function chordLabel(chord) {
  return chord
    .replaceAll('Control', 'Ctrl')
    .replaceAll(/Key([A-Z])/g, '$1')
    .replaceAll(/Digit([0-9])/g, '$1')
    .replaceAll('ArrowUp', '↑')
    .replaceAll('ArrowDown', '↓')
    .replaceAll('ArrowLeft', '←')
    .replaceAll('ArrowRight', '→')
    .replaceAll('BracketLeft', '[')
    .replaceAll('BracketRight', ']')
    .replaceAll('Comma', ',')
    .replaceAll('Slash', '/')
    .replaceAll('+', ' + ');
}
export function customBindings(prefs = {}) {
  const legacy = prefs.customBinding;
  const rows = Array.isArray(prefs.customBindings) ? prefs.customBindings : legacy ? [legacy] : [];
  const result = [];
  for (const row of rows.slice(0, 32)) {
    const action = Object.hasOwn(customActions, row?.action)
      ? row.action
      : Object.keys(customActions).find((id) => customActions[id] === row?.action);
    const key = normalizeChord(row?.key);
    if (!action || !key || result.some((binding) => binding.key === key)) continue;
    result.push({ action, key, enabled: row.enabled !== false });
  }
  return result;
}
export const acceptableCustomKey = (key) =>
  Boolean(normalizeChord(key)) && (key.includes('+') || /^F(?:[1-9]|1[0-2])$/.test(key));

// The floating shortcut can run outside Turkcord. Restrict its accelerator
// to explicit chords or function keys, never bare typing or modifier keys.
export function floatingShortcutAllowed(chord) {
  const key = normalizeChord(chord);
  return (
    /^(?:(?:Control(?:\+Alt)?|Alt)(?:\+Shift)?\+(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2]))|F(?:[1-9]|1[0-2]))$/.test(
      key
    ) &&
    !['Alt+F4', 'Control+KeyC', 'Control+KeyV', 'Control+KeyX', 'Control+KeyZ', 'Control+KeyA'].includes(key)
  );
}
export function floatingShortcutConflict(chord, media = {}, prefs = {}) {
  if (!floatingShortcutAllowed(chord))
    return msg('F1–F12 veya Ctrl ya da Alt ile birlikte bir harf veya rakam seç.');
  const key = normalizeChord(chord);
  if (media.pushToTalk && normalizeChord(media.shortcut) === key)
    return msg('Bu tuş Bas-Konuş için kullanılıyor.');
  if (
    defaultShortcuts.some(([combo]) => combo === key) ||
    customBindings(prefs).some((b) => b.enabled && b.key === key)
  )
    return msg('Bu kısayol başka bir işleme atanmış.');
  return '';
}
export function floatingAccelerator(chord) {
  if (floatingShortcutConflict(chord)) return '';
  return normalizeChord(chord).replace(/(Key|Digit)([A-Z0-9])$/, '$2');
}
export function shortcutAction(event, prefs, { editing = false, dialog = false } = {}) {
  if (event.defaultPrevented || event.repeat || event.isComposing || dialog) return null;
  const key = keyChord(event);
  const custom = customBindings(prefs).find((binding) => binding.enabled && binding.key === key);
  const action = custom?.action || defaultShortcuts.find((row) => row[0] === key)?.[1];
  if (!action) return null;
  // Preserve ordinary text transfer, browser formatting and cursor navigation.
  if (
    editing &&
    ((custom && !acceptableCustomKey(key)) ||
      !['mute', 'deafen', 'quick', 'upload', 'settings', 'help', 'server', 'group', 'resume'].includes(
        action
      ))
  )
    return null;
  return action;
}
export function adjacentIndex(length, index, direction) {
  if (!length) return -1;
  if (index < 0) return direction > 0 ? 0 : length - 1;
  return (index + direction + length) % length;
}
