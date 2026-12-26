'use strict';
const { EventEmitter } = require('node:events');
const { fork } = require('node:child_process');
const path = require('node:path');
const { isIPv4 } = require('node:net');
const { config, destination, packetBytes } = require('./native/transport/contract.cjs');
const { identity } = require('./native/transport/media-bridge.cjs');

class TransportProcess extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = config(options);
    this.child = null;
    this.address = null;
    this.calls = new Map();
    this.seq = 0;
  }
  async start(seed) {
    if (this.child) throw new Error('Transport already running');
    if (!(seed instanceof Uint8Array) || seed.length !== 32)
      throw new Error('Expected a 32-byte identity seed');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'Path';
    env[pathKey] =
      path.join(__dirname, 'native', 'transport', 'runtime') + path.delimiter + (env[pathKey] || '');
    const child = fork(path.join(__dirname, 'native', 'transport', 'worker.cjs'), [], {
      env,
      windowsHide: true,
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    this.child = child;
    child.on('message', (data) => {
      if (this.child !== child) return;
      if (data.seq) {
        const call = this.calls.get(data.seq);
        if (!call) return;
        this.calls.delete(data.seq);
        clearTimeout(call.timer);
        if (data.error) call.reject(new Error(data.error));
        else call.resolve(data.value);
        return;
      }
      if (data.type === 'address') this.address = data.data;
      if (['address', 'packet', 'connected', 'disconnected', 'discovered', 'warning'].includes(data.type))
        this.emit(data.type, data.data);
    });
    const exited = () => {
      if (this.child !== child) return;
      this.child = null;
      this.address = null;
      for (const call of this.calls.values()) {
        clearTimeout(call.timer);
        call.reject(new Error('Transport stopped'));
      }
      this.calls.clear();
      this.emit('stopped');
      this.emit('exit');
    };
    child.once('error', exited);
    child.once('exit', exited);
    try {
      const result = await this.request('start', {
        key: Buffer.from(seed).toString('base64'),
        options: this.options,
      });
      this.address = result.address;
      return result;
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  request(method, attrs) {
    if (!this.child?.connected) return Promise.reject(new Error('Transport offline'));
    if (this.calls.size >= 24) return Promise.reject(new Error('Transport busy'));
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      const finish = (err) => {
        if (!err || !this.calls.delete(seq)) return;
        clearTimeout(timer);
        reject(err);
      };
      const timer = setTimeout(() => finish(new Error('Transport request timed out')), 20000);
      this.calls.set(seq, { resolve, reject, timer });
      try {
        this.child.send({ seq, method, ...attrs }, finish);
      } catch (err) {
        finish(err);
      }
    });
  }
  async send(peerId, payload, address) {
    packetBytes(payload);
    return this.request('send', { peerId, payload, address: destination(peerId, address) });
  }
  async openMediaBridge(peerId, round, address) {
    identity(peerId, round);
    const result = await this.request('openMediaBridge', {
      peerId,
      round,
      address: destination(peerId, address),
    });
    if (!isIPv4(result?.address) || !Number.isInteger(result?.port) || result.port < 1 || result.port > 65535)
      throw Error('Invalid media bridge address');
    return result;
  }
  async closeMediaBridge(peerId, round) {
    identity(peerId, round);
    if (!this.child?.connected) return;
    return this.request('closeMediaBridge', { peerId, round });
  }
  async mediaBridgeStatus(peerId, round) {
    identity(peerId, round);
    return this.request('mediaBridgeStatus', { peerId, round });
  }
  async close() {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => child.kill(), 1800);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      if (child.connected) child.disconnect();
    });
  }
}
module.exports = { TransportProcess };
