'use strict';
const { msg } = require('./app/locale-format.mjs');
const { sign, verify } = require('node:crypto');
const { deflateRawSync, inflateRawSync } = require('node:zlib');
const sodium = require('./vendor/peer-mail/wrappers.cjs');
const { endpoint, publicKey } = require('./peer-contract.cjs');
const { roomId } = require('./peer-rooms.cjs');

const PREFIX = 'turkcord://join/v1/',
  DOMAIN = 'turkcord.space.invite.v1';
const TTL = 48 * 3600000,
  MAX_DOCS = 32,
  MAX_RAW = 192 * 1024,
  MAX_LINK = 360000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const check = (ok, message) => {
  if (!ok) throw Error(message || msg('Davet bağlantısı geçersiz.'));
};
const bytes = (value) => Buffer.from(JSON.stringify(value));

// Each page stands on its own. Only the chosen page's documents are serialized.
function grantPages(store, id, to) {
  const pages = [];
  let page = [],
    size = 2;
  for (const entry of store.db
    .prepare('SELECT scope,length(CAST(doc AS BLOB)) AS bytes FROM rooms ORDER BY scope')
    .iterate()) {
    const row = store.rows.get(entry.scope),
      p = row.policy;
    if (
      !row.accepted ||
      p.owner !== store.ledger.id ||
      p.type === 'group' ||
      roomId(p.owner, p.source) !== id ||
      !p.members.some(([who]) => who === to)
    )
      continue;
    check(
      entry.bytes + 2 <= MAX_RAW,
      msg('Kanal belgesi bağlantı sınırını aşıyor. Doğrudan davetin eşe ulaştığında kullanılabilir.')
    );
    if (page.length === MAX_DOCS || (page.length && size + entry.bytes + 1 > MAX_RAW)) {
      pages.push(page);
      page = [];
      size = 2;
    }
    page.push(row);
    size += entry.bytes + 1;
  }
  if (page.length) pages.push(page);
  return pages;
}
async function createInvite(store, { id, recipient, page = 0 } = {}, now = Date.now()) {
  await sodium.ready;
  const ledger = store.ledger;
  check(
    UUID.test(id) && endpoint(recipient) && ledger.trusted(recipient),
    msg('Davet için onaylanmış bir arkadaş seç.')
  );
  check(Number.isSafeInteger(page) && page >= 0);
  const pages = grantPages(store, id, recipient);
  check(pages[page]?.length, msg('Bu arkadaş için paylaşılabilir kanal yok.'));
  const docs = pages[page].map(({ policy, signature }) => ({ policy, signature }));
  const raw = bytes(docs);
  check(raw.length <= MAX_RAW);
  const choice = store.participation.get(id, recipient)?.seq || 0;
  const expires = now + TTL;
  const body = [
    DOMAIN,
    ledger.id,
    recipient,
    ledger.generation(recipient),
    id,
    now,
    expires,
    choice,
    page,
    pages.length,
    deflateRawSync(raw).toString('base64url'),
  ];
  const signature = sign(null, bytes(body), ledger.signingKey()).toString('base64url');
  const target = sodium.crypto_sign_ed25519_pk_to_curve25519(Buffer.from(recipient, 'hex'));
  const link =
    PREFIX + Buffer.from(sodium.crypto_box_seal(bytes([body, signature]), target)).toString('base64url');
  check(link.length <= MAX_LINK);
  return { link, page, pages: pages.length, channels: docs.length, expires };
}
async function importInvite(store, link, now = Date.now()) {
  await sodium.ready;
  check(typeof link === 'string' && link.length <= MAX_LINK && link.startsWith(PREFIX));
  const encoded = link.slice(PREFIX.length);
  check(encoded.length > 64 && /^[a-zA-Z0-9_-]+$/.test(encoded));
  const cipher = Buffer.from(encoded, 'base64url');
  check(cipher.toString('base64url') === encoded);
  const ledger = store.ledger,
    seed = ledger.transportSeed();
  let pair, secret, clear, packet;
  try {
    pair = sodium.crypto_sign_seed_keypair(seed);
    secret = sodium.crypto_sign_ed25519_sk_to_curve25519(pair.privateKey);
    const pub = sodium.crypto_sign_ed25519_pk_to_curve25519(pair.publicKey);
    clear = sodium.crypto_box_seal_open(cipher, pub, secret);
    packet = JSON.parse(Buffer.from(clear.buffer, clear.byteOffset, clear.byteLength).toString('utf8'));
  } catch {
    throw Error(msg('Bu davet bu kimliğe ait değil veya bağlantı eksik.'));
  } finally {
    seed.fill(0);
    if (pair) sodium.memzero(pair.privateKey);
    if (secret) sodium.memzero(secret);
    if (clear) sodium.memzero(clear);
  }
  check(Array.isArray(packet) && packet.length === 2);
  const [body, signature] = packet;
  check(
    Array.isArray(body) &&
      body.length === 11 &&
      typeof signature === 'string' &&
      /^[a-zA-Z0-9_-]{86}$/.test(signature)
  );
  const [domain, owner, to, generation, id, issued, expires, choice, page, pages, compressed] = body;
  check(
    domain === DOMAIN &&
      endpoint(owner) &&
      to === ledger.id &&
      UUID.test(id) &&
      ledger.trusted(owner) &&
      generation === ledger.generation(owner),
    msg('Davet, güncel ve onaylanmış bir arkadaşlığa ait olmalı.')
  );
  check(
    Number.isSafeInteger(issued) &&
      issued > 0 &&
      issued <= now + 300000 &&
      Number.isSafeInteger(expires) &&
      expires - issued === TTL &&
      expires > now,
    msg('Davetin süresi dolmuş veya cihaz saati yanlış.')
  );
  check(
    Number.isSafeInteger(choice) &&
      choice >= 0 &&
      Number.isInteger(pages) &&
      pages >= 1 &&
      pages <= 2048 &&
      Number.isInteger(page) &&
      page >= 0 &&
      page < pages
  );
  check(typeof compressed === 'string' && /^[a-zA-Z0-9_-]+$/.test(compressed));
  check(
    verify(null, bytes(body), publicKey(owner), Buffer.from(signature, 'base64url')),
    msg('Alan sahibinin davet imzası geçersiz.')
  );
  const docs = JSON.parse(
    inflateRawSync(Buffer.from(compressed, 'base64url'), { maxOutputLength: MAX_RAW }).toString('utf8')
  );
  check(Array.isArray(docs) && docs.length > 0 && docs.length <= MAX_DOCS);
  store.importInvitation(owner, id, choice, docs);
  return id;
}
module.exports = { PREFIX, TTL, MAX_LINK, createInvite, importInvite };
