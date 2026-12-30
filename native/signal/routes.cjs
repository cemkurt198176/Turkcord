'use strict';
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const { endpoint } = require('../../peer-contract.cjs');

const WIRE = 'turkcord.signal.wire.1';
const CHANNEL = 'turkcord.signal.channel.1';
const MAIL = 'turkcord.signal.mail.1';
const TIMEOUT = 20000;
const unavailable = () => Error('Signal session unavailable');

function privatePacket(kind, body) {
  return kind === 'history' || kind === 'space-governance' || kind === 'session-ready' || (kind === 'signal' && ['file','board'].includes(body?.data?.kind)) ||
    (kind === 'ledger' && body?.note !== undefined) ||
    (kind === 'friend-sync' && Array.isArray(body?.proof) && body.proof.some(row => row?.note !== undefined));
}

class SignalRoutes {
  constructor(manager) {
    this.manager = manager;
    this.owner = manager.ledger.id;
    this.file = join(manager.folder, 'signal-' + this.owner + '.sqlite');
    this.pending = new Map();
    this.issued = new Map();
    this.warming = new Set();
    this.issues = new Map();
    this.closed = false;
  }
  check(peer) {
    const m = this.manager;
    if (this.closed || m.closed || this.owner !== m.ledger.id || m.ledger.isRetired() ||
        !endpoint(peer) || peer === this.owner || m.isBlocked(peer)) throw unavailable();
  }
  sessions() {
    if (this.closed) throw unavailable();
    if (!this.opening) this.opening = import('./sessions.mjs').then(({ SignalSessions }) => {
      if (this.closed) throw unavailable();
      const m = this.manager;
      const db = m.protection.openDatabase(this.file);
      return new SignalSessions({db, ledger:m.ledger});
    }).catch(err => { this.opening = null; throw err; });
    return this.opening;
  }
  async localFriendChange(method, peer, generation) {
    if (!generation || (!this.opening && !existsSync(this.file))) return;
    const service = await this.sessions();
    await service[method](peer,generation);
  }
  issue(peer, state) {
    if (this.closed || this.issues.get(peer) === state) return;
    if (state === 'pending' && this.issues.has(peer)) return;
    if (state && (this.manager.contact(peer) || this.manager.common(peer).length)) this.issues.set(peer,state);
    else if (!state) this.issues.delete(peer);
    else return;
    this.manager.emitUpdate();
  }
  async hasStoredSession(peer) {
    if (!this.opening && !existsSync(this.file)) return false;
    return (await this.sessions()).hasSession(peer);
  }
  async ensure(peer, verify = false) {
    this.check(peer);
    const service = await this.sessions();
    if (!verify && await service.hasSession(peer)) {
      if (this.issues.get(peer) === 'identity') throw unavailable();
      return service;
    }
    this.check(peer);
    let pending = this.pending.get(peer);
    if (!pending) {
      if (this.pending.size >= 64) throw unavailable();
      pending = { ...Promise.withResolvers(), nonce: randomUUID() };
      this.pending.set(peer, pending);
      const reject = () => { this.issue(peer,'pending'); pending.reject(unavailable()); };
      const timer = setTimeout(reject, TIMEOUT);
      timer.unref?.();
      pending.promise = pending.promise.finally(() => {
        clearTimeout(timer);
        if (this.pending.get(peer) === pending) this.pending.delete(peer);
      });
      void this.manager.send(peer, 'signal-keys', { get: pending.nonce }).catch(reject);
    }
    await pending.promise;
    this.check(peer);
    return service;
  }
  async handshake(peer, body) {
    this.check(peer);
    if (!body || typeof body !== 'object') return;
    if (typeof body.get === 'string') {
      if (!/^[a-f0-9-]{36}$/.test(body.get)) return;
      const now = Date.now();
      for (const [id, at] of this.issued) if (now-at > 60000) this.issued.delete(id);
      if ((this.issued.get(peer) || 0) + 6000 > now || this.issued.size >= 128) return;
      // Authenticated strangers can introduce themselves but cannot exhaust the key store.
      if (!this.manager.contact(peer) && !this.manager.common(peer).length && this.issued.size >= 16) return;
      this.issued.set(peer, now);
      const service = await this.sessions();
      const bundle = await service.bundleFor(peer);
      this.check(peer);
      await this.manager.send(peer, 'signal-keys', { reply: body.get, bundle });
      return;
    }
    const pending = this.pending.get(peer);
    if (pending && pending.nonce === body.reply && body.bundle) {
      try {
        const service = await this.sessions();
        await service.acceptBundle(peer, body.bundle);
        this.check(peer);
        this.issue(peer,undefined);
        pending.resolve();
      } catch (error) {
        if (error?.code === 'SIGNAL_IDENTITY_CHANGED') this.issue(peer,'identity');
        pending.reject(error);
      }
    }
  }
  async seal(peer, domain, value, persist) {
    const service = await this.ensure(peer);
    this.check(peer);
    const bytes = Buffer.from(JSON.stringify([domain, value]));
    try { return await service.encrypt(peer, bytes, persist); }
    finally { bytes.fill(0); }
  }
  async warm(peer, remoteSession) {
    if (this.warming.has(peer)) return;
    this.warming.add(peer);
    try {
      const local = await this.hasStoredSession(peer);
      const issue = this.issues.get(peer);
      if (local && (remoteSession === false || issue === 'identity')) await this.ensure(peer,true);
      if ((!local && (remoteSession === true || this.owner < peer)) || (local && (remoteSession === false || issue)))
        await this.manager.send(peer, 'session-ready', { ack: false });
    } finally { this.warming.delete(peer); }
  }
  async open(peer, domain, frame, persist) {
    this.check(peer);
    const service = await this.sessions();
    const decode = bytes => {
      const packet = JSON.parse(bytes.toString('utf8'));
      if (!Array.isArray(packet) || packet.length !== 2 || packet[0] !== domain) throw unavailable();
      return packet[1];
    };
    const bytes = await service.decrypt(peer, frame, (plain, db) => {
      this.check(peer);
      if (persist) persist(decode(plain), db);
      else decode(plain);
    }).catch(error => {
      if (error?.code === 'SIGNAL_IDENTITY_CHANGED') this.issue(peer,'identity');
      throw error;
    });
    this.issue(peer,undefined);
    try { return decode(bytes); }
    finally { bytes.fill(0); }
  }
  channelBinding(id, scope, kind, fromCall, toCall, sending) {
    this.check(id);
    const manager = this.manager, info = manager.scopeInfo(scope);
    if (!info || !['history', 'files', 'wolfjam'].includes(kind) ||
        !manager.common(id).some(x => x.scope === info.scope)) throw unavailable();
    const callTokens = [];
    if (kind === 'wolfjam') {
      const call = manager.mediaCalls.get(manager.mediaKey(info.scope, id));
      if (!call || !manager.mediaCurrent(call) || !fromCall || !toCall ||
          call.local?.nonce !== fromCall || call.remote?.nonce !== toCall) throw unavailable();
      callTokens.push(...(sending ? [fromCall,toCall] : [toCall,fromCall]));
    }
    return JSON.stringify([kind, info.scope, info.row?.policy.rev || 0,
      info.peer ? manager.ledger.generation(id) : null, ...callTokens]);
  }
  async channel(arg, sending) {
    const {id, scope, kind, fromCall, toCall, data} = arg || {};
    const binding = () => this.channelBinding(id, scope, kind, fromCall, toCall, sending);
    const label = binding();
    if (typeof data !== 'string' || Buffer.byteLength(data) > (sending ? 16384 : 65536)) throw unavailable();
    if (sending) {
      const frame = await this.seal(id, CHANNEL, [label, data]);
      if (binding() !== label) throw unavailable();
      return JSON.stringify(frame);
    }
    const packet = await this.open(id, CHANNEL, JSON.parse(data));
    if (!Array.isArray(packet) || packet.length !== 2 || packet[0] !== binding() || typeof packet[1] !== 'string' ||
        Buffer.byteLength(packet[1]) > 16384) throw unavailable();
    return packet[1];
  }
  async close() {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(unavailable());
    this.issued.clear();
    const service = await this.opening;
    await service?.close();
  }
}
module.exports = { SignalRoutes, privatePacket, WIRE, MAIL };
