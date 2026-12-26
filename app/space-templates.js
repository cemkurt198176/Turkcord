// Ordered by the server creation dialog. A template creates only empty channels.
export const spaceTemplates = [
  { id: 'custom', name: 'Kendim Oluşturayım', icon: 'plus', text: ['genel'], voice: ['Genel'] },
  {
    id: 'gaming',
    name: 'Oyun',
    icon: 'gamepad-2',
    text: ['genel', 'klipler-ve-öne-çıkanlar'],
    voice: ['Lobi', 'Oyun'],
  },
  {
    id: 'friends',
    name: 'Arkadaşlar',
    icon: 'users',
    text: ['genel', 'oyunlar', 'müzik'],
    voice: ['Sohbet', 'Yayın Odası'],
  },
  {
    id: 'study',
    name: 'Çalışma Grubu',
    icon: 'pencil',
    text: [
      'karşılama-ve-kurallar',
      'notlar-ve-kaynaklar',
      'genel',
      'ödev-yardımı',
      'çalışma-planı',
      'konu-dışı',
    ],
    voice: ['Sohbet', 'Çalışma Odası 1', 'Çalışma Odası 2'],
  },
  {
    id: 'school',
    name: 'Okul Kulübü',
    icon: 'house',
    text: ['karşılama-ve-kurallar', 'duyurular', 'genel', 'toplantı-planları', 'konu-dışı'],
    voice: ['Sohbet', 'Toplantı Odası 1', 'Toplantı Odası 2'],
  },
  {
    id: 'creators',
    name: 'Sanatçılar ve İçerik Üreticileri',
    icon: 'palette',
    text: ['karşılama-ve-kurallar', 'duyurular', 'genel', 'etkinlikler', 'fikirler-ve-geribildirim'],
    voice: ['Sohbet', 'Topluluk Sohbeti', 'Yayın Odası'],
  },
  {
    id: 'community',
    name: 'Yerel Topluluk',
    icon: 'compass',
    text: ['karşılama-ve-kurallar', 'duyurular', 'kaynaklar', 'genel', 'toplantı-planları', 'konu-dışı'],
    voice: ['Sohbet', 'Toplantı Odası'],
  },
];

export function roomFromTemplate(templateId, audience) {
  const template = spaceTemplates.find((t) => t.id === templateId);
  if (!template) throw Error('Sunucu şablonu bulunamadı.');
  const channels = [];
  for (const type of ['text', 'voice'])
    for (const name of template[type]) channels.push({ id: crypto.randomUUID(), type, name });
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
