// Only explicit, narrow operations cross the isolated renderer boundary.
// Keep Electron objects and raw IPC events out of page code.

const { contextBridge, ipcRenderer, sharedTexture } = require('electron');
// The page only receives a transferable frame for a currently active local board lease.
sharedTexture?.setSharedTextureReceiver(async ({ importedSharedTexture: texture }, tag, lease) => {
  try {
    if (tag !== 'turkcord-board-display' || location.protocol !== 'app:') return;
    const frame = texture.getVideoFrame();
    try {
      window.postMessage({ type: 'turkcord-private-display-frame', lease, frame }, location.origin, [frame]);
    } finally {
      frame.close();
    }
  } finally {
    texture.release();
  }
});
contextBridge.exposeInMainWorld(
  'desktop',
  Object.freeze({
    profileVault: Object.freeze({
      setting: (operation, key, value) => {
        const result = ipcRenderer.sendSync('profile-setting', operation, key, value);
        if (result.error) throw Error(result.error);
        return result.value;
      },
      attachment: (operation, ...args) => ipcRenderer.invoke('profile-attachment', operation, ...args),
      startMigration: () => ipcRenderer.invoke('profile-storage-migration-start'),
      finishMigration: () => ipcRenderer.invoke('profile-storage-migration-finish'),
    }),
    loginAudioMuted: () => ipcRenderer.sendSync('login-audio-muted'),
    setLoginAudioMuted: muted => ipcRenderer.invoke('set-login-audio-muted', muted),
    language: () => ipcRenderer.sendSync('desktop-language-read'),
    setLanguage: (code) => ipcRenderer.invoke('desktop-language-set', code),
    onLanguage: (callback) => {
      const listener = (_event, code) => callback(code);
      ipcRenderer.on('desktop-language-changed', listener);
      return () => ipcRenderer.off('desktop-language-changed', listener);
    },
    updates: Object.freeze({
      releaseNotes: () => ipcRenderer.invoke('release-notes-get'),
      markNotesShown: (version) => ipcRenderer.invoke('release-notes-shown', version),
      get: () => ipcRenderer.invoke('update-get'),
      later: () => ipcRenderer.invoke('update-later'),
      install: () => ipcRenderer.invoke('update-install'),
      subscribe: (callback) => {
        const handler = (_event, state) => callback(state);
        ipcRenderer.on('update-state', handler);
        return () => ipcRenderer.off('update-state', handler);
      },
    }),
    shareAudio: Object.freeze({
      start: token => ipcRenderer.invoke('share-audio-start', token),
      read: token => ipcRenderer.invoke('share-audio-read', token),
      stop: token => ipcRenderer.invoke('share-audio-stop', token),
    }),
    wolfJam: Object.freeze({
      open: (video,seconds,key) => ipcRenderer.invoke('wolfjam-open',video,seconds,key),
      show: () => ipcRenderer.invoke('wolfjam-show'),
      sample: video => ipcRenderer.invoke('wolfjam-sample',video),
      stop: () => ipcRenderer.invoke('wolfjam-stop'),
      onClosed: callback => {
        const handler = (_event,key) => callback(key);
        ipcRenderer.on('wolfjam-closed',handler);
        return () => ipcRenderer.off('wolfjam-closed',handler);
      },
    }),
    setCallRendering: (active) => ipcRenderer.invoke('call-rendering', active),
    setFloatingShortcut: (key) => ipcRenderer.invoke('floating-shortcut', key),
    onFloatingShortcut: (callback) => {
      const handler = (_event, key) => callback(key);
      ipcRenderer.on('floating-shortcut-pressed', handler);
      return () => ipcRenderer.off('floating-shortcut-pressed', handler);
    },
    onDisplayRemoved: (callback) => {
      const handler = (_event, id) => callback(id);
      ipcRenderer.on('display-removed', handler);
      return () => ipcRenderer.off('display-removed', handler);
    },
    onSharePreviewCoverage: (callback) => {
      const handler = (_event, coverage) => callback(coverage);
      ipcRenderer.on('share-preview-coverage', handler);
      return () => ipcRenderer.removeListener('share-preview-coverage', handler);
    },
    windowVisibility: () => ipcRenderer.invoke('window-visibility'),
    onWindowVisibility: (callback) => {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on('window-visibility-change', handler);
      return () => ipcRenderer.removeListener('window-visibility-change', handler);
    },
    windowAction: (action) => ipcRenderer.invoke('window-action', action),
    floatingWindow: (request) => ipcRenderer.invoke('floating-window', request),
    onFloatingWindowState: (callback) => {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on('floating-window-state', handler);
      return () => ipcRenderer.removeListener('floating-window-state', handler);
    },
    peer: Object.freeze({
      retire: (password) => ipcRenderer.invoke('peer-retire', password),
      saveIdentity: () => ipcRenderer.invoke('peer-save-identity'),
      openIdentity: (code) => ipcRenderer.invoke('peer-open-identity', code),
      run: (op, arg) => ipcRenderer.invoke('peer-run', op, arg),
      on: (callback) => {
        const f = (_event, value) => callback(value);
        ipcRenderer.on('peer-event', f);
        return () => ipcRenderer.removeListener('peer-event', f);
      },
    }),
    accounts: () => ipcRenderer.invoke('accounts'),
    accountStart: () => ipcRenderer.invoke('account-start'),
    accountStatus: () => ipcRenderer.invoke('account-status'),
    capturePerformanceTrace: () => ipcRenderer.invoke('performance-trace'),
    revealPerformanceTrace: () => ipcRenderer.invoke('reveal-performance-trace'),
    loginButtonVolume: () => ipcRenderer.invoke('login-button-volume'),
    rememberState: () => ipcRenderer.invoke('remember-state'),
    setRemember: (enabled) => ipcRenderer.invoke('remember-set', enabled),
    desktopBehavior: () => ipcRenderer.invoke('desktop-behavior'),
    setDesktopBehavior: (key, value) => ipcRenderer.invoke('set-desktop-behavior', key, value),
    lockAccount: () => ipcRenderer.invoke('account-lock'),
    changePassword: (current, next) => ipcRenderer.invoke('password-change', current, next),
    history: Object.freeze({
      run: (operation, ...args) => {
        const response = ipcRenderer.sendSync('local-history', operation, args);
        if (!response?.ok) throw Error(response?.error || 'Yerel geçmişe erişilemiyor.');
        return response.value;
      },
    }),
    describeAccount: (name, username) => ipcRenderer.invoke('account-describe', name, username),
    openAccount: (choice) => ipcRenderer.invoke('account-open', choice),
    listSources: (kind) => ipcRenderer.invoke('sources', kind),
    selectSource: (id, withAudio) => ipcRenderer.invoke('select-source', id, withAudio),
    sourceBoard: (action, token, draw) => ipcRenderer.invoke('source-board', action, token, draw),
    onSourceBoardFilterEnd: (callback) => {
      const handler = (_event, lease) => callback(lease);
      ipcRenderer.on('source-board-filter-ended', handler);
      return () => ipcRenderer.off('source-board-filter-ended', handler);
    },
    onSourceBoardInk: (callback) => {
      const handler = (_event, lease, visible) => callback(lease, visible);
      ipcRenderer.on('source-board-ink', handler);
      return () => ipcRenderer.off('source-board-ink', handler);
    },
    forgetSources: () => ipcRenderer.invoke('forget-sources'),
    preferences: (p) =>
      ipcRenderer.invoke('preferences', {
        hardwareAcceleration: p.hardwareAcceleration !== false,
        appIcon: p.appIcon || 'Varsayılan',
        buttonSoundVolume: p.muteNotifications || (p.streamer && p.streamerMute) ? 0 : p.buttonSoundVolume,
        streamer: p.streamer === true,
        streamerHideWindow: p.streamerHideWindow === true,
      }),
    notify: (details) => ipcRenderer.invoke('notify', details),
  })
);
