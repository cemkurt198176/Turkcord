import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash, randomBytes } from 'node:crypto';
import {
  domains,
  verify,
  friendCode,
  publishValid,
  inviteValid,
  unpublishValid,
  socketProofValid,
  packetValid,
  packetBody,
  limits,
} from '../coordination/protocol.mjs';

const now = Date.now();
function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const id = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex');
  return {
    id,
    sign: (body) => sign(null, Buffer.from(JSON.stringify(body)), privateKey).toString('base64url'),
  };
}
const alice = identity(),
  bob = identity();

test('directory signs canonical metadata and rejects private direct hints, arbitrary relays and expiry', async () => {
  const address = { v: 1, id: alice.id, direct: [], relay: 'https://use1-1.relay.n0.iroh.link./' };
  const body = [domains.directory, alice.id, 'alice.user', 'Alice', address, now, now + 60000];
  assert.ok(publishValid(body, now));
  assert.ok(await verify(alice.id, body, alice.sign(body)));
  assert.equal(await verify(bob.id, body, alice.sign(body)), false);
  assert.equal(
    await verify(alice.id, [...body.slice(0, 3), 'Tampered', ...body.slice(4)], alice.sign(body)),
    false
  );
  for (const reference of [
    { ...address, direct: ['10.0.0.1:42'] },
    { ...address, relay: 'https://localhost/' },
    { ...address, relay: 'https://arbitrary.example/' },
    { ...address, id: bob.id },
  ]) {
    const changed = [...body];
    changed[4] = reference;
    assert.equal(publishValid(changed, now), false);
  }
  assert.equal(publishValid(body, now + 60001), false);
});
test('friend codes take the first sixty hash bits using Crockford alphabet', async () => {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const bits = BigInt('0x' + createHash('sha256').update(alice.id).digest('hex').slice(0, 15))
    .toString(2)
    .padStart(60, '0');
  const code = bits
    .match(/.{5}/g)
    .map((value) => alphabet[parseInt(value, 2)])
    .join('');
  assert.equal(await friendCode(alice.id), code);
});
test('invite proofs, socket nonce, packet signature and unpublish are domain separated and bounded', async () => {
  const link = 'turkcord://join/v1/' + randomBytes(128).toString('base64url');
  const invite = [domains.invite, alice.id, bob.id, '0123456789AB', now, now + 60000, link];
  assert.ok(inviteValid(invite, now));
  assert.ok(await verify(alice.id, invite, alice.sign(invite)));
  assert.equal(inviteValid([...invite.slice(0, -1), 'plaintext'], now), false);
  const proof = [domains.socket, alice.id, randomBytes(16).toString('base64url'), now];
  assert.ok(socketProofValid(proof, now));
  assert.equal(socketProofValid(proof, now + limits.proofSkew + 1), false);
  const message = {
    type: 'packet',
    to: bob.id,
    mid: 'abcdefgh12345678',
    cipher: randomBytes(128).toString('base64url'),
  };
  message.signature = alice.sign(packetBody(alice.id, message));
  assert.ok(packetValid(alice.id, message));
  assert.ok(await verify(alice.id, packetBody(alice.id, message), message.signature));
  assert.equal(packetValid(alice.id, { ...message, cipher: 'plaintext' }), false);
  assert.equal(
    packetValid(alice.id, { ...message, cipher: randomBytes(limits.cipherBytes + 1).toString('base64url') }),
    false
  );
  assert.equal(await verify(alice.id, proof, message.signature), false);
  assert.ok(unpublishValid([domains.unpublish, alice.id, now], now));
});
