'use strict';
const createMdns = require('multicast-dns');
const { isIPv4 } = require('node:net');
const { ID } = require('./contract.cjs');
const service = '_turkcord._udp.local';
const TTL_SECONDS = 60;

// DNS-SD only yields address candidates. QUIC verifies the complete claimed public key.
function discover(id, port, onCandidate, onError) {
  const dns = createMdns();
  const host = id.slice(0, 24) + '.local';
  const instance = id.slice(0, 24) + '.' + service;
  let lastAnnouncement = 0;
  let destroyed = false;
  function announce() {
    if (destroyed || Date.now() - lastAnnouncement < 900) return;
    lastAnnouncement = Date.now();
    dns.respond({
      answers: [{ name: service, type: 'PTR', ttl: TTL_SECONDS, data: instance }],
      additionals: [
        {
          name: instance,
          type: 'SRV',
          ttl: TTL_SECONDS,
          data: { port, target: host, priority: 0, weight: 0 },
        },
        { name: instance, type: 'TXT', ttl: TTL_SECONDS, data: [Buffer.from('id=' + id)] },
      ],
    });
  }
  dns.on('error', () => onError('LAN discovery unavailable'));
  dns.on('query', (data) => {
    if (data.questions.some((q) => q.name === service && (q.type === 'PTR' || q.type === 'ANY'))) announce();
  });
  dns.on('response', (data, origin) => {
    if (!isIPv4(origin.address) || origin.port !== 5353) return;
    const ptr = data.answers.find((r) => r.type === 'PTR' && r.name === service && r.ttl > 0);
    if (!ptr) return;
    const srv = data.additionals.find((r) => r.type === 'SRV' && r.name === ptr.data);
    const txt = data.additionals.find((r) => r.type === 'TXT' && r.name === ptr.data);
    if (!srv?.data?.port || !Array.isArray(txt?.data)) return;
    const identity = txt.data[0]?.toString('ascii');
    if (!identity?.startsWith('id=')) return;
    const peer = identity.slice(3);
    if (!ID.test(peer) || peer === id || ptr.data !== peer.slice(0, 24) + '.' + service) return;
    onCandidate(peer, origin.address + ':' + srv.data.port, TTL_SECONDS * 1000);
  });
  function search() {
    if (!destroyed) dns.query(service, 'PTR');
  }
  let followup;
  dns.on('ready', () => {
    search();
    announce();
    // Recover simultaneous startup when the first multicast announcement preceded a listener.
    followup = setTimeout(() => {
      search();
      announce();
    }, 1100);
  });
  const timer = setInterval(() => {
    search();
    announce();
  }, 25000);
  return {
    close() {
      destroyed = true;
      clearInterval(timer);
      clearTimeout(followup);
      try {
        dns.destroy();
      } catch {}
    },
    search,
  };
}
module.exports = { discover };
