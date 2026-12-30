import { jamCommand, showJam } from './wolfjam.js';
import { t } from './i18n.js';
// One call owns the local devices. The main view and floating windows reuse
// its feeds. Changing a view must not restart a microphone or a peer session.

import { createShareAudioMeter, updateSpeakerLabels } from './call-media.mjs';
import { createCallViewer, syncFeed } from './call-view.js';
import { lostDisplay, setPreviewCoverage } from './share-preview.mjs';
import { createFloatingViewer } from './floating-viewer.js';
import {
  peerPlayback,
  setPeerPlayback,
  otherCallers,
  localCall,
  contactable,
  inviteCaller,
  setPeerScreenWatching,
  canInviteStageSpeaker,
  inviteStageSpeaker,
} from './peer-runtime.js';
import { getProfile, read, write } from './state.js';
import { el, action, avatar, glyph, textButton, notify, modal, popover, closePopover } from './ui.js';
import {
  createMicrophone,
  startCamera,
  stopStream,
  playSound,
  effectsMuted,
  playEntranceSound,
  readMediaPreferences,
  updateMediaPreferences,
  watchMediaPreferences,
  applyScreenQuality,
  supportsLiveShareSound,
  setShareSoundEnabled,
  mediaDeviceError,
} from './media-engine.js';
import { chooseDisplayStream, editStreamQuality, showReceivedQuality } from './share.js';
import { getSocialService, loadAttachment } from './social-service.mjs';
import { renderStage } from './stage.js';
import {
  profileForServer,
  serverCan,
  canModerateVoice,
  moderateVoice,
  moderateMember,
  memberRoles,
} from './server-policy.js';
import { publishSpace } from './embedded-peers.js';
import { DEAFENED } from './peer-rights.mjs';
import { whiteboardActive, toggleWhiteboard } from './whiteboard.js';
import { visibleCallFeeds } from './call-preferences.js';
import { showAudioPopover, showCameraPopover } from './audio-popover.js';
import { callPeerEvents, toggleEffectiveMute } from './call-events.mjs';
import { cancelButtonSound, setCallAudioMuted } from './button-sounds.js';
export const call = {
  active: false,
  info: null,
  muted: read('muted', false),
  deaf: read('deaf', false),
  camera: null,
  shared: null,
  mic: null,
  micUnavailable: false,
  started: 0,
  participants: [],
  activity: '',
  epoch: 0,
};
setCallAudioMuted(call.deaf);
function sound(k) {
  cancelButtonSound();
  return Promise.resolve(playSound(k)).catch(() => {});
}
const shareAudio = createShareAudioMeter();
let nativeRendering = false;
function syncMedia() {
  const systemAudio = call.shared?.getAudioTracks()[0];
  const deaf = call.deaf || deafenedByServer();
  setCallAudioMuted(deaf);
  shareAudio.bind(systemAudio);
  if (nativeRendering !== call.active) {
    nativeRendering = call.active;
    void window.desktop?.setCallRendering?.(call.active)?.catch(() => {});
  }
  const info = call.info,
    scope = call.active
      ? info.serverId
        ? 'server/' + info.serverId + '/' + info.id
        : 'dm/' + info.id
      : null;
  const tracks = {
    voice: call.mic?.stream.getAudioTracks()[0],
    camera: call.camera?.getVideoTracks()[0],
    screen: call.shared?.getVideoTracks()[0],
    system: systemAudio,
  };
  localCall(
    scope,
    tracks,
    info?.serverId ? getSocialService().read().serverInfo[info.serverId]?.quality : null,
    deaf,
    Boolean(info?.stage && call.stageSpeaker),
    !info?.incoming,
    {
      muted: microphoneMuted(),
      deaf,
      camera: Boolean(tracks.camera),
      screen: Boolean(tracks.screen),
    }
  );
}
let presence = { peers: new Set(), viewers: new Set() };
function updateCallPresence() {
  const peers = otherCallers();
  presence = callPeerEvents(presence, peers, { active: call.active, sharing: Boolean(call.shared) });
  if (call.active && !call.deaf && !deafenedByServer()) for (const effect of presence.effects) sound(effect);
  call.participants = call.active ? peers.map((p) => p.name) : [];
}
function changed() {
  syncMedia();
  updateCallPresence();
  window.dispatchEvent(new Event('call-change'));
}
window.addEventListener('peer-change', () => {
  updateCallPresence();
  window.dispatchEvent(new Event('call-change'));
});
window.addEventListener('peer-error', (e) => notify(e.detail));
let micPending = false,
  cameraPending = false,
  sharePending = false;
let cameraGeneration = 0,
  previewDialog = null,
  liveCameraPrefs = readMediaPreferences();
let chatOpen = false,
  localVoiceLevel = 0,
  floatingMeterClock,
  meterFeeds = null;
let callSettings = () => {},
  callNavigate = () => {};
let viewPrefs = { showNonVideo: true, showOwnCamera: true, ...read('callView', {}) };
function changeView(key) {
  viewPrefs = { ...viewPrefs, [key]: !viewPrefs[key] };
  write('callView', viewPrefs);
  redraw();
}
function callRoom() {
  return call.info?.serverId ? getSocialService().read().serverInfo[call.info.serverId] : null;
}
function deafenedByServer(room = callRoom()) {
  return Boolean(room?.channels.find((c) => c.id === call.info.id)?.peerRights & DEAFENED);
}
function roomAllows(permission, info = call.info) {
  if (!info?.serverId) return true;
  return serverCan(getSocialService().read().serverInfo[info.serverId], 'me', permission, info.id);
}
export function microphoneMuted(room = callRoom()) {
  return (
    call.muted ||
    call.deaf ||
    Boolean(
      call.active &&
        (!call.mic ||
          (call.info.serverId && !serverCan(room, 'me', 'speak', call.info.id)) ||
          deafenedByServer(room) ||
          (call.info.stage && !call.stageSpeaker))
    )
  );
}
export function microphoneLabel() {
  if (call.active && call.micUnavailable && !call.muted && !call.deaf) return t('Mikrofonu yeniden dene');
  return call.muted || call.deaf ? t('Susturmayı kaldır') : t('Sustur');
}
function feeds() {
  if (meterFeeds) return meterFeeds;
  const service = getSocialService(),
    social = service.stored?.() ?? service.read();
  const room = social.serverInfo[call.info?.serverId] || null,
    user = profileForServer(getProfile(), room);
  const muted = microphoneMuted(room),
    speaking = muted ? 0 : localVoiceLevel;
  const items = [
    {
      key: 'self:camera',
      self: true,
      lane: 'camera',
      user,
      name: user.name,
      stream: call.camera,
      mirror: readMediaPreferences().mirrorCamera,
      speaking,
      connected: true,
      muted,
      deaf: call.deaf || deafenedByServer(room),
    },
  ];
  if (call.shared)
    items.unshift({
      key: 'self:screen',
      self: true,
      lane: 'screen',
      name: t('Ekran paylaşımı'),
      stream: call.shared,
      speaking: shareAudio.level(),
      connected: true,
    });
  const people = social.people;
  for (const peer of otherCallers()) {
    items.push({
      key: peer.id + ':camera',
      id: peer.id,
      lane: 'camera',
      user: people[peer.id],
      name: peer.name,
      stream: peer.video.get('camera'),
      speaking: peer.speaking,
      connected: peer.connected,
      muted: peer.muted,
      deaf: peer.deaf,
    });
    // Keep an announced share in the layout even before a track is requested.
    // The main grid and every detached window share one local subscription.
    if (peer.screen)
      items.push({
        key: peer.id + ':screen',
        id: peer.id,
        lane: 'screen',
        name: peer.name + ' · ' + t('Ekran paylaşımı'),
        watching: peer.watching,
        setWatching: (watching) => setPeerScreenWatching(peer.id, watching),
        stream: peer.watching ? peer.video.get('screen') : null,
        speaking: peer.watching ? peer.systemLevel : 0,
        connected: peer.connected,
      });
  }
  return items;
}
const redraw = () => window.dispatchEvent(new Event('call-change'));
window.addEventListener('whiteboard-state', redraw);
function viewCommands(command) {
  command(t('Görüntüsü Olmayan Katılımcıları Göster'), () => changeView('showNonVideo'), {
    checked: viewPrefs.showNonVideo,
    external: true,
  });
  command(t('Kameramı Göster'), () => changeView('showOwnCamera'), {
    checked: viewPrefs.showOwnCamera,
    external: true,
  });
}
function openPerson(item) {
  window.dispatchEvent(
    new CustomEvent('call-person-profile', { detail: { person: item.self ? 'me' : item.id } })
  );
}
function navigationChoices(item) {
  const info = call.info,
    entries = [];
  if (info.serverId) {
    entries.push(
      [
        t('Ses Kanalına Git'),
        () => callNavigate({ type: 'server', serverId: info.serverId, channelId: info.id, call: false }),
        { external: true },
      ],
      [t('Sunucuya Git'), () => callNavigate({ type: 'server', serverId: info.serverId }), { external: true }]
    );
  } else
    entries.push([
      t('Konuşmaya Git'),
      () => callNavigate({ type: 'home', conversationId: info.id }),
      { external: true },
    ]);
  if (!item.self) {
    const state = getSocialService().read(),
      dm = state.conversations.find((chat) => !chat.group && !chat.archived && chat.people.includes(item.id));
    if (dm)
      entries.push([
        t('Direkt Mesaja Git'),
        () => callNavigate({ type: 'home', conversationId: dm.id }),
        { external: true },
      ]);
  }
  return entries;
}
async function setServerVoice(id, restriction, checked) {
  const info = call.info;
  if (!info?.serverId) return;
  const service = getSocialService();
  service.change((state) => moderateVoice(state.serverInfo[info.serverId], id, restriction, checked));
  window.dispatchEvent(new Event('social-change'));
  await publishSpace(info.serverId);
}
function openModeration(item) {
  const info = call.info,
    room = callRoom();
  if (!canModerateVoice(room, item.id)) return;
  const dialog = modal(t('Mod Görünümü')),
    person = getSocialService().read().people[item.id];
  dialog.body.append(
    avatar(person || { name: item.name }),
    el('h3', '', item.name),
    el(
      'p',
      '',
      t('Roller: {roles}', {
        roles: memberRoles(room, item.id).map((role) => role.name).join(', ') || '@everyone',
      })
    )
  );
  function checkbox(label, restriction) {
    const row = el('label', 'peer-field', label),
      input = el('input');
    input.type = 'checkbox';
    input.checked = Boolean(room.voiceModeration?.[item.id]?.[restriction]);
    input.onchange = async () => {
      input.disabled = true;
      try {
        await setServerVoice(item.id, restriction, input.checked);
      } catch (e) {
        notify(e.message);
        input.checked = Boolean(callRoom()?.voiceModeration?.[item.id]?.[restriction]);
      } finally {
        input.disabled = false;
      }
    };
    row.append(input);
    dialog.body.append(row);
  }
  checkbox(t('Sunucuda Sustur'), 'muted');
  checkbox(t('Sunucuda Sağırlaştır'), 'deafened');
  for (const [operation, label] of [
    ['timeout', t('10 Dakika Zaman Aşımı')],
    ['kick', t('Sunucudan At')],
    ['ban', t('Sunucudan Yasakla')],
  ]) {
    dialog.body.append(
      textButton(label, () => {
        if (!canModerateVoice(callRoom(), item.id)) return;
        const confirm = modal(label);
        confirm.body.append(
          el('p', '', t("{name} için bu işlemi uygulamak istiyor musun?", { name: item.name })),
          textButton(t('Vazgeç'), confirm.close),
          textButton(
            label,
            async () => {
              try {
                const service = getSocialService();
                service.change((s) => {
                  const current = s.serverInfo[info.serverId];
                  if (!canModerateVoice(current, item.id)) throw Error(t('Bu işlem için iznin yok.'));
                  moderateMember(current, item.id, operation);
                });
                window.dispatchEvent(new Event('social-change'));
                await publishSpace(info.serverId);
                confirm.close();
                dialog.close();
              } catch (e) {
                notify(e.message);
              }
            },
            'primary'
          )
        );
      })
    );
  }
  if ((room.timeouts?.[item.id] || 0) > Date.now())
    dialog.body.append(
      textButton(t('Zaman Aşımını Kaldır'), async () => {
        try {
          getSocialService().change((s) => moderateMember(s.serverInfo[info.serverId], item.id, 'untimeout'));
          await publishSpace(info.serverId);
          window.dispatchEvent(new Event('social-change'));
          dialog.close();
        } catch (e) {
          notify(e.message);
        }
      })
    );
}
const viewer = createCallViewer({
  sources: feeds,
  visible: () => visibleCallFeeds(feeds(), viewPrefs),
  redraw,
  report: notify,
  popout: detachCall,
  menuControls(item, node, command, { separator, submenu, views }) {
    command(t('Profil'), () => openPerson(item), { external: true });
    separator();
    if (item.self && item.lane === 'screen') {
      command(whiteboardActive() ? t('Beyaz Tahtayı Kapat') : t('Beyaz Tahtayı Aç'), toggleWhiteboard, {
        checked: whiteboardActive(),
      });
      command(t('Yayın kalitesi'), changeShareQuality, { external: true });
      if (supportsLiveShareSound(call.shared)) command(shareSoundLabel(), toggleShareSound);
      command(t('Kaynağı değiştir'), selectShare, { external: true });
      command(t('Ekran paylaşımını durdur'), stopShare, { danger: true, external: true });
    } else if (item.self) {
      command(
        call.micUnavailable && !call.muted && !call.deaf ? t('Mikrofonu yeniden dene') : t('Sustur'),
        toggleMute,
        { checked: microphoneMuted(), disabled: !roomAllows('speak') }
      );
      command(t('Sağırlaştır'), toggleDeafen, {
        checked: call.deaf || deafenedByServer(),
        disabled: deafenedByServer(),
      });
      command(t('Kamera Önizlemesi'), cameraPreview, { external: true });
      command(call.camera ? t('Kamerayı Kapat') : t('Kamerayı Aç'), toggleCamera, {
        disabled: !roomAllows('stream'),
        external: true,
      });
      if (call.camera)
        command(
          t('Kameramı Yansıt'),
          () => {
            updateMediaPreferences({ mirrorCamera: !readMediaPreferences().mirrorCamera });
            redraw();
          },
          { checked: readMediaPreferences().mirrorCamera }
        );
      if (call.info.serverId)
        command(
          t('Sunucu Başına Profilini Düzenle'),
          () => callSettings('profile', { serverProfile: call.info.serverId }),
          { external: true }
        );
      submenu(t('Uygulamalar'), [
        [t('Aktivite Seç'), activity, { external: true }],
        [t('Ses Paneli'), openSoundboardDialog, { external: true }],
      ]);
    } else {
      const lane = item.lane === 'screen' ? 'system' : 'voice',
        mix = peerPlayback(item.id, lane);
      if (item.lane === 'screen') {
        command(
          item.watching ? t('Yayını izlemeyi bırak') : t('Yayını izle'),
          () => item.setWatching(!item.watching),
          { external: true }
        );
        if (item.stream)
          command(t('Alınan yayın kalitesi'), () => showReceivedQuality(item), { external: true });
      }
      command(
        lane === 'system' ? t('Yayını sustur') : t('Sustur'),
        () => setPeerPlayback(item.id, lane, { muted: !mix.muted }),
        { checked: mix.muted }
      );
      const label = el('label', 'call-mixer'),
        caption = el('span', '', lane === 'system' ? t('Yayın ses seviyesi') : t('Kullanıcı ses seviyesi'));
      const slider = el('input'),
        value = el('output', '', mix.volume + '%');
      slider.type = 'range';
      slider.min = 0;
      slider.max = 200;
      slider.value = mix.volume;
      slider.setAttribute('aria-label', caption.textContent);
      slider.oninput = () => {
        value.textContent = slider.value + '%';
        setPeerPlayback(item.id, lane, { volume: Number(slider.value) });
      };
      label.append(caption, value, slider);
      node.append(label);
      if (call.info.stage && canInviteStageSpeaker(item.id))
        command(t('Konuşmaya Davet Et'), () => inviteStageSpeaker(item.id), { external: true });
    }
    separator();
    submenu(t('Git'), navigationChoices(item));
    separator();
    views();
    command(t('Kayan pencereyi aktifleştir'), () => floatingViewer.toggleEnabled(), {
      checked: floatingViewer.enabled(),
    });
    viewCommands(command);
    if (!item.self && canModerateVoice(callRoom(), item.id)) {
      const restrictions = callRoom().voiceModeration?.[item.id] || {};
      separator();
      command(t('Mod Görünümünde Aç'), () => openModeration(item), { external: true });
      command(t('Sunucuda Sustur'), () => setServerVoice(item.id, 'muted', !restrictions.muted), {
        checked: Boolean(restrictions.muted),
        danger: true,
      });
      command(t('Sunucuda Sağırlaştır'), () => setServerVoice(item.id, 'deafened', !restrictions.deafened), {
        checked: Boolean(restrictions.deafened),
        danger: true,
      });
    }
  },
});
window.addEventListener('call-participant-menu', (event) => {
  if (!call.active) return;
  const { person, anchor, x, y } = event.detail || {};
  if (anchor?.isConnected)
    viewer.menuFor(
      (person === 'me' ? 'self' : person) + ':camera',
      anchor,
      Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined
    );
});

export const floatingViewer = createFloatingViewer({
  sources: feeds,
  syncFeed,
  isActive: () => call.active,
  notice: notify,
  onReturn: () => {
    if (!call.active) return;
    void window.desktop?.windowAction('restore');
    const info = call.info;
    callNavigate(
      info.serverId
        ? { type: 'server', serverId: info.serverId, channelId: info.id, call: true }
        : { type: 'home', conversationId: info.id, call: true }
    );
  },
  controlsState: () => ({
    muted: microphoneMuted(),
    camera: Boolean(call.camera),
    deaf: call.deaf,
    canManageBoard: roomAllows('stream'),
  }),
  onToggleMute: toggleMute,
  onToggleCamera: toggleCamera,
  onHangup: () => endCall(),
});
function detachCall(key) {
  if (typeof key === 'string') floatingViewer.detach(key);
  else floatingViewer.open(viewer.selected() || undefined);
}
window.desktop?.onDisplayRemoved?.((id) => {
  const track = call.shared?.getVideoTracks()[0];
  if (track && lostDisplay(track, id)) {
    stopShare();
    notify(t('Paylaşılan ekranın bağlantısı kesildi. Sesli arama devam ediyor.'));
  }
});
window.desktop?.onSharePreviewCoverage?.((coverage) => {
  setPreviewCoverage(coverage);
  if (call.active) {
    viewer.updateMedia();
    floatingViewer.refreshSharePreview();
  }
});
function syncSpeakerLabels(items) {
  const info = call.info;
  const scope = info ? (info.serverId ? 'server/' + info.serverId + '/' + info.id : 'dm/' + info.id) : null;
  const rows = document.querySelectorAll(
    '.sh-call-member, .sh-member[data-in-voice], .stage-person, #userdock .user-id'
  );
  updateSpeakerLabels(rows, items, scope);
}
window.addEventListener('call-change', () => {
  floatingViewer.update();
  if (call.active && !floatingMeterClock)
    floatingMeterClock = setInterval(() => {
      meterFeeds = feeds();
      try {
        syncSpeakerLabels(meterFeeds);
        viewer.updateMedia();
        floatingViewer.update();
      } finally {
        meterFeeds = null;
      }
    }, 200);
  if (!call.active) {
    clearInterval(floatingMeterClock);
    floatingMeterClock = null;
  }
});
function callChat() {
  const service = getSocialService(),
    s = service.read(),
    key = call.info.serverId ? 'server/' + call.info.serverId + '/' + call.info.id : 'dm/' + call.info.id;
  const panel = el('aside', 'call-chat'),
    title = el('header'),
    list = el('div', 'call-chat-messages'),
    form = el('form'),
    input = el('input');
  title.append(
    el('strong', '', call.info.name),
    action(t('Sohbeti kapat'), 'x', () => {
      chatOpen = false;
      changed();
    })
  );
  function refresh() {
    const state = service.read(),
      nearBottom = list.scrollHeight - list.clientHeight - list.scrollTop < 35;
    list.replaceChildren();
    for (const msg of state.messages[key] || []) {
      const row = el('div');
      row.append(
        el('b', '', msg.author === 'me' ? getProfile().name : state.people[msg.author]?.name || t('Üye')),
        el('p', '', msg.text || msg.attachment?.name || t('Medya'))
      );
      list.append(row);
    }
    if (nearBottom) requestAnimationFrame(() => (list.scrollTop = list.scrollHeight));
  }
  panel.dataset.scope = key;
  panel.addEventListener('refresh-history', refresh);
  refresh();
  input.setAttribute('aria-label', t('Mesaj'));
  input.placeholder = t('Mesaj gönder');
  input.required = true;
  form.append(
    input,
    action(t('Gönder'), 'send', () => form.requestSubmit())
  );
  input.value = s.drafts[key] || '';
  input.oninput = () =>
    service.change((s) => {
      s.drafts[key] = /^\s*\/play(?:\s|$)/i.test(input.value) ? '' : input.value;
    });
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    try {
      if (jamCommand(input.value, key)) {
        input.value = '';
        input.oninput();
        return;
      }
      service.send(key, { text: input.value });
      input.value = '';
      refresh();
    } catch (err) {
      notify(err.message);
    }
  };
  panel.append(title, list, form);
  requestAnimationFrame(() => {
    list.scrollTop = list.scrollHeight;
  });
  return panel;
}
for (const name of ['history-change', 'social-incoming'])
  window.addEventListener(name, (e) => {
    const panel = document.querySelector('.call-chat');
    if (panel && (!e.detail?.scope || panel.dataset.scope === e.detail.scope))
      panel.dispatchEvent(new Event('refresh-history'));
  });
async function startMic(retry = false) {
  if (
    !call.active ||
    !roomAllows('speak') ||
    deafenedByServer() ||
    call.muted ||
    call.deaf ||
    call.mic ||
    micPending ||
    (call.info.stage && !call.stageSpeaker) ||
    (call.micUnavailable && !retry)
  )
    return;
  call.micUnavailable = false;
  const gen = call.epoch;
  micPending = true;
  try {
    const mic = await createMicrophone({
      onLevel: (level) => {
        if (gen === call.epoch) localVoiceLevel = level;
      },
      onDeviceError: (error) => {
        if (gen === call.epoch)
          notify(
            t("Yeni mikrofon açılamadı. Mevcut mikrofon kullanılmaya devam ediyor. {reason}", { reason: mediaDeviceError(error, 'microphone') })
          );
      },
      onEnd: (error) => {
        if (gen !== call.epoch || !call.active) return;
        call.mic = null;
        call.micUnavailable = true;
        localVoiceLevel = 0;
        notify(mediaDeviceError(error, 'microphone'));
        changed();
      },
    });
    if (
      gen !== call.epoch ||
      !call.active ||
      !roomAllows('speak') ||
      deafenedByServer() ||
      (call.info.stage && !call.stageSpeaker)
    ) {
      mic.stop();
      return;
    }
    call.mic = mic;
    call.micUnavailable = false;
    mic.setMuted(call.muted || call.deaf);
    changed();
  } catch (error) {
    if (gen === call.epoch) {
      call.micUnavailable = true;
      localVoiceLevel = 0;
      notify(t("Mikrofon açılamadı. {reason}", { reason: mediaDeviceError(error, 'microphone') }));
      changed();
    }
  } finally {
    if (gen === call.epoch) micPending = false;
  }
}
navigator.mediaDevices?.addEventListener('devicechange', () => {
  if (call.active && !call.muted && !call.deaf && !call.mic && call.micUnavailable) void startMic(true);
});
window.addEventListener('social-change', () => {
  if (!call.active || !call.info.serverId) return;
  let mediaChanged = false;
  if (call.info.stage && call.stageSpeaker && !roomAllows('speak')) {
    call.stageSpeaker = false;
    mediaChanged = true;
  }
  if (!roomAllows('speak') && call.mic) {
    call.mic.stop();
    call.mic = null;
    localVoiceLevel = 0;
    mediaChanged = true;
  } else if (roomAllows('speak')) void startMic();
  if (!roomAllows('stream')) {
    if (cameraPending) {
      cameraGeneration++;
      previewDialog?.close();
    }
    if (call.camera) {
      cameraGeneration++;
      const stream = call.camera;
      call.camera = null;
      stopStream(stream);
      sound('cameraOff');
      mediaChanged = true;
    }
    if (call.shared) {
      const stream = call.shared;
      call.shared = null;
      stopStream(stream);
      sound('streamOff');
      mediaChanged = true;
    }
  }
  if (mediaChanged) changed();
  else syncMedia();
});
export async function openCall(info) {
  const channel = info.serverId
    ? getSocialService()
        .read()
        .serverInfo[info.serverId]?.channels.find((c) => c.id === info.id)
    : null;
  if (!roomAllows('connect', info)) {
    notify(t('Bu kanala bağlanma iznin yok.'));
    return false;
  }
  info = { ...info, stage: channel?.type === 'stage' };
  if (call.active && info.id === call.info.id && info.serverId === call.info.serverId) {
    if (info.video && !call.camera) await toggleCamera();
    return true;
  }
  if (call.active && readMediaPreferences().confirmVoiceMove) {
    const accept = await new Promise((resolve) => {
      const m = modal(t('Ses kanalını değiştir'));
      m.body.append(
        el('p', '', t("Şu anki ses kanalından ayrılıp {name} kanalına bağlan?", { name: info.name })),
        textButton(
          t('Kanala bağlan'),
          () => {
            resolve(true);
            m.close();
          },
          'primary'
        )
      );
      m.layer.addEventListener('dismiss', () => resolve(false));
    });
    if (!accept) return false;
  }
  const moved = call.active;
  if (moved) endCall(true);
  Object.assign(call, {
    active: true,
    info,
    started: Date.now(),
    participants: [],
    activity: '',
    micUnavailable: false,
    stageSpeaker: !info.stage || roomAllows('moderate', info),
  });
  call.epoch++;
  sound(moved ? 'move' : 'join');
  if (info.serverId) playEntranceSound(info.serverId);
  void startMic();
  if (info.video) void toggleCamera();
  changed();
  return true;
}
export function endCall(quiet = false) {
  if (!call.active) return;
  presence = { peers: new Set(), viewers: new Set() };
  localVoiceLevel = 0;
  cameraGeneration++;
  previewDialog?.close();
  viewer.reset();
  call.epoch++;
  call.mic?.stop();
  if (call.camera) stopStream(call.camera);
  if (call.shared) stopStream(call.shared);
  syncSpeakerLabels([]);
  stopBoard();
  floatingViewer.close();
  clearInterval(floatingMeterClock);
  floatingMeterClock = null;
  chatOpen = false;
  Object.assign(call, {
    active: false,
    info: null,
    mic: null,
    micUnavailable: false,
    camera: null,
    shared: null,
    participants: [],
    activity: '',
    stageSpeaker: false,
  });
  micPending = cameraPending = sharePending = false;
  syncMedia();
  if (!quiet) {
    sound('disconnect');
    changed();
  }
}
export function toggleMute() {
  if (call.active && call.micUnavailable && !call.muted && !call.deaf) {
    void startMic(true);
    return;
  }
  const next = toggleEffectiveMute(call.muted, call.deaf);
  call.muted = next.muted;
  call.deaf = next.deaf;
  write('deaf', call.deaf);
  write('muted', call.muted);
  call.mic?.setMuted(call.muted || call.deaf);
  void startMic(true);
  sound(call.muted ? 'mute' : 'unmute');
  changed();
}
export function toggleDeafen() {
  call.deaf = !call.deaf;
  write('deaf', call.deaf);
  if (call.deaf) stopBoard();
  call.mic?.setMuted(call.deaf || call.muted);
  void startMic(!call.deaf);
  sound(call.deaf ? 'deafen' : 'undeafen');
  changed();
}
export function acceptStageInvitation(scope) {
  const expected = call.info?.serverId ? 'server/' + call.info.serverId + '/' + call.info.id : null;
  if (!call.active || !call.info.stage || scope !== expected || !roomAllows('speak')) return false;
  call.stageSpeaker = true;
  void startMic();
  changed();
  return true;
}
function installCamera(stream) {
  call.camera = stream;
  stream.getVideoTracks()[0]?.addEventListener(
    'ended',
    () => {
      if (call.camera === stream) {
        call.camera = null;
        cameraGeneration++;
        sound('cameraOff');
        changed();
      }
    },
    { once: true }
  );
}
function confirmCamera(stream) {
  return new Promise((resolve) => {
    const dialog = modal(t('Kamera önizlemesi')),
      video = el('video', 'camera-confirm');
    previewDialog = dialog;
    video.srcObject = stream;
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    if (readMediaPreferences().mirrorCamera) video.style.transform = 'scaleX(-1)';
    let accepted = false;
    const accept = textButton(
      t('Kamerayı aç'),
      () => {
        accepted = true;
        dialog.close();
      },
      'primary'
    );
    dialog.body.append(video, textButton(t('Vazgeç'), dialog.close), accept);
    dialog.layer.addEventListener(
      'dismiss',
      () => {
        video.srcObject = null;
        previewDialog = null;
        resolve(accepted);
      },
      { once: true }
    );
  });
}
async function cameraPreview() {
  const dialog = modal(t('Kamera Önizlemesi')),
    video = el('video', 'camera-confirm'),
    status = el('p', '', t('Kamera hazırlanıyor…'));
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  if (readMediaPreferences().mirrorCamera) video.style.transform = 'scaleX(-1)';
  dialog.body.append(video, status, textButton(t('Kapat'), dialog.close));
  const live = call.camera,
    epoch = call.epoch;
  let owned;
  const dismiss = () => {
    video.srcObject = null;
    if (owned) {
      stopStream(owned);
      owned = null;
    }
  };
  dialog.layer.addEventListener('dismiss', dismiss, { once: true });
  try {
    const stream = live || (await startCamera());
    if (!live) owned = stream;
    if (!dialog.layer.isConnected || !call.active || call.epoch !== epoch) {
      dismiss();
      return;
    }
    video.srcObject = stream;
    status.textContent = live ? t('Aramadaki kamera') : t('Bu önizleme diğer katılımcılara gönderilmez.');
  } catch (e) {
    if (dialog.layer.isConnected) status.textContent = t("Kamera açılamadı. {reason}", { reason: mediaDeviceError(e, 'camera') });
  }
}
async function toggleCamera() {
  if (!call.active) return;
  cancelButtonSound();
  if (call.camera) {
    cameraGeneration++;
    stopStream(call.camera);
    call.camera = null;
    sound('cameraOff');
    changed();
    return;
  }
  if (cameraPending) return;
  if (!roomAllows('stream')) {
    notify(t('Bu kanalda görüntü paylaşma iznin yok.'));
    return;
  }
  const epoch = call.epoch,
    turn = ++cameraGeneration;
  cameraPending = true;
  let stream;
  try {
    stream = await startCamera();
    if (!call.active || call.epoch !== epoch || turn !== cameraGeneration || !roomAllows('stream')) return;
    if (readMediaPreferences().previewCameraBeforeCall && !(await confirmCamera(stream))) return;
    if (!call.active || call.epoch !== epoch || turn !== cameraGeneration || !roomAllows('stream')) return;
    installCamera(stream);
    stream = null;
    sound('cameraOn');
    changed();
  } catch (e) {
    if (call.epoch === epoch) notify(t("Kamera açılamadı. {reason}", { reason: mediaDeviceError(e, 'camera') }));
  } finally {
    if (stream) stopStream(stream);
    if (epoch === call.epoch) cameraPending = false;
  }
}
watchMediaPreferences(async (next) => {
  const previous = liveCameraPrefs;
  liveCameraPrefs = next;
  if (!call.active) return;
  if (previous.inputDevice !== next.inputDevice && call.micUnavailable && !call.muted && !call.deaf)
    void startMic(true);
  if (
    call.shared &&
    ['streamHeight', 'streamFps', 'streamContent'].some((key) => next[key] !== previous[key])
  ) {
    const track = call.shared.getVideoTracks()[0];
    if (track)
      void applyScreenQuality(track, next, shareLimits())
        .then(() => {
          if (call.shared?.getVideoTracks()[0] === track) changed();
        })
        .catch((error) => {
          if (call.shared?.getVideoTracks()[0] === track) notify(error.message);
        });
  }
  if (next.mirrorCamera !== previous.mirrorCamera) redraw();
  if (['cameraDevice', 'cameraHeight', 'bandwidth'].every((key) => previous[key] === next[key])) return;
  if (!call.camera) {
    if (cameraPending) {
      cameraGeneration++;
      previewDialog?.close();
    }
    return;
  }
  const former = call.camera,
    turn = ++cameraGeneration;
  try {
    const candidate = await startCamera(next);
    if (turn !== cameraGeneration || call.camera !== former || !roomAllows('stream')) {
      stopStream(candidate);
      return;
    }
    installCamera(candidate);
    stopStream(former);
    changed();
  } catch (e) {
    if (turn === cameraGeneration && call.camera === former)
      notify(t("Yeni kamera ayarı uygulanamadı. Mevcut görüntü devam ediyor. {reason}", { reason: mediaDeviceError(e, 'camera') }));
  }
});
function shareLimits() {
  return (call.info?.serverId && getSocialService().read().serverInfo[call.info.serverId]?.quality) || {};
}
function stopShare() {
  const stream = call.shared;
  if (!stream) return;
  call.shared = null;
  stopStream(stream);
  sound('streamOff');
  changed();
}
async function changeShareQuality() {
  if (!call.shared) return;
  try {
    await editStreamQuality(call.shared, shareLimits());
  } catch (e) {
    if (e.name !== 'AbortError') notify(e.message);
  }
}
const soundChanges = new WeakSet();
function shareSoundLabel() {
  return call.shared?.getAudioTracks().length ? t('Yayın sesini kapat') : t('Yayın sesini aç');
}
async function toggleShareSound() {
  const stream = call.shared;
  if (!supportsLiveShareSound(stream) || soundChanges.has(stream)) return;
  const enabled = !stream.getAudioTracks().length;
  soundChanges.add(stream);
  try {
    await setShareSoundEnabled(stream, enabled);
    if (call.shared === stream) {
      updateMediaPreferences({ streamAudio: enabled });
      changed();
    }
  } catch (error) {
    if (call.shared === stream) notify(error.message);
  } finally {
    soundChanges.delete(stream);
  }
}
function toggleShare(event) {
  if (!call.shared) {
    void selectShare();
    return;
  }
  const commands = [
    [whiteboardActive() ? t('Beyaz Tahtayı Kapat') : t('Beyaz Tahtayı Aç'), toggleWhiteboard],
    [t('Yayın kalitesi'), changeShareQuality],
    ...(supportsLiveShareSound(call.shared) ? [[shareSoundLabel(), toggleShareSound]] : []),
    [t('Kaynağı değiştir'), selectShare],
    [t('Yayını durdur'), stopShare],
  ];
  popover(
    event.currentTarget,
    commands.map(([label, run]) =>
      textButton(label, () => {
        closePopover();
        void run();
      })
    )
  );
}
async function selectShare() {
  if (sharePending) return;
  if (!roomAllows('stream')) {
    notify(t('Bu kanalda görüntü paylaşma iznin yok.'));
    return;
  }
  const epoch = call.epoch,
    prior = call.shared;
  sharePending = true;
  try {
    const stream = await chooseDisplayStream(shareLimits());
    if (!call.active || call.epoch !== epoch || call.shared !== prior || !roomAllows('stream')) {
      stopStream(stream);
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') {
      stopStream(stream);
      throw Error(t('Seçilen paylaşım kaynağı sona erdi.'));
    }
    call.shared = stream;
    stream.addEventListener('share-audio-interrupted', () => {
      if (call.shared !== stream) return;
      changed();
      notify(t('Yayın sesi kesildi. Sesi yeniden başlatmak için kaynağı tekrar seç.'));
    });
    track.addEventListener(
      'ended',
      () => {
        if (call.shared === stream) stopShare();
      },
      { once: true }
    );
    if (prior) stopStream(prior);
    else sound('streamOn');
    changed();
  } catch (e) {
    if (e.name !== 'AbortError') notify(e.message);
  } finally {
    if (epoch === call.epoch) sharePending = false;
  }
}
const soundPlayers = new Set();
function stopBoard() {
  for (const ctx of soundPlayers) void ctx.close().catch(() => {});
  soundPlayers.clear();
}
async function customSound(item) {
  if (call.deaf || effectsMuted('soundboard')) return;
  const epoch = call.epoch,
    prefs = readMediaPreferences();
  let ctx;
  try {
    const blob = await loadAttachment(item.attachment.key);
    if (!blob || epoch !== call.epoch) return;
    ctx = new AudioContext();
    soundPlayers.add(ctx);
    if (prefs.outputDevice) await ctx.setSinkId(prefs.outputDevice);
    await ctx.resume();
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (epoch !== call.epoch || call.deaf || ctx.state === 'closed') return;
    const source = ctx.createBufferSource(),
      gain = ctx.createGain();
    gain.gain.value = (prefs.outputVolume * prefs.boardVolume) / 10000;
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(ctx.destination);
    await new Promise((resolve) => {
      source.onended = resolve;
      source.start();
      ctx.addEventListener('statechange', () => {
        if (ctx.state === 'closed') resolve();
      });
    });
  } catch (e) {
    if (epoch === call.epoch) notify(t("Ses çalınamadı. {reason}", { reason: e.message }));
  } finally {
    if (ctx) {
      soundPlayers.delete(ctx);
      if (ctx.state !== 'closed') void ctx.close().catch(() => {});
    }
  }
}
function boardButtons(close) {
  const items = ['chime', 'applause', 'drum'].map((id, i) =>
    textButton([t('Çan'), t('Alkış'), t('Davul')][i], () => {
      if (!call.deaf && !deafenedByServer()) sound(id);
      close();
    })
  );
  for (const item of getSocialService().read().serverInfo[call.info?.serverId]?.assets?.sounds || []) {
    items.push(
      textButton(item.name, () => {
        close();
        if (!deafenedByServer()) void customSound(item);
      })
    );
  }
  for (const item of items) item.dataset.noButtonSound = '';
  return items;
}
function board(anchor) {
  popover(anchor, boardButtons(closePopover));
}
function openSoundboardDialog() {
  const dialog = modal(t('Ses Paneli'));
  dialog.body.append(...boardButtons(dialog.close));
}
function invite() {
  const m = modal(t('Sesli Sohbete Davet et')),
    state = getSocialService().read();
  const friends = Object.values(state.people).filter((p) => state.relations[p.id] === 'friend');
  if (!friends.length || !contactable())
    m.body.append(
      el('p', '', friends.length ? t('Davet için bağlantı hizmeti gerekli.') : t('Davet edilebilecek arkadaş yok.'))
    );
  else
    for (const friend of friends)
      m.body.append(
        textButton(friend.name, async () => {
          try {
            await inviteCaller(friend.id);
            m.close();
            notify(t('Davet gönderildi.'));
          } catch (e) {
            notify(e.message);
          }
        })
      );
}
function activity() {
  const m = modal(t('Aktivite Seç'));
  const b = textButton(t('Sayı Tahmini'), () => {
    if (!call.activity) sound('activityStart');
    call.activity = 'Sayı Tahmini';
    call.answer = 1 + Math.floor(Math.random() * 100);
    m.close();
    changed();
  });
  m.body.append(b);
  if (call.activity)
    m.body.append(
      textButton(t('Aktiviteyi bitir'), () => {
        call.activity = '';
        sound('activityEnd');
        m.close();
        changed();
      })
    );
}
function game() {
  const m = modal(t('Sayı Tahmini')),
    input = el('input'),
    status = el('p', '', t('1 ile 100 arasında bir sayı tahmin et.'));
  input.type = 'number';
  input.min = 1;
  input.max = 100;
  input.setAttribute('aria-label', t('Tahmin'));
  m.body.append(
    status,
    input,
    textButton(
      t('Tahmin et'),
      () => {
        if (!input.value) return;
        const value = Number(input.value);
        if (value === call.answer) {
          status.textContent = t('Doğru! Yeni bir sayı seçildi.');
          call.answer = 1 + Math.floor(Math.random() * 100);
        } else status.textContent = value < call.answer ? t('Daha yüksek.') : t('Daha düşük.');
        input.select();
      },
      'primary'
    )
  );
}
function shareSoundButton() {
  const enabled = Boolean(call.shared?.getAudioTracks().length);
  const button = action(shareSoundLabel(), enabled ? 'volume-2' : 'volume-x', toggleShareSound, enabled ? 'on' : '');
  button.dataset.shareSound = '';
  button.setAttribute('aria-pressed', String(enabled));
  return button;
}
function smallControls() {
  const c = el('div', 'call-mini-controls');
  c.append(
    action(t('Kamera'), 'video', toggleCamera, call.camera ? 'on' : ''),
    action(t('Ekran Paylaş'), 'monitor-up', toggleShare, call.shared ? 'on' : ''),
    ...(supportsLiveShareSound(call.shared) ? [shareSoundButton()] : []),
    action(t('Aktivite Seç'), 'sparkles', activity),
    action(t('Ses Paneli'), 'audio-lines', (e) => board(e.currentTarget))
  );
  return c;
}
export function callStrip(resume, settings) {
  const peers = otherCallers(),
    status = peers.some((peer) => peer.connected)
      ? t('Sese Bağlandı')
      : peers.length
        ? t('Sese bağlanıyor…')
        : t('Ses odasında yalnızsın');
  const strip = el('section', 'call-strip'),
    top = el('div', 'call-strip-top'),
    go = action(t('Aramayı aç'), null, resume, 'call-strip-name'),
    labels = el('span');
  labels.append(el('strong', '', status), el('small', '', call.info.name));
  go.append(glyph('radio'), labels);
  top.append(
    go,
    action(t('Ses ve Görüntü'), 'audio-lines', () => settings('voice')),
    action(t('Bağlantıyı Kes'), 'phone-off', () => endCall())
  );
  strip.append(top, smallControls());
  return strip;
}
export function showCall(header, content, settings, navigate = callNavigate) {
  callSettings = settings;
  callNavigate = navigate;
  if (!header.querySelector('.call-chat-toggle')) {
    header.replaceChildren();
    header.classList.add('call-heading');
    header.append(
      glyph('volume-2'),
      el('strong'),
      action(
        t('Sohbeti göster'),
        'message-circle',
        () => {
          chatOpen = !chatOpen;
          redraw();
        },
        'call-chat-toggle'
      )
    );
  }
  header.querySelector('strong').textContent = call.info.name;
  header.querySelector('.call-chat-toggle').setAttribute('aria-pressed', String(chatOpen));
  let shell = content.querySelector('.call-shell');
  if (!shell || shell.dataset.epoch !== String(call.epoch)) {
    shell = el('div', 'call-shell');
    shell.dataset.epoch = call.epoch;
    shell.append(el('section', 'call-stage'));
    content.replaceChildren(shell);
  }
  const stage = shell.firstChild;
  shell.classList.toggle('call-split', chatOpen);
  if (chatOpen && !shell.querySelector('.call-chat')) shell.append(callChat());
  if (!chatOpen) shell.querySelector('.call-chat')?.remove();
  const suggestion = el('div', 'call-suggestion'),
    art = el('div', 'call-art');
  art.setAttribute('aria-hidden', 'true');
  const illustration = el('img');
  illustration.src = 'assets/activity-prizes.png';
  illustration.alt = '';
  art.append(illustration);
  const buttons = el('div', 'call-choices');
  const inviteButton = textButton(t('Sesli Sohbete Davet et'), invite),
    activityButton = textButton(call.activity ? t('Sayı Tahmini') : t('Aktivite Seç'), call.activity ? game : activity);
  inviteButton.prepend(glyph('user-round-plus', 17));
  activityButton.prepend(glyph('sparkles', 17));
  buttons.append(inviteButton, activityButton);
  suggestion.append(art, buttons);
  const controls = el('div', 'call-dock'),
    group = el('div', 'call-control-group'),
    other = el('div', 'call-control-group');
  const mic = action(
    microphoneLabel(),
    microphoneMuted() ? 'mic-off' : 'mic',
    toggleMute,
    microphoneMuted() ? 'off' : ''
  );
  mic.disabled = !roomAllows('speak');
  const camera = action(t('Kamera'), 'video', toggleCamera, call.camera ? 'on' : '');
  camera.disabled = !roomAllows('stream');
  group.append(
    mic,
    action(t('Ses ayarları'), 'chevron-down', (e) => showAudioPopover(e.currentTarget, null, settings)),
    camera,
    action(t('Kamera ayarları'), 'chevron-down', (e) =>
      showCameraPopover(e.currentTarget, settings, cameraPreview)
    )
  );
  other.append(
    ...(call.info?.serverId ? [action('WolfJam', 'music-2', showJam)] : []),
    action(t('Ekran Paylaş'), 'monitor-up', toggleShare, call.shared ? 'on' : ''),
    ...(supportsLiveShareSound(call.shared) ? [shareSoundButton()] : []),
    action(t('Aktivite Seç'), 'sparkles', activity),
    action(t('Ses Paneli'), 'audio-lines', (e) => board(e.currentTarget)),
    action(t('Daha Fazla'), 'ellipsis', (e) => {
      const items = [
        textButton(t('Ses ve Görüntü'), () => {
          closePopover();
          settings('voice');
        }),
        textButton(t('Davet et'), () => {
          closePopover();
          invite();
        }),
      ];
      for (const [text, key] of [
        [t('Görüntüsü Olmayan Katılımcıları Göster'), 'showNonVideo'],
        [t('Kameramı Göster'), 'showOwnCamera'],
      ]) {
        const b = textButton(text, () => {
          closePopover();
          changeView(key);
        });
        b.setAttribute('role', 'menuitemcheckbox');
        b.setAttribute('aria-checked', String(viewPrefs[key]));
        items.push(b);
      }
      for (const peer of otherCallers())
        if (peer.screen && !peer.watching)
          items.push(
            textButton(peer.name + ' · ' + t('Yayını izle'), () => {
              closePopover();
              setPeerScreenWatching(peer.id, true);
            })
          );
      items.push(
        textButton(t('Bağlantıyı kes'), () => {
          closePopover();
          endCall();
        })
      );
      popover(e.currentTarget, items);
    })
  );
  if (call.shared) {
    const whiteboard = action(
      whiteboardActive() ? t('Beyaz Tahtayı Kapat') : t('Beyaz Tahtayı Aç'),
      'pencil',
      toggleWhiteboard,
      whiteboardActive() ? 'on' : ''
    );
    whiteboard.dataset.whiteboardToggle = 'true';
    whiteboard.setAttribute('aria-pressed', String(whiteboardActive()));
    whiteboard.disabled = !roomAllows('stream');
    other.insertBefore(whiteboard, other.children[1]);
  }
  controls.append(
    group,
    other,
    action(t('Bağlantıyı Kes'), 'phone-off', () => endCall(), 'hangup')
  );
  const showSpeakers =
    call.info.stage && !viewer.selected() && !feeds().some((item) => item.stream || item.lane === 'screen');
  const activeView = showSpeakers
    ? renderStage(
        call,
        (speaker) => {
          if (speaker && !roomAllows('moderate')) {
            notify(t('Söz almak için bir moderatörün izni gerekli.'));
            return;
          }
          call.stageSpeaker = speaker;
          if (!speaker) {
            call.mic?.stop();
            call.mic = null;
          } else void startMic();
          changed();
        },
        changed,
        otherCallers(),
        viewer.focus,
        viewer.menuFor,
        { canInvite: canInviteStageSpeaker, invite: inviteStageSpeaker }
      )
    : viewer.layout(stage, suggestion);
  const full = action(
    t('Tam ekran'),
    'maximize',
    () => {
      const entries = visibleCallFeeds(feeds(), viewPrefs),
        item =
          entries.find((x) => x.key === viewer.selected()) ||
          entries.find((x) => x.lane === 'screen') ||
          entries[0];
      if (item) void viewer.fullscreen(item);
    },
    'full-call'
  );
  if (showSpeakers) stage.prepend(activeView);
  for (const child of [...stage.children])
    if (child !== activeView && !child.matches('.call-dock,.full-call,.invite-call,.popout-call'))
      child.remove();
  const signature = [
    call.muted,
    call.deaf,
    !!call.mic,
    call.micUnavailable,
    !!call.camera,
    !!call.shared,
    roomAllows('speak'),
    roomAllows('stream'),
    deafenedByServer(),
    whiteboardActive(),
  ].join(',');
  if (stage.dataset.controls !== signature) {
    stage.querySelector('.call-dock')?.remove();
    stage.append(controls);
    stage.dataset.controls = signature;
  }
  if (!stage.querySelector('.full-call'))
    stage.append(
      full,
      action(t('Arkadaşlarını davet et'), 'user-round-plus', invite, 'invite-call'),
      action(t('Ayrı pencerede aç'), 'external-link', detachCall, 'popout-call')
    );
}
