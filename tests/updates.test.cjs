const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  newer,
  verifyUpdate,
  createUpdater,
  fetchAsset,
  downloadPackage,
  releaseLabel,
  previousInstalledVersion,
  unreadReleaseNotes,
} = require('../updates.cjs');

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const config = {
  repository: 'demo/Turkcord',
  publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
};
const bytes = Buffer.from('local test archive');
function manifest(version = '1.0.10') {
  const size = bytes.length,
    sha256 = createHash('sha256').update(bytes).digest('hex');
  const label = releaseLabel(version);
  const payload = ['Turkcord-win32-x64-v1', 'demo/Turkcord-Downloads', version, label, size, sha256].join(
    '\n'
  );
  const signature = sign('sha256', Buffer.from(payload), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  return { version, label, size, sha256, signature };
}
async function temporary(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-updates-'));
  t.after(async () => {
    for (const name of ['pending-update.json', 'rolled-back-update.json', 'archive.zip'])
      await fs.unlink(path.join(folder, name)).catch(() => {});
    await fs.rmdir(folder);
  });
  return folder;
}
test('release highlights cover the packaged version and appear only for upgrades', () => {
  const current = require('../package.json').version;
  assert.equal(unreadReleaseNotes(current, null, true)[0].label, releaseLabel(current));
  assert.deepEqual(unreadReleaseNotes(current, null, false), []);
  assert.deepEqual(unreadReleaseNotes(current, current, true), []);
  assert.deepEqual(unreadReleaseNotes('1.0.8', '1.0.9', true), []);
  assert.deepEqual(unreadReleaseNotes('1.0.9', '1.0.7', true).map(r => r.label), ['v1.09', 'v1.08']);
  assert.deepEqual(unreadReleaseNotes('1.0.9', '1.0.8', true).map(r => r.label), ['v1.09']);
});

test('an installer upgrade can identify versions that predate release cards', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-notes-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const job = '9a2b6902-9a53-4bcd-8c26-90d6960c024b';
  const args = ['--updated', '--update-job=' + job];
  const stage = path.join(root, '.tc-update-' + job);
  await fs.mkdir(stage);
  await fs.writeFile(path.join(stage, 'members.txt'), 'Turkcord.exe\r\nresources/app/package.json\r\n');
  await fs.writeFile(path.join(stage, '1.old'), JSON.stringify({name:'turkcord', version:'1.0.7'}));
  assert.equal(previousInstalledVersion(root, args), '1.0.7');
  assert.equal(previousInstalledVersion(root, []), null);
  assert.equal(previousInstalledVersion(root, ['--updated', '--update-job=../elsewhere']), null);
});

test('release labels use the requested numbering and compare versions numerically', () => {
  assert.equal(releaseLabel('1.0.0'), 'v1.0');
  assert.equal(releaseLabel('1.0.1'), 'v1.01');
  assert.equal(releaseLabel('1.0.10'), 'v1.10');
  assert.ok(newer('1.0.10', '1.0.9'));
  assert.ok(!newer('1.0.1', '1.0.1'));
  assert.ok(!newer('1.0.9', '2.0.0'));
  for (const bad of ['v1.1', '1.02.3', '1.0.4-preview', '3.0.-1']) assert.throws(() => releaseLabel(bad));
});
test('tampering with any release field or publisher invalidates the signed offer', () => {
  const valid = manifest();
  assert.equal(verifyUpdate(valid, config).version, '1.0.10');
  for (const patch of [
    { size: 1 },
    { version: '1.0.11' },
    { label: 'v1.11' },
    { sha256: 'b'.repeat(64) },
    { signature: 'invalid' },
  ])
    assert.throws(() => verifyUpdate({ ...valid, ...patch }, config));
  assert.throws(() => verifyUpdate(valid, { ...config, repository: 'other/Turkcord' }));
});
test('only HTTPS GitHub asset redirects are followed', async () => {
  const start = 'https://github.com/demo/Turkcord/releases/latest/download/update.json';
  for (const location of [
    'http://github.com/a',
    'https://github.com.example.com/x',
    'https://example.com/',
    'https://name@github.com/x',
  ]) {
    let calls = 0;
    await assert.rejects(
      fetchAsset(start, undefined, async () => {
        calls++;
        return Response.redirect(location);
      })
    );
    assert.equal(calls, 1);
  }
  let calls = 0;
  const response = await fetchAsset(start, undefined, async () =>
    ++calls === 1
      ? Response.redirect('https://release-assets.githubusercontent.com/file')
      : new Response('ok')
  );
  assert.equal(await response.text(), 'ok');
});
test('downloader checks the exact byte count and hash before handing off', async (t) => {
  const folder = await temporary(t);
  const zip = path.join(folder, 'archive.zip');
  const update = manifest();
  await downloadPackage(
    config,
    update,
    zip,
    () => {},
    async () => new Response(bytes)
  );
  assert.deepEqual(await fs.readFile(zip), bytes);
  for (const body of [Buffer.from('x'), Buffer.alloc(bytes.length), Buffer.alloc(bytes.length + 1)]) {
    await fs.unlink(zip).catch(() => {});
    await assert.rejects(
      downloadPackage(
        config,
        update,
        zip,
        () => {},
        async () => new Response(body)
      )
    );
  }
});
test('Later persists across navigation, the signed notice survives offline startup and clears after update', async (t) => {
  const folder = await temporary(t);
  const base = { config, folder, current: '1.0.1', receive: async () => manifest(), notify: () => {} };
  const updater = createUpdater(base);
  await updater.check();
  assert.equal(updater.get().prompt, true);
  updater.later();
  await updater.check();
  assert.equal(updater.get().phase, 'available');
  assert.equal(updater.get().prompt, false);
  const offline = createUpdater({
    ...base,
    receive: async () => {
      throw Error('offline');
    },
  });
  await offline.check();
  assert.equal(offline.get().phase, 'available');
  assert.equal(offline.get().prompt, true);
  const upgraded = createUpdater({ ...base, current: '1.0.10' });
  await upgraded.check();
  assert.equal(upgraded.get().phase, 'idle');
});
test('a later release replaces a deferred offer and requires a fresh decision', async (t) => {
  let latest = manifest('1.0.2');
  const installs = [];
  const updater = createUpdater({
    config,
    folder: await temporary(t),
    current: '1.0.1',
    receive: async () => latest,
    notify: () => {},
    apply: async ({ offer }) => {
      installs.push(offer.version);
    },
  });
  await updater.check();
  updater.later();
  latest = manifest('1.0.3');
  await updater.install();
  assert.deepEqual(installs, []);
  assert.equal(updater.get().label, 'v1.03');
  assert.equal(updater.get().prompt, true);
  await updater.install();
  assert.deepEqual(installs, ['1.0.3']);
});
test('an active call blocks installation, duplicate clicks start one download and errors retain retry', async (t) => {
  let busy = true,
    jobs = 0;
  const updater = createUpdater({
    config,
    folder: await temporary(t),
    current: '1.0.1',
    receive: async () => manifest(),
    notify: () => {},
    inCall: () => busy,
    apply: async () => {
      jobs++;
      throw Error('private error');
    },
  });
  await updater.check();
  await updater.install();
  assert.equal(jobs, 0);
  assert.equal(updater.get().error, 'G\u00fcncellemek i\u00e7in \u00f6nce aramay\u0131 bitir.');
  assert.equal(updater.get().phase, 'error');
  busy = false;
  await Promise.all([updater.install(), updater.install()]);
  assert.equal(jobs, 1);
  assert.equal(updater.get().phase, 'error');
  assert.ok(!JSON.stringify(updater.get()).includes('private error'));
});

test('scheduled updates install once without a prompt and wait for an existing call', async (t) => {
  let active = true, installs = 0;
  const states = [];
  const updater = createUpdater({
    config, folder: await temporary(t), current: '1.0.8', automatic: true,
    inCall: () => active, receive: async () => manifest(), notify: s => states.push(s),
    apply: async ({installing}) => { installs++; installing(); },
  });
  await Promise.all([updater.check(), updater.check()]);
  assert.equal(installs, 0);
  assert.equal(updater.get().phase, 'waiting');
  active = false;
  await Promise.all([updater.activityChanged(), updater.activityChanged(), updater.check()]);
  assert.equal(installs, 1);
  assert.ok(states.every(s => !s.prompt));
});

test('a call starting mid-download resumes the same verified installation on hangup', async (t) => {
  let active = false, downloads = 0, restarts = 0, waiting;
  const paused = new Promise(resolve => { waiting = resolve; });
  const updater = createUpdater({
    config, folder: await temporary(t), current: '1.0.8', automatic: true,
    inCall: () => active, receive: async () => manifest(),
    notify: s => { if (s.phase === 'waiting') waiting(); },
    apply: async ({waitForCall, installing}) => {
      downloads++; active = true; await waitForCall();
      assert.equal(active, false); installing(); restarts++;
    },
  });
  const done = updater.check();
  await paused;
  await updater.activityChanged();
  assert.equal(restarts, 0);
  active = false; updater.activityChanged(); await done;
  assert.deepEqual([downloads, restarts], [1, 1]);
});

test('a rolled-back release stays manual after relaunch; a newer signed release installs automatically', async (t) => {
  const folder = await temporary(t);
  let latest = manifest('1.0.9');
  const installed = [];
  const options = {
    config, folder, current: '1.0.8', automatic: true, receive: async () => latest,
    notify: () => {}, apply: async ({offer}) => { installed.push(offer.version); },
  };
  await fs.writeFile(path.join(folder,'pending-update.json'),JSON.stringify(latest));
  await createUpdater({...options, failed:true}).check();
  const restarted = createUpdater(options);
  await restarted.check();
  assert.deepEqual(installed, []);
  assert.equal(restarted.get().phase,'error');
  latest = manifest('1.0.10');
  await restarted.check();
  assert.deepEqual(installed,['1.0.10']);
});
