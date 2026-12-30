import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileOwnedSpaces, localChannelGrants, publishableMembers, defaultInviteRights } from '../app/owned-spaces.mjs';
import { serverCan } from '../app/server-policy.js';

const known = new Map([
  ['owner', {id:'owner', actor:'a'}],
  ['member', {id:'member', actor:'b', state:'friend'}],
  ['former', {id:'former', actor:'c', state:'friend'}],
]);
function grant(channel, members) {
  return {source:'game', id:'foreign-namespace', owner:'owner', accepted:true, type:'text',
    title:'Game', name:channel, channel, rev:3, members:[['owner',63], ...members]};
}
function reconcile(state, rooms, catalog = []) {
  reconcileOwnedSpaces(state, {id:'owner', rooms}, known, catalog);
  return state.serverInfo.game;
}

test('repair uses original space and channel IDs, preserves signed masks and filters deletions and groups', () => {
  const rows = [grant('chat', [['member',0]]), grant('secret', []),
    {...grant('old', []), deleted:true}, {...grant('dm', []), type:'group'}];
  const catalog = [], state = {serverInfo:{}, membershipVersions:{game:1}};
  const room = reconcile(state, rows, catalog);
  assert.equal(catalog[0].id, 'game');
  assert.equal(room.owner, 'me');
  assert.deepEqual(room.channels.map(c=>c.id), ['chat','secret']);
  assert.deepEqual(state.membershipVersions, {});
  assert.equal(serverCan(room,'b','view','chat'),true);
  assert.equal(serverCan(room,'b','send','chat'),false);
  assert.equal(serverCan(room,'b','view','secret'),false);
  reconcile(state, rows, catalog);
  assert.equal(catalog.length,1);
});

test('a stale owner cache cannot publish new access on login or restore revoked voice rights', () => {
  const rows = [grant('chat', [['member',3]]), grant('voice', [])];
  const state = {serverInfo:{game:{owner:'me', channels:[{id:'chat',name:'chat'}, {id:'voice',name:'voice'}],
    members:['me','b','c'], roles:[{id:'saved'}], assignments:{}, ownerRevisions:{chat:2, voice:2}}}};
  const room = reconcile(state, rows);
  assert.deepEqual(room.members, ['me','b']);
  assert.equal(serverCan(room,'b','view','voice'),false);
  assert.equal(serverCan(room,'b','connect','chat'),false);
  assert.equal(serverCan(room,'c','send','chat'),false);
  for (const [i,ch] of room.channels.entries()) {
    const desired = localChannelGrants(room,ch,known,'owner');
    assert.deepEqual(publishableMembers('owner',desired,room.ownerGrantBaselines[ch.id],rows[i],new Set(),known),rows[i].members);
  }
  room.members.push('c');
  assert.deepEqual(publishableMembers('owner',localChannelGrants(room,room.channels[0],known,'owner'),
    room.ownerGrantBaselines.chat,rows[0],new Set(['former']),known), [['owner',63],['member',3],['former',51]]);
});

test('a remote guest without a cached owner actor cannot inherit local ownership', () => {
  assert.equal(serverCan({joinedByGrant:true,embeddedRoom:true,members:['me'],roles:[],
    channels:[{id:'c',peerRights:0}]},'me','manageChannels','c'),false);
});

test('delegated invites use the default channel rights and cannot reveal a private parent or thread', () => {
  const open = { id: 'general' }, parent = { id: 'closed', private: true };
  const thread = { id: 'topic', parent: 'closed' };
  const room = { owner: 'me', members: ['me'], channels: [open, parent, thread], roles: [] };
  assert.ok(Number.isInteger(defaultInviteRights(room, open)));
  assert.equal(defaultInviteRights(room, parent), null);
  assert.equal(defaultInviteRights(room, thread), null);
  room.everyone = { view: true, send: false, react: false, manageMessages: false, manageChannels: false,
    connect: false, speak: false, stream: false };
  assert.equal(defaultInviteRights(room, open), 0);
});
