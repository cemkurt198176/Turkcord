import { getPreferences } from './settings-store.js';
import { effectsMuted, readMediaPreferences } from './media-engine.js';
import { installButtonSounds } from './button-sounds.js';

export function installActionFeedback(doc = document) {
  installButtonSounds(doc, () => {
    const prefs = getPreferences();
    const { outputVolume, outputDevice } = readMediaPreferences();
    return {
      buttonSoundVolume: prefs.buttonSoundVolume,
      outputVolume,
      outputDevice,
      muted: prefs.muteNotifications || effectsMuted('button', prefs),
    };
  });
}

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
}
