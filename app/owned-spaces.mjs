import { newestAppearance } from './space-icon.mjs';
import { localServerCan } from './server-policy.js';
import { AUDIENCE, SPEAKER, DEAFENED } from './peer-rights.mjs';

export function localChannelGrants(room, channel, known, self) {
  const members = new Set(room.members), grants = {};
  for (const [id, person] of known) {
    if (id === self || !members.has(person.actor) || person.blocked ||
        ['blocked', 'retired'].includes(person.state) || !localServerCan(room, person.actor, 'view', channel.id)) continue;
    let rights = 0;
    for (const [bit, key] of [[1,'send'], [2,'react'], [4,'manageMessages'], [8,'manageChannels'],
      [SPEAKER,'connect'], [32,'stream']])
      if (localServerCan(room, person.actor, key, channel.id)) rights |= bit;
    if ((rights & SPEAKER) && !localServerCan(room, person.actor, 'speak', channel.id))
      rights = (rights & ~SPEAKER) | AUDIENCE;
    const saved = channel.recoveredAccess?.[person.actor] ?? channel.restoredMembers?.[person.actor];
    if ((room.voiceModeration?.[person.actor]?.deafened ?? Boolean(saved & DEAFENED)) &&
        rights & (SPEAKER | AUDIENCE)) rights |= DEAFENED;
    grants[id] = rights;
  }
  return grants;
}

export function defaultInviteRights(room, channel) {
  // Evaluate the channel's normal rules for a fresh member with no roles or exceptions.
  const guest = 'invite:unassigned';
  const rights = localChannelGrants({ ...room, members: [guest] }, channel, new Map([[guest, { actor: guest }]]));
  return rights[guest] ?? null;
}

// Keep the signed ACL where the owner hasn't changed the local settings.
// In particular, starting up with an older cache is never a new grant.
export function publishableMembers(self, desired, baseline, grant, invited, known) {
  const signed = Object.fromEntries(grant?.members || []);
  const ids = new Set([...Object.keys(signed), ...Object.keys(desired)]);
  const members = [[self, 63]];
  for (const id of ids) {
    const person = known.get(id);
    if (id === self || person?.blocked || ['blocked', 'retired'].includes(person?.state)) continue;
    const before = baseline?.[id], after = desired[id], actual = signed[id];
    let rights = actual;
    if (!grant || invited.has(id)) rights = after;
    else if (baseline && before !== after) {
      if (after === undefined || before === undefined) rights = after;
      else if (actual !== undefined) {
        const changes = before ^ after;
        rights = (actual & ~changes) | (after & changes);
      }
    }
    if (rights !== undefined) members.push([id, rights]);
  }
  return members;
}

// Only the embedded backend can supply these verified owner records. The
// original source ID is also the namespace of the owner's existing history.
export function reconcileOwnedSpaces(state, snapshot, known, catalog) {
  const grouped = new Map();
  for (const row of snapshot.rooms) {
    if (row.owner !== snapshot.id || !row.accepted || row.type === 'group' ||
        !row.members.some(([id, rights]) => id === snapshot.id && rights === 63)) continue;
    if (!grouped.has(row.source)) grouped.set(row.source, []);
    grouped.get(row.source).push(row);
  }
  let catalogChanged = false;
  for (const [source, rows] of grouped) {
    const active = rows.filter(r => !r.deleted);
    if (!active.length && !state.serverInfo[source]?.ownerRecord) continue;
    const previous = state.serverInfo[source];
    const rebuilding = !previous || previous.joinedByGrant ||
      (!previous.owner && !previous.members?.length && previous.channels?.every(ch => ch.id === 'genel'));
    const room = rebuilding
      ? { ...previous, owner: 'me', members: ['me'], channels: [], roles: [], assignments: {} }
      : previous;
    room.owner = 'me';
    delete room.joinedByGrant;
    delete room.embeddedRoom;
    if (state.membershipVersions) delete state.membershipVersions[source];
    const participants = new Set(active.flatMap(r =>
      r.members.filter(([id]) => id !== snapshot.id).map(([id]) => known.get(id)?.actor).filter(Boolean)));
    const revisions = (room.ownerRevisions ??= {});
    const baselines = (room.ownerGrantBaselines ??= {});
    const updated = [];
    for (const row of rows) {
      const key = row.channel;
      if (row.deleted) {
        room.channels = room.channels.filter(ch => ch.id !== key);
        revisions[key] = row.rev;
        continue;
      }
      if (room.deletedChannels?.includes(key)) continue;
      let channel = room.channels.find(ch => ch.id === key);
      if (!channel && row.members.length === 1 &&
          room.audit?.some(e => e.event === 'channel-deleted' && e.subject === key)) continue;
      if (!channel) {
        channel = { id: key, type: row.type, name: row.name, private: true, recoveredAccess: {} };
        room.channels.push(channel);
      }
      if (channel.recoveryPending && !row.recoveryPending) delete channel.recoveryPending;
      if (row.recoveryPending && !channel.recoveryPending) {
        channel.recoveryPending = true;
        channel.ownerRecoveryLock = true;
        channel.private = true;
        channel.viewerRoles = [];
        channel.recoveredAccess = {};
        delete channel.restoredMembers;
      }
      if (revisions[key] === row.rev && Object.hasOwn(baselines,key) && !rebuilding && !channel.recoveryPending) continue;
      const access = new Map(row.members.map(([id, rights]) => [known.get(id)?.actor, rights]));
      if (channel.recoveredAccess) {
        channel.recoveredAccess = Object.fromEntries([...participants].map(actor => [actor, access.get(actor) ?? null]));
        channel.name = row.name;
        channel.type = row.type;
      }
      for (const actor of participants) {
        if (!access.has(actor) || room.members.includes(actor) || room.bans?.includes(actor)) continue;
        room.members.push(actor);
        // A partially restored member must not gain rights on other channels.
        for (const other of active) {
          const ch = room.channels.find(c => c.id === other.channel);
          if (ch && !ch.recoveredAccess) {
            (ch.restoredMembers ??= {})[actor] =
              other.members.find(([id]) => known.get(id)?.actor === actor)?.[1] ?? null;
          }
        }
      }
      revisions[key] = row.rev;
      updated.push([channel, row]);
    }
    if (!room.members.includes('me')) room.members.unshift('me');
    if (updated.length && active.length && active.every(r => !r.recoveryPending)) {
      const stale = new Set([...known.values()].filter(p => p.id !== snapshot.id &&
        room.members.includes(p.actor) && !participants.has(p.actor)).map(p => p.actor));
      room.members = room.members.filter(actor => !stale.has(actor));
    }
    for (const [channel, row] of updated) {
      const before = localChannelGrants(room, channel, known, snapshot.id);
      baselines[channel.id] = before;
      const signed = Object.fromEntries(row.members);
      channel.signedExceptions = {};
      for (const [id, person] of known) {
        if (id !== snapshot.id && before[id] !== signed[id])
          channel.signedExceptions[person.actor] = [before[id] ?? null, signed[id] ?? null];
      }
    }
    let record = catalog.find(s => s.id === source);
    if (!record) {
      const latest = active.reduce((a, b) => !a || b.rev > a.rev ? b : a, null);
      const appearance = active.reduce((a, r) => newestAppearance(a, r.appearance), null);
      record = { id: source, name: latest?.title || room.title, color: appearance?.color || '#526783',
        icon: appearance?.icon || '', emblem: appearance?.emblem || '', ...room.ownerRecord };
      catalog.push(record);
      catalogChanged = true;
    }
    room.title = record.name;
    const appearance = active.reduce((a, r) => newestAppearance(a, r.appearance), null);
    room.ownerRecord = { id: source, name: record.name, color: record.color, emblem: record.emblem,
      icon: appearance?.icon || '' };
    state.serverInfo[source] = room;
  }
  return catalogChanged;
}
