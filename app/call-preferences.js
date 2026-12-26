// These switches control the profile's viewing layout. Voice stays connected.
export function visibleCallFeeds(items, { showNonVideo = true, showOwnCamera = true } = {}) {
  return items.filter((item) => {
    if (item.self && item.lane === 'camera' && !showOwnCamera) return false;
    return showNonVideo || Boolean(item.stream) || item.lane !== 'camera';
  });
}
