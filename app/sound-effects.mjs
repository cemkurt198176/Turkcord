import { mediaEvents } from './media-events.js';

const notes = Object.fromEntries(mediaEvents.map(([id, , frequencies]) => [id, frequencies]));
const effects = {
  ...notes,
  message: [659.25, 880],
  chime: [523.25, 659.25, 783.99, 1046.5],
  applause: [1],
  drum: [80, 56, 74],
};
const clips = new Set(['mute', 'unmute', 'deafen', 'undeafen', 'pttOn', 'pttOff', 'cameraOn', 'cameraOff']);
export const availableSound = (id) => Object.hasOwn(effects, id);

function randomNoise(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  };
}
function tone(out, rate, frequency, start, duration, kind, gain, noise) {
  const count = Math.floor(duration * rate),
    offset = Math.floor(start * rate),
    attack = Math.min(0.012, duration * 0.15);
  const bell = kind === 'chime' || kind === 'winter',
    percussion = kind === 'drum';
  let phase = 0,
    previousNoise = 0;
  for (let i = 0; i < count && offset + i < out.length; i++) {
    const t = i / rate,
      progress = t / duration;
    const pitch = frequency * (percussion ? 1 + 1.6 * Math.exp(-t * 40) : 1 + 0.012 * Math.exp(-t * 24));
    phase += (2 * Math.PI * pitch) / rate;
    const envelope =
      Math.min(1, t / attack) * Math.exp(-t / (duration * 0.31)) * Math.min(1, (duration - t) / 0.018);
    const raw = noise(),
      transient = (raw - previousNoise) * Math.exp(-t * 135) * 0.055;
    previousNoise = raw;
    const fundamental = Math.sin(phase),
      second = Math.sin(phase * 2 + 0.15),
      overtone = Math.sin(phase * (bell ? 2.76 : 3) + 0.4);
    const voice = percussion
      ? fundamental * 0.95 + raw * Math.exp(-t * 50) * 0.045
      : fundamental * 0.76 +
        second * 0.16 * (1 - progress) +
        overtone * (bell ? 0.22 : 0.07) * Math.exp(-t * 12) +
        transient;
    out[offset + i] += voice * envelope * gain;
  }
}
function clap(out, rate, start, noise) {
  for (let i = 0; i < Math.floor(0.12 * rate); i++) {
    const index = Math.round(start * rate) + i;
    if (index >= out.length) break;
    const t = i / rate,
      n = noise();
    out[index] += n * Math.exp(-t * 43) * Math.min(1, t / 0.002) * 0.18;
  }
}
export function synthesizeEffect(id, rate = 48000, winter = false) {
  if (!availableSound(id) || !Number.isInteger(rate) || rate < 8000 || rate > 192000) return null;
  const sequence = effects[id],
    short = clips.has(id),
    ring = id === 'ring';
  const spacing = short ? 0.064 : ring ? 0.19 : id === 'message' ? 0.105 : 0.095;
  const duration = short ? 0.13 : ring ? 0.28 : id === 'chime' ? 0.38 : id === 'drum' ? 0.25 : 0.23;
  const repetitions = ring ? 2 : 1,
    cycle = sequence.length * spacing + (ring ? 0.36 : 0);
  const length = Math.ceil(
    (id === 'applause'
      ? 0.82
      : cycle * (repetitions - 1) + (sequence.length - 1) * spacing + duration + (winter ? 0.14 : 0) + 0.12) *
      rate
  );
  const output = new Float32Array(length),
    seed = [...id].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619), 2166136261);
  const noise = randomNoise(seed);
  if (id === 'applause')
    for (let i = 0; i < 21; i++) clap(output, rate, 0.018 + i * 0.03 + Math.abs(noise()) * 0.016, noise);
  else
    for (let r = 0; r < repetitions; r++)
      for (let i = 0; i < sequence.length; i++) {
        const kind = winter ? 'winter' : id,
          offset = r * cycle + i * spacing;
        tone(output, rate, sequence[i], offset, duration, kind, 1, noise);
        if (winter)
          tone(output, rate, sequence[i] * 2, offset + 0.014, duration * 0.7, 'winter', 0.16, noise);
      }
  // Two quiet early-reflection taps create a short, natural room tail. Keep
  // peak-normalized headroom for overlapping notification and voice playback.
  const tap1 = Math.round(rate * 0.031),
    tap2 = Math.round(rate * 0.057);
  for (let i = output.length - 1; i >= tap1; i--)
    output[i] += output[i - tap1] * 0.13 + (i >= tap2 ? output[i - tap2] * 0.075 : 0);
  let peak = 0;
  for (const value of output) peak = Math.max(peak, Math.abs(value));
  const target = id === 'applause' ? 0.62 : short ? 0.66 : 0.78;
  if (peak > 0) for (let i = 0; i < output.length; i++) output[i] *= target / peak;
  return output;
}
