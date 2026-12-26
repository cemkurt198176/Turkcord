import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import native from '../sync-store.cjs';
import { attachHistoryChannel } from '../app/sync-channel.mjs';
import { LocalSocialService } from '../app/social-service.mjs';
import { socialKey } from '../app/legacy-social.mjs';
import historyIpc from '../sync-ipc.cjs';

const { HistoryStore, FRAME_BUDGET } = native;
const room = 'server/shared/chat',
  elsewhere = 'server/private/chat';
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'turkcord-journal-test-'));
  const live = new Set();
  function open(name, actor = randomUUID()) {
    const file = join(dir, name + '.sqlite'),
      store = new HistoryStore(file, actor);
    live.add(store);
    return store;
  }
  function close(store) {
    live.delete(store);
    store.close();
  }
  t.after(() => {
    for (const store of live) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { open, close, dir };
}
function bridge(store) {
  return { run: (method, ...args) => store[method](...args) };
}
function add(store, text, scope = room) {
  return store.write(scope, 'create', null, { text });
}
function journal(store, origin = store.origin, scope = room) {
  let cursor = 0;
  const rows = [];
  while (cursor < store.head(scope, origin)) {
    const batch = store.batch(scope, origin, cursor);
    assert.ok(batch.length);
    rows.push(...batch);
    cursor = batch.at(-1).seq;
  }
  return rows;
}
function transfer(from, to) {
  for (const entry of from.heads(room)) {
    let cursor = to.head(room, entry.origin);
    while (cursor < entry.seq) {
      const batch = from.batch(room, entry.origin, cursor);
      to.apply(room, batch);
      cursor = batch.at(-1).seq;
    }
  }
}
// Ordered EventTarget channel pair for deterministic protocol tests. It carries the same JSON frames as RTCDataChannel.
class Endpoint extends EventTarget {
  ordered = true;
  maxRetransmits = null;
  maxPacketLifeTime = null;
  readyState = 'open';
  bufferedAmount = 0;
  sent = [];
  send(packet) {
    assert.equal(this.readyState, 'open');
    this.sent.push(JSON.parse(packet));
    assert.ok(Buffer.byteLength(packet) <= 16384);
    setImmediate(() => {
      if (this.partner.readyState === 'open')
        this.partner.dispatchEvent(new MessageEvent('message', { data: packet }));
    });
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
    this.partner?.close();
  }
}
function connect(left, right, { scope = room, members, origins, authorizes, delay = false } = {}) {
  const endpoints = [new Endpoint(), new Endpoint()];
  endpoints[0].partner = endpoints[1];
  endpoints[1].partner = endpoints[0];
  members ??= new Set([left.actor, right.actor]);
  origins ??= new Map([left, right].map((s) => [s.origin, s.identity()]));
  if (delay) endpoints[0].bufferedAmount = 70000;
  const sides = [left, right].map((store, index) => {
    const other = index === 0 ? right : left;
    const authorize =
      authorizes?.[index] ??
      (({ event, action, scope: requested }) => {
        if (requested !== scope || !members.has(store.actor) || !members.has(other.actor)) return false;
        if (action === 'exchange') return true;
        const grant = origins.get(event.origin);
        return grant?.actor === event.actor && grant.publicKey === event.publicKey && event.scope === scope;
      });
    return attachHistoryChannel(endpoints[index], { history: bridge(store), scope, authorize });
  });
  return { sides, endpoints, ready: Promise.all(sides.map((s) => s.ready)), close: () => sides[0].close() };
}

test('a signed v1 message survives the rename, restart and forwarding without being re-signed', (t) => {
  // Captured from a disposable in-memory store before the rename. Keep the original signature.
  const event = {
    v: 1,
    scope: room,
    origin: '5906f980-627c-40fa-963f-59ed2902892c',
    actor: 'a7fbc8e7-2b6c-4f6f-993f-b3f949ac0ff5',
    publicKey: 'MCowBQYDK2VwAyEAvpVCYOrgYnUqFs8MsKsYW09z8TatskLjv2bjSdAuIb0=',
    seq: 1,
    previous: '',
    clock: 1,
    at: 1798291009016,
    target: 'a7fbc8e7-2b6c-4f6f-993f-b3f949ac0ff5:5906f980-627c-40fa-963f-59ed2902892c:1',
    op: 'create',
    payload: { text: 'Before the rename' },
    signature: 'VF/8lLWwLwZqBAF4HtSxZcyy4OdJRBVAvEIIUJXEpjaip/OdRZcuLM8bQxK3NEIwL9jz5RGMjitgUxZiarEwCw==',
  };
  const env = setup(t),
    receiver = env.open('receiver');
  assert.equal(receiver.apply(room, [event]), 1);
  env.close(receiver);
  const reopened = env.open('receiver', receiver.actor),
    peer = env.open('peer');
  const newId = add(reopened, 'After the rename');
  transfer(reopened, peer);
  assert.deepEqual(journal(peer, event.origin), [event]);
  assert.equal(peer.message(room, event.target).text, event.payload.text);
  assert.equal(peer.message(room, newId).text, 'After the rename');
});
test('contiguous durable cursors, atomic failure, exact duplicates, signature and scope validation', (t) => {
  const env = setup(t),
    a = env.open('a'),
    b = env.open('b'),
    actor = b.actor;
  const ids = ['a', 'b', 'c'].map((s) => add(a, s));
  add(a, 'another conversation', elsewhere);
  const rows = journal(a);
  assert.equal(rows[1].previous, rows[0].signature);
  assert.throws(() => b.apply(room, [rows[0], rows[2]]));
  assert.equal(b.head(room, a.origin), 0);
  assert.throws(() => b.apply(room, [{ ...rows[0], payload: { text: 'wrong' } }]));
  assert.throws(() => b.apply(elsewhere, [rows[0]]));
  assert.equal(b.apply(room, rows.slice(0, 2)), 2);
  assert.equal(b.apply(room, rows.slice(0, 2)), 0);
  assert.equal(b.apply(room, rows.slice(1)), 1);
  assert.deepEqual(
    b.project(room).map((v) => v.id),
    ids
  );
  assert.deepEqual(b.scopes(), [room]);
  assert.equal(a.head(elsewhere, a.origin), 1);
  const id = b.identity();
  env.close(b);
  const reopened = env.open('b', actor);
  assert.deepEqual(reopened.identity(), id);
  assert.deepEqual(
    reopened.project(room).map((v) => v.text),
    ['a', 'b', 'c']
  );
  assert.equal(reopened.head(room, a.origin), 3);
  assert.throws(() => new HistoryStore(join(env.dir, 'b.sqlite'), randomUUID()), /kimliğine/);
});
test('independent authors, deterministic concurrent edits and per-user reaction state, tombstones survive retries', (t) => {
  const { open } = setup(t),
    a = open('first'),
    otherDevice = open('second', a.actor),
    b = open('friend');
  const id = add(a, 'original');
  transfer(a, otherDevice);
  transfer(a, b);
  a.write(room, 'edit', id, { text: 'left' });
  otherDevice.write(room, 'edit', id, { text: 'right' });
  a.write(room, 'react', id, { emoji: '🎧', enabled: true });
  b.write(room, 'react', id, { emoji: '🎧', enabled: true });
  assert.throws(() => b.write(room, 'edit', id, { text: 'wrong owner' }));
  transfer(b, otherDevice);
  transfer(a, otherDevice);
  transfer(otherDevice, a);
  transfer(otherDevice, b);
  const expected = a.origin > otherDevice.origin ? 'left' : 'right';
  for (const s of [a, otherDevice, b]) {
    const m = s.project(room)[0];
    assert.equal(m.text, expected);
    assert.deepEqual(m.ownReactions, ['🎧']);
    assert.equal(m.reactions['🎧'], 2);
  }
  b.write(room, 'react', id, { emoji: '🎧', enabled: false });
  otherDevice.write(room, 'delete', id, {});
  a.write(room, 'edit', id, { text: 'concurrent with deletion' });
  transfer(a, otherDevice);
  transfer(b, otherDevice);
  transfer(otherDevice, a);
  transfer(otherDevice, b);
  for (const s of [a, otherDevice, b]) {
    assert.deepEqual(s.project(room), []);
    assert.throws(() => s.write(room, 'pin', id, { enabled: true }));
  }
  const late = open('late');
  // A delete or edit may arrive from another origin before the original create.
  late.apply(room, journal(otherDevice, otherDevice.origin));
  transfer(otherDevice, late);
  assert.deepEqual(late.project(room), []);
});
test('byte and row budgets, local blobs stay out of journal and keyset paging has no overlap', (t) => {
  const { open } = setup(t),
    a = open('a'),
    b = open('b');
  const key = randomUUID(),
    digest = '0123456789abcdef'.repeat(4);
  const attachment = { key, name: 'file.png', type: 'image/png', size: 123, sensitive: true, digest };
  assert.throws(() =>
    a.write(room, 'create', null, { attachment: { ...attachment, digest: 'not a digest' } })
  );
  const id = a.write(room, 'create', null, {
    text: '',
    attachment: { ...attachment, bytes: 'not wire data' },
  });
  for (let i = 0; i < 42; i++) add(a, String(i));
  add(a, 'é'.repeat(4400));
  add(a, 'é'.repeat(4400));
  assert.throws(() => add(a, 'é'.repeat(4501)));
  let after = 0,
    calls = 0;
  while (after < a.head(room, a.origin)) {
    const batch = a.batch(room, a.origin, after);
    assert.ok(batch.length > 0 && batch.length <= 32);
    assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= FRAME_BUDGET);
    assert.ok(!JSON.stringify(batch).includes('not wire data'));
    b.apply(room, batch);
    after = batch.at(-1).seq;
    calls++;
  }
  assert.ok(calls >= 3);
  assert.deepEqual(a.message(room, id).attachment, attachment);
  assert.equal(a.message(room, id).author, 'me');
  assert.equal(a.message(elsewhere, id), null);
  assert.equal(b.message(room, id).author, a.actor);
  assert.deepEqual(b.message(room, id).attachment, {
    ...attachment,
    key: 'remote:' + a.origin + ':' + key,
    remote: true,
  });
  const latest = b.page(room, null, 12),
    prior = b.page(room, { id: latest[0].id, at: latest[0].at }, 12);
  assert.deepEqual([...prior, ...latest], b.project(room).slice(-24));
  a.write(room, 'delete', id, {});
  assert.equal(a.message(room, id), null);
});
test('bounded reconnect and late join from an authorized third peer with the creator offline', async (t) => {
  const env = setup(t),
    a = env.open('a'),
    b = env.open('b'),
    c = env.open('c');
  const origins = new Map([a, b, c].map((s) => [s.origin, s.identity()]));
  for (let i = 0; i < 106; i++) add(a, 'message ' + i);
  add(a, 'never disclosed outside its scope', elsewhere);
  const ab = connect(a, b, { origins, delay: true });
  t.after(ab.close);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ab.endpoints[0].sent.length, 0);
  ab.endpoints[0].bufferedAmount = 0;
  ab.endpoints[0].dispatchEvent(new Event('bufferedamountlow'));
  await ab.ready;
  assert.equal(b.project(room).length, 106);
  assert.deepEqual(b.scopes(), [room]);
  ab.close();
  add(a, 'last message');
  const resumed = connect(a, b, { origins });
  await resumed.ready;
  const ranges = resumed.endpoints[1].sent.filter((p) => p.type === 'range');
  assert.deepEqual(
    ranges.map((r) => r.after),
    [106]
  );
  resumed.close();
  env.close(a);
  const bActor = b.actor;
  env.close(b);
  const reload = env.open('b', bActor);
  const bc = connect(reload, c, { origins });
  await bc.ready;
  bc.close();
  assert.equal(c.project(room).length, 107);
  assert.equal(c.project(room).at(-1).text, 'last message');
  assert.equal(c.head(room, a.origin), 107);
  assert.deepEqual(c.scopes(), [room]);
});
test('scope revocation prevents more disclosure and receiver independently rejects unregistered forwarded identities', async (t) => {
  const { open } = setup(t),
    a = open('a'),
    b = open('b'),
    c = open('c');
  add(a, 'first');
  const members = new Set([a.actor, b.actor]);
  const ab = connect(a, b, { members });
  await ab.ready;
  members.delete(b.actor);
  add(a, 'new');
  await assert.rejects(ab.sides[1].refresh());
  assert.equal(b.project(room).length, 1);
  ab.close();
  const cb = connect(c, b);
  await assert.rejects(cb.ready);
  assert.deepEqual(c.project(room), []);
  cb.close();
  const noAccess = connect(a, c, { members: new Set([a.actor]), scope: elsewhere });
  await assert.rejects(noAccess.ready);
  assert.deepEqual(
    noAccess.endpoints.map((e) => e.sent.length),
    [0, 0]
  );
  noAccess.close();
});
test('desktop IPC and normal social entry points persist real messages and isolate unlocked profiles', (t) => {
  const { dir } = setup(t);
  let listener,
    session = null;
  const dispose = historyIpc.registerHistoryIpc({
    ipcMain: {
      on: (_topic, fn) => {
        listener = fn;
      },
    },
    dataDir: dir,
    accountFor: () => session?.id,
    identityFor: () => ({ peerId: session.peerId }),
  });
  t.after(dispose);
  const history = {
    run: (op, ...args) => {
      const event = {};
      listener(event, op, args);
      if (!event.returnValue.ok) throw Error(event.returnValue.error);
      return event.returnValue.value;
    },
  };
  assert.throws(() => history.run('scopes'));
  const me = { id: randomUUID(), peerId: randomUUID() },
    friend = randomUUID();
  const data = new Map(),
    storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  session = me;
  storage.setItem('turkcord.v1.profile', JSON.stringify({ peerId: me.peerId }));
  const social = new LocalSocialService(storage, { history });
  assert.deepEqual(social.read().messages, {});
  social.recordPeer({ peerId: friend, username: 'friend', name: 'Friend' });
  const conversation = social.conversation([friend]);
  const scope = 'dm/' + conversation;
  const id = social.send(scope, { text: ' first ' });
  social.messageAction(scope, id, 'edit', 'revision');
  social.messageAction(scope, id, 'react', '👍');
  assert.equal(social.page(scope).rows[0].text, 'revision');
  assert.deepEqual(social.message(scope, id).ownReactions, ['👍']);
  assert.deepEqual(JSON.parse(storage.getItem(socialKey)).messages, {});
  assert.equal(history.run('heads', scope)[0].seq, 3);
  session = { id: randomUUID(), peerId: randomUUID() };
  assert.deepEqual(history.run('scopes'), []);
  assert.equal(history.run('message', scope, id), null);
  session = me;
  const reopened = new LocalSocialService(storage, { history });
  assert.equal(reopened.read().messages[scope][0].id, id);
  reopened.messageAction(scope, id, 'delete');
  assert.deepEqual(reopened.page(scope).rows, []);
  session = null;
  assert.throws(() => history.run('message', scope, id));
  dispose();
});
test('embedded peer file lookup excludes the private pre-sharing journal even when the owner can still view it', (t) => {
  const { dir, open } = setup(t),
    account = { id: randomUUID(), peerId: randomUUID() };
  let listener,
    peer = null,
    authorized = true;
  const dispose = historyIpc.registerHistoryIpc({
    ipcMain: {
      on: (_topic, fn) => {
        listener = fn;
      },
    },
    dataDir: dir,
    accountFor: () => account.id,
    identityFor: () => ({ peerId: account.peerId }),
    networkFor: () => peer,
  });
  try {
    const call = (op, ...args) => {
      const event = {};
      listener(event, op, args);
      assert.ok(event.returnValue.ok);
      return event.returnValue.value;
    };
    const att = {
      key: randomUUID(),
      name: 'local-private.txt',
      type: 'text/plain',
      size: 4,
      digest: 'a'.repeat(64),
    };
    const privateId = call('write', room, 'create', null, { attachment: att });
    assert.equal(call('sharedMessage', room, privateId), null);
    const shared = open('shared');
    const sharedId = shared.write(room, 'create', null, {
      attachment: { ...att, key: randomUUID(), name: 'shared.txt' },
    });
    peer = {
      ledger: { id: 'qa' },
      scopeInfo: (scope) => (scope === room ? { scope } : null),
      rights: () => (authorized ? 63 : null),
      journal: (op, args, info) => shared[op](info.scope, ...args.slice(1)),
    };
    assert.equal(call('message', room, privateId).attachment.name, 'local-private.txt');
    assert.equal(call('sharedMessage', room, privateId), null);
    assert.equal(call('sharedMessage', room, sharedId).attachment.name, 'shared.txt');
    authorized = false;
    assert.equal(call('sharedMessage', room, sharedId), null);
  } finally {
    dispose();
  }
});
test('catalog pagination discovers authors beyond one page', async (t) => {
  const { open } = setup(t),
    b = open('mirror'),
    c = open('late');
  const origins = new Map([b, c].map((s) => [s.origin, s.identity()]));
  for (let i = 0; i < 34; i++) {
    const store = open('author' + i);
    origins.set(store.origin, store.identity());
    add(store, 'post ' + i);
    transfer(store, b);
  }
  const connection = connect(b, c, { origins });
  await connection.ready;
  connection.close();
  assert.equal(c.project(room).length, 34);
  assert.equal(connection.endpoints[1].sent.filter((p) => p.type === 'catalog').length, 2);
});
test('cloned writable folders with divergent equal sequence numbers are detected, including on reconnect', async (t) => {
  const env = setup(t),
    a = env.open('original'),
    actor = a.actor,
    b = env.open('observer');
  add(a, 'shared');
  env.close(a);
  copyFileSync(join(env.dir, 'original.sqlite'), join(env.dir, 'clone.sqlite'));
  const first = env.open('original', actor),
    clone = env.open('clone', actor);
  add(first, 'branch one');
  add(clone, 'branch two');
  transfer(first, b);
  assert.throws(() => b.apply(room, [journal(clone)[1]]), /çakışması/);
  const connection = connect(clone, b);
  await assert.rejects(connection.ready);
  connection.close();
  assert.deepEqual(
    b.project(room).map((m) => m.text),
    ['shared', 'branch one']
  );
});
