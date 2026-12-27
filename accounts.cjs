const { msg } = require('./app/locale-format.mjs');
// Local profile registry and sign-in transitions. Profile IDs also select browser
// storage origins, so changes to their mapping require a data migration.

const { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } = require('node:fs');
const { join } = require('node:path');
const { randomUUID, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { previousNamespace } = require('./profile-compat.cjs');
const { discoverProfiles, hasProfileVault } = require('./portable-profiles.cjs');

const derive = promisify(scrypt);
const work = Object.freeze({ N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const format = 'scrypt-131072-8-1';
function atomicJSON(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}
function fields(name, username) {
  if (typeof name !== 'string' || typeof username !== 'string') throw Error(msg('Ad ve kullanıcı adı gir.'));
  name = name.trim();
  username = username.trim().toLowerCase();
  if (!name || name.length > 60 || /[\u0000-\u001f]/u.test(name) || !/^[a-z0-9._]{2,32}$/.test(username)) {
    throw Error(msg('Bir ad ve 2–32 karakterlik bir kullanıcı adı gir (a–z, 0–9, nokta veya alt çizgi).'));
  }
  return { name, username };
}
function passwordInput(password, creating) {
  if (
    typeof password !== 'string' ||
    !password ||
    Buffer.byteLength(password) > 1024 ||
    (creating && [...password].length < 10)
  )
    throw Error(msg('Parola en az 10 karakter olmalı ve 1024 baytı geçmemeli.'));
}
async function verifier(password, existingSalt) {
  passwordInput(password, !existingSalt);
  const salt = existingSalt ? Buffer.from(existingSalt, 'hex') : randomBytes(16);
  const value = await derive(password, salt, 32, work);
  return { format, salt: salt.toString('hex'), value: value.toString('hex') };
}
function validVerifier(v) {
  return v?.format === format && /^[a-f0-9]{32}$/.test(v.salt) && /^[a-f0-9]{64}$/.test(v.value);
}
async function matches(password, v) {
  passwordInput(password, false);
  const candidate = await derive(password, Buffer.from(v.salt, 'hex'), 32, work);
  try {
    return timingSafeEqual(candidate, Buffer.from(v.value, 'hex'));
  } finally {
    candidate.fill(0);
  }
}
function validId(id) {
  return id === 'default' || (typeof id === 'string' && uuid.test(id));
}
function checkRegistry(value) {
  if (value?.version !== 2 || !uuid.test(value.deviceId) || !Array.isArray(value.accounts))
    throw Error(msg('Yerel profil dizini geçersiz.'));
  const ids = new Set(),
    handles = new Set(),
    peers = new Set();
  for (const a of value.accounts) {
    if (!a || !validId(a.id) || !uuid.test(a.peerId) || ids.has(a.id) || peers.has(a.peerId))
      throw Error(msg('Yerel profil kimliği geçersiz.'));
    ids.add(a.id);
    peers.add(a.peerId);
    if (a.legacy === true && a.id === 'default' && !a.name && !a.username && !a.verifier) continue;
    const valid = fields(a.name, a.username);
    if (
      valid.name !== a.name ||
      valid.username !== a.username ||
      handles.has(a.username) ||
      (a.legacy === true ? Boolean(a.verifier) : !validVerifier(a.verifier))
    )
      throw Error(msg('Yerel profil kaydı geçersiz.'));
    handles.add(a.username);
  }
  return value;
}
class LocalAccounts {
  constructor(folder, protection = null, vault = null, reserveName = null) {
    this.vault = vault;
    this.folder = folder;
    this.reserveName = reserveName;
    this.pendingFile = join(folder, 'pending-registrations.json');
    this.protection = protection;
    this.sessionFile = join(folder, 'remembered-session.json');
    this.file = join(folder, 'accounts.json');
    this.upgrades = join(folder, 'legacy-profile-setup.json');
    this.unlocked = null;
    this.busy = false;
    const hasRegistry = existsSync(this.file);
    const old = hasRegistry ? JSON.parse(readFileSync(this.file, 'utf8')) : null;
    const protectedRegistry = old?.version === 2 ? checkRegistry(old) : null;
    this.copied = discoverProfiles(folder, protectedRegistry?.accounts ?? []);
    if (protectedRegistry) {
      this.state = protectedRegistry;
      return;
    }
    if (hasRegistry && (!old || Object.hasOwn(old, 'version') || !Array.isArray(old.accounts)))
      throw Error(msg('Desteklenmeyen yerel profil dizini.'));
    const legacy =
      old?.accounts ??
      (!this.copied.length && (existsSync(join(folder, 'web', 'Local Storage', 'leveldb')) ||
      existsSync(join(folder, 'web', 'IndexedDB', 'app_' + previousNamespace + '_0.indexeddb.leveldb')))
        ? [{ id: 'default', name: '', username: '' }]
        : []);
    const rows = legacy.map((a) => {
      if (!validId(a.id) || Object.hasOwn(a, 'verifier') || Object.hasOwn(a, 'legacy'))
        throw Error(msg('Geçersiz eski profil.'));
      const seeded =
        a.id === 'default' &&
        ((!a.username && !a.name) || (a.username === 'deniz.local' && a.name === 'Deniz'));
      return {
        id: a.id,
        peerId: randomUUID(),
        ...(seeded ? { name: '', username: '' } : fields(a.name, a.username)),
        legacy: true,
      };
    });
    const next = checkRegistry({ version: 2, deviceId: randomUUID(), accounts: rows });
    if (rows.length) {
      const codes = rows.map((a) => ({
        profile: a.id,
        username: a.username || null,
        setupCode: randomBytes(20).toString('hex'),
      }));
      atomicJSON(this.upgrades, codes);
    }
    this.save(next);
  }
  save(next) {
    checkRegistry(next);
    atomicJSON(this.file, next);
    this.state = next;
  }
  get active() {
    return this.profiles.find((a) => a.id === this.unlocked && !a.legacy) || null;
  }
  get profiles() {
    return [...this.state.accounts.filter(a => !this.copied.some(b => b.id === a.id)), ...this.copied];
  }
  get host() {
    return !this.active
      ? 'login.turkcord'
      : this.active.id === 'default'
        ? 'turkcord'
        : this.active.id + '.turkcord';
  }
  get identity() {
    if (!this.active) throw Error(msg('Önce oturum aç.'));
    const { id, username, name, peerId } = this.active;
    return { id, username, name, peerId, deviceId: this.state.deviceId };
  }
  get status() {
    return {
      hasUsers: this.profiles.some((a) => !a.legacy),
      hasLegacy: this.profiles.some((a) => a.legacy),
    };
  }
  unique(identity, except) {
    if (this.profiles.some((a) => a.id !== except && a.username === identity.username))
      throw Error(msg('Kullanıcı adı zaten kullanılıyor.'));
  }
  async exclusive(run) {
    if (this.busy) throw Error(msg('Önceki işlem tamamlanıyor.'));
    this.busy = true;
    try {
      return await run();
    } finally {
      this.busy = false;
    }
  }
  async createAccount(values, password, prior = null, recovery = null) {
    const pending = existsSync(this.pendingFile) ? JSON.parse(readFileSync(this.pendingFile, 'utf8')) : [];
    let a = pending.find(
      (row) =>
        row.username === values.username &&
        (prior ? row.id === prior.id : !this.state.accounts.some((account) => account.id === row.id))
    );
    if (a) {
      if (!(await matches(password, a.verifier)))
        throw Error(msg('Bu kullanıcı adı için yarım kalan kurulumun parolasını gir.'));
    } else {
      a = {
        ...values,
        id: prior?.id || randomUUID(),
        peerId: prior?.peerId || randomUUID(),
        verifier: await verifier(password),
      };
      // Persist the credential and key location before a network request whose reply could be lost.
      if (this.reserveName) atomicJSON(this.pendingFile, [...pending, a]);
    }
    const removePending = () => {
      const remaining = pending.filter((row) => row.username !== a.username || row.id !== a.id);
      if (remaining.length) atomicJSON(this.pendingFile, remaining);
      else if (existsSync(this.pendingFile)) unlinkSync(this.pendingFile);
    };
    try {
      await this.vault?.unlock(a, password);
      const owner = await this.reserveName?.(a, recovery);
      if (owner) a.usernameOwner = owner;
      this.save({ ...this.state, accounts: [...this.state.accounts.filter((row) => row.id !== a.id), a] });
    } catch (err) {
      this.vault?.lock();
      if (['username_taken', 'identity_has_username'].includes(err.code)) {
        removePending();
        if (!prior) this.vault?.discardRegistration?.(a);
      }
      throw err;
    }
    removePending();
    this.unlocked = a.id;
    return this.identity;
  }
  async register(name, username, password, recovery = null) {
    return this.exclusive(async () => {
      if (this.active) throw Error(msg('Önce oturumu kilitle.'));
      const values = fields(name, username);
      this.unique(values);
      return this.createAccount(values, password, null, recovery);
    });
  }
  async login(username, password) {
    return this.exclusive(async () => {
      if (this.active) throw Error(msg('Oturum zaten açık.'));
      const handle = typeof username === 'string' ? username.trim().toLowerCase() : '';
      const a = this.profiles.find((a) => !a.legacy && a.username === handle);
      if (!a || !(await this.checkPassword(a, password))) throw Error(msg('Kullanıcı adı veya parola hatalı.'));
      await this.vault?.unlock(a, password, this.copied.includes(a));
      try {
        if (this.copied.includes(a)) {
          const recovered = { ...a, verifier: await verifier(password, a.verifier.salt) };
          this.saveAuthenticatedAccount(recovered);
        }
      } catch (error) {
        this.vault?.lock();
        throw error;
      }
      this.unlocked = a.id;
      return this.identity;
    });
  }
  checkPassword(account, password) {
    passwordInput(password, false);
    return this.copied.includes(account)
      ? this.vault?.matchesStoredPassword(account, password)
      : matches(password, account.verifier);
  }
  saveAuthenticatedAccount(account) {
    this.save({ ...this.state, accounts: [...this.state.accounts.filter(a => a.id !== account.id), account] });
    this.copied = this.copied.filter(a => a.id !== account.id);
  }
  async enroll(code, name, username, password) {
    return this.exclusive(async () => {
      if (this.active || !/^[a-f0-9]{40}$/.test(code) || !existsSync(this.upgrades))
        throw Error(msg('Geçersiz profil kurulum kodu.'));
      const codes = JSON.parse(readFileSync(this.upgrades, 'utf8'));
      const match = codes.find(
        (c) =>
          typeof c.setupCode === 'string' &&
          /^[a-f0-9]{40}$/.test(c.setupCode) &&
          timingSafeEqual(Buffer.from(c.setupCode, 'hex'), Buffer.from(code, 'hex'))
      );
      const prior = this.profiles.find((a) => a.id === match?.profile && a.legacy);
      if (!prior || hasProfileVault(this.folder, prior.id)) throw Error(msg('Geçersiz veya kullanılmış kurulum kodu.'));
      const values = fields(name, username);
      this.unique(values, prior.id);
      const identity = await this.createAccount(values, password, prior);
      // The registry invalidates the code immediately, even if cleanup is interrupted.
      const remaining = codes.filter((c) =>
        this.state.accounts.some((row) => row.id === c.profile && row.legacy)
      );
      if (remaining.length) atomicJSON(this.upgrades, remaining);
      else unlinkSync(this.upgrades);
      return identity;
    });
  }
  get canRemember() {
    return Boolean(this.protection?.isEncryptionAvailable());
  }
  forgetSession() {
    try {
      unlinkSync(this.sessionFile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  readSession() {
    if (!this.canRemember || !existsSync(this.sessionFile)) return null;
    try {
      const sealed = JSON.parse(readFileSync(this.sessionFile, 'utf8'));
      const session = JSON.parse(this.protection.decryptString(Buffer.from(sealed, 'base64')));
      const account = this.profiles.find((item) => item.id === session.profile);
      if (
        account &&
        !account.legacy &&
        (session.device === this.state.deviceId || (uuid.test(session.device) && this.copied.includes(account)
          && !this.state.accounts.some(a => !a.legacy))) &&
        session.version === account.verifier.salt
      )
        return session;
    } catch {} // A moved folder or damaged session returns to password entry.
    return null;
  }
  rememberedProfile() {
    return this.readSession()?.profile || null;
  }
  restore() {
    const session = this.readSession();
    this.unlocked = session?.profile || null;
    if (this.unlocked && this.vault) {
      try {
        if (!this.vault.resume(this.active, session.vault) ||
            (this.copied.includes(this.active) && !this.vault.matchesStoredIdentity(this.active))) this.lock();
        else if (session.device !== this.state.deviceId) this.save({ ...this.state, deviceId: session.device });
      } catch {
        this.lock();
      }
    }
  }
  remember(enabled) {
    if (!this.active || this.busy) throw Error(msg('Oturum değiştirilemiyor.'));
    if (!enabled) {
      this.forgetSession();
      return false;
    }
    if (!this.canRemember) throw Error(msg('Windows oturum koruması kullanılamıyor.'));
    const payload = {
      device: this.state.deviceId,
      profile: this.active.id,
      version: this.active.verifier.salt,
      vault: this.vault?.remembered(),
    };
    atomicJSON(this.sessionFile, this.protection.encryptString(JSON.stringify(payload)).toString('base64'));
    return true;
  }
  lock() {
    this.forgetSession();
    this.vault?.lock();
    this.unlocked = null;
  }
  describe(name, username) {
    if (this.busy || !this.active) throw Error(msg('Profil şu anda değiştirilemiyor.'));
    const values = fields(name, username);
    if (values.username !== this.active.username) throw Error(msg('Oturum açma kullanıcı adı değiştirilemez.'));
    if (this.copied.includes(this.active)) this.active.name = values.name;
    else if (values.name !== this.active.name)
      this.save({
        ...this.state,
        accounts: this.state.accounts.map((a) => (a.id === this.unlocked ? { ...a, name: values.name } : a)),
      });
  }
  async verifyActivePassword(password) {
    const who = this.active;
    if (
      !who ||
      typeof password !== 'string' ||
      password.length > 1024 ||
      !(await this.checkPassword(who, password)) ||
      this.active?.id !== who.id
    )
      throw Error(msg('Geçerli parola hatalı.'));
  }
  async changePassword(current, next) {
    return this.exclusive(async () => {
      const a = this.active;
      if (!a || !(await this.checkPassword(a, current))) throw Error(msg('Geçerli parola hatalı.'));
      const updated = await verifier(next);
      if (this.active?.id !== a.id) throw Error(msg('Oturum sona erdi.'));
      await this.vault?.rewrap(a, next, updated.salt);
      if (this.active?.id !== a.id) throw Error(msg('Oturum sona erdi.'));
      this.forgetSession();
      this.saveAuthenticatedAccount({ ...a, verifier: updated });
      this.vault?.retire(a);
    });
  }
}
module.exports = { LocalAccounts };
