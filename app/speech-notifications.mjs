import { getLanguage } from './i18n.js';

export function shouldSpeak(prefs, { message = false, selected = false, status = 'online' } = {}) {
  if (
    !message ||
    status === 'dnd' ||
    prefs.muteNotifications ||
    (prefs.streamer && (prefs.streamerMute || prefs.streamerQuiet || prefs.streamerHideInfo))
  )
    return false;
  return (
    prefs.speechNotifications === 'all' || (prefs.speechNotifications === 'current' && Boolean(selected))
  );
}

export function speakLocally(
  text,
  rate,
  { synthesis = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance } = {}
) {
  if (!synthesis || !Utterance || typeof text !== 'string') return false;
  // Select an installed system voice because conversations can be private.
  try {
    const voices = synthesis.getVoices().filter((voice) => voice.localService === true);
    const locale = getLanguage().toLowerCase();
    const base = locale.split('-')[0];
    const voice = voices.find((candidate) => candidate.lang.toLowerCase() === locale)
      || voices.find((candidate) => candidate.lang.toLowerCase().split('-')[0] === base)
      || voices.find((candidate) => candidate.default) || voices[0];
    const message = text.trim().slice(0, 600);
    if (!voice || !message) return false;
    const utterance = new Utterance(message);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate / 100)) : 1;
    synthesis.cancel();
    synthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
