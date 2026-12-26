import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverCan } from '../app/server-policy.js';
import { AUDIENCE, SPEAKER, STREAM, permitsLane } from '../app/peer-rights.mjs';

test('a remote audience grant permits joining and receiving voice without publishing a microphone', () => {
  const channel = { id: 'stage', type: 'stage', peerRights: AUDIENCE };
  const room = {
    owner: 'someone-else',
    members: ['me'],
    channels: [channel],
    roles: [],
    embeddedRoom: true,
    joinedByGrant: true,
  };
  const can = (permission) => serverCan(room, 'me', permission, channel.id);
  assert.equal(can('connect'), true);
  assert.equal(can('speak'), false);
  assert.equal(can('send'), false);
  assert.equal(permitsLane(channel.peerRights, 'voice'), false);
  assert.equal(permitsLane(SPEAKER, 'voice'), true);
  assert.equal(permitsLane(SPEAKER, 'screen'), false);
  channel.peerRights |= STREAM;
  assert.equal(permitsLane(channel.peerRights, 'screen'), true);
  assert.equal(permitsLane(channel.peerRights, 'voice'), false);
  channel.peerRights = 0;
  assert.equal(can('view'), true);
  assert.equal(can('connect'), false);
});
