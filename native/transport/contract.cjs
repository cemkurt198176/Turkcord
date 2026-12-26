'use strict';
const { isIP } = require('node:net');
const { normalizeZone } = require('./srv-discovery.cjs');
const ALPN = Buffer.from('turkcord/peer/1');
const MAX_PACKET = 256 * 1024;
const MAX_CONNECTIONS = 64;
const ID = /^[0-9a-f]{64}$/;
function packetBytes(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a packet object');
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_PACKET) throw new Error('Packet is too large');
  return bytes;
}
function socketAddress(value) {
  if (typeof value !== 'string' || value.length > 100) return false;
  const match = /^(?:\[([^\]]+)\]|([0-9.]+)):([1-9][0-9]{0,4})$/.exec(value);
  return Boolean(match && isIP(match[1] || match[2]) && Number(match[3]) <= 65535);
}
function relayUrl(value) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error('Expected an HTTPS relay origin');
  return url.href;
}
function config(input = {}) {
  let relayMode = input.relayMode ?? 'default';
  if (!['default', 'disabled'].includes(relayMode)) {
    if (!Array.isArray(relayMode) || relayMode.length < 1 || relayMode.length > 8)
      throw new Error('Invalid relay mode');
    relayMode = [...new Set(relayMode.map(relayUrl))];
  }
  return {
    relayMode,
    mdns: input.mdns !== false,
    discovery: input.discovery !== false,
    dnsZone: normalizeZone(input.dnsZone),
  };
}
function destination(id, address) {
  if (!ID.test(id)) throw new Error('Invalid endpoint identity');
  if (address == null) return { v: 1, id, direct: [], relay: null };
  if (
    address.v !== 1 ||
    address.id !== id ||
    !Array.isArray(address.direct) ||
    address.direct.length > 16 ||
    !address.direct.every(socketAddress)
  )
    throw new Error('Invalid peer address');
  return { v: 1, id, direct: address.direct, relay: address.relay ? relayUrl(address.relay) : null };
}
module.exports = { ALPN, MAX_PACKET, MAX_CONNECTIONS, ID, config, packetBytes, socketAddress, destination };
