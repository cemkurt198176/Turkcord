import { t } from './i18n.js';
import { sha256 } from './vendor/noble-hashes/sha2.js';
import { bytesToHex } from './vendor/noble-hashes/utils.js';

export const blockSize = 65536;
export async function fileDigest(file) {
  const hash = sha256.create(),
    reader = file.stream().getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
    }
    return bytesToHex(hash.digest());
  } finally {
    reader.releaseLock();
    hash.destroy();
  }
}
let opening;
async function table(mode, operation) {
  if (!opening)
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open('turkcord-peer-files', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('blocks');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    });
  const db = await opening;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blocks', mode),
      req = operation(tx.objectStore('blocks'));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error || Error(t('Dosya önbelleği açılamadı.')));
  });
}
const key = (scope, id, digest, index) => [scope, id, digest, index];
export const attachmentCache = {
  load: (scope, id, digest, index) => table('readonly', (s) => s.get(key(scope, id, digest, index))),
  put: (scope, id, digest, index, blob) =>
    table('readwrite', (s) => s.put(blob, key(scope, id, digest, index))),
  clear: (scope, id, digest) =>
    table('readwrite', (s) =>
      s.delete(IDBKeyRange.bound(key(scope, id, digest, -1), key(scope, id, digest, Number.MAX_SAFE_INTEGER)))
    ),
};
