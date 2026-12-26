export function callPeerEvents(previous, peers, { sharing = false, active = true } = {}) {
  if (!active) return { peers: new Set(), viewers: new Set(), effects: [] };
  const connected = new Set(peers.map((peer) => peer.id));
  const viewers = new Set(sharing ? peers.filter((peer) => peer.receivesScreen).map((peer) => peer.id) : []);
  const entered = (before, after) => [...after].some((id) => !before.has(id));
  const effects = [];
  if (entered(previous.peers, connected)) effects.push('join');
  if (entered(connected, previous.peers)) effects.push('leave');
  if (sharing) {
    if (entered(previous.viewers, viewers)) effects.push('viewerJoin');
    if (entered(viewers, previous.viewers)) effects.push('viewerLeave');
  }
  return { peers: connected, viewers, effects };
}

export function toggleEffectiveMute(muted, deaf) {
  return { muted: !(muted || deaf), deaf: false };
}
