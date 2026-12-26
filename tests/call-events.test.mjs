import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callPeerEvents, toggleEffectiveMute } from '../app/call-events.mjs';

const initial = () => ({ peers: new Set(), viewers: new Set() });
const peer = (id, receivesScreen = true) => ({ id, receivesScreen });

test('real viewer transitions emit the screen sounds once during an active share', () => {
  let state = callPeerEvents(initial(), [peer('a')], { sharing: false });
  assert.deepEqual(state.effects, ['join']);
  state = callPeerEvents(state, [peer('a')], { sharing: true });
  assert.deepEqual(state.effects, ['viewerJoin']);
  state = callPeerEvents(state, [peer('a')], { sharing: true });
  assert.deepEqual(state.effects, []);
  state = callPeerEvents(state, [peer('a', false)], { sharing: true });
  assert.deepEqual(state.effects, ['viewerLeave']);
  state = callPeerEvents(state, [peer('a'), peer('b')], { sharing: true });
  assert.deepEqual(state.effects, ['join', 'viewerJoin']);
  state = callPeerEvents(state, [peer('a')], { sharing: true });
  assert.deepEqual(state.effects, ['leave', 'viewerLeave']);
  state = callPeerEvents(state, [peer('a')], { sharing: false });
  assert.deepEqual(state.effects, []);
  state = callPeerEvents(state, [], { active: false });
  assert.deepEqual(state.effects, []);
  assert.equal(state.peers.size, 0);
  assert.equal(state.viewers.size, 0);
});

test('one click unmutes both the microphone and the local deafen state', () => {
  assert.deepEqual(toggleEffectiveMute(false, false), { muted: true, deaf: false });
  assert.deepEqual(toggleEffectiveMute(true, false), { muted: false, deaf: false });
  assert.deepEqual(toggleEffectiveMute(false, true), { muted: false, deaf: false });
  assert.deepEqual(toggleEffectiveMute(true, true), { muted: false, deaf: false });
});
