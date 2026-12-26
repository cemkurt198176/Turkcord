const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { TransportProcess } = require('../transport-process.cjs');

test(
  'independent endpoints deliver only to the pinned identity and resume after process restart',
  { timeout: 30000 },
  async () => {
    const options = { relayMode: 'disabled', mdns: false };
    const a = new TransportProcess(options),
      b = new TransportProcess(options);
    const aKey = randomBytes(32),
      bKey = randomBytes(32);
    try {
      const [alice, bob] = await Promise.all([a.start(aKey), b.start(bKey)]);
      const received = [];
      b.on('packet', (row) => received.push(row));
      assert.notEqual(a.child.pid, b.child.pid);
      const metric = await a.send(bob.id, { text: 'Merhaba' }, bob.address);
      assert.equal(metric.path, 'direct');
      assert.deepEqual(received, [{ peerId: alice.id, payload: { text: 'Merhaba' } }]);
      await assert.rejects(a.send(alice.id, {}, bob.address), /Invalid peer address/);
      await assert.rejects(a.send(bob.id, { data: 'a'.repeat(256 * 1024) }, bob.address), /too large/);
      await b.close();
      const restarted = await b.start(bKey);
      assert.equal(restarted.id, bob.id);
      await a.send(bob.id, { text: 'Tekrar' }, restarted.address);
      assert.equal(received[1].payload.text, 'Tekrar');
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  }
);
