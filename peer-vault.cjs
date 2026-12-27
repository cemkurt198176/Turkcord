'use strict';
const { msg } = require('./app/locale-format.mjs');

const fs = require('node:fs');
const { join } = require('node:path');
const { randomBytes, randomUUID, scrypt } = require('node:crypto');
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
    return join(this.folder, 'peers', account.id, 'vault-' + salt + '.bin');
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
  matchesStoredIdentity(account) {
    if (!this.key || this.profile !== account.id) return false;
    const { readOne } = require('./portable-profiles.cjs');
    const { createPrivateKey, createPublicKey } = require('node:crypto');
    let bytes;
    try {
      const record = readOne(join(this.folder, 'peers', account.id, 'identity.sqlite'),
        'SELECT protected FROM identity WHERE singleton=1');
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
