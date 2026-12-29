// Child windows use the authenticated workspace's bridge. A desktop profile
// whose bridge disappeared must stay locked.
export function desktopVault(win = globalThis.window) {
  if (win?.location?.protocol !== 'app:' || win.location.hostname === 'login.turkcord') return null;
  const api = win.desktop?.profileVault ?? win.opener?.desktop?.profileVault;
  if (!api) throw Error('Profile is locked');
  return api;
}

const stores = new WeakMap();
export function profileStorage(win = globalThis.window) {
  const api = desktopVault(win);
  if (!api) return win?.localStorage ?? globalThis.localStorage;
  const owner = win.desktop?.profileVault ? win : win.opener;
  if (stores.has(owner)) return stores.get(owner);
  const values = new Map(api.setting('list').map(({key,value}) => [key,value]));
  const store = {
    get length() { return values.size; },
    key: index => Array.from(values.keys())[index] ?? null,
    getItem: key => values.get(String(key)) ?? null,
    setItem(key, value) {
      key = String(key);
      value = String(value);
      if (values.get(key) === value) return;
      api.setting('set', key, value);
      values.set(key, value);
    },
    removeItem(key) {
      key = String(key);
      api.setting('remove', key);
      values.delete(key);
    },
    clear() {
      api.setting('clear');
      values.clear();
    },
  };
  stores.set(owner, store);
  return store;
}

export function bindWorkspaceStorage(win = window) {
  const store = profileStorage(win);
  if (desktopVault(win)) Object.defineProperty(win, 'localStorage', { value: store, configurable: false });
}

const chunkSize = 512 * 1024;
export async function writeVaultFile(api, key, file, digest) {
  const meta = { size: file.size, mime: file.type, name: typeof file.name === 'string' ? file.name : null,
    modified: Number.isSafeInteger(file.lastModified) ? file.lastModified : null, digest };
  const token = await api.attachment('begin', key, meta);
  if (token === null) return;
  try {
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
      await api.attachment('append', token, offset / chunkSize, bytes);
    }
    await api.attachment('finish', token);
  } catch (error) {
    await api.attachment('abort', token).catch(() => {});
    throw error;
  }
}

export async function readVaultFile(api, key) {
  const meta = await api.attachment('describe', key);
  if (!meta) return undefined;
  const chunks = [];
  for (let n = 0; n < Math.ceil(meta.size / chunkSize); n++)
    chunks.push(await api.attachment('chunk', key, n));
  return meta.name === null ? new Blob(chunks, { type: meta.mime }) :
    new File(chunks, meta.name, { type: meta.mime, lastModified: meta.modified });
}

export async function writeVaultBlock(api, key, blob, migrate = false) {
  if (key[3] === -1 && blob !== true) throw Error('Invalid attachment marker');
  const bytes = key[3] === -1 ? null : new Uint8Array(await blob.arrayBuffer());
  await api.attachment('block', migrate ? 'import' : 'write', key, bytes ? blob.type : '', bytes);
}
