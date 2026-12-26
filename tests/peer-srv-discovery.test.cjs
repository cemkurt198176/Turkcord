'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { Resolver } = require('node:dns/promises');
const packet = require('../native/transport/node_modules/dns-packet');
const { SrvDiscovery, normalizeZone, recordName } = require('../native/transport/srv-discovery.cjs');
const { config } = require('../native/transport/contract.cjs');
const { checkedPreferences } = require('../peer-network.cjs');

const id = 'ab'.repeat(32),
  zone = 'mesh.example.test',
  prefs = { mdns: false, discovery: false, relayMode: 'disabled' };
test('operator DNS discovery defaults to empty and validates all names after expanding the full endpoint', async () => {
  assert.equal(config({}).dnsZone, '');
  assert.equal(checkedPreferences(prefs).dnsZone, '');
  const disabled = new SrvDiscovery('', {
    makeResolver() {
      throw Error('disabled lookup called');
    },
  });
  assert.deepEqual(await disabled.lookup(id), []);
  assert.equal(normalizeZone(' Mesh.Example.TEST. '), zone);
  assert.equal(config({ ...prefs, dnsZone: zone }).dnsZone, zone);
  assert.equal(checkedPreferences({ ...prefs, dnsZone: zone }).dnsZone, zone);
  for (const invalid of [
    'https://example.test',
    '.',
    null,
    '10.0.0.1',
    '-x.test',
    'hi_test.test',
    'ok..test',
    'bad*.test',
    'a'.repeat(64) + '.test',
    ['x'],
    'x.'.repeat(88) + 'test',
  ])
    assert.throws(() => checkedPreferences({ ...prefs, dnsZone: invalid }));
  const query = recordName(id, zone);
  assert.equal(query, '_turkcord._udp.' + id.slice(0, 32) + '.' + id.slice(32) + '.' + zone + '.');
  assert.ok(query.split('.').every((label) => label.length <= 63));
  assert.throws(() => recordName(id.slice(0, 63), zone));
});

test('loopback authoritative fixture resolves an endpoint with SRV plus A/AAAA and coalesces repeat lookups', async (t) => {
  const sock = dgram.createSocket('udp4');
  t.after(() => sock.close());
  const calls = [];
  sock.on('message', (bytes, sender) => {
    const req = packet.decode(bytes),
      q = req.questions[0];
    calls.push(q);
    let data,
      ttl = 25;
    if (q.type === 'SRV' && q.name === recordName(id, zone).slice(0, -1))
      data = { priority: 0, weight: 0, port: 34567, target: 'member.example.test' };
    if (q.name === 'member.example.test' && q.type === 'A') data = '192.0.2.10';
    if (q.name === 'member.example.test' && q.type === 'AAAA') data = '2001:db8::10';
    const answers = data ? [{ name: q.name, type: q.type, ttl, data }] : [];
    const res = packet.encode({
      type: 'response',
      id: req.id,
      flags: packet.AUTHORITATIVE_ANSWER,
      questions: req.questions,
      answers,
    });
    sock.send(res, sender.port, sender.address);
  });
  await new Promise((ok, fail) => {
    sock.once('error', fail);
    sock.bind(0, '127.0.0.1', ok);
  });
  let now = 0;
  const srv = new SrvDiscovery(zone, {
    now: () => now,
    makeResolver() {
      const resolver = new Resolver({ timeout: 500, tries: 1 });
      resolver.setServers(['127.0.0.1:' + sock.address().port]);
      return resolver;
    },
  });
  t.after(() => srv.close());
  const first = await Promise.all([srv.lookup(id), srv.lookup(id)]);
  const expected = ['192.0.2.10:34567', '[2001:db8::10]:34567'];
  assert.deepEqual(first, [expected, expected]);
  first[0].pop();
  assert.deepEqual(await srv.lookup(id), expected);
  assert.equal(calls.filter((q) => q.type === 'SRV').length, 1);
  now = 25001;
  assert.deepEqual(await srv.lookup(id), expected);
  assert.equal(calls.filter((q) => q.type === 'SRV').length, 2);
  const missing = '0'.repeat(64);
  assert.deepEqual(await srv.lookup(missing), []);
  assert.deepEqual(await srv.lookup(missing), []);
  assert.equal(calls.filter((q) => q.type === 'SRV').length, 3);
  now += 10001;
  assert.deepEqual(await srv.lookup(missing), []);
  assert.equal(calls.filter((q) => q.type === 'SRV').length, 4);
});

test('unicast lookup bounds unknown replies and preserves timely IPv4 when AAAA reaches the deadline', async () => {
  let records = [{ name: 'q.example.test', priority: 0, weight: 1, port: 7 }],
    queries = 0,
    cancels = 0;
  function makeResolver() {
    return {
      async resolveSrv() {
        return records;
      },
      async resolve4() {
        queries++;
        return [
          { address: '224.0.0.1', ttl: 1 },
          { address: '0.0.0.0', ttl: 1 },
          { address: '192.0.2.11', ttl: 1 },
        ];
      },
      resolve6() {
        return new Promise(() => {});
      },
      cancel() {
        cancels++;
      },
    };
  }
  const svc = new SrvDiscovery(zone, { makeResolver, deadlineMs: 15 });
  assert.deepEqual(await svc.lookup(id), ['192.0.2.11:7']);
  assert.equal(cancels, 1);
  records = Array(17).fill(records[0]);
  assert.deepEqual(await svc.lookup('1'.repeat(64)), []);
  assert.equal(queries, 1);
  records = [{ name: '.', priority: 0, weight: 1, port: 7 }];
  assert.deepEqual(await svc.lookup('2'.repeat(64)), []);
  assert.equal(queries, 1);
  records = [
    { name: 'q.example.test', priority: 0, weight: 1, port: 65536 },
    { name: 'not#dns', priority: 0, weight: 0, port: 1 },
  ];
  assert.deepEqual(await svc.lookup('3'.repeat(64)), []);
  assert.equal(queries, 1);
  svc.close();
  assert.deepEqual(await svc.lookup(id), []);
});
