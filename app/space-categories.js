import { t } from './i18n.js';
export function categoryOf(channel) {
  return channel.categoryId || (['voice', 'video', 'stage'].includes(channel.type) ? 'voice' : 'text');
}

export function categoriesOf(room) {
  return [
    { id: 'text', name: t('Metin Kanalları'), ...room.defaultCategories?.text, storageKey: '0' },
    { id: 'voice', name: t('Ses Kanalları'), ...room.defaultCategories?.voice, storageKey: '1' },
    ...(room.categories || []),
  ];
}

const permissions = ['private', 'viewerRoles', 'readOnly', 'speakerRoles'];

export function inheritCategory(channel, category) {
  for (const field of permissions) {
    if (Object.hasOwn(category, field)) channel[field] = structuredClone(category[field]);
    else delete channel[field];
  }
  channel.categorySynced = true;
}

export function updateCategory(room, id, changes) {
  const previous = categoriesOf(room).find((group) => group.id === id);
  if (!previous) throw Error(t('Kategori bulunamadı.'));
  const updated = { id, ...changes };
  if (id === 'text' || id === 'voice') (room.defaultCategories ??= {})[id] = updated;
  else room.categories[room.categories.findIndex((group) => group.id === id)] = updated;
  for (const channel of room.channels) {
    if (categoryOf(channel) !== id) continue;
    const matches = permissions.every(
      (field) =>
        JSON.stringify(channel[field] ?? (field.endsWith('Roles') ? [] : false)) ===
        JSON.stringify(previous[field] ?? (field.endsWith('Roles') ? [] : false))
    );
    if (channel.categorySynced === true || (channel.categorySynced === undefined && matches))
      inheritCategory(channel, updated);
  }
}
