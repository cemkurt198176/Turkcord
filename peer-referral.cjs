'use strict';
const { msg } = require('./app/locale-format.mjs');
const { randomUUID, sign, verify } = require('node:crypto');
const { endpoint, publicKey } = require('./peer-contract.cjs');
const DURATION = 15 * 60 * 1000;
const uuid = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const bytes = (fields) => Buffer.from(JSON.stringify(['turkcord.introduction.v1', ...fields]));
function issue(ledger, requester, recipient, now = Date.now()) {
  const source = ledger.generation(requester),
    target = ledger.generation(recipient);
  if (!source || !target || requester === recipient)
    throw Error(msg('Tanıştırmak için iki farklı, onaylanmış arkadaş seç.'));
  const fields = [ledger.id, requester, recipient, source, target, now, randomUUID()];
  const signature = sign(null, bytes(fields), ledger.signingKey()).toString('base64url');
  const token = Buffer.from(JSON.stringify([...fields, signature])).toString('base64url');
  return 'turkcord:friend:' + recipient + '#i.' + token;
}
function inspect(ledger, token, requester, recipient, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.toString('base64url') !== token) return null;
    const fields = JSON.parse(raw);
    if (!Array.isArray(fields) || fields.length !== 8) return null;
    const signature = fields.pop(),
      [issuer, from, to, source, target, at, nonce] = fields;
    if (
      ![issuer, from, to].every(endpoint) ||
      new Set([issuer, from, to]).size !== 3 ||
      from !== requester ||
      to !== recipient ||
      ![source, target, nonce].every(uuid) ||
      !Number.isSafeInteger(at) ||
      at < 0 ||
      now < at - 30000 ||
      now >= at + DURATION ||
      typeof signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature)
    )
      return null;
    const generation = ledger.generation(issuer);
    if (!generation || generation !== (ledger.id === from ? source : ledger.id === to ? target : null))
      return null;
    const sig = Buffer.from(signature, 'base64url');
    if (sig.toString('base64url') !== signature || !verify(null, bytes(fields), publicKey(issuer), sig))
      return null;
    return { issuer, nonce, expires: at + DURATION };
  } catch {
    return null;
  }
}
module.exports = { issue, inspect, DURATION };
