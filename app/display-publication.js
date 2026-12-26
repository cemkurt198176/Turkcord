import { registerDisplayPreview, setFilteredPreview } from './share-preview.mjs';

const displays = new WeakMap(),
  sessions = new Map();
const changed = () => window.dispatchEvent(new Event('screen-publication-changed'));

export function registerDisplay(track) {
  if (displays.has(track)) return;
  registerDisplayPreview(track);
  displays.set(track, { outgoing: null, session: null, retired: false });
}
function matchQuality(track, copy) {
  copy.contentHint = track.contentHint;
  const settings = track.getSettings(),
    limits = {};
  for (const key of ['width', 'height', 'frameRate']) {
    if (settings[key] > 0) limits[key] = { max: settings[key] };
  }
  return copy.applyConstraints(limits).catch(() => {});
}
export async function updateDisplayQuality(track) {
  const display = displays.get(track);
  if (!display || display.retired) return;
  const session = display.session,
    fps = track.getSettings().frameRate;
  if (session && fps > 0) void window.desktop.sourceBoard('filter-rate', session.lease, fps).catch(() => {});
  if (display.outgoing) await matchQuality(track, display.outgoing);
}
function regularTrack(track) {
  const copy = track.clone();
  copy.contentHint = track.contentHint;
  return copy;
}
export function outgoingScreen(track) {
  const display = displays.get(track);
  if (!display) return track;
  if (display.retired || track.readyState === 'ended') return null;
  return (display.outgoing ??= regularTrack(track));
}

// A display capturer can retain its last picture. On returning to OS-protected
// capture, drain that picture before giving a fresh regular track to any sender.
function restoreRegular(track, display) {
  const copy = regularTrack(track);
  copy.enabled = false;
  const probe = track.clone();
  const reader = new MediaStreamTrackProcessor({ track: probe, maxBufferSize: 1 }).readable.getReader();
  let active = true;
  const cancel = () => {
    if (!active) return;
    active = false;
    probe.stop();
    void reader.cancel().catch(() => {});
    if (display.cancelWarmup === cancel) display.cancelWarmup = null;
  };
  display.cancelWarmup = cancel;
  void (async () => {
    let first = null;
    try {
      while (active) {
        const { value, done } = await reader.read();
        if (done || !value) return;
        const stamp = value.timestamp;
        value.close();
        if (first !== null && stamp > first && display.outgoing === copy) {
          copy.enabled = true;
          setFilteredPreview(track, null);
          return;
        }
        first = stamp;
      }
    } finally {
      cancel();
    }
  })().catch(() => {});
  return copy;
}

function finish(session, restore = true) {
  if (!sessions.delete(session.lease)) return;
  const { track, display, output } = session;
  clearTimeout(session.timer);
  clearInterval(session.refresh);
  session.first(false);
  if (display.session === session) {
    display.session = null;
    if (output && display.outgoing === output) {
      display.outgoing = restore && track.readyState === 'live' ? restoreRegular(track, display) : null;
      if (!restore) setFilteredPreview(track, null);
      changed();
    }
  }
  output?.stop();
}
export function forgetDisplay(track) {
  const display = displays.get(track);
  if (!display) return;
  display.retired = true;
  display.cancelWarmup?.();
  if (display.session) finish(display.session, false);
  display.outgoing?.stop();
  display.outgoing = null;
}

globalThis.window?.desktop?.onSourceBoardFilterEnd?.((lease) => {
  const session = sessions.get(lease);
  if (session) finish(session);
});
function paintPrivateFrame(session, frame) {
  const settings = session.track.getSettings();
  const scale = Math.min(
    1,
    (settings.width || frame.displayWidth) / frame.displayWidth,
    (settings.height || frame.displayHeight) / frame.displayHeight
  );
  const width = Math.max(1, Math.round(frame.displayWidth * scale)),
    height = Math.max(1, Math.round(frame.displayHeight * scale));
  const canvas = session.canvas;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  if (!session.output) {
    const output = canvas.captureStream(0).getVideoTracks()[0];
    session.output = output;
    output.contentHint = session.track.contentHint;
    // WGC need not emit a new frame on a static desktop. Refresh the last
    // clean picture so newly attached senders can encode their first frame.
    session.refresh = setInterval(() => {
      if (performance.now() - session.painted < 900) return;
      output.requestFrame();
      session.context.drawImage(canvas, 0, 0);
    }, 1000);
  }
  session.output.requestFrame();
  session.context.drawImage(frame, 0, 0, width, height);
  session.output.requestFrame();
  session.painted = performance.now();
  session.first(true);
}
globalThis.window?.addEventListener('message', (event) => {
  const data = event.data;
  if (
    event.source !== window ||
    event.origin !== location.origin ||
    data?.type !== 'turkcord-private-display-frame' ||
    !(data.frame instanceof VideoFrame)
  )
    return;
  const session = sessions.get(data.lease),
    frame = data.frame;
  try {
    if (session) paintPrivateFrame(session, frame);
  } catch {
    if (session) void terminate(session);
  } finally {
    frame.close();
  }
});
async function terminate(session) {
  // The host restores OS exclusion before acknowledging or notifying us.
  try {
    await window.desktop.sourceBoard('filter-stop', session.lease);
    finish(session);
  } catch {
    /* The source remains on the filtered track until its host closes. */
  }
}
export async function beginPrivateDisplay(track, lease, isCurrent) {
  const display = displays.get(track);
  if (!display || display.retired || !isCurrent()) return;
  if (
    typeof HTMLCanvasElement.prototype.captureStream !== 'function' ||
    typeof MediaStreamTrackProcessor !== 'function'
  )
    return false;
  // A prior board may be closing while a new one opens on the same display.
  if (display.session) await terminate(display.session);
  if (!isCurrent() || display.session) return;
  const canvas = document.createElement('canvas'),
    context = canvas.getContext('2d', { alpha: false });
  if (!context) return false;
  let first;
  const firstFrame = new Promise((done) => {
    first = done;
  });
  const session = { track, display, lease, canvas, context, first, output: null };
  display.session = session;
  sessions.set(lease, session);
  const started = window.desktop
    .sourceBoard('filter-start', lease, { fps: track.getSettings().frameRate })
    .catch(() => false);
  try {
    const received = await Promise.race([
      started.then((okay) => (okay ? firstFrame : false)),
      new Promise((resolve) => {
        session.timer = setTimeout(() => resolve(false), 6500);
      }),
    ]);
    if (!received || !isCurrent() || display.session !== session) {
      await terminate(session);
      return false;
    }
    clearTimeout(session.timer);
    const output = session.output;
    await matchQuality(track, output);
    if (!isCurrent() || display.session !== session) {
      await terminate(session);
      return false;
    }
    display.cancelWarmup?.();
    const previous = display.outgoing;
    display.outgoing = output;
    // Retire the only copy that RTC senders could have retained, including a
    // pending negotiation. The original is reserved for local screenshots.
    previous?.stop();
    setFilteredPreview(track, new MediaStream([output]));
    changed();
    if (await window.desktop.sourceBoard('filter-commit', lease)) return true;
    await terminate(session);
    return false;
  } catch {
    await terminate(session);
    return false;
  }
}
