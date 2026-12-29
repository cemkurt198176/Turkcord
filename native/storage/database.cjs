'use strict';
const fs = require('node:fs');
const Database = process.platform === 'win32' && process.arch === 'x64'
  ? require('better-sqlite3-multiple-ciphers/win32-x64')
  : require('better-sqlite3-multiple-ciphers');

function plaintext(file) {
  if (!fs.existsSync(file)) return false;
  const header = Buffer.alloc(16);
  const fd = fs.openSync(file, 'r');
  try { return fs.readSync(fd, header) === 16 && header.equals(Buffer.from('SQLite format 3\0')); }
  finally { fs.closeSync(fd); }
}

function keyed(file, key, options) {
  const db = new Database(file, options);
  try {
    db.pragma("cipher='sqlcipher'");
    if (db.pragma('cipher', { simple: true }) !== 'sqlcipher') throw Error('SQLCipher is unavailable');
    db.key(key);
    db.pragma('schema_version');
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA synchronous=FULL');
    return db;
  } catch (error) { db.close(); throw error; }
}

// Hold the original database until the encrypted copy has committed and reopened.
// Only ordinary Turkcord tables and indexes are supported by this migration.
function migrate(file, key) {
  const stage = file + '.vault-migration';
  const source = new Database(file, { fileMustExist: true });
  let dest;
  let finished = false;
  try {
    if (source.pragma('journal_mode=DELETE', { simple: true }) !== 'delete')
      throw Error('Profile database is busy');
    source.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN IMMEDIATE');
    fs.rmSync(stage, { force: true });
    fs.rmSync(stage + '-journal', { force: true });
    dest = keyed(stage, key);
    dest.exec('PRAGMA journal_mode=DELETE; BEGIN');
    const schema = source.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid").all();
    const quote = name => '"' + name.replaceAll('"', '""') + '"';
    for (const { type, name, sql } of schema) {
      if (type === 'index') continue;
      if (type !== 'table' || !/^CREATE TABLE\s/i.test(sql) || name.startsWith('sqlite_'))
        throw Error('Unsupported profile schema');
      dest.prepare(sql).run();
      const table = quote(name);
      const columns = source.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(name);
      const { wr } = source.prepare("SELECT wr FROM pragma_table_list WHERE schema='main' AND name=?").get(name);
      const names = columns.map(c => c.name);
      if (!wr && !names.includes('_rowid_')) names.unshift('_rowid_');
      const fields = names.map(quote).join(',');
      const insert = dest.prepare('INSERT INTO ' + table + '(' + fields + ') VALUES(' + names.map(() => '?').join(',') + ')');
      for (const row of source.prepare('SELECT ' + fields + ' FROM ' + table).safeIntegers().raw().iterate())
        insert.run(...row);
    }
    for (const entry of schema.filter(x => x.type === 'index')) {
      if (!/^CREATE (UNIQUE )?INDEX\s/i.test(entry.sql)) throw Error('Unsupported profile index');
      dest.prepare(entry.sql).run();
    }
    for (const pragma of ['user_version', 'application_id']) dest.pragma(pragma + '=' + source.pragma(pragma,{simple:true}));
    dest.exec('COMMIT');
    dest.close();
    dest = keyed(stage, key, { readonly: true, fileMustExist: true });
    if (plaintext(stage) || dest.pragma('integrity_check', { simple: true }) !== 'ok') throw Error('Profile migration failed');
    dest.close();
    dest = null;
    source.exec('COMMIT');
    source.close();
    fs.renameSync(stage, file);
    finished = true;
  } finally {
    if (dest?.open) dest.close();
    if (source.open) source.close();
    if (!finished) fs.rmSync(stage, { force: true });
  }
}

function openProfileDatabase(file, key, options) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('Profile is locked');
  if (!options?.readonly && plaintext(file)) migrate(file, key);
  return keyed(file, key, options);
}
module.exports = { openProfileDatabase, plaintext };
