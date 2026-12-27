'use strict';
const { msg } = require('./app/locale-format.mjs');
const { sign, verify } = require('node:crypto');
const { digest, publicKey } = require('./peer-contract.cjs');
function clean(value) {
  if (!value || typeof value !== 'object') throw Error(msg('Profil okunamadı.'));
  function text(v, max) {
    return typeof v === 'string' ? v.replace(/[\x00-\x08\x0b-\x1f]/g, '').slice(0, max) : '';
  }
  function picture(url, max) {
    if (!url) return '';
    if (
      typeof url !== 'string' ||
      url.length > max ||
      !/^data:image\/(webp|png|jpeg|gif);base64,[A-Za-z0-9+/]+=*$/.test(url)
    )
      throw Error(msg('Profil görseli çok büyük veya geçersiz.'));
    return url;
  }
  return {
    name: text(value.name, 60),
    username: text(value.username, 32),
    bio: text(value.bio, 190),
    pronouns: text(value.pronouns, 40),
    avatar: picture(value.avatar, 48000),
    banner: picture(value.banner, 96000),
    color: /^#[0-9a-f]{6}$/i.test(value.color) ? value.color : '#5667a9',
    effect: ['aurora', 'sparkle'].includes(value.effect) ? value.effect : 'none',
    decoration: ['orbit', 'leaf', 'stars'].includes(value.decoration) ? value.decoration : 'none',
  };
}
function bytes(id, rev, data) {
  return Buffer.from(JSON.stringify(['turkcord.profile.v1', id, rev, data]));
}
function publish(manager, input) {
  const data = clean(input),
    prior = manager.get('selfProfile');
  if (prior?.id === manager.ledger.id && JSON.stringify(data) === JSON.stringify(prior.data)) return;
  const id = manager.ledger.id,
    rev = Math.max(Date.now(), (prior?.rev || 0) + 1),
    payload = bytes(id, rev, data);
  manager.set('selfProfile', {
    id,
    rev,
    data,
    tag: digest(payload),
    sig: sign(null, payload, manager.ledger.signingKey()).toString('base64'),
  });
}
function verifiedProfile(id, doc) {
  if (
    doc?.id !== id ||
    !Number.isSafeInteger(doc.rev) ||
    doc.rev <= 0 ||
    doc.rev > Date.now() + 300000 ||
    typeof doc.sig !== 'string' ||
    doc.sig.length !== 88
  )
    return;
  const data = clean(doc.data),
    payload = bytes(id, doc.rev, data);
  if (digest(payload) !== doc.tag || !verify(null, payload, publicKey(id), Buffer.from(doc.sig, 'base64')))
    return;
  return data;
}
function receive(manager, id, doc) {
  const prior = manager.get('profile/' + id);
  if (prior && prior.rev >= doc?.rev) return;
  const data = verifiedProfile(id, doc);
  if (!data) return;
  manager.set('profile/' + id, { rev: doc.rev, tag: doc.tag, data });
  manager.emitUpdate();
}
module.exports = { publish, receive, verifiedProfile };
