'use strict';
const { msg } = require('./app/locale-format.mjs');
// Version one of the native packet and renderer command boundary.
const { createHash, createPublicKey } = require('node:crypto');
const operations = Object.freeze([
  'status',
  'searchPeers',
  'request',
  'accept',
  'block',
  'remove',
  'sync',
  'preferences',
  'configure',
  'exportIdentity',
  'restoreIdentity',
  'signal',
  'sealDataChannel',
  'openDataChannel',
  'mediaBridgeOpen',
  'mediaBridgeClose',
  'mediaBridgeStatus',
  'rooms',
  'publishRoom',
  'spaceGovernance',
  'roomInvite',
  'sendRoomInvite',
  'joinRoom',
  'leaveRoom',
  'setPresence',
  'mailConfig',
  'configureMail',
  'setProfile',
  'privacy',
  'createIntroduction',
]);
const frames = Object.freeze([
  'signal-keys',
  'signal-content',
  'ledger',
  'friend-sync',
  'hello',
  'history',
  'signal',
  'room',
  'space-governance',
  'leave',
  'mail',
  'want',
  'receipt',
  'profile',
]);
const endpoint = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}
function actor(id) {
  if (!endpoint(id)) throw Error(msg('Geçersiz eş kimliği.'));
  const hash = digest('turkcord.actor.v1/' + id);
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}
function directScope(a, b) {
  return 'dm/n1.' + digest(['turkcord.dm.v1', ...[a, b].sort()].join('/'));
}
function publicKey(id) {
  if (!endpoint(id)) throw Error(msg('Geçersiz anahtar.'));
  return createPublicKey({
    format: 'jwk',
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(id, 'hex').toString('base64url') },
  });
}
const eventKey = (id) => publicKey(id).export({ format: 'der', type: 'spki' }).toString('base64');
module.exports = { operations, frames, endpoint, digest, actor, directScope, publicKey, eventKey };
