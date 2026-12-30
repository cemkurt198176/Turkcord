import { t } from './i18n.js';

export function spaceAccess(room) {
  if (room?.spaceGovernance) return room.spaceGovernance;
  const creator = Boolean(room && !room.joinedByGrant && (!room.owner || room.owner === 'me'));
  return { admin: creator, canInvite: creator && !room.invitesPaused, mode: 'everyone', admins: [], members: [], pending: [] };
}

// Use the latest verified room-wide policy even when channel revisions arrive out of order.
export function projectSpaceAccess(rows, snapshot, people) {
  const row = rows.filter(r => !r.deleted && !r.recoveryPending && r.governance)
    .sort((a, b) => b.governance.revision - a.governance.revision)[0];
  if (!row) return null;
  const policy = row.governance;
  const joined = new Set([row.owner, ...(policy.joined || []), ...policy.admins]);
  if (row.accepted) joined.add(snapshot.id);
  if (!policy.revision) {
    for (const channel of rows)
      for (const note of channel.responses || []) if (note.state === 'joined') joined.add(note.peer);
  }
  const endpoints = new Set(rows.filter(r => !r.deleted && !r.recoveryPending)
    .flatMap(r => r.members.map(([id]) => id)));
  const members = [...new Set([...endpoints, ...joined])].map(id => {
    const person = people.get(id);
    return { id, name: person?.profile?.name || person?.name || (id === snapshot.id ? t('Sen') : id.slice(0, 12)),
      admin: policy.admins.includes(id), joined: joined.has(id) };
  });
  return { id: row.id, self: snapshot.id, admin: policy.canManage, canInvite: policy.canInvite,
    mode: policy.invitePolicy, admins: policy.admins, members, pending: policy.pending || [] };
}

export async function changeSpaceAccess(room, action, value, source) {
  const { peerState, publishSpace, runPeer, refreshSpaceAccess } = await import('./embedded-peers.js');
  let id = room?.spaceGovernance?.id;
  if (!id && source && !room?.joinedByGrant) {
    await publishSpace(source);
    const state = peerState();
    id = state?.rooms.find(r => r.owner === state.id && r.source === source && !r.deleted && !r.recoveryPending)?.id;
  }
  if (!id) throw Error(t('Bu sunucu artık kullanılamıyor.'));
  const policy = action === 'inviteMode';
  const result = await runPeer('spaceGovernance', {
    id, operation: policy ? 'invitePolicy' : action, ...(policy ? { value } : { target: value }),
  });
  await refreshSpaceAccess();
  if (result.status !== 'applied' && result.status !== 'queued')
    throw Error(result.status === 'stale' ? t('Sunucu izinleri değişti.') : t('Bu işlem için iznin yok.'));
  return result;
}
