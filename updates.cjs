'use strict';
const { msg } = require('./app/locale-format.mjs');


// Repository, version, byte count and digest come from a signed release record
// checked here in main, including when a scheduled check starts installation.
const { createHash, verify, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const { createWriteStream, unlinkSync, rmdirSync } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const os = require('node:os');

const packageName = 'Turkcord-Portable-Windows-x64.zip';
const hosts = new Set([
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const callError = msg('Güncellemek için önce aramayı bitir.');

function parts(version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version))
    throw Error('Invalid release version');
  return version.split('.').map(Number);
}

function releaseLabel(version) {
  const [major, minor, patch] = parts(version);
  if (!patch) return 'v' + major + '.' + minor;
  if (!minor) return 'v' + major + '.' + String(patch).padStart(2, '0');
  return 'v' + version;
}

function newer(version, current) {
  const next = parts(version),
    old = parts(current);
  for (let n = 0; n < 3; n++) if (next[n] !== old[n]) return next[n] > old[n];
  return false;
}

function verifyUpdate(record, config) {
  const { version, label, sha256, size, signature } = record;
  if (
    !/^[a-zA-Z0-9-]+\/Turkcord$/.test(config.repository) ||
    label !== releaseLabel(version) ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 512 * 1024 * 1024 ||
    typeof signature !== 'string' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(signature)
  )
    throw Error('Invalid release metadata');
  // v1.01 pins this original publisher identifier. It is part of the signed
  // bytes, independent of the current GitHub URL used for downloads.
  const publisher = config.repository + '-Downloads';
  const payload = ['Turkcord-win32-x64-v1', publisher, version, label, size, sha256].join('\n');
  const key = {
    key: Buffer.from(config.publicKey, 'base64'),
    type: 'spki',
    format: 'der',
    dsaEncoding: 'ieee-p1363',
  };
  if (!verify('sha256', Buffer.from(payload), key, Buffer.from(signature, 'base64')))
    throw Error('Release signature did not match');
  return Object.freeze({ version, label, size, sha256, signature });
}

// A pre-v1.09 installation has no seen-version marker. During an automatic
// upgrade the installer keeps the previous package until startup is confirmed.
function previousInstalledVersion(root, args) {
  if (!args.includes('--updated')) return null;
  const job = args.find((arg) => arg.startsWith('--update-job='))?.slice('--update-job='.length);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job || '')) return null;
  const stage = path.join(root, '.tc-update-' + job);
  const { readFileSync } = require('node:fs');
  try {
    const members = readFileSync(path.join(stage, 'members.txt'), 'utf8').split(/\r?\n/);
    const slot = members.findIndex((name) => name.replaceAll('\\', '/') === 'resources/app/package.json');
    if (slot < 0) return null;
    const pkg = JSON.parse(readFileSync(path.join(stage, slot + '.old'), 'utf8'));
    if (pkg.name !== 'turkcord') return null;
    parts(pkg.version);
    return pkg.version;
  } catch {
    return null;
  }
}

function unreadReleaseNotes(current, previous, existingInstall) {
  const { releaseHighlights } = require('./app/release-highlights.mjs');
  if (!existingInstall && !previous) return [];
  if (previous) {
    try { if (!newer(current, previous)) return []; }
    catch { previous = null; }
  }
  return Object.entries(releaseHighlights)
    .filter(([version]) => !newer(version, current) && (previous ? newer(version, previous) : version === current))
    .sort(([a], [b]) => newer(a, b) ? -1 : 1)
    .map(([version, items]) => ({ label: releaseLabel(version), items }));
}

// Follow GitHub's short-lived CDN redirects without forwarding any user
// credentials. Refuse redirects to other protocols, domains or ports.
async function fetchAsset(url, signal, request = fetch) {
  let target = new URL(url);
  for (let count = 0; count <= 5; count++) {
    if (
      target.protocol !== 'https:' ||
      target.port ||
      target.username ||
      target.password ||
      !hosts.has(target.hostname)
    )
      throw Error('Untrusted release host');
    const response = await request(target.href, {
      redirect: 'manual',
      signal,
      credentials: 'omit',
      headers: {
        'User-Agent': 'Turkcord-Updater',
        'Cache-Control': 'no-cache',
        'Accept-Encoding': 'identity',
      },
    });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) throw Error('Release unavailable');
    target = new URL(location, target);
  }
  throw Error('Too many redirects');
}

async function receiveOffer(config) {
  const url = 'https://github.com/' + config.repository + '/releases/latest/download/update.json';
  const response = await fetchAsset(url, AbortSignal.timeout(15000));
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 8192) throw Error('Oversize update notice');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function downloadPackage(config, record, destination, progress, request = fetch) {
  const offer = verifyUpdate(record, config);
  const url =
    'https://github.com/' + config.repository + '/releases/download/' + offer.label + '/' + packageName;
  const signal = AbortSignal.timeout(20 * 60 * 1000);
  const response = await fetchAsset(url, signal, request);
  const digest = createHash('sha256');
  let length = 0,
    last = 0;
  // Stream to disk so the complete portable distribution is never buffered
  // in the renderer or kept in memory on low-spec machines.
  await pipeline(
    response.body,
    async function* (stream) {
      for await (const chunk of stream) {
        length += chunk.byteLength;
        if (length > offer.size) throw Error('Unexpected package length');
        digest.update(chunk);
        const percent = Math.floor((100 * length) / offer.size);
        if (percent !== last) progress((last = percent));
        yield chunk;
      }
    },
    createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
    { signal }
  );
  if (length !== offer.size || digest.digest('hex') !== offer.sha256)
    throw Error('Package verification failed');
}

async function launchInstaller(job, offer, inCall) {
  const helper = path.join(job, 'Install-Update.ps1');
  await fs.copyFile(path.join(__dirname, 'Install-Update.ps1'), helper);
  // The host waits until the package is staged and the installation is
  // reserved. It exits before we quit, leaving no lock on its own binary.
  const child = spawn(
    path.join(__dirname, 'native', 'UpdateHost.exe'),
    [path.basename(job).slice('Turkcord-Update-'.length), String(process.pid), offer.sha256, offer.version],
    { detached: true, windowsHide: true, stdio: 'ignore', cwd: os.tmpdir() }
  );
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  const ready = await fs.stat(path.join(job, 'ready')).catch(() => null);
  if (code !== 0 || !ready?.isFile() || inCall()) {
    if (ready) await fs.writeFile(path.join(job, 'cancel'), 'cancel');
    throw Error('Installer could not prepare the update');
  }
}

async function applyUpdate({ config, offer, progress, installing, inCall, waitForCall, quit }) {
  const job = path.join(os.tmpdir(), 'Turkcord-Update-' + randomUUID());
  await fs.mkdir(job, { mode: 0o700 });
  const archive = path.join(job, 'update.zip');
  // A user may quit while the verified ZIP is waiting for a call to end.
  // Once the installer owns the job it performs its own cleanup and rollback.
  function discardOnExit() {
    try { unlinkSync(archive); } catch {}
    try { rmdirSync(job); } catch {}
  }
  process.once('exit', discardOnExit);
  try {
    await downloadPackage(config, offer, archive, progress);
    await waitForCall();
    installing();
    process.off('exit', discardOnExit);
    await launchInstaller(job, offer, inCall);
  } catch (error) {
    // After handoff the helper also cleans its own known files. Never remove
    // an entire folder on the strength of a path from another process.
    for (const file of [archive, path.join(job, 'Install-Update.ps1')]) await fs.unlink(file).catch(() => {});
    await fs.rmdir(job).catch(() => {});
    throw error;
  } finally {
    process.off('exit', discardOnExit);
  }
  quit();
}

async function confirmStartup(args) {
  if (!args.includes('--updated')) return;
  const id = args.find((arg) => arg.startsWith('--update-job='))?.slice('--update-job='.length);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id || '')) return;
  const job = path.join(os.tmpdir(), 'Turkcord-Update-' + id);
  if ((await fs.lstat(job)).isDirectory() && (await fs.lstat(path.join(job, 'ready'))).isFile())
    await fs.writeFile(path.join(job, 'started'), 'started', { flag: 'wx' });
}

function createUpdater({
  config,
  current,
  folder,
  notify,
  inCall = () => false,
  quit,
  receive = receiveOffer,
  apply = applyUpdate,
  failed = false,
  automatic = false,
}) {
  const cache = path.join(folder, 'pending-update.json');
  const rollback = path.join(folder, 'rolled-back-update.json');
  let state = { phase: 'idle' },
    offer,
    blockedVersion,
    wake,
    applying = false,
    first = true,
    checking,
    refreshingInstall = false;
  const busy = () => applying || ['downloading', 'installing'].includes(state.phase);
  function set(phase, extra = {}) {
    state = { phase, prompt: false, version: offer?.version, label: offer?.label, ...extra };
    notify(state);
    return state;
  }
  function consider(raw) {
    const checked = verifyUpdate(raw, config);
    if (busy() || !newer(checked.version, offer?.version || current)) return false;
    offer = checked;
    if (failed) {
      failed = false;
      blockedVersion = checked.version;
    }
    if (checked.version === blockedVersion) {
      set('error', { error: msg('Güncelleme geri alındı. Önceki sürüm çalışıyor. Tekrar deneyebilirsin.') });
    } else set('available', { prompt: !automatic && !inCall() });
    return true;
  }
  function refreshOffer() {
    if (busy()) return;
    // Share an in-flight check between startup, the timer and the button.
    checking ??= refresh().finally(() => {
      checking = undefined;
    });
    return checking;
  }
  async function refresh() {
    try {
      if (first) {
        first = false;
        try {
          if ((await fs.stat(rollback)).size <= 8192)
            blockedVersion = verifyUpdate(JSON.parse(await fs.readFile(rollback, 'utf8')), config).version;
        } catch { /* No previous rollback on this installation. */ }
        const markRollback = failed;
        try {
          if ((await fs.stat(cache)).size > 8192) throw Error('Invalid cache');
          if (!consider(JSON.parse(await fs.readFile(cache, 'utf8')))) await fs.unlink(cache);
        } catch {
          /* No signed pending notice on this installation. */
        }
        if (markRollback && offer && offer.version === blockedVersion)
          await fs.writeFile(rollback, JSON.stringify(offer), { mode: 0o600 });
      }
      const record = await receive(config);
      if (consider(record)) {
        await fs.writeFile(cache + '.tmp', JSON.stringify(offer), { mode: 0o600 });
        await fs.rename(cache + '.tmp', cache);
        if (offer.version === blockedVersion)
          await fs.writeFile(rollback, JSON.stringify(offer), { mode: 0o600 });
      }
    } catch {
      /* Offline or invalid metadata cannot prevent startup or erase a valid notice. */
    }
  }
  async function install() {
    if (!offer || busy() || refreshingInstall) return state;
    if (inCall()) return set('error', { error: callError });
    // Only the latest ZIP stays online. Never silently substitute a different
    // version for the one the user agreed to install.
    const accepted = offer;
    refreshingInstall = true;
    try {
      await refreshOffer();
    } finally {
      refreshingInstall = false;
    }
    if (offer !== accepted || busy()) return state;
    if (inCall()) return set('error', { error: callError });
    return applyOffer();
  }
  // A call may begin while an archive is downloading. Keep that verified
  // download and wait before granting the installer permission to restart.
  async function waitForCall() {
    while (inCall()) {
      set('waiting');
      await new Promise((resolve) => { wake = resolve; });
      wake = undefined;
    }
  }
  async function applyOffer() {
    if (busy() || !offer) return state;
    applying = true;
    set('downloading', { progress: 0 });
    try {
      await apply({
        config,
        offer,
        inCall,
        waitForCall,
        quit,
        progress: (value) => set('downloading', { progress: value }),
        installing: () => set('installing'),
      });
    } catch {
      if (automatic && inCall()) set('waiting');
      else set('error', {
        error: inCall() ? callError : msg('Güncelleme tamamlanamadı. Bağlantını ve boş disk alanını kontrol edip tekrar dene.'),
      });
    } finally {
      applying = false;
    }
    return state;
  }
  function autoInstall() {
    if (!automatic || !offer || offer.version === blockedVersion || busy() || refreshingInstall) return state;
    if (inCall()) return set('waiting');
    return applyOffer();
  }
  async function check() {
    await refreshOffer();
    return autoInstall();
  }
  function activityChanged() {
    if (inCall()) return;
    if (wake) wake();
    else if (state.phase === 'waiting') return autoInstall();
  }
  return {
    get: () => state,
    check,
    install,
    activityChanged,
    later: () => (state.phase === 'available' ? set('available') : state),
  };
}

module.exports = {
  previousInstalledVersion,
  unreadReleaseNotes,
  newer,
  releaseLabel,
  verifyUpdate,
  fetchAsset,
  downloadPackage,
  createUpdater,
  confirmStartup,
};
