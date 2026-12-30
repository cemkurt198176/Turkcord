import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalSocialService } from '../app/social-service.mjs';
import { roomFromTemplate, spaceTemplates, snapshotSpace, instantiateSpace } from '../app/space-templates.js';
import { visibleChannels, spaceCommands } from '../app/space-commands.js';
import { updateCategory, inheritCategory } from '../app/space-categories.js';
import { serverCan } from '../app/server-policy.js';

test('new templates create only local owner and empty channels and keep channel IDs on reopening', () => {
  for (const template of spaceTemplates) {
    const data = new Map(),
      storage = { getItem: (k) => data.get(k) || null, setItem: (k, v) => data.set(k, v) };
    const service = new LocalSocialService(storage);
    service.read();
    storage.setItem(
      'turkcord.v1.servers',
      JSON.stringify([{ id: 'qa', templateId: template.id, audience: 'friends' }])
    );
    const room = service.server('qa'),
      state = service.read();
    assert.deepEqual(room.members, ['me']);
    assert.equal(room.audience, 'friends');
    assert.equal(room.channels.length, template.text.length + template.voice.length);
    assert.deepEqual(state.people, {});
    assert.deepEqual(state.messages, {});
    assert.equal(new Set(room.channels.map((c) => c.id)).size, room.channels.length);
    assert.deepEqual(new LocalSocialService(storage).server('qa'), room);
  }
});

test('server templates clone structure without old channels, hooks, people or permission IDs leaking into the new space', () => {
  const room = roomFromTemplate('custom', 'community');
  room.categories = [{ id: 'desk', name: 'Desk', private: true, viewerRoles: ['r'] }];
  room.roles = [{ id: 'r', name: 'Member' }];
  room.assignments = { somebody: 'r' };
  Object.assign(room.channels[0], {
    categoryId: 'desk',
    viewerRoles: ['r'],
    hooks: [{ name: 'Private hook' }],
  });
  room.channels.push({
    id: 'thread',
    parent: room.channels[0].id,
    type: 'thread',
    name: 'Private discussion',
  });
  const clone = instantiateSpace(snapshotSpace(room));
  assert.equal(clone.channels.length, 2);
  assert.equal(clone.channels[0].hooks, undefined);
  assert.notEqual(clone.channels[0].id, room.channels[0].id);
  assert.deepEqual(clone.assignments, {});
  assert.equal(clone.channels[0].categoryId, clone.categories[0].id);
  assert.deepEqual(clone.channels[0].viewerRoles, [clone.roles[0].id]);
  assert.deepEqual(clone.categories[0].viewerRoles, [clone.roles[0].id]);
});

test('private parents restrict thread access, member menus omit admin commands, and category updates respect an unsynced channel', () => {
  const room = roomFromTemplate('gaming', 'friends');
  const publicChannel = room.channels[1];
  publicChannel.categorySynced = false;
  updateCategory(room, 'text', { name: 'Private', private: true, viewerRoles: ['staff'] });
  const parent = room.channels[0];
  room.channels.push({ id: 'thread', name: 'Thread', type: 'thread', parent: parent.id });
  room.owner = 'another';
  room.joinedByGrant = true;
  const ids = visibleChannels(room).map((ch) => ch.id);
  assert.ok(ids.includes(publicChannel.id));
  assert.ok(!ids.includes(parent.id));
  assert.ok(!ids.includes('thread'));
  assert.ok(!serverCan(room, 'me', 'send', 'thread'));
  assert.ok(
    !spaceCommands(room).some(([cmd]) =>
      ['server-settings', 'new-channel', 'category', 'invite'].includes(cmd)
    )
  );
  inheritCategory(publicChannel, room.defaultCategories.text);
  assert.equal(publicChannel.categorySynced, true);
  assert.equal(serverCan(room, 'me', 'view', publicChannel.id), false);
  room.roles = [{ id: 'staff' }];
  room.assignments.me = ['staff'];
  assert.ok(serverCan(room, 'me', 'view', 'thread'));
});

test('space menus reflect signed invite and admin permissions independently of channel editing', () => {
  const room = roomFromTemplate('gaming', 'friends');
  room.joinedByGrant = true;
  room.owner = 'creator';
  const menu = (admin, canInvite) => {
    room.spaceGovernance = {admin, canInvite};
    return spaceCommands(room).map(([id]) => id);
  };
  assert.ok(menu(false, true).includes('invite'));
  assert.ok(!menu(false, true).includes('server-settings'));
  assert.ok(!menu(false, false).includes('invite'));
  assert.ok(menu(true, true).includes('server-settings'));
  assert.ok(!menu(true, true).includes('new-channel'));
  room.joinedByGrant = false;
  room.owner = 'me';
  assert.ok(menu(true, true).includes('new-channel'));
  assert.ok(!menu(false, true).includes('new-channel'));
  assert.ok(!menu(false, true).includes('server-settings'));
  assert.ok(menu(false, true).includes('invite'));
  const channel = room.channels[0].id;
  assert.equal(serverCan(room, 'me', 'manageMessages', channel), false);
  assert.equal(serverCan(room, 'me', 'moderate'), false);
  assert.equal(serverCan(room, 'me', 'view', channel), true);
});

test('member direct messages obey each shared space privacy choice', () => {
  const data = new Map(),
    storage = { getItem: (k) => data.get(k) || null, setItem: (k, v) => data.set(k, v) };
  const api = new LocalSocialService(storage);
  api.change((s) => {
    s.people.guest = { id: 'guest', name: 'QA', username: 'guest' };
    s.relations.guest = 'none';
    s.serverInfo.test = {
      members: ['me', 'guest'],
      roles: [],
      channels: [],
      assignments: {},
      allowMemberDM: false,
    };
  });
  const incoming = (id) => api.receive({ id, type: 'message.created', person: 'guest', text: 'Hi' });
  assert.equal(incoming('one'), 'blocked');
  api.change((s) => (s.serverInfo.test.allowMemberDM = true));
  assert.equal(incoming('two'), 'requests');
});
