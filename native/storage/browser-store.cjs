'use strict';
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');

const chunkSize = 512 * 1024;
const blockSize = 64 * 1024;
const maxFile = 100 * 1024 * 1024;
const digestPattern = /^[0-9a-f]{64}$/;

function check(test) {
  if (!test) throw Error('Invalid profile storage request');
}
function string(value, limit) {
  return typeof value === 'string' && value.length <= limit;
}
function bytes(value, limit) {
  check(ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1 && value.byteLength <= limit);
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}
function checkKey(key) {
  check(string(key, 1024) && key.length > 0);
}
function checkBlock(key, withIndex) {
  check(Array.isArray(key) && key.length === (withIndex ? 4 : 3));
  // The wire protocol validates digests; older local cache keys are opaque.
  checkKey(key[0]); checkKey(key[1]); checkKey(key[2]);
  if (withIndex) check(Number.isInteger(key[3]) && key[3] >= -1 && key[3] < maxFile / blockSize);
}

class BrowserStore {
  constructor(db) {
    this.db = db;
    this.writes = new Map();
    try {
      db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS files(key TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, size INTEGER NOT NULL,
          name TEXT, mime TEXT NOT NULL, modified INTEGER, digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS chunks(token TEXT NOT NULL, n INTEGER NOT NULL, bytes BLOB NOT NULL,
          PRIMARY KEY(token,n)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS blocks(scope TEXT NOT NULL, message TEXT NOT NULL, digest TEXT NOT NULL,
          n INTEGER NOT NULL, mime TEXT NOT NULL, bytes BLOB, PRIMARY KEY(scope,message,digest,n)) WITHOUT ROWID;
        DELETE FROM chunks WHERE token NOT IN (SELECT token FROM files);
      `);
    } catch (error) { db.close(); throw error; }
  }
  close() {
    this.writes.clear();
    this.db.close();
  }
  setting(op, key, value) {
    if (op === 'list') return this.db.prepare('SELECT key,value FROM settings').all();
    if (op === 'clear') return this.db.prepare('DELETE FROM settings').run().changes;
    checkKey(key);
    if (op === 'remove') return this.db.prepare('DELETE FROM settings WHERE key=?').run(key).changes;
    check(op === 'set' || op === 'import');
    check(string(value, 16 * 1024 * 1024));
    if (op === 'import') {
      this.db.prepare('INSERT OR IGNORE INTO settings VALUES(?,?)').run(key, value);
      check(this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value === value);
    } else this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, value);
    return true;
  }
  describe(key) {
    checkKey(key);
    return this.db.prepare('SELECT size,name,mime,modified,digest FROM files WHERE key=?').get(key) ?? null;
  }
  begin(key, meta) {
    checkKey(key);
    check(meta && (meta.name === null || string(meta.name, 768)) && string(meta.mime, 256) &&
      Number.isSafeInteger(meta.size) && meta.size >= 0 && meta.size <= maxFile &&
      (meta.modified === null || Number.isSafeInteger(meta.modified)) &&
      typeof meta.digest === 'string' && digestPattern.test(meta.digest));
    const saved = this.describe(key);
    if (saved) {
      check(Object.keys(saved).every(field => saved[field] === meta[field]));
      return null;
    }
    check(this.writes.size < 16);
    for (const w of this.writes.values()) check(w.key !== key);
    const token = randomUUID();
    this.writes.set(token, { key, meta, size: 0, count: 0, hash: createHash('sha256') });
    return token;
  }
  append(token, n, data) {
    const w = this.writes.get(token);
    check(w && n === w.count);
    const b = bytes(data, chunkSize);
    check(b.length > 0 && b.length === Math.min(chunkSize, w.meta.size - w.size));
    this.db.prepare('INSERT INTO chunks VALUES(?,?,?)').run(token, n, b);
    // Verify committed chunks incrementally. A large file must not monopolize
    // the main event loop at the end of a transfer during a call.
    const saved = this.db.prepare('SELECT bytes FROM chunks WHERE token=? AND n=?').get(token, n);
    w.hash.update(saved.bytes);
    w.size += b.length;
    w.count++;
    return true;
  }
  finish(token) {
    const w = this.writes.get(token);
    check(w && w.size === w.meta.size);
    const {size,name,mime,modified,digest} = w.meta;
    check(w.hash.digest('hex') === digest);
    this.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)').run(w.key, token, size, name, mime, modified, digest);
    this.writes.delete(token);
    return true;
  }
  abort(token) {
    if (this.writes.has(token)) {
      this.db.prepare('DELETE FROM chunks WHERE token=?').run(token);
      this.writes.delete(token);
    }
    return true;
  }
  chunk(key, n) {
    checkKey(key);
    check(Number.isInteger(n) && n >= 0 && n < maxFile / chunkSize);
    const row = this.db.prepare('SELECT bytes FROM chunks JOIN files USING(token) WHERE files.key=? AND n=?').get(key,n);
    check(row);
    return row.bytes;
  }
  remove(key) {
    checkKey(key);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM chunks WHERE token=(SELECT token FROM files WHERE key=?)').run(key);
      this.db.prepare('DELETE FROM files WHERE key=?').run(key);
    })();
    return true;
  }
  block(op, key, mime, data) {
    checkBlock(key, op !== 'clear');
    if (op === 'clear') {
      this.db.prepare('DELETE FROM blocks WHERE scope=? AND message=? AND digest=?').run(...key);
      return true;
    }
    const read = () => this.db.prepare('SELECT mime,bytes FROM blocks WHERE scope=? AND message=? AND digest=? AND n=?').get(...key);
    if (op === 'read') return read() ?? null;
    check(op === 'write' || op === 'import');
    check(string(mime,256));
    let b = null;
    if (key[3] === -1) check(data === null && mime === '');
    else b = bytes(data, blockSize);
    if (op === 'import') {
      this.db.prepare('INSERT OR IGNORE INTO blocks VALUES(?,?,?,?,?,?)').run(...key,mime,b);
      const saved = read();
      check(saved?.mime === mime && (b ? saved.bytes && b.equals(saved.bytes) : saved.bytes === null));
    } else this.db.prepare('INSERT OR REPLACE INTO blocks VALUES(?,?,?,?,?,?)').run(...key,mime,b);
    return true;
  }
}

function registerBrowserStore({ ipcMain, trustedProfile, openDatabase, directory, translate }) {
  let current;
  function close() { current?.store.close(); current = undefined; }
  function storeFor(event) {
    const profile = trustedProfile(event);
    if (!profile) throw Error(translate('Bu işlem oturumunuzda kullanılamıyor.'));
    if (current?.profile !== profile) {
      close();
      current = { profile, store: new BrowserStore(openDatabase(path.join(directory, 'peers', profile, 'browser.sqlite'))) };
    }
    return current.store;
  }
  ipcMain.on('profile-setting', (event, op, key, value) => {
    try { event.returnValue = { value: storeFor(event).setting(op, key, value) }; }
    catch { event.returnValue = { error: translate('Yerel profil dizini açılamadı.') }; }
  });
  const operations = new Set(['describe','begin','append','finish','abort','chunk','remove','block']);
  ipcMain.handle('profile-attachment', (event, op, ...args) => {
    const store = storeFor(event);
    if (!operations.has(op)) throw Error(translate('Bu işlem oturumunuzda kullanılamıyor.'));
    return store[op](...args);
  });
  return close;
}
module.exports = { BrowserStore, registerBrowserStore };
