import { t } from './i18n.js';
import { read, write } from './state.js';
import { serverCan } from './server-policy.js';
import { spaceAccess } from './space-governance.js';
import { muted } from './chat-interactions.js';

export function visibleChannels(room) {
  return room?.channels.filter((channel) => serverCan(room, 'me', 'view', channel.id)) || [];
}

export function canManageSpace(room) {
  return Boolean(room && (!room.joinedByGrant || room.owner === 'me') && spaceAccess(room).admin);
}

export function spaceCommands(room) {
  const commands = [];
  const access = spaceAccess(room);
  if (access.canInvite) commands.push(['invite', t('Kişileri Davet Et')]);
  if (access.admin) commands.push(['server-settings', t('Sunucu Ayarları')]);
  if (canManageSpace(room))
    commands.push(
      ['new-channel', t('Kanal Oluştur')],
      ['category', t('Kategori Oluştur')],
      ['events', t('Etkinlik Oluştur')]
    );
  else commands.push(['events', t('Etkinlikler')]);
  commands.push(
    ['mark-read', t('Okundu Olarak İşaretle')],
    ['toggle-mute', muted(room?.muted) ? t('Sunucunun Susturmasını Kaldır') : t('Sunucuyu Sustur')],
    ['mute-duration', t('Susturma Süresi')],
    ['notify', t('Bildirim Ayarları')],
    ['privacy', t('Gizlilik Ayarları')]
  );
  if (room?.embeddedRoom && room.joinedByGrant) commands.push(['leave-peer-space', t('Sunucudan Ayrıl')]);
  return commands;
}

export function markSpacesRead(serverIds, channelId = '') {
  const ids = new Set(serverIds),
    entries = read('inbox', []),
    markers = read('unreadMarkers', {}),
    unread = read('guildUnread', {});
  for (const entry of entries) {
    const target = entry.destination;
    if (ids.has(target?.serverId) && (!channelId || target.channelId === channelId)) entry.read = true;
  }
  for (const key of Object.keys(markers)) {
    const [kind, space, channel] = key.split('/');
    if (kind === 'server' && ids.has(space) && (!channelId || channel === channelId)) delete markers[key];
  }
  for (const id of ids)
    unread[id] = entries.filter((entry) => !entry.read && entry.destination?.serverId === id).length;
  write('inbox', entries);
  write('unreadMarkers', markers);
  write('guildUnread', unread);
}
