import { t, msg } from './i18n.js';
import { permits } from './peer-rights.mjs';
export const serverPermissions = Object.freeze({
  view: msg('Kanalları Görüntüle'),
  send: msg('Mesaj Gönder'),
  react: msg('Tepki Ekle'),
  connect: msg('Bağlan'),
  speak: msg('Konuş'),
  stream: msg('Video'),
  manageChannels: msg('Kanalları Yönet'),
  manageMessages: msg('Mesajları Yönet'),
  moderate: msg('Üyeleri Yönet'),
});
const baseline = { view: true, send: true, react: true, connect: true, speak: true, stream: true };
export function memberRoles(server, actor) {
  const value = server.assignments?.[actor];
  const ids = new Set(Array.isArray(value) ? value : [value]);
  return server.roles.filter((role) => ids.has(role.id));
}
export function serverCan(server, actor, permission, channelId, now = Date.now()) {
  if (actor === 'me' && !server?.joinedByGrant && server?.spaceGovernance?.admin === false &&
      ['manageMessages', 'manageChannels', 'moderate'].includes(permission)) return false;
  const allowed = localServerCan(server, actor, permission, channelId, now);
  if (!channelId || actor === 'me' || !server?.members.includes(actor) || server.bans?.includes(actor)) return allowed;
  const discrepancy = server.channels.find(ch => ch.id === channelId)?.signedExceptions?.[actor];
  if (!discrepancy || !['view','send','react','manageMessages','manageChannels','connect','speak','stream'].includes(permission))
    return allowed;
  const [before, signed] = discrepancy;
  return allowed === permits(before, permission) ? permits(signed, permission) : allowed;
}
export function localServerCan(server, actor, permission, channelId, now = Date.now()) {
  if (!server || !Object.hasOwn(serverPermissions, permission)) return false;
  const channel = channelId ? server.channels.find((ch) => ch.id === channelId) : null;
  if (channelId && !channel) return false;
  if (actor === (server.owner || (server.joinedByGrant ? null : 'me'))) return true;
  if (!server.members.includes(actor) || server.bans?.includes(actor)) return false;
  if (actor === 'me' && server.embeddedRoom && server.joinedByGrant && Number.isInteger(channel?.peerRights))
    return permits(channel.peerRights, permission);
  const recovered = channel?.recoveredAccess || channel?.restoredMembers;
  const saved = recovered?.[actor];
  const roles = memberRoles(server, actor);
  if (channel?.ownerRecoveryLock && channel.private && !roles.some(r => channel.viewerRoles?.includes(r.id)))
    return false;
  const channelManager = roles.some((r) => r.manage || r.permissions?.manageChannels);
  function granted(key) {
    const values = roles.map((r) => r.permissions?.[key]).filter((v) => typeof v === 'boolean');
    if (values.length) return values.includes(true);
    if (key === 'manageChannels' && channelManager) return true;
    return server.everyone?.[key] ?? (Number.isInteger(saved) ? permits(saved, key) : baseline[key] ?? false);
  }
  let current = channel;
  const visited = new Set();
  while (current) {
    if (visited.has(current.id)) return false;
    visited.add(current.id);
    if (current.private && !(current === channel && Number.isInteger(saved)) &&
        !channelManager && !roles.some((r) => current.viewerRoles?.includes(r.id)))
      return false;
    if (!current.parent) break;
    current = server.channels.find((other) => other.id === current.parent);
    if (!current) return false;
  }
  if (saved === null && !channelManager && !roles.some(r => channel?.viewerRoles?.includes(r.id))) return false;
  if (!granted('view')) return false;
  if ((server.timeouts?.[actor] || 0) > now && permission !== 'view') return false;
  if (
    permission === 'speak' &&
    (server.voiceModeration?.[actor]?.muted || server.voiceModeration?.[actor]?.deafened)
  )
    return false;
  if (
    permission === 'send' &&
    channel?.readOnly &&
    !channelManager &&
    !roles.some((r) => channel.speakerRoles?.includes(r.id))
  )
    return false;
  return granted(permission);
}

export function assignRole(server, member, selection) {
  if (!server.members.includes(member)) throw Error(t('Üye bu sunucuda bulunamadı.'));
  const ids = [...new Set(Array.isArray(selection) ? selection : selection ? [selection] : [])];
  if (ids.some((id) => !server.roles.some((role) => role.id === id))) throw Error(t('Rol bulunamadı.'));
  server.assignments ??= {};
  if (ids.length) server.assignments[member] = ids.length === 1 ? ids[0] : ids;
  else delete server.assignments[member];
}

export function removeRole(server, roleId) {
  server.roles = server.roles.filter((role) => role.id !== roleId);
  for (const member of Object.keys(server.assignments || {})) {
    const remaining = memberRoles(server, member).map((role) => role.id);
    if (remaining.length) server.assignments[member] = remaining.length === 1 ? remaining[0] : remaining;
    else delete server.assignments[member];
  }
  for (const ch of [
    ...server.channels,
    ...(server.categories || []),
    ...Object.values(server.defaultCategories || {}),
  ]) {
    if (ch.speakerRoles) ch.speakerRoles = ch.speakerRoles.filter((role) => role !== roleId);
    if (ch.viewerRoles) ch.viewerRoles = ch.viewerRoles.filter((role) => role !== roleId);
  }
  if (server.welcome?.role === roleId) server.welcome.role = '';
}

export function recordAudit(server, event, subject, at = Date.now()) {
  (server.audit ??= []).unshift({ event, subject, at });
  server.audit = server.audit.slice(0, 200);
}

export function canModerateVoice(server, member) {
  return Boolean(
    server &&
      !server.joinedByGrant &&
      member !== (server.owner || 'me') &&
      server.members.includes(member) &&
      serverCan(server, 'me', 'moderate')
  );
}
export function moderateVoice(server, member, restriction, enabled) {
  if (!canModerateVoice(server, member) || !['muted', 'deafened'].includes(restriction))
    throw Error(t('Bu katılımcının ses izinlerini yönetemezsin.'));
  const prior = server.voiceModeration?.[member] || {};
  const value = { ...prior, [restriction]: Boolean(enabled) };
  server.voiceModeration ??= {};
  if (!value.muted && !value.deafened) delete server.voiceModeration[member];
  else server.voiceModeration[member] = value;
  recordAudit(
    server,
    restriction === 'muted'
      ? enabled
        ? 'voiceMute'
        : 'voiceUnmute'
      : enabled
        ? 'voiceDeafen'
        : 'voiceUndeafen',
    member
  );
}
export function moderateMember(server, member, action, minutes = 10, now = Date.now()) {
  if (member === (server.owner || 'me')) throw Error(t('Sunucu sahibine bu işlem uygulanamaz.'));
  if (action === 'unban') {
    if (!server.bans?.includes(member)) throw Error(t('Etkin yasak bulunamadı.'));
    server.bans = server.bans.filter((id) => id !== member);
  } else {
    if (!server.members.includes(member)) throw Error(t('Üye bu sunucuda bulunamadı.'));
    if (action === 'timeout') {
      if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 40320) throw Error(t('Geçerli bir süre seç.'));
      (server.timeouts ??= {})[member] = now + minutes * 60000;
    } else if (action === 'untimeout') {
      if (server.timeouts) delete server.timeouts[member];
    } else if (action === 'kick' || action === 'ban') {
      server.members = server.members.filter((id) => id !== member);
      if (server.assignments) delete server.assignments[member];
      if (server.timeouts) delete server.timeouts[member];
      if (server.voiceModeration) delete server.voiceModeration[member];
      if (action === 'ban') server.bans = [...new Set([...(server.bans || []), member])];
    } else throw Error(t('Bilinmeyen moderasyon işlemi.'));
  }
  recordAudit(server, action, member, now);
}

export function joinServer(state, serverId, person, now = Date.now()) {
  const server = state.serverInfo[serverId];
  if (!server || !Object.hasOwn(state.people, person)) throw Error(t('Sunucu veya kullanıcı bulunamadı.'));
  if (server.bans?.includes(person)) throw Error(t('Bu kullanıcı sunucuda yasaklı.'));
  if (server.members.includes(person)) return false;
  server.members.push(person);
  const welcome = server.welcome;
  if (welcome?.enabled) {
    const role = server.roles.find((r) => r.id === welcome.role);
    if (
      role &&
      !role.manage &&
      !['manageChannels', 'manageMessages', 'moderate'].some((p) => role.permissions?.[p])
    )
      assignRole(server, person, role.id);
    const channel = server.channels.find(
      (ch) => ch.id === welcome.channel && ['text', 'announcement'].includes(ch.type)
    );
    if (channel && welcome.message?.trim()) {
      const list = (state.messages['server/' + serverId + '/' + channel.id] ??= []);
      list.push({
        id: crypto.randomUUID(),
        author: person,
        kind: 'join',
        text: welcome.message.replaceAll('{üye}', state.people[person].name),
        at: now,
        reactions: {},
      });
    }
  }
  recordAudit(server, 'join', person, now);
  return true;
}
export function createLocalInvite(server, { minutes = 1440, maxUses = 0 } = {}, now = Date.now()) {
  if (server.invitesPaused) throw Error(t('Davetler duraklatıldı.'));
  if (!Number.isFinite(minutes) || minutes < 0 || !Number.isInteger(maxUses) || maxUses < 0)
    throw Error(t('Davet seçenekleri geçersiz.'));
  const invite = {
    id: crypto.randomUUID().replaceAll('-', ''),
    expires: minutes ? now + minutes * 60000 : 0,
    maxUses,
    uses: 0,
  };
  (server.invites ??= []).push(invite);
  recordAudit(server, 'invite', invite.id, now);
  return invite;
}

export function redeemLocalInvite(state, serverId, person, code, now = Date.now()) {
  const srv = state.serverInfo[serverId],
    invite = srv?.invites?.find((i) => i.id === code);
  if (
    !invite ||
    srv.invitesPaused ||
    (invite.expires && invite.expires <= now) ||
    (invite.maxUses && invite.uses >= invite.maxUses)
  )
    throw Error(t('Bu davet artık kullanılamıyor.'));
  if (joinServer(state, serverId, person, now)) invite.uses++;
}

export function autoModMatch(server, text, person) {
  if (person === (server.owner || 'me') || !server.autoMod?.enabled) return false;
  const normalized = String(text || '').normalize('NFKC');
  const common = normalized.toLowerCase(),
    turkish = normalized.toLocaleLowerCase('tr');
  return (server.autoMod.words || []).some((word) => {
    if (!word) return false;
    const token = word.normalize('NFKC');
    return common.includes(token.toLowerCase()) || turkish.includes(token.toLocaleLowerCase('tr'));
  });
}

const profileFields = ['name', 'about', 'pronouns', 'avatar', 'banner', 'color', 'decoration', 'effect'];
export function profileForServer(base, server) {
  const result = { ...base },
    patch = server?.localProfile || {};
  for (const field of profileFields) if (Object.hasOwn(patch, field)) result[field] = patch[field];
  return result;
}
