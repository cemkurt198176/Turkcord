'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const CHUNK = 128 * 1024;
const MAX_CAPTURE = 64 * 1024 * 1024;
const name = 'performance-trace.sqlite';

function openArchive(vault) {
  const file = path.join(vault.folder, 'peers', vault.profile, name);
  const db = vault.openDatabase(file);
  try {
    db.exec(`PRAGMA temp_store=MEMORY;
      CREATE TABLE IF NOT EXISTS traces(slot TEXT PRIMARY KEY,ext TEXT NOT NULL,bytes INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chunks(slot TEXT NOT NULL,seq INTEGER NOT NULL,body BLOB NOT NULL,
      PRIMARY KEY(slot,seq)) WITHOUT ROWID;`);
    return db;
  } catch (error) { db.close(); throw error; }
}

function writer(db, slot) {
  const insert = db.prepare('INSERT INTO chunks VALUES(?,?,?)');
  let seq = 0, bytes = 0;
  return {
    append(body) {
      insert.run(slot, seq++, body);
      bytes += body.length;
    },
    finish(ext) {
      db.prepare('INSERT INTO traces VALUES(?,?,?)').run(slot, ext, bytes);
      return bytes;
    },
  };
}

function checkedPath(root, candidate) {
  const real = fs.realpathSync(candidate);
  const relative = path.relative(fs.realpathSync(root), real);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function compareSource(db, slot, fd) {
  const scratch = Buffer.alloc(CHUNK);
  let offset = 0;
  for (const { body } of db.prepare('SELECT body FROM chunks WHERE slot=? ORDER BY seq').iterate(slot)) {
    if (fs.readSync(fd, scratch, 0, body.length, offset) !== body.length ||
        !scratch.subarray(0, body.length).equals(body)) throw Error('Trace verification failed');
    offset += body.length;
  }
  if (offset !== fs.fstatSync(fd).size) throw Error('Trace size changed');
}

function importFile(vault, file, slot) {
  if (!fs.lstatSync(file).isFile() || !checkedPath(vault.folder, file)) throw Error('Invalid diagnostic file');
  const fd = fs.openSync(file, 'r');
  let db;
  try {
    db = openArchive(vault);
    if (!db.prepare('SELECT 1 FROM traces WHERE slot=?').get(slot)) {
      db.exec('BEGIN IMMEDIATE');
      const out = writer(db, slot);
      const chunk = Buffer.alloc(CHUNK);
      for (let length; (length = fs.readSync(fd, chunk)) > 0;) out.append(chunk.subarray(0, length));
      out.finish('.pftrace');
      db.exec('COMMIT');
      db.close();
      db = openArchive(vault);
    }
    compareSource(db, slot, fd);
    const saved = fs.fstatSync(fd), current = fs.lstatSync(file);
    if (saved.dev !== current.dev || saved.ino !== current.ino ||
        saved.mtimeMs !== current.mtimeMs || saved.size !== current.size) throw Error('Trace file changed');
  } finally {
    if (db?.open) db.close();
    fs.closeSync(fd);
  }
  fs.unlinkSync(file);
}

function migrateProfileTraces(vault) {
  const diagnostics = path.join(vault.folder, 'diagnostics');
  const directory = path.join(diagnostics, vault.profile);
  for (const dir of [diagnostics, directory]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Invalid diagnostic directory');
  }
  for (const [filename, slot] of [['performance.pftrace', 'legacy'], ['performance.pftrace.partial', 'partial']]) {
    const file = path.join(directory, filename);
    if (fs.existsSync(file)) importFile(vault, file, slot);
  }
}

async function captureProfileTrace(vault, debug, active, duration = 3000) {
  if (debug.isAttached()) throw Error('A diagnostic client is already attached');
  const db = openArchive(vault);
  const relative = path.join('peers', vault.profile, name);
  const done = Promise.withResolvers();
  // Capture events may arrive even while Tracing.start is being acknowledged.
  done.promise.catch(() => {});
  let attached = false, started = false, ended = false, bytes = 0, count = 0;
  const check = () => { if (!active()) throw Error('Profile changed'); };
  const out = writer(db, 'current');
  const append = str => {
    const part = Buffer.from(str);
    bytes += part.length;
    if (bytes > MAX_CAPTURE) throw Error('Trace exceeded size limit');
    out.append(part);
  };
  let failed = false;
  const message = (_event, method, params) => {
    if (failed) return;
    try {
      check();
      if (method === 'Tracing.dataCollected') {
        let chunk = '';
        for (const item of params.value) {
          chunk += (count++ ? ',' : '') + JSON.stringify(item);
          if (chunk.length >= CHUNK) { append(chunk); chunk = ''; }
        }
        if (chunk) append(chunk);
      } else if (method === 'Tracing.tracingComplete') {
        ended = true;
        if (params.dataLossOccurred) throw Error('Trace is incomplete');
        done.resolve();
      }
    } catch (error) { failed = true; done.reject(error); }
  };
  const detached = () => { failed = true; done.reject(Error('Diagnostic client detached')); };
  let timeout;
  try {
    db.exec("BEGIN IMMEDIATE; DELETE FROM chunks WHERE slot='current'; DELETE FROM traces WHERE slot='current'");
    append('{"traceEvents":[');
    check();
    debug.attach('1.3');
    attached = true;
    debug.on('message', message);
    debug.on('detach', detached);
    timeout = setTimeout(() => done.reject(Error('Trace timed out')), duration + 10000);
    const start = debug.sendCommand('Tracing.start', {
      transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordUntilFull',
        includedCategories: ['toplevel','gpu','cc','v8.execute'], excludedCategories: ['*'] },
    });
    await Promise.race([start, done.promise]);
    started = true;
    await Promise.race([delay(duration), done.promise]);
    check();
    if (!ended) {
      await Promise.race([debug.sendCommand('Tracing.end'), done.promise]);
      await done.promise;
    }
    check();
    append(']}');
    const size = out.finish('.json');
    db.exec('COMMIT');
    return { file: relative, bytes: size };
  } finally {
    clearTimeout(timeout);
    try {
      if (attached) {
        debug.removeListener('message', message);
        debug.removeListener('detach', detached);
        if (debug.isAttached()) {
          if (started && !ended) void debug.sendCommand('Tracing.end').catch(() => {});
          debug.detach();
        }
      }
    } finally { db.close(); }
  }
}

function preferred(db) {
  return db.prepare("SELECT slot,ext,bytes FROM traces WHERE slot IN ('current','legacy') ORDER BY (slot='current') DESC LIMIT 1").get();
}

function traceExportName(vault) {
  const db = openArchive(vault);
  try {
    const trace = preferred(db);
    return trace ? 'Turkcord-performance' + trace.ext : null;
  } finally { db.close(); }
}

function exportProfileTrace(vault, file) {
  const parent = fs.realpathSync(path.dirname(file));
  if (checkedPath(vault.folder, parent)) throw Error('Choose a destination outside the profile folder');
  const target = path.join(parent, path.basename(file));
  const pending = path.join(parent, '.' + randomUUID() + '.partial');
  const db = openArchive(vault);
  let fd;
  try {
    const trace = preferred(db);
    if (!trace) throw Error('There is no saved performance trace');
    fd = fs.openSync(pending, 'wx', 0o600);
    let bytes = 0;
    for (const { body } of db.prepare('SELECT body FROM chunks WHERE slot=? ORDER BY seq').iterate(trace.slot)) {
      let written = 0;
      while (written < body.length) written += fs.writeSync(fd, body, written, body.length - written);
      bytes += written;
    }
    if (bytes !== trace.bytes) throw Error('Trace size changed');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(pending, target);
  } finally {
    db.close();
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(pending, { force: true });
  }
}

module.exports = { migrateProfileTraces, captureProfileTrace, traceExportName, exportProfileTrace };
