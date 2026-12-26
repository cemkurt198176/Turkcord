const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { captureStillAvailable, createDiagnostics, appResource } = require('../desktop-safety.cjs');

test('disconnected screens invalidate only the matching display or an ambiguous selection', () => {
  const available = [{ id: 42 }, { id: 71 }];
  assert.ok(captureStillAvailable({ id: 'window:9:0' }, available));
  assert.ok(captureStillAvailable({ id: 'screen:0:0', displayId: '42' }, available));
  assert.ok(!captureStillAvailable({ id: 'screen:1:0', displayId: '9' }, available));
  assert.ok(!captureStillAvailable({ id: 'screen:1:0', displayId: '' }, available));
  assert.ok(captureStillAvailable({ id: 'screen:0:0', displayId: '' }, [{ id: 42 }]));
});

test('app resources stay inside their origin directory', () => {
  const root = path.resolve('app');
  assert.equal(appResource(root, 'assets/brand/login.webm'), path.join(root, 'assets/brand/login.webm'));
  for (const name of [
    '../main.cjs',
    'assets/../../main.cjs',
    '../app/other.js',
    'C:extra.js',
    'folder\\other.js',
    'bad\0name.js',
  ]) {
    assert.equal(appResource(root, name), null);
  }
});

test('local crash breadcrumbs are bounded and omit free-form details', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-check-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const log = createDiagnostics(root, '1.0.0');
  await Promise.all(
    Array.from({ length: 75 }, (_, i) =>
      log(
        'gpu',
        {
          reason: 'crashed',
          exitCode: i,
          name: 'private window',
          message: 'private message',
        },
        { displayCount: 2, call: true, sharing: true }
      )
    )
  );
  const raw = await fs.readFile(path.join(root, 'diagnostics', 'stability.jsonl'), 'utf8');
  assert.ok(!raw.includes('private'));
  const rows = raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 64);
  assert.equal(rows.at(-1).exitCode, 74);
  assert.equal(rows.at(-1).displayCount, 2);
});
