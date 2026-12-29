'use strict';
const { msg } = require('./app/locale-format.mjs');

const fs = require('node:fs');
const { join, relative, sep } = require('node:path');
const { randomBytes, randomUUID, scrypt, hkdfSync } = require('node:crypto');
const derive = require('node:util').promisify(scrypt);
const sodium = require('./vendor/peer-mail/wrappers.cjs');
const work = { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const prefix = Buffer.from('TCV1');
function seal(data, key) {
  const nonce = randomBytes(sodium.crypto_secretbox_NONCEBYTES);
  return Buffer.concat([prefix, nonce, Buffer.from(sodium.crypto_secretbox_easy(data, nonce, key))]);
}
function open(blob, key) {
  if (blob.length < 44 || !blob.subarray(0, 4).equals(prefix)) throw Error(msg('Anahtar dosyası okunamadı.'));
  return Buffer.from(sodium.crypto_secretbox_open_easy(blob.subarray(28), blob.subarray(4, 28), key));
}
class ProfileVault {
  constructor(folder) {
    this.folder = folder;
    this.key = null;
  }
  path(account, salt) {
    return this.checkedFile(join(this.folder, 'peers', account.id, 'vault-' + salt + '.bin'));
  }
  checkedFile(file) {
    const [area, id, name, ...rest] = relative(this.folder, file).split(sep);
    const denied = () => Error(msg('Geçmiş erişimine izin verilmedi.'));
    if (!['peers', 'history'].includes(area) || !id || !name || rest.length) throw denied();
    for (const dir of [join(this.folder, area), join(this.folder, area, id)]) {
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw denied();
    }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink > 1)) throw denied();
    return file;
  }
  async wrapKey(account, password, salt) {
    return derive(password, Buffer.from('Turkcord profile vault v1/' + account.id + '/' + salt), 32, work);
  }
  write(file, bytes) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true, mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }
  async unlock(account, password, existingOnly = false) {
    await sodium.ready;
    this.lock();
    const salt = account.verifier.salt,
      file = this.path(account, salt),
      key = await this.wrapKey(account, password, salt);
    let value;
    try {
      if (existingOnly || fs.existsSync(file)) value = open(fs.readFileSync(file), key);
      else {
        if (fs.existsSync(join(this.folder, 'peers', account.id, 'identity.sqlite'))) {
          throw Error(msg('Anahtar dosyası okunamadı.'));
        }
        fs.mkdirSync(join(this.folder, 'peers', account.id), { recursive: true });
        value = randomBytes(32);
        this.write(file, seal(value, key));
      }
      if (value.length !== 32) throw Error(msg('Geçersiz yerel anahtar.'));
      this.key = value;
      this.profile = account.id;
    } finally {
      key.fill(0);
      if (this.key !== value) value?.fill(0);
    }
  }
  async rewrap(account, password, newSalt) {
    if (!this.key || this.profile !== account.id) throw Error(msg('Önce oturumu yeniden aç.'));
    const key = await this.wrapKey(account, password, newSalt);
    try {
      this.write(this.path(account, newSalt), seal(this.key, key));
    } finally {
      key.fill(0);
    }
  }
  openDatabase(file, options) {
    if (!this.key) throw Error(msg('Oturum kilitli.'));
    const [area, id, name, ...extra] = relative(this.folder, file).split(sep);
    if (!['peers', 'history'].includes(area) || id !== this.profile || extra.length ||
        !/^[a-z0-9-]+\.sqlite$/.test(name)) throw Error(msg('Geçmiş erişimine izin verilmedi.'));
    // SQLite also opens these companions while migrating and when using WAL.
    for (const suffix of ['', '-wal', '-shm', '-journal', '.vault-migration', '.vault-migration-journal'])
      this.checkedFile(file + suffix);
    const key = Buffer.from(hkdfSync('sha256', this.key, Buffer.from(id), 'Turkcord database v1/' + area + '/' + name, 32));
    try { return require('./native/storage/database.cjs').openProfileDatabase(file, key, options); }
    finally { key.fill(0); }
  }
  readIndex(account) {
    const index = this.checkedFile(join(this.folder, 'peers', account.id, 'profile-index.json'));
    if (!fs.existsSync(index)) return null;
    if (fs.statSync(index).size > 8192) throw Error(msg('Yerel profil kaydı geçersiz.'));
    const { username, sealed } = JSON.parse(fs.readFileSync(index, 'utf8'));
    const record = JSON.parse(this.unprotect(Buffer.from(sealed, 'base64')).toString());
    if (record.version !== 1 || record.id !== account.id || record.username !== username ||
        username !== account.username || (account.peerId && record.peerId !== account.peerId) ||
        (account.usernameOwner && account.usernameOwner !== record.usernameOwner))
      throw Error(msg('Yerel profil kaydı geçersiz.'));
    return record;
  }
  prepareStorage(account) {
    if (!this.key || !account || this.profile !== account.id) throw Error(msg('Oturum kilitli.'));
    const root = join(this.folder, 'peers', account.id);
    const record = { version: 1, id: account.id, username: account.username,
      peerId: account.peerId, name: account.name, usernameOwner: account.usernameOwner };
    const prior = this.readIndex(account);
    if (JSON.stringify(prior) !== JSON.stringify(record)) {
      const sealed = this.protect(Buffer.from(JSON.stringify(record)));
      this.write(join(root, 'profile-index.json'), Buffer.from(JSON.stringify({username: account.username, sealed: sealed.toString('base64')})));
    }
    const { plaintext } = require('./native/storage/database.cjs');
    for (const dir of [root, join(this.folder, 'history', account.id)]) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (entry.isFile() && entry.name.endsWith('.sqlite') && plaintext(join(dir, entry.name))) {
          this.openDatabase(join(dir, entry.name)).close();
        }
      }
    }
    require('./native/storage/profile-trace.cjs').migrateProfileTraces(this);
  }
  matchesStoredIdentity(account) {
    if (!this.key || this.profile !== account.id) return false;
    const { readOne } = require('./portable-profiles.cjs');
    const { createPrivateKey, createPublicKey } = require('node:crypto');
    let bytes;
    try {
      const index = this.readIndex(account);
      if (index) {
        account.peerId = index.peerId;
        account.name = index.name;
        account.usernameOwner = index.usernameOwner;
        if (!index.usernameOwner) return true;
      }
      const file = join(this.folder, 'peers', account.id, 'identity.sqlite');
      const sql = 'SELECT protected FROM identity WHERE singleton=1';
      let record;
      if (require('./native/storage/database.cjs').plaintext(file)) record = readOne(file, sql);
      else {
        const db = this.openDatabase(file, { readonly: true, fileMustExist: true });
        try { record = db.prepare(sql).get(); } finally { db.close(); }
      }
      bytes = this.unprotect(record.protected);
      const key = createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' });
      const publicKey = createPublicKey(key).export({ format: 'jwk' });
      return publicKey.crv === 'Ed25519' &&
        Buffer.from(publicKey.x, 'base64url').toString('hex') === account.usernameOwner;
    } catch { return false; }
    finally { bytes?.fill(0); }
  }
  async matchesStoredPassword(account, password) {
    const probe = new ProfileVault(this.folder);
    try {
      await probe.unlock(account, password, true);
      return probe.matchesStoredIdentity(account);
    } catch { return false; }
    finally { probe.lock(); }
  }
  retire(account) {
    const file = this.path(account, account.verifier.salt);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  discardRegistration(account) {
    if (
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(account.id) ||
      !/^[a-f0-9]{32}$/.test(account.verifier.salt)
    )
      return;
    const folder = join(this.folder, 'peers', account.id);
    if (!fs.existsSync(folder) || fs.lstatSync(folder).isSymbolicLink()) return;
    for (const name of [
      'vault-' + account.verifier.salt + '.bin',
      'identity.sqlite',
      'identity.sqlite-wal',
      'identity.sqlite-shm',
    ]) {
      try {
        fs.unlinkSync(join(folder, name));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
  }
  remembered() {
    return this.key?.toString('base64') || null;
  }
  resume(account, text) {
    if (typeof text !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(text)) return false;
    this.lock();
    this.key = Buffer.from(text, 'base64');
    this.profile = account.id;
    return true;
  }
  protect(bytes) {
    if (!this.key) throw Error(msg('Oturum kilitli.'));
    return seal(bytes, this.key);
  }
  unprotect(bytes) {
    if (!this.key) throw Error(msg('Oturum kilitli.'));
    return open(Buffer.from(bytes), this.key);
  }
  lock() {
    this.key?.fill(0);
    this.key = null;
    this.profile = null;
  }
}
module.exports = { ProfileVault, ready: sodium.ready };
