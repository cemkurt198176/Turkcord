// Owns the Windows process, application origins and privileged operations.
// All renderer commands enter through a session-checked IPC handler.

const {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  protocol,
  session,
  Notification,
  Tray,
  Menu,
  safeStorage,
  shell,
  screen,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  statSync,
} = require('node:fs');

const { LocalAccounts } = require('./accounts.cjs');
const { createProfileMigration } = require('./profile-compat.cjs');
const { captureStillAvailable, appResource, createDiagnostics } = require('./desktop-safety.cjs');
const { createUpdater, confirmStartup, previousInstalledVersion, unreadReleaseNotes } = require('./updates.cjs');
const updateConfig = require('./update-config.json');
let accounts, updater, profileMigration;
let origin = 'app://login.turkcord';
const appRoot = path.join(__dirname, 'app');
const portableRoot = process.defaultApp ? __dirname : path.dirname(process.execPath);
const qaPath = process.argv.find((arg) => arg.startsWith('--test-profile='));
const dataDir = qaPath
  ? path.resolve(qaPath.slice('--test-profile='.length))
  : path.join(portableRoot, 'data');
const backgroundTest = Boolean(qaPath && process.argv.includes('--background-test-window'));
const testFloatingVisible = backgroundTest && process.env.TURKCORD_TEST_FLOATING === 'visible';
const liveMarker = dataDir + '.running.pid';
function backupActive() {
  try {
    return Boolean(statSync(dataDir + '.backup.lock', { throwIfNoEntry: false }));
  } catch {
    return true;
  }
}
if (backupActive()) {
  app.exit(0);
  return;
}
mkdirSync(dataDir, { recursive: true });

app.setPath('userData', dataDir);
app.setPath('sessionData', path.join(dataDir, 'web'));
app.setAppUserModelId('Turkcord.Desktop');
const { formatMessage, languages } = require('./app/locale-format.mjs');
const languageCodes = new Set(languages.map(({ code }) => code));
const nativeCatalogs = new Map();
const nativeConfig = path.join(dataDir, 'desktop.json');
const existingInstall = existsSync(nativeConfig) || existsSync(path.join(dataDir, 'accounts.json')) || process.argv.includes('--updated');
let desktopPrefs = {};
try {
  desktopPrefs = JSON.parse(readFileSync(nativeConfig, 'utf8'));
} catch {}
function currentLanguage() {
  return languageCodes.has(desktopPrefs.language) ? desktopPrefs.language : 'en';
}
function t(key, vars) {
  const code = currentLanguage();
  if (!nativeCatalogs.has(code)) {
    try {
      nativeCatalogs.set(code, JSON.parse(readFileSync(path.join(appRoot, 'locales', code + '.json'), 'utf8')));
    } catch { nativeCatalogs.set(code, {}); }
  }
  return formatMessage(nativeCatalogs.get(code), code, key, vars);
}
if (desktopPrefs.hardwareAcceleration === false) app.disableHardwareAcceleration();
const iconFiles = {
  Varsayılan: 'mark',
  'Varyant 1': 'variation1',
  'Varyant 2': 'variation2',
  'Varyant 3': 'variation3',
  Aurora: 'variation1',
  Kömür: 'variation2',
  Günbatımı: 'variation3',
};
function iconPath() {
  return path.join(appRoot, 'assets', 'brand', (iconFiles[desktopPrefs.appIcon] || 'mark') + '.ico');
}
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);
const types = {
  '.html': 'text/html;charset=utf-8',
  '.css': 'text/css;charset=utf-8',
  '.js': 'text/javascript;charset=utf-8',
  '.mjs': 'text/javascript;charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};
let mainWindow;
let callPopout;
const floatingWindows = new Map();
const { SourceWindows } = require('./native/whiteboard/source-window.cjs');
let sourceBoard;
const capturedSources = new Map();
const activeShareAudio = new Map();
const { openAudioCapture } = require('./native/share-audio/capture.cjs');
const supportsShareAudio = process.platform === 'win32' &&
  Number(require('node:os').release().split('.')[2]) >= 20348 &&
  existsSync(path.join(__dirname, 'native', 'share-audio', 'ShareAudio.exe'));
function closeShareAudio(token) {
  activeShareAudio.get(token)?.close();
  activeShareAudio.delete(token);
}
function clearCaptures() {
  for (const token of activeShareAudio.keys()) closeShareAudio(token);
  capturedSources.clear();
}
app.on('before-quit', clearCaptures);
const recordEvent = createDiagnostics(dataDir, app.getVersion());
function recordStability(event, details) {
  if (quitting || !app.isReady()) return;
  void recordEvent(event, details, {
    displayCount: screen.getAllDisplays().length,
    call: callRendering,
    sharing: capturedSources.size > 0,
    hardwareAcceleration: desktopPrefs.hardwareAcceleration !== false,
  });
}
const { outsideDisplays } = require('./app/share-preview.mjs');
const callWindows = () =>
  [['main', mainWindow], ['turkcord-call', callPopout], ...floatingWindows].filter(
    ([, win]) => win && !win.isDestroyed()
  );
let trackDisplayCoverage = false,
  lastPreviewCoverage = '';
function reportPreviewCoverage() {
  if (!trackDisplayCoverage || !mainWindow || mainWindow.isDestroyed()) return;
  const displays = screen.getAllDisplays();
  const coverage = Object.fromEntries(
    callWindows().map(([name, win]) => [name, outsideDisplays(win.getBounds(), displays)])
  );
  const signature = JSON.stringify(coverage);
  if (signature === lastPreviewCoverage) return;
  lastPreviewCoverage = signature;
  mainWindow.webContents.send('share-preview-coverage', coverage);
}
const floatingRegions = new WeakMap();
const pendingFloatingRegions = new WeakMap();
const floatingPlacements = new WeakMap();
let displayRefresh;
const {
  isFloatingWindowName,
  BRUSH_WINDOW,
  BRUSH_SIDE,
  brushWindowOptions,
  MAX_FLOAT_WINDOWS,
  FLOAT_ACTIONS,
  floatingPlacement,
  scaledFloatingGrip,
  checkedShape,
  resizeFloatingShape,
} = require('./app/floating-native-contract.mjs');
const { floatingAccelerator } = require('./app/desktop-shortcuts.mjs');
const { buttonSoundClips } = require('./app/button-sound-groups.js');
let registeredToggle = '';
function clearFloatingShortcut() {
  if (registeredToggle) globalShortcut.unregister(registeredToggle);
  registeredToggle = '';
}
function setFloatingShortcut(chord) {
  const accelerator = callRendering && !quitting && floatingAccelerator(chord);
  if (accelerator && accelerator === registeredToggle) return true;
  clearFloatingShortcut();
  if (!accelerator) return false;
  const epoch = sessionEpoch;
  try {
    const success = globalShortcut.register(accelerator, () => {
      if (
        epoch !== sessionEpoch ||
        !callRendering ||
        registeredToggle !== accelerator ||
        !mainWindow ||
        mainWindow.isDestroyed()
      )
        return;
      mainWindow.webContents.send('floating-shortcut-pressed', chord);
    });
    if (success) registeredToggle = accelerator;
    return success;
  } catch {
    return false;
  }
}
let visibilityRevision = 0,
  minimizeRevision = 0,
  visibilityTimer,
  callRendering = false;
function windowVisibility() {
  const available = mainWindow && !mainWindow.isDestroyed(),
    active = BrowserWindow.getFocusedWindow();
  const auxiliaryFocused = Boolean(
    active &&
      (sourceBoard?.owns(active) || [...floatingWindows.values()].includes(active) || active === callPopout)
  );
  return {
    revision: visibilityRevision,
    minimizeRevision,
    visible: Boolean(available && mainWindow.isVisible() && !mainWindow.isMinimized()),
    focused: Boolean(available && mainWindow.isFocused()),
    auxiliaryFocused,
  };
}
function queueWindowVisibility() {
  // Windows may activate the owner briefly during a tool-window focus transfer.
  // Read the settled foreground window once for the whole group.
  clearTimeout(visibilityTimer);
  visibilityTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    visibilityRevision++;
    mainWindow.webContents.send('window-visibility-change', windowVisibility());
  }, 32);
}
function syncFloatingThrottling() {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.setBackgroundThrottling(
      !backgroundTest &&
        !callRendering &&
        ![...floatingWindows.values()].some(
          (win) => !win.isDestroyed() && win.isVisible() && !win.isMinimized()
        )
    );
}
function floatingState(win, display) {
  const bounds = win.getBounds();
  if (!display) {
    // The OS may have moved a window independently, e.g. Win+Shift+Arrow.
    const previous = floatingPlacements.get(win);
    const displays = screen.getAllDisplays();
    if (previous && displays.length && bounds.width > 0 && bounds.height > 0) {
      const grip = scaledFloatingGrip(previous.grip, previous.bounds, bounds);
      display = floatingPlacement(bounds, displays, { grip, displayId: previous.displayId }).display;
    } else display = screen.getDisplayMatching(bounds);
  }
  return {
    ...bounds,
    displayId: display.id,
    displayBounds: display.bounds,
    workArea: display.workArea,
    visible: win.isVisible() && !win.isMinimized(),
  };
}
function placeFloatingWindow(win, displays, requested, options) {
  if (win === floatingWindows.get(BRUSH_WINDOW)) {
    requested = { ...requested, width: BRUSH_SIDE, height: BRUSH_SIDE };
    options = { ...options, grip: null, minimumSide: BRUSH_SIDE };
  }
  const { bounds, display } = floatingPlacement(requested, displays, options);
  const previous = win.getBounds();
  if (
    previous.x !== bounds.x ||
    previous.y !== bounds.y ||
    previous.width !== bounds.width ||
    previous.height !== bounds.height
  ) {
    win.setBounds(bounds);
  }
  // Windows can round sizes when crossing differently scaled monitors.
  const actual = floatingState(win, display);
  const grip = scaledFloatingGrip(options.grip, requested, actual);
  floatingPlacements.set(win, { bounds: actual, grip, displayId: display.id });
  if (previous.width !== actual.width || previous.height !== actual.height) {
    applyFloatingRegion(win);
  }
  return actual;
}
function applyFloatingRegion(win) {
  if (win.isDestroyed()) return;
  const region = floatingRegions.get(win);
  if (!region) return;
  // A transient native region failure must not tear down the call. A fresh
  // shape arrives on the next renderer layout, restore or monitor change.
  try {
    const bounds = win.getBounds();
    if (bounds.width < 1 || bounds.height < 1) return;
    // Windows switches the native window's scale when its body crosses a
    // monitor, which may be later than the pointer. The shape is in DIPs.
    const { scaleFactor } = screen.getDisplayMatching(bounds);
    if (
      region.scaleFactor === scaleFactor &&
      region.width === bounds.width &&
      region.height === bounds.height
    )
      return;
    win.setShape(resizeFloatingShape(region.rects, region.bounds, bounds));
    region.scaleFactor = scaleFactor;
    region.width = bounds.width;
    region.height = bounds.height;
  } catch (error) {
    console.warn('Küçük pencere şekli uygulanamadı.', error.message);
  }
}
function restoreFloatingRegion(win, reset = false) {
  const region = floatingRegions.get(win);
  if (!region) return;
  if (reset) region.scaleFactor = null;
  if (pendingFloatingRegions.has(win)) return;
  const timer = setTimeout(() => {
    if (!win.isDestroyed()) applyFloatingRegion(win);
    pendingFloatingRegions.delete(win);
  }, 40);
  pendingFloatingRegions.set(win, timer);
}
function reportFloatingState(name, win, bounds) {
  syncFloatingThrottling();
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() && !win.isDestroyed())
    mainWindow.webContents.send('floating-window-state', {
      name,
      visible: win.isVisible() && !win.isMinimized(),
      minimized: win.isMinimized(),
      bounds,
    });
}
function queueFloatingDisplayRefresh() {
  // Hotplug and DPI changes often arrive in a burst while Windows is still
  // moving windows. Reconcile once, without showing hidden tiles or restarting media.
  clearTimeout(displayRefresh);
  if (!floatingWindows.size || quitting) return;
  displayRefresh = setTimeout(() => {
    if (quitting) return;
    const displays = screen.getAllDisplays();
    if (!displays.length) return;
    for (const [name, win] of floatingWindows) {
      if (win.isDestroyed()) continue;
      try {
        const bounds = win.getBounds();
        const previous = floatingPlacements.get(win);
        const grip = scaledFloatingGrip(previous?.grip, previous?.bounds, bounds);
        const actual = placeFloatingWindow(win, displays, bounds, { grip, displayId: previous?.displayId });
        restoreFloatingRegion(win, true);
        reportFloatingState(name, win, actual);
      } catch (error) {
        console.warn('Küçük pencere konumu yenilenemedi.', error.message);
      }
    }
  }, 120);
}
function floatingWindowAction(input) {
  const { name, action } = input || {};
  if (!isFloatingWindowName(name) || !FLOAT_ACTIONS.includes(action))
    throw Error(t('Açılır pencere işlemi geçersiz.'));
  const win = floatingWindows.get(name);
  if (!win || win.isDestroyed()) {
    if (action === 'hide' || action === 'close') return null;
    throw Error(t('Açılır pencere kapalı.'));
  }
  switch (action) {
    case 'bounds':
      return floatingState(win);
    case 'move':
      return placeFloatingWindow(win, screen.getAllDisplays(), input.bounds, {
        grip: input.grip,
        pointer: input.pointer,
        displayId: input.userResize === true ? floatingPlacements.get(win)?.displayId : undefined,
      });
    case 'shape': {
      const bounds = win.getBounds(),
        rects = checkedShape(input.rects, bounds);
      const placement = floatingPlacements.get(win);
      if (placement && input.grip !== undefined) {
        placement.grip = input.grip ? checkedShape([input.grip], bounds)[0] : null;
        placement.bounds = bounds;
      }
      floatingRegions.set(win, { bounds, rects });
      applyFloatingRegion(win);
      return true;
    }
    case 'show':
      // Background QA can exercise child DOMs without putting a topmost window
      // on the user's desktop. Native visibility tests explicitly opt in on their
      // isolated Win32 desktop.
      if (!backgroundTest || testFloatingVisible) {
        win.showInactive();
        if (win.isMinimized()) win.restore();
        applyFloatingRegion(win);
        restoreFloatingRegion(win, true);
      }
      syncFloatingThrottling();
      return floatingState(win);
    case 'hide':
      win.hide();
      syncFloatingThrottling();
      return floatingState(win);
    case 'close':
      win.close();
      return true;
  }
}
let quitting = false;
let sessionEpoch = 0;
let tracing = false;
let tray = null;
let showOnReady = false;
function showMain() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showOnReady = true;
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (backgroundTest) mainWindow.showInactive();
  else {
    mainWindow.show();
    mainWindow.focus();
  }
}
function desktopBehavior() {
  return {
    startup: desktopPrefs.startup === true,
    startMinimized: desktopPrefs.startMinimized === true,
    closeToTray: desktopPrefs.closeToTray !== false,
    minimizeToTray: desktopPrefs.minimizeToTray === true,
  };
}
function writeDesktopPrefs(patch) {
  const next = { ...desktopPrefs, ...patch };
  writeFileSync(nativeConfig + '.tmp', JSON.stringify(next), { flush: true });
  renameSync(nativeConfig + '.tmp', nativeConfig);
  desktopPrefs = next;
}
function refreshTrayMenu() {
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: t('Turkcord’u aç'), click: showMain },
    { type: 'separator' },
    { label: t('Turkcord’dan çık'), click: () => app.quit() },
  ]));
}
function installTray() {
  try {
    tray = new Tray(iconPath());
    tray.setToolTip('Turkcord');
    refreshTrayMenu();
    tray.on('click', showMain);
  } catch {
    tray?.destroy();
    tray = null;
  }
}

app.on('before-quit', () => {
  quitting = true;
  clearFloatingShortcut();
});
function navigationReplaced(error) {
  return (
    quitting ||
    !mainWindow ||
    mainWindow.isDestroyed() ||
    error?.errno === -3 ||
    error?.code === 'ERR_ABORTED'
  );
}
function startupFailure(error) {
  if (navigationReplaced(error) && (quitting || error?.errno === -3 || error?.code === 'ERR_ABORTED')) return;
  const code = String(error?.code || error?.errno || error?.name || 'STARTUP').slice(0, 40);
  dialog.showErrorBox(
    'Turkcord',
    t('Uygulama başlatılamadı ({code}). Taşınabilir uygulama dosyalarını ve data klasörüne yazma iznini kontrol et.', { code })
  );
  app.quit();
}
const offeredSources = new Map();
const selfCaptureOnly = Boolean(qaPath && process.argv.includes('--capture-self-only'));
let catalogGeneration = 0;
let pendingSource = null;
const fromApp = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === 'app:' && !u.username && !u.password && u.host === accounts.host;
  } catch {
    return false;
  }
};
function trusted(event) {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame
  )
    return false;
  const url = event.senderFrame.url;
  return fromApp(url) && new URL(url).pathname === (accounts.active ? '/index.html' : '/login.html');
}
function ipc(name, fn, access = 'unlocked') {
  ipcMain.handle(name, async (event, ...args) => {
    if (
      !trusted(event) ||
      (access === 'unlocked' && !accounts.active) ||
      (access === 'locked' && accounts.active)
    )
      throw Error(t('Bu işlem oturumunuzda kullanılamıyor.'));
    try {
      return await fn(...args);
    } catch (error) {
      const message = error?.message;
      const localized = typeof message === 'string' ? t(message) : message;
      if (localized !== message) throw new Error(localized, { cause: error });
      throw error;
    }
  });
}
let embedded = null;
const directoryUrl = qaPath
  ? process.env.TURKCORD_TEST_COORDINATION_URL || ''
  : require('./native/transport/coordination-config.json').url;
async function reserveUsername(account, recovery) {
  const { PeerLedger } = require('./peer-ledger.cjs');
  const { CoordinationClient } = require('./native/transport/coordination.cjs');
  const vault = accounts.vault;
  const ledger = new PeerLedger(path.join(dataDir, 'peers', account.id, 'identity.sqlite'), {
    name: account.name,
    openDatabase: (file) => vault.openDatabase(file),
    protect: (value) => vault.protect(value),
    unprotect: (value) => vault.unprotect(value),
  });
  try {
    if (recovery) ledger.restoreIdentity(recovery.pem, recovery.code);
    const client = new CoordinationClient(directoryUrl, ledger, { allowLocal: Boolean(qaPath) });
    await client.claim(account.username);
    return ledger.id;
  } finally {
    ledger.close();
  }
}
function network() {
  if (!accounts.active) throw Error(t('Önce oturum aç.'));
  if (!embedded) {
    const { PeerNetwork } = require('./peer-network.cjs');
    const vault = accounts.vault;
    const testOptions = qaPath
      ? {
          coordinationUrl: directoryUrl,
          ...(process.env.TURKCORD_RELAY_MODE === 'disabled'
            ? { relayMode: 'disabled', discovery: false }
            : {}),
          ...(process.env.TURKCORD_TEST_COORDINATION_URL
            ? {
                coordinationUrl: process.env.TURKCORD_TEST_COORDINATION_URL,
                allowLocalCoordination: true,
                forceHttpsRelay: process.env.TURKCORD_TEST_FORCE_HTTPS_RELAY === '1',
              }
            : {}),
        }
      : {};
    const manager = new PeerNetwork(
      path.join(dataDir, 'peers', accounts.active.id),
      accounts.identity,
      {
        openDatabase: (file) => vault.openDatabase(file),
        protect: (bytes) => vault.protect(bytes),
        unprotect: (bytes) => vault.unprotect(bytes),
      },
      { ...testOptions, usernameOwner: accounts.active.usernameOwner }
    );
    embedded = manager;
    manager.on('event', (value) => {
      if (embedded === manager && mainWindow && !mainWindow.isDestroyed() && accounts.active)
        mainWindow.webContents.send('peer-event', value);
    });
  }
  return embedded;
}
function stopNetwork() {
  const prior = embedded;
  embedded = null;
  prior?.close();
}
app.on('before-quit', stopNetwork);
const wolfJam = require('./wolfjam.cjs')({
  BrowserWindow, session, closed:key => mainWindow?.webContents.send('wolfjam-closed',key),
});
app.on('before-quit', () => wolfJam.stop());
let protectCapture = false;
let closeBrowserStore;
const legacyStorageReady = Promise.withResolvers();
let closeHistory;
function loadSession() {
  closeBrowserStore?.();
  closeHistory?.();
  wolfJam.reset();
  clearFloatingShortcut();
  sourceBoard?.reset();
  clearCaptures();
  trackDisplayCoverage = false;
  lastPreviewCoverage = '';
  sessionEpoch++;
  callRendering = false;
  void updater?.activityChanged();
  syncFloatingThrottling();
  stopNetwork();
  for (const child of BrowserWindow.getAllWindows()) if (child !== mainWindow) child.destroy();
  catalogGeneration++;
  offeredSources.clear();
  pendingSource = null;
  if (!accounts.active) {
    protectCapture = false;
    mainWindow?.setContentProtection(false);
  }
  origin = 'app://' + accounts.host;
  const target = origin + (accounts.active ? '/index.html' : '/login.html');
  setImmediate(async () => {
    if (!mainWindow) return;
    try {
      await mainWindow.loadURL(target);
      mainWindow?.webContents.navigationHistory.clear();
    } catch (error) {
      if (navigationReplaced(error)) return;
      accounts.lock();
      origin = 'app://' + accounts.host;
      try {
        await mainWindow.loadURL(origin + '/login.html');
      } catch (fallback) {
        startupFailure(fallback);
      }
    }
  });
}
function registerDesktop() {
  closeBrowserStore = require('./native/storage/browser-store.cjs').registerBrowserStore({
    ipcMain, directory: dataDir, translate: t,
    trustedProfile: event => trusted(event) && accounts.active?.id,
    openDatabase: file => accounts.vault.openDatabase(file),
  });
  app.once('before-quit', closeBrowserStore);
  const browserMarker = id => path.join(dataDir, 'peers', id, 'browser-vault-ready');
  ipc('profile-storage-migration-start', () => fs.rm(browserMarker(accounts.active.id), { force: true }));
  ipc('profile-storage-migration-finish', async () => {
    const id = accounts.active.id, epoch = sessionEpoch, origin = 'app://' + accounts.host;
    await legacyStorageReady.promise;
    if (epoch !== sessionEpoch || accounts.active?.id !== id) throw Error(t('Oturum değişti.'));
    const marker = browserMarker(id);
    if (existsSync(marker)) return;
    const ses = mainWindow.webContents.session;
    await ses.clearStorageData({ origin, storages: ['localstorage', 'indexdb'] });
    ses.flushStorageData();
    require('./native/storage/compact.cjs').request(dataDir);
    if (epoch !== sessionEpoch || accounts.active?.id !== id) throw Error(t('Oturum değişti.'));
    const pending = marker + '.tmp';
    await fs.writeFile(pending, '1', { flush: true });
    await fs.rename(pending, marker);
  });
  const version = app.getVersion();
  const previous = desktopPrefs.lastReleaseShown || previousInstalledVersion(portableRoot, process.argv);
  const notes = unreadReleaseNotes(version, previous, existingInstall);
  let releaseCard = notes.length ? { version, notes } : null;
  if (!existingInstall && !previous) writeDesktopPrefs({ lastReleaseShown: version });
  else if (releaseCard && previous && !desktopPrefs.lastReleaseShown) {
    // Keep the starting point even if a tray launch outlives the installer's staging directory.
    writeDesktopPrefs({ lastReleaseShown: previous });
  }
  ipc('release-notes-get', () => releaseCard, 'any');
  ipc('release-notes-shown', (shown) => {
    if (releaseCard?.version === shown) {
      writeDesktopPrefs({ lastReleaseShown: version });
      releaseCard = null;
    }
  }, 'any');
  if (!languageCodes.has(desktopPrefs.language)) {
    writeDesktopPrefs({ language: accounts.state.accounts.length ? 'tr' : 'en' });
  }
  // Locale must be known before the very first labels are drawn, including on the locked screen.
  ipcMain.on('desktop-language-read', (event) => {
    event.returnValue = trusted(event) ? currentLanguage() : 'en';
  });
  ipc('desktop-language-set', (code) => {
    if (!languageCodes.has(code)) return false;
    if (code !== currentLanguage()) {
      writeDesktopPrefs({ language: code });
      refreshTrayMenu();
      mainWindow.webContents.send('desktop-language-changed', code);
    }
    return true;
  }, 'any');
  // Both login and the main document can show the same update. Only a
  // packaged app outside a test profile can contact the public feed.
  if (
    !process.defaultApp &&
    !qaPath &&
    process.platform === 'win32' &&
    process.arch === 'x64' &&
    updateConfig.repository
  ) {
    updater = createUpdater({
      config: updateConfig,
      current: app.getVersion(),
      folder: dataDir,
      failed: process.argv.includes('--update-failed'),
      automatic: true,
      inCall: () => callRendering || capturedSources.size > 0,
      quit: () => app.quit(),
      notify: (state) => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed())
          mainWindow.webContents.send('update-state', state);
      },
    });
  }
  ipc('update-get', () => updater?.get() ?? { phase: 'idle' }, 'any');
  ipc('update-later', () => updater?.later() ?? { phase: 'idle' }, 'any');
  ipc('update-install', () => updater?.install() ?? { phase: 'idle' }, 'any');

  const { registerHistoryIpc } = require('./sync-ipc.cjs');
  ipc('peer-run', (op, arg) => {
    if (['exportIdentity', 'restoreIdentity'].includes(op))
      throw Error(t('Kimlik dosyası iletişim kutusunu kullan.'));
    return network().command(op, arg);
  });
  ipc('peer-retire', async (password) => {
    const epoch = sessionEpoch;
    await accounts.verifyActivePassword(password);
    if (epoch !== sessionEpoch) throw Error(t('Oturum değişti.'));
    return network().retire();
  });
  ipc('peer-save-identity', async () => {
    const epoch = sessionEpoch;
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: 'Turkcord-identity.pem',
      filters: [{ name: t('Şifreli kimlik'), extensions: ['pem'] }],
    });
    if (canceled || epoch !== sessionEpoch) return null;
    const result = await network().command('exportIdentity');
    await fs.writeFile(filePath, result.pem, { mode: 0o600 });
    return result.recoveryCode;
  });
  ipc('peer-open-identity', async (code) => {
    const epoch = sessionEpoch;
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: t('Şifreli kimlik'), extensions: ['pem'] }],
    });
    if (canceled || epoch !== sessionEpoch) return false;
    const file = filePaths[0];
    if ((await fs.stat(file)).size > 4096) throw Error(t('Kimlik dosyası çok büyük.'));
    const pem = await fs.readFile(file, 'utf8');
    if (epoch !== sessionEpoch) return false;
    await network().command('restoreIdentity', { pem, recoveryCode: code });
    return true;
  });
  closeHistory = registerHistoryIpc({
    ipcMain,
    dataDir,
    openDatabase: (file) => accounts.vault.openDatabase(file),
    networkFor: () => embedded,
    accountFor: (event) => (trusted(event) ? accounts.active?.id : null),
    identityFor: (event) => (trusted(event) && accounts.active ? accounts.identity : null),
  });
  app.on('before-quit', closeHistory);
  ipc(
    'remember-state',
    () => ({
      available: accounts.canRemember,
      enabled: Boolean(accounts.active && accounts.rememberedProfile() === accounts.active.id),
    }),
    'any'
  );
  // Only the effective click level is needed before a profile is unlocked.
  ipc('login-button-volume', () => desktopPrefs.buttonSoundVolume ?? 18, 'locked');
  ipcMain.on('login-audio-muted', event => {
    event.returnValue = trusted(event) && !accounts.active ? desktopPrefs.loginAudioMuted ?? null : null;
  });
  ipc('set-login-audio-muted', muted => writeDesktopPrefs({ loginAudioMuted: muted === true }), 'locked');
  ipc('remember-set', (enabled) => accounts.remember(enabled === true));
  const { captureProfileTrace, traceExportName, exportProfileTrace } = require('./native/storage/profile-trace.cjs');
  ipc('performance-trace', async () => {
    if (tracing) throw Error(t('Bir performans kaydı zaten çalışıyor.'));
    const epoch = sessionEpoch;
    tracing = true;
    try {
      return await captureProfileTrace(accounts.vault, mainWindow.webContents.debugger, () => epoch === sessionEpoch && !!accounts.active);
    } finally {
      tracing = false;
    }
  });
  ipc('reveal-performance-trace', async () => {
    const epoch = sessionEpoch;
    const filename = traceExportName(accounts.vault);
    if (!filename) return;
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath('documents'), filename),
    });
    if (canceled || epoch !== sessionEpoch || !accounts.active) return;
    exportProfileTrace(accounts.vault, filePath);
    shell.showItemInFolder(filePath);
  });
  ipc('desktop-behavior', desktopBehavior);
  ipc('set-desktop-behavior', (key, value) => {
    if (!Object.hasOwn(desktopBehavior(), key) || typeof value !== 'boolean')
      throw Error(t('Geçersiz pencere ayarı.'));
    if (!tray && (key === 'closeToTray' || key === 'minimizeToTray') && value)
      throw Error(t('Bildirim alanı simgesi kullanılamıyor.'));
    if (key === 'startup' && !qaPath)
      app.setLoginItemSettings({ openAtLogin: value, path: process.execPath });
    writeDesktopPrefs({ [key]: value });
    return desktopBehavior();
  });
  ipc('account-status', () => ({
    ...accounts.status,
    usernames: accounts.profiles.filter(item => !item.legacy).map(item => item.username),
  }), 'locked');
  ipc('accounts', () => ({ active: accounts.active.id, items: [accounts.identity] }));
  ipc('account-start', () => accounts.identity);
  ipc('account-describe', (name, username) => accounts.describe(name, username));
  ipc('password-change', (current, next) => accounts.changePassword(current, next));
  ipc('account-lock', () => {
    accounts.lock();
    loadSession();
  });
  ipc(
    'account-open',
    async (choice) => {
      switch (choice?.mode) {
        case 'recover': {
          const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
            properties: ['openFile'],
            filters: [{ name: t('Turkcord kimlik yedeği'), extensions: ['pem'] }],
          });
          if (canceled) throw Error(t('Kimlik yedeği seçilmedi.'));
          if ((await fs.stat(filePaths[0])).size > 4096) throw Error(t('Kimlik dosyası çok büyük.'));
          await accounts.register(choice.name, choice.username, choice.password, {
            pem: await fs.readFile(filePaths[0], 'utf8'),
            code: choice.code,
          });
          break;
        }
        case 'create':
          await accounts.register(choice.name, choice.username, choice.password);
          break;
        case 'login':
          await accounts.login(choice.username, choice.password);
          break;
        case 'upgrade':
          await accounts.enroll(choice.code, choice.name, choice.username, choice.password);
          break;
        default:
          throw Error(t('Geçersiz oturum işlemi.'));
      }
      try {
        accounts.vault.prepareStorage(accounts.active);
        await profileMigration.migrate(accounts.host);
        accounts.remember(choice.remember === true);
      } catch (error) {
        accounts.lock();
        throw error;
      }
      loadSession();
    },
    'locked'
  );
  ipc('preferences', (p) => {
    const protect = p.streamer === true && p.streamerHideWindow === true;
    if (protect !== protectCapture) {
      protectCapture = protect;
      for (const win of BrowserWindow.getAllWindows())
        win.setContentProtection(Boolean(protect || sourceBoard.privateTools(win)));
      sourceBoard.publishInk(sourceBoard.ready && sourceBoard.bounds);
    }
    const appIcon = Object.hasOwn(iconFiles, p.appIcon) ? p.appIcon : 'Varsayılan';
    const hardwareAcceleration = p.hardwareAcceleration !== false;
    const buttonSoundVolume = Number.isFinite(p.buttonSoundVolume)
      ? Math.max(0, Math.min(100, p.buttonSoundVolume))
      : 18;
    if (
      desktopPrefs.hardwareAcceleration === hardwareAcceleration &&
      desktopPrefs.appIcon === appIcon &&
      desktopPrefs.buttonSoundVolume === buttonSoundVolume
    )
      return;
    const iconChanged = desktopPrefs.appIcon !== appIcon;
    writeDesktopPrefs({ hardwareAcceleration, appIcon, buttonSoundVolume });
    if (iconChanged) {
      mainWindow.setIcon(iconPath());
      tray?.setImage(iconPath());
    }
  });
  ipc('notify', (details) => {
    if (mainWindow.isFocused()) return;
    if (details.flash === true) mainWindow.flashFrame(true);
    if (details.toast === true && Notification.isSupported()) {
      const notification = new Notification({
        title: String(details.title || 'Turkcord').slice(0, 100),
        body: String(details.body || '').slice(0, 240),
        icon: iconPath(),
        silent: true,
      });
      notification.on('click', showMain);
      notification.show();
    }
  });
  ipc('floating-shortcut', setFloatingShortcut);
  ipc('wolfjam-open', (video,seconds,key) => {
    if (!callRendering) throw Error('No voice call');
    return wolfJam.open(video,seconds,key);
  });
  ipc('wolfjam-show', () => callRendering && wolfJam.show());
  ipc('wolfjam-sample', video => callRendering ? wolfJam.sample(video) : null);
  ipc('wolfjam-stop', () => wolfJam.stop());
  ipc('call-rendering', (active) => {
    callRendering = active === true;
    void updater?.activityChanged();
    syncFloatingThrottling();
    if (!callRendering) {
      wolfJam.stop();
      clearFloatingShortcut();
      trackDisplayCoverage = false;
      lastPreviewCoverage = '';
    }
  });
  ipc('window-visibility', windowVisibility, 'any');
  ipc('floating-window', floatingWindowAction);
  ipc('source-board', async (action, token, draw) => {
    if (action === 'release') {
      closeShareAudio(token);
      capturedSources.delete(token);
      void updater?.activityChanged();
      trackDisplayCoverage = [...capturedSources.values()].some((s) => s.id.startsWith('screen:'));
      if (!trackDisplayCoverage) lastPreviewCoverage = '';
      return;
    }
    if (action === 'prepare') {
      const source = capturedSources.get(token);
      const lease = require('node:crypto').randomUUID();
      return source && sourceBoard.prepare({ ...source, token: lease }) ? lease : null;
    }
    if (action === 'start') return sourceBoard.start(token);
    if (action === 'filter-start') return sourceBoard.startFilter(token, draw || {});
    if (action === 'filter-commit') return sourceBoard.commitFilter(token);
    if (action === 'filter-rate' && sourceBoard.filter?.token === token && Number.isFinite(draw)) {
      sourceBoard.filter.transport?.setFrameRate?.(Math.min(120, Math.max(1, Math.round(draw))));
      return;
    }
    if (action === 'filter-stop') {
      sourceBoard.endFilter(token);
      return true;
    }
    if (action === 'mode') sourceBoard.mode(token, draw);
    if (action === 'controls') sourceBoard.setControls(token, draw);
    if (action === 'floating-tools') sourceBoard.setFloatingTools(token, draw);
    if (action === 'move-floating-tools') sourceBoard.moveFloatingTools(token, draw);
    if (action === 'ink') sourceBoard.setInk(token, draw);
    if (action === 'tools-image') return sourceBoard.toolsImage(token);
    if (
      action === 'copy-image' &&
      sourceBoard.ready &&
      sourceBoard.source?.token === token &&
      !protectCapture
    ) {
      if (!(draw instanceof Uint8Array) || draw.length < 33 || draw.length > 64 * 1024 * 1024) return false;
      const bytes = Buffer.from(draw.buffer, draw.byteOffset, draw.byteLength);
      if (
        bytes.readUInt32BE(0) !== 0x89504e47 ||
        bytes.readUInt32BE(4) !== 0x0d0a1a0a ||
        bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 64 * 1024 * 1024
      )
        return false;
      const { nativeImage, clipboard } = require('electron'),
        image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return false;
      clipboard.writeImage(image);
      return true;
    }
    if (action === 'close' && sourceBoard.source?.token === token) sourceBoard.reset();
  });
  ipc(
    'window-action',
    (action) => {
      if (action === 'toggleCallPopoutTop') {
        if (!accounts.active || !callPopout || callPopout.isDestroyed())
          throw Error(t('Açık arama penceresi yok.'));
        callPopout.setAlwaysOnTop(!callPopout.isAlwaysOnTop());
        return callPopout.isAlwaysOnTop();
      }
      if (action === 'quit') app.quit();
      if (action === 'close') mainWindow.close();
      if (action === 'minimize') mainWindow.minimize();
      if (action === 'restore' && accounts.active) showMain();
      if (action === 'maximize') {
        mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
      }
      if (action === 'fullscreen') mainWindow.setFullScreen(!mainWindow.isFullScreen());
    },
    'any'
  );
  ipc('sources', async (kind) => {
    if (!['window', 'screen'].includes(kind)) return [];
    const ticket = ++catalogGeneration;
    offeredSources.clear();
    pendingSource = null;
    let sources;
    if (selfCaptureOnly) {
      sources =
        kind === 'window'
          ? [
              {
                id: mainWindow.getMediaSourceId(),
                name: 'Turkcord',
                thumbnail: backgroundTest
                  ? null
                  : (await mainWindow.webContents.capturePage()).resize({ width: 480 }),
              },
            ]
          : [];
    } else {
      sources = await desktopCapturer.getSources({
        types: [kind],
        thumbnailSize: { width: 480, height: 270 },
      });
    }
    if (ticket !== catalogGeneration) return [];
    for (const s of sources)
      offeredSources.set(s.id, {
        id: s.id,
        name: s.name,
        displayId: String(s.display_id || ''),
        time: Date.now(),
      });
    const appViews = new Map();
    for (const [name, win] of callWindows()) appViews.set(win.getMediaSourceId().split(':')[1], name);
    const ownWindows = new Set(BrowserWindow.getAllWindows().map(w => w.getMediaSourceId().split(':')[1]));
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      image: s.thumbnail?.toDataURL() || '',
      systemAudio: supportsShareAudio && !selfCaptureOnly && !(kind === 'window' && ownWindows.has(s.id.split(':')[1])),
      audioUnavailableReason: kind === 'window' && ownWindows.has(s.id.split(':')[1]) ? 'own-window' :
        (!supportsShareAudio || selfCaptureOnly ? 'unsupported-system' : undefined),
      captureView: kind === 'screen' ? 'display' : appViews.get(s.id.split(':')[1]) || null,
      captureDisplayId: kind === 'screen' ? String(s.display_id || '') : null,
    }));
  });
  ipc('select-source', (id) => {
    const offer = offeredSources.get(id);
    if (!offer || Date.now() - offer.time > 120000 || !captureStillAvailable(offer, screen.getAllDisplays()))
      throw new Error(t('Paylaşım kaynağını yeniden seç.'));
    pendingSource = {
      ...offer,
      time: Date.now(),
      token: require('node:crypto').randomUUID(),
    };
    offeredSources.clear();
    return pendingSource.token;
  });
  ipc('forget-sources', () => {
    catalogGeneration++;
    offeredSources.clear();
    pendingSource = null;
  });
  ipc('share-audio-start', async token => {
    const source = capturedSources.get(token);
    // The source is fixed for the lifetime of the video grant, including when
    // the sharer explicitly enables audio later from the live share menu.
    if (!source || !supportsShareAudio || selfCaptureOnly || activeShareAudio.has(token) ||
        activeShareAudio.size >= 2) return false;
    const capture = openAudioCapture(source.id);
    activeShareAudio.set(token, capture);
    try {
      await capture.ready;
      return activeShareAudio.get(token) === capture;
    } catch {
      if (activeShareAudio.get(token) === capture) closeShareAudio(token);
      return false;
    }
  });
  ipc('share-audio-read', token => activeShareAudio.get(token)?.read() ?? null);
  ipc('share-audio-stop', token => closeShareAudio(token));
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const choice = pendingSource;
    pendingSource = null;
    if (
      !accounts.active ||
      !choice ||
      !request.frame ||
      request.frame !== mainWindow?.webContents.mainFrame ||
      !fromApp(request.frame.url) ||
      Date.now() - choice.time > 10000 ||
      !captureStillAvailable(choice, screen.getAllDisplays())
    ) {
      callback(null);
      return;
    }
    const video = { id: choice.id, name: choice.name };
    // The Electron callback must be completed exactly once, even if a window
    // closes during the subsequent preview update.
    callback({ video });
    capturedSources.set(choice.token, choice);
    if (capturedSources.size > 16) {
      const oldest = capturedSources.keys().next().value;
      closeShareAudio(oldest);
      capturedSources.delete(oldest);
    }
    if (choice.id.startsWith('screen:')) trackDisplayCoverage = true;
    reportPreviewCoverage();
  });
}
async function serveMedia(file, request, contentType) {
  const { size } = await fs.stat(file);
  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  };
  const range = request.headers.get('Range');
  let start = 0,
    end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const invalid = () =>
      new Response(null, { status: 416, headers: { ...headers, 'Content-Range': 'bytes */' + size } });
    if (!match || (!match[1] && !match[2])) return invalid();
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (!Number.isSafeInteger(start) || start < 0 || start >= size || end < start) return invalid();
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  headers['Content-Length'] = String(end - start + 1);
  // These two shipped assets are small. A bounded Buffer avoids handing Electron
  // a Node stream whose cancellation can race a reload or a change of login origin.
  let body = null;
  if (request.method !== 'HEAD') {
    const bytes = await fs.readFile(file);
    body = bytes.subarray(start, end + 1);
  }
  return new Response(body, { status: range ? 206 : 200, headers });
}
async function start() {
  const { ProfileVault, ready } = require('./peer-vault.cjs');
  await ready;
  accounts = new LocalAccounts(
    dataDir,
    process.platform === 'win32' ? safeStorage : null,
    new ProfileVault(dataDir),
    qaPath && !directoryUrl ? null : reserveUsername
  );
  profileMigration = createProfileMigration(dataDir, accounts.profiles);
  accounts.restore();
  if (accounts.active) accounts.vault.prepareStorage(accounts.active);
  origin = 'app://' + accounts.host;
  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU' && details.reason !== 'clean-exit') recordStability('gpu', details);
  });
  screen.on('display-removed', (_event, display) => {
    recordStability('display-removed');
    // Screen indices can be reassigned. Discard stale picker offers and
    // retire only the removed monitor. Leave other calls and shares intact.
    catalogGeneration++;
    for (const [id] of offeredSources) if (id.startsWith('screen:')) offeredSources.delete(id);
    if (pendingSource?.id.startsWith('screen:')) pendingSource = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('display-removed', String(display.id));
    }
  });
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, queueFloatingDisplayRefresh);
    screen.on(event, reportPreviewCoverage);
  }
  const gateFiles = new Set([
    'login.html',
    'i18n.js',
    'locale-format.mjs',
    ...languages.map(({ code }) => 'locales/' + code + '.json'),
    'login.js',
    'login.css',
    'interactions.css',
    'button-sounds.js',
    'button-sound-groups.js',
    ...Object.values(buttonSoundClips).flat(),
    'update-ui.js',
    'whats-new.js',
    'update.css',
    'assets/brand/mark.svg',
    'assets/brand/login.webm',
    'assets/brand/poster.webp',
    'assets/brand/startup.mp3',
  ]);
  protocol.handle('app', async (request) => {
    const transfer = profileMigration.page(request.url);
    if (transfer) return transfer;
    if (!fromApp(request.url)) return new Response('', { status: 403 });
    try {
      const name = decodeURIComponent(new URL(request.url).pathname).slice(1) || 'index.html';
      if (!accounts.active && !gateFiles.has(name)) return new Response('', { status: 403 });
      const file = appResource(appRoot, name);
      if (!file) return new Response('', { status: 403 });
      const ext = path.extname(file);
      if (!types[ext]) return new Response('', { status: 404 });
      if (name === 'assets/brand/login.webm' || name === 'assets/brand/startup.mp3')
        return await serveMedia(file, request, types[ext]);
      return new Response(await fs.readFile(file), {
        headers: { 'Content-Type': types[ext], 'X-Content-Type-Options': 'nosniff' },
      });
    } catch {
      return new Response('', { status: 404 });
    }
  });
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, cb) => cb({ cancel: true })
  );
  const permitted = new Set([
    'media',
    'display-capture',
    'speaker-selection',
    'notifications',
    'fullscreen',
    'clipboard-sanitized-write',
  ]);
  ses.setPermissionRequestHandler((wc, p, cb, d) =>
    cb(
      Boolean(
        accounts.active &&
          wc &&
          wc === mainWindow?.webContents &&
          fromApp(d.requestingUrl || wc.getURL()) &&
          permitted.has(p)
      )
    )
  );
  ses.setPermissionCheckHandler((wc, p, url) =>
    Boolean(
      accounts.active &&
        wc &&
        wc === mainWindow?.webContents &&
        fromApp(url || wc.getURL()) &&
        permitted.has(p)
    )
  );
  sourceBoard = new SourceWindows(screen, {
    privacy: () => protectCapture,
    createFilter: (options) => {
      const { startFilteredDisplay } = require('./native/whiteboard/filtered-display.cjs');
      return startFilteredDisplay({ ...options, target: mainWindow.webContents.mainFrame });
    },
    onFilterEnd: (lease) => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send('source-board-filter-ended', lease);
    },
    onInkInVideo: (lease, visible) => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send('source-board-ink', lease, visible);
    },
  });
  registerDesktop();
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 690,
    minHeight: 510,
    frame: false,
    show: false,
    backgroundColor: '#1a1a1e',
    title: 'Turkcord',
    webPreferences: {
      backgroundThrottling: !backgroundTest,
      disableHtmlFullscreenWindowResize: backgroundTest,
      autoplayPolicy: 'no-user-gesture-required',
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      zoomFactor: 0.9,
    },
  });
  if (backgroundTest) mainWindow.setPosition(-16000, -16000);
  mainWindow.removeMenu();
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (accounts.active && url === origin + '/whiteboard-source.html' && sourceBoard.canOpen(frameName))
      return { action: 'allow', overrideBrowserWindowOptions: sourceBoard.options() };
    if (!accounts.active || url !== origin + '/call-popout.html') return { action: 'deny' };
    if (frameName === 'turkcord-call')
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          frame: true,
          alwaysOnTop: true,
          width: 740,
          height: 450,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            preload: undefined,
          },
        },
      };
    if (
      !isFloatingWindowName(frameName) ||
      floatingWindows.size >= MAX_FLOAT_WINDOWS ||
      floatingWindows.has(frameName)
    )
      return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        // The renderer owns the edge and corner handles and requests native resizes.
        // A Windows invisible resize border would steal its pointer events.
        frame: false,
        thickFrame: false,
        show: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        movable: true,
        minWidth: 28,
        minHeight: 28,
        width: 480,
        height: 320,
        transparent: frameName === 'turkcord-float-grid',
        backgroundColor: frameName === 'turkcord-float-grid' ? '#00000000' : '#151418',
        ...(frameName === BRUSH_WINDOW ? brushWindowOptions : {}),
        roundedCorners: false,
        hasShadow: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload: undefined,
          zoomFactor: 1,
          backgroundThrottling: false,
        },
      },
    };
  });
  mainWindow.webContents.on('did-create-window', (child, details) => {
    const name = details.frameName;
    for (const event of ['focus', 'blur', 'closed']) child.on(event, queueWindowVisibility);
    if (details.url === origin + '/whiteboard-source.html') {
      sourceBoard.attach(name, child);
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      child.webContents.on('will-navigate', (event, url) => {
        if (url !== origin + '/whiteboard-source.html') event.preventDefault();
      });
      return;
    }
    if (isFloatingWindowName(name)) {
      floatingWindows.set(name, child);
      sourceBoard.addFloatWindow(child);
      child.once('closed', () => {
        if (floatingWindows.get(name) === child) floatingWindows.delete(name);
        clearTimeout(pendingFloatingRegions.get(child));
        pendingFloatingRegions.delete(child);
        floatingRegions.delete(child);
        floatingPlacements.delete(child);
        syncFloatingThrottling();
      });
      for (const event of ['show', 'hide', 'minimize', 'restore'])
        child.on(event, () => reportFloatingState(name, child));
      for (const event of ['show', 'restore', 'resize', 'move'])
        child.on(event, () => restoreFloatingRegion(child, event === 'show' || event === 'restore'));
      child.webContents.on('content-bounds-updated', (event) => event.preventDefault());
      if (name === BRUSH_WINDOW)
        sourceBoard.addToolWindow(child);
      else child.setContentProtection(protectCapture);
      child.removeMenu();
    } else {
      callPopout = child;
      child.once('closed', () => {
        if (callPopout === child) callPopout = null;
      });
      child.setContentProtection(protectCapture);
    }
    for (const event of ['move', 'resize', 'show', 'closed']) child.on(event, reportPreviewCoverage);
    reportPreviewCoverage();
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (e, url) => {
      if (url !== origin + '/call-popout.html') e.preventDefault();
    });
  });
  mainWindow.webContents.on('context-menu', (event, params) => {
    if (!params.isEditable) return;
    event.preventDefault();
    const flags = params.editFlags;
    const actions = [
      ['undo', t('Geri Al'), 'canUndo'],
      ['redo', t('Yinele'), 'canRedo'],
      null,
      ['cut', t('Kes'), 'canCut'],
      ['copy', t('Kopyala'), 'canCopy'],
      ['paste', t('Yapıştır'), 'canPaste'],
      null,
      ['selectAll', t('Tümünü Seç'), 'canSelectAll'],
    ];
    const template = actions.map((item) =>
      item ? { role: item[0], label: item[1], enabled: Boolean(flags[item[2]]) } : { type: 'separator' }
    );
    Menu.buildFromTemplate(template).popup({ window: mainWindow, frame: params.frame || undefined });
  });
  // Account transitions use loadURL in the main process. No renderer
  // navigation is required, including to a different local app document.
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('did-navigate', clearCaptures);
  mainWindow.webContents.on('did-navigate', () => wolfJam.stop());
  mainWindow.on('closed', () => wolfJam.stop());
  mainWindow.webContents.on('render-process-gone', () => wolfJam.stop());
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    clearFloatingShortcut();
    if (details.reason !== 'clean-exit') recordStability('renderer', details);
    sourceBoard.reset();
    clearCaptures();
    offeredSources.clear();
    pendingSource = null;
    catalogGeneration++;
    callRendering = false;
    void updater?.activityChanged();
    trackDisplayCoverage = false;
    lastPreviewCoverage = '';
    stopNetwork();
  });
  mainWindow.setIcon(iconPath());
  mainWindow.on('focus', () => mainWindow?.flashFrame(false));
  for (const event of ['move', 'resize', 'show']) mainWindow.on(event, reportPreviewCoverage);
  installTray();
  // Keep the minimize edge even if a quick restore and minimize occur
  // within the same debounced focus notification.
  mainWindow.on('minimize', () => minimizeRevision++);
  for (const name of ['show', 'hide', 'restore', 'minimize', 'focus', 'blur'])
    mainWindow.on(name, queueWindowVisibility);
  mainWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    if (tray && desktopBehavior().closeToTray) mainWindow.hide();
    else app.quit();
  });
  mainWindow.on('query-session-end', () => {
    quitting = true;
  });
  mainWindow.on('minimize', () => {
    if (tray && desktopBehavior().minimizeToTray) mainWindow.hide();
  });
  mainWindow.once('ready-to-show', () => {
    if (!showOnReady && desktopBehavior().startMinimized && tray && desktopBehavior().minimizeToTray) return;
    if (backgroundTest) mainWindow.showInactive();
    else {
      mainWindow.maximize();
      mainWindow.show();
    }
    if (!showOnReady && desktopBehavior().startMinimized) mainWindow.minimize();
  });
  mainWindow.on('closed', () => {
    clearFloatingShortcut();
    sourceBoard.reset();
    clearCaptures();
    offeredSources.clear();
    pendingSource = null;
    mainWindow = null;
  });
  try {
    await profileMigration.migrate('login.turkcord', true);
    if (accounts.active) await profileMigration.migrate(accounts.host, true);
    await mainWindow.loadURL(origin + (accounts.active ? '/index.html' : '/login.html'));
    // Acknowledge the upgraded build only once it has loaded a real page.
    // GitHub availability and network startup must not delay this handshake.
    if (!qaPath && !process.defaultApp) await confirmStartup(process.argv);
    await profileMigration.confirmStartup();
    await profileMigration.importLoginPreferences(({muted, language}) => {
      const patch = {};
      if (typeof desktopPrefs.loginAudioMuted !== 'boolean') patch.loginAudioMuted = muted === 'true';
      if (!languageCodes.has(desktopPrefs.language) && languageCodes.has(language)) patch.language = language;
      if (Object.keys(patch).length) writeDesktopPrefs(patch);
    });
    legacyStorageReady.resolve();
    if (updater) {
      void updater.check();
      const timer = setInterval(() => void updater.check(), 4 * 60 * 60 * 1000);
      timer.unref();
      app.once('before-quit', () => clearInterval(timer));
    }
  } catch (error) {
    if (!navigationReplaced(error)) throw error;
  }
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // A backup obtains its marker before checking for a live writer. Recheck after publishing our PID.
  const owner = JSON.stringify({ pid: process.pid, exe: process.execPath });
  writeFileSync(liveMarker, owner);
  app.on('quit', () => {
    try {
      if (readFileSync(liveMarker, 'utf8') === owner) unlinkSync(liveMarker);
    } catch {}
  });
  if (backupActive()) {
    app.quit();
    return;
  }
  const cacheMaintenance = require('./native/storage/compact.cjs');
  cacheMaintenance.launch(dataDir);
  app.once('will-quit', () => cacheMaintenance.launch(dataDir, true));
  app.on('second-instance', () => {
    showOnReady = true;
    showMain();
  });
  app.on('activate', showMain);
  app.on('will-quit', () => {
    tray?.destroy();
    tray = null;
  });
  app.whenReady().then(start).catch(startupFailure);
  app.on('window-all-closed', () => app.quit());
}
