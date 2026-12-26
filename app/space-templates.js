import { t, msg } from './i18n.js';
// Ordered by the server creation dialog. A template creates only empty channels.
export const spaceTemplates = [
  { id: 'custom', name: msg('Kendim Oluşturayım'), icon: 'plus', text: [msg('genel')], voice: [msg('Genel')] },
  {
    id: 'gaming',
    name: msg('Oyun'),
    icon: 'gamepad-2',
    text: [msg('genel'), msg('klipler-ve-öne-çıkanlar')],
    voice: [msg('Lobi'), msg('Oyun')],
  },
  {
    id: 'friends',
    name: msg('Arkadaşlar'),
    icon: 'users',
    text: [msg('genel'), msg('oyunlar'), msg('müzik')],
    voice: [msg('Sohbet'), msg('Yayın Odası')],
  },
  {
    id: 'study',
    name: msg('Çalışma Grubu'),
    icon: 'pencil',
    text: [
      msg('karşılama-ve-kurallar'),
      msg('notlar-ve-kaynaklar'),
      msg('genel'),
      msg('ödev-yardımı'),
      msg('çalışma-planı'),
      msg('konu-dışı'),
    ],
    voice: [msg('Sohbet'), msg('Çalışma Odası 1'), msg('Çalışma Odası 2')],
  },
  {
    id: 'school',
    name: msg('Okul Kulübü'),
    icon: 'house',
    text: [msg('karşılama-ve-kurallar'), msg('duyurular'), msg('genel'), msg('toplantı-planları'), msg('konu-dışı')],
    voice: [msg('Sohbet'), msg('Toplantı Odası 1'), msg('Toplantı Odası 2')],
  },
  {
    id: 'creators',
    name: msg('Sanatçılar ve İçerik Üreticileri'),
    icon: 'palette',
    text: [msg('karşılama-ve-kurallar'), msg('duyurular'), msg('genel'), msg('etkinlikler'), msg('fikirler-ve-geribildirim')],
    voice: [msg('Sohbet'), msg('Topluluk Sohbeti'), msg('Yayın Odası')],
  },
  {
    id: 'community',
    name: msg('Yerel Topluluk'),
    icon: 'compass',
    text: [msg('karşılama-ve-kurallar'), msg('duyurular'), msg('kaynaklar'), msg('genel'), msg('toplantı-planları'), msg('konu-dışı')],
    voice: [msg('Sohbet'), msg('Toplantı Odası')],
  },
];

export function roomFromTemplate(templateId, audience) {
  const template = spaceTemplates.find((t) => t.id === templateId);
  if (!template) throw Error(t('Sunucu şablonu bulunamadı.'));
  const channels = [];
  for (const type of ['text', 'voice'])
    for (const name of template[type]) channels.push({ id: crypto.randomUUID(), type, name: t(name) });
  return {
    owner: 'me',
    members: ['me'],
    channels,
    roles: [],
    assignments: {},
    audience: audience || 'unspecified',
    templateId,
  };
}

// A reusable template carries structure and permission settings. Hooks, invites,
// members, messages, and threads belong to the space that created them.
export function snapshotSpace(room) {
  const channels = room.channels
    .filter((ch) => ch.type !== 'thread' && !ch.parent)
    .map((ch) => {
      const row = {};
      for (const prop of [
        'id',
        'name',
        'type',
        'categoryId',
        'categorySynced',
        'topic',
        'slowMode',
        'readOnly',
        'private',
        'viewerRoles',
        'speakerRoles',
      ])
        if (Object.hasOwn(ch, prop)) row[prop] = structuredClone(ch[prop]);
      return row;
    });
  return {
    channels,
    defaultCategories: structuredClone(room.defaultCategories || {}),
    categories: structuredClone(room.categories || []),
    roles: structuredClone(room.roles || []),
    everyone: structuredClone(room.everyone || {}),
  };
}

export function instantiateSpace(template) {
  const room = snapshotSpace(template);
  const freshIds = (rows) => new Map(rows.map((row) => [row.id, crypto.randomUUID()]));
  const roleIds = freshIds(room.roles),
    categoryIds = freshIds(room.categories);
  for (const role of room.roles) role.id = roleIds.get(role.id);
  for (const group of room.categories) group.id = categoryIds.get(group.id);
  for (const channel of room.channels) {
    channel.id = crypto.randomUUID();
    if (channel.categoryId && !['text', 'voice'].includes(channel.categoryId))
      channel.categoryId = categoryIds.get(channel.categoryId) || '';
  }
  for (const record of [...room.channels, ...room.categories, ...Object.values(room.defaultCategories)]) {
    for (const key of ['viewerRoles', 'speakerRoles'])
      if (record[key]) record[key] = record[key].map((id) => roleIds.get(id)).filter(Boolean);
  }
  return { ...room, members: ['me'], owner: 'me', assignments: {} };
}
