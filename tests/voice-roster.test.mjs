import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { VoiceRoster, voiceState } from '../app/voice-roster.mjs';
const scope = 'server/example/voice',
  other = 'server/example/other';
const peer = 'a'.repeat(64),
  now = 1000000;
const pulse = (session, started, sequence, presence = {}, stageSpeaker = false) => ({
  session,
  started,
  sequence,
  presence,
  stageSpeaker,
});

test('authenticated heartbeat becomes a scoped participant before any media state exists', () => {
  const roster = new VoiceRoster(),
    session = randomUUID();
  assert.deepEqual(roster.list(scope), []);
  assert.equal(roster.heartbeat(peer, scope, pulse(session, now, 1), { now, revision: 1 }).changed, true);
  assert.equal(roster.list(scope)[0].session, session);
  assert.equal(roster.list(other).length, 0);
  assert.equal(
    roster.heartbeat(peer, scope, pulse(session, now, 2), { now: now + 1, revision: 1 }).changed,
    false
  );
  assert.equal(
    roster.heartbeat(
      peer,
      scope,
      pulse(session, now, 3, { muted: true, deaf: true, camera: true, screen: true }, true),
      { now: now + 2, revision: 1 }
    ).changed,
    true
  );
  assert.deepEqual(roster.list(scope)[0].state, { muted: true, deaf: true, camera: true, screen: true });
  assert.equal(roster.list(scope)[0].speaker, true);
  assert.equal(
    roster.heartbeat(peer, scope, pulse(session, now, 2), { now: now + 3, revision: 1 }).accepted,
    false
  );
  assert.equal(roster.list(scope)[0].state.muted, true);
});

test('leaving and switching rooms cannot be undone by stale duplicate heartbeats', () => {
  const roster = new VoiceRoster(),
    old = randomUUID(),
    next = randomUUID(),
    third = randomUUID();
  roster.heartbeat(peer, scope, pulse(old, now, 1), { now });
  assert.equal(roster.heartbeat(peer, other, pulse(next, now + 1, 1), { now: now + 1 }).previousScope, scope);
  assert.equal(roster.list(scope).length, 0);
  assert.equal(roster.list(other).length, 1);
  assert.equal(roster.heartbeat(peer, scope, pulse(old, now, 2), { now: now + 2 }).accepted, false);
  assert.equal(roster.leave(peer, scope, old, now + 3), false);
  assert.equal(roster.list(other).length, 1);
  assert.equal(roster.leave(peer, other, next, now + 4), true);
  assert.equal(roster.heartbeat(peer, other, pulse(next, now + 1, 3), { now: now + 5 }).accepted, false);
  assert.equal(roster.list(other).length, 0);
  assert.equal(roster.heartbeat(peer, scope, pulse(third, now + 6, 1), { now: now + 6 }).accepted, true);
  assert.equal(roster.list(scope).length, 1);
});

test('expiry and authorization pruning remove stale entries but allow a fresh reconnect', () => {
  const roster = new VoiceRoster(),
    session = randomUUID();
  roster.heartbeat(peer, scope, pulse(session, now, 8), { now, revision: 1 });
  assert.equal(
    roster.prune((entry, t) => t - entry.last < 22000, now + 21999),
    false
  );
  assert.equal(
    roster.prune((entry, t) => t - entry.last < 22000, now + 22000),
    true
  );
  assert.equal(roster.list(scope).length, 0);
  assert.equal(
    roster.heartbeat(peer, scope, pulse(session, now, 8), { now: now + 22001, revision: 1 }).accepted,
    false
  );
  assert.equal(
    roster.heartbeat(peer, scope, pulse(session, now, 9), { now: now + 22002, revision: 1 }).accepted,
    true
  );
  assert.equal(
    roster.prune(() => false, now + 22003),
    true
  );
  assert.equal(roster.list(scope).length, 0);
  assert.equal(
    roster.heartbeat(peer, scope, pulse(session, now, 10), { now: now + 22004, revision: 2 }).accepted,
    true
  );
  assert.equal(roster.list(scope)[0].revision, 2);
});

test('malformed state is bounded and legacy authenticated sessions remain representable', () => {
  const roster = new VoiceRoster(1),
    session = randomUUID();
  assert.equal(roster.heartbeat(peer, scope, { session: 'invalid' }, { now }).accepted, false);
  assert.equal(roster.heartbeat(peer, scope, { session, sequence: 1 }, { now }).accepted, false);
  assert.equal(
    roster.heartbeat(peer, scope, { session, presence: { muted: 'true', camera: 1, deaf: true } }, { now })
      .accepted,
    true
  );
  assert.deepEqual(roster.list(scope)[0].state, voiceState({ deaf: true }));
  assert.equal(roster.heartbeat('b'.repeat(64), scope, { session: randomUUID() }, { now }).accepted, false);
  roster.clear();
  assert.deepEqual(roster.list(scope), []);
});
