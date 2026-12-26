import { migrateLegacySocial, socialKey } from './legacy-social.mjs';
const prefix = 'signalhouse.v1.';
export const defaults = {
  profile: {
    id: 'local',
    name: '',
    username: '',
    peerId: '',
    about: '',
    status: 'online',
    color: '#5667a9',
    avatar: '',
    banner: '',
  },
  servers: [],
};
export function read(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(prefix + key));
    return value ?? structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}
export function write(key, value) {
  localStorage.setItem(prefix + key, JSON.stringify(value));
  window.dispatchEvent(new CustomEvent(key + '-change', { detail: value }));
  return value;
}
export function getProfile() {
  return { ...defaults.profile, ...read('profile', {}) };
}
export function updateProfile(patch) {
  return write('profile', { ...getProfile(), ...patch, id: getProfile().id });
}
export function listServers() {
  migrateLegacySocial(localStorage);
  const local = read('servers', defaults.servers);
  const social = JSON.parse(localStorage.getItem(socialKey)),
    rooms = social.serverInfo;
  const grants = Object.entries(rooms).filter(([, room]) => room.joinedByGrant);
  return [
    ...local.filter((s) => !Object.hasOwn(social.membershipVersions || {}, s.id)),
    ...grants.map(([id, room]) => ({
      id,
      name: room.title,
      color: room.appearance?.color || '#526783',
      ...(room.appearance ? { emblem: room.appearance.emblem, icon: room.appearance.icon } : {}),
    })),
  ];
}
export function saveServers(servers) {
  const memberships = JSON.parse(localStorage.getItem(socialKey))?.membershipVersions || {};
  const saved = write(
    'servers',
    servers.filter((s) => !Object.hasOwn(memberships, s.id))
  );
  window.dispatchEvent(new Event('rendezvous-spaces'));
  return saved;
}
