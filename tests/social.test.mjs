import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalSocialService } from '../app/social-service.mjs';
import { savePreferences } from '../app/settings-store.js';

import { createLegacyFixture } from './fixtures/old-social.mjs';
import { socialKey } from '../app/legacy-social.mjs';

function setup(withPeers = true) {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  if (withPeers)
    data.set(socialKey, JSON.stringify({ ...createLegacyFixture(), version: 2, addressRequests: {} }));
  const api = new LocalSocialService(storage);
  return { api, storage, reopen: () => new LocalSocialService(storage) };
}
test('an empty profile stays empty and queues only a cancellable offline address intent', () => {
  const { api, reopen } = setup(false);
  for (const name of ['x', '@bad', 'me', 'constructor', '__proto__', 'bad..name'])
    assert.throws(() => api.request(name));
  assert.deepEqual(api.read().conversations, []);
  assert.deepEqual(api.read().serverInfo, {});
  api.request('  Hazel_1  ', 'Yerel deneme');
  assert.equal(reopen().read().addressRequests.hazel_1.note, 'Yerel deneme');
  assert.deepEqual(api.read().people, {});
  assert.deepEqual(api.read().relations, {});
  assert.deepEqual(api.read().messages, {});
  assert.throws(() => api.request('hazel_1'));
  assert.throws(() => api.conversation(['hazel_1']));
  assert.throws(() => api.receive({ id: 'false-accept', type: 'friend.accept', person: 'hazel_1' }));
  api.cancelAddress('hazel_1');
  assert.deepEqual(reopen().read().addressRequests, {});
  assert.throws(() => api.send('server/absent/genel', { text: 'phantom' }));
});

test('one-time migration removes the shipped roster, joined rooms, seeded chat and unread badges', () => {
  const { api, storage, reopen } = setup(false);
  storage.setItem(socialKey, JSON.stringify(createLegacyFixture()));
  storage.setItem(
    'signalhouse.v1.servers',
    JSON.stringify([
      { id: 'atlas', name: 'Atlas Kulübü' },
      { id: 'cove', name: 'Sessiz Koy' },
    ])
  );
  storage.setItem('signalhouse.v1.guildUnread', '{"atlas":3}');
  const s = api.read();
  for (const key of ['people', 'relations', 'serverInfo', 'messages', 'drafts', 'addressRequests'])
    assert.deepEqual(s[key], {});
  assert.deepEqual(s.conversations, []);
  assert.deepEqual(JSON.parse(storage.getItem('signalhouse.v1.servers')), []);
  assert.deepEqual(JSON.parse(storage.getItem('signalhouse.v1.guildUnread')), {});
  assert.deepEqual(reopen().read(), s);
});

test('mixed legacy migration preserves user-authored messages, drafts, attachments and new spaces', () => {
  const { api, storage } = setup(false),
    old = createLegacyFixture();
  old.messages['dm/dm-defne'].push({
    id: 'actual',
    author: 'me',
    at: 10,
    text: 'Keep',
    attachment: { key: 'binary' },
  });
  old.drafts['dm/dm-mira'] = 'draft';
  old.messages['server/atlas/genel'].push({ id: 'actual-room', author: 'me', at: 15, text: 'Room' });
  old.serverInfo.personal = {
    members: [],
    channels: [{ id: 'one', type: 'text', name: 'one' }],
    roles: [],
    assignments: {},
  };
  old.people.hazel = { id: 'hazel', name: 'hazel', color: '#7887aa', bio: '', status: 'offline' };
  old.relations.hazel = 'outgoing';
  old.requestNotes = { hazel: 'note' };
  storage.setItem(socialKey, JSON.stringify(old));
  storage.setItem('signalhouse.v1.servers', JSON.stringify([{ id: 'personal', name: 'Personal' }]));
  const s = api.read();
  assert.deepEqual(Object.keys(s.serverInfo).sort(), ['atlas', 'personal']);
  assert.deepEqual(s.serverInfo.atlas.members, []);
  assert.deepEqual(
    s.serverInfo.atlas.channels.map((c) => c.id),
    ['genel']
  );
  const rooms = JSON.parse(storage.getItem('signalhouse.v1.servers'));
  assert.equal(rooms[0].name, 'Personal');
  assert.equal(rooms[1].name, 'Kurtarılan yerel alan');
  assert.equal(s.messages['dm/dm-defne'][0].attachment.key, 'binary');
  assert.equal(s.messages['server/atlas/genel'][0].text, 'Room');
  assert.equal(s.drafts['dm/dm-mira'], 'draft');
  assert.equal(s.addressRequests.hazel.note, 'note');
  assert.ok(s.conversations.every((c) => c.archived && !c.people.length));
  assert.throws(() => api.send('dm/dm-mira', { text: 'no recipient' }));
});

test('blocked peers cannot receive a DM and a direct conversation is reused', () => {
  const { api } = setup(),
    dm = api.conversation(['mira']);
  assert.equal(api.conversation(['mira', 'mira']), dm);
  api.relation('mira', 'blocked');
  assert.throws(() => api.conversation(['mira']));
  assert.throws(() => api.send('dm/' + dm, { text: 'test' }));
  assert.equal(
    api.receive({ id: 'm1', type: 'message.created', person: 'mira', text: 'engellenmeli' }),
    'blocked'
  );
});
test('incoming simulated events follow direct-message privacy, request inbox and accepted exception', () => {
  const { api, storage, reopen } = setup();
  savePreferences({ directMessages: false }, storage);
  const event = { id: '1', type: 'message.created', person: 'toprak', text: 'Katılalım mı?' };
  assert.equal(api.receive(event), 'blocked');
  savePreferences({ directMessages: true, messageRequests: true }, storage);
  assert.equal(api.receive({ ...event, id: '2' }), 'requests');
  assert.equal(api.read().messageRequests[0].text, event.text);
  api.resolveRequest('toprak', true);
  assert.equal(api.receive({ ...event, id: '3' }), 'inbox');
  const key = 'dm/' + api.conversation(['toprak']);
  assert.equal(reopen().read().messages[key].length, 2);
});
test('incoming friend requests consult shared-server permission at event time', () => {
  const { api, storage } = setup();
  savePreferences({ friendEveryone: false, friendServer: false, friendMutual: false }, storage);
  const event = { id: 'f1', type: 'friend.request', person: 'toprak' };
  assert.equal(api.receive(event), 'ignored');
  savePreferences({ friendServer: true }, storage);
  assert.equal(api.receive({ ...event, id: 'f2' }), 'pending');
  assert.equal(api.read().relations.toprak, 'incoming');
});
test('group conversation and message actions survive reload and preserve other authors', () => {
  const { api, reopen } = setup(),
    key = 'dm/' + api.conversation(['mira', 'defne'], 'Grup');
  api.change((s) => {
    s.drafts[key] = 'taslak';
  });
  const id = api.send(key, { text: 'merhaba' });
  api.messageAction(key, id, 'edit', 'Merhaba!');
  api.messageAction(key, id, 'pin');
  api.messageAction(key, id, 'react', '✨');
  api.messageAction(key, id, 'react', '✨');
  const m = reopen().read().messages[key][0];
  assert.equal(m.text, 'Merhaba!');
  assert.equal(m.pinned, true);
  assert.deepEqual(m.reactions, {});
  assert.equal(reopen().read().drafts[key], undefined);
  api.messageAction('server/studio/genel', 'seed-1', 'delete');
  assert.ok(api.read().messages['server/studio/genel'].some((m) => m.id === 'seed-1'));
  api.messageAction(key, id, 'delete');
  assert.equal(api.read().messages[key].length, 0);
});
test('a forward into another conversation keeps its unsent draft and still enforces the destination', () => {
  const { api, reopen } = setup(),
    key = 'dm/' + api.conversation(['mira']);
  api.change((s) => {
    s.drafts[key] = 'unsubmitted draft';
  });
  const id = api.send(key, { text: '↪ İletildi\nA copied message' }, { preserveDraft: true });
  assert.equal(reopen().read().drafts[key], 'unsubmitted draft');
  assert.equal(api.message(key, id).text, '↪ İletildi\nA copied message');
  api.change((s) => {
    s.conversations.find((c) => 'dm/' + c.id === key).archived = true;
  });
  assert.throws(() => api.send(key, { text: '↪ İletildi\nInvalid destination' }, { preserveDraft: true }));
});
test('new server channels include voice, forum posts and threads and keep messages isolated', () => {
  const { api, reopen } = setup();
  api.server('custom');
  const forum = api.channel('custom', 'Tasarımlar', 'forum'),
    post = api.channel('custom', 'Renk panosu', 'thread', forum);
  api.send('server/custom/' + post, { text: 'İlk fikir' });
  api.send('server/custom/' + post, { text: '', animation: 'orbit' });
  api.send('server/custom/' + post, { text: '', sticker: 'moon' });
  assert.equal(reopen().read().messages['server/custom/' + post].length, 3);
  assert.equal(api.read().serverInfo.custom.channels.find((c) => c.id === post).parent, forum);
  assert.throws(() => api.send('server/custom/' + post, { text: ' ' }));
});
test('inbound server posts respect timeout, assigned role overrides and channel policy', () => {
  const { api } = setup(),
    base = {
      type: 'channel.message',
      person: 'mira',
      serverId: 'studio',
      channelId: 'genel',
      text: 'Merhaba',
    };
  assert.equal(api.receive({ ...base, id: 'c1' }), 'posted');
  api.change((s) => {
    s.serverInfo.studio.channels[0].readOnly = true;
  });
  assert.equal(api.receive({ ...base, id: 'c2' }), 'blocked');
  api.change((s) => {
    const room = s.serverInfo.studio;
    room.roles.push({ id: 'host', name: 'Sunucu' });
    room.assignments.mira = 'host';
    room.channels[0].speakerRoles = ['host'];
  });
  assert.equal(api.receive({ ...base, id: 'c3' }), 'posted');
  api.change((s) => {
    s.serverInfo.studio.timeouts = { mira: Date.now() + 10000 };
  });
  assert.equal(api.receive({ ...base, id: 'c4' }), 'blocked');
});
test('the bootstrap hook shares the same social and asynchronous attachment providers across consumers', async () => {
  const { installSocialProviders, getSocialService, saveAttachment, loadAttachment, removeAttachment } =
    await import('../app/social-service.mjs');
  const { api } = setup(),
    sample = new Blob(['fixture'], { type: 'text/plain' }),
    files = new Map();
  const attachments = {
    async save(file) {
      files.set('one', file);
      return { key: 'one', name: 'test.txt', type: file.type, size: file.size };
    },
    async load(key) {
      return files.get(key);
    },
    async remove(key) {
      files.delete(key);
    },
  };
  installSocialProviders({ social: api, attachments });
  assert.equal(getSocialService(), api);
  const handle = await saveAttachment(sample);
  assert.equal(await (await loadAttachment(handle.key)).text(), 'fixture');
  await removeAttachment(handle.key);
  assert.equal(await loadAttachment(handle.key), undefined);
  assert.throws(() => installSocialProviders({ social: {}, attachments }), TypeError);
  assert.equal(getSocialService(), api);
});
test('channel cooldown and AutoMod apply to inbound mock posts without removing earlier messages', () => {
  const { api } = setup(),
    base = { type: 'channel.message', person: 'mira', serverId: 'studio', channelId: 'genel' };
  api.change((s) => {
    const r = s.serverInfo.studio;
    r.autoMod = { enabled: true, words: ['spoiler'] };
    r.channels[0].slowMode = 60;
  });
  assert.equal(api.receive({ ...base, id: 'a', text: 'Merhaba' }), 'posted');
  assert.equal(api.receive({ ...base, id: 'b', text: 'Bir kez daha' }), 'blocked');
  assert.equal(api.receive({ ...base, id: 'c', person: 'defne', text: 'SPOILER burada' }), 'blocked');
  assert.equal(api.read().messages['server/studio/genel'].at(-1).text, 'Merhaba');
});
test('binary references cover both message history and server asset collections', async () => {
  const { attachmentInUse } = await import('../app/social-service.mjs');
  const { api } = setup(),
    s = api.read();
  s.serverInfo.studio.assets = { emoji: [{ id: 'one', name: 'selam', attachment: { key: 'binary' } }] };
  assert.ok(attachmentInUse(s, 'binary'));
  s.messages['server/studio/genel'].push({ id: 'm', attachment: { key: 'binary' } });
  s.serverInfo.studio.assets.emoji = [];
  assert.ok(attachmentInUse(s, 'binary'));
  s.messages['server/studio/genel'].pop();
  assert.equal(attachmentInUse(s, 'binary'), false);
});

test('authenticated dispatch binds a handle to its peer and both parties use the same direct scope', () => {
  const a = setup(false),
    b = setup(false),
    owner = crypto.randomUUID(),
    visitor = crypto.randomUUID();
  a.storage.setItem('signalhouse.v1.profile', JSON.stringify({ peerId: owner }));
  b.storage.setItem('signalhouse.v1.profile', JSON.stringify({ peerId: visitor }));
  a.api.request('visitor', 'Merhaba');
  assert.throws(() => a.api.confirmDispatched('visitor', visitor));
  a.api.recordPeer({ peerId: visitor, username: 'visitor', name: 'Visitor' });
  b.api.recordPeer({ peerId: owner, username: 'owner', name: 'Owner' });
  a.api.confirmDispatched('visitor', visitor);
  assert.equal(a.api.read().relations[visitor], 'outgoing');
  assert.throws(() => a.api.relation(visitor, 'friend'));
  const e = { id: 'ack-1', person: visitor, type: 'friend.accept' };
  assert.equal(a.api.receive(e), 'friend');
  assert.equal(a.api.receive(e), 'duplicate');
  const cid = a.api.conversation([visitor]);
  assert.equal(b.api.conversation([owner]), cid);
  assert.equal(a.api.read().messages['dm/' + cid][0].text, 'Merhaba');
  assert.deepEqual(a.api.read().addressRequests, {});
});

test('queued invitations need authenticated grants, honor read-only channels and reject stale grants after revocation', () => {
  const { api, storage } = setup(false);
  const own = crypto.randomUUID(),
    owner = crypto.randomUUID();
  storage.setItem('signalhouse.v1.profile', JSON.stringify({ peerId: own }));
  const space = { id: crypto.randomUUID(), owner, name: 'Granted space' };
  const grant = {
    revision: 1,
    code: 'actual-invite',
    space,
    channels: [{ id: 'genel', type: 'text', name: 'genel', canSend: false }],
  };
  assert.throws(() => api.applyMembershipGrant(grant));
  api.queueJoin(grant.code);
  assert.throws(() => api.queueJoin(grant.code));
  assert.deepEqual(api.read().serverInfo, {});
  api.applyMembershipGrant(grant);
  assert.deepEqual(api.read().joinRequests, {});
  const scope = 'server/' + space.id + '/genel';
  assert.throws(() => api.send(scope, { text: 'restricted' }));
  api.applyMembershipGrant({
    ...grant,
    revision: 2,
    channels: grant.channels.map((ch) => ({ ...ch, canSend: true })),
  });
  api.send(scope, { text: 'my history' });
  api.revokeMembershipGrant(space.id, 3);
  assert.equal(api.read().serverInfo[space.id], undefined);
  api.applyMembershipGrant(grant);
  assert.equal(api.read().serverInfo[space.id], undefined);
  assert.throws(() => api.send(scope, { text: 'revoked' }));
  api.queueJoin(grant.code);
  api.applyMembershipGrant({ ...grant, revision: 4 });
  assert.equal(api.page(scope).rows[0].text, 'my history');
});

test('a shared group receives identical thread IDs and a newer removal prevents sending', () => {
  const { api, storage } = setup(false),
    own = crypto.randomUUID(),
    other = crypto.randomUUID(),
    group = crypto.randomUUID();
  storage.setItem('signalhouse.v1.profile', JSON.stringify({ peerId: own }));
  const event = { id: group, name: 'Friends', members: [own, other], revision: 1 };
  assert.throws(() => api.applyGroupGrant(event));
  api.recordPeer({ peerId: other, name: 'Person', username: 'person' });
  assert.equal(api.applyGroupGrant(event), group);
  api.send('dm/' + group, { text: 'group chat' });
  assert.notEqual(api.conversation([other]), group);
  api.applyGroupGrant({ ...event, revision: 2, members: [other] });
  api.applyGroupGrant(event);
  assert.throws(() => api.send('dm/' + group, { text: 'archived' }));
  assert.equal(api.page('dm/' + group).rows[0].text, 'group chat');
});

test('paged messages preserve ordering with tied timestamps and exclusive cursors', () => {
  const { api } = setup(false);
  api.server('room');
  const key = 'server/room/genel';
  api.change((s) => {
    s.messages[key] = ['c', 'a', 'b', 'd'].map((id) => ({ id, at: 1, author: 'me', text: id }));
  });
  const end = api.page(key, null, 2);
  assert.deepEqual(
    end.rows.map((m) => m.id),
    ['c', 'd']
  );
  assert.ok(end.hasEarlier);
  const first = api.page(key, end.rows[0], 2);
  assert.deepEqual(
    first.rows.map((m) => m.id),
    ['a', 'b']
  );
  assert.equal(first.hasEarlier, false);
});

test('legacy cleanup preserves unknown identities without colors and their genuine messages', () => {
  const { api, storage } = setup(false),
    old = createLegacyFixture();
  old.people.imported = { id: 'imported', name: 'Mira' };
  old.relations.imported = 'friend';
  old.conversations.push({ id: 'mine', people: ['imported'], name: '' });
  old.messages['dm/mine'] = [{ id: 'actual', author: 'imported', at: 10, text: 'Keep this conversation' }];
  storage.setItem(socialKey, JSON.stringify(old));
  storage.setItem(
    'signalhouse.v1.inbox',
    JSON.stringify([
      { id: 'real', personName: 'Mira', destination: { type: 'home', conversationId: 'mine' } },
    ])
  );
  const s = api.read();
  assert.deepEqual(s.people, { imported: old.people.imported });
  assert.equal(s.messages['dm/mine'][0].text, 'Keep this conversation');
  assert.equal(s.conversations[0].id, 'mine');
  assert.equal(JSON.parse(storage.getItem('signalhouse.v1.inbox'))[0].id, 'real');
});
