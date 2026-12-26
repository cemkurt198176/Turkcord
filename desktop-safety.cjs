'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

// Electron source IDs and Windows monitor IDs are different namespaces.
// A missing display_id can only be resolved on a single-monitor desktop.
function captureStillAvailable(choice, displays) {
  if (!choice.id.startsWith('screen:')) return true;
  return choice.displayId
    ? displays.some((display) => String(display.id) === choice.displayId)
    : displays.length === 1;
}

// The app protocol only serves slash-separated relative paths. Reject drive
// letters, alternate data streams and decoded separators before path.resolve.
function appResource(root, name) {
  if (!name || /[:\\\0]/.test(name) || name.split('/').some((part) => !part || part === '.' || part === '..'))
    return null;
  const file = path.resolve(root, name);
  return file.startsWith(root + path.sep) ? file : null;
}

// Keep the last 64 events locally. Avoid URLs, titles, user data, device IDs
// and raw error messages. Logging failures must never interrupt a call.
function createDiagnostics(root, version) {
  const folder = path.join(root, 'diagnostics');
  const file = path.join(folder, 'stability.jsonl');
  const reasons = new Set([
    'abnormal-exit',
    'killed',
    'crashed',
    'oom',
    'launch-failed',
    'integrity-failure',
  ]);
  let queue = Promise.resolve();
  return function record(event, details = {}, context = {}) {
    const row = {
      at: new Date().toISOString(),
      version,
      event,
      reason: reasons.has(details.reason) ? details.reason : undefined,
      exitCode: Number.isInteger(details.exitCode) ? details.exitCode : undefined,
      displayCount: context.displayCount,
      call: !!context.call,
      sharing: !!context.sharing,
      hardwareAcceleration: context.hardwareAcceleration,
    };
    queue = queue
      .then(async () => {
        await fs.mkdir(folder, { recursive: true });
        const size = (await fs.stat(file).catch(() => null))?.size;
        const previous = size && size <= 32768 ? await fs.readFile(file, 'utf8') : '';
        const rows = previous.split('\n').filter(Boolean).slice(-63);
        rows.push(JSON.stringify(row));
        await fs.writeFile(file + '.tmp', rows.join('\n') + '\n');
        await fs.rename(file + '.tmp', file);
      })
      .catch(() => {});
    return queue;
  };
}

module.exports = { captureStillAvailable, appResource, createDiagnostics };
