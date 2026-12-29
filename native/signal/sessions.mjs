import { randomInt, sign, verify } from 'node:crypto';
import {
  CiphertextMessageType, ErrorCode, IdentityChange, IdentityKeyPair, IdentityKeyStore,
  KEMKeyPair, KEMPublicKey, KyberPreKeyRecord, PreKeyBundle, PreKeyRecord,
  PreKeySignalMessage, PrivateKey, ProtocolAddress, PublicKey, SessionRecord,
  SignalMessage, SignedPreKeyRecord, processPreKeyBundle, signalDecrypt,
  signalDecryptPreKey, signalEncrypt,
} from '@signalapp/libsignal-client';
import contract from '../../peer-contract.cjs';

const { actor, endpoint, publicKey } = contract;
const DAY = 86400000;
const TTL = 7 * DAY;
const MAX_BYTES = 256 * 1024;
const BINDING = 'turkcord.signal.identity.v1';
const BUNDLE = 'turkcord.signal.prekeys.v1';
const generationId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const encode = value => Buffer.from(value).toString('base64url');
const transcript = values => Buffer.from(JSON.stringify(values));
const address = peer => ProtocolAddress.new(actor(peer), 1);
const failure = code => Object.assign(new Error(code), { code });

function decode(text, max, exact = 0) {
  if (typeof text !== 'string' || !text.length || text.length > Math.ceil(max * 4 / 3))
    throw failure('SIGNAL_INVALID_FRAME');
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.length > max || (exact && bytes.length !== exact) || encode(bytes) !== text)
    throw failure('SIGNAL_INVALID_FRAME');
  return bytes;
}

function checkedSignature(peer, values, sig) {
  if (!verify(null, transcript(values), publicKey(peer), decode(sig, 64, 64)))
    throw failure('SIGNAL_INVALID_BINDING');
}

function complete(callback, value, db) {
  const result = callback?.(value, db);
  if (result?.then) throw TypeError('Signal commit callbacks must be synchronous');
}

// Each operation sees exactly one pinned remote identity. Both the sender's
// existing Turkcord signing key and libsignal's session must authenticate it.
class Identities extends IdentityKeyStore {
  constructor(local, remote, remoteAddress) {
    super();
    this.local = local;
    this.remote = remote;
    this.address = remoteAddress.toString();
  }
  async getIdentityKey() { return this.local.pair.privateKey; }
  async getLocalRegistrationId() { return this.local.registration; }
  async getIdentity(a) {
    return a.toString() === this.address ? PublicKey.deserialize(this.remote) : null;
  }
  async isTrustedIdentity(a, key) {
    return a.toString() === this.address && this.remote.equals(key.serialize());
  }
  async saveIdentity(a, key) {
    if (!await this.isTrustedIdentity(a, key)) throw failure('SIGNAL_IDENTITY_CHANGED');
    return IdentityChange.NewOrUnchanged;
  }
}

export class SignalSessions {
  constructor({ db, ledger }) {
    this.db = db;
    this.owner = ledger.id;
    this.friendGeneration = peer => ledger.generation(peer);
    this.localAddress = address(this.owner);
    this.signer = ledger.signingKey();
    this.tail = Promise.resolve();
    this.pending = 0;
    this.statements = new Map();
    try {
      db.exec(`
        PRAGMA temp_store=MEMORY;
        PRAGMA secure_delete=ON;
        PRAGMA max_page_count=131072;
        CREATE TABLE IF NOT EXISTS signal_identity (
          singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner TEXT NOT NULL,
          registration INTEGER NOT NULL,keypair BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS signal_peers (
          peer TEXT PRIMARY KEY,identity BLOB NOT NULL,session BLOB
        );
        CREATE TABLE IF NOT EXISTS signal_reverify (
          peer TEXT PRIMARY KEY,removed TEXT NOT NULL,chosen TEXT
        );
        CREATE TABLE IF NOT EXISTS signal_prekeys (
          id INTEGER PRIMARY KEY,peer TEXT NOT NULL,expires INTEGER NOT NULL,
          ec BLOB, signed_ec BLOB NOT NULL, kem BLOB
        );
        CREATE INDEX IF NOT EXISTS signal_prekeys_peer ON signal_prekeys(peer,expires);
      `);
      let row = db.prepare('SELECT * FROM signal_identity WHERE singleton=1').get();
      if (!row) {
        row = { owner: this.owner, registration: randomInt(1, 16384), keypair: IdentityKeyPair.generate().serialize() };
        db.prepare('INSERT INTO signal_identity VALUES(1,?,?,?)').run(row.owner, row.registration, Buffer.from(row.keypair));
      }
      if (row.owner !== this.owner) throw failure('SIGNAL_PROFILE_MISMATCH');
      this.local = { registration: row.registration, pair: IdentityKeyPair.deserialize(row.keypair) };
    } catch (error) {
      db.close();
      throw error;
    }
  }

  stmt(sql) {
    if (!this.statements.has(sql)) this.statements.set(sql, this.db.prepare(sql));
    return this.statements.get(sql);
  }

  // libsignal awaits its store callbacks. A dedicated, serialized database
  // transaction commits the ratchet, consumed prekeys and durable delivery together.
  transaction(run) {
    if (this.closing) return Promise.reject(failure('SIGNAL_CLOSED'));
    if (this.pending >= 128) return Promise.reject(failure('SIGNAL_BUSY'));
    this.pending++;
    const result = this.tail.then(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const value = await run();
        this.db.exec('COMMIT');
        return value;
      } catch (error) {
        if (this.db.inTransaction) this.db.exec('ROLLBACK');
        throw error;
      }
    }).finally(() => { this.pending--; });
    this.tail = result.catch(() => {});
    return result;
  }

  withStore(run) {
    return this.transaction(() => {
      const result = run(this.db);
      if (result?.then) throw TypeError('Signal store callbacks must be synchronous');
      return result;
    });
  }

  checkPeer(peer) {
    if (!endpoint(peer) || peer === this.owner) throw failure('SIGNAL_INVALID_PEER');
  }

  friendRemoved(peer, previous) {
    this.checkPeer(peer);
    if (!generationId(previous)) return Promise.resolve();
    return this.withStore(() => {
      this.stmt('INSERT OR REPLACE INTO signal_reverify(peer,removed) SELECT peer,? FROM signal_peers WHERE peer=?')
        .run(previous, peer);
    });
  }

  friendChosen(peer, next) {
    this.checkPeer(peer);
    if (!generationId(next)) return Promise.resolve();
    return this.withStore(() => {
      this.stmt('UPDATE signal_reverify SET chosen=? WHERE peer=? AND removed<>?').run(next, peer, next);
    });
  }

  renewal(peer) {
    const row = this.stmt('SELECT chosen FROM signal_reverify WHERE peer=?').get(peer);
    return row?.chosen && row.chosen === this.friendGeneration(peer) ? row.chosen : null;
  }

  pin(peer, key, generation) {
    const previous = this.stmt('SELECT identity FROM signal_peers WHERE peer=?').get(peer);
    const approved = this.renewal(peer);
    if (approved) {
      if (approved !== generation) throw failure('SIGNAL_INVALID_BINDING');
      this.stmt('UPDATE signal_peers SET identity=?,session=NULL WHERE peer=?').run(key, peer);
      this.stmt('DELETE FROM signal_reverify WHERE peer=?').run(peer);
      return;
    }
    if (previous && !Buffer.from(previous.identity).equals(key)) throw failure('SIGNAL_IDENTITY_CHANGED');
    if (!previous) {
      if (this.stmt('SELECT count(*) AS n FROM signal_peers').get().n >= 8192) throw failure('SIGNAL_BUSY');
      this.stmt('INSERT INTO signal_peers(peer,identity) VALUES(?,?)').run(peer, key);
    }
  }

  stores(peer) {
    const row = this.stmt('SELECT identity FROM signal_peers WHERE peer=?').get(peer);
    if (!row) throw failure('SIGNAL_NO_SESSION');
    const remoteAddress = address(peer);
    const checkAddress = a => {
      if (a.toString() !== remoteAddress.toString()) throw failure('SIGNAL_INVALID_PEER');
    };
    return {
      remoteAddress,
      identities: new Identities(this.local, Buffer.from(row.identity), remoteAddress),
      sessions: {
        getSession: async a => { checkAddress(a); return this.session(peer); },
        saveSession: async (a, record) => {
          checkAddress(a);
          this.stmt('UPDATE signal_peers SET session=? WHERE peer=?').run(Buffer.from(record.serialize()), peer);
        },
      },
    };
  }

  session(peer) {
    const row = this.stmt('SELECT session FROM signal_peers WHERE peer=?').get(peer);
    return row?.session ? SessionRecord.deserialize(row.session) : null;
  }
  hasSession(peer) {
    this.checkPeer(peer);
    return this.withStore(() => !this.renewal(peer) && Boolean(this.session(peer)?.hasCurrentState()));
  }

  bundleFor(peer) {
    this.checkPeer(peer);
    return this.transaction(() => {
      const now = Date.now();
      this.stmt('DELETE FROM signal_prekeys WHERE expires<?').run(now - TTL);
      let row = this.stmt('SELECT * FROM signal_prekeys WHERE peer=? AND expires>? AND ec IS NOT NULL AND kem IS NOT NULL ORDER BY expires DESC LIMIT 1').get(peer, now);
      if (!row) {
        if (this.stmt('SELECT count(*) AS n FROM signal_prekeys').get().n >= 8192) throw failure('SIGNAL_BUSY');
        let id;
        do { id = randomInt(1, 0x1000000); } while (this.stmt('SELECT id FROM signal_prekeys WHERE id=?').get(id));
        const ec = PrivateKey.generate(), sp = PrivateKey.generate(), kem = KEMKeyPair.generate();
        const key = this.local.pair.privateKey;
        row = { id, expires: now + TTL, ec: PreKeyRecord.new(id, ec.getPublicKey(), ec).serialize(),
          signed_ec: SignedPreKeyRecord.new(id, now, sp.getPublicKey(), sp, key.sign(sp.getPublicKey().serialize())).serialize(),
          kem: KyberPreKeyRecord.new(id, now, kem, key.sign(kem.getPublicKey().serialize())).serialize() };
        this.stmt('INSERT INTO signal_prekeys VALUES(?,?,?,?,?,?)')
          .run(id, peer, row.expires, Buffer.from(row.ec), Buffer.from(row.signed_ec), Buffer.from(row.kem));
      }
      const ec = PreKeyRecord.deserialize(row.ec), sp = SignedPreKeyRecord.deserialize(row.signed_ec),
        kem = KyberPreKeyRecord.deserialize(row.kem);
      const body = [BUNDLE, this.owner, peer, row.expires, this.local.registration,
        encode(this.local.pair.publicKey.serialize()), row.id, encode(ec.publicKey().serialize()),
        encode(sp.publicKey().serialize()), encode(sp.signature()), encode(kem.publicKey().serialize()), encode(kem.signature()),
        this.friendGeneration(peer) || null];
      return { body, signature: encode(sign(null, transcript(body), this.signer)) };
    });
  }

  acceptBundle(peer, bundle) {
    this.checkPeer(peer);
    return this.transaction(async () => {
      const body = bundle?.body;
      if (!Array.isArray(body) || body.length !== 13 || body[0] !== BUNDLE ||
          body[1] !== peer || body[2] !== this.owner) throw failure('SIGNAL_INVALID_BINDING');
      const [, , , expires, registration, identity, id, ec, sp, spSig, kem, kemSig, generation] = body;
      if (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + TTL + 300000 ||
          (generation !== null && !generationId(generation)) ||
          !Number.isInteger(registration) || registration < 1 || registration >= 16384 ||
          !Number.isInteger(id) || id < 1 || id >= 0x1000000) throw failure('SIGNAL_INVALID_BINDING');
      const pub = decode(identity, 33, 33), curve = decode(ec, 33, 33), signed = decode(sp, 33, 33);
      const signature = decode(spSig, 64, 64), kyber = decode(kem, 2048), kyberSig = decode(kemSig, 64, 64);
      checkedSignature(peer, body, bundle.signature);
      this.pin(peer, pub, generation);
      if (this.session(peer)?.hasCurrentState()) return;
      const { remoteAddress, sessions, identities } = this.stores(peer);
      const record = PreKeyBundle.new(registration, 1, id, PublicKey.deserialize(curve),
        id, PublicKey.deserialize(signed), signature, PublicKey.deserialize(pub),
        id, KEMPublicKey.deserialize(kyber), kyberSig);
      await processPreKeyBundle(record, remoteAddress, this.localAddress, sessions, identities);
    });
  }

  encrypt(peer, payload, onCommit) {
    this.checkPeer(peer);
    if (!(payload instanceof Uint8Array) || payload.length > MAX_BYTES) throw failure('SIGNAL_INVALID_FRAME');
    const plain = Buffer.from(payload);
    return this.transaction(async () => {
      const { remoteAddress, sessions, identities } = this.stores(peer);
      if (this.renewal(peer) || !this.session(peer)?.hasCurrentState()) throw failure('SIGNAL_NO_SESSION');
      const message = await signalEncrypt(plain, remoteAddress, this.localAddress, sessions, identities);
      const frame = { v: 1, type: message.type(), data: encode(message.serialize()) };
      if (frame.type === CiphertextMessageType.PreKey) {
        frame.identity = encode(this.local.pair.publicKey.serialize());
        frame.generation = this.friendGeneration(peer) || null;
        frame.signature = encode(sign(null, transcript([BINDING, this.owner, peer, frame.identity, frame.generation]), this.signer));
      }
      complete(onCommit, frame, this.db);
      return frame;
    });
  }

  decrypt(peer, frame, onCommit) {
    this.checkPeer(peer);
    return this.transaction(async () => {
      if (frame?.v !== 1 || ![CiphertextMessageType.PreKey, CiphertextMessageType.Whisper].includes(frame.type))
        throw failure('SIGNAL_INVALID_FRAME');
      const ciphertext = decode(frame.data, MAX_BYTES + 8192);
      const prekey = frame.type === CiphertextMessageType.PreKey;
      if (prekey) {
        const identity = decode(frame.identity, 33, 33);
        if (frame.generation !== null && !generationId(frame.generation)) throw failure('SIGNAL_INVALID_BINDING');
        checkedSignature(peer, [BINDING, peer, this.owner, frame.identity, frame.generation], frame.signature);
        this.pin(peer, identity, frame.generation);
      } else if (this.renewal(peer)) {
        throw failure('SIGNAL_NO_SESSION');
      }
      const { remoteAddress, sessions, identities } = this.stores(peer);
      let result;
      try {
        if (prekey) {
          const lookup = id => {
            const row = this.stmt('SELECT * FROM signal_prekeys WHERE id=? AND peer=?').get(id, peer);
            if (!row) throw failure('SIGNAL_PREKEY_UNAVAILABLE');
            return row;
          };
          result = await signalDecryptPreKey(PreKeySignalMessage.deserialize(ciphertext), remoteAddress,
            this.localAddress, sessions, identities, {
              getPreKey: async id => PreKeyRecord.deserialize(lookup(id).ec),
              removePreKey: async id => { this.stmt('UPDATE signal_prekeys SET ec=NULL WHERE id=? AND peer=?').run(id, peer); },
            }, {
              getSignedPreKey: async id => SignedPreKeyRecord.deserialize(lookup(id).signed_ec),
            }, {
              getKyberPreKey: async id => KyberPreKeyRecord.deserialize(lookup(id).kem),
              markKyberPreKeyUsed: async id => { this.stmt('UPDATE signal_prekeys SET kem=NULL WHERE id=? AND peer=?').run(id, peer); },
            });
        } else {
          result = await signalDecrypt(SignalMessage.deserialize(ciphertext), remoteAddress, this.localAddress, sessions, identities);
        }
      } catch (error) {
        if (error.code === ErrorCode.DuplicatedMessage) throw failure('SIGNAL_DUPLICATE');
        throw error;
      }
      if (result.length > MAX_BYTES) throw failure('SIGNAL_INVALID_FRAME');
      const plain = Buffer.from(result);
      complete(onCommit, plain, this.db);
      return plain;
    });
  }

  close() {
    if (!this.closing) this.closing = this.tail.then(() => {
      this.statements.clear();
      this.db.close();
      this.local = this.signer = null;
    });
    return this.closing;
  }
}
