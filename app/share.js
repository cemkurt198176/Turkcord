import { frameRateLabel } from './media-units.js';
import { t } from './i18n.js';
import { captureLimit } from './bandwidth.js';
import { el, action, glyph, textButton, modal } from './ui.js';
import {
  startScreenShare,
  applyScreenQuality,
  stopStream,
  readMediaPreferences,
  updateMediaPreferences,
} from './media-engine.js';
import { qualityControls } from './stream-quality-ui.js';
import { screenStats } from './peer-runtime.js';
import { bindWhiteboardSource } from './whiteboard-source.js';
import { cancelButtonSound } from './button-sounds.js';

function sourcePager(viewport, list, footer) {
  const nav = el('nav', 'share-pages'),
    number = el('span', 'share-page-number');
  const previous = action(t('Önceki sayfa'), 'chevron-down', () => move(-1)),
    next = action(t('Sonraki sayfa'), 'chevron-down', () => move(1));
  nav.setAttribute('aria-label', t('Kaynak sayfaları'));
  nav.hidden = true;
  number.setAttribute('aria-live', 'polite');
  number.setAttribute('aria-atomic', 'true');
  viewport.id = 'share-sources-' + crypto.randomUUID();
  for (const button of [previous, next]) button.setAttribute('aria-controls', viewport.id);
  nav.append(previous, number, next);
  footer.querySelector('.share-quality').before(nav);
  let stops = [0],
    destination = null;
  function current() {
    const y = viewport.scrollTop;
    return stops.reduce(
      (best, offset, i) => (Math.abs(offset - y) < Math.abs(stops[best] - y) ? i : best),
      0
    );
  }
  function update() {
    const page = destination ?? current(),
      label = page + 1 + ' / ' + stops.length;
    if (number.textContent !== label) number.textContent = label;
    previous.setAttribute('aria-disabled', String(page === 0));
    next.setAttribute('aria-disabled', String(page === stops.length - 1));
  }
  function measure() {
    const tile = list.querySelector('.share-source'),
      height = viewport.clientHeight;
    const end = Math.max(0, viewport.scrollHeight - height);
    stops = [0];
    destination = null;
    if (tile && height > 0 && end > 1) {
      const gap = parseFloat(getComputedStyle(list).rowGap) || 0,
        stride = tile.getBoundingClientRect().height + gap;
      const rows = Math.floor((height + gap + 0.5) / stride);
      const step = rows > 0 ? rows * stride : height;
      for (let y = step; y < end - 1; y += step) stops.push(y);
      stops.push(end);
    }
    nav.hidden = stops.length === 1;
    update();
  }
  function move(direction, focusSource = false) {
    const page = (destination ?? current()) + direction;
    if (page < 0 || page >= stops.length) return;
    destination = page;
    update();
    if (focusSource) {
      const top = viewport.getBoundingClientRect().top + stops[page] - viewport.scrollTop;
      const first = [...list.children].find((tile) => {
        const y = tile.getBoundingClientRect().top;
        return y >= top - 1 && y < top + viewport.clientHeight;
      });
      first?.focus({ preventScroll: true });
    }
    const reduced =
      document.documentElement.dataset.reducedMotion === 'true' ||
      matchMedia('(prefers-reduced-motion: reduce)').matches;
    viewport.scrollTo({ top: stops[page], behavior: reduced ? 'instant' : 'smooth' });
  }
  viewport.addEventListener('scroll', update, { passive: true });
  const release = () => {
    destination = null;
    update();
  };
  viewport.addEventListener('scrollend', release);
  viewport.addEventListener('pointerdown', release);
  viewport.addEventListener('wheel', release, { passive: true });
  viewport.addEventListener('keydown', (event) => {
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      move(event.key === 'PageDown' ? 1 : -1, true);
    }
  });
  const observer = new ResizeObserver(measure);
  observer.observe(viewport);
  observer.observe(list);
  return { measure, dispose: () => observer.disconnect() };
}

function audioUnavailableMessage(reason) {
  if (reason === 'own-window') return t('Turkcord pencereleri yalnızca görüntü paylaşır.');
  if (reason === 'unsupported-system')
    return t('Bu sistemde uygulama sesleri ayrı yakalanamıyor. Yalnızca görüntü paylaşılabilir.');
  return t('Bu kaynak yalnızca görüntü paylaşır.');
}

export function chooseDisplayStream(room = null) {
  return new Promise((resolve, reject) => {
    const m = modal(t('Ekran Paylaş'));
    m.layer.classList.add('share-layer');
    m.box.classList.add('share-picker');
    let kind = 'window',
      generation = 0,
      busy = false,
      settled = false;
    const controls = qualityControls(readMediaPreferences(), room);
    const tabs = el('div', 'share-tabs'),
      grid = el('div', 'share-grid'),
      status = el('p', 'stream-error');
    const list = el('div', 'share-source-list');
    grid.append(list);
    grid.tabIndex = 0;
    grid.setAttribute('role', 'region');
    status.setAttribute('role', 'status');
    const soundRow = el('label', 'mv-toggle stream-audio-option'),
      soundCopy = el('span', 'stream-audio-copy'),
      soundTitle = el('strong', '', t('Sesi paylaş')),
      soundHint = el('span', 'stream-audio-hint'),
      sound = el('input');
    sound.type = 'checkbox';
    sound.setAttribute('role', 'switch');
    soundTitle.id = 'share-sound-' + crypto.randomUUID();
    soundHint.id = soundTitle.id + '-hint';
    sound.setAttribute('aria-labelledby', soundTitle.id);
    sound.setAttribute('aria-describedby', soundHint.id);
    sound.onchange = () => {
      controls.select('streamAudio', sound.checked);
      updateSoundTitle();
      status.textContent = '';
    };
    soundCopy.append(soundTitle, soundHint);
    soundRow.append(soundCopy, sound);
    const bar = el('div', 'share-tabs-bar');
    bar.append(tabs, action(t('Kapat'), 'x', m.close));
    m.body.append(bar, soundRow, grid, controls.root, status);
    const pager = sourcePager(grid, list, controls.root);
    const tabList = [
      ['window', t('Uygulamalar'), 'app-window'],
      ['screen', t('Tüm Ekran'), 'monitor'],
      ['device', t('Cihazlar'), 'video'],
    ];
    for (const [id, title, icon] of tabList) {
      const b = textButton(title, () => {
        if (kind !== id && !busy) {
          kind = id;
          status.textContent = '';
          void render();
        }
      });
      b.dataset.kind = id;
      b.prepend(glyph(icon, 16));
      tabs.append(b);
    }
    async function pick(item) {
      if (busy) return;
      cancelButtonSound();
      busy = true;
      grid.inert = true;
      tabs.inert = true;
      soundRow.inert = true;
      controls.root.inert = true;
      status.textContent = '';
      let stream;
      try {
        if (kind === 'device') {
          const { height, fps } = captureLimit(controls.values, 'screen', room || {});
          const video = { frameRate: { ideal: fps, max: fps } };
          if (height) video.height = { ideal: height, max: height };
          if (item.id) video.deviceId = { exact: item.id };
          stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
          await applyScreenQuality(stream.getVideoTracks()[0], controls.values, room || {});
        } else {
          const streamAudio = sound.checked && item.systemAudio === true;
          const token = await window.desktop.selectSource(item.id, streamAudio);
          stream = await startScreenShare(
            { ...controls.values, streamAudio }, room || {}, token, item.systemAudio === true
          );
          bindWhiteboardSource(stream.getVideoTracks()[0], token, item.captureView, item.captureDisplayId);
        }
        if (!m.layer.isConnected) return;
        const patch = controls.patch();
        if (Object.keys(patch).length) updateMediaPreferences(patch);
        settled = true;
        m.close();
        resolve(stream);
        stream = null;
      } catch (error) {
        if (m.layer.isConnected) {
          status.textContent =
            error.name === 'NotAllowedError'
              ? t('Ekran paylaşma izni verilmedi.')
              : t("Kaynak açılamadı. {reason}", { reason: error.message });
          await render();
        }
      } finally {
        if (stream) stopStream(stream);
        busy = false;
        grid.inert = false;
        tabs.inert = false;
        soundRow.inert = false;
        controls.root.inert = false;
      }
    }
    function updateSoundTitle() {
      soundTitle.textContent = sound.disabled ? t('Sesi paylaş') : sound.checked ? t('Ses paylaşımı açık') : t('Ses paylaşımı kapalı');
    }
    function showSoundOption(items) {
      sound.disabled = kind === 'device' || !items.some((item) => item.systemAudio);
      sound.checked = !sound.disabled && controls.values.streamAudio;
      updateSoundTitle();
      if (kind === 'device') {
        soundHint.textContent = t('Kamera ve video cihazlarından yalnızca görüntü paylaşılır.');
      } else if (items.length && sound.disabled) {
        let reason;
        if (items.some((item) => item.audioUnavailableReason === 'unsupported-system')) reason = 'unsupported-system';
        else if (items.every((item) => item.audioUnavailableReason === 'own-window')) reason = 'own-window';
        soundHint.textContent = audioUnavailableMessage(reason);
      } else {
        soundHint.textContent = kind === 'screen'
          ? t('Turkcord hariç bilgisayarındaki uygulamaların sesi paylaşılır.')
          : t('Seçtiğin uygulamanın sesi paylaşılır. Aynı uygulamanın diğer pencereleri ve sekmeleri de duyulabilir.');
      }
    }
    async function render() {
      const epoch = ++generation;
      for (const b of tabs.children) {
        const selected = b.dataset.kind === kind;
        b.classList.toggle('chosen', selected);
        b.setAttribute('aria-pressed', String(selected));
        if (selected) grid.setAttribute('aria-label', b.textContent);
      }
      showSoundOption([]);
      grid.scrollTo({ top: 0, behavior: 'instant' });
      list.replaceChildren(el('p', 'share-empty', t('Kaynaklar aranıyor…')));
      pager.measure();
      try {
        const items =
          kind === 'device'
            ? (await navigator.mediaDevices.enumerateDevices())
                .filter((d) => d.kind === 'videoinput')
                .map((d, i) => ({ id: d.deviceId, name: d.label || t("Kamera {num}", { num: i + 1 }) }))
            : await window.desktop.listSources(kind);
        if (epoch !== generation || !m.layer.isConnected) return;
        showSoundOption(items);
        list.replaceChildren();
        for (const item of items) {
          const b = el('button', 'share-source');
          b.type = 'button';
          b.setAttribute('aria-label', item.name);
          const preview = el('span', 'share-thumb');
          if (item.image) {
            const img = el('img');
            img.src = item.image;
            img.alt = '';
            preview.append(img);
          } else preview.append(glyph(kind === 'device' ? 'camera' : 'monitor', 40));
          preview.append(el('span', 'share-hover', t('Ekranı Paylaş')));
          const name = el('span', 'share-name');
          name.append(
            glyph(kind === 'device' ? 'camera' : 'monitor', 16),
            el('span', 'share-source-title', item.name)
          );
          b.title = item.name;
          b.append(preview, name);
          if (!sound.disabled && !item.systemAudio) {
            const note = el('span', 'share-source-note', audioUnavailableMessage(item.audioUnavailableReason));
            note.id = 'source-audio-' + crypto.randomUUID();
            b.setAttribute('aria-describedby', note.id);
            preview.append(note);
          }
          b.onclick = () => void pick(item);
          list.append(b);
        }
        if (!items.length) list.append(el('p', 'share-empty', t('Kullanılabilir kaynak bulunamadı.')));
        pager.measure();
      } catch (error) {
        if (epoch === generation) {
          list.replaceChildren(el('p', 'share-empty', t("Kaynaklar açılamadı. {reason}", { reason: error.message })));
          pager.measure();
        }
      }
    }
    m.layer.addEventListener(
      'dismiss',
      () => {
        generation++;
        pager.dispose();
        void window.desktop?.forgetSources();
        if (!settled) reject(new DOMException(t('Paylaşım iptal edildi.'), 'AbortError'));
      },
      { once: true }
    );
    void render();
    tabs.querySelector('button')?.focus();
  });
}

// Displays the receiver counters of the selected screen track. No peer diagnostics are sent.
export function showReceivedQuality(item) {
  const m = modal(t('Alınan yayın kalitesi')),
    output = el('output', 'stream-metrics', t('Görüntü ölçülüyor…'));
  m.body.append(el('strong', '', item.name), output);
  let busy = false;
  async function measure() {
    if (busy || !m.layer.isConnected) return;
    busy = true;
    try {
      const [stats] = await screenStats(item.id);
      if (!m.layer.isConnected) return;
      output.textContent = stats
        ? [
            stats.width + ' × ' + stats.height,
            Number.isFinite(stats.fps) ? frameRateLabel(stats.fps) : '',
            t("{count} çözülen kare", { count: stats.frames }),
          ]
            .filter(Boolean)
            .join(' · ')
        : t('Bu yayın için henüz görüntü ölçümü yok.');
    } catch {
      if (m.layer.isConnected) output.textContent = t('Görüntü ölçümü alınamadı.');
    } finally {
      busy = false;
    }
  }
  void measure();
  const timer = setInterval(measure, 1200);
  m.layer.addEventListener('dismiss', () => clearInterval(timer), { once: true });
}

// These measurements describe the local capture and each outbound encoder separately.
export function editStreamQuality(stream, room = null) {
  const track = stream?.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') return Promise.resolve(false);
  let busy = false;
  const m = modal(t('Yayın kalitesi'), { canDismiss: () => !busy });
  m.box.classList.add('live-stream-quality');
  const controls = qualityControls(readMediaPreferences(), room, { expanded: true });
  const metrics = el('div', 'stream-metrics'),
    status = el('p', 'stream-error'),
    buttons = el('footer', 'stream-actions');
  status.setAttribute('role', 'status');
  let polling = false;
  async function measure() {
    if (polling || !m.layer.isConnected) return;
    polling = true;
    try {
      const capture = track.getSettings(),
        rows = await screenStats();
      if (!m.layer.isConnected) return;
      const cols = (width, height, fps) =>
        [
          width && height ? width + ' × ' + height : t('Ölçülüyor…'),
          Number.isFinite(fps) ? frameRateLabel(fps) : '',
        ]
          .filter(Boolean)
          .join(' · ');
      metrics.replaceChildren(
        el('div', '', t("Yakalanan kaynak · {quality}", { quality: cols(capture.width, capture.height, capture.frameRate) }))
      );
      for (const row of rows)
        metrics.append(
          el('div', '', t("{name} için gönderilen · {quality}", { name: row.name, quality: cols(row.width, row.height, row.fps) }))
        );
    } catch {
      if (m.layer.isConnected) metrics.textContent = t('Yayın ölçümleri şu anda alınamıyor.');
    } finally {
      polling = false;
    }
  }
  m.body.append(controls.root, metrics, status, buttons);
  return new Promise((resolve) => {
    let applied = false;
    const save = textButton(
      t('Uygula'),
      async () => {
        if (busy) return;
        busy = true;
        save.disabled = true;
        controls.root.inert = true;
        try {
          await applyScreenQuality(track, controls.values, room || {});
          if (track.readyState !== 'live') throw Error(t('Yayın sona erdi.'));
          const patch = controls.patch();
          if (Object.keys(patch).length) updateMediaPreferences(patch);
          applied = true;
          busy = false;
          m.close();
        } catch (error) {
          status.textContent = t("Yayın ayarı uygulanamadı. {reason}", { reason: error.message });
        } finally {
          busy = false;
          save.disabled = false;
          controls.root.inert = false;
        }
      },
      'primary'
    );
    buttons.append(textButton(t('Vazgeç'), m.close), save);
    const ended = () => {
      busy = false;
      m.close();
    };
    const timer = setInterval(measure, 1200);
    void measure();
    track.addEventListener('ended', ended, { once: true });
    m.layer.addEventListener(
      'dismiss',
      () => {
        clearInterval(timer);
        track.removeEventListener('ended', ended);
        resolve(applied);
      },
      { once: true }
    );
  });
}
