'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PeerNetwork } = require('../peer-network.cjs');

const self = 'a'.repeat(64),
  peer = 'b'.repeat(64),
  scope = 'dm/n1.test';
function fixture() {
  const network = Object.create(PeerNetwork.prototype),
    local = randomUUID(),
    remote = randomUUID(),
    round = randomUUID();
  const info = { scope, local: scope, peer };
  let generation = 'first',
    allowed = true;
  const opened = [],
    closed = [];
  Object.assign(network, {
    mediaCalls: new Map(),
    mediaRoundTombstones: new Map(),
    state: 'ready',
    closed: false,
    ledger: { id: self, generation: () => generation },
    scopeInfo: (value) => (value === scope ? info : null),
    member: (_, id) => allowed && [self, peer].includes(id),
    get: () => null,
    transport: {
      async openMediaBridge(id, r) {
        opened.push([id, r]);
        return { address: '127.0.0.1', port: 12345 };
      },
      async closeMediaBridge(id, r) {
        closed.push([id, r]);
      },
      async mediaBridgeStatus() {
        return { path: 'relay' };
      },
    },
  });
  const mark = (outbound, mode = true, r = round) =>
    network.noteMediaSignal(
      info,
      peer,
      {
        kind: 'offer',
        from: outbound ? local : remote,
        to: outbound ? remote : local,
        round: r,
        packet: { bridgeMode: mode, description: { type: outbound ? 'offer' : 'answer' } },
      },
      outbound
    );
  const pulse = () => {
    network.noteMediaSignal(info, peer, { kind: 'call', session: local }, true);
    network.noteMediaSignal(info, peer, { kind: 'call', session: remote }, false);
  };
  return {
    network,
    info,
    local,
    remote,
    round,
    opened,
    closed,
    mark,
    pulse,
    revoke: () => {
      allowed = false;
    },
    regenerate: () => {
      generation = 'second';
    },
  };
}
test('media bridge requires both authenticated call presences and marked offer/answer round', async () => {
  const f = fixture(),
    arg = { id: peer, scope, round: f.round };
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', arg));
  f.pulse();
  f.mark(true, false);
  f.mark(false, false);
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', arg));
  f.mark(true);
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', arg));
  f.network.noteMediaSignal(
    f.info,
    peer,
    {
      kind: 'offer',
      from: f.remote,
      to: f.local,
      round: f.round,
      packet: { bridgeMode: true, description: { type: 'offer' } },
    },
    false
  );
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', arg));
  f.mark(false);
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', { ...arg, id: 'c'.repeat(64) }));
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', { ...arg, round: randomUUID() }));
  assert.deepEqual(await f.network.mediaBridge('mediaBridgeOpen', arg), {
    address: '127.0.0.1',
    port: 12345,
  });
  assert.deepEqual(await f.network.mediaBridge('mediaBridgeOpen', arg), {
    address: '127.0.0.1',
    port: 12345,
  });
  assert.deepEqual(f.opened, [[peer, f.round]]);
  for (let i = 0; i < 8; i++) f.mark(true, true, randomUUID());
  assert.deepEqual(f.closed, []);
  assert.deepEqual(await f.network.mediaBridge('mediaBridgeStatus', arg), { path: 'relay' });
  f.network.noteMediaSignal(f.info, peer, { kind: 'call', leave: f.remote }, false);
  assert.deepEqual(f.closed, [[peer, f.round]]);
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', arg));
});
test('media bridge closes when membership or friendship generation changes', async () => {
  for (const revoke of ['revoke', 'regenerate']) {
    const f = fixture(),
      arg = { id: peer, scope, round: f.round };
    f.pulse();
    f.mark(true);
    f.mark(false);
    await f.network.mediaBridge('mediaBridgeOpen', arg);
    f[revoke]();
    f.network.pruneMediaCalls();
    assert.deepEqual(f.closed, [[peer, f.round]]);
    assert.equal(f.network.mediaCalls.size, 0);
    await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', arg));
  }
});
test('a live bridge follows the pair’s media rights across unrelated signed room revisions', async () => {
  const f = fixture(),
    arg = { id: peer, scope, round: f.round };
  const policy = {
    type: 'voice',
    rev: 1,
    members: [
      [self, 63],
      [peer, 63],
    ],
  };
  delete f.info.peer;
  f.info.row = { policy };
  f.network.participating = () => true;
  f.network.rights = (_, id) => policy.members.find(([member]) => member === id)?.[1] ?? null;
  f.pulse();
  f.mark(true);
  f.mark(false);
  await f.network.mediaBridge('mediaBridgeOpen', arg);
  policy.rev++;
  policy.members.push(['c'.repeat(64), 63]);
  f.network.pruneMediaCalls();
  f.pulse();
  assert.deepEqual(f.closed, []);
  assert.deepEqual(await f.network.mediaBridge('mediaBridgeStatus', arg), { path: 'relay' });
  policy.rev++;
  policy.members[1][1] &= ~32;
  f.network.pruneMediaCalls();
  assert.deepEqual(f.closed, [[peer, f.round]]);
  await assert.rejects(f.network.mediaBridge('mediaBridgeOpen', arg));
});
test('out-of-order voice heartbeats cannot close the current media bridge', async () => {
  const f = fixture(),
    arg = { id: peer, scope, round: f.round };
  f.network.noteMediaSignal(
    f.info,
    peer,
    { kind: 'call', session: f.local, started: 100, sequence: 2 },
    true
  );
  f.network.noteMediaSignal(
    f.info,
    peer,
    { kind: 'call', session: f.remote, started: 200, sequence: 2 },
    false
  );
  f.mark(true);
  f.mark(false);
  await f.network.mediaBridge('mediaBridgeOpen', arg);
  f.network.noteMediaSignal(
    f.info,
    peer,
    { kind: 'call', session: f.remote, started: 200, sequence: 1 },
    false
  );
  f.network.noteMediaSignal(
    f.info,
    peer,
    { kind: 'call', session: randomUUID(), started: 199, sequence: 10 },
    false
  );
  assert.deepEqual(f.closed, []);
  assert.deepEqual(await f.network.mediaBridge('mediaBridgeStatus', arg), { path: 'relay' });
  f.network.noteMediaSignal(
    f.info,
    peer,
    { kind: 'call', session: randomUUID(), started: 201, sequence: 1 },
    false
  );
  assert.deepEqual(f.closed, [[peer, f.round]]);
});
