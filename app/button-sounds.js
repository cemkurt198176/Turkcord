import { buttonSoundClips, buttonSoundGroup } from './button-sound-groups.js';

// Login supplies only its own safe settings. Authenticated popups share the
// main window's reader and audio player without loading scripts themselves.
const installed = new WeakSet();
const players = new Map(),
  nextTake = new Map();
const PLAYER_LIMIT = 6;
const controls = [
  'button',
  'a[href]',
  'summary',
  'input[type="button"]',
  'input[type="submit"]',
  'input[type="reset"]',
  'input[type="image"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="file"]',
  'input[type="color"]',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
].join(',');
const silent = ':disabled,[disabled],[inert],[aria-disabled="true"],[data-no-button-sound]';
let readSettings = () => ({});
let pending, player, routing;
let generation = 0,
  callMuted = false;

export function cancelButtonSound() {
  clearTimeout(pending);
  generation++;
}

export function setCallAudioMuted(muted) {
  callMuted = muted;
  if (muted) {
    cancelButtonSound();
    player?.pause();
  }
}

function outputSettings(volume) {
  const { buttonSoundVolume = 18, outputVolume = 100, outputDevice = '', muted } = readSettings();
  const level = (Math.min(100, volume ?? buttonSoundVolume) * outputVolume) / 10000;
  if (muted || !(level > 0)) return null;
  return { device: outputDevice, level: Math.min(1, level) };
}

function samplePlayer(group) {
  const clips = buttonSoundClips[group];
  const index = nextTake.get(group) ?? 0;
  nextTake.set(group, (index + 1) % clips.length);
  const path = clips[index];
  // Keep the most recent sounds ready for repeated taps, without opening
  // a decoder for every variant at login or for every floating window.
  let audio = players.get(path);
  if (audio) players.delete(path);
  else {
    const url = new URL(path, import.meta.url).href;
    if (players.size === PLAYER_LIMIT) {
      const oldest = players.keys().next().value;
      audio = players.get(oldest);
      players.delete(oldest);
      audio.src = url;
    } else audio = new Audio(url);
  }
  players.set(path, audio);
  return audio;
}

export async function previewButtonSound(volume, group = 'tap') {
  cancelButtonSound();
  if (callMuted) return;
  const current = generation;
  try {
    if (routing) await routing;
    if (current !== generation) return;
    let output = outputSettings(volume);
    if (!output) return;
    // Keep at most one sound audible. It never enters the microphone graph.
    player?.pause();
    player = samplePlayer(group);
    if (player.setSinkId && player.sinkId !== output.device) {
      routing = player.setSinkId(output.device);
      try {
        await routing;
      } finally {
        routing = null;
      }
      if (current !== generation) return;
      // Preferences may have changed while the device was opening.
      output = outputSettings(volume);
      if (!output || output.device !== player.sinkId) return;
    }
    player.volume = output.level;
    player.currentTime = 0;
    await player.play();
  } catch {
    // Unavailable output devices or blocked playback must never block the UI.
  }
}

function queueSound(event) {
  if (!event.isTrusted || (event.type === 'click' && event.button !== 0)) return;
  const target = event.target;
  const control = target?.closest?.(event.type === 'change' ? 'select' : controls);
  if (!control || target.closest(silent)) return;
  cancelButtonSound();
  // Give the handler a chance to consume a drag, update mute or play its own
  // effect. Social commands and in-app links routinely prevent navigation.
  pending = setTimeout(() => {
    if (event.defaultPrevented && !control.matches('[data-social],a[href]')) return;
    void previewButtonSound(undefined, buttonSoundGroup(control));
  }, 0);
}

export function installButtonSounds(doc = document, settings) {
  if (settings) readSettings = settings;
  if (installed.has(doc)) return;
  installed.add(doc);
  // Native click covers pointer, keyboard and assistive activation once.
  // Listen for a committed selection instead of opening a select's popup.
  doc.addEventListener('click', queueSound, true);
  doc.addEventListener('change', queueSound, true);
}
