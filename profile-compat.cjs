'use strict';

// This fixed identifier selects the original browser data and is part of the
// signed v1 journal format. Rewriting it would invalidate historical messages.
const previousNamespace = 'signalhouse';

const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

// Each page gets a separate top-level origin in the real Chromium session.
// The two sandboxed pages share a private MessagePort. No account data or
// attachment bytes are exposed to the login page or to a different profile.
function createProfileMigration(dataDir, accounts) {
  const { BrowserWindow, MessageChannelMain, session } = require('electron');
  const web = path.join(dataDir, 'web');
  const markers = path.join(web, 'turkcord-storage-v1');
  const pending = new Set();
  if (existsSync(path.join(web, 'Local Storage')) || existsSync(path.join(web, 'IndexedDB'))) {
    pending.add('login.turkcord');
    for (const { id } of accounts) pending.add(id === 'default' ? 'turkcord' : id + '.turkcord');
  }
  const pages = new Set();
  const staged = [];
  function page(url) {
    if (!pages.has(url)) return null;
    return new Response('<!doctype html><meta charset="utf-8"><title>Turkcord</title>', {
      headers: {
        'Content-Type': 'text/html',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      },
    });
  }

  async function migrate(host, waitForStartup = false) {
    // During startup the Windows installer may still roll back the app.
    // Keep the source alive until the new main page has actually loaded.
    if (!waitForStartup) return copy(host);
    const ready = Promise.withResolvers();
    ready.finished = copy(host, ready);
    ready.finished.then(ready.resolve, ready.reject);
    await ready.promise;
  }

  async function confirmStartup() {
    for (const confirm of staged.splice(0)) await confirm();
  }

  // The login origin has no profile key. Keep its two launch preferences in
  // the existing desktop configuration before retiring Chromium's shared DB.
  async function importLoginPreferences(save) {
    const marker = path.join(markers, 'login-preferences.done');
    if (existsSync(marker)) return;
    await fs.mkdir(markers, { recursive: true });
    const url = 'app://login.turkcord/profile-transfer-' + randomUUID();
    pages.add(url);
    const win = new BrowserWindow({ show: false, skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false } });
    try {
      win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
      win.webContents.on('will-navigate', event => event.preventDefault());
      await win.loadURL(url);
      const state = await win.webContents.executeJavaScript(`({
        muted: localStorage.getItem('turkcord.login.audioMuted'),
        language: localStorage.getItem('turkcord.ui.language'),
        unknown: Object.keys(localStorage).some(key => !['turkcord.login.audioMuted','turkcord.ui.language'].includes(key))
      })`);
      save(state);
      if (state.unknown) return;
      await session.defaultSession.clearStorageData({origin:'app://login.turkcord', storages:['localstorage']});
      session.defaultSession.flushStorageData();
      const pending = marker + '.tmp';
      await fs.writeFile(pending, '1', { flush: true });
      await fs.rename(pending, marker);
    } finally {
      pages.delete(url);
      if (!win.isDestroyed()) win.destroy();
    }
  }

  async function copy(host, ready) {
    if (!pending.has(host)) return;
    const marker = path.join(markers, host + '.done');
    const profile = host === 'turkcord' ? 'default' : host.split('.')[0];
    if (existsSync(marker) && (host === 'login.turkcord' ||
        existsSync(path.join(dataDir, 'peers', profile, 'browser-vault-ready')))) {
      pending.delete(host);
      return;
    }
    await fs.mkdir(markers, { recursive: true });
    const old = host.replace(/turkcord$/, previousNamespace);
    const route = '/profile-transfer-' + randomUUID();
    const urls = [old, host].map((name) => 'app://' + name + route);
    const windows = [];
    try {
      for (const url of urls) {
        pages.add(url);
        const win = new BrowserWindow({
          show: false,
          skipTaskbar: true,
          webPreferences: {
            preload: path.join(__dirname, 'profile-transfer.cjs'),
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
            devTools: false,
          },
        });
        windows.push(win);
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('will-navigate', (event) => event.preventDefault());
      }
      await Promise.all(windows.map((win, i) => win.loadURL(urls[i])));
      const { port1, port2 } = new MessageChannelMain();
      const completed = new Promise((resolve, reject) => {
        let timer;
        const fail = () => {
          clearTimeout(timer);
          reject(Error('Profil verileri taşınamadı. Disk alanını kontrol edip Turkcord’u yeniden aç.'));
        };
        const keepAlive = () => {
          clearTimeout(timer);
          timer = setTimeout(fail, 30000);
        };
        keepAlive();
        windows.forEach((win, i) => {
          const wc = win.webContents;
          wc.once('render-process-gone', fail);
          wc.ipc.on('storage-transfer-state', (event, state) => {
            if (event.senderFrame !== wc.mainFrame || wc.getURL() !== urls[i]) return fail();
            if (state === 'progress') return keepAlive();
            if (i !== 0 || state === 'error') return fail();
            if (state === 'copied') {
              // Only clear storage after the target has committed and checked
              // every value. An interrupted copy is safe to run again.
              session.defaultSession.flushStorageData();
              if (ready) {
                clearTimeout(timer);
                staged.push(async () => {
                  if (wc.isDestroyed()) throw Error('Profile transfer closed');
                  keepAlive();
                  wc.send('storage-transfer-commit');
                  await ready.finished;
                });
                ready.resolve();
              } else wc.send('storage-transfer-commit');
            } else if (state === 'done') {
              clearTimeout(timer);
              resolve();
            } else fail();
          });
        });
        windows[1].webContents.postMessage('storage-transfer', { source: false }, [port2]);
        windows[0].webContents.postMessage('storage-transfer', { source: true, previousNamespace }, [port1]);
      });
      await completed;
      await session.defaultSession.clearStorageData({ origin: 'app://' + old, storages: ['localstorage', 'indexdb'] });
      session.defaultSession.flushStorageData();
      await fs.writeFile(marker, '1', { flush: true });
      pending.delete(host);
    } finally {
      for (const url of urls) pages.delete(url);
      for (const win of windows) if (!win.isDestroyed()) win.destroy();
    }
  }
  return { migrate, page, confirmStartup, importLoginPreferences };
}

module.exports = { previousNamespace, createProfileMigration };
