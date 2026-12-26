import { getLanguage, setLanguage } from '../app/i18n.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { test } from 'node:test';
import {
  defaultMediaPreferences,
  microphoneConstraints,
  normalizeMediaPreferences,
  readMediaPreferences,
  updateMediaPreferences,
  watchMediaPreferences,
  startScreenShare,
  applyScreenQuality,
  startCamera,
  stopStream,
  mediaDeviceError,
} from '../app/media-engine.js';

test('missing VM or unplugged capture devices have an actionable error', (context) => {
  const previous = getLanguage();
  setLanguage('tr');
  context.after(() => setLanguage(previous));
  const missing = new DOMException('No capture device', 'NotFoundError');
  assert.match(mediaDeviceError(missing, 'microphone'), /Windows oturumunda.*mikrofon/);
  assert.match(mediaDeviceError(missing, 'camera'), /Windows oturumunda.*kamera/);
  assert.match(
    mediaDeviceError(new DOMException('Denied', 'NotAllowedError'), 'camera'),
    /Windows izinlerini/
  );
  assert.match(
    mediaDeviceError(new DOMException('Unavailable', 'OverconstrainedError'), 'microphone'),
    /Sistem varsayılanını/
  );
});

function fakeStorage() {
  const entries = new Map();
  globalThis.localStorage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  };
  globalThis.window = new EventTarget();
}

test('preferences survive reopening, validate saved values and notify the live media graph', () => {
  fakeStorage();
  let observed;
  const unwatch = watchMediaPreferences((next) => {
    observed = next;
  });
  updateMediaPreferences({ profile: 'custom', echoCancellation: false, inputVolume: 12, streamHeight: 2160 });
  assert.equal(observed.echoCancellation, false);
  assert.equal(readMediaPreferences().inputVolume, 12);
  unwatch();
  updateMediaPreferences({ inputVolume: 35 });
  assert.equal(observed.inputVolume, 12);
  assert.deepEqual(
    normalizeMediaPreferences({ profile: 'abc', shortcut: '<', cameraDevice: 5, inputVolume: NaN }),
    defaultMediaPreferences
  );
  assert.equal(normalizeMediaPreferences({ outputVolume: 250 }).outputVolume, 200);
});

test('studio, isolation and custom request the intended hardware processing', () => {
  const p = { ...defaultMediaPreferences, inputDevice: 'fixture-input', echoCancellation: false };
  assert.deepEqual(microphoneConstraints(p), {
    channelCount: { ideal: 1 },
    deviceId: { exact: 'fixture-input' },
    noiseSuppression: true,
    echoCancellation: true,
    autoGainControl: true,
  });
  assert.deepEqual(microphoneConstraints({ ...p, profile: 'studio' }), {
    channelCount: { ideal: 1 },
    deviceId: { exact: 'fixture-input' },
    noiseSuppression: false,
    echoCancellation: false,
    autoGainControl: false,
  });
  assert.equal(microphoneConstraints({ ...p, profile: 'custom' }).echoCancellation, false);
});

test('camera and capture use saved constraints and release their tracks', async () => {
  fakeStorage();
  updateMediaPreferences({
    bandwidth: 'quality',
    cameraDevice: 'fixture-camera',
    cameraHeight: 1080,
    streamFps: 60,
    streamHeight: 1440,
    streamAudio: false,
  });
  let request,
    closed = 0;
  const track = { kind: 'video', stop: () => closed++, applyConstraints: async () => {} };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
  const open = async (options) => {
    request = options;
    return stream;
  };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: open, getDisplayMedia: open },
  });
  stopStream(await startCamera());
  assert.equal(request.video.deviceId.exact, 'fixture-camera');
  assert.equal(request.video.height.ideal, 1080);
  stopStream(await startScreenShare());
  assert.deepEqual(request, {
    video: { height: { ideal: 1440, max: 1440 }, frameRate: { ideal: 60, max: 60 } },
    audio: false,
  });
  assert.equal(track.contentHint, 'detail');
  assert.equal(closed, 2);
});

test('live screen changes serialize, retry failures, and restore native source size', async () => {
  const applied = [],
    track = {
      kind: 'video',
      readyState: 'live',
      applyConstraints: async (c) => {
        applied.push(c);
      },
    };
  const p = { streamHeight: 1080, streamFps: 30, streamContent: 'detail' };
  await Promise.all([applyScreenQuality(track, p), applyScreenQuality(track, p)]);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].height.ideal, 1080);
  let fails = true;
  track.applyConstraints = async (c) => {
    if (fails) throw Error('capture failed');
    applied.push(c);
  };
  const native = { ...p, streamHeight: 0, streamContent: 'motion' };
  await assert.rejects(applyScreenQuality(track, native));
  fails = false;
  await applyScreenQuality(track, native);
  assert.equal(applied[1].height, undefined);
  assert.equal(track.contentHint, 'motion');
});

test('capture constraints use the source width and never request an output height above a smaller source', async () => {
  let constraints;
  const track = {
    kind: 'video',
    getCapabilities: () => ({ width: { max: 1536 }, height: { max: 864 } }),
    applyConstraints: async (c) => {
      constraints = c;
    },
  };
  await applyScreenQuality(track, { streamHeight: 1080, streamFps: 30 });
  assert.deepEqual(constraints.width, { ideal: 1536 });
  assert.deepEqual(constraints.height, { ideal: 864, max: 864 });
});

test('audio-thread gate honors input gain, mute, PTT and threshold', async () => {
  let Processor;
  const code = await readFile(new URL('../app/microphone-worklet.js', import.meta.url), 'utf8');
  vm.runInNewContext(code, {
    sampleRate: 48000,
    AudioWorkletProcessor: class {
      port = { postMessage() {} };
    },
    registerProcessor: (_, ctor) => {
      Processor = ctor;
    },
  });
  const processor = new Processor({
    processorOptions: { ...defaultMediaPreferences, inputVolume: 50, pushToTalk: true, pressed: false },
  });
  const frame = (value) => {
    const data = new Float32Array(128).fill(value),
      out = new Float32Array(128);
    for (let i = 0; i < 10; i++) processor.process([[data]], [[out]]);
    return out.at(-1);
  };
  const apply = (patch) => processor.port.onmessage({ data: patch });
  assert.equal(frame(0.8), 0);
  apply({ pressed: true });
  assert.ok(Math.abs(frame(0.8) - 0.4) < 0.001);
  apply({ muted: true });
  assert.ok(frame(0.8) < 0.001);
  apply({ muted: false, pushToTalk: false, autoSensitivity: false, sensitivity: -6 });
  for (let i = 0; i < 12; i++) frame(0.02);
  assert.ok(frame(0.02) < 0.001);
  apply({ profile: 'studio' });
  assert.ok(Math.abs(frame(0.02) - 0.01) < 0.001);
});
