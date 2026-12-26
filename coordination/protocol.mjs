export const domains = Object.freeze({
  claim: 'turkcord.directory.claim.v1',
  directory: 'turkcord.directory.v1',
  unpublish: 'turkcord.directory.unpublish.v1',
  invite: 'turkcord.directory.invite.v1',
  socket: 'turkcord.relay.socket.v1',
  packet: 'turkcord.relay.packet.v1',
});
export const limits = Object.freeze({
  publishTTL: 24 * 3600000,
  inviteTTL: 48 * 3600000,
  proofSkew: 120000,
  cipherBytes: 256 * 1024,
  maxLink: 360000,
  bodyBytes: 370000,
  records: 1024,
  invites: 128,
  invitesPerOwner: 24,
  nonces: 2048,
  sockets: 64,
});
const HEX = /^[a-f0-9]{64}$/;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/;
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const encoder = new TextEncoder();
export const endpoint = (id) => typeof id === 'string' && HEX.test(id);
export const shortCode = (value) => typeof value === 'string' && CODE.test(value);
export const canonical = (value) => encoder.encode(JSON.stringify(value));
export function b64url(value, minimum, maximum) {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil((maximum * 4) / 3) ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length % 4 === 1
  )
    return false;
  const bytes = Math.floor((value.length * 3) / 4);
  if (bytes < minimum || bytes > maximum) return false;
  const remainder = value.length % 4,
    index = BASE64URL.indexOf(value.at(-1));
  return remainder === 2 ? index % 16 === 0 : remainder === 3 ? index % 4 === 0 : true;
}
function decode(value) {
  const base = value.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(base + '='.repeat((4 - (base.length % 4)) % 4)), (character) =>
    character.charCodeAt(0)
  );
}
export async function verify(id, body, signature) {
  if (!endpoint(id) || !b64url(signature, 64, 64)) return false;
  try {
    const raw = Uint8Array.from(id.match(/../g), (part) => parseInt(part, 16));
    const key = await crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, decode(signature), canonical(body));
  } catch {
    return false;
  }
}
export async function friendCode(id) {
  if (!endpoint(id)) throw Error('invalid_id');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(id)));
  let value = 0n;
  for (const byte of hash.slice(0, 8)) value = value * 256n + BigInt(byte);
  value >>= 4n;
  let code = '';
  for (let i = 0; i < 12; i++) {
    code = CROCKFORD[Number(value & 31n)] + code;
    value >>= 5n;
  }
  return code;
}
const time = (n) => Number.isSafeInteger(n) && n > 0;
export function claimValid(body, now) {
  return (
    Array.isArray(body) &&
    body.length === 4 &&
    body[0] === domains.claim &&
    endpoint(body[1]) &&
    typeof body[2] === 'string' &&
    /^[a-z0-9._]{2,32}$/.test(body[2]) &&
    time(body[3]) &&
    Math.abs(now - body[3]) <= limits.proofSkew
  );
}
const expiration = (issued, expires, now, ttl) =>
  time(issued) &&
  time(expires) &&
  issued <= now + limits.proofSkew &&
  expires > now &&
  expires > issued &&
  expires - issued <= ttl;
const cleanName = (value) =>
  typeof value === 'string' &&
  value.length >= 1 &&
  value.length <= 60 &&
  value.trim() === value &&
  !/[\u0000-\u001f\u007f]/u.test(value);
export function relayAllowed(value, extra = []) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 253) return false;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.pathname !== '/' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return false;
    return (
      /^[a-z0-9-]+\.relay\.(?:n0\.iroh\.link|iroh\.network)\.?$/i.test(url.hostname) ||
      extra.some((origin) => url.origin === origin)
    );
  } catch {
    return false;
  }
}
export function publishValid(body, now = Date.now(), allowedRelays = []) {
  if (!Array.isArray(body) || body.length !== 7) return false;
  const [domain, id, username, name, address, issued, expires] = body;
  return (
    domain === domains.directory &&
    endpoint(id) &&
    typeof username === 'string' &&
    /^[a-z0-9._]{2,32}$/.test(username) &&
    cleanName(name) &&
    address &&
    typeof address === 'object' &&
    !Array.isArray(address) &&
    Object.keys(address).length === 4 &&
    address.v === 1 &&
    address.id === id &&
    Array.isArray(address.direct) &&
    address.direct.length === 0 &&
    relayAllowed(address.relay, allowedRelays) &&
    expiration(issued, expires, now, limits.publishTTL)
  );
}
export function inviteValid(body, now = Date.now()) {
  if (!Array.isArray(body) || body.length !== 7) return false;
  const [domain, owner, recipient, code, issued, expires, link] = body;
  const prefix = 'turkcord://join/v1/';
  return (
    domain === domains.invite &&
    endpoint(owner) &&
    endpoint(recipient) &&
    owner !== recipient &&
    shortCode(code) &&
    expiration(issued, expires, now, limits.inviteTTL) &&
    typeof link === 'string' &&
    link.length <= limits.maxLink &&
    link.startsWith(prefix) &&
    b64url(link.slice(prefix.length), 64, limits.maxLink)
  );
}
export function unpublishValid(body, now = Date.now()) {
  return (
    Array.isArray(body) &&
    body.length === 3 &&
    body[0] === domains.unpublish &&
    endpoint(body[1]) &&
    time(body[2]) &&
    Math.abs(now - body[2]) <= limits.proofSkew
  );
}
export function socketProofValid(body, now = Date.now()) {
  if (!Array.isArray(body) || body.length !== 4) return false;
  const [domain, id, nonce, issued] = body;
  return (
    domain === domains.socket &&
    endpoint(id) &&
    b64url(nonce, 16, 48) &&
    time(issued) &&
    Math.abs(now - issued) <= limits.proofSkew
  );
}
export function packetValid(from, message) {
  return (
    endpoint(from) &&
    message &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    Object.keys(message).length === 5 &&
    message.type === 'packet' &&
    endpoint(message.to) &&
    from !== message.to &&
    typeof message.mid === 'string' &&
    /^[A-Za-z0-9_-]{16,80}$/.test(message.mid) &&
    b64url(message.cipher, 48, limits.cipherBytes) &&
    b64url(message.signature, 64, 64)
  );
}
export const packetBody = (from, message) => [domains.packet, from, message.to, message.mid, message.cipher];
