import { desktopVault, writeVaultBlock, writeVaultFile } from './profile-storage.js';
import { fileDigest } from './attachment-cache.js';

function request(operation) {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
    operation.onblocked = () => reject(Error('Legacy storage is in use'));
  });
}

// Keep the original keys so a retry can verify and reuse completed transfers.
export async function migrateBrowserStorage(win = window) {
  const api = desktopVault(win);
  if (!api) return;
  const original = win.localStorage;
  const settings = Object.entries(original);
  const databases = new Set((await win.indexedDB.databases()).map(x => x.name));
  const sources = [['turkcord-attachments','files'], ['turkcord-peer-files','blocks']];
  const copied = [];
  const changed = Boolean(settings.length || databases.size);
  if (changed) await api.startMigration();
  for (const [key,value] of settings) api.setting('import', key, value);
  for (const [name,store] of sources) {
    if (!databases.has(name)) continue;
    const db = await request(win.indexedDB.open(name));
    try {
      if (db.objectStoreNames.length !== 1 || !db.objectStoreNames.contains(store)) throw Error('Unexpected legacy storage');
      let after;
      for (;;) {
        const table = db.transaction(store).objectStore(store);
        const [keys,values] = await Promise.all([request(table.getAllKeys(after,1)), request(table.getAll(after,1))]);
        if (!keys.length) break;
        if (store === 'files') await writeVaultFile(api,keys[0],values[0],await fileDigest(values[0]));
        else await writeVaultBlock(api,keys[0],values[0],true);
        after = win.IDBKeyRange.lowerBound(keys[0], true);
      }
    } finally { db.close(); }
    copied.push(name);
  }
  if (copied.length !== databases.size) throw Error('Unknown legacy attachment database');
  for (const [key,value] of settings)
    if (original.getItem(key) !== value) throw Error('Legacy setting changed during migration');
  for (const name of copied) await request(win.indexedDB.deleteDatabase(name));
  for (const [key] of settings) original.removeItem(key);
  await api.finishMigration();
}
