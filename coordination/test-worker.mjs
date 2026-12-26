// Local, disposable Cloudflare runtime integration. No credentials/deployment.
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { domains, friendCode, packetBody } from './protocol.mjs';
const { Miniflare, convertV4MiniflareOptions } = await import(
  process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare'
);
const directory = dirname(fileURLToPath(import.meta.url));
const options = {
  modules: ['worker.mjs', 'protocol.mjs'].map((file) => ({ type: 'ESModule', path: join(directory, file) })),
  modulesRoot: directory,
  compatibilityDate: '2026-12-01',
  durableObjects: { DIRECTORY: { className: 'CoordinationDirectory', useSQLite: true } },
  durableObjectsPersist: false,
  port: 0,
};
const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);
const base = (await mf.ready).origin;
const alice = identity(),
  bob = identity(),
  now = Date.now();
function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    id: Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex'),
    signature: (body) => sign(null, Buffer.from(JSON.stringify(body)), privateKey).toString('base64url'),
  };
}
async function post(path, body, issuer, status = 200) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, signature: issuer.signature(body) }),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
async function get(path, status = 200) {
  const response = await fetch(base + path),
    result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
function socketURL(peer, nonce = randomBytes(16).toString('base64url')) {
  const issued = Date.now(),
    proof = [domains.socket, peer.id, nonce, issued];
  const query = new URLSearchParams({
    id: peer.id,
    nonce,
    issued: String(issued),
    signature: peer.signature(proof),
  });
  return base.replace(/^http/, 'ws') + '/v1/socket?' + query;
}
function ws(url) {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('WebSocket handshake timeout')), 5000);
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve(socket);
      },
      { once: true }
    );
    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(Error('WebSocket handshake failed'));
      },
      { once: true }
    );
  });
}
function next(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('WebSocket message timeout')), 5000);
    socket.addEventListener(
      'message',
      (event) => {
        clearTimeout(timer);
        resolve(JSON.parse(event.data));
      },
      { once: true }
    );
  });
}
const report = [];
try {
  assert.ok((await get('/v1/health')).ok);
  const body = [
    domains.directory,
    alice.id,
    'alice.user',
    'Alice',
    { v: 1, id: alice.id, direct: [], relay: null },
    now,
    now + 3600000,
  ];
  const { code } = await post('/v1/publish', body, alice);
  assert.equal(code, await friendCode(alice.id));
  assert.deepEqual((await get('/v1/friend/' + code)).record.body, body);
  assert.equal((await get('/v1/search?q=ALI')).records.length, 1);
  await post('/v1/publish', body, bob, 401);
  const privateBody = [...body];
  privateBody[4] = { ...body[4], direct: ['10.0.0.1:123'] };
  await post('/v1/publish', privateBody, alice, 400);
  report.push('Signed publication, short lookup and search; forged identity and direct IP rejected');
  const invitation = [
    domains.invite,
    alice.id,
    bob.id,
    '0123456789AB',
    now,
    now + 3600000,
    'turkcord://join/v1/' + randomBytes(128).toString('base64url'),
  ];
  await post('/v1/invite', invitation, alice);
  assert.deepEqual((await get('/v1/invite/0123456789AB?recipient=' + bob.id)).record.body, invitation);
  await get('/v1/invite/0123456789AB?recipient=' + alice.id, 404);
  report.push('Recipient-scoped sealed invitation lookup');
  await post('/v1/unpublish', [domains.unpublish, alice.id, now + 1], alice);
  await get('/v1/friend/' + code, 404);
  await post('/v1/publish', body, alice, 409);
  report.push('Signed unpublication and replay tombstone');
  const aliceURL = socketURL(alice),
    a = await ws(aliceURL),
    b = await ws(socketURL(bob));
  try {
    await assert.rejects(ws(aliceURL));
    const packet = {
      type: 'packet',
      to: bob.id,
      mid: '0123456789abcdef',
      cipher: randomBytes(128).toString('base64url'),
    };
    packet.signature = alice.signature(packetBody(alice.id, packet));
    const received = next(b),
      receipt = next(a);
    a.send(JSON.stringify(packet));
    assert.deepEqual(await received, {
      type: 'packet',
      from: alice.id,
      mid: packet.mid,
      cipher: packet.cipher,
      signature: packet.signature,
    });
    assert.deepEqual(await receipt, { type: 'routed', to: bob.id, mid: packet.mid });
    const absent = identity(),
      unavailable = { ...packet, to: absent.id, mid: '0123456789abcdef2' };
    unavailable.signature = alice.signature(packetBody(alice.id, unavailable));
    const denied = next(a);
    a.send(JSON.stringify(unavailable));
    assert.equal((await denied).type, 'unavailable');
    report.push('Authenticated sockets, nonce replay rejection, ciphertext routing, unavailable peer');
  } finally {
    a.close();
    b.close();
  }
  console.log(JSON.stringify({ passed: report }, null, 2));
} finally {
  await mf.dispose();
}
