import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adjacentIndex,
  acceptableCustomKey,
  customBindings,
  floatingAccelerator,
  floatingShortcutAllowed,
  floatingShortcutConflict,
  keyChord,
  normalizeChord,
  shortcutAction,
} from '../app/desktop-shortcuts.mjs';
import { shouldSpeak, speakLocally } from '../app/speech-notifications.mjs';
import { getPreferences } from '../app/settings-store.js';
import { searchSettings } from '../app/settings-nav.js';

test('a background call shortcut must be deliberate and independent of push-to-talk', () => {
  for (const key of ['KeyF', 'Space', 'ControlLeft', 'Alt+F4', 'Shift+KeyT', 'Control+KeyV', 'F17', null]) {
    assert.equal(floatingShortcutAllowed(key), false);
    assert.equal(floatingAccelerator(key), '');
  }
  assert.equal(floatingAccelerator('F8'), 'F8');
  assert.equal(floatingAccelerator('Ctrl+Shift+KeyG'), 'Control+Shift+G');
  assert.equal(floatingAccelerator('Alt+Digit6'), 'Alt+6');
  assert.equal(floatingAccelerator('Control+Shift+KeyM'), '');
  const media = { pushToTalk: true, shortcut: 'F8' };
  assert.match(floatingShortcutConflict('F8', media), /Bas-Konuş/);
  assert.equal(floatingShortcutConflict('F8', { ...media, pushToTalk: false }), '');
  const binding = { action: 'mute', key: 'F9', enabled: true };
  assert.ok(floatingShortcutConflict('F9', media, { customBindings: [binding] }));
  assert.equal(
    floatingShortcutConflict('F9', media, { customBindings: [{ ...binding, enabled: false }] }),
    ''
  );
});

test('default shortcuts and configurable bindings preserve text editing and modal input', () => {
  assert.equal(shortcutAction({ code: 'KeyK', ctrlKey: true }, {}), 'quick');
  assert.equal(shortcutAction({ code: 'KeyU', ctrlKey: true }, {}, { editing: true }), null);
  assert.equal(shortcutAction({ code: 'KeyU', ctrlKey: true }, {}), 'members');
  assert.equal(shortcutAction({ code: 'KeyK', ctrlKey: true }, {}, { dialog: true }), null);
  assert.equal(shortcutAction({ code: 'KeyD', ctrlKey: true, shiftKey: true, repeat: true }, {}), null);
  const legacy = { customBinding: { action: 'Sessize al', key: 'Ctrl+KeyQ' } };
  assert.deepEqual(customBindings(legacy), [{ action: 'mute', key: 'Control+KeyQ', enabled: true }]);
  const prefs = {
    customBindings: [
      { action: 'resume', key: 'Alt+KeyR' },
      { action: 'deafen', key: 'Control+KeyU', enabled: false },
    ],
  };
  assert.equal(shortcutAction({ code: 'KeyR', altKey: true }, prefs), 'resume');
  assert.equal(shortcutAction({ code: 'KeyU', ctrlKey: true }, prefs), 'members');
  assert.equal(
    shortcutAction(
      { code: 'KeyM' },
      { customBinding: { action: 'Sessize al', key: 'KeyM' } },
      { editing: true }
    ),
    null
  );
  assert.equal(
    shortcutAction({ code: 'KeyM' }, { customBinding: { action: 'Sessize al', key: 'KeyM' } }),
    'mute'
  );
});

test('key encoding supports held modifiers, canonical options and wrap navigation', () => {
  assert.equal(keyChord({ code: 'KeyV', ctrlKey: true, shiftKey: true }), 'Control+Shift+KeyV');
  assert.equal(keyChord({ code: 'ControlLeft', ctrlKey: true }), 'ControlLeft');
  assert.equal(normalizeChord('Shift+Control+KeyV'), 'Control+Shift+KeyV');
  assert.equal(normalizeChord('Ctrl+KeyV'), 'Control+KeyV');
  assert.equal(normalizeChord('Ctrl+Control+KeyV'), '');
  assert.equal(acceptableCustomKey('KeyV'), false);
  assert.equal(acceptableCustomKey('Control+Shift+KeyV'), true);
  assert.equal(adjacentIndex(3, 2, 1), 0);
  assert.equal(adjacentIndex(3, -1, -1), 2);
  assert.equal(adjacentIndex(0, 0, 1), -1);
});

test('text-to-speech is opt-in and follows channel, DND and streamer notification settings', () => {
  const prefs = getPreferences({ getItem: () => null });
  assert.equal(prefs.speechNotifications, 'never');
  assert.equal(shouldSpeak(prefs, { message: true, selected: true }), false);
  const current = { ...prefs, speechNotifications: 'current' };
  assert.equal(shouldSpeak(current, { message: true, selected: true }), true);
  assert.equal(shouldSpeak(current, { message: true, selected: false }), false);
  const all = { ...current, speechNotifications: 'all' };
  assert.equal(shouldSpeak(all, { message: true, status: 'dnd' }), false);
  assert.equal(shouldSpeak({ ...all, streamer: true, streamerQuiet: true }, { message: true }), false);
  assert.equal(shouldSpeak(all, { message: false }), false);
  assert.equal(shouldSpeak(all, { message: true, selected: false }), true);
  assert.equal(
    searchSettings('metinden sese').some((entry) => entry.page === 'notifications'),
    true
  );
});

test('conversation speech uses installed local voices only, with bounded text and rate', () => {
  const output = [];
  class Utterance {
    constructor(text) {
      this.text = text;
    }
  }
  const remote = { lang: 'tr-TR', localService: false },
    local = { lang: 'tr-TR', localService: true };
  const synthesis = { getVoices: () => [remote], cancel: () => {}, speak: (value) => output.push(value) };
  assert.equal(speakLocally('Gizli', 100, { synthesis, Utterance }), false);
  synthesis.getVoices = () => [remote, local];
  assert.equal(speakLocally('a'.repeat(1000), 300, { synthesis, Utterance }), true);
  assert.equal(output[0].voice, local);
  assert.equal(output[0].text.length, 600);
  assert.equal(output[0].rate, 2);
});
