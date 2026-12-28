import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import {majorityPosition,PlaybackContinuity,recoveryReference} from '../app/wolfjam-sync.mjs';
import { test } from 'node:test';
import createWolfJam from '../wolfjam.cjs';
import { command, ListenerAccess, trackKey, WolfJam, youtubeId } from '../app/wolfjam-core.mjs';

// Synthetic identifiers only. No test creates a tab or touches the network.
const first = 'fixture0001';
const second = 'fixture0002';
const room = 'server/example/lounge';
const watch = (id) => 'https://www.youtube.com/watch?v=' + id;

test('ordinary watch links and /play next are converted to IDs before desktop playback', async () => {
  const opened = [], closed=[], key=crypto.randomUUID()+'.1';
  const windows=[];
  class Tab extends EventEmitter {
    constructor(opts) {
      super(); assert.equal(opts.show,false); assert.equal(opts.webPreferences.nodeIntegration,false);
      assert.equal(opts.webPreferences.autoplayPolicy,'document-user-activation-required');
      this.webContents=Object.assign(new EventEmitter(),{setWindowOpenHandler(){}});
      windows.push(this);
    }
    loadURL(url){opened.push(url);}
    isDestroyed(){return false;}
    destroy(){this.emit('closed');}
    setAppDetails(){} setMenu(){} isMinimized(){return false;}
    show(){this.shown=true;} focus(){this.focused=true;}
  }
  const session={fromPartition(id){assert.match(id,/^wolfjam-/);return {setPermissionRequestHandler(){},setPermissionCheckHandler(){},on(){}};}};
  const desktop=createWolfJam({BrowserWindow:Tab,session,closed:k=>closed.push(k)});
  assert.deepEqual(command('/play next https://youtu.be/' + second), { next: true, video: second });
  assert.equal(youtubeId('https://www.youtube.com/watch?v=' + first + '&v=' + second), null);
  assert.equal(youtubeId('https://example.test/watch?v=' + first), null);
  await assert.rejects(desktop.open('https://example.test/'));
  await desktop.open(first, 15,key);
  assert.deepEqual(opened, [watch(first) + '&t=15s']);
  await desktop.open(second,21,key);
  assert.equal(windows.length,1);
  assert.equal(windows[0].focused,undefined);
  assert.ok(desktop.show());
  assert.equal(windows[0].focused,true);
  windows[0].destroy(); assert.deepEqual(closed,[key]);
  assert.equal(desktop.show(),false);
  await desktop.open(second,21,key); desktop.stop();
  assert.deepEqual(closed,[key], 'room pause must preserve local opt-in');
  assert.equal(desktop.show(),false);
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
    assert.deepEqual(opened, [], 'each listener opts in before the first navigation');
    assert.deepEqual(samples, []);
    controller.abort();
    const revoked = makeChannel();
    bindJam(grant, revoked);
    assert.equal(revoked.readyState, 'closed');
    changeJamScope('server/example/other');
    receive({ ...playlist, type: 'state', version: 3, seq: 3, queue: [second] });
    await flush();
    assert.deepEqual(opened, []);
  } finally {
    changeJamScope(null);
  }
});

test('room clock survives pause, resume, late join and empty queue without comparing PC clocks',()=>{
  let now=0;
  const wire=[], host=new WolfJam({changed(){},feedback(){},clock:()=>now,send:(p,m)=>wire.push(m)});
  host.request(first);now=12000;host.togglePause(10.5);now=80000;
  assert.equal(host.linkPosition(),10.5);
  host.togglePause();now+=2500;
  const peer={};host.add(peer);
  const guest=new WolfJam({send(){},feedback(){},changed(){},clock:()=>now+900000});
  guest.add(peer);guest.receive(peer,wire.at(-1));assert.equal(guest.linkPosition(),13);
  host.complete();assert.equal(host.linkPosition(),0);assert.equal(trackKey(host.state),null);
});
test('only a measured outlier with a strict majority can be corrected',()=>{
  const pos=(time,duration=130,at=0)=>({time,duration,at});
  const me=pos(12), majority=[pos(24),pos(24.8)];
  assert.equal(majorityPosition([me,...majority],me,1000),25.8);
  assert.equal(majorityPosition([me,...majority],majority[0],1000),null);
  for(const list of [[me,majority[0]],[me,null,...majority],[me,pos(24,30),...majority],[me,pos(24,130,-5000),...majority],[me,pos(12),...majority]])
    assert.equal(majorityPosition(list,me,1000),null);
});
test('Windows media timing must belong to this title and a valid advancing timeline',()=>{
  const raw={title:'Local test',duration:60,seconds:20,rate:1,mode:'playing',updated:1000};
  assert.deepEqual(createWolfJam.measuredPosition(raw,'Local test',3000),{time:22,duration:60});
  assert.equal(createWolfJam.measuredPosition(raw,'Other page',3000),null);
  assert.equal(createWolfJam.measuredPosition({...raw,mode:'paused'},'Local test',3000),null);
  assert.equal(createWolfJam.measuredPosition({...raw,mode:'stopped',seconds:20},'Local test',3000),null);
  assert.equal(createWolfJam.measuredPosition({...raw,mode:'stopped',seconds:60},'Local test',3000).ended,true);
});

test('returning song needs a new Windows timing anchor after a gap, then stable playback',()=>{
  const c=new PlaybackContinuity(0);
  const clip=(time,sourceAgeMs)=>({mode:'playing',time,duration:200,sourceAgeMs});
  assert.equal(c.observe(clip(10,0),0,false),null);
  assert.ok(c.observe(clip(12,2000),2000,false));assert.equal(c.interrupted,false);
  c.observe(null,3000,true);c.observe(null,5000,true);
  assert.equal(c.observe(clip(16,6000),6000,true),null,'extrapolation from before the gap is stale');
  assert.equal(c.observe(clip(12,0),7000,true),null);
  assert.ok(c.observe(clip(14,2000),9000,true));
  assert.ok(c.interrupted);
});
test('recovery waits for everyone, then uses the uninterrupted listeners even if they are outnumbered',()=>{
  const read=(time,recovery=0,at=0,duration=150)=>({time,recovery,at,duration});
  const owner=read(70), first=read(43,1), second=read(48,2);
  assert.equal(recoveryReference([owner,first],1000),71);
  assert.equal(recoveryReference([first,null,owner],1000),null);
  assert.equal(recoveryReference([first,second,owner],1000),71);
  assert.equal(recoveryReference([first,read(70,0,-5000)],1000),null);
  assert.equal(recoveryReference([owner,read(43,1,0,20)],1000),null);
  assert.equal(recoveryReference([first,read(65),read(78)],1000),null);
  assert.equal(recoveryReference([first,second],1000),null);
  assert.equal(recoveryReference([first,read(43.2,2),read(60,3)],1000),null);
});
