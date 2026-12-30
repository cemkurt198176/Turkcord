import { t } from './i18n.js';
import { getProfile, listServers, read } from './state.js';
import { reconcileOwnedSpaces, localChannelGrants, publishableMembers, defaultInviteRights } from './owned-spaces.mjs';
import { projectSpaceAccess } from './space-governance.js';
import { getPreferences } from './settings-store.js';
import { inviteRoster } from './invite-roster.mjs';
import { newestAppearance, replicatedAppearance } from './space-icon.mjs';
let snapshot = null,
  service = null,
  media = null,
  refreshing = null,
  again = false,
  lastProjection = '',
  lastRooms = '';
export const peerState = () => snapshot;
export async function runPeer(operation, arg) {
  try {
    return await window.desktop.peer.run(operation, arg);
  } catch (error) {
    const message = String(error?.message ?? error).replace(/^Error invoking remote method 'peer-run': (?:Error: )?/, '');
    throw new Error(t(message), { cause: error });
  }
}
export async function requestPeerFriend(code, note = '', recipientLabel = '') {
  const result = await runPeer('request', { code, note, recipientLabel });
  project(result);
  return result.contacts.find((contact) => contact.id === result.requestedPeerId)?.scope?.slice(3) || null;
}
const label = (id) => `${t('Eş')} ` + id.slice(0, 8);
export function personalSpaceSettings(room = {}) {
  return Object.fromEntries(
    [
      'muted',
      'mutedChannels',
      'notifications',
      'notificationOverrides',
      'notificationOptions',
      'allowMemberDM',
      'localProfile',
    ]
      .filter((k) => Object.hasOwn(room, k))
      .map((k) => [k, room[k]])
  );
}
function project(value) {
  snapshot = value;
  media?.update();
  // Keep the latest route for media diagnostics without rewriting local chat
  // state and rebuilding the sidebar whenever network latency fluctuates.
  const data = JSON.stringify([
    value.contacts.map(({ id, name, state, presence, online, profile, request, connectionError }) => [
      id,
      name,
      state,
      presence,
      online,
      profile,
      request,
      connectionError,
    ]),
    value.rooms,
    value.people.map(({ route, ...person }) => person),
  ]);
  if (data === lastProjection) return;
  // The shell remounts on servers-change. A delivery receipt or a member's RSVP
  // must not tear down the owner's composer, picker or invitation dialog.
  const acceptedSpaces = value.rooms.filter(
    (r) =>
      r.owner !== value.id && !r.deleted && r.accepted && r.type !== 'group' && r.members.some(([id]) => id === value.id)
  );
  const appearances = new Map();
  for (const r of acceptedSpaces) {
    const latest = newestAppearance(appearances.get(r.id), r.appearance);
    if (latest) appearances.set(r.id, latest);
  }
  const guestRoomsKey = [
    acceptedSpaces.map((r) => [
      r.id,
      r.title,
      r.channel,
      r.name,
      r.type,
      r.members.find(([id]) => id === value.id)?.[1],
    ]),
    [...appearances],
  ];
  const known = new Map([...value.people, ...value.contacts].map((c) => [c.id, c]));
  const governanceRows = new Map();
  for (const row of value.rooms) {
    if (row.type === 'group' || !row.accepted || row.deleted || row.recoveryPending) continue;
    const key = row.owner === value.id ? row.source : row.id;
    if (!governanceRows.has(key)) governanceRows.set(key, []);
    governanceRows.get(key).push(row);
  }
  const contacts = new Set(value.contacts.map(c => c.id));
  const existed = service.stored();
  const catalog = read('servers', []);
  let repairedIndex = false, ownerRoomsKey;
  service.change((s) => {
    repairedIndex = reconcileOwnedSpaces(s, value, known, catalog);
    ownerRoomsKey = Object.entries(s.serverInfo).filter(([, r]) => r.ownerRecord)
      .map(([id, r]) => [id, r.title, r.channels.map(c => [c.id, c.name, c.type, Boolean(c.recoveryPending)])]);
    for (const [actor, person] of Object.entries(s.people)) {
      if (person.endpoint && !contacts.has(person.endpoint) &&
          ['friend','incoming','outgoing'].includes(s.relations[actor])) {
        s.relations[actor] = 'none';
        for (const dm of s.conversations)
          if (!dm.group && dm.people.includes(actor) && dm.friendRequest) dm.friendRequest.state = 'none';
      }
    }
    for (const c of known.values()) {
      if (c.id === value.id) continue;
      s.people[c.actor] = {
        ...s.people[c.actor],
        ...c.profile,
        id: c.actor,
        peerId: c.actor,
        endpoint: c.id,
        name: c.profile?.name || c.name || label(c.id),
        username: c.profile?.username || 'p.' + c.id.slice(0, 24),
        status: c.online ? c.presence : 'offline',
        networkScope: c.scope,
      };
      if (c.state)
        s.relations[c.actor] = c.state === 'retired' ? 'blocked' : c.state === 'removed' ? 'none' : c.state;
      else s.relations[c.actor] ??= 'none';
      if (c.scope) {
        const id = c.scope.slice(3),
          pending = ['incoming', 'outgoing'].includes(c.state);
        let dm = s.conversations.find((dm) => dm.id === id);
        if (!dm && (c.state === 'friend' || pending)) {
          dm = { id, people: [c.actor], name: '', group: false };
          s.conversations.unshift(dm);
        }
        if (dm && c.request) {
          const newRequest = dm.friendRequest?.id !== c.request.id;
          dm.friendRequest = { ...c.request, state: c.state };
          if (pending && newRequest) delete dm.hidden;
        } else if (dm?.friendRequest) dm.friendRequest.state = c.state;
      }
    }
    const joined = new Map();
    for (const r of value.rooms) {
      if (r.deleted || !r.accepted || !r.members.some(([id]) => id === value.id)) continue;
      if (r.type === 'group') {
        const id = r.local.slice(3),
          people = r.members.map(([e]) => (e === value.id ? null : known.get(e)?.actor)).filter(Boolean);
        const dm = s.conversations.find((c) => c.id === id);
        const record = { id, people, name: r.title, group: true, archived: false };
        if (r.owner !== value.id) record.embeddedRoom = r.id;
        if (dm) Object.assign(dm, record);
        else s.conversations.unshift(record);
      } else if (r.owner !== value.id) {
        const space = joined.get(r.id) || {
          joinedByGrant: true,
          embeddedRoom: true,
          title: r.title,
          owner: known.get(r.owner)?.actor,
          roles: [],
          assignments: {},
          members: ['me'],
          channels: [],
        };
        const appearance = appearances.get(r.id);
        if (appearance) space.appearance = appearance;
        const rights = r.members.find(([id]) => id === value.id)?.[1] || 0;
        space.channels.push({
          id: r.channel,
          name: r.name,
          type: r.type,
          readOnly: !(rights & 1),
          peerRights: rights,
        });
        space.members = [
          ...new Set([
            ...space.members,
            ...r.members.map(([id]) => known.get(id)?.actor).filter((x) => x && x !== value.actor),
          ]),
        ];
        joined.set(r.id, space);
      }
    }
    for (const [id, room] of Object.entries(s.serverInfo))
      if (room.embeddedRoom && !joined.has(id)) {
        (s.embeddedPrefs ??= {})[id] = personalSpaceSettings(room);
        delete s.serverInfo[id];
      }
    for (const [id, room] of joined) {
      s.serverInfo[id] = { ...s.embeddedPrefs?.[id], ...personalSpaceSettings(s.serverInfo[id]), ...room };
      (s.membershipVersions ??= {})[id] = 1;
    }
    for (const [id, rows] of governanceRows) {
      const room = s.serverInfo[id];
      if (!room) continue;
      const access = projectSpaceAccess(rows, value, known);
      if (access) room.spaceGovernance = access;
      else delete room.spaceGovernance;
    }
    for (const dm of s.conversations)
      if (
        dm.embeddedRoom &&
        !value.rooms.some(
          (r) => r.id === dm.embeddedRoom && r.accepted && r.members.some(([id]) => id === value.id)
        )
      )
        dm.archived = true;
  });
  if (repairedIndex) service.storage.setItem('turkcord.v1.servers', JSON.stringify(catalog));
  lastProjection = data;
  const permissionsKey = [...governanceRows].map(([id, rows]) => {
    const policy = rows.find(row => row.governance)?.governance;
    return [id, policy?.canManage, policy?.canInvite];
  });
  const roomsKey = JSON.stringify([guestRoomsKey, ownerRoomsKey, permissionsKey]);
  window.dispatchEvent(new Event('social-change'));
  if (lastRooms !== roomsKey) {
    lastRooms = roomsKey;
    window.dispatchEvent(new Event('servers-change'));
  }
  for (const c of value.contacts)
    if (
      c.state === 'incoming' &&
      (existed.relations[c.actor] !== 'incoming' ||
        existed.conversations.find((dm) => dm.id === c.scope.slice(3))?.friendRequest?.id !== c.request?.id)
    )
      window.dispatchEvent(
        new CustomEvent('social-incoming', {
          detail: {
            event: {
              id: 'friend/' + (c.request?.id || c.id),
              person: c.actor,
              type: 'friend.request',
              conversationId: c.scope.slice(3),
              text: c.request?.note || '',
            },
            result: 'pending',
          },
        })
      );
}
async function refresh() {
  if (refreshing) {
    again = true;
    return refreshing;
  }
  refreshing = (async () => {
    do {
      again = false;
      project(await runPeer('status'));
    } while (again);
  })().finally(() => (refreshing = null));
  return refreshing;
}
export { refresh as refreshSpaceAccess };
export async function relation(person, state) {
  const c =
    snapshot?.contacts.find((c) => c.actor === person) || snapshot?.people.find((c) => c.actor === person);
  if (!c) {
    service.relation(person, state);
    return;
  }
  project(await runPeer({ friend: 'accept', blocked: 'block', none: 'remove' }[state], c.id));
}
export async function setRoomChoice(id, join) {
  const updated = await runPeer(join ? 'joinRoom' : 'leaveRoom', id);
  project(updated);
  return updated.joinedRoomId;
}
export async function makeGroup(members, name = '') {
  const people = [...new Set(members)].sort();
  if (people.length < 2 || !snapshot) return service.conversation(people, name);
  const ids = people.map(
    (actor) => snapshot.contacts.find((c) => c.actor === actor && c.state === 'friend')?.id
  );
  if (!ids.every(Boolean)) throw Error(t('Yalnızca onaylanmış arkadaşlarını gruba ekleyebilirsin.'));
  // The signed room is the durable source of truth for the owner too. A
  // rejected publish must leave neither a local DM nor a queued second invite.
  const group = crypto.randomUUID(),
    title = name.trim() || t('Grup');
  project(
    await runPeer('publishRoom', {
      source: group,
      channel: 'group',
      type: 'group',
      title,
      name: title,
      members: [snapshot.id, ...ids].map((id) => [id, 63]),
    })
  );
  return group;
}
const spaceWrites = new Map();
export function publishSpace(source, additional = []) {
  const previous = spaceWrites.get(source) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => publishCurrentSpace(source, additional));
  spaceWrites.set(source, next);
  return next.finally(() => {
    if (spaceWrites.get(source) === next) spaceWrites.delete(source);
  });
}
async function publishCurrentSpace(source, additional) {
  if (!snapshot || snapshot.retired) return;
  const meta = listServers().find((r) => r.id === source);
  const appearance = await replicatedAppearance(meta);
  const state = service.stored(),
    current = state.serverInfo[source],
    name = meta?.name || current?.title;
  if (!name || !current || current.joinedByGrant || current.spaceGovernance?.admin === false) return;
  const pending = new Map();
  if (additional.length) {
    // This write may have waited behind another invite or a policy update.
    const roster = inviteRoster(state, snapshot, source);
    for (const actor of additional) {
      const friend = roster.contacts.find((c) => c.actor === actor);
      if (!friend) throw Error(roster.reason ? t(roster.reason) : t('Bu arkadaş artık davet edilemiyor.'));
      pending.set(friend.id, actor);
    }
    // Stage only in the detached snapshot until the peer accepts a grant.
    current.members = [...new Set([...current.members, ...additional])];
  }
  const grants = snapshot.rooms.filter((r) => r.source === source && r.owner === snapshot.id);
  const known = new Map([...snapshot.people, ...snapshot.contacts].map(c => [c.id, c]));
  const invited = new Set(pending.keys());
  for (const ch of current.channels) {
    const prior = grants.find(r => r.channel === ch.id);
    if (ch.recoveryPending || prior?.recoveryPending || prior?.deleted) continue;
    if (!prior && current.ownerRevisions?.[ch.id]) continue;
    const desired = localChannelGrants(current, ch, known, snapshot.id);
    const members = publishableMembers(snapshot.id, desired, current.ownerGrantBaselines?.[ch.id], prior, invited, known);
    await runPeer('publishRoom', {
      source,
      channel: ch.id,
      type: ch.type,
      name: ch.name,
      title: name,
      members,
      inviteRights: defaultInviteRights(current, ch),
      invitePaused: Boolean(current.invitesPaused),
      inviteBans: (current.bans || []).map(actor => state.people[actor]?.endpoint || actor).filter(id => /^[a-f0-9]{64}$/.test(id)),
      appearance,
      expectedRevision: prior?.rev || 0,
    });
    if (pending.size) {
      const added = members.filter(([id]) => pending.has(id)).map(([id]) => pending.get(id));
      if (!added.length) continue;
      service.change((s) => {
        const room = s.serverInfo[source];
        if (!room || room.joinedByGrant || added.some((actor) => room.bans?.includes(actor)))
          throw Error(t('Sunucu izinleri değişti.'));
        room.members = [...new Set([...room.members, ...added])];
      });
      for (const [id] of members) pending.delete(id);
    }
  }
  for (const old of grants)
    if (!old.deleted && !old.recoveryPending && current.deletedChannels?.includes(old.channel) &&
        !current.channels.some((ch) => ch.id === old.channel))
      await runPeer('publishRoom', {
        source,
        channel: old.channel,
        type: old.type,
        name: old.name,
        title: name,
        members: [[snapshot.id, 63]],
        deleted: true,
        expectedRevision: old.rev,
        appearance,
      });
  await refresh();
}
export async function confirmOwnedRecovery(source) {
  const rows = snapshot.rooms.filter(r => r.source === source && r.owner === snapshot.id && r.recoveryPending);
  for (const r of rows) {
    await runPeer('publishRoom', { source, channel: r.channel, type: r.type, title: r.title, name: r.name,
      members: [[snapshot.id, 63]], confirmRecovery: true, expectedRevision: r.rev });
  }
  await refresh();
}
export async function installEmbeddedPeers(social, { manageMedia = true } = {}) {
  service = social;
  if (!window.desktop?.peer) return;
  const errors = (e) =>
    window.dispatchEvent(new CustomEvent('peer-error', { detail: String(e?.message || e) }));
  window.desktop.peer.on((e) => {
    if (e.type === 'status') void refresh().catch(errors);
    else if (e.type === 'signal') media?.receive(e);
    else if (e.type === 'receipt')
      window.dispatchEvent(new CustomEvent('history-change', { detail: { scope: e.scope, inbound: true } }));
    else if (e.type === 'history') {
      window.dispatchEvent(new CustomEvent('history-change', { detail: { scope: e.scope, remote: true } }));
      if (e.message) {
        const [type, space, channel] = e.scope.split('/');
        const event =
          type === 'dm'
            ? { type: 'message.created', conversationId: space }
            : { type: 'channel.message', serverId: space, channelId: channel };
        window.dispatchEvent(
          new CustomEvent('social-incoming', {
            detail: {
              event: { ...event, id: e.message.id, text: e.message.text, person: e.message.author },
              result: type === 'dm' ? 'inbox' : 'posted',
            },
          })
        );
      }
    }
  });
  await refresh();
  let revision = 0;
  async function thumbnail(url, limit) {
    if (!/^data:image\/(gif|png|jpeg|webp);base64,/i.test(url || '')) return '';
    if (url.length <= limit) return url;
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 512 / image.naturalWidth, 256 / image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = canvas.toDataURL('image/webp', 0.66);
    return result.length <= limit ? result : '';
  }
  async function profile() {
    const n = ++revision,
      p = getProfile();
    await runPeer('setPresence', p.status);
    const [avatar, banner] = await Promise.all([thumbnail(p.avatar, 48000), thumbnail(p.banner, 96000)]);
    if (n === revision)
      await runPeer('setProfile', {
        name: p.name,
        username: p.username,
        bio: p.about,
        pronouns: p.pronouns,
        color: p.color,
        avatar,
        banner,
        effect: p.effect,
        decoration: p.decoration,
      });
  }
  const privacy = () => {
    const p = getPreferences();
    return runPeer('privacy', {
      everyone: p.friendEveryone,
      mutual: p.friendMutual,
      server: p.friendServer,
      share: p.profilePrivacy,
    });
  };
  window.addEventListener('profile-change', () => {
    void profile().catch(errors);
  });
  window.addEventListener('settings-change', () => {
    void privacy().catch(errors);
  });
  await privacy();
  void profile().catch(errors);
  let updating = false,
    dirty = false;
  async function policies() {
    dirty = true;
    if (updating) return;
    updating = true;
    try {
      while (dirty) {
        dirty = false;
        const local = service.stored().serverInfo;
        for (const space of listServers())
          if (local[space.id] && !local[space.id].joinedByGrant) await publishSpace(space.id);
      }
    } catch (e) {
      errors(e);
    } finally {
      updating = false;
    }
  }
  window.addEventListener('rendezvous-spaces', policies);
  // Existing spaces created before appearance was included in signed grants
  // migrate on startup, even when the owner does not reopen their settings.
  void policies();
  if (!manageMedia) return;
  const { createEmbeddedMedia } = await import('./embedded-media.js');
  media = createEmbeddedMedia({ run: runPeer, getStatus: peerState, service });
  media.update();
  window.addEventListener('pagehide', () => media?.close(), { once: true });
}
