import { t } from './i18n.js';
// Binds authenticated peer grants to local devices and received tracks.
// Scope changes terminate the old call before the next provider is activated.

import { read, write } from './state.js';
import { fetchAttachment } from './attachment-channel.js';
import { loadAttachment } from './social-service.mjs';
import { bindJam, changeJamScope } from './wolfjam.js';
import { connectPeer } from './peer-session.js';
import { readMediaPreferences, watchMediaPreferences } from './media-engine.js';
import { outgoingScreen } from './display-publication.js';
import { setWhiteboardScreen } from './whiteboard.js';
import { activeVideoLanes } from './call-media.mjs';
import { voiceState } from './voice-roster.mjs';

let provider,
  detachProvider,
  currentScope = null,
  screenSession = null,
  local = {},
  quality = {},
  deafen = false,
  localStageSpeaker = false,
  localPresence = voiceState();
const sessions = new Map();
const watchedScreens = new Set();
const changed = () => window.dispatchEvent(new Event('peer-change'));
const notify = (error) =>
  window.dispatchEvent(new CustomEvent('peer-error', { detail: String(error.message || error) }));

const mixer = new Map(Object.entries(read('peerAudio', {})));
export function peerPlayback(id, lane) {
  const values = mixer.get(id)?.[lane] || {};
  return {
    muted: values.muted === true,
    volume: Number.isFinite(values.volume) ? Math.max(0, Math.min(200, values.volume)) : 100,
  };
}
export function setPeerPlayback(id, lane, patch) {
  if (typeof id !== 'string' || !['voice', 'system'].includes(lane)) return;
  const prior = peerPlayback(id, lane);
  if ('muted' in patch) prior.muted = Boolean(patch.muted);
  if (Number.isFinite(patch.volume)) prior.volume = Math.max(0, Math.min(200, Math.round(patch.volume)));
  mixer.set(id, { ...mixer.get(id), [lane]: prior });
  write('peerAudio', Object.fromEntries(mixer));
  for (const entry of sessions.values()) if (entry.remoteId === id) playback(entry);
}
function playback(entry, screenOnly = false) {
  const watching = entry.scope === currentScope && peerScreenWatching(entry.remoteId);
  if (entry.screenTrack) entry.screenTrack.enabled = watching;
  if (entry.systemTrack) entry.systemTrack.enabled = watching;
  const prefs = readMediaPreferences();
  for (const [lane, player] of entry.audio) {
    if (screenOnly && lane !== 'system') continue;
    if (lane === 'system' && !watching) {
      player.muted = true;
      player.pause();
      continue;
    }
    const mix = peerPlayback(entry.remoteId, lane);
    player.muted = deafen || mix.muted || entry.scope !== currentScope;
    const ratio = (prefs.outputVolume * mix.volume) / 10000;
    let boost = entry.gains.get(lane);
    if (ratio > 1 && !boost) {
      // HTMLMediaElement.volume caps at 1. Route amplified audio back through the
      // same output element so that its chosen sink and deafen state still apply.
      try {
        const context = (entry.context ??= new AudioContext());
        const source = context.createMediaStreamSource(player.srcObject);
        const gain = context.createGain(),
          destination = context.createMediaStreamDestination();
        gain.gain.value = ratio;
        source.connect(gain).connect(destination);
        boost = { source, gain, destination };
        entry.gains.set(lane, boost);
        player.srcObject = destination.stream;
        void context.resume().catch(notify);
      } catch (error) {
        notify(error);
      }
    }
    player.volume = Math.min(1, ratio);
    if (boost) boost.gain.gain.value = Math.max(1, ratio);
    if (player.setSinkId && player.sinkId !== prefs.outputDevice)
      void player.setSinkId(prefs.outputDevice).catch(notify);
    if (player.paused)
      void player.play().catch((error) => {
        if (error.name !== 'AbortError') notify(error);
      });
  }
}
function publish() {
  const active = [...sessions.values()].filter(
    (e) => e.scope === currentScope && e.purpose === 'call' && e.link?.state === 'connected'
  );
  const prefs = readMediaPreferences();
  const bridgePeers = active.filter((entry) => entry.link.bridgeMode).length;
  const tracks = local.screen ? { ...local, screen: outgoingScreen(local.screen) } : local;
  for (const entry of active) {
    playback(entry);
    void entry.link.publish(tracks, prefs, { server: quality, bridgePeers });
  }
}
export function refreshPeerMedia() {
  publish();
  changed();
}
export function peerScreenWatching(id) {
  return watchedScreens.has(id);
}
export function forgetPeerScreen(id) {
  if (!watchedScreens.delete(id)) return;
  for (const entry of sessions.values()) if (entry.remoteId === id) playback(entry, true);
}
export function setPeerScreenWatching(id, watching) {
  if (typeof id !== 'string' || typeof watching !== 'boolean' || !currentScope || watching === peerScreenWatching(id))
    return;
  if (watching) {
    if (!voiceParticipants(currentScope).some((person) => person.id === id && person.screen)) return;
    watchedScreens.add(id);
    for (const entry of sessions.values()) if (entry.remoteId === id) playback(entry, true);
  } else forgetPeerScreen(id);
  Promise.resolve(provider?.setWatching?.(currentScope, id, watching)).catch(notify);
  changed();
}
watchMediaPreferences(publish);
window.addEventListener('screen-publication-changed', publish);
let poll;
export function connectionStatus() {
  return {
    configured: Boolean(provider),
    connected: [...sessions.values()].filter((e) => e.link?.state === 'connected').length,
  };
}
export async function mediaBridgeDiagnostics() {
  const active = [...sessions.values()].filter(
    (entry) => entry.scope === currentScope && entry.purpose === 'call' && entry.link
  );
  const snapshots = await Promise.all(active.map((entry) => entry.link.bridgeStatus?.().catch(() => null)));
  return snapshots.filter(Boolean);
}
export function localCall(
  scope,
  tracks = {},
  serverQuality = {},
  deaf = false,
  stageSpeaker = false,
  ring = true,
  presence
) {
  localStageSpeaker = Boolean(scope && stageSpeaker);
  localPresence = voiceState(
    presence || {
      muted: !tracks.voice || tracks.voice.enabled === false || deaf,
      deaf,
      camera: Boolean(tracks.camera),
      screen: Boolean(tracks.screen),
    }
  );
  if (!scope || !localPresence.screen) screenSession = null;
  else if (!screenSession || scope !== currentScope || tracks.screen !== local.screen)
    screenSession = crypto.randomUUID();
  local = tracks;
  quality = serverQuality || {};
  deafen = deaf;
  if (scope !== currentScope) {
    currentScope = scope;
    changeJamScope(scope, () => provider?.participants?.(scope) || []);
    for (const entry of [...sessions.values()]) if (entry.purpose === 'call') entry.stop();
    watchedScreens.clear();
    clearInterval(poll);
    if (scope) poll = setInterval(publish, 5000);
    Promise.resolve(
      provider?.setCall?.(scope, {
        ring,
        stageSpeaker: localStageSpeaker,
        presence: localPresence,
        screenSession,
      })
    ).catch(notify);
  }
  if (scope) {
    provider?.setStageSpeaker?.(scope, localStageSpeaker);
    provider?.setPresence?.(scope, localPresence, screenSession);
  }
  setWhiteboardScreen(scope ? tracks.screen : null);
  publish();
}
export function voiceParticipants(scope) {
  if (!scope) return [];
  const entries = new Map(
    [...sessions.values()]
      .filter((e) => e.purpose === 'call' && e.scope === scope)
      .map((e) => [e.remoteId, e])
  );
  const announced = provider?.participants?.(scope);
  // Adapters without a signaling-presence API keep their existing connected
  // peer behavior. Embedded peers are based on authenticated heartbeats,
  // independent of whether the current media negotiation has connected.
  const people = Array.isArray(announced)
    ? announced
    : [...entries.values()]
        .filter((e) => e.link?.state === 'connected')
        .map((e) => ({ id: e.remoteId, name: e.name, stageSpeaker: e.stageSpeaker() }));
  return people.map((person) => {
    const entry = entries.get(person.id),
      connected = entry?.link?.state === 'connected',
      video = activeVideoLanes(connected ? entry.video : null, person),
      screen = person.screen || video.has('screen'),
      watching = screen && scope === currentScope && peerScreenWatching(person.id);
    if (!watching) video.delete('screen');
    return {
      ...person,
      connected,
      video,
      watching,
      camera: person.camera || video.has('camera'),
      screen,
      receivesScreen: connected && entry.receivesScreen(),
      speaking: connected && !person.muted ? entry.link.audioLevel('voice') : 0,
      systemLevel: connected && video.has('screen') ? entry.link.audioLevel('system') : 0,
    };
  });
}
export function otherCallers() {
  return voiceParticipants(currentScope);
}
export async function screenStats(remoteId = null) {
  const inbound = remoteId !== null;
  const active = [...sessions.values()].filter(
    (e) =>
      e.scope === currentScope &&
      e.purpose === 'call' &&
      e.link?.state === 'connected' &&
      (inbound
        ? e.remoteId === remoteId && peerScreenWatching(remoteId) && e.video.has('screen')
        : Boolean(local.screen))
  );
  const results = await Promise.all(
    active.map(async (entry) => {
      const snapshot = await entry.link.screenStats(inbound).catch(() => null);
      if (!snapshot || entry.scope !== currentScope || entry.link.state !== 'connected') return null;
      return {
        peerId: entry.remoteId,
        name: entry.name,
        direction: inbound ? 'inbound' : 'outbound',
        ...snapshot,
      };
    })
  );
  return results.filter(Boolean);
}
export async function downloadPeerAttachment(scope, id, att, onProgress) {
  const message = window.desktop.history.run('message', scope, id),
    authorized = message?.attachment;
  if (
    !authorized ||
    authorized.digest !== att?.digest ||
    authorized.key !== att?.key ||
    authorized.size !== att?.size
  )
    throw Error(t('Ek dosyası artık bu konuşmada yok.'));
  const links = [...sessions.values()]
    .filter((e) => e.scope === scope && e.purpose === 'history')
    .map((e) => e.link?.files);
  const blob = await fetchAttachment(
    scope,
    id,
    authorized,
    links,
    onProgress,
    () => provider?.fileLinks?.(scope, message.author) || []
  );
  const latest = window.desktop.history.run('message', scope, id)?.attachment;
  if (latest?.digest !== att.digest || latest.key !== att.key || latest.size !== att.size)
    throw Error(t('Ek dosyası artık bu konuşmada yok.'));
  return blob;
}
export function contactable() {
  return Boolean(provider?.invite);
}
export async function inviteCaller(id) {
  if (!provider?.invite || !currentScope) throw Error(t('Bağlantı hizmeti hazır değil.'));
  await provider.invite(currentScope, id);
}
export function canInviteStageSpeaker(id) {
  return Boolean(currentScope && provider?.canInviteStage?.(currentScope, id));
}
export async function inviteStageSpeaker(id) {
  if (!canInviteStageSpeaker(id)) throw Error(t('Bu katılımcıyı sahneye davet edemezsin.'));
  await provider.inviteStage(currentScope, id);
}
async function accept(adapter, grant) {
  if (adapter !== provider) return;
  const { scope, remoteId, purpose } = grant;
  if (purpose === 'call' && (!currentScope || scope !== currentScope)) return;
  const key = JSON.stringify([scope, remoteId, purpose]);
  sessions.get(key)?.stop();
  const entry = {
    scope,
    remoteId,
    purpose,
    name: grant.displayName || remoteId,
    audio: new Map(),
    video: new Map(),
    gains: new Map(),
    context: null,
    receivesScreen: () =>
      purpose === 'call' &&
      (!grant.lanesAllowed || grant.lanesAllowed('screen', 'send')) &&
      (!grant.wantsLane || grant.wantsLane('screen')),
    stageSpeaker: () => grant.stageSpeaker?.(),
  };
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    entry.link?.close();
    grant.ended?.();
    for (const audio of entry.audio.values()) {
      audio.pause();
      audio.srcObject = null;
    }
    for (const { source, gain, destination } of entry.gains.values()) {
      source.disconnect();
      gain.disconnect();
      destination.stream.getTracks().forEach((track) => track.stop());
    }
    entry.gains.clear();
    if (entry.context) void entry.context.close().catch(() => {});
    if (sessions.get(key) === entry) sessions.delete(key);
    if (!provider?.participants && purpose === 'call') watchedScreens.delete(remoteId);
    changed();
    publish();
  }
  entry.stop = stop;
  sessions.set(key, entry);
  try {
    const link = await connectPeer(grant, {
      history: window.desktop.history,
      loadLocal: loadAttachment,
      onJam: scope.startsWith('server/') ? bindJam : undefined,
      onRemote(lane, track) {
        if (stopped || scope !== currentScope) return;
        if (lane === 'screen' || lane === 'system') {
          track.enabled = peerScreenWatching(remoteId);
          if (lane === 'screen') entry.screenTrack = track;
          else entry.systemTrack = track;
        }
        const stream = new MediaStream([track]);
        if (track.kind === 'audio') {
          const player = new Audio();
          entry.audio.set(lane, player);
          player.srcObject = stream;
          playback(entry);
        } else {
          const update = () => {
            if (stopped) return;
            if (lane === 'screen' && track.readyState === 'ended' && !provider?.participants)
              forgetPeerScreen(remoteId);
            if (track.muted || track.readyState === 'ended') entry.video.delete(lane);
            else entry.video.set(lane, stream);
            changed();
          };
          for (const event of ['mute', 'unmute', 'ended']) track.addEventListener(event, update);
          update();
        }
      },
      onState(state) {
        if (state === 'closed') stop();
        else {
          changed();
          publish();
        }
      },
      onError: notify,
    });
    if (stopped) {
      link.close();
      return;
    }
    entry.link = link;
    publish();
    changed();
  } catch (error) {
    stop();
    notify(error);
  }
}
// Trusted composition root calls this once it has an authenticated rendezvous
// implementation. There is deliberately no default server or implicit discovery.
export function installConnectionProvider(adapter) {
  detachProvider?.();
  watchedScreens.clear();
  provider = null;
  for (const entry of [...sessions.values()]) entry.stop();
  if (!adapter) {
    detachProvider = null;
    changed();
    return;
  }
  provider = adapter;
  detachProvider = adapter.subscribe((grant) => {
    void accept(adapter, grant);
  });
  if (currentScope)
    Promise.resolve(
      adapter.setCall?.(currentScope, {
        ring: false,
        stageSpeaker: localStageSpeaker,
        presence: localPresence,
        screenSession,
      })
    ).catch(notify);
  changed();
}
window.addEventListener('pagehide', () => installConnectionProvider(null), { once: true });
