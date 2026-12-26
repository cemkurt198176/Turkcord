const STORAGE_KEY = 'turkcord.settings.v1';

export const defaults = Object.freeze({
  profilePrivacy: 'shared',
  personalization: true,
  directMessages: true,
  sensitiveFriend: 'Bulanıklaştır',
  sensitiveOther: 'Bulanıklaştır',
  sensitiveChannel: 'Bulanıklaştır',
  messageRequests: true,
  friendEveryone: true,
  friendMutual: true,
  friendServer: true,
  desktopNotifications: true,
  notificationPreview: true,
  reducedMotion: false,
  saturation: 100,
  theme: 'dark',
  zoom: 100,
  fontScale: 16,
  timeFormat: '24',
  speechRate: 100,
  speechNotifications: 'never',
  widgetLimit: 5,
  hardwareAcceleration: true,
  taskbarFlash: true,
  messageSound: true,
  ringSound: true,
  buttonSoundVolume: 18,
  unreadBadge: true,
  sendButton: true,
  embeds: true,
  reactions: true,
  emojiConversion: true,
  stickerAutocomplete: true,
  typingPreview: true,
  messageDisplay: 'default',
  animateEmoji: true,
  autoplayGifs: true,
  widgetVoice: true,
  widgetMessages: true,
  overlayNotifications: true,
});

function normalizePreferences(values) {
  const volume = values.buttonSoundVolume;
  values.buttonSoundVolume = Number.isFinite(volume)
    ? Math.max(0, Math.min(100, Math.round(volume)))
    : defaults.buttonSoundVolume;
  return values;
}

export function getPreferences(storage = localStorage) {
  let stored = {};
  try {
    stored = JSON.parse(storage.getItem(STORAGE_KEY) || '{}') || {};
  } catch {}
  return normalizePreferences({ ...defaults, ...stored });
}

export function savePreferences(patch, storage = localStorage) {
  const values = normalizePreferences({ ...getPreferences(storage), ...patch });
  if (patch.friendEveryone === true) {
    values.friendMutual = true;
    values.friendServer = true;
  }
  if (patch.friendMutual === false || patch.friendServer === false) values.friendEveryone = false;
  storage.setItem(STORAGE_KEY, JSON.stringify(values));
  if (typeof window !== 'undefined') {
    applyPreferences(values);
    window.dispatchEvent(new CustomEvent('settings-change', { detail: values }));
  }
  return values;
}

const systemAppearance =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? {
        light: window.matchMedia('(prefers-color-scheme: light)'),
        reduced: window.matchMedia('(prefers-reduced-motion: reduce)'),
        forced: window.matchMedia('(forced-colors: active)'),
        contrast: window.matchMedia('(prefers-contrast: more)'),
      }
    : {};
for (const preference of Object.values(systemAppearance))
  preference.addEventListener('change', () => applyPreferences());

export function applyPreferences(prefs = getPreferences()) {
  const root = document.documentElement;
  root.dataset.settingsTheme =
    prefs.theme === 'system' ? (systemAppearance.light?.matches ? 'light' : 'dark') : prefs.theme;
  root.dataset.reducedMotion = String(
    Boolean(prefs.syncMotion ? systemAppearance.reduced?.matches : prefs.reducedMotion)
  );
  root.dataset.highContrast = String(
    Boolean(
      prefs.syncContrast
        ? systemAppearance.contrast?.matches || systemAppearance.forced?.matches
        : prefs.highContrast
    )
  );
  root.dataset.switchIndicators = String(prefs.switchIndicators === true);
  root.dataset.underlineLinks = String(Boolean(prefs.underlineLinks));
  root.dataset.settingsDensity = prefs.density || 'Varsayılan';
  root.dataset.messageDisplay = prefs.messageDisplay === 'compact' ? 'compact' : 'default';
  root.style.setProperty('--chat-text-size', prefs.fontScale + 'px');
  root.style.setProperty('--ui-saturation', prefs.saturation + '%');
  root.dataset.customMessageSpacing = String(Number.isFinite(prefs.messageGroupGap));
  if (Number.isFinite(prefs.messageGroupGap))
    root.style.setProperty('--message-group-gap', Math.max(0, Math.min(24, prefs.messageGroupGap)) + 'px');
  else root.style.removeProperty('--message-group-gap');
  root.style.zoom = prefs.zoom / 100;
}

// Detached tools use their own document, but the motion setting belongs to
// the active profile. Keep the two in sync only while the child is alive.
export function followWindowMotion(doc) {
  const root = document.documentElement;
  const apply = () => {
    doc.documentElement.dataset.reducedMotion = root.dataset.reducedMotion || 'false';
  };
  apply();
  const observer = new MutationObserver(apply);
  observer.observe(root, { attributes: true, attributeFilter: ['data-reduced-motion'] });
  doc.defaultView.addEventListener('pagehide', () => observer.disconnect(), { once: true });
}

export function incomingRoute(
  { friend = false, mutual = false, sharedServer = false, blocked = false },
  prefs
) {
  if (blocked || (!friend && (!sharedServer || !prefs.directMessages))) return 'blocked';
  return friend || mutual || !prefs.messageRequests ? 'inbox' : 'requests';
}

export function allowFriendRequest({ mutual = false, sharedServer = false, blocked = false }, prefs) {
  return (
    !blocked &&
    (prefs.friendEveryone || (prefs.friendMutual && mutual) || (prefs.friendServer && sharedServer))
  );
}

export function maskContact(kind, value) {
  return kind === 'email'
    ? '************' + value.slice(value.lastIndexOf('@'))
    : '*********' + value.slice(-4);
}

export function validAccountField(field, value) {
  if (field === 'username') return /^[a-z0-9._]{2,32}$/.test(value) && !value.includes('..');
  if (field === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
  if (field === 'phone') return /^\+?[\d\s()-]+$/.test(value) && /^\d{7,15}$/.test(value.replace(/\D/g, ''));
  return value.trim().length > 0;
}
