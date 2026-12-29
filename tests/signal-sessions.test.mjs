import assert from 'node:assert/strict';
import { randomBytes, generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SignalSessions } from '../native/signal/sessions.mjs';
import database from '../native/storage/database.cjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'turkcord-signal-'));
  const services = [];
  t.after(async () => {
    for (const service of services) await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    install(ledger = undefined) {
      if (!ledger) {
        const keys = generateKeyPairSync('ed25519');
        const friends=new Map();
        ledger = { id: Buffer.from(keys.publicKey.export({format:'jwk'}).x, 'base64url').toString('hex'), friends,
          generation: peer => friends.get(peer) || null,
          signingKey: () => keys.privateKey };
      }
      const key = randomBytes(32), file = join(dir, String(services.length) + '.sqlite');
      const restart = () => {
        const service = new SignalSessions({ ledger, db: database.openProfileDatabase(file,key) });
        services.push(service);
        return service;
      };
      return { id: ledger.id, ledger, service: restart(), restart };
    },
  };
}

async function connect(a, b) {
  const bundle = await b.service.bundleFor(a.id);
  await a.service.acceptBundle(b.id, bundle);
  return bundle;
}

test('signed sessions carry group fanout and file bytes only to their intended recipient', async t => {
  const f = fixture(t);
  const a=f.install(), b=f.install(), c=f.install(), outsider=f.install();
  const text = Buffer.from('local test sentence: turkcord signal session');
  const block = randomBytes(65536);
  for (const peer of [b, c]) {
    await connect(a, peer);
    for (const bytes of [text, block]) {
      const packet = await a.service.encrypt(peer.id, bytes);
      assert.deepEqual(await peer.service.decrypt(a.id, packet), bytes);
      await assert.rejects(outsider.service.decrypt(a.id, packet));
    }
    const reply = await peer.service.encrypt(a.id, text);
    assert.deepEqual(await a.service.decrypt(peer.id, reply), text);
    await assert.rejects(a.service.decrypt(peer.id, reply), {code:'SIGNAL_DUPLICATE'});
  }
  for (const name of readdirSync(f.dir)) {
    const raw = readFileSync(join(f.dir,name));
    assert.equal(raw.includes(text),false);
    assert.equal(raw.includes(block),false);
    assert.notEqual(raw.subarray(0,16).toString(), 'SQLite format 3\0');
  }
});

test('restart preserves prekeys, sessions, out-of-order delivery and atomic inbox commit', async t => {
  const f = fixture(t), a=f.install(), b=f.install(), data=Buffer.from('queued');
  const bundle = await connect(a,b);
  assert.deepEqual(await b.service.bundleFor(a.id), bundle);
  const first = await a.service.encrypt(b.id,data);
  await b.service.close();
  b.service = b.restart();
  await b.service.withStore(db => db.exec('CREATE TABLE inbox(body BLOB NOT NULL)'));
  await assert.rejects(b.service.decrypt(a.id, first, (bytes,db) => {
    db.prepare('INSERT INTO inbox VALUES(?)').run(bytes);
    throw Error('simulate interrupted receive');
  }), /interrupted/);
  assert.equal(await b.service.withStore(db=>db.prepare('SELECT count(*) AS n FROM inbox').get().n),0);
  assert.deepEqual(await b.service.decrypt(a.id,first,(bytes,db)=>db.prepare('INSERT INTO inbox VALUES(?)').run(bytes)),data);
  const ack = await b.service.encrypt(a.id,data);
  await a.service.decrypt(b.id,ack);
  const [one,two] = await Promise.all(['one','two'].map(value => a.service.encrypt(b.id,Buffer.from(value))));
  assert.equal((await b.service.decrypt(a.id,two)).toString(),'two');
  await b.service.close(); b.service=b.restart();
  assert.equal((await b.service.decrypt(a.id,one)).toString(),'one');
  assert.equal(await b.service.hasSession(a.id),true);
  assert.deepEqual(await b.service.withStore(db=>db.prepare('SELECT body FROM inbox').get().body),data);
});

test('bundle signatures and pinned peer identities bind sessions across restarts', async t => {
  const f=fixture(t), a=f.install(), b=f.install(), c=f.install();
  const bundle = await b.service.bundleFor(a.id);
  await assert.rejects(c.service.acceptBundle(b.id, bundle), {code:'SIGNAL_INVALID_BINDING'});
  await assert.rejects(a.service.acceptBundle(c.id, bundle), {code:'SIGNAL_INVALID_BINDING'});
  const altered = structuredClone(bundle);
  altered.body[3] -= 1000;
  await assert.rejects(a.service.acceptBundle(b.id, altered), {code:'SIGNAL_INVALID_BINDING'});
  await a.service.acceptBundle(b.id,bundle);
  await a.service.close(); a.service=a.restart();
  const otherInstallation = f.install(b.ledger);
  await assert.rejects(connect(a,otherInstallation), {code:'SIGNAL_IDENTITY_CHANGED'});
});

test('both friends can start a session at once and continue sending after the first packets cross', async t => {
  const f = fixture(t);
  const alice = f.install(), bob = f.install();
  await Promise.all([connect(alice, bob), connect(bob, alice)]);
  const aliceText = Buffer.from('alice test message');
  const bobText = Buffer.from('bob test message');
  for (let exchange = 0; exchange < 3; exchange++) {
    const [fromAlice, fromBob] = await Promise.all([
      alice.service.encrypt(bob.id, aliceText),
      bob.service.encrypt(alice.id, bobText),
    ]);
    const [atBob, atAlice] = await Promise.all([
      bob.service.decrypt(alice.id, fromAlice),
      alice.service.decrypt(bob.id, fromBob),
    ]);
    assert.deepEqual(atBob, aliceText);
    assert.deepEqual(atAlice, bobText);
  }
});

test('a replaced device requires explicit removal, a new locally chosen friendship and a matching signed generation', async t => {
  const f=fixture(t), a=f.install(), b=f.install(), old=randomUUID(), next=randomUUID();
  a.ledger.friends.set(b.id,old); b.ledger.friends.set(a.id,old);
  const oldBundle=await connect(a,b);
  const stale=await a.service.encrypt(b.id,Buffer.from('old relationship'));
  await b.service.decrypt(a.id,stale);
  const restored=f.install(b.ledger);
  await a.service.friendRemoved(b.id,old);
  await a.service.friendChosen(b.id,old);
  await assert.rejects(connect(a,restored),{code:'SIGNAL_IDENTITY_CHANGED'});
  a.ledger.friends.set(b.id,next);
  await assert.rejects(connect(a,restored),{code:'SIGNAL_IDENTITY_CHANGED'});
  await a.service.friendChosen(b.id,next);
  await a.service.close(); a.service=a.restart();
  assert.equal(await a.service.hasSession(b.id),false);
  await assert.rejects(a.service.acceptBundle(b.id,oldBundle),{code:'SIGNAL_INVALID_BINDING'});
  await assert.rejects(connect(a,restored),{code:'SIGNAL_INVALID_BINDING'});
  restored.ledger.friends.set(a.id,next);
  await connect(a,restored);
  const packet = await a.service.encrypt(b.id,Buffer.from('new relationship'));
  assert.equal((await restored.service.decrypt(a.id,packet)).toString(),'new relationship');
  await assert.rejects(a.service.acceptBundle(b.id,oldBundle),{code:'SIGNAL_IDENTITY_CHANGED'});
});
