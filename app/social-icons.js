import { msg, t } from './i18n.js';
const paths = {
  copy: 'M8 8h12v13H8z M5 16H3V3h12v2',
  friends:
    'M2 19v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2 M16 12c3 0 5 2 5 5v2 M8 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M16 4a3 3 0 1 1 0 6',
  userplus: 'M3 19v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2 M9 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M18 6v8 M14 10h8',
  shop: 'M4 10v10h16V10 M3 7l2-4h14l2 4v3a3 3 0 0 1-4 2 3 3 0 0 1-5 0 3 3 0 0 1-5 0 3 3 0 0 1-4-2z M9 20v-6h5v6',
  star: 'm12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z',
  compass: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20 M16 8l-3 6-5 2 3-6z',
  plus: 'M12 4v16 M4 12h16',
  hash: 'M9 3 6 21 M17 3l-3 18 M3 9h18 M2 15h18',
  voice: 'M3 9h4l5-5v16l-5-5H3z M16 8c3 2 3 6 0 8 M18 4c6 4 6 12 0 16',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  close: 'm5 5 14 14 M19 5 5 19',
  event: 'M3 6h18v15H3z M3 10h18 M7 3v5 M17 3v5',
  boost: 'm12 2 7 6v8l-7 6-7-6V8z M12 7l3 3v4l-3 3-3-3v-4z',
  thread: 'M3 4h16v12h-8l-5 4v-4H3z M7 8h8 M7 11h6',
  bell: 'M5 16l2-3V9a5 5 0 0 1 10 0v4l2 3v1H5z M10 20h4',
  pin: 'm10 3 9 8-3 1-2 5-4-4-6 7 5-8-4-4 4-2z',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14 M15 15l6 6',
  smile: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20 M7 14q5 6 10 0 M8 8v1 M16 8v1',
  sticker: 'M3 4h18v9l-8 8H3z M13 21v-8h8',
  gif: 'M2 5h20v14H2z',
  send: 'M2 3l20 9-20 9 4-9z M6 12h12',
  settings:
    'm9 3 1-1h4l1 3 4 1 2 4-2 2 1 4-3 3-3-1-2 3-4-1-1-3-3-1-1-4 2-2-1-4 3-2z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  chat: 'M3 4h18v13H9l-6 4z',
  more: 'M4 12h.2 M12 12h.2 M20 12h.2',
  check: 'm4 12 5 6L20 6',
  reply: 'm9 4-7 7 7 6v-4c6 0 10 2 13 6-1-8-5-11-13-11z',
  forward: 'M15 4l7 7-7 6v-4c-6 0-10 2-13 6 1-8 5-11 13-11z',
  call: 'm4 3 4-1 3 6-3 3c1 3 3 5 6 6l3-3 6 3-1 4c-2 3-9 0-14-5S1 5 4 3z',
  camera: 'M2 5h13v14H2z M15 10l7-4v12l-7-4z',
  forum: 'M2 3h15v11H8l-5 4v-4H2z M8 17h8l5 4V8',
  announcement: 'M3 9h5l11-5v15L8 14H3z M6 14l2 6h3l-2-6',
  clip: 'm8 14 8-8q3-3 5 0 1 2-1 4L9 21q-4 3-7-1-2-3 1-6L15 2',
  person: 'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M3 21v-2c0-7 18-7 18 0v2z',
  stage: 'M12 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M7 18v-2a5 5 0 0 1 10 0v2 M4 6q-5 5 0 10 M20 6q5 5 0 10',
  book: 'M3 3h8l1 2 1-2h8v16h-7l-2 2-2-2H3z',
  logout: 'M9 3H3v18h6 M8 12h14 m-6-6 6 6-6 6',
  shield: 'm12 2 9 4-2 9q-3 5-7 7-4-2-7-7L3 6z',
};
export const x = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
export function icon(name, size = 20) {
  return (
    '<svg class="sh-glyph" aria-hidden="true" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' +
    (name === 'more' ? 3.6 : 1.9) +
    '" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    (paths[name] || paths.chat) +
    '"/></svg>'
  );
}
export const statuses = {
  online: msg('Çevrim içi'),
  idle: msg('Boşta'),
  dnd: msg('Rahatsız Etmeyin'),
  offline: msg('Çevrim dışı'),
};
export function avatar(person, size = 36, status = true) {
  const color = /^#[0-9a-f]{6}$/i.test(person?.color) ? person.color : '#616c8c';
  const n = Array.from(person?.id || 's').reduce((n, c) => n + c.charCodeAt(0), 0);
  const hats = [
    '<path d="M7 17q4-13 18-8l2 7-10-4-8 6z"/>',
    '<path d="M6 17 10 5l8 3 6-2 2 12-10-6z"/>',
    '<path d="M6 16q0-12 11-11 10 0 10 14l-6-7-8-2z"/>',
  ];
  const deco = ['leaf', 'orbit', 'stars'].includes(person?.decoration) ? ' sh-av-' + person.decoration : '';
  const image = /^data:image\/(png|jpeg|webp|gif);base64,/i.test(person?.avatar || '')
    ? '<img alt="" src="' + x(person.avatar) + '">'
    : '';
  return (
    '<span class="sh-avatar' +
    deco +
    '" aria-hidden="true" style="--av:' +
    color +
    ';--av-size:' +
    size +
    'px">' +
    (image ||
      '<svg viewBox="0 0 32 32"><circle cx="26" cy="4" r="13" fill="#ffffff38"/><path d="M1 34q2-12 15-12t16 12" fill="#292a40"/><path d="M12 18v7q4 5 8 0v-7" fill="#e1ae90"/><ellipse cx="16" cy="15" rx="8" ry="9" fill="' +
        ['#ffdbc2', '#eac3a0', '#d3a384'][n % 3] +
        '"/><g fill="#413a49">' +
        hats[n % 3] +
        '</g><path d="M13 16v1m7-1v1" stroke="#483548" stroke-width="1.5" stroke-linecap="round"/></svg>') +
    (status ? '<i class="s-' + x(person?.status || 'offline') + '"></i>' : '') +
    '</span>'
  );
}
const stickerLabels = { moon: msg('İyi geceler'), sprout: msg('Merhaba'), spark: msg('Harika!'), wave: msg('Selam!') };

export function sticker(code) {
  const id = Object.hasOwn(stickerLabels, code) ? code : 'wave';
  const label = t(stickerLabels[id]);
  return `<span role="img" class="sh-sticker sh-sticker-${id}" aria-label="${label}"><i aria-hidden="true"></i><b aria-hidden="true">${label}</b></span>`;
}

// Row order matches the 4 × 4 sheet. Only the Unicode value crosses the wire.
const reactions = new Map(
  [
    ['👋', msg('El salla')],
    ['✨', msg('Parıltı')],
    ['❤️', msg('Kırmızı kalp')],
    ['👍', msg('Beğendim')],
    ['🎉', msg('Kutlama')],
    ['🌿', msg('Yaprak')],
    ['😂', msg('Gülmekten ağlıyorum')],
    ['👏', msg('Alkış')],
    ['🎮', msg('Oyun')],
    ['💙', msg('Mavi kalp')],
    ['🤔', msg('Düşünüyorum')],
    ['🔥', msg('Alev')],
    ['🌙', msg('Hilal')],
    ['🎧', msg('Kulaklık')],
    ['🐈', msg('Kedi')],
    ['👀', msg('Gözler')],
  ].map(([value, label], index) => [
    value,
    { label, x: ((index % 4) * 100) / 3, y: (Math.floor(index / 4) * 100) / 3 },
  ])
);

export const reactionGlyphs = Array.from(reactions.keys());

export function reactionArt(value) {
  const art = reactions.get(value === '❤' ? '❤️' : value);
  if (!art) return x(value);
  return `<span class="sh-reaction-art" role="img" aria-label="${x(t(art.label))}" title="${x(t(art.label))}" style="background-position:${art.x}% ${art.y}%"><span aria-hidden="true">${value}</span></span>`;
}
