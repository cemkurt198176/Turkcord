export const activeAudioLevel = (level) => Number(level) >= 0.02;

// A negotiated receiver track can stay live after replaceTrack(null). An
// explicit stop from the owner's current, authenticated session takes effect
// immediately. Legacy providers may omit the media flags altogether.
export function activeVideoLanes(received, announcement) {
  const video = new Map(received);
  for (const lane of ['screen', 'camera']) {
    const track = video.get(lane)?.getVideoTracks()[0];
    if (announcement?.[lane] === false || !track || track.readyState === 'ended' || track.muted)
      video.delete(lane);
  }
  return video;
}

// Sample the captured system-audio track directly without playing it back.
export function createShareAudioMeter() {
  let track, context, source, analyser, samples;
  return {
    bind(next) {
      if (track === next) return;
      source?.disconnect();
      if (context) void context.close().catch(() => {});
      track = next;
      context = source = analyser = null;
      if (!track) return;
      try {
        context = new AudioContext();
        source = context.createMediaStreamSource(new MediaStream([track]));
        analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        samples = new Float32Array(analyser.fftSize);
        source.connect(analyser);
        void context.resume().catch(() => {});
      } catch {
        if (context) void context.close().catch(() => {});
        context = source = analyser = null;
      }
    },
    level() {
      if (!analyser || !track.enabled || track.muted || track.readyState !== 'live') return 0;
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      return Math.sqrt(energy / samples.length);
    },
  };
}

const playback = new WeakMap();
const advancingStreams = new WeakMap();

// Some Chromium receivers survive a DOM move or an occlusion transition with
// a live input track but a paused or stalled video element. Repair the element
// locally, leaving peer connections, capture tracks and other viewers intact.
export function maintainPlayback(video, camera, restored = false, now = performance.now()) {
  const stream = video?.srcObject;
  const track = stream?.getVideoTracks()[0];
  if (
    !video?.isConnected ||
    !track ||
    track.muted ||
    track.readyState !== 'live' ||
    video.ownerDocument.hidden
  )
    return;
  const frames = video.getVideoPlaybackQuality?.().totalVideoFrames;
  let state = playback.get(video);
  if (!state || state.stream !== stream) {
    state = { stream, frames, advanced: now, rebound: -Infinity, attempted: -Infinity };
    playback.set(video, state);
  } else if (frames !== state.frames) {
    state.frames = frames;
    state.advanced = now;
    advancingStreams.set(stream, { video, at: now });
  }
  const witness = advancingStreams.get(stream);
  const siblingPlaying = witness && witness.video !== video && now - witness.at < 1200;
  const stalled =
    frames !== undefined &&
    now - state.advanced >= (siblingPlaying ? 2400 : 6500) &&
    (siblingPlaying || camera);
  if ((restored || stalled) && now - state.rebound > (restored ? 800 : 10000)) {
    video.srcObject = null;
    video.srcObject = stream;
    state.rebound = state.advanced = now;
    state.frames = video.getVideoPlaybackQuality?.().totalVideoFrames;
  } else if (!video.paused || now - state.attempted < 900) return;
  state.attempted = now;
  void video.play().catch(() => {});
}

// Use the feed meter already sampled for the tiles. Captured system sound
// belongs to a share, never to its owner's microphone or voice roster.
export function updateSpeakerLabels(rows, feeds, scope) {
  const active = new Set();
  for (const feed of feeds) {
    if (feed.lane !== 'camera' || feed.muted || !activeAudioLevel(feed.speaking)) continue;
    active.add(feed.self ? 'me' : feed.id);
  }
  for (const row of rows) {
    const { callScope, key } = row.dataset;
    const here = Boolean(scope) && (!callScope || callScope === scope);
    row.classList.toggle('speaking', here && active.has(key === 'self' ? 'me' : key));
  }
}
