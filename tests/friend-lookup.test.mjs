import test from 'node:test';
import assert from 'node:assert/strict';
import { exactUsernameMatch, normalizeFriendQuery } from '../app/friend-lookup.mjs';

test('username normalization uses the same ASCII lowercase handle rules as profiles', () => {
  assert.equal(normalizeFriendQuery(' @Ibrahim.Test '), 'ibrahim.test');
  assert.equal(normalizeFriendQuery('@CEM'), 'cem');
});

test('exact username chooses a single identity, never an abbreviated or ambiguous match', () => {
  const person = { id: 'one', username: 'cem' },
    partial = { id: 'two', username: 'cem.test' };
  assert.deepEqual(exactUsernameMatch('@CEM', [partial, person]), person);
  assert.equal(exactUsernameMatch('ce', [person, partial]), null);
  assert.equal(exactUsernameMatch('cem', [person, { id: 'three', username: 'cem' }]), null);
  assert.equal(exactUsernameMatch('Cem Kurt', [{ id: 'one', username: 'cem.kurt', name: 'Cem Kurt' }]), null);
});
