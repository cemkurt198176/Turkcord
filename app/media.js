import {
  createMicrophone,
  defaultMediaPreferences,
  playSound,
  readMediaPreferences,
  startCamera,
  stopStream,
  updateMediaPreferences,
  logMediaEvent,
  readMediaLog,
  mediaDeviceError,
} from './media-engine.js';
import { mediaEvents, soundKey } from './media-events.js';
import { listServers } from './state.js';
import { getPreferences } from './settings-store.js';
import { keyChord, chordLabel, floatingShortcutConflict } from './desktop-shortcuts.mjs';

const sectionTitles = {
  voice: 'Ses',
  camera: 'Kamera',
  streaming: 'Yayın',
  sounds: 'Sesler',
  soundboard: 'Ses Paneli',
  advanced: 'Gelişmiş',
};
const deviceLabels = { audioinput: 'Mikrofon', audiooutput: 'Hoparlör', videoinput: 'Kamera' };
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(text, className = '') {
  const el = element('button', 'mv-button ' + className, text);
  el.type = 'button';
  return el;
}

export function mountMediaSettings(container, { section = 'voice', onSectionChange } = {}) {
  if (!document.querySelector('link[data-media-css]')) {
    const sheet = element('link');
    sheet.rel = 'stylesheet';
    sheet.href = new URL('./media.css', import.meta.url).href;
    sheet.dataset.mediaCss = '';
    document.head.append(sheet);
  }
  const root = element('div', 'mv-body');
  container.append(root);
  let prefs = readMediaPreferences();
  let disposed = false;
  const lifetime = new AbortController();
  const sections = {},
    deviceControls = [];
  let deviceList = [],
    enumerateId = 0,
    devicesKnown = false;
  const renderSettings = [];
  const previewControls = {};
  function save(key, value) {
    prefs = updateMediaPreferences({ [key]: value });
    for (const render of renderSettings) render();
  }
  function makeSection(id) {
    const part = element('section', 'mv-section');
    part.dataset.mediaSection = id;
    part.setAttribute('aria-label', sectionTitles[id]);
    sections[id] = part;
    root.append(part);
    part.append(element('h2', '', sectionTitles[id]));
    return part;
  }
  function select(parent, label, key, getOptions) {
    const field = element('label', 'mv-field'),
      caption = element('span', '', label);
    const wrapper = element('span', 'mv-select'),
      control = element('select');
    wrapper.append(control);
    field.append(caption, wrapper);
    parent.append(field);
    const render = () => {
      const options = getOptions();
      if (!options.some(([value]) => value === prefs[key]))
        options.push([prefs[key], 'Önceki cihaz (bağlı değil)']);
      control.replaceChildren(
        ...options.map(([value, name]) => {
          const opt = element('option', '', name);
          opt.value = value;
          return opt;
        })
      );
      control.value = String(prefs[key]);
    };
    control.addEventListener('change', () => {
      const value = typeof prefs[key] === 'number' ? Number(control.value) : control.value;
      save(key, value);
      if (key === 'cameraDevice' || key === 'cameraHeight') previewControls.camera?.reset();
      if (['streamHeight', 'streamFps', 'streamAudio', 'streamContent'].includes(key))
        previewControls.streaming?.reset();
    });
    render();
    renderSettings.push(render);
    return render;
  }
  function device(parent, kind, key) {
    const wrapper = element('div', 'mv-device');
    parent.append(wrapper);
    const render = select(wrapper, deviceLabels[kind], key, () => {
      const available = deviceList.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default');
      return [
        ['', 'Sistem varsayılanı'],
        ...available.map((d, i) => [d.deviceId, d.label || deviceLabels[kind] + ' ' + (i + 1)]),
      ];
    });
    const info = element('small', 'mv-device-availability');
    info.setAttribute('role', 'status');
    wrapper.append(info);
    function renderAvailability() {
      const available = deviceList.filter((d) => d.kind === kind);
      if (!devicesKnown) info.textContent = '';
      else if (!available.length)
        info.textContent = `Bu Windows oturumunda ${deviceLabels[kind].toLocaleLowerCase('tr')} bulunamadı.`;
      else if (prefs[key] && available.every((d) => d.deviceId !== prefs[key]))
        info.textContent = 'Seçilen cihaz bağlı değil. Sistem varsayılanını seçebilirsin.';
      else info.textContent = '';
    }
    deviceControls.push(() => {
      render();
      renderAvailability();
    });
    renderSettings.push(renderAvailability);
    renderAvailability();
  }
  async function devices(event) {
    const id = ++enumerateId;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      if (!disposed && id === enumerateId) {
        if (
          event?.type === 'devicechange' &&
          prefs.suggestDevices &&
          list.some((d) => d.deviceId && !deviceList.some((previous) => previous.deviceId === d.deviceId))
        ) {
          micStatus.textContent =
            'Yeni bir ses veya görüntü cihazı kullanılabilir. Cihaz listesinden seçebilirsin.';
        }
        deviceList = list;
        devicesKnown = true;
        for (const render of deviceControls) render();
      }
    } catch {
      /* Defaults remain selectable when enumeration is unavailable. */
    }
  }
  function range(parent, label, key, min, max, unit = '%') {
    const field = element('label', 'mv-field mv-range');
    const caption = element('span', '', label),
      input = element('input');
    input.type = 'range';
    input.min = min;
    input.max = max;
    const value = element('output');
    const render = () => {
      input.value = prefs[key];
      input.style.setProperty('--mv-pct', ((prefs[key] - min) / (max - min)) * 100 + '%');
      value.textContent = prefs[key] + unit;
      input.setAttribute('aria-valuetext', value.textContent);
    };
    input.oninput = () => save(key, Number(input.value));
    field.append(caption, input, value);
    parent.append(field);
    render();
    renderSettings.push(render);
    return field;
  }
  function toggle(parent, label, key, changed, validate) {
    const row = element('label', 'mv-toggle');
    const input = element('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    const render = () => {
      input.checked = prefs[key];
    };
    input.onchange = () => {
      if (validate && !validate(input.checked)) return render();
      save(key, input.checked);
      changed?.();
    };
    row.append(element('span', '', label), input);
    parent.append(row);
    render();
    renderSettings.push(render);
    return row;
  }
  function status(parent) {
    const el = element('div', 'mv-status');
    el.setAttribute('role', 'status');
    parent.append(el);
    return el;
  }
  function showError(el, err, kind) {
    el.textContent = mediaDeviceError(err, kind);
    logMediaEvent('media.error', { type: err?.name || 'Error' });
  }
  const voice = makeSection('voice');
  select(voice, 'Bağlantı ve veri kullanımı', 'bandwidth', () => [
    ['saver', 'Veri tasarrufu · düşük ses bit hızı ve kamera kare hızı'],
    ['balanced', 'Dengeli'],
    ['quality', 'Yüksek ses ve kamera kalitesi'],
  ]);
  const controls = element('div', 'mv-grid');
  voice.append(controls);
  device(controls, 'audioinput', 'inputDevice');
  device(controls, 'audiooutput', 'outputDevice');
  range(controls, 'Mikrofon Ses Seviyesi', 'inputVolume', 0, 100);
  range(controls, 'Hoparlör Ses Seviyesi', 'outputVolume', 0, 200);
  const test = element('div', 'mv-test'),
    micButton = button('Mikrofon Testi', 'mv-primary');
  micButton.dataset.noButtonSound = '';
  const meter = element('div', 'mv-meter'),
    fill = element('div');
  meter.setAttribute('role', 'meter');
  meter.setAttribute('aria-label', 'Mikrofon düzeyi');
  meter.setAttribute('aria-valuemin', '0');
  meter.setAttribute('aria-valuemax', '100');
  const level = (fraction) => {
    const pct = Math.round(Math.min(1, fraction) * 100);
    fill.style.width = pct + '%';
    meter.setAttribute('aria-valuenow', pct);
  };
  meter.append(fill);
  level(0);
  test.append(micButton, meter);
  voice.append(test);
  const micStatus = status(voice);
  let mic = null,
    recorder = null,
    playback = null,
    micTimer,
    micRun = 0,
    lastSample = null;
  let testing = false;
  function stopTest() {
    micRun++;
    testing = false;
    clearTimeout(micTimer);
    if (recorder?.state === 'recording') recorder.stop();
    recorder = null;
    mic?.stop();
    mic = null;
    if (playback) void playback.close().catch(() => {});
    playback = null;
    micButton.textContent = 'Mikrofon Testi';
    level(0);
    micStatus.textContent = '';
  }
  micButton.onclick = async () => {
    if (testing) {
      stopTest();
      return;
    }
    const run = ++micRun;
    testing = true;
    micButton.textContent = 'Testi Durdur';
    micStatus.textContent = 'Mikrofon açılıyor…';
    try {
      let heard = false;
      const session = await createMicrophone({
        onLevel: (amplitude) => {
          if (run === micRun) {
            level(amplitude);
            if (amplitude > 0.01) heard = true;
          }
        },
        onDeviceError: (error) => {
          if (run === micRun) showError(micStatus, error, 'microphone');
        },
        onEnd: (error) => {
          if (run === micRun) {
            stopTest();
            showError(micStatus, error, 'microphone');
          }
        },
      });
      if (run !== micRun) {
        session.stop();
        return;
      }
      mic = session;
      void devices();
      micStatus.textContent = 'Konuş. Beş saniye sonra sesini duyacaksın.';
      const capture = new MediaRecorder(mic.stream);
      const chunks = [];
      capture.ondataavailable = (event) => {
        if (event.data.size && run === micRun) chunks.push(event.data);
      };
      capture.onerror = (event) => {
        if (run === micRun) {
          stopTest();
          showError(micStatus, event.error);
        }
      };
      capture.onstop = async () => {
        if (run !== micRun) return;
        mic.stop();
        mic = null;
        level(0);
        try {
          const ctx = new AudioContext();
          playback = ctx;
          if (prefs.outputDevice) await ctx.setSinkId(prefs.outputDevice);
          if (run !== micRun) return;
          await ctx.resume();
          const blob = new Blob(chunks, { type: capture.mimeType });
          if (prefs.testRecording) lastSample = blob;
          const data = await blob.arrayBuffer();
          const buffer = await ctx.decodeAudioData(data);
          if (run !== micRun) return;
          const sample = ctx.createBufferSource(),
            gain = ctx.createGain();
          sample.buffer = buffer;
          gain.gain.value = prefs.outputVolume / 100;
          sample.connect(gain).connect(ctx.destination);
          sample.onended = () => {
            if (run !== micRun) return;
            stopTest();
            if (!heard && prefs.warnNoVoice)
              micStatus.textContent = 'Ses tespit edilmedi. Mikrofonunu ve giriş hassasiyetini kontrol et.';
            logMediaEvent('microphone.test', { signalDetected: heard });
          };
          micStatus.textContent = 'Mikrofon testi oynatılıyor…';
          sample.start();
        } catch (error) {
          if (run === micRun) {
            stopTest();
            showError(micStatus, error);
          }
        }
      };
      recorder = capture;
      capture.start();
      micTimer = setTimeout(() => {
        if (capture.state === 'recording') capture.stop();
      }, 5000);
    } catch (error) {
      if (run === micRun) {
        stopTest();
        showError(micStatus, error, 'microphone');
      }
    }
  };
  const help = element('p', 'mv-help');
  const guide = button('Sorun giderme rehberimize', 'mv-link');
  const tips = element(
    'p',
    'mv-subtext',
    'Windows Ayarları → Gizlilik ve güvenlik → Mikrofon bölümünden masaüstü uygulamalarına izin ver. Ardından doğru giriş ve çıkış cihazlarını seç.'
  );
  tips.hidden = true;
  guide.onclick = () => {
    tips.hidden = !tips.hidden;
    guide.setAttribute('aria-expanded', String(!tips.hidden));
  };
  guide.setAttribute('aria-expanded', 'false');
  help.append('Yardım mı lazım? ', guide, ' göz at.');
  voice.append(help, tips, element('hr'));
  const profile = element('fieldset', 'mv-profile');
  profile.append(element('legend', '', 'Giriş Profili'));
  for (const [value, name, desc] of [
    ['isolation', 'Ses İzolasyonu', 'Arka plan gürültüsünü azalt ve konuşma sesini öne çıkar.'],
    ['studio', 'Stüdyo', 'Saf ses: İşlemesiz açık mikrofon'],
    ['custom', 'Özel', 'Gürültü bastırma, yankı engelleme ve otomatik kazancı kendin ayarla.'],
  ]) {
    const label = element('label', 'mv-radio');
    const input = element('input');
    input.type = 'radio';
    input.name = 'mv-input-profile';
    input.value = value;
    const copy = element('span');
    copy.append(element('span', '', name), element('small', '', desc));
    const render = () => {
      input.checked = prefs.profile === value;
    };
    render();
    renderSettings.push(render);
    input.onchange = () => save('profile', value);
    label.append(input, copy);
    profile.append(label);
  }
  voice.append(profile);
  const processing = element('div', 'mv-inset');
  voice.append(processing);
  toggle(processing, 'Gürültü Bastırma', 'noiseSuppression');
  toggle(processing, 'Yankı Engelleme', 'echoCancellation');
  toggle(processing, 'Otomatik Kazanç Kontrolü', 'autoGainControl');
  function shortcutRow(label, key, enabled, buttonLabel, help) {
    const floating = key === 'floatingShortcut';
    const panel = element('div', 'mv-shortcut');
    if (floating) {
      // Link directly to the control without separating it from push-to-talk.
      panel.dataset.mediaSection = 'floating-shortcut';
      sections['floating-shortcut'] = panel;
    }
    const setting = toggle(panel, label, enabled, null, (checked) => {
      message.textContent = checked ? conflict(prefs[key]) : '';
      return !message.textContent;
    });
    const input = setting.querySelector('input');
    input.dataset.mediaKey = enabled;
    const binding = element('div', 'mv-bind'),
      caption = element('span', '', 'Kısayol'),
      capture = button('', 'mv-record'),
      assigned = element('span'),
      hint = element('p', 'mv-subtext', help),
      message = element('div', 'mv-status');
    capture.dataset.mediaKey = key;
    capture.setAttribute('aria-label', buttonLabel);
    hint.id = 'mv-help-' + key;
    assigned.hidden = true;
    assigned.id = 'mv-assigned-' + key;
    message.id = 'mv-status-' + key;
    message.setAttribute('role', 'status');
    for (const control of [input, capture]) {
      const description = [assigned.id, help && hint.id, message.id].filter(Boolean);
      control.setAttribute('aria-describedby', description.join(' '));
    }
    binding.append(caption, capture, assigned);
    if (help) panel.append(hint);
    panel.append(binding, message);
    voice.append(panel);
    let pending = false,
      modifier = '';
    function conflict(chord) {
      if (floating) return floatingShortcutConflict(chord, prefs, getPreferences());
      return prefs.floatingShortcutEnabled && prefs.floatingShortcut === chord
        ? 'Bu tuş kayan pencereye atanmış. Başka bir tuş seç.'
        : '';
    }
    function render() {
      // A conflicting saved key must be editable before the switch can be enabled.
      binding.hidden = !floating && !prefs[enabled] && !conflict(prefs[key]);
      capture.dataset.recording = String(pending);
      capture.setAttribute('aria-pressed', String(pending));
      capture.textContent = pending ? 'Bir tuşa bas…' : chordLabel(prefs[key]);
      assigned.textContent = 'Atanan tuş ' + chordLabel(prefs[key]);
      caption.textContent = pending ? 'Tuş bekleniyor' : 'Kısayol';
      capture.title = pending ? 'Esc ile vazgeç' : buttonLabel;
    }
    function end(chord) {
      pending = false;
      modifier = '';
      message.textContent = chord === undefined ? '' : conflict(chord);
      if (chord && !message.textContent) {
        save(key, chord);
        message.textContent = chordLabel(chord) + ' kaydedildi.';
      } else render();
    }
    capture.onclick = () => {
      if (pending) return end();
      capture.focus();
      pending = true;
      message.textContent = floating
        ? 'F1–F12 veya Ctrl ya da Alt ile bir harf, rakam ya da işlev tuşu seç. Esc ile vazgeç.'
        : 'Bir tuşa veya tuş birleşimine bas. Esc ile vazgeç.';
      render();
    };
    capture.onblur = () => {
      if (pending) end();
    };
    capture.onkeydown = (event) => {
      if (!pending || event.key === 'Tab') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || event.isComposing) return;
      if (event.key === 'Escape') return end();
      const chord = keyChord(event);
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) {
        if (!floating) modifier = chord;
        return;
      }
      if (chord || floating) end(chord);
    };
    capture.onkeyup = (event) => {
      if (!pending || !modifier || event.code !== modifier.split('+').at(-1)) return;
      event.preventDefault();
      event.stopPropagation();
      end(modifier);
    };
    renderSettings.push(render);
    render();
  }
  shortcutRow('Bas-Konuş', 'shortcut', 'pushToTalk', 'Bas-Konuş kısayolunu değiştir');
  shortcutRow(
    'Kayan pencere kısayolu',
    'floatingShortcut',
    'floatingShortcutEnabled',
    'Kayan pencere kısayolunu değiştir',
    'Arama sırasında bu kısayol yalnızca senin kayan pencereni açıp kapatır. Turkcord arka plandayken de çalışır. Ekranını paylaşıyorsan pencereyi kapatınca çizimin sona erer.'
  );
  const more = element('div', 'mv-more');
  const caption = element('div');
  const moreTitle = element('strong');
  caption.append(
    moreTitle,
    element('small', '', 'Ses Cihazı Önerileri, Ses Tespit Edilmedi Uyarısı, ve daha fazlası')
  );
  const expand = button('⌄');
  expand.setAttribute('aria-label', 'Gelişmiş ses ayarları');
  more.append(caption, expand);
  voice.append(more);
  expand.onclick = () => save('advancedVoice', !prefs.advancedVoice);
  const extra = element('div', 'mv-inset');
  voice.append(extra);
  toggle(extra, 'Ses Cihazı Önerileri', 'suggestDevices');
  toggle(extra, 'Ses Tespit Edilmedi Uyarısı', 'warnNoVoice');
  toggle(extra, 'Ses Kanalını Değiştirme Uyarısı', 'confirmVoiceMove');
  const auto = toggle(extra, 'Giriş hassasiyetini otomatik belirle', 'autoSensitivity');
  const threshold = range(extra, 'Giriş Hassasiyeti', 'sensitivity', -100, 0, ' dB');
  const sensitivityMessage = element('p', 'mv-subtext', 'Bas-Konuş açıkken mikrofon kısayolla etkinleşir.');
  extra.append(sensitivityMessage);
  function renderConditions() {
    processing.hidden = prefs.profile !== 'custom';
    extra.hidden = !prefs.advancedVoice;
    expand.setAttribute('aria-expanded', String(!extra.hidden));
    moreTitle.textContent = 'Gelişmiş Ses Ayarlarını ' + (extra.hidden ? 'göster' : 'gizle');
    auto.hidden = prefs.pushToTalk;
    threshold.hidden = prefs.autoSensitivity || prefs.pushToTalk;
    sensitivityMessage.hidden = !prefs.pushToTalk;
  }
  renderSettings.push(renderConditions);
  renderConditions();
  function addPreview(parent, id, action, open) {
    const node = element('video', 'mv-preview');
    node.playsInline = true;
    node.muted = true;
    node.autoplay = true;
    node.hidden = true;
    const trigger = button(action);
    parent.append(node, trigger);
    const info = status(parent);
    let active = null,
      run = 0,
      starting = false;
    const reset = () => {
      run++;
      starting = false;
      stopStream(active);
      active = null;
      node.srcObject = null;
      node.hidden = true;
      trigger.textContent = action;
      info.textContent = '';
    };
    trigger.onclick = async () => {
      if (starting || active) {
        reset();
        return;
      }
      const current = ++run;
      starting = true;
      trigger.textContent = 'İptal';
      info.textContent = 'Seçim bekleniyor…';
      try {
        const stream = await open();
        if (current !== run) {
          stopStream(stream);
          return;
        }
        active = stream;
        node.srcObject = stream;
        await node.play();
        if (current !== run) return;
        starting = false;
        node.hidden = false;
        trigger.textContent = 'Önizlemeyi Durdur';
        const track = stream.getVideoTracks()[0],
          { width, height, frameRate } = track.getSettings();
        info.textContent = [
          width && height && width + ' × ' + height,
          frameRate && Math.round(frameRate) + ' FPS',
        ]
          .filter(Boolean)
          .join(' · ');
        track.addEventListener('ended', reset, { once: true });
        void devices();
      } catch (error) {
        if (current === run) {
          reset();
          showError(info, error, id === 'camera' ? 'camera' : 'screen');
        }
      }
    };
    previewControls[id] = { reset };
    if (id === 'camera') {
      const render = () => {
        node.classList.toggle('mv-mirror', prefs.mirrorCamera);
      };
      render();
      renderSettings.push(render);
    }
  }
  const camera = makeSection('camera'),
    cameraGrid = element('div', 'mv-grid');
  camera.append(cameraGrid);
  device(cameraGrid, 'videoinput', 'cameraDevice');
  const resolutions = (values) => () => values.map((v) => [v, v + 'p']);
  select(cameraGrid, 'Kamera Çözünürlüğü', 'cameraHeight', resolutions([360, 480, 720, 1080]));
  toggle(camera, 'Kamerayı her zaman önizle', 'previewCameraBeforeCall');
  toggle(camera, 'Kamera önizlemesini yansıt', 'mirrorCamera');
  addPreview(camera, 'camera', 'Görüntüyü Test Et', startCamera);
  function disclosure(parent, key, title, description) {
    const header = element('div', 'mv-more'),
      copy = element('div');
    const label = element('strong');
    copy.append(label);
    if (description) copy.append(element('small', '', description));
    const btn = button('⌄');
    header.append(copy, btn);
    const panel = element('div', 'mv-disclosure');
    parent.append(header, panel);
    btn.onclick = () => save(key, !prefs[key]);
    const render = () => {
      label.textContent = title + (prefs[key] ? ' gizle' : ' göster');
      btn.setAttribute('aria-expanded', String(prefs[key]));
      btn.setAttribute('aria-label', label.textContent);
      panel.hidden = !prefs[key];
    };
    render();
    renderSettings.push(render);
    return panel;
  }
  const streaming = makeSection('streaming');
  toggle(streaming, 'Yayın Ön İzlemelerini göster', 'showStreamPreview');
  streaming.append(
    element('p', 'mv-subtext', 'Diğerlerinin katılmadan önce yayınının ön izlemesine izin verir.')
  );
  const streamOptions = disclosure(streaming, 'advancedStream', 'Gelişmiş Yayın Ayarlarını');
  toggle(streamOptions, 'Yayın Kısma', 'streamDucking');
  streamOptions.append(element('p', 'mv-subtext', 'Konuşurken yayın sesini otomatik olarak azalt.'));
  range(streamOptions, 'Yayın Kısma Gücü', 'streamDuckStrength', 0, 100);
  const streamGrid = element('div', 'mv-grid');
  streamOptions.append(streamGrid);
  select(streamGrid, 'Yayın içeriği', 'streamContent', () => [
    ['motion', 'Daha akıcı görüntü'],
    ['detail', 'Daha okunaklı metin'],
  ]);
  select(streamGrid, 'Yayın Çözünürlüğü', 'streamHeight', () => [
    [480, '480p'],
    [720, '720p'],
    [1080, '1080p'],
    [1440, '1440p'],
    [2160, '4K'],
    [0, 'Kaynak'],
  ]);
  select(streamGrid, 'Kare Hızı', 'streamFps', () => [15, 30, 60].map((v) => [v, v + ' FPS']));
  toggle(streamOptions, 'Kaynak desteklediğinde sesi paylaş', 'streamAudio', () =>
    previewControls.streaming?.reset()
  );
  addPreview(streamOptions, 'streaming', 'Ekran Paylaşımını Önizle', async () => {
    const { chooseDisplayStream } = await import('./share.js');
    return chooseDisplayStream();
  });
  const sounds = makeSection('sounds');
  function soundButton(parent, label, id, info) {
    const control = button(label);
    control.dataset.noButtonSound = '';
    control.onclick = async () => {
      info.textContent = '';
      try {
        await playSound(id);
      } catch (error) {
        showError(info, error);
      }
    };
    parent.append(control);
    return control;
  }
  const soundList = element('div');
  sounds.append(soundList);
  const soundInfo = status(sounds);
  let groupedSounds;
  for (const [index, [id, name]] of mediaEvents.entries()) {
    const key = soundKey(id);
    if (index === 4) groupedSounds = disclosure(soundList, 'soundListExpanded', '18 sesi daha');
    const row = element('div', 'mv-sound');
    (groupedSounds || soundList).append(row);
    toggle(row, name, key);
    const btn = soundButton(row, 'Sesi Ön İzle', id, soundInfo);
    btn.classList.add('mv-link');
    const render = () => {
      btn.disabled = !prefs[key];
    };
    render();
    renderSettings.push(render);
  }
  const board = makeSection('soundboard');
  range(board, 'Gelen Ses Paneli Ses Seviyesi', 'boardVolume', 0, 100);
  board.append(
    element('h3', '', 'Giriş Sesleri'),
    element('p', 'mv-subtext', 'Bir ses kanalına katıldığında otomatik olarak çalınacak bir ses seç.')
  );
  const serverField = element('label', 'mv-field'),
    serverWrapper = element('span', 'mv-select'),
    serverSelect = element('select');
  const soundField = element('label', 'mv-field'),
    soundWrapper = element('span', 'mv-select'),
    soundSelect = element('select');
  soundSelect.dataset.noButtonSound = '';
  serverWrapper.append(serverSelect);
  soundWrapper.append(soundSelect);
  serverField.append(element('span', '', 'Bir Sunucu seç'), serverWrapper);
  soundField.append(element('span', '', 'Bir ses seç'), soundWrapper);
  board.append(serverField, soundField);
  function option(id, label) {
    const opt = element('option', '', label);
    opt.value = id;
    return opt;
  }
  function renderEntrance() {
    const servers = new Map(listServers().map((server) => [server.id, server.name]));
    if (prefs.soundServer && !servers.has(prefs.soundServer))
      servers.set(prefs.soundServer, prefs.soundServer);
    serverSelect.replaceChildren(
      option('', 'Tüm Sunucular'),
      ...Array.from(servers, ([id, name]) => option(id, name))
    );
    serverSelect.value = prefs.soundServer;
    const sounds = [
      ['', 'Yok'],
      ['chime', 'Çan'],
      ['drum', 'Davul'],
      ['applause', 'Ritim'],
    ];
    soundSelect.replaceChildren(...sounds.map(([id, name]) => option(id, name)));
    soundSelect.value =
      prefs.soundServer && Object.hasOwn(prefs.serverEntranceSounds, prefs.soundServer)
        ? prefs.serverEntranceSounds[prefs.soundServer]
        : prefs.entranceSound;
  }
  serverSelect.onchange = () => save('soundServer', serverSelect.value);
  soundSelect.onchange = () => {
    const value = soundSelect.value;
    if (prefs.soundServer)
      save('serverEntranceSounds', { ...prefs.serverEntranceSounds, [prefs.soundServer]: value });
    else save('entranceSound', value);
    if (value) void playSound(value).catch((err) => showError(boardInfo, err));
  };
  renderEntrance();
  renderSettings.push(renderEntrance);
  const pads = element('div', 'mv-pads');
  board.append(pads);
  const boardInfo = status(board);
  for (const [id, label] of [
    ['chime', 'Çan'],
    ['drum', 'Davul'],
    ['applause', 'Ritim'],
  ])
    soundButton(pads, label, id, boardInfo);
  const advanced = makeSection('advanced');
  const debug = disclosure(
    advanced,
    'debugExpanded',
    'Hata Bulma Ayarlarını',
    'Ses testleri için yerel kayıt ve tanılama ayarları.'
  );
  toggle(debug, 'Ses Teşhisi İçin Ses Kaydı', 'testRecording', () => {
    if (!prefs.testRecording) lastSample = null;
  });
  debug.append(
    element(
      'p',
      'mv-subtext',
      'Yalnızca başlattığın son beş saniyelik mikrofon testini bu pencere açıkken dışa aktarmak için sakla.'
    )
  );
  toggle(debug, 'Hata Ayıklama Günlüğü', 'diagnostics');
  const exports = element('div', 'mv-pads');
  const exportLog = button('Günlüğü Kaydet'),
    exportSample = button('Test Kaydını Kaydet');
  exports.append(exportLog, exportSample);
  debug.append(exports);
  const debugStatus = status(debug);
  function download(name, blob) {
    const anchor = element('a'),
      url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  exportLog.onclick = () =>
    download(
      'turkcord-media.json',
      new Blob([JSON.stringify(readMediaLog(), null, 2)], { type: 'application/json' })
    );
  exportSample.onclick = () => {
    if (!lastSample) {
      debugStatus.textContent = 'Kaydı etkinleştir ve bir mikrofon testi tamamla.';
      return;
    }
    download('turkcord-mikrofon.webm', lastSample);
  };
  const capabilityTable = element('dl', 'mv-capabilities');
  const supported = navigator.mediaDevices?.getSupportedConstraints?.() || {};
  for (const [key, label] of [
    ['echoCancellation', 'Yankı engelleme'],
    ['noiseSuppression', 'Gürültü bastırma'],
    ['autoGainControl', 'Otomatik kazanç kontrolü'],
  ])
    capabilityTable.append(
      element('dt', '', label),
      element('dd', '', supported[key] ? 'Destekleniyor' : 'Kullanılamıyor')
    );
  debug.append(capabilityTable);
  const reset = button('Ses ve Görüntü Ayarlarını Sıfırla'),
    confirmation = element('div', 'mv-confirm');
  const cancel = button('İptal'),
    accept = button('Sıfırla', 'mv-danger');
  confirmation.append(
    element('span', '', 'Cihaz seçimleri ve ses ayarları varsayılana dönecek.'),
    cancel,
    accept
  );
  confirmation.hidden = true;
  advanced.append(element('h3', '', 'Tüm Ses ve Görüntü Ayarlarını sıfırla'), reset, confirmation);
  reset.onclick = () => {
    confirmation.hidden = false;
    cancel.focus();
  };
  cancel.onclick = () => {
    confirmation.hidden = true;
    reset.focus();
  };
  accept.onclick = () => {
    stopTest();
    Object.values(previewControls).forEach((p) => p.reset());
    prefs = updateMediaPreferences(defaultMediaPreferences);
    for (const label of root.querySelectorAll('.mv-shortcut .mv-status')) label.textContent = '';
    renderSettings.forEach((fn) => fn());
    confirmation.hidden = true;
    reset.focus();
  };
  void devices();
  navigator.mediaDevices?.addEventListener('devicechange', devices, { signal: lifetime.signal });
  let scroller = container;
  while (scroller.parentElement && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
    scroller = scroller.parentElement;
  const owner = scroller === document.documentElement ? window : scroller;
  const order = Object.entries(sections);
  let current = section;
  const onScroll = () => {
    const top = owner === window ? 0 : scroller.getBoundingClientRect().top;
    const visible =
      order.filter(([, el]) => el.getBoundingClientRect().top <= top + 60).at(-1)?.[0] || 'voice';
    const bottom = scroller.clientHeight + scroller.scrollTop >= scroller.scrollHeight - 2;
    const active = bottom && scroller.scrollHeight > scroller.clientHeight ? 'advanced' : visible;
    if (current !== active) {
      current = active;
      onSectionChange?.(active);
    }
  };
  owner.addEventListener('scroll', onScroll, { passive: true, signal: lifetime.signal });
  const frame = requestAnimationFrame(() => {
    if (section !== 'voice') sections[section]?.scrollIntoView({ block: 'start' });
  });
  return () => {
    disposed = true;
    lastSample = null;
    lifetime.abort();
    cancelAnimationFrame(frame);
    stopTest();
    Object.values(previewControls).forEach((p) => p.reset());
    root.remove();
  };
}
