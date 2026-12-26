import test from 'node:test';
import assert from 'node:assert/strict';
import {
  messageAddress,
  parseMessageAddress,
  serverAlertsEnabled,
  messageTime,
  muted,
  muteExpiry,
  forwardText,
  forwardedContent,
  notificationMention,
} from '../app/chat-interactions.js';

test('local message links round-trip direct and channel routes', () => {
  assert.deepEqual(parseMessageAddress(messageAddress('dm/private-group', 'post.1')), {
    scope: 'dm/private-group',
    route: { type: 'home', conversationId: 'private-group', messageId: 'post.1' },
  });
  assert.deepEqual(parseMessageAddress(messageAddress('server/my-space/room', 'p:1')), {
    scope: 'server/my-space/room',
    route: { type: 'server', serverId: 'my-space', channelId: 'room', messageId: 'p:1' },
  });
  for (const text of [
    'https://example.test/',
    'turkcord://message/dm//1',
    'turkcord://message/dm/a/%2Fb',
    'turkcord://message/dm/a/%',
    'turkcord://message/server/a/b',
    'turkcord://message/dm/a/b/c',
  ])
    assert.equal(parseMessageAddress(text), undefined);
});
test('mentions-only, silence and per-channel muting govern server alerts', () => {
  assert.ok(serverAlertsEnabled(undefined, 'x', false));
  const options = { notifications: 'Yalnızca @bahsetmeler' };
  assert.equal(serverAlertsEnabled(options, 'x', false), false);
  assert.ok(serverAlertsEnabled(options, 'x', true));
  assert.equal(serverAlertsEnabled({ ...options, muted: true }, 'x', true), false);
  assert.equal(serverAlertsEnabled({ mutedChannels: { x: true } }, 'x', false), false);
  assert.ok(serverAlertsEnabled({ mutedChannels: { x: true } }, 'y', false));
  assert.equal(serverAlertsEnabled({ notifications: 'Hiçbiri' }, 'x', true), false);
});
test('chat timestamps use the selected clock format', () => {
  const time = new Date(2026, 1, 1, 21, 5);
  assert.match(messageTime(time, '24'), /21:05/);
  assert.match(messageTime(time, '12'), /09:05/);
});
test('duration muting expires and channel overrides take precedence over server notification mode', () => {
  const now = 1000,
    until = muteExpiry('15', now);
  assert.equal(until, 901000);
  assert.equal(muteExpiry('always', now), true);
  assert.ok(muted(until, now));
  assert.equal(muted(until, until), false);
  assert.throws(() => muteExpiry('0', now));
  const room = {
    notifications: 'Hiçbiri',
    notificationOverrides: { x: 'Tüm Mesajlar', y: 'Yalnızca @bahsetmeler' },
    mutedChannels: { x: until },
  };
  assert.equal(serverAlertsEnabled(room, 'x', true, now), false);
  assert.equal(serverAlertsEnabled(room, 'x', false, until), true);
  assert.equal(serverAlertsEnabled(room, 'y', false, until), false);
  assert.equal(serverAlertsEnabled(room, 'y', true, until), true);
  assert.equal(serverAlertsEnabled(room, 'z', true, until), false);
});
test('forwarding copies content and optional note using the existing signed text format', () => {
  const source = 'Hello ||spoiler||';
  const message = forwardText(source, 'See this');
  assert.equal(forwardedContent(message), 'See this\n\n' + source);
  assert.equal(forwardedContent(forwardText(message)), 'See this\n\n' + source);
  assert.equal(forwardedContent(forwardText('').trim()), '');
  assert.equal(forwardedContent('Ordinary message'), null);
});
test('notification mentions require a whole handle and respect server broadcast suppression', () => {
  assert.ok(notificationMention('Selam @cem', 'Cem', {}));
  assert.equal(notificationMention('Selam @cems', 'cem', {}), false);
  assert.ok(notificationMention('@everyone toplantı', 'cem', {}));
  assert.equal(
    notificationMention('@here toplantı', 'cem', { notificationOptions: { suppressEveryone: true } }),
    false
  );
  assert.equal(notificationMention('@everyone', 'cem', null), false);
});
