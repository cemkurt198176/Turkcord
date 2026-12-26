import assert from 'node:assert/strict';
import { setTimeout as tick } from 'node:timers/promises';
import { test } from 'node:test';
import { getPreferences, savePreferences } from '../app/settings-store.js';
import { installActionFeedback, confirmAction } from '../app/action-feedback.js';
import {
  cancelButtonSound,
  installButtonSounds,
  previewButtonSound,
  setCallAudioMuted,
} from '../app/button-sounds.js';

function storage() {
  const entries = new Map();
  return {
    getItem: (key) => entries.get(key),
    setItem: (key, value) => entries.set(key, value),
  };
}

test('button volume defaults to a quiet 18%, clamps and survives independent preference edits', () => {
  const store = storage();
  assert.equal(getPreferences(store).buttonSoundVolume, 18);
  savePreferences({ buttonSoundVolume: 0 }, store);
  savePreferences({ theme: 'system' }, store);
  assert.equal(getPreferences(store).buttonSoundVolume, 0);
  for (const [value, expected] of [
    [-1, 0],
    [1000, 100],
    [32.6, 33],
    [null, 18],
    ['80', 18],
  ]) {
    assert.equal(savePreferences({ buttonSoundVolume: value }, store).buttonSoundVolume, expected);
    assert.equal(getPreferences(store).buttonSoundVolume, expected);
  }
  store.setItem('turkcord.settings.v1', '{"buttonSoundVolume":300}');
  assert.equal(getPreferences(store).buttonSoundVolume, 100);
});

function fakeDocument() {
  const handlers = {};
  return {
    addEventListener(type, handler, capture) {
      assert.equal(capture, true);
      (handlers[type] ??= []).push(handler);
    },
    emit(type = 'click', selector = 'button', patch = {}, ancestor = '') {
      const matches = (list) => list.split(',').some((s) => [selector, ancestor].includes(s.trim()));
      const target = { matches, closest: (list) => (matches(list) ? target : null) };
      const event = { type, target, isTrusted: true, button: 0, detail: 1, ...patch };
      for (const handler of handlers[type] || []) handler(event);
      return event;
    },
  };
}

test('trusted activations share one player across documents, ignore typing, canceled drags and previews', async (t) => {
  const plays = [],
    players = [];
  let finishRouting;
  globalThis.Audio = class {
    constructor(url) {
      players.push(url);
      this.sinkId = '';
    }
    async setSinkId(id) {
      if (id === 'missing') throw Error('Disconnected');
      if (id === 'slow') await new Promise((resolve) => (finishRouting = resolve));
      this.sinkId = id;
    }
    async play() {
      plays.push([this.volume, this.sinkId]);
    }
    pause() {}
  };
  t.after(() => {
    delete globalThis.Audio;
    delete globalThis.localStorage;
  });
  const login = fakeDocument();
  installButtonSounds(login, () => ({ muted: false }));
  login.emit('click', 'button', { detail: 0 });
  await tick(5);
  assert.deepEqual(plays, [[0.18, '']]);
  assert.match(players[0], /\/assets\/wood-click\.wav$/);

  const main = fakeDocument(),
    popup = fakeDocument();
  globalThis.localStorage = storage();
  localStorage.setItem('turkcord.media.v1', '{"outputVolume":50,"outputDevice":"phones"}');
  installActionFeedback(main);
  installButtonSounds(popup);
  installButtonSounds(popup);
  for (const [doc, type, selector] of [
    [main, 'click', 'button'],
    [popup, 'click', 'a[href]'],
    [popup, 'click', 'input[type="checkbox"]'],
    [main, 'change', 'select'],
  ]) {
    doc.emit(type, selector);
    await tick(5);
  }
  assert.deepEqual(plays.splice(1), Array(4).fill([0.09, 'phones']));
  assert.equal(players.length, 1);
  main.emit('click', 'button', { isTrusted: false });
  main.emit('click', 'button', { button: 2 });
  main.emit('click', 'button', {}, ':disabled');
  main.emit('click', 'button', {}, '[aria-disabled="true"]');
  main.emit('click', 'button', {}, '[data-no-button-sound]');
  main.emit('click', 'input[type="text"]');
  main.emit('click', 'input[type="range"]');
  main.emit('input', 'input[type="range"]');
  main.emit('pointermove');
  main.emit('keydown');
  await tick(5);
  assert.equal(plays.length, 1);
  const drag = main.emit();
  drag.defaultPrevented = true;
  await tick(5);
  assert.equal(plays.length, 1);
  main.emit();
  cancelButtonSound();
  await tick(5);
  assert.equal(plays.length, 1);
  main.emit();
  confirmAction();
  await tick(5);
  assert.equal(plays.length, 2);

  savePreferences({ buttonSoundVolume: 0 });
  popup.emit();
  await tick(5);
  await previewButtonSound(0);
  assert.equal(plays.length, 2);
  await previewButtonSound(60);
  assert.deepEqual(plays.at(-1), [0.3, 'phones']);
  savePreferences({ buttonSoundVolume: 60, streamer: true, streamerMute: true });
  await previewButtonSound(60);
  savePreferences({ streamer: false, muteNotifications: true });
  await previewButtonSound(60);
  savePreferences({ muteNotifications: false });
  setCallAudioMuted(true);
  await previewButtonSound(60);
  setCallAudioMuted(false);
  localStorage.setItem('turkcord.media.v1', '{"outputVolume":0}');
  await previewButtonSound(60);
  assert.equal(plays.length, 3);

  localStorage.setItem('turkcord.media.v1', '{"outputDevice":"slow"}');
  const pending = previewButtonSound();
  savePreferences({ buttonSoundVolume: 0 });
  finishRouting();
  await pending;
  localStorage.setItem('turkcord.media.v1', '{"outputDevice":"missing"}');
  await previewButtonSound(45);
  assert.equal(plays.length, 3);
  localStorage.setItem('turkcord.media.v1', '{"outputVolume":200}');
  await previewButtonSound(85);
  assert.deepEqual(plays.at(-1), [1, '']);
});
