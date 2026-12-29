'use strict';

// This preload runs only on empty, sandboxed transfer pages. It never loads
// application code and has no access to the normal desktop API.
const { ipcRenderer } = require('electron');
const stores = { 'turkcord-attachments': 'files', 'turkcord-peer-files': 'blocks' };
const report = (state) => ipcRenderer.send('storage-transfer-state', state);

function request(result) {
  return new Promise((resolve, reject) => {
    result.onsuccess = () => resolve(result.result);
    result.onerror = () => reject(result.error);
    result.onblocked = () => reject(Error('Database is still open'));
  });
}

function committed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}

async function open(name, store, create) {
  const operation = indexedDB.open(name, 1);
  operation.onupgradeneeded = () => {
    if (create) operation.result.createObjectStore(store);
    else operation.transaction.abort();
  };
  const db = await request(operation);
  if (db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(store)) {
    db.close();
    throw Error('Unknown file database schema');
  }
  return db;
}

async function sameFile(a, b) {
  if (a === true) return b === true;
  if (
    !(a instanceof Blob) ||
    !(b instanceof Blob) ||
    a.size !== b.size ||
    a.type !== b.type ||
    a.name !== b.name ||
    a.lastModified !== b.lastModified
  )
    return false;
  // Bound memory even for large attachments and verify every byte before
  // retiring the old store. Partial attempts can resume using the same keys.
  const block = 1024 * 1024;
  for (let offset = 0; offset < a.size; offset += block) {
    const [left, right] = await Promise.all(
      [a, b].map(async (file) => new Uint8Array(await file.slice(offset, offset + block).arrayBuffer()))
    );
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  }
  return true;
}

async function accept({ settings, name, keys, values }) {
  if (settings) {
    for (const [key, value] of settings) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      if (localStorage.getItem(key) !== value) throw Error('Conflicting setting');
    }
    return;
  }
  if (!Object.hasOwn(stores, name)) throw Error('Unknown destination store');
  const store = stores[name];
  const db = await open(name, store, true);
  try {
    const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
    const target = tx.objectStore(store);
    const done = committed(tx);
    // Never overwrite an existing destination record, even on a retry.
    keys.forEach((key, index) => {
      const probe = target.getKey(key);
      probe.onsuccess = () => {
        if (probe.result === undefined) target.add(values[index], key);
      };
    });
    await done;
    const saved = db.transaction(store).objectStore(store);
    const copied = await Promise.all(keys.map((key) => request(saved.get(key))));
    for (let i = 0; i < values.length; i++) {
      if (!(await sameFile(values[i], copied[i]))) throw Error('File verification failed');
    }
  } finally {
    db.close();
  }
}

async function transfer(port, prefix) {
  const send = (data) =>
    new Promise((resolve, reject) => {
      port.onmessage = (event) => (event.data === 'ok' ? resolve() : reject(Error('Transfer rejected')));
      port.onmessageerror = reject;
      port.postMessage(data);
    });
  const settings = Object.entries(localStorage);
  // Only rename key prefixes. Serialized messages and user-entered names
  // are copied as-is, including any text that happens to match a prefix.
  await send({
    settings: settings.map(([key, value]) => [
      key.startsWith(prefix + '.') ? 'turkcord' + key.slice(prefix.length) : key,
      value,
    ]),
  });
  const databases = await indexedDB.databases();
  const expected = new Set(Object.keys(stores).map(name => prefix + name.slice('turkcord'.length)));
  if (databases.some(entry => !expected.has(entry.name))) throw Error('Unknown legacy database');
  const copied = [];
  for (const [name, store] of Object.entries(stores)) {
    const original = prefix + name.slice('turkcord'.length);
    if (!databases.some((entry) => entry.name === original)) continue;
    const db = await open(original, store, false);
    try {
      let range;
      while (true) {
        const source = db.transaction(store).objectStore(store);
        const [keys, values] = await Promise.all([
          request(source.getAllKeys(range, 1)),
          request(source.getAll(range, 1)),
        ]);
        if (!keys.length) break;
        await send({ name, keys, values });
        range = IDBKeyRange.lowerBound(keys.at(-1), true);
        report('progress');
      }
    } finally {
      db.close();
    }
    copied.push(original);
  }
  await new Promise((resolve) => {
    ipcRenderer.once('storage-transfer-commit', resolve);
    report('copied');
  });
  for (const name of copied) await request(indexedDB.deleteDatabase(name));
  for (const [key, value] of settings) {
    if (localStorage.getItem(key) === value) localStorage.removeItem(key);
  }
  if (localStorage.length || (await indexedDB.databases()).length) throw Error('Legacy storage changed');
  report('done');
}

ipcRenderer.once('storage-transfer', (event, options) => {
  const port = event.ports[0];
  if (options.source) {
    transfer(port, options.previousNamespace).catch(() => report('error'));
  } else {
    port.onmessageerror = () => report('error');
    port.onmessage = (event) =>
      accept(event.data)
        .then(() => port.postMessage('ok'))
        .catch(() => report('error'));
  }
});
