const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
const { sharedTexture } = require('electron');

function handles(windows) {
  if (!Array.isArray(windows) || !windows.length || windows.length > 128)
    throw Error('Missing palette window');
  return [
    ...new Set(
      windows.map((win) => {
        if (win.isDestroyed()) throw Error('Palette window has closed');
        return win.getNativeWindowHandle().readBigUInt64LE().toString();
      })
    ),
  ];
}

// For an already-selected display. The parent passes physical screen pixels;
// Electron DIP values must be converted on the monitor selected by the user.
function startFilteredDisplay({
  screenPoint,
  fps = 60,
  exclude,
  target,
  token,
  onFailure = () => {},
  fixtureWindow,
}) {
  if (!sharedTexture?.importSharedTexture || !sharedTexture?.sendSharedTexture)
    throw Error('GPU texture transfer unavailable');
  if (!target || !token) throw Error('Missing target renderer');
  const args = fixtureWindow
    ? ['--window-fixture', ...handles([fixtureWindow])]
    : [
        String(Math.round(screenPoint.x)),
        String(Math.round(screenPoint.y)),
        String(Math.max(1, Math.min(120, Math.round(fps) || 60))),
        ...handles(exclude),
      ];
  const worker = spawn(path.join(__dirname, 'FilteredDisplay.exe'), args, {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let closed = false,
    online = false,
    revision = 0,
    errorText = '',
    timer,
    killTimer,
    exited = false;
  const waiting = new Map();
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  function write(line) {
    if (!closed && worker.stdin.writable) worker.stdin.write(line + '\n');
  }
  function stop(err) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    const reason = err || Error('Display capture stopped');
    if (!online) rejectReady(reason);
    for (const entry of waiting.values()) {
      clearTimeout(entry.timeout);
      entry.reject(reason);
    }
    waiting.clear();
    if (worker.stdin.writable) worker.stdin.end('stop\n');
    // Let pending GPU work retire and return the shared handles before
    // terminating a stalled helper. Never leave it holding a capture session.
    if (worker.pid && !exited) killTimer = setTimeout(() => worker.kill(), 2500).unref();
    if (err) onFailure(err);
  }
  worker.on('error', stop);
  worker.once('exit', () => {
    exited = true;
    clearTimeout(killTimer);
    stop(Error(errorText.trim() || 'Filtered display exited'));
  });
  worker.stdin.on('error', (err) => stop(err));
  worker.stderr.on('data', (data) => {
    errorText = (errorText + data).slice(-600);
  });
  const lines = readline.createInterface({ input: worker.stdout });
  lines.on('line', (line) => {
    if (closed) return;
    const match = /^frame ([0-2]) (\d+) (\d+) (\d+) (\d+) (\d+) (\d+)$/.exec(line);
    if (!match) {
      stop(Error('Invalid filtered display response'));
      return;
    }
    const [, slot, sequence, handle, w, h, us, rev] = match;
    if (Number(rev) < revision) {
      write('free ' + slot + ' ' + sequence);
      return;
    }
    const ntHandle = Buffer.alloc(8);
    ntHandle.writeBigUInt64LE(BigInt(handle));
    let imported;
    try {
      imported = sharedTexture.importSharedTexture({
        textureInfo: {
          pixelFormat: 'bgra',
          codedSize: { width: Number(w), height: Number(h) },
          timestamp: Number(us),
          handle: { ntHandle },
        },
        allReferencesReleased: () => write('free ' + slot + ' ' + sequence),
      });
    } catch (error) {
      stop(error);
      return;
    }
    sharedTexture
      .sendSharedTexture({ frame: target, importedSharedTexture: imported }, 'turkcord-board-display', token)
      .then(() => {
        if (closed || Number(rev) < revision) return;
        if (!online) {
          clearTimeout(timer);
          online = true;
          resolveReady();
        }
        for (const [id, entry] of waiting)
          if (id <= Number(rev)) {
            clearTimeout(entry.timeout);
            waiting.delete(id);
            entry.resolve();
          }
      })
      .catch(stop)
      .finally(() => imported.release());
  });
  timer = setTimeout(() => stop(Error('Timed out waiting for a filtered display frame')), 6500);
  return {
    ready,
    close: () => stop(),
    setFrameRate(rate) {
      if (Number.isFinite(rate)) write('fps ' + Math.max(1, Math.min(120, Math.round(rate))));
    },
    setExcluded(windows) {
      if (closed) return Promise.reject(Error('Display capture closed'));
      const ids = handles(windows),
        id = ++revision;
      const promise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => stop(Error('Timed out updating palette exclusion')), 5000);
        waiting.set(id, { resolve, reject, timeout });
      });
      write('exclude ' + id + ' ' + ids.join(' '));
      return promise;
    },
  };
}

module.exports = { startFilteredDisplay };
