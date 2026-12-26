import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LocalAccounts } from '../accounts.cjs';
import { PeerLedger } from '../peer-ledger.cjs';
import { ProfileVault, ready } from '../peer-vault.cjs';
import { CoordinationClient } from '../native/transport/coordination.cjs';

const { Miniflare, convertV4MiniflareOptions } = await import(
  process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare'
);
const root = dirname(fileURLToPath(import.meta.url));
const options = {
  modules: ['worker.mjs', 'protocol.mjs'].map((file) => ({ type: 'ESModule', path: join(root, file) })),
  modulesRoot: root,
  compatibilityDate: '2026-12-01',
  durableObjects: { DIRECTORY: { className: 'CoordinationDirectory', useSQLite: true } },
  durableObjectsPersist: false,
  port: 0,
};
const worker = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);
const dirs = [],
  password = 'local test password',
  url = (await worker.ready).origin;
await ready;
function device(folder = mkdtempSync(join(tmpdir(), 'turkcord-claim-'))) {
  if (!dirs.includes(folder)) dirs.push(folder);
  const vault = new ProfileVault(folder);
  const state = { folder };
  state.account = new LocalAccounts(folder, null, vault, async (a, recovery) => {
    const ledger = new PeerLedger(join(folder, 'peers', a.id, 'identity.sqlite'), {
      name: a.name,
      protect: (b) => vault.protect(b),
      unprotect: (b) => vault.unprotect(b),
    });
    try {
      if (recovery) ledger.restoreIdentity(recovery.pem, recovery.recoveryCode);
      const client = new CoordinationClient(url, ledger, { allowLocal: true });
      if (state.legacyPublish) {
        await client.publish(a);
        assert.equal(
          client.directoryReady,
          false,
          'Publishing directly must respect the existing reservation'
        );
      }
      await client.claim(a.username);
      state.backup = ledger.exportIdentity();
      await client.publish(a);
      assert.ok(client.directoryReady);
      await client.unpublish();
      if (state.loseReply) throw Error('dropped reply');
      return ledger.id;
    } finally {
      ledger.close();
    }
  });
  return state;
}
try {
  const a = device(),
    b = device();
  const results = await Promise.allSettled([
    a.account.register('One', 'Example', password),
    b.account.register('Two', 'example', password),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'username_taken');
  const owner = results[0].status === 'fulfilled' ? a : b;
  const fresh = device();
  fresh.legacyPublish = true;
  await assert.rejects(fresh.account.register('New', 'example', password), { code: 'username_taken' });
  assert.equal(fresh.account.active, null);
  fresh.legacyPublish = false;
  await fresh.account.register('Restored', 'example', password, owner.backup);
  assert.equal(fresh.backup.endpointId, owner.backup.endpointId);
  assert.equal(fresh.account.active.usernameOwner, owner.backup.endpointId);
  fresh.account.lock();
  fresh.account.reserveName = () => {
    throw Error('offline');
  };
  await fresh.account.login('EXAMPLE', password);
  const retry = device();
  retry.loseReply = true;
  await assert.rejects(retry.account.register('Retry', 'retry.user', password), /dropped reply/);
  assert.equal(retry.account.active, null);
  const restarted = device(retry.folder);
  await restarted.account.register('Retry', 'retry.user', password);
  assert.equal(restarted.backup.endpointId, retry.backup.endpointId);
  console.log(
    'Passed: single race winner, duplicate name after reset and unpublish, original key recovery, offline login, interrupted registration with same key after restart.'
  );
} finally {
  await worker.dispose();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}
