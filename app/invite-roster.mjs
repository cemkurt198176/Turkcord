import { getLanguage } from './i18n.js';
import { serverCan } from './server-policy.js';
import { spaceAccess } from './space-governance.js';

export function invitePermission(room) {
  if (!room) return 'Bu sunucu artık kullanılamıyor.';
  if (room.invitesPaused) return 'Bu sunucuda davetler duraklatıldı.';
  if (!spaceAccess(room).canInvite) return 'Bu sunucuda davet gönderme yetkin yok.';
  return '';
}

function isFriend(state, snapshot, contact) {
  const { actor, id } = contact;
  const person = state.people[actor];
  return (
    actor &&
    id &&
    actor !== 'me' &&
    actor !== snapshot.actor &&
    id !== snapshot.id &&
    contact.state === 'friend' &&
    (!state.relations[actor] || state.relations[actor] === 'friend') &&
    (!person?.endpoint || person.endpoint === id)
  );
}

function liveGrants(snapshot, source) {
  const now = Date.now();
  return snapshot.rooms.filter(
    (r) => (r.owner === snapshot.id ? r.source === source : r.id === source && r.accepted) &&
      r.type !== 'group' && !r.deleted && !r.recoveryPending && r.until > now
  );
}

// Local member IDs are actors. Each signed channel's membership list uses
// endpoints, and it can reach us before the local projection catches up.
function identities(state, actors) {
  const ids = new Set(actors);
  for (const actor of actors) {
    const person = state.people[actor];
    if (person?.endpoint) ids.add(person.endpoint);
    if (person?.peerId) ids.add(person.peerId);
  }
  return ids;
}

function canViewChannel(room, actor) {
  // Check prospective access without adding a member to the persisted room.
  const prospective = { ...room, members: [actor] };
  return room.channels.some((ch) => serverCan(prospective, actor, 'view', ch.id));
}

export function inviteRoster(state, snapshot, source, candidates = snapshot?.contacts) {
  const room = state.serverInfo[source];
  const reason = invitePermission(room);
  if (reason) return { contacts: [], reason };
  if (!snapshot || snapshot.retired)
    return { contacts: [], reason: 'Arkadaş listesi şu anda kullanılamıyor.' };
  const friends = candidates.filter((c) => isFriend(state, snapshot, c));
  if (!friends.length)
    return { contacts: [], reason: 'Davet göndermek için önce bir arkadaş ekle.', noFriends: true };

  const excluded = identities(state, room.members);
  for (const { id } of spaceAccess(room).members) excluded.add(id);
  for (const entry of spaceAccess(room).pending)
    if (entry.operation === 'invite' && entry.status === 'queued') excluded.add(entry.target);
  const banned = identities(state, room.bans || []);
  for (const grant of liveGrants(snapshot, source))
    for (const [endpoint] of grant.members) excluded.add(endpoint);

  let restricted = false;
  const contacts = friends.filter(({ actor, id }) => {
    if (excluded.has(actor) || excluded.has(id)) return false;
    if (banned.has(actor) || banned.has(id) || (!room.joinedByGrant && !canViewChannel(room, actor))) {
      restricted = true;
      return false;
    }
    excluded.add(actor);
    excluded.add(id);
    return true;
  });
  return {
    contacts,
    reason: contacts.length
      ? ''
      : restricted
        ? 'Sunucu izinlerine göre davet edebileceğin bir arkadaşın yok.'
        : 'Tüm arkadaşların bu sunucuya katıldı veya davet aldı.',
  };
}

export function eligibleInviteSpaces(state, snapshot, servers, actor, endpoint) {
  const contact = snapshot?.contacts.find((c) => c.actor === actor && c.id === endpoint);
  if (!contact) return [];
  return servers.filter((space) => inviteRoster(state, snapshot, space.id, [contact]).contacts.length);
}

// A DM retry may only reuse a grant issued by this operation. It must never
// publish another membership or send after the recipient has already answered.
export function currentInviteGrant(state, snapshot, source, actor, endpoint) {
  const room = state.serverInfo[source];
  if (!snapshot || snapshot.retired || invitePermission(room) || !room.members.includes(actor)) return;
  const contact = snapshot.contacts.find((c) => c.actor === actor && c.id === endpoint);
  const banned = identities(state, room.bans || []);
  if (!contact || !isFriend(state, snapshot, contact) || banned.has(actor) || banned.has(endpoint)) return;
  return liveGrants(snapshot, source).find(
    (grant) =>
      grant.members.some(([id]) => id === endpoint) &&
      serverCan(room, actor, 'view', grant.channel) &&
      !grant.responses?.some((response) => response.peer === endpoint)
  );
}

export function matchesInvite(item, query) {
  const term = query.trim().replace(/^@/, '');
  return (
    item.name.toLocaleLowerCase(getLanguage()).includes(term.toLocaleLowerCase(getLanguage())) ||
    item.name.toLocaleLowerCase('tr').includes(term.toLocaleLowerCase('tr')) ||
    Boolean(item.username?.toLowerCase().includes(term.toLowerCase()))
  );
}

export function incomingInvitations(snapshot, previous = false) {
  if (!snapshot) return [];
  const now = Date.now();
  const joined = new Set();
  const available = new Map();
  for (const room of snapshot.rooms) {
    if (room.owner === snapshot.id || room.until <= now || !room.members.some(([id]) => id === snapshot.id))
      continue;
    // A space is already joined if any one of its channels has been accepted.
    if (room.accepted) joined.add(room.id);
    else if (previous === (room.choice === 'declined' || room.choice === 'left'))
      available.set(room.id, room);
  }
  for (const id of joined) available.delete(id);
  return [...available.values()];
}
