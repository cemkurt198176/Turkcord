// Local playback metadata belongs to the capture track, independent of the call's whiteboard session.
const sources = new WeakMap();
let outsideByView = {};

export function setPreviewSource(track, view, displayId) {
  sources.set(track, { view, displayId });
}
// An unidentified full-display capture cannot safely follow monitor changes.
export function lostDisplay(track, removedId) {
  const source = sources.get(track);
  return source?.view === 'display' && (!source.displayId || source.displayId === String(removedId));
}
export function setPreviewCoverage(coverage) {
  outsideByView = coverage || {};
}

export function insideOwnCapture(item, windowName) {
  if (!item.self || item.lane !== 'screen') return false;
  const track = item.stream?.getVideoTracks()[0];
  if (!track) return false;
  const source = sources.get(track);
  if (source?.view === 'display') {
    // Use bounded playback until the window's monitor is known.
    return !source.displayId || !outsideByView[windowName]?.includes(source.displayId);
  }
  if (!source) return track.getSettings?.().displaySurface === 'monitor';
  return source.view === windowName;
}

// All local surfaces that can see themselves use one preview clock. Reading at
// most one recent frame per tick breaks the capture -> paint -> capture race.
// The original desktop track is still the input to WebRTC and to other views.
const previews = new WeakMap();
const unsupported = new WeakSet();
const previewInterval = 1000 / 24;

function sampledPreview(track, original) {
  if (typeof MediaStreamTrackProcessor !== 'function' || typeof MediaStreamTrackGenerator !== 'function')
    return null;
  let input,
    reader,
    output,
    writer,
    timer,
    closed = false;
  const viewers = new Set();
  const session = { viewers, stream: null, close };
  function close(failed = false) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    track.removeEventListener('ended', onEnd);
    previews.delete(track);
    if (failed) {
      unsupported.add(track);
      for (const video of viewers) if (video.srcObject === session.stream) video.srcObject = original;
    }
    viewers.clear();
    void reader?.cancel().catch(() => {});
    void writer?.abort().catch(() => {});
    input?.stop();
    output?.stop();
  }
  function onEnd() {
    close();
  }
  async function sample() {
    if (closed) return;
    for (const video of viewers) {
      if (!video.isConnected || video.ownerDocument.defaultView?.closed || video.srcObject !== session.stream)
        viewers.delete(video);
    }
    if (!viewers.size || track.readyState === 'ended') {
      close();
      return;
    }
    let frame;
    try {
      const { value, done } = await reader.read();
      frame = value;
      if (closed) return;
      if (done) {
        close(track.readyState !== 'ended');
        return;
      }
      await writer.write(frame);
      if (!closed) timer = setTimeout(sample, previewInterval);
    } catch {
      if (!closed) close(true);
    } finally {
      frame?.close();
    }
  }
  try {
    input = track.clone();
    reader = new MediaStreamTrackProcessor({ track: input, maxBufferSize: 1 }).readable.getReader();
    output = new MediaStreamTrackGenerator({ kind: 'video' });
    writer = output.writable.getWriter();
    session.stream = new MediaStream([output]);
    track.addEventListener('ended', onEnd, { once: true });
    previews.set(track, session);
    timer = setTimeout(sample, 0);
    return session;
  } catch {
    close(true);
    return null;
  }
}

const displayViews = new WeakMap();

// Replace every local consumer as well. A raw self-preview inside a captured
// monitor would otherwise put the palette back into the transmitted picture.
export function setFilteredPreview(track, filtered) {
  const view = displayViews.get(track);
  if (!view) return;
  previews.get(view.filtered?.getVideoTracks()[0] || track)?.close();
  view.filtered = filtered;
  for (const [video, item] of view.videos) {
    if (video.ownerDocument.defaultView?.closed || (!video.isConnected && !video.srcObject)) {
      view.videos.delete(video);
      continue;
    }
    video.srcObject = previewStreamFor(video, item);
  }
}
export function registerDisplayPreview(track) {
  displayViews.set(track, { filtered: null, videos: new Map() });
}

export function previewStreamFor(video, item) {
  const sourceTrack = item.self && item.lane === 'screen' ? item.stream?.getVideoTracks()[0] : null;
  const view = sourceTrack && displayViews.get(sourceTrack);
  if (view) {
    view.videos.set(video, item);
    if (view.videos.size > 32)
      for (const v of view.videos.keys()) if (!v.isConnected && v !== video) view.videos.delete(v);
  }
  const original = view?.filtered || item.stream;
  if (!insideOwnCapture(item, video.ownerDocument.defaultView.name || 'main')) return original;
  const track = original.getVideoTracks()[0];
  if (track.readyState !== 'live' || unsupported.has(track)) return original;
  const session = previews.get(track) ?? sampledPreview(track, original);
  if (!session) return original;
  session.viewers.add(video);
  return session.stream;
}

export function releaseSharePreview(track) {
  const view = displayViews.get(track);
  if (view?.filtered) previews.get(view.filtered.getVideoTracks()[0])?.close();
  displayViews.delete(track);
  previews.get(track)?.close();
}

// All rectangles here are native Electron coordinates (DIPs), including negative monitor origins.
export function outsideDisplays(windowBounds, displays) {
  const { x, y, width, height } = windowBounds;
  if (width <= 0 || height <= 0) return [];
  return displays
    .filter(
      ({ bounds: b }) => x + width <= b.x || b.x + b.width <= x || y + height <= b.y || b.y + b.height <= y
    )
    .map((display) => String(display.id));
}
