'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { randomBytes, randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { openProfileDatabase } = require('../native/storage/database.cjs');
const { migrateProfileTraces, captureProfileTrace, traceExportName, exportProfileTrace } =
  require('../native/storage/profile-trace.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'turkcord-trace-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const key = randomBytes(32);
  const vault = { folder: path.join(root, 'data'), profile: randomUUID(),
    openDatabase: file => openProfileDatabase(file, key) };
  fs.mkdirSync(path.join(vault.folder, 'peers', vault.profile), { recursive: true });
  return { root, vault };
}

class EventTrace extends EventEmitter {
  constructor(events) {
    super();
    this.events = events;
  }
  isAttached() { return Boolean(this.attached); }
  attach() { this.attached = true; }
  detach() { this.attached = false; }
  async sendCommand(method, config) {
    if (method === 'Tracing.start') {
      assert.equal(config.transferMode, 'ReportEvents');
      this.emit('message', {}, 'Tracing.dataCollected', { value: this.events });
    } else if (method === 'Tracing.end') {
      this.emit('message', {}, 'Tracing.tracingComplete', { dataLossOccurred: false });
    } else throw Error('unexpected command');
  }
}

test('diagnostic capture commits encrypted event chunks and exports only on explicit request', async t => {
  const { root, vault } = fixture(t);
  const events = [{ name: 'synthetic diagnostic marker', ts: 15 }, { name: 'frame', ts: 25 }];
  const debug = new EventTrace(events);
  const result = await captureProfileTrace(vault, debug, () => true, 0);
  assert.equal(debug.isAttached(), false);
  const contents = fs.readFileSync(path.join(vault.folder, result.file));
  assert.equal(contents.includes(Buffer.from(events[0].name)), false);
  const dest = path.join(root, traceExportName(vault));
  assert.match(dest, /\.json$/);
  assert.throws(() => exportProfileTrace(vault, path.join(vault.folder,'trace.json')), /outside/);
  exportProfileTrace(vault, dest);
  const bytes = fs.readFileSync(dest);
  assert.equal(bytes.length, result.bytes);
  assert.deepEqual(JSON.parse(bytes).traceEvents, events);
  let checks = 0;
  await assert.rejects(captureProfileTrace(vault, new EventTrace([{ name: 'aborted' }]), () => ++checks === 1, 0));
  exportProfileTrace(vault, dest);
  assert.deepEqual(fs.readFileSync(dest), bytes);
});

test('previous complete and partial traces migrate byte-for-byte; interrupted cleanup retries safely', t => {
  const { root, vault } = fixture(t);
  const dir = path.join(vault.folder, 'diagnostics', vault.profile);
  fs.mkdirSync(dir, { recursive: true });
  const original = path.join(dir,'performance.pftrace');
  const complete = randomBytes(300000), partial = Buffer.from('partial private trace test');
  fs.writeFileSync(original, complete);
  fs.writeFileSync(original + '.partial', partial);
  migrateProfileTraces(vault);
  assert.deepEqual(fs.readdirSync(dir), []);
  const dbfile = path.join(vault.folder, 'peers', vault.profile, 'performance-trace.sqlite');
  assert.equal(fs.readFileSync(dbfile).includes(partial),false);
  const db = vault.openDatabase(dbfile);
  try { assert.deepEqual(db.prepare("SELECT body FROM chunks WHERE slot='partial'").get().body,partial); }
  finally { db.close(); }
  fs.writeFileSync(original, complete);
  migrateProfileTraces(vault);
  const dest = path.join(root, traceExportName(vault));
  assert.match(dest, /\.pftrace$/);
  exportProfileTrace(vault,dest);
  assert.deepEqual(fs.readFileSync(dest),complete);
  fs.writeFileSync(original, Buffer.from('conflicting copy'));
  assert.throws(() => migrateProfileTraces(vault));
  assert.equal(fs.readFileSync(original,'utf8'),'conflicting copy');
});
