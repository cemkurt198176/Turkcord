import { t } from './i18n.js';
import { updateDisplayQuality } from './display-publication.js';
import { getPreferences } from './settings-store.js';
import { captureLimit } from './bandwidth.js';
import { mediaEvents, soundKey } from './media-events.js';
import { availableSound, synthesizeEffect } from './sound-effects.mjs';
import { floatingShortcutAllowed, normalizeChord, keyChord } from './desktop-shortcuts.mjs';
import { forgetWhiteboardSource } from './whiteboard-source.js';
import { releaseSharePreview } from './share-preview.mjs';
import { connectShareSound } from './share-sound.js';

const STORAGE_KEY = 'turkcord.media.v1';
const changes = new EventTarget();
const speechSources = new Set();
const captureCleanup = new WeakMap();
const shareSoundControls = new WeakMap();
const diagnosticsKey = 'turkcord.media.diagnostics';

export function logMediaEvent(event, details = {}) {
  if (!readMediaPreferences().diagnostics) return;
  const entries = readMediaLog();
  entries.push({ time: new Date().toISOString(), event, ...details });
  localStorage.setItem(diagnosticsKey, JSON.stringify(entries.slice(-200)));
}
export function readMediaLog() {
  try {
    const entries = JSON.parse(localStorage.getItem(diagnosticsKey));
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

export const defaultMediaPreferences = Object.freeze({
  inputDevice: '',
  outputDevice: '',
  cameraDevice: '',
  inputVolume: 100,
  outputVolume: 100,
  profile: 'isolation',
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: true,
  autoSensitivity: true,
  sensitivity: -50,
  pushToTalk: false,
  shortcut: 'Space',
  floatingShortcutEnabled: false,
  floatingShortcut: 'F8',
  mirrorCamera: true,
  previewCameraBeforeCall: false,
  bandwidth: 'saver',
  cameraHeight: 480,
  streamHeight: 720,
  streamFps: 30,
  streamAudio: true,
  streamContent: 'detail',
  ...Object.fromEntries(mediaEvents.map(([id]) => [soundKey(id), true])),
  soundMessage: true,
  boardVolume: 100,
  advancedVoice: false,
  warnNoVoice: true,
  suggestDevices: true,
  confirmVoiceMove: false,
  entranceSound: '',
  serverEntranceSounds: {},
  soundServer: '',
  showStreamPreview: true,
  streamDucking: true,
  streamDuckStrength: 50,
  advancedStream: false,
  soundListExpanded: false,
  debugExpanded: false,
  diagnostics: false,
  testRecording: false,
});

const ranges = {
  inputVolume: [0, 100],
  outputVolume: [0, 200],
  boardVolume: [0, 100],
  sensitivity: [-100, 0],
  streamDuckStrength: [0, 100],
};
const choices = {
  bandwidth: ['saver', 'balanced', 'quality'],
  profile: ['isolation', 'studio', 'custom'],
  cameraHeight: [360, 480, 720, 1080],
  streamHeight: [0, 480, 720, 1080, 1440, 2160],
  streamFps: [15, 30, 60],
  streamContent: ['detail', 'motion'],
  entranceSound: ['', 'chime', 'drum', 'applause'],
};

export function normalizeMediaPreferences(raw) {
  const result = { ...defaultMediaPreferences };
  for (const [key, fallback] of Object.entries(result)) {
    const value = raw?.[key];
    if (key === 'floatingShortcut' && value !== undefined && !floatingShortcutAllowed(value)) {
      result.floatingShortcutEnabled = false;
      continue;
    }
    if (typeof value !== typeof fallback) continue;
    if (choices[key] && !choices[key].includes(value)) continue;
    if (key === 'shortcut' || key === 'floatingShortcut') {
      const chord = normalizeChord(value);
      if (chord) result[key] = chord;
      continue;
    }
    if (key === 'serverEntranceSounds') {
      if (!value || Array.isArray(value)) continue;
      result[key] = Object.fromEntries(
        Object.entries(value).filter(
          ([id, sound]) => id.length > 0 && id.length < 100 && choices.entranceSound.includes(sound)
        )
      );
    } else if (ranges[key]) {
      if (!Number.isFinite(value)) continue;
      const [min, max] = ranges[key];
      result[key] = Math.round(Math.max(min, Math.min(max, value)));
    } else result[key] = value;
  }
  return result;
}

export function readMediaPreferences() {
  try {
    return normalizeMediaPreferences(JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return { ...defaultMediaPreferences };
  }
}

export function updateMediaPreferences(patch) {
  const next = normalizeMediaPreferences({ ...readMediaPreferences(), ...patch });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  changes.dispatchEvent(new CustomEvent('update', { detail: next }));
  return next;
}

export function watchMediaPreferences(callback) {
  const local = (event) => callback(event.detail);
  const external = (event) => {
    if (event.key === STORAGE_KEY || event.key === null) callback(readMediaPreferences());
  };
  changes.addEventListener('update', local);
  window.addEventListener('storage', external);
  return () => {
    changes.removeEventListener('update', local);
    window.removeEventListener('storage', external);
  };
}

export function microphoneConstraints(prefs) {
  const constraints = { channelCount: { ideal: 1 } };
  if (prefs.inputDevice) constraints.deviceId = { exact: prefs.inputDevice };
  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) {
    constraints[key] = prefs.profile === 'custom' ? prefs[key] : prefs.profile === 'isolation';
  }
  return constraints;
}

export function mediaDeviceError(error, kind) {
  switch (error?.name) {
    case 'NotFoundError': {
      const reasons = {
        microphone: t('Bu Windows oturumunda kullanılabilir mikrofon bulunamadı. Windows cihaz ayarlarını kontrol et.'),
        camera: t('Bu Windows oturumunda kullanılabilir kamera bulunamadı. Windows cihaz ayarlarını kontrol et.'),
        speaker: t('Bu Windows oturumunda kullanılabilir ses çıkışı bulunamadı. Windows cihaz ayarlarını kontrol et.'),
        screen: t('Paylaşılabilecek bir ekran bulunamadı. Windows görüntü ayarlarını kontrol et.'),
      };
      return reasons[kind] || t('Kullanılabilir cihaz bulunamadı.');
    }
    case 'NotAllowedError':
    case 'SecurityError':
      return t('İzin verilmedi. Windows izinlerini kontrol edip yeniden dene.');
    case 'OverconstrainedError':
      return t('Seçilen cihaz veya kalite kullanılamıyor. Sistem varsayılanını veya farklı bir kaliteyi seç.');
    case 'NotReadableError':
      return t('Cihaz açılamadı. Başka bir uygulama kullanıyor veya cihaz bağlantısı kesilmiş olabilir.');
    case 'AbortError':
      return t('Seçim iptal edildi.');
    default:
      return error?.message || t('İşlem tamamlanamadı.');
  }
}

export function stopStream(stream) {
  captureCleanup.get(stream)?.();
  // MediaStreamTrack.stop() does not emit 'ended'. Release the native token
  // and cloned sender even if the share picker was dismissed while opening.
  stream?.getTracks().forEach((track) => {
    forgetWhiteboardSource(track);
    releaseSharePreview(track);
    track.stop();
  });
}

export async function createMicrophone({ onLevel, onEnd, onDeviceError } = {}) {
  let prefs = readMediaPreferences();
  const context = new AudioContext({ latencyHint: 'interactive' });
  let source, input, processor, destination, unwatch;
  let generation = 0;
  let closed = false;
  let talkPressed = false;
  const listeners = new AbortController();
  const stop = () => {
    if (closed) return;
    closed = true;
    if (speechSources.delete(context)) changes.dispatchEvent(new Event('speech'));
    generation++;
    listeners.abort();
    unwatch?.();
    source?.disconnect();
    processor?.disconnect();
    processor?.port.close();
    stopStream(input);
    stopStream(destination?.stream);
    void context.close().catch(() => {});
  };
  const fail = (err) => {
    if (!closed) {
      stop();
      onEnd?.(err);
    }
  };
  const openInput = async (options) => {
    const turn = ++generation;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(options) });
    if (closed || turn !== generation) {
      stopStream(stream);
      return;
    }
    const previous = input;
    input = stream;
    source?.disconnect();
    stopStream(previous);
    source = context.createMediaStreamSource(stream);
    source.connect(processor);
    logMediaEvent('microphone.open', { profile: options.profile });
    stream.getAudioTracks()[0].addEventListener(
      'ended',
      () => {
        if (stream === input) fail(new Error(t('Mikrofon bağlantısı kesildi.')));
      },
      { once: true }
    );
  };
  try {
    await context.resume();
    await context.audioWorklet.addModule(new URL('./microphone-worklet.js', import.meta.url));
    processor = new AudioWorkletNode(context, 'turkcord-microphone', {
      outputChannelCount: [1],
      processorOptions: { ...prefs, pressed: false, muted: false },
    });
    processor.port.onmessage = (event) => {
      const { level } = event.data;
      if (level > 0.02 && !speechSources.has(context)) {
        speechSources.add(context);
        changes.dispatchEvent(new Event('speech'));
      } else if (level <= 0.02 && speechSources.delete(context)) changes.dispatchEvent(new Event('speech'));
      onLevel?.(level);
    };
    destination = context.createMediaStreamDestination();
    processor.connect(destination);
    await openInput(prefs);
    unwatch = watchMediaPreferences((next) => {
      const previous = prefs;
      prefs = next;
      processor.port.postMessage(next);
      if (next.shortcut !== previous.shortcut || next.pushToTalk !== previous.pushToTalk) {
        talkPressed = false;
        processor.port.postMessage({ pressed: false });
      }
      if (JSON.stringify(microphoneConstraints(next)) !== JSON.stringify(microphoneConstraints(previous))) {
        const request = openInput(next);
        const requestedGeneration = generation;
        request.catch((err) => {
          if (requestedGeneration !== generation || closed) return;
          if (input?.getAudioTracks()[0]?.readyState === 'live') onDeviceError?.(err);
          else fail(err);
        });
      }
    });
    const key = (event) => {
      if (!prefs.pushToTalk || event.repeat || (event.defaultPrevented && event.type === 'keydown')) return;
      const parts = prefs.shortcut.split('+'),
        code = parts.at(-1);
      if (event.type === 'keydown') {
        if (talkPressed || keyChord(event) !== prefs.shortcut || event.target.closest?.('[aria-modal=true]'))
          return;
        if (
          parts.length === 1 &&
          /^(Key|Digit|Space)/.test(code) &&
          event.target.closest?.('input,textarea,[contenteditable=true]')
        )
          return;
      } else if (
        !talkPressed ||
        (event.code !== code &&
          !parts
            .slice(0, -1)
            .some((modifier) => [modifier + 'Left', modifier + 'Right'].includes(event.code)))
      )
        return;
      talkPressed = event.type === 'keydown';
      processor.port.postMessage({ pressed: talkPressed });
      void playSound(talkPressed ? 'pttOn' : 'pttOff').catch(() => {});
    };
    const options = { signal: listeners.signal };
    window.addEventListener('keydown', key, options);
    window.addEventListener('keyup', key, options);
    window.addEventListener(
      'blur',
      () => {
        talkPressed = false;
        processor.port.postMessage({ pressed: false });
      },
      options
    );
    return {
      stream: destination.stream,
      stop,
      setMuted: (muted) => {
        if (!closed) processor.port.postMessage({ muted: Boolean(muted) });
      },
    };
  } catch (error) {
    stop();
    throw error;
  }
}

export function startCamera(p = readMediaPreferences()) {
  const { height, fps } = captureLimit(p, 'camera');
  const video = { height: { ideal: height, max: height }, frameRate: { ideal: fps, max: fps } };
  if (p.cameraDevice) video.deviceId = { exact: p.cameraDevice };
  return navigator.mediaDevices.getUserMedia({ video });
}

function screenConstraints(preferences, server, capabilities = {}) {
  const { height, fps } = captureLimit(preferences, 'screen', server);
  const nativeWidth = capabilities.width?.max,
    nativeHeight = capabilities.height?.max;
  const targetHeight = height && nativeHeight ? Math.min(height, nativeHeight) : height || nativeHeight;
  return {
    // With only a height, Chromium infers a width from the capturing monitor.
    // Asking for the source width lets it scale a wide or tall window uniformly.
    ...(nativeWidth ? { width: { ideal: nativeWidth } } : {}),
    ...(targetHeight ? { height: { ideal: targetHeight, max: targetHeight } } : {}),
    frameRate: { ideal: fps, max: fps },
  };
}
const liveScreenUpdates = new WeakMap();
export function applyScreenQuality(track, preferences, server = {}) {
  if (!track || track.kind !== 'video' || track.readyState === 'ended')
    return Promise.reject(Error(t('Yayın sona erdi.')));
  const constraints = screenConstraints(preferences, server, track.getCapabilities?.());
  const hint = preferences.streamContent === 'motion' ? 'motion' : 'detail';
  const signature = JSON.stringify([constraints, hint]);
  const updates = liveScreenUpdates.get(track) || { tail: Promise.resolve(), applied: '' };
  liveScreenUpdates.set(track, updates);
  const operation = updates.tail.then(async () => {
    if (track.readyState === 'ended') throw Error(t('Yayın sona erdi.'));
    if (updates.applied === signature) return;
    await track.applyConstraints(constraints);
    track.contentHint = hint;
    updates.applied = signature;
  });
  updates.tail = operation.catch(() => {});
  return operation;
}

export async function startScreenShare(preferences = readMediaPreferences(), server = {}, token, canShareAudio = false) {
  const { streamAudio } = preferences;
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: screenConstraints(preferences, server),
    audio: false,
  });
  const video = stream.getVideoTracks()[0];
  // The chosen window/display grants video only. Never publish an unscoped
  // playback track, including one returned by an alternate capture provider.
  for (const track of stream.getAudioTracks()) {
    stream.removeTrack(track);
    track.stop();
  }
  const releaseGrant = () => {
    if (token) void window.desktop.sourceBoard('release', token).catch(() => {});
  };
  if (!video) {
    stopStream(stream);
    releaseGrant();
    throw Error(t('Bu kaynak görüntü sağlamadı.'));
  }
  try {
    await applyScreenQuality(video, preferences, server);
  } catch (error) {
    stopStream(stream);
    releaseGrant();
    throw error;
  }
  if (!canShareAudio) {
    if (!streamAudio) return stream;
    stopStream(stream);
    releaseGrant();
    throw Error(t('Yayın sesi başlatılamadı. Ses paylaşımını kapatıp tekrar deneyebilirsin.'));
  }
  const control = { token, closeSound: null, pending: false };
  shareSoundControls.set(stream, control);
  const release = () => {
    captureCleanup.delete(stream);
    shareSoundControls.delete(stream);
    control.closeSound?.();
    releaseGrant();
  };
  captureCleanup.set(stream, release);
  video.addEventListener('ended', release, { once: true });
  try {
    if (streamAudio) await setShareSoundEnabled(stream, true);
    return stream;
  } catch (error) {
    stopStream(stream);
    throw error;
  }
}

export const supportsLiveShareSound = stream => shareSoundControls.has(stream);

export async function setShareSoundEnabled(stream, enabled) {
  const control = shareSoundControls.get(stream);
  if (!control || control.pending) return;
  if (!enabled) { control.closeSound?.(); return; }
  if (control.closeSound) return;
  control.pending = true;
  let context, gain, track, disconnect, unsubscribe, closed = false;
  const apply = () => {
    const prefs = readMediaPreferences();
    const volume = prefs.streamDucking && speechSources.size ? 1 - prefs.streamDuckStrength / 100 : 1;
    gain.gain.setTargetAtTime(volume, context.currentTime, 0.035);
  };
  const close = () => {
    if (closed) return;
    closed = true;
    control.closeSound = null;
    disconnect?.();
    unsubscribe?.();
    changes.removeEventListener('speech', apply);
    if (track) { stream.removeTrack(track); track.stop(); }
    gain?.disconnect();
    if (context) void context.close().catch(() => {});
  };
  control.closeSound = close;
  try {
    // Capture is routed exclusively to WebRTC. Keep this graph alive if the
    // sharer switches or disconnects their local playback device.
    context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive', sinkId: { type: 'none' } });
    await context.resume();
    if (closed) throw Error();
    gain = context.createGain();
    const dest = context.createMediaStreamDestination();
    track = dest.stream.getAudioTracks()[0];
    gain.connect(dest);
    disconnect = await connectShareSound(context, gain, control.token, () => {
      if (closed) return;
      close();
      stream.dispatchEvent(new Event('share-audio-interrupted'));
    });
    if (closed || stream.getVideoTracks()[0]?.readyState !== 'live') {
      disconnect();
      throw Error();
    }
    stream.addTrack(track);
    unsubscribe = watchMediaPreferences(apply);
    changes.addEventListener('speech', apply);
    apply();
  } catch {
    close();
    throw Error(t('Yayın sesi başlatılamadı. Ses paylaşımını kapatıp tekrar deneyebilirsin.'));
  } finally {
    control.pending = false;
  }
}

const notificationKeys = Object.fromEntries(
  [...mediaEvents.map(([id]) => id), 'message'].map((id) => [id, soundKey(id)])
);
let soundContext = null,
  soundSink = '',
  soundBuffers = new Map(),
  soundLimiter = null,
  soundIdle = null,
  soundInit = null;
async function effectContext(device) {
  if (soundInit) await soundInit;
  if (soundContext && soundSink !== device) {
    try {
      await soundContext.close();
    } catch {}
    soundContext = null;
  }
  if (!soundContext || soundContext.state === 'closed') {
    const setup = (async () => {
      soundContext = new AudioContext({ latencyHint: 'interactive' });
      soundSink = device;
      soundBuffers = new Map();
      if (device && typeof soundContext.setSinkId === 'function') {
        try {
          await soundContext.setSinkId(device);
        } catch {
          /* Continue on the default output. */
        }
      }
      soundLimiter = soundContext.createDynamicsCompressor();
      soundLimiter.threshold.value = -5;
      soundLimiter.knee.value = 6;
      soundLimiter.ratio.value = 8;
      soundLimiter.attack.value = 0.003;
      soundLimiter.release.value = 0.13;
      soundLimiter.connect(soundContext.destination);
    })();
    soundInit = setup;
    try {
      await setup;
    } finally {
      if (soundInit === setup) soundInit = null;
    }
  }
  await soundContext.resume();
  return soundContext;
}

export function playEntranceSound(serverId) {
  const p = readMediaPreferences();
  const id = Object.hasOwn(p.serverEntranceSounds, serverId)
    ? p.serverEntranceSounds[serverId]
    : p.entranceSound;
  return playSound(id);
}

export function effectsMuted(id, general = getPreferences()) {
  if (general.streamer && general.streamerMute) return true;
  if (!Object.hasOwn(notificationKeys, id)) return false;
  return Boolean(
    general.muteNotifications ||
      (id === 'message' && !general.messageSound) ||
      (id === 'ring' && !general.ringSound)
  );
}

export async function playSound(id) {
  const p = readMediaPreferences();
  const general = getPreferences();
  if (!availableSound(id) || effectsMuted(id, general) || (notificationKeys[id] && !p[notificationKeys[id]]))
    return;
  const context = await effectContext(p.outputDevice || ''),
    seasonal = Boolean(notificationKeys[id] && general.winterSounds),
    key = id + '/' + seasonal;
  let buffer = soundBuffers.get(key);
  if (!buffer) {
    const samples = synthesizeEffect(id, Math.round(context.sampleRate), seasonal);
    if (!samples) return;
    buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.copyToChannel(samples, 0);
    soundBuffers.set(key, buffer);
  }
  clearTimeout(soundIdle);
  const source = context.createBufferSource(),
    gain = context.createGain();
  source.buffer = buffer;
  gain.gain.value = Math.min(1.6, p.outputVolume / 100) * (notificationKeys[id] ? 1 : p.boardVolume / 100);
  source.connect(gain).connect(soundLimiter);
  await new Promise((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      source.disconnect();
      gain.disconnect();
      resolve();
    };
    const timer = setTimeout(done, buffer.duration * 1000 + 1200);
    source.onended = done;
    source.start();
  });
  clearTimeout(soundIdle);
  soundIdle = setTimeout(() => {
    if (soundContext === context && context.state === 'running') void context.suspend().catch(() => {});
  }, 15000);
}
