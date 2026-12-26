export const bandwidthProfiles = {
  saver: { voice: 24, height: 480, fps: 15 },
  balanced: { voice: 40, height: 720, fps: 30 },
  quality: { voice: 128, height: 1080, fps: 60 },
};

export function captureLimit(preferences, source, server = {}) {
  const profile = bandwidthProfiles[preferences.bandwidth] || bandwidthProfiles.saver;
  const camera = source === 'camera';
  const height = (camera ? preferences.cameraHeight : preferences.streamHeight) ?? profile.height;
  const fps = camera ? profile.fps : (preferences.streamFps ?? profile.fps);
  // Zero requests the original source size. A room ceiling still applies.
  return {
    height: server?.height > 0 ? Math.min(height || Infinity, server.height) : height,
    fps: server?.fps > 0 ? Math.min(fps, server.fps) : fps,
  };
}

// A ceiling per RTP sender, not reserved bandwidth. WebRTC still responds to CPU
// pressure, packet loss and congestion. A mesh sends a separate copy to each peer.
export function senderBudget(kind, prefs, { server = {}, sourceWidth, sourceHeight } = {}) {
  const profile = bandwidthProfiles[prefs.bandwidth] || bandwidthProfiles.saver;
  if (kind === 'voice' || kind === 'system') {
    const kbps = kind === 'system' ? Math.max(64, profile.voice) : profile.voice;
    return { maxBitrate: 1000 * Math.min(kbps, server?.bitrateKbps || Infinity) };
  }
  const { height, fps } = captureLimit(prefs, kind, server);
  const targetHeight = Math.min(height || sourceHeight || 1080, sourceHeight || Infinity);
  const aspect = sourceWidth && sourceHeight ? sourceWidth / sourceHeight : 16 / 9;
  const pixels = targetHeight * targetHeight * aspect;
  const bitsPerPixel = kind === 'screen' ? 0.1 : 0.075;
  const bitrate = Math.round((pixels * fps * bitsPerPixel) / 1000) * 1000;
  return { maxBitrate: Math.max(250000, Math.min(50000000, bitrate)), maxFramerate: fps };
}

// Match the native Iroh datagram bridge's per-peer and aggregate limits with
// headroom for packet framing, ICE, DTLS and RTP. Screen detail receives most
// of the remaining video bandwidth when both video tracks are being sent.
export function bridgeVideoBitrate(kind, { path, peerCount = 1, lanes, prefs, server = {} }) {
  if (kind !== 'camera' && kind !== 'screen') return Infinity;
  const direct = path === 'direct';
  const total = Math.min(
    direct ? 11000000 : 2600000,
    (direct ? 42000000 : 10400000) / Math.max(1, peerCount)
  );
  const audio = ['voice', 'system'].reduce(
    (sum, lane) => sum + (lanes.includes(lane) ? senderBudget(lane, prefs, { server }).maxBitrate : 0),
    0
  );
  const video = Math.max(0, total - audio);
  const share = lanes.includes('camera') && lanes.includes('screen') ? (kind === 'screen' ? 0.62 : 0.38) : 1;
  return Math.max(80000, Math.floor(video * share));
}
