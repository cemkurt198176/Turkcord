// Independent integration of the production CoordinationClient and the actual Worker.
// Local Miniflare mode includes adversarial checks. No account data or credentials are used.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID, sign } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { domains, packetBody } from '../coordination/protocol.mjs';
const require = createRequire(import.meta.url),
  { CoordinationClient, friendCode } = require('../native/transport/coordination.cjs'),
  { PeerLedger } = require('../peer-ledger.cjs'),
  { RoomStore, roomId } = require('../peer-rooms.cjs'),
  { createInvite, importInvite } = require('../peer-room-invite.cjs'),
  { PeerNetwork } = require('../peer-network.cjs'),
  { directScope } = require('../peer-contract.cjs'),
  sodium = require('../vendor/peer-mail/wrappers.cjs');
const { values: opt } = parseArgs({
  options: {
    output: { type: 'string' },
    url: { type: 'string' },
    network: { type: 'boolean', default: false },
  },
});
const local = !opt.url;
if (!local) {
  const target = new URL(opt.url);
  assert.equal(target.protocol, 'https:');
  assert.equal(target.pathname, '/');
  assert.ok(!target.username && !target.password && !target.search && !target.hash);
}
const root = dirname(dirname(fileURLToPath(import.meta.url))),
  folder = join(root, 'coordination');
let mf, base, temporary;
const report = {
  scope: local
    ? 'Actual local Miniflare SQLite Durable Object and production signed clients, separate disposable identities on one Windows host.'
    : 'Operator-specified deployed HTTPS Worker with disposable identities, same Windows host.',
  passed: [],
  metrics: {},
};
const clients = new Set(),
  ledgers = new Set(),
  stores = new Set(),
  networks = new Set();
const pass = (description) => {
  report.passed.push(description);
  console.log(description);
};
const bytes = (value) => Buffer.from(JSON.stringify(value));
const signature = (ledger, body) => sign(null, bytes(body), ledger.signingKey()).toString('base64url');
const randomId = () => randomBytes(18).toString('base64url');
const now = () => Date.now();
async function until(label, check, ms = 20000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const v = await check();
    if (v) return v;
    await delay(60);
  }
  throw Error('Timed out waiting for ' + label);
}
async function worker() {
  if (!local) return new URL(opt.url).origin;
  const { Miniflare, convertV4MiniflareOptions } = await import(
    process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare'
  );
  const options = {
    modules: ['worker.mjs', 'protocol.mjs'].map((file) => ({ type: 'ESModule', path: join(folder, file) })),
    modulesRoot: folder,
    compatibilityDate: '2026-12-01',
    durableObjects: { DIRECTORY: { className: 'CoordinationDirectory', useSQLite: true } },
    durableObjectsPersist: false,
    port: 0,
  };
  mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);
  return (await mf.ready).origin;
}
function identity(name) {
  const ledger = new PeerLedger(':memory:', { name, protect: Buffer.from, unprotect: Buffer.from });
  ledgers.add(ledger);
  return ledger;
}
function newClient(ledger) {
  const client = new CoordinationClient(base, ledger, { allowLocal: local });
  clients.add(client);
  return client;
}
async function connect(client) {
  client.tick();
  await until('authenticated WebSocket', () => client.ready);
}
async function post(path, record, status) {
  const result = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(record),
  });
  assert.equal(result.status, status);
  return result.json();
}
async function get(path, status = 200) {
  const res = await fetch(base + path);
  assert.equal(res.status, status);
  return res.json();
}
function packetWait(client, filter, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off('packet', receive);
      reject(Error('Peer did not receive expected decrypted packet'));
    }, timeout);
    function receive(row) {
      if (!filter(row)) return;
      clearTimeout(timer);
      client.off('packet', receive);
      resolve(row);
    }
    client.on('packet', receive);
  });
}
async function transfer(sender, receiver, payload) {
  const expected = packetWait(
    receiver,
    (r) => r.peerId === sender.ledger.id && JSON.stringify(r.payload) === JSON.stringify(payload)
  );
  const [receipt, received] = await Promise.all([sender.send(receiver.ledger.id, payload), expected]);
  assert.equal(receipt.path, 'https-relay');
  assert.deepEqual(received.payload, payload);
  assert.equal(received.peerId, sender.ledger.id);
  return receipt;
}
async function befriend(a, b) {
  a.ledger.request(b.ledger.friendCode());
  const request = a.ledger.pending(b.ledger.id)[0];
  await transfer(a, b, { kind: 'signed-friend-request', frame: request });
  const accepted = b.ledger.receive(a.ledger.id, request);
  if (accepted.reply) {
    await transfer(b, a, { kind: 'signed-request-ack', frame: accepted.reply });
    a.ledger.receive(b.ledger.id, accepted.reply);
  }
  b.ledger.accept(a.ledger.id);
  const approve = b.ledger.pending(a.ledger.id)[0];
  await transfer(b, a, { kind: 'signed-friend-accept', frame: approve });
  const ack = a.ledger.receive(b.ledger.id, approve);
  if (ack.reply) {
    await transfer(a, b, { kind: 'signed-accept-ack', frame: ack.reply });
    b.ledger.receive(a.ledger.id, ack.reply);
  }
  assert.ok(a.ledger.trusted(b.ledger.id) && b.ledger.trusted(a.ledger.id));
}
async function rawClientTrial() {
  const suffix = randomBytes(4).toString('hex'),
    la = identity('QA Alice'),
    lb = identity('QA Bob'),
    lc = identity('QA Carol');
  const a = newClient(la),
    b = newClient(lb),
    c = newClient(lc);
  assert.throws(
    () => new CoordinationClient('http://127.0.0.1:8000', la),
    'production constructor must disallow plaintext loopback'
  );
  if (local)
    assert.throws(
      () => new CoordinationClient('http://192.0.2.1:9000', la, { allowLocal: true }),
      'local opt-in must not enable remote HTTP'
    );
  const profiles = [
    { name: 'QA Alice', username: 'qa.alice.' + suffix },
    { name: 'QA Bob', username: 'qa.bob.' + suffix },
    { name: 'QA Carol', username: 'qa.carol.' + suffix },
  ];
  await Promise.all(
    [a, b, c].map((p, i) =>
      p.publish(profiles[i], { v: 1, id: p.ledger.id, direct: ['10.0.0.1:12345'], relay: null })
    )
  );
  assert.ok([a, b, c].every((p) => p.directoryReady));
  const bob = await a.resolve(friendCode(lb.id));
  assert.equal(bob.id, lb.id);
  assert.equal(bob.code.length, 12);
  assert.equal(bob.username, profiles[1].username);
  assert.deepEqual(bob.address.direct, []);
  assert.ok((await c.search('qa.bob.' + suffix)).some((p) => p.id === lb.id));
  assert.deepEqual((await a.hint(lb.id)).direct, []);
  pass(
    'Three production clients publish signed public profiles, find the expected identity by username, resolve 12-character codes and exclude direct private addresses.'
  );
  if (local) {
    const body = [
      domains.directory,
      lb.id,
      profiles[1].username,
      'Forged',
      bob.address,
      now(),
      now() + 60000,
    ];
    await post('/v1/publish', { body, signature: signature(lc, body) }, 401);
    assert.equal((await a.resolve(friendCode(lb.id))).name, profiles[1].name);
    const record = (await get('/v1/friend/' + friendCode(lb.id))).record;
    await b.unpublish();
    await assert.rejects(a.resolve(friendCode(lb.id)));
    await post('/v1/publish', record, 409);
    b.nextPublish = 0;
    await delay(10);
    await b.publish(profiles[1], null);
    assert.ok(b.directoryReady);
    pass(
      'The actual Worker rejects a forged directory signature and stale publication after a signed unpublish; a genuinely newer publication succeeds.'
    );
  }
  await Promise.all([a, b, c].map(connect));
  pass('All independent cryptographic peers establish authenticated encrypted-fallback WebSocket sessions.');
  const sentinel = 'qa-private-synthetic-' + randomUUID();
  const frame = await a.envelope(lb.id, randomId(), { type: 'data', packet: { message: sentinel } });
  assert.ok(!JSON.stringify(frame).includes(sentinel));
  await sodium.ready;
  const thirdKeys = await c.initializeKeys();
  assert.throws(() =>
    sodium.crypto_box_seal_open(Buffer.from(frame.cipher, 'base64url'), thirdKeys.public, thirdKeys.secret)
  );
  report.metrics.firstRelayRttMs = (
    await transfer(a, b, { kind: 'synthetic-message', message: sentinel })
  ).rttMs;
  await transfer(b, a, { kind: 'synthetic-reply', message: 'peer received the encrypted packet' });
  pass(
    'Bidirectional application payloads are decrypted only by their intended recipient, and peer-authenticated acknowledgments return on the real Worker path.'
  );
  if (local) {
    // Worker receipt is not enough: hold the legitimate peer ACK and send one from a different valid key.
    const actualBTransmit = b.transmit.bind(b),
      ackOut = [];
    b.transmit = async (...args) => {
      if (args[2]?.type === 'ack') {
        ackOut.push(args);
        return;
      }
      return actualBTransmit(...args);
    };
    const received = packetWait(b, (r) => r.payload?.kind === 'ack-proof'),
      pending = a.send(lb.id, { kind: 'ack-proof' });
    await received;
    await until('captured peer ACK', () => ackOut.length === 1);
    const mid = ackOut[0][2].mid;
    assert.ok(a.pending.has(mid));
    await c.transmit(la.id, randomId(), { type: 'ack', mid });
    await delay(200);
    assert.ok(a.pending.has(mid), 'Wrong peer discharged an authenticated delivery');
    b.transmit = actualBTransmit;
    await actualBTransmit(...ackOut[0]);
    assert.equal((await pending).path, 'https-relay');
    pass(
      'Worker route receipt and wrong-signer authenticated acknowledgment cannot discharge an in-flight packet; only the intended peer can acknowledge it.'
    );
    let copies = 0;
    const count = (r) => {
      if (r.payload?.kind === 'replay-check') copies++;
    };
    b.on('packet', count);
    const repeat = await a.envelope(lb.id, randomId(), { type: 'data', packet: { kind: 'replay-check' } });
    a.socket.send(JSON.stringify(repeat));
    await until('first decrypted replay probe', () => copies === 1);
    a.socket.send(JSON.stringify(repeat));
    await delay(250);
    assert.equal(copies, 1);
    b.off('packet', count);
    // Even a compromised relay could not readdress or modify a signed ciphertext.
    let tampered = 0;
    const rejected = (r) => {
      if (r.payload?.kind === 'tamper-check') tampered++;
    };
    c.on('packet', rejected);
    const addressed = await a.envelope(lb.id, randomId(), { type: 'data', packet: { kind: 'tamper-check' } });
    await c.receive(JSON.stringify({ ...addressed, from: la.id }));
    await delay(100);
    assert.equal(tampered, 0);
    c.off('packet', rejected);
    pass(
      'Duplicate valid frames arrive once at the recipient; readdressed signed ciphertext fails independent receiver verification.'
    );
    // Replay the exact authenticated socket URL. A valid session must not be displaced by reuse of its proof.
    const replayURL = new URL(c.socket.url),
      replayed = new WebSocket(replayURL);
    const outcome = await Promise.race([
      new Promise((res) => {
        replayed.addEventListener('open', () => res('open'), { once: true });
        replayed.addEventListener('error', () => res('rejected'), { once: true });
        replayed.addEventListener('close', () => res('rejected'), { once: true });
      }),
      delay(5000).then(() => 'timeout'),
    ]);
    assert.equal(outcome, 'rejected');
    assert.ok(c.ready);
    const wrong = await c.envelope(lb.id, randomId(), { type: 'data', packet: { kind: 'wrong-key' } });
    let wrongReceived = 0;
    const wrongCount = (r) => {
      if (r.payload?.kind === 'wrong-key') wrongReceived++;
    };
    b.on('packet', wrongCount);
    wrong.signature = signature(la, [domains.packet, lc.id, wrong.to, wrong.mid, wrong.cipher]);
    c.socket.send(JSON.stringify(wrong));
    await until('Worker rejects falsely signed packet', () => !c.ready);
    assert.equal(wrongReceived, 0);
    b.off('packet', wrongCount);
    pass(
      'The actual Worker rejects a reused WebSocket proof and closes a session attempting to route a packet signed by the wrong identity.'
    );
  }
  await befriend(a, b);
  const ownerStore = new RoomStore(':memory:', la),
    guestStore = new RoomStore(':memory:', lb),
    intruderStore = new RoomStore(':memory:', lc);
  [ownerStore, guestStore, intruderStore].forEach((s) => stores.add(s));
  const source = randomUUID(),
    id = roomId(la.id, source);
  ownerStore.publish({
    source,
    channel: 'qa-lobby',
    type: 'text',
    name: 'QA Lobby',
    title: 'QA sealed invitation',
    members: [
      [la.id, 63],
      [lb.id, 63],
    ],
  });
  const invitation = await createInvite(ownerStore, { id, recipient: lb.id });
  const code = await a.shortenInvite(lb.id, invitation.link, invitation.expires);
  const link = await b.resolveInvite(code);
  assert.equal(link, invitation.link);
  assert.equal(code.length, 12);
  await assert.rejects(c.resolveInvite(code));
  await assert.rejects(importInvite(intruderStore, link));
  assert.equal(await importInvite(guestStore, link), id);
  assert.equal(guestStore.rows.size, 1);
  pass(
    'An actual owner-signed sealed room grant is shortened and recovered by its intended recipient; an unrelated identity cannot fetch or import it.'
  );
  if (local) {
    b.close();
    await delay(250);
    const discarded = { kind: 'went-offline', nonce: randomUUID() };
    await assert.rejects(a.send(lb.id, discarded));
    const resumed = newClient(lb);
    let offlineDeliveries = 0;
    resumed.on('packet', (row) => {
      if (row.payload?.kind === 'went-offline') offlineDeliveries++;
    });
    await connect(resumed);
    await delay(100);
    assert.equal(offlineDeliveries, 0);
    await transfer(a, resumed, { kind: 'reconnected', nonce: randomUUID() });
    pass(
      'Offline peer sends fail, the Worker does not persist packets, and the same authenticated identity reconnects and receives a fresh message.'
    );
  }
  // In live-positive tests remove all public synthetic profile rows after testing.
  for (const p of [a, b, c]) {
    const cleanup = p.closed ? newClient(p.ledger) : p;
    await cleanup.unpublish();
  }
}
async function networkTrial() {
  temporary = await mkdtemp(join(tmpdir(), 'turkcord-coordination-qa-'));
  const options = {
    coordinationUrl: base,
    allowLocalCoordination: local,
    forceHttpsRelay: true,
    relayMode: 'disabled',
    mdns: false,
    discovery: false,
  };
  const protection = { protect: Buffer.from, unprotect: Buffer.from };
  const tag = randomBytes(4).toString('hex');
  function create(name) {
    const n = new PeerNetwork(
      join(temporary, name),
      { name: 'QA ' + name, username: 'qa.' + name + '.' + tag },
      protection,
      options
    );
    networks.add(n);
    return n;
  }
  async function stop(n) {
    const transport = n.transport;
    n.close();
    if (transport) await transport.close();
    networks.delete(n);
  }
  const a = create('owner'),
    b = create('guest'),
    c = create('holder');
  const waitNet = async (n) =>
    until(
      'directory and encrypted fallback ready',
      () => {
        const s = n.status();
        return s.coordination.directoryReady && s.coordination.relay === 'ready' && s;
      },
      30000
    );
  const [x, y, z] = await Promise.all([a, b, c].map(waitNet));
  assert.match(y.code, /^TC-[0-9A-HJKMNP-TV-Z]{6}-[0-9A-HJKMNP-TV-Z]{6}$/);
  const found = await a.command('searchPeers', 'qa.guest.' + tag);
  assert.ok(found.some((p) => p.id === y.id && p.code === y.code));
  const begin = performance.now();
  async function friend(left, right, ls, rs) {
    await left.command('request', rs.code);
    await until('signed incoming relationship', () => right.contact(ls.id)?.state === 'incoming');
    await right.command('accept', ls.id);
    await until(
      'bilateral accepted relationship',
      () => left.contact(rs.id)?.state === 'friend' && right.contact(ls.id)?.state === 'friend'
    );
  }
  await friend(a, b, x, y);
  await friend(a, c, x, z);
  await friend(b, c, y, z);
  report.metrics.threeFriendshipMs = Math.round(performance.now() - begin);
  assert.equal(a.status().contacts.find((p) => p.id === y.id).route.path, 'https-relay');
  pass(
    'Three production PeerNetwork nodes discover and accept compact TC codes while forced to use the encrypted Worker fallback for signed friend traffic.'
  );
  const dm = directScope(x.id, y.id),
    write = (n, scope, text) => n.journal('write', [scope, 'create', null, { text }], n.scopeInfo(scope));
  const read = (n, scope, id) => n.journal('message', [scope, id], n.scopeInfo(scope));
  const sent = performance.now(),
    message = write(a, dm, 'synthetic fallback direct message');
  const incoming = await until('remote signed journal DM', () => read(b, dm, message));
  assert.equal(incoming.text, 'synthetic fallback direct message');
  await until('signed journal receipt', () => read(a, dm, message)?.delivered === true);
  report.metrics.dmAndReceiptMs = Math.round(performance.now() - sent);
  pass(
    'A real signed journal message replicates through HTTP/WebSocket fallback and its signed delivery receipt reaches the sender.'
  );
  // Publish a real room policy, hand an offline-capable short invitation to the guest, and share history.
  const source = randomUUID(),
    id = roomId(x.id, source);
  await a.command('publishRoom', {
    source,
    channel: 'text',
    type: 'text',
    title: 'QA Fallback Room',
    name: 'QA Text',
    members: [
      [x.id, 63],
      [y.id, 63],
      [z.id, 63],
    ],
  });
  const owner = a.status().rooms.find((r) => r.id === id);
  const before = write(a, owner.local, 'signed pre-invite room message');
  const invite = await a.command('roomInvite', { id, recipient: y.id, page: 0 });
  assert.match(invite.shortLink, /^TS-[0-9A-HJKMNP-TV-Z]{6}-[0-9A-HJKMNP-TV-Z]{6}$/);
  await assert.rejects(c.command('joinRoom', invite.shortLink));
  await b.command('joinRoom', invite.shortLink);
  const guest = await until('guest joined short invitation', () =>
    b.status().rooms.find((r) => r.id === id && r.accepted)
  );
  const held = await until('third member receives room policy', () =>
    c.status().rooms.find((r) => r.id === id)
  );
  await c.command('joinRoom', held.id);
  await until('guest history via fallback', () => read(b, guest.local, before));
  const ownerBack = write(b, guest.local, 'guest reply via fallback');
  await until('owner receives room reply', () => read(a, owner.local, ownerBack));
  pass(
    'The real PeerNetwork creates and redeems a TS short grant, enforces its target, and synchronizes signed channel history through fallback.'
  );
  // Shut down the room owner's network manager; remaining members retain room policies/history.
  await a.coordination?.unpublish();
  await stop(a);
  const onward = write(b, guest.local, 'owner stopped but peers continue');
  await until('remaining member receives room message while owner closed', () => read(c, held.local, onward));
  pass(
    'The original room owner stops; two authorized remaining peers continue exchanging signed room messages over fallback.'
  );
  // A stopped guest must recover the missing DM from its sender after reconnect. Worker storage has no chat logs.
  const bc = directScope(y.id, z.id);
  await stop(b);
  const missing = write(c, bc, 'message committed while guest offline');
  await delay(400);
  const restarted = create('guest');
  const same = await waitNet(restarted);
  assert.equal(same.id, y.id);
  const restored = await until('offline catch-up after restart', () => read(restarted, bc, missing), 35000);
  assert.equal(restored.text, 'message committed while guest offline');
  await until('offline DM acknowledgment', () => read(c, bc, missing)?.delivered === true, 30000);
  pass(
    'An offline peer restarts from its existing local SQLite identity and automatically catches up from the remaining peer, with a signed acknowledgment.'
  );
  for (const n of [...networks]) await n.coordination?.unpublish();
}
try {
  base = await worker();
  assert.ok((await get('/v1/health')).ok);
  await rawClientTrial();
  if (opt.network) await networkTrial();
  report.result = 'pass';
} catch (error) {
  report.result = 'failed';
  report.failure = error.message;
  process.exitCode = 1;
} finally {
  for (const n of networks) {
    if (!local) await n.coordination?.unpublish().catch(() => {});
    const t = n.transport;
    n.close();
    if (t) await t.close().catch(() => {});
  }
  if (!local) {
    for (const ledger of ledgers) {
      const cleanup = new CoordinationClient(base, ledger);
      await cleanup.unpublish().catch(() => {});
      cleanup.close();
    }
  }
  for (const p of clients) p.close();
  for (const s of stores) s.close();
  for (const l of ledgers) l.close();
  if (mf) await mf.dispose();
  if (temporary) {
    const target = resolve(temporary),
      parent = resolve(tmpdir());
    if (dirname(target) === parent && target.startsWith(join(parent, 'turkcord-coordination-qa-'))) {
      await delay(150);
      await rm(target, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
  if (opt.output) await writeFile(resolve(opt.output), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
