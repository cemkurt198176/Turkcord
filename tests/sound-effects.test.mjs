import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mediaEvents } from '../app/media-events.js';
import { synthesizeEffect, availableSound } from '../app/sound-effects.mjs';

test('all configured sound effects produce finite, audible, peak-bounded original samples', () => {
  for (const id of [...mediaEvents.map((event) => event[0]), 'message', 'chime', 'applause', 'drum']) {
    assert.ok(availableSound(id), id);
    const samples = synthesizeEffect(id, 24000);
    let peak = 0,
      power = 0;
    for (const sample of samples) {
      assert.ok(Number.isFinite(sample), id);
      peak = Math.max(peak, Math.abs(sample));
      power += sample * sample;
    }
    assert.ok(peak > 0.6 && peak < 0.8, id);
    assert.ok(Math.sqrt(power / samples.length) > 0.025, id);
  }
  assert.equal(synthesizeEffect('invalid'), null);
});

test('join and leave sounds have distinct waveforms, and the ring has two pulses', () => {
  assert.notDeepEqual(synthesizeEffect('join', 16000), synthesizeEffect('leave', 16000));
  assert.ok(synthesizeEffect('ring', 16000).length > synthesizeEffect('join', 16000).length * 2);
  assert.notDeepEqual(synthesizeEffect('message', 16000), synthesizeEffect('message', 16000, true));
});
