import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegacyFixture as createSocialState } from './fixtures/old-social.mjs';
import { serverCan, assignRole, removeRole, moderateMember, joinServer } from '../app/server-policy.js';

test('roles combine channel write rules, role permissions, membership and timeout', () => {
  const s = createSocialState(),
    server = s.serverInfo.studio,
    c = server.channels[0];
  c.readOnly = true;
  server.roles.push({ id: 'speaker', name: 'Konuşmacı', permissions: { react: false } });
  c.speakerRoles = ['speaker'];
  assert.equal(serverCan(server, 'defne', 'send', c.id), false);
  assignRole(server, 'defne', 'speaker');
  assert.equal(serverCan(server, 'defne', 'send', c.id), true);
  assert.equal(serverCan(server, 'defne', 'react', c.id), false);
  moderateMember(server, 'defne', 'timeout', 1, 1000);
  assert.equal(serverCan(server, 'defne', 'send', c.id, 2000), false);
  assert.equal(serverCan(server, 'defne', 'view', c.id, 2000), true);
  assert.equal(serverCan(server, 'defne', 'send', c.id, 61001), true);
  assert.equal(serverCan(server, 'outside', 'send', c.id), false);
  assert.equal(serverCan(server, 'me', 'send', c.id), true);
});
test('ban, unban and onboarding use one membership record', () => {
  const s = createSocialState(),
    server = s.serverInfo.studio;
  server.roles.push({ id: 'member', name: 'Üye', manage: false });
  server.welcome = { enabled: true, message: 'Merhaba {üye}', channel: 'genel', role: 'member' };
  moderateMember(server, 'baris', 'ban');
  assert.throws(() => joinServer(s, 'studio', 'baris'));
  assert.equal(serverCan(server, 'baris', 'send', 'genel'), false);
  moderateMember(server, 'baris', 'unban');
  assert.equal(joinServer(s, 'studio', 'baris'), true);
  assert.equal(joinServer(s, 'studio', 'baris'), false);
  assert.equal(server.assignments.baris, 'member');
  assert.equal(s.messages['server/studio/genel'].at(-1).text, 'Merhaba Barış');
  assert.equal(server.audit.filter((e) => e.event === 'join').length, 1);
});
test('deleting roles cleans references and onboarding skips management privileges', () => {
  const s = createSocialState(),
    server = s.serverInfo.studio;
  server.roles.push({ id: 'staff', permissions: { moderate: true } });
  server.welcome = { enabled: true, role: 'staff' };
  joinServer(s, 'studio', 'toprak');
  assert.equal(server.assignments.toprak, undefined);
  assignRole(server, 'mira', 'staff');
  server.channels[0].speakerRoles = ['staff'];
  removeRole(server, 'staff');
  assert.equal(server.assignments.mira, undefined);
  assert.deepEqual(server.channels[0].speakerRoles, []);
  assert.equal(server.welcome.role, '');
  assert.throws(() => moderateMember(server, 'me', 'kick'));
  assert.throws(() => assignRole(server, 'outside', 'staff'));
});
import { createLocalInvite, redeemLocalInvite, autoModMatch } from '../app/server-policy.js';
test('invitations obey pause, expiry and redemption limits with no duplicate membership', () => {
  const s = createSocialState(),
    server = s.serverInfo.studio;
  const short = createLocalInvite(server, { minutes: 1, maxUses: 1 }, 0);
  assert.throws(() => redeemLocalInvite(s, 'studio', 'toprak', short.id, 60001));
  server.invitesPaused = true;
  assert.throws(() => redeemLocalInvite(s, 'studio', 'toprak', short.id, 0));
  server.invitesPaused = false;
  redeemLocalInvite(s, 'studio', 'toprak', short.id, 1);
  assert.equal(short.uses, 1);
  assert.throws(() => redeemLocalInvite(s, 'studio', 'lale', short.id, 2));
});
test('AutoMod normalizes terms and respects owner exemption and disabled state', () => {
  const s = createSocialState(),
    server = s.serverInfo.studio;
  server.autoMod = { enabled: true, words: ['örnek'] };
  assert.equal(autoModMatch(server, 'Bir ÖRNEK geldi', 'defne'), true);
  assert.equal(autoModMatch(server, 'örnek', 'me'), false);
  server.autoMod.enabled = false;
  assert.equal(autoModMatch(server, 'örnek', 'defne'), false);
});

test('combined roles can open and write a restricted channel independently; role removal preserves other grants', () => {
  const room = {
    owner: 'owner',
    members: ['p'],
    channels: [
      { id: 'room', private: true, readOnly: true, viewerRoles: ['reader'], speakerRoles: ['writer'] },
    ],
    everyone: { send: false },
    roles: [
      { id: 'reader', permissions: { view: true, send: false } },
      { id: 'writer', permissions: { send: true } },
    ],
  };
  assignRole(room, 'p', ['reader', 'writer']);
  assert.equal(serverCan(room, 'p', 'send', 'room'), true);
  room.timeouts = { p: 100 };
  assert.equal(serverCan(room, 'p', 'send', 'room', 20), false);
  delete room.timeouts;
  removeRole(room, 'writer');
  assert.equal(room.assignments.p, 'reader');
  assert.equal(serverCan(room, 'p', 'send', 'room'), false);
  assert.equal(serverCan(room, 'p', 'view', 'room'), true);
});
