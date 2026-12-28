import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { test } from 'node:test';
import createWolfJam from '../wolfjam.cjs';
import { command, ListenerAccess, trackKey, WolfJam, youtubeId } from '../app/wolfjam-core.mjs';

// Synthetic identifiers only. No test creates a tab or touches the network.
const first = 'fixture0001';
const second = 'fixture0002';
const room = 'server/example/lounge';
const watch = (id) => 'https://www.youtube.com/watch?v=' + id;

test('ordinary watch links and /play next are converted to IDs before desktop playback', async () => {
  const opened = [];
  const desktop = createWolfJam({
    shell: { openExternal: async (url) => opened.push(url) },
    watchTab: () => null,
    monitor: () => assert.fail('Unexpected monitor'),
    fetchMetadata: () => assert.fail('Unexpected metadata request'),
    openChrome: null,
  });
  assert.deepEqual(command('/play next https://youtu.be/' + second), { next: true, video: second });
  assert.equal(youtubeId('https://www.youtube.com/watch?v=' + first + '&v=' + second), null);
  assert.equal(youtubeId('https://example.test/watch?v=' + first), null);
  await assert.rejects(desktop.open('https://example.test/'));
  await desktop.open(first, 15);
  assert.deepEqual(opened, [watch(first) + '&t=15s']);
  desktop.stop();
});

test('both voice peers edit one queue and retain it when the first peer leaves', () => {
  const packets = [];
  const members = ['Host', 'Guest'].map((name) => ({ id: name, name }));
  const rooms = members.map(({ name }, index) => new WolfJam({
    name: () => name, feedback() {}, changed() {},
    send(_, packet) {
      packets.push({ to: 1 - index, from: index, packet: structuredClone(packet) });
      return true;
    },
  }));
  function deliver() {
    while (packets.length) {
      const { to, from, packet } = packets.shift();
      rooms[to].receive(members[from], packet);
    }
  }
  const [host, guest] = rooms;
  host.add(members[1]);
  guest.add(members[0]);
  host.enqueue(first);
  deliver();
  assert.equal(trackKey(guest.state), null);
  guest.enqueue(second);
  deliver();
  assert.deepEqual(host.state.queue, [first, second]);
  guest.advance();
  deliver();
  assert.equal(host.state.type, 'state');
  guest.togglePause();
  deliver();
  assert.equal(host.pausedBy, 'Guest');
  guest.seek(17, 100);
  deliver();
  assert.deepEqual(guest.state, host.state);
  guest.remove(members[0]);
  host.leave();
  guest.togglePause();
  assert.equal(guest.pausedBy, null);
  assert.equal(guest.state.seek.time, 17);
  guest.advance();
  assert.deepEqual(guest.state.queue, [second]);
  guest.dismiss();
  assert.equal(guest.state, null);
});

test('room controls respect a personal opt-out across sessions', () => {
  const local = new ListenerAccess(true);
  const remoteToggle = (enable) => ({ id: local.session, type: 'listen', rev: local.revision, enable });
  local.enter(crypto.randomUUID());
  const disable = remoteToggle(false);
  assert.equal(local.accept(disable), 'changed');
  assert.equal(local.personal, true);
  assert.equal(local.accept(disable), 'ignored');
  local.enter(crypto.randomUUID());
  assert.equal(local.enabled, true);
  local.toggle();
  assert.equal(local.mode, 'personal');
  local.enter(crypto.randomUUID());
  assert.equal(local.accept(remoteToggle(true)), 'ignored');
  assert.equal(local.enabled, false);
});

test('the integrated renderer isolates rooms and an older voice participant cannot stall a track', async (t) => {
  const notice = {};
  const document = Object.assign(new EventTarget(), {
    querySelector: () => notice,
    querySelectorAll: () => [],
    documentElement: {},
  });
  const samples = [], opened = [], packets = [];
  const win = Object.assign(new EventTarget(), {
    document,
    desktop: { wolfJam: {
      open: async (video) => { opened.push(video); return 'tracked'; },
      sample: async (_, hold) => {
        samples.push(hold);
        return { mode: 'playing', time: 1, duration: 30 };
      },
      stop: async () => {},
      title: async () => '',
    } },
  });
  const priorWindow = globalThis.window, priorDocument = globalThis.document;
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: () => null },
  });
  Object.assign(globalThis, { window: win, document });
  t.after(() => {
    if (priorStorage) Object.defineProperty(globalThis, 'localStorage', priorStorage);
    else delete globalThis.localStorage;
    if (priorWindow === undefined) delete globalThis.window;
    else globalThis.window = priorWindow;
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  });
  const { bindJam, changeJamScope } = await import('../app/wolfjam.js');
  const makeChannel = () => ({
    readyState: 'open', bufferedAmount: 0,
    close() { this.readyState = 'closed'; },
    send(data) { packets.push(JSON.parse(data)); },
  });
  let allowed = true;
  const controller = new AbortController();
  const grant = {
    remoteId: 'other', scope: room, revoked: controller.signal, expiresAt: Date.now() + 60000,
    authorize: ({ action, scope }) => allowed && action === 'media' && scope === room,
  };
  changeJamScope('dm/other');
  const direct = makeChannel();
  bindJam(grant, direct);
  assert.equal(direct.readyState, 'closed');
  changeJamScope(room, () => [{ id: 'legacy', name: 'Previous version' }]);
  try {
    const wrongRoom = makeChannel();
    bindJam({ ...grant, scope: 'server/example/other' }, wrongRoom);
    assert.equal(wrongRoom.readyState, 'closed');
    const channel = makeChannel(), session = crypto.randomUUID();
    bindJam(grant, channel);
    const receive = (packet) => channel.onmessage({ data: JSON.stringify(packet) });
    assert.equal(packets[0].type, 'listening');
    const playlist = { type: 'playlist', id: session, version: 1, seq: 1, queue: [first], title: '' };
    const playing = { ...playlist, type: 'state', version: 2, seq: 2 };
    allowed = false;
    receive(playing);
    await flush();
    assert.deepEqual(opened, [], 'changing a room permission takes effect on an open channel');
    allowed = true;
    // The coordinator can run the queue while opting out of playback itself.
    receive({ type: 'listening', id: session, rev: 1, mode: 'personal', sharedControls: true });
    receive(playlist);
    assert.deepEqual(opened, []);
    receive(playing);
    await flush();
    assert.deepEqual(opened, [first]);
    assert.deepEqual(samples, [false], 'a client without WolfJam cannot report a playback position');
    controller.abort();
    const revoked = makeChannel();
    bindJam(grant, revoked);
    assert.equal(revoked.readyState, 'closed');
    changeJamScope('server/example/other');
    receive({ ...playlist, type: 'state', version: 3, seq: 3, queue: [second] });
    await flush();
    assert.deepEqual(opened, [first]);
  } finally {
    changeJamScope(null);
  }
});
