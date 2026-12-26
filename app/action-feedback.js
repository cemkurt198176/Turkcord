import { getPreferences } from './settings-store.js';
import { effectsMuted, readMediaPreferences } from './media-engine.js';

const confirmationUrl = new URL('./assets/invite-confirm.wav', import.meta.url).href;

export function confirmAction(button) {
  const prefs = getPreferences();
  if (
    button?.isConnected &&
    !prefs.reducedMotion &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    button.classList.remove('invite-confirmed');
    void button.offsetWidth;
    button.classList.add('invite-confirmed');
    button.addEventListener('animationend', () => button.classList.remove('invite-confirmed'), {
      once: true,
    });
  }
  const media = readMediaPreferences();
  if (effectsMuted('message', prefs) || !media.soundMessage || !media.outputVolume) return;
  const audio = new Audio(confirmationUrl);
  audio.volume = Math.min(1, media.outputVolume / 100);
  (async () => {
    if (media.outputDevice && audio.setSinkId) await audio.setSinkId(media.outputDevice).catch(() => {});
    await audio.play();
  })().catch(() => {});
}
