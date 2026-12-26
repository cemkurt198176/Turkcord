import test from 'node:test';
import assert from 'node:assert/strict';
import {
  updateSpeakerLabels,
  activeVideoLanes,
  activeAudioLevel,
  maintainPlayback,
} from '../app/call-media.mjs';
import { assignCells, rectangle, promoteHiddenActivity } from '../app/floating-layout.mjs';

const stream = () => ({ getVideoTracks: () => [{ readyState: 'live', muted: false }] });
test('a stopped share immediately leaves the view before the receiver track mutes and can be shared again', () => {
  const camera = stream(),
    screen = stream(),
    received = new Map([
      ['camera', camera],
      ['screen', screen],
    ]);
  assert.deepEqual([...activeVideoLanes(received, { camera: true, screen: false }).keys()], ['camera']);
  assert.equal(activeVideoLanes(received, { camera: false, screen: true }).get('screen'), screen);
  assert.equal(activeVideoLanes(received, {}).get('screen'), screen);
  assert.equal(activeVideoLanes(null, { screen: true }).size, 0);
});
test('only an active hidden feed may displace a quiet unlocked cell', () => {
  const shape = rectangle(3, 1),
    anchors = { pin: '1:0' };
  const feed = (key, speaking) => ({ key, speaking });
  const items = [feed('A', 0.08), feed('pin', 0), feed('B', 0.3), feed('screen', 0)];
  const cells = (items, activeBefore = new Set()) =>
    assignCells(promoteHiddenActivity(items, shape, anchors, activeBefore), shape, anchors).map(
      (slot) => slot.item.key
    );
  assert.deepEqual(cells(items), ['A', 'pin', 'B']);
  items[0].speaking = 0.7;
  items[2].speaking = 0.1;
  assert.deepEqual(cells(items), ['A', 'pin', 'B']);
  items[3].speaking = 0.8;
  assert.deepEqual(cells(items, new Set(['A', 'B'])), ['A', 'pin', 'screen']);
  assert.deepEqual(cells(items, new Set(['A', 'B', 'screen'])), ['A', 'pin', 'B']);
  items[2].speaking = 0.01;
  assert.deepEqual(cells(items), ['A', 'pin', 'screen']);
  assert.equal(activeAudioLevel(0.01), false);
  assert.equal(activeAudioLevel(0.08), true);
});
function player(source) {
  let binding = source;
  return {
    isConnected: true,
    ownerDocument: { hidden: false },
    paused: false,
    frames: 1,
    bindings: 0,
    plays: 0,
    get srcObject() {
      return binding;
    },
    set srcObject(next) {
      binding = next;
      if (next) this.bindings++;
    },
    getVideoPlaybackQuality() {
      return { totalVideoFrames: this.frames };
    },
    async play() {
      this.plays++;
      this.paused = false;
    },
  };
}
test('main video resumes after pause, focus and stalled frames without replacing the call track', () => {
  const source = stream(),
    video = player(source);
  video.paused = true;
  maintainPlayback(video, true, false, 100);
  assert.equal(video.plays, 1);
  maintainPlayback(video, true, true, 1000);
  assert.equal(video.bindings, 1);
  maintainPlayback(video, true, true, 1001);
  assert.equal(video.bindings, 1);
  maintainPlayback(video, true, false, 11500);
  assert.equal(video.bindings, 2);
  assert.equal(video.srcObject, source);
  video.frames++;
  maintainPlayback(video, true, false, 11800);
  assert.equal(video.bindings, 2);
});
test('static screen content stays bound unless another view of that same track is advancing', () => {
  const source = stream(),
    main = player(source),
    floating = player(source);
  maintainPlayback(main, false, false, 0);
  maintainPlayback(floating, false, false, 0);
  maintainPlayback(main, false, false, 10000);
  assert.equal(main.bindings, 0);
  floating.frames++;
  maintainPlayback(floating, false, false, 10010);
  maintainPlayback(main, false, false, 10020);
  assert.equal(main.bindings, 1);
  assert.equal(floating.bindings, 0);
});

test('voice labels reflect microphone audio only in the current room and clear on hangup', () => {
  function label(key, scope) {
    return {
      dataset: { key, callScope: scope },
      classList: {
        toggle(name, value) {
          assert.equal(name, 'speaking');
          this.active = value;
        },
      },
    };
  }
  const rows = [label('me'), label('a', 'dm/group'), label('a', 'server/s/v'), label('b'), label('c')];
  const feeds = [
    { lane: 'camera', self: true, speaking: 0.06 },
    { lane: 'camera', id: 'a', speaking: 0.08 },
    { lane: 'screen', id: 'b', speaking: 0.75 },
    { lane: 'camera', id: 'c', speaking: 0.5, muted: true },
  ];
  updateSpeakerLabels(rows, feeds, 'dm/group');
  assert.deepEqual(
    rows.map((row) => row.classList.active),
    [true, true, false, false, false]
  );
  updateSpeakerLabels(rows, [], null);
  assert.ok(rows.every((row) => !row.classList.active));
});
