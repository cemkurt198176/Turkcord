// The original voice bit grants both directions. An audience grant allows reception only.
export const SPEAKER = 16,
  STREAM = 32,
  AUDIENCE = 64,
  CONNECT = SPEAKER | AUDIENCE;
export const DEAFENED = 128;
export const MEDIA_HEARTBEAT_MS = 60000;
const mediaMask = CONNECT | STREAM | DEAFENED;
// A signed room revision also changes on unrelated edits. Only the two
// endpoints' media permissions and the call type affect the negotiated lanes.
export function mediaGrantKey(type, local, remote) {
  return type + ':' + (local & mediaMask) + ':' + (remote & mediaMask);
}
const permissions = {
  send: 1,
  react: 2,
  manageMessages: 4,
  manageChannels: 8,
  connect: CONNECT,
  speak: SPEAKER,
  stream: STREAM,
};
export function permits(rights, permission) {
  return Number.isInteger(rights) && (permission === 'view' || Boolean(rights & permissions[permission]));
}
export function permitsLane(rights, lane) {
  return (
    permits(rights, 'connect') &&
    permits(rights, lane === 'voice' ? 'speak' : 'stream') &&
    (lane !== 'voice' || !(rights & DEAFENED))
  );
}
export function permitsReceive(rights, lane) {
  return permits(rights, 'connect') && (!['voice', 'system'].includes(lane) || !(rights & DEAFENED));
}
