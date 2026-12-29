'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { tmpdir } = require('node:os');
const { randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { ProfileVault } = require('../peer-vault.cjs');
const { LocalAccounts } = require('../accounts.cjs');
const { HistoryStore } = require('../sync-store.cjs');
const { PeerLedger } = require('../peer-ledger.cjs');

function directory(t) {
  const root = fs.realpathSync(tmpdir());
  const dir = fs.mkdtempSync(join(root, 'turkcord-vault-test-'));
  t.after(() => {
    assert.equal(dirname(fs.realpathSync(dir)), root);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('a remembered legacy profile migrates and a copy reopens using its original password', async t => {
  const dir = directory(t);
  const protector = { isEncryptionAvailable: () => true,
    encryptString: x => Buffer.from(x), decryptString: x => x.toString() };
  const password = randomBytes(22).toString('hex');
  let vault = new ProfileVault(dir);
  let accounts = new LocalAccounts(dir, protector, vault);
  const identity = await accounts.register('Sample', 'sample.test', password);
  const root = join(dir, 'peers', identity.id);
  const historyDir = join(dir, 'history', identity.id);
  fs.mkdirSync(historyDir, { recursive: true });
  const file = join(historyDir, 'messages.sqlite');
  const ledger = new PeerLedger(join(root,'identity.sqlite'), {name: 'Sample',
    protect: b => vault.protect(b), unprotect: b => vault.unprotect(b)});
  accounts.active.usernameOwner = ledger.id;
  accounts.save(accounts.state);
  ledger.close();
  const secret = 'fixture-content-' + randomUUID();
  const old = new HistoryStore(file, identity.peerId);
  old.write('dm/fixture', 'create', null, { text: secret });
  old.close();
  accounts.remember(true);
  vault.lock();
  vault = new ProfileVault(dir);
  accounts = new LocalAccounts(dir, protector, vault);
  accounts.restore();
  assert.equal(accounts.identity.username, 'sample.test');
  vault.prepareStorage(accounts.active);
  const read = new HistoryStore(file, identity.peerId, null, f => vault.openDatabase(f));
  assert.equal(read.project('dm/fixture')[0].text, secret);
  read.write('dm/fixture', 'create', null, {text: secret + '-wal'});
  for (const name of fs.readdirSync(historyDir)) assert.ok(!fs.readFileSync(join(historyDir,name)).includes(Buffer.from(secret)));
  read.close();
  const plain = new DatabaseSync(file, {readOnly: true});
  try { assert.throws(() => plain.prepare('SELECT * FROM events').all()); }
  finally { plain.close(); }
  assert.throws(() => vault.openDatabase(join(dir,'peers',randomUUID(),'options.sqlite')));
  const copy = directory(t);
  fs.cpSync(dir, copy, { recursive:true });
  fs.unlinkSync(join(copy,'accounts.json'));
  fs.unlinkSync(join(copy,'remembered-session.json'));
  const copiedVault = new ProfileVault(copy);
  const copied = new LocalAccounts(copy, null, copiedVault);
  assert.deepEqual(copied.profiles.map(a=>a.username), ['sample.test']);
  await assert.rejects(copied.login('sample.test', password+'x'));
  assert.equal((await copied.login('sample.test', password)).peerId, identity.peerId);
  const reopened = new HistoryStore(join(copy,'history',identity.id,'messages.sqlite'), identity.peerId,
    null, f=>copiedVault.openDatabase(f));
  try { assert.equal(reopened.project('dm/fixture').length, 2); } finally { reopened.close(); }
  assert.ok(copiedVault.matchesStoredIdentity(copied.active));
  copied.lock();
  assert.throws(()=>copiedVault.openDatabase(file));
});

test('failed migration preserves the original and a wrong key cannot open the encrypted database', t => {
  const { openProfileDatabase } = require('../native/storage/database.cjs');
  const file = join(directory(t),'options.sqlite');
  const key = randomBytes(32);
  const legacy = new DatabaseSync(file);
  legacy.exec("CREATE TABLE sample(body); INSERT INTO sample VALUES('fixture'); CREATE VIEW old_view AS SELECT body FROM sample");
  legacy.close();
  assert.throws(() => openProfileDatabase(file,key), /schema/);
  const retry = new DatabaseSync(file);
  assert.equal(retry.prepare('SELECT * FROM old_view').get().body, 'fixture');
  retry.exec('DROP VIEW old_view');
  retry.close();
  const db = openProfileDatabase(file,key);
  assert.equal(db.prepare('SELECT * FROM sample').get().body, 'fixture');
  db.close();
  assert.throws(() => openProfileDatabase(file,randomBytes(32)));
  openProfileDatabase(file,key).close();
});
