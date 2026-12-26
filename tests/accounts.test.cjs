const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { tmpdir } = require('node:os');
const { LocalAccounts } = require('../accounts.cjs');
function dir(t) {
  const root = fs.realpathSync(tmpdir());
  const folder = fs.mkdtempSync(join(root, 'signalhouse-identity-test-'));
  t.after(() => {
    const target = fs.realpathSync(folder);
    assert.equal(dirname(target), root);
    fs.rmSync(target, { recursive: true, force: true });
  });
  return folder;
}
const password = 'QA only: quiet woodland';
const another = 'QA only: fresh sea breeze';

test('new directories start locked and empty; verifier, name and stable IDs survive a process restart', async (t) => {
  const folder = dir(t),
    first = new LocalAccounts(folder);
  assert.deepEqual(first.status, { hasUsers: false, hasLegacy: false });
  assert.equal(first.host, 'login.signalhouse');
  assert.throws(() => first.identity);
  await assert.rejects(first.register('A', 'a', 'short'));
  const alice = await first.register('Ada', 'ada', password);
  assert.equal(first.host, alice.id + '.signalhouse');
  assert.equal(Object.keys(alice).includes('verifier'), false);
  assert.equal(Object.values(alice).includes(password), false);
  assert.ok(!fs.readFileSync(first.file, 'utf8').includes(password));
  const next = new LocalAccounts(folder);
  assert.equal(next.active, null);
  await assert.rejects(next.login('ada', 'incorrect password'));
  assert.deepEqual(await next.login('ADA', password), alice);
});

test('each profile has its own salted verifier and ID; credential changes require old password', async (t) => {
  const a = new LocalAccounts(dir(t));
  const first = await a.register('One', 'first', password);
  a.lock();
  await assert.rejects(a.register('Other', 'first', another));
  const second = await a.register('Two', 'second', password);
  assert.notEqual(first.peerId, second.peerId);
  assert.notEqual(a.state.accounts[0].verifier.salt, a.state.accounts[1].verifier.salt);
  assert.notEqual(a.state.accounts[0].verifier.value, a.state.accounts[1].verifier.value);
  assert.throws(() => a.describe('Two', 'first'));
  await assert.rejects(a.changePassword(another, password));
  await a.changePassword(password, another);
  a.describe('Revised', 'second');
  assert.equal(a.identity.name, 'Revised');
  a.lock();
  await assert.rejects(a.login('second', password));
  assert.equal((await a.login('second', another)).peerId, second.peerId);
  a.lock();
  assert.equal((await a.login('first', password)).peerId, first.peerId);
});

test('legacy migration requires a file-held single-use code and preserves origin; sample identity is never offered', async (t) => {
  const folder = dir(t),
    oldId = 'ac2cf580-d139-446d-9337-d8d7812d83dd';
  fs.writeFileSync(
    join(folder, 'accounts.json'),
    JSON.stringify({
      active: 'default',
      accounts: [
        { id: 'default', name: 'Deniz', username: 'deniz.local' },
        { id: oldId, name: 'Me', username: 'old.name' },
      ],
    })
  );
  const a = new LocalAccounts(folder);
  assert.equal(a.active, null);
  assert.deepEqual(a.status, { hasUsers: false, hasLegacy: true });
  assert.ok(!fs.readFileSync(a.file, 'utf8').includes('deniz.local'));
  await assert.rejects(a.login('old.name', password));
  await assert.rejects(a.enroll('0'.repeat(40), 'One', 'new.name', password));
  const codes = JSON.parse(fs.readFileSync(a.upgrades, 'utf8'));
  const code = codes.find((x) => x.profile === oldId).setupCode;
  const me = await a.enroll(code, 'Me', 'old.name', password);
  assert.equal(me.id, oldId);
  a.lock();
  await assert.rejects(a.enroll(code, 'X', 'hijack', another));
  const other = await a.enroll(
    codes.find((x) => x.profile === 'default').setupCode,
    'Mine',
    'owner',
    another
  );
  assert.equal(other.id, 'default');
  assert.equal(a.host, 'signalhouse');
  assert.ok(!fs.existsSync(a.upgrades));
  assert.equal(a.status.hasLegacy, false);
});

test('older orphaned origin is recoverable without exposing its contents at startup', async (t) => {
  const folder = dir(t);
  fs.mkdirSync(join(folder, 'web', 'Local Storage', 'leveldb'), { recursive: true });
  const first = new LocalAccounts(folder);
  assert.ok(first.status.hasLegacy);
  assert.equal(first.active, null);
  const reopened = new LocalAccounts(folder),
    code = JSON.parse(fs.readFileSync(first.upgrades, 'utf8'))[0].setupCode;
  await reopened.enroll(code, 'Restored', 'restored', password);
  assert.equal(reopened.host, 'signalhouse');
});

test('invalid protected registry fails closed; simultaneous credential writes cannot overwrite another operation', async (t) => {
  const folder = dir(t),
    a = new LocalAccounts(folder);
  const pending = a.register('One', 'first', password);
  await assert.rejects(a.register('Two', 'second', another));
  await pending;
  a.state.accounts[0].verifier.format = 'unknown';
  fs.writeFileSync(a.file, JSON.stringify(a.state));
  assert.throws(() => new LocalAccounts(folder));
  fs.writeFileSync(a.file, 'null');
  assert.throws(() => new LocalAccounts(folder));
});
