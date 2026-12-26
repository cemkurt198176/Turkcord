import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getPreferences,
  savePreferences,
  allowFriendRequest,
  incomingRoute,
  validAccountField,
  maskContact,
} from '../app/settings-store.js';
import { searchSettings, resolveSection, categories } from '../app/settings-nav.js';

function storage() {
  const data = new Map();
  return { getItem: (k) => data.get(k), setItem: (k, v) => data.set(k, v) };
}
test('Preferences survive separate reads and independent patches', () => {
  const s = storage();
  savePreferences({ theme: 'midnight' }, s);
  savePreferences({ zoom: 110 }, s);
  assert.equal(getPreferences(s).theme, 'midnight');
  assert.equal(getPreferences(s).zoom, 110);
  assert.equal(getPreferences(s).saturation, 100);
});
test('Everyone expands friend permissions and narrowing them clears Everyone', () => {
  const s = storage();
  let prefs = savePreferences({ friendServer: false }, s);
  assert.equal(prefs.friendEveryone, false);
  assert.equal(allowFriendRequest({ sharedServer: true }, prefs), false);
  assert.equal(allowFriendRequest({ mutual: true }, prefs), true);
  prefs = savePreferences({ friendEveryone: true }, s);
  assert.equal(prefs.friendServer, true);
  assert.equal(prefs.friendMutual, true);
  assert.equal(allowFriendRequest({ blocked: true }, prefs), false);
});
test('DM routing honors requests, shared servers, existing friends and blocked peers', () => {
  const prefs = getPreferences(storage());
  for (const [sender, route] of [
    [{ friend: true }, 'inbox'],
    [{ sharedServer: true }, 'requests'],
    [{ sharedServer: true, mutual: true }, 'inbox'],
    [{}, 'blocked'],
    [{ friend: true, blocked: true }, 'blocked'],
  ])
    assert.equal(incomingRoute(sender, prefs), route);
  assert.equal(incomingRoute({ sharedServer: true }, { ...prefs, messageRequests: false }), 'inbox');
  assert.equal(incomingRoute({ sharedServer: true }, { ...prefs, directMessages: false }), 'blocked');
});
test('Settings search matches Turkish controls with diacritics omitted', () => {
  assert.equal(searchSettings('yerel parola')[0].id, 'security');
  assert.equal(searchSettings('mikrofon testi')[0].id, 'voice');
  assert.equal(
    searchSettings('Bildirimler').some((item) => item.id === 'badges'),
    true
  );
  assert.deepEqual(searchSettings(''), []);
});
test('All section IDs are unique and deep links select their owning page', () => {
  const seen = new Set();
  for (const [page, , , subs] of categories)
    for (const [id] of subs) {
      assert.equal(seen.has(id), false, id);
      seen.add(id);
      assert.deepEqual(resolveSection(id), { page, section: id });
    }
  assert.deepEqual(resolveSection('voice-video'), { page: 'media', section: 'voice' });
});
test('Contact edits reject malformed addresses and mask local values', () => {
  for (const [k, v, ok] of [
    ['username', 'sample.user', true],
    ['username', 'x..y', false],
    ['username', 'A', false],
    ['email', 'u@example.test', true],
    ['email', 'u@', false],
    ['phone', '+90 555 010 0042', true],
    ['phone', '123 abc', false],
  ])
    assert.equal(validAccountField(k, v), ok);
  assert.equal(maskContact('email', 'u@example.test'), '************@example.test');
  assert.equal(maskContact('phone', '+90 555 010 0042'), '*********0042');
});
