import { t } from './i18n.js';
import { serverPermissions } from './server-policy.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const segment = /^[A-Za-z0-9_.-]{1,100}$/;
function expect(ok) {
  if (!ok) throw Error(t('Alan erişim politikası geçersiz veya çok büyük.'));
}
function list(values, max, convert) {
  expect(Array.isArray(values) && values.length <= max);
  return values.map(convert);
}
const key = (value) => {
  expect(typeof value === 'string' && segment.test(value) && !Object.hasOwn(Object.prototype, value));
  return value;
};
const label = (value) => {
  expect(typeof value === 'string' && value.length <= 100 && value.trim());
  return value;
};
const flag = (value) => {
  expect(value === undefined || typeof value === 'boolean');
  return value === true;
};
const nonnegative = (value) => {
  expect(Number.isSafeInteger(value) && value >= 0);
  return value;
};
function permissions(raw = {}) {
  expect(raw && typeof raw === 'object' && !Array.isArray(raw));
  return Object.fromEntries(
    Object.entries(raw).map(([id, value]) => {
      expect(Object.hasOwn(serverPermissions, id) && typeof value === 'boolean');
      return [id, value];
    })
  );
}

export function ownerCatalog(spaceId, name, owner, room) {
  expect(uuid.test(spaceId) && uuid.test(owner));
  const actor = (value) => {
    expect(value === 'me' || uuid.test(value));
    return value === 'me' ? owner : value;
  };
  const roles = list(room.roles || [], 256, (r) => ({
    id: key(r.id),
    name: label(r.name),
    permissions: permissions(r.permissions),
    manage: flag(r.manage),
  }));
  const roleIds = new Set(roles.map((r) => r.id));
  expect(roleIds.size === roles.length);
  const knownRole = (id) => {
    expect(roleIds.has(id));
    return id;
  };
  const knownRoles = (values) => list(values || [], 256, knownRole);
  const members = [...new Set([owner, ...list(room.members || [], 5000, actor)])];
  const assignments = Object.fromEntries(
    list(Object.entries(room.assignments || {}), 5000, ([id, roles]) => [
      actor(id),
      knownRoles(Array.isArray(roles) ? roles : [roles]),
    ])
  );
  const bans = list(room.bans || [], 5000, actor);
  const timeouts = Object.fromEntries(
    list(Object.entries(room.timeouts || {}), 5000, ([id, to]) => [actor(id), nonnegative(to)])
  );
  const channels = list(room.channels, 1000, (ch) => {
    const type = ch.type;
    expect(['text', 'announcement', 'forum', 'thread', 'stage', 'video', 'voice'].includes(type));
    const channel = {
      id: key(ch.id),
      name: label(ch.name),
      type,
      parent: ch.parent ? key(ch.parent) : '',
      private: flag(ch.private),
      readOnly: flag(ch.readOnly),
      viewerRoles: knownRoles(ch.viewerRoles),
      speakerRoles: knownRoles(ch.speakerRoles),
    };
    return channel;
  });
  const channelIds = new Set(channels.map((ch) => ch.id));
  expect(
    channelIds.size === channels.length && channels.every((ch) => !ch.parent || channelIds.has(ch.parent))
  );
  const invites = list(room.invites || [], 1000, (i) => {
    expect(!i.channelId || channelIds.has(i.channelId));
    return {
      id: key(i.id),
      channelId: i.channelId || '',
      expires: nonnegative(i.expires),
      maxUses: nonnegative(i.maxUses),
    };
  });
  expect(!room.admission || ['invite', 'review'].includes(room.admission));
  const catalog = {
    spaceId,
    name: label(name),
    owner,
    policyVersion: 1,
    historyAccess: 'current-channel-members',
    members,
    rosterRevision: nonnegative(room.rosterRevision || 0),
    roles,
    everyone: permissions(room.everyone),
    assignments,
    bans,
    timeouts,
    channels,
    invites,
    invitesPaused: flag(room.invitesPaused),
    admission: room.admission || 'invite',
  };
  expect(new TextEncoder().encode(JSON.stringify(catalog)).length <= 192 * 1024);
  return catalog;
}
