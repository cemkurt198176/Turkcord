'use strict';
const { msg } = require('../../app/locale-format.mjs');

const { Resolver } = require('node:dns/promises');
const { isIP, BlockList } = require('node:net');
const { randomInt } = require('node:crypto');

const PREFIX = '_turkcord._udp.';
const ID = /^[0-9a-f]{64}$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LIMIT = {
  records: 16,
  targets: 4,
  addresses: 8,
  cache: 128,
  pending: 8,
  positiveMs: 60000,
  negativeMs: 10000,
};
const unusable = new BlockList();
unusable.addSubnet('0.0.0.0', 8, 'ipv4');
unusable.addSubnet('224.0.0.0', 4, 'ipv4');
unusable.addAddress('255.255.255.255', 'ipv4');
unusable.addAddress('::', 'ipv6');
unusable.addSubnet('ff00::', 8, 'ipv6');

function hostname(s) {
  return (
    typeof s === 'string' &&
    s.length > 0 &&
    s.length <= 253 &&
    !isIP(s) &&
    s.split('.').every((l) => LABEL.test(l))
  );
}
function normalizeZone(value) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string') throw Error(msg('Geçersiz DNS keşif alanı.'));
  const zone = value.trim().toLowerCase().replace(/\.$/, '');
  if (!hostname(zone) || PREFIX.length + 66 + zone.length > 253) throw Error(msg('Geçersiz DNS keşif alanı.'));
  return zone;
}
function recordName(id, zone) {
  if (typeof id !== 'string' || !ID.test(id) || !zone) throw Error(msg('Geçersiz DNS keşif isteği.'));
  return PREFIX + id.slice(0, 32) + '.' + id.slice(32) + '.' + zone + '.';
}
function ranked(records) {
  if (!Array.isArray(records) || records.length > LIMIT.records) return [];
  const order = [];
  for (const r of records) {
    if (r?.name === '' || r?.name === '.') return []; // SRV explicitly declares this service unavailable.
    if (!r || typeof r.name !== 'string') continue;
    const name = r.name.toLowerCase().replace(/\.$/, '');
    if (
      !hostname(name) ||
      ![r.port, r.priority, r.weight].every(Number.isInteger) ||
      r.port < 1 ||
      r.port > 65535 ||
      r.priority < 0 ||
      r.priority > 65535 ||
      r.weight < 0 ||
      r.weight > 65535
    )
      continue;
    order.push({ name, port: r.port, priority: r.priority, weight: r.weight });
  }
  order.sort((a, b) => a.priority - b.priority);
  const out = [];
  while (order.length && out.length < LIMIT.targets) {
    const same = order.filter((r) => r.priority === order[0].priority);
    const total = same.reduce((n, r) => n + r.weight, 0);
    let at;
    if (total) {
      let ticket = randomInt(total);
      at = same.findIndex((r) => {
        ticket -= r.weight;
        return ticket < 0;
      });
    } else at = randomInt(same.length);
    out.push(order.splice(at, 1)[0]);
  }
  return out;
}
async function familyAddresses(resolver, target, family) {
  const values = await (family === 4
    ? resolver.resolve4(target.name + '.', { ttl: true })
    : resolver.resolve6(target.name + '.', { ttl: true }));
  if (!Array.isArray(values) || values.length > 64) return [];
  const result = [];
  for (const r of values) {
    if (
      !r ||
      typeof r.address !== 'string' ||
      r.address.includes('%') ||
      isIP(r.address) !== family ||
      unusable.check(r.address, family === 4 ? 'ipv4' : 'ipv6') ||
      !Number.isInteger(r.ttl) ||
      r.ttl < 0
    )
      continue;
    const address = family === 4 ? r.address + ':' + target.port : '[' + r.address + ']:' + target.port;
    result.push({ address, ttl: r.ttl });
    if (result.length === LIMIT.addresses) break;
  }
  return result;
}
class SrvDiscovery {
  constructor(
    zone,
    { makeResolver = () => new Resolver({ timeout: 800, tries: 1 }), now = Date.now, deadlineMs = 1500 } = {}
  ) {
    this.zone = normalizeZone(zone);
    this.makeResolver = makeResolver;
    this.now = now;
    this.deadlineMs = deadlineMs;
    this.cache = new Map();
    this.pending = new Map();
    this.closed = false;
  }
  async lookup(id) {
    if (!this.zone || this.closed) return [];
    const name = recordName(id, this.zone),
      entry = this.cache.get(id);
    if (entry?.expires > this.now()) return [...entry.addresses];
    if (entry) this.cache.delete(id);
    if (this.pending.has(id)) return [...(await this.pending.get(id).promise)];
    if (this.pending.size >= LIMIT.pending) return [];
    let resolver;
    try {
      resolver = this.makeResolver();
    } catch {
      return [];
    }
    const task = this.resolve(resolver, name)
      .then((rows) => {
        const addresses = [...new Set(rows.map((r) => r.address))].slice(0, LIMIT.addresses);
        const age = rows.length
          ? Math.min(LIMIT.positiveMs, ...rows.map((r) => r.ttl * 1000))
          : LIMIT.negativeMs;
        if (age && !this.closed) {
          if (this.cache.size >= LIMIT.cache) this.cache.delete(this.cache.keys().next().value);
          this.cache.set(id, { addresses, expires: this.now() + age });
        }
        return addresses;
      })
      .finally(() => this.pending.delete(id));
    this.pending.set(id, { promise: task, resolver });
    return [...(await task)];
  }
  async resolve(resolver, name) {
    const partial = [];
    let timer,
      expired = false;
    try {
      const query = (async () => {
        const records = ranked(await resolver.resolveSrv(name));
        if (expired || this.closed) return;
        await Promise.allSettled(
          records.flatMap((record, index) =>
            [4, 6].map(async (family, n) => {
              partial[2 * index + n] = await familyAddresses(resolver, record, family);
            })
          )
        );
      })();
      await Promise.race([
        query,
        new Promise((resolve) => {
          timer = setTimeout(() => {
            expired = true;
            resolver.cancel();
            resolve();
          }, this.deadlineMs);
        }),
      ]);
    } catch {
    } finally {
      clearTimeout(timer);
    }
    // Preserve completed families if another query timed out. Interleave targets and families.
    const rows = [];
    for (let i = 0; i < LIMIT.addresses; i++)
      for (const addresses of partial) if (addresses?.[i]) rows.push(addresses[i]);
    return rows;
  }
  close() {
    this.closed = true;
    for (const { resolver } of this.pending.values()) resolver.cancel();
    this.cache.clear();
  }
}
module.exports = { SrvDiscovery, normalizeZone, recordName };
