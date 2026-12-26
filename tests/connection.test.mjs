import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import native from '../sync-store.cjs';
import { captureLimit, senderBudget, bridgeVideoBitrate } from '../app/bandwidth.js';
import { defaultMediaPreferences as defaults } from '../app/media-engine.js';

test('device challenge is domain-separated and binds the service, expiry and nonce', () => {
  const store = new native.HistoryStore(':memory:', randomUUID());
  try {
    const challenge = {
      audience: 'https://signal.example',
      nonce: 'a'.repeat(43),
      expiresAt: Date.now() + 60000,
    };
    const proof = store.proveDevice(challenge);
    const bytes = (p) =>
      Buffer.from(
        JSON.stringify([
          'signalhouse.rendezvous.v1',
          p.audience,
          p.nonce,
          p.expiresAt,
          p.actor,
          p.origin,
          p.publicKey,
        ])
      );
    const key = createPublicKey({ type: 'spki', format: 'der', key: Buffer.from(proof.publicKey, 'base64') });
    const sig = Buffer.from(proof.signature, 'base64');
    assert.ok(verify(null, bytes(proof), key, sig));
    assert.equal(verify(null, bytes({ ...proof, audience: 'https://other.example' }), key, sig), false);
    for (const patch of [
      { nonce: 'short' },
      { audience: 'http://signal.example' },
      { expiresAt: Date.now() - 1 },
    ])
      assert.throws(() => store.proveDevice({ ...challenge, ...patch }));
  } finally {
    store.close();
  }
});
test('explicit screen resolution and fps survive profile, camera, mesh and relay selection', () => {
  const hd = { ...defaults, streamHeight: 1080, streamFps: 30 };
  assert.deepEqual(captureLimit(hd, 'screen'), { height: 1080, fps: 30 });
  assert.deepEqual(captureLimit(hd, 'screen', { height: 720, fps: 15 }), { height: 720, fps: 15 });
  assert.deepEqual(captureLimit({ ...hd, streamHeight: 0 }, 'screen'), { height: 0, fps: 30 });
  assert.deepEqual(captureLimit(hd, 'screen', { height: 0, fps: 0 }), { height: 1080, fps: 30 });
  assert.deepEqual(captureLimit({ ...hd, streamHeight: 0 }, 'screen', { height: 1440 }), {
    height: 1440,
    fps: 30,
  });
  assert.deepEqual(senderBudget('screen', hd, { peers: 11, relay: true, bothVideo: true }), {
    maxBitrate: 6221000,
    maxFramerate: 30,
  });
  assert.deepEqual(senderBudget('screen', hd, { server: { height: 720, fps: 15 } }), {
    maxBitrate: 1382000,
    maxFramerate: 15,
  });
  assert.equal(senderBudget('voice', defaults).maxBitrate, 24000);
  assert.equal(
    senderBudget('voice', { ...defaults, bandwidth: 'quality' }, { server: { bitrateKbps: 32 } }).maxBitrate,
    32000
  );
});

test('bridge video budgets leave room for audio and share relay capacity across peers', () => {
  const prefs = { bandwidth: 'quality' },
    lanes = ['voice', 'system', 'camera', 'screen'];
  const context = { path: 'relay', peerCount: 12, lanes, prefs };
  const camera = bridgeVideoBitrate('camera', context),
    screen = bridgeVideoBitrate('screen', context);
  assert.ok(screen > camera);
  assert.ok(camera + screen + 256000 <= 10400000 / 12);
  assert.ok(bridgeVideoBitrate('screen', { ...context, peerCount: 1, lanes: ['voice', 'screen'] }) > screen);
  assert.ok(bridgeVideoBitrate('camera', { ...context, path: 'direct', peerCount: 1 }) > camera);
});
