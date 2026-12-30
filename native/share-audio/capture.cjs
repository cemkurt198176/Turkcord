'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

// Keep at most 160 ms of stereo, 48 kHz, 16-bit audio if the renderer stalls.
const frameBytes = 4;
const maximumBytes = 7680 * frameBytes;

function openAudioCapture(source, owner = process.pid) {
  const window = /^window:(\d+):\d+$/.exec(source);
  if (!window && !/^screen:\d+:\d+$/.test(source)) throw Error('Invalid capture source');
  const args = window ? ['window', window[1], String(owner)] : ['display', String(owner)];
  const child = spawn(path.join(__dirname, 'ShareAudio.exe'), args, {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let bytes = Buffer.alloc(0), waiting, closed = false, accept, reject;
  const ready = new Promise((resolve, fail) => { accept = resolve; reject = fail; });
  // The native helper allows Windows ten seconds to activate a capture session.
  const timer = setTimeout(close, 15000);
  const lines = readline.createInterface({ input: child.stderr });
  lines.on('line', (line) => {
    if (line === 'READY' && !closed) {
      clearTimeout(timer);
      accept();
    }
  });
  function readFrames() {
    const length = bytes.length - bytes.length % frameBytes;
    // Send an exact-sized array over Electron IPC, never a view onto a Node buffer pool.
    const packet = Uint8Array.from(bytes.subarray(0, length));
    bytes = bytes.subarray(length);
    return packet;
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    reject(Error('Share audio capture unavailable'));
    if (child.exitCode === null && !child.killed) child.kill();
    bytes = Buffer.alloc(0);
    waiting?.(null);
    waiting = null;
  }
  child.stdout.on('data', chunk => {
    if (closed) return;
    bytes = Buffer.concat([bytes, chunk]);
    if (bytes.length > maximumBytes) {
      bytes = bytes.subarray(Math.ceil((bytes.length - maximumBytes) / frameBytes) * frameBytes);
    }
    if (waiting && bytes.length >= frameBytes) {
      const resolve = waiting;
      waiting = null;
      resolve(readFrames());
    }
  });
  child.once('error', close);
  child.once('exit', close);
  child.stdout.once('error', close);
  return {
    ready, close,
    read() {
      if (closed) return null;
      if (waiting) throw Error('Duplicate audio read');
      if (bytes.length >= frameBytes) return readFrames();
      return new Promise(resolve => { waiting = resolve; });
    },
  };
}
module.exports = { openAudioCapture };
