import { frameRateLabel } from './media-units.js';
import { t } from './i18n.js';
import { el, action, textButton } from './ui.js';
import { captureLimit } from './bandwidth.js';

export const shareHeights = [480, 720, 1080, 1440, 2160, 0];
export const shareRates = [15, 30, 60];
export const heightLabel = (height) => (height === 0 ? t('Kaynak') : height === 2160 ? '4K' : height + 'p');

export function qualityControls(preferences, room, { audio = false, expanded = false } = {}) {
  const values = { ...preferences },
    changed = new Set();
  const root = el('div', 'stream-quality-controls'),
    bar = el('div', 'share-foot');
  const summary = el('div', 'stream-summary'),
    mode = el('strong'),
    meta = el('span', 'share-feedback');
  const presets = el('div', 'share-quality'),
    panel = el('div', 'stream-quality-panel'),
    fields = [];
  const id = 'quality-' + crypto.randomUUID();
  panel.id = id;
  panel.hidden = !expanded;
  const settings = action(t('Yayın kalitesi'), 'settings', () => {
    panel.hidden = !panel.hidden;
    refresh();
  });
  settings.setAttribute('aria-controls', id);
  const presetButtons = [];
  for (const [name, height, fps] of [
    ['SD', 720, 30],
    ['HD', 1080, 60],
  ]) {
    const button = textButton(name, () => {
      select('streamHeight', height);
      select('streamFps', Math.min(fps, room?.fps || fps));
      refresh();
    });
    button.disabled = height > (room?.height || Infinity);
    button.title = heightLabel(height) + ' · ' + frameRateLabel(Math.min(fps, room?.fps || fps));
    button.setAttribute('aria-label', name + ' · ' + button.title);
    presetButtons.push([button, height, Math.min(fps, room?.fps || fps)]);
    presets.append(button);
  }
  const group = (title, key, options) => {
    const field = el('fieldset', 'stream-choice-group'),
      row = el('div', 'stream-choices');
    field.append(el('legend', '', title), row);
    panel.append(field);
    for (const [value, name] of options) {
      const label = el('label', 'stream-choice'),
        radio = el('input');
      radio.type = 'radio';
      radio.name = id + '-' + key;
      radio.value = String(value);
      radio.disabled =
        (key === 'streamHeight' && value > (room?.height || Infinity)) ||
        (key === 'streamFps' && value > (room?.fps || Infinity));
      radio.onchange = () => {
        if (radio.checked) {
          select(key, value);
          refresh();
        }
      };
      label.append(radio, el('span', '', name));
      row.append(label);
      fields.push([radio, key, value]);
    }
  };
  group(t('Yayın içeriği'), 'streamContent', [
    ['motion', t('Daha akıcı görüntü')],
    ['detail', t('Daha okunaklı metin')],
  ]);
  group(
    t('Çözünürlük'),
    'streamHeight',
    shareHeights.map((h) => [h, heightLabel(h)])
  );
  group(
    t('Kare hızı'),
    'streamFps',
    shareRates.map((f) => [f, frameRateLabel(f)])
  );
  if (room?.height || room?.fps)
    panel.append(
      el(
        'small',
        'stream-room-limit',
        t('Sunucu sınırı') + ' · ' +
          [room.height && heightLabel(room.height), room.fps && frameRateLabel(room.fps)].filter(Boolean).join(' · ')
      )
    );
  if (audio) {
    const label = el('label', 'stream-audio-option'),
      check = el('input');
    check.type = 'checkbox';
    check.checked = values.streamAudio;
    check.onchange = () => select('streamAudio', check.checked);
    label.append(check, document.createTextNode(t('Sistem sesini paylaş')));
    panel.append(label);
  }
  function select(key, value) {
    values[key] = value;
    changed.add(key);
  }
  function refresh() {
    const limit = captureLimit(values, 'screen', room || {}),
      content = values.streamContent || 'motion';
    mode.textContent = content === 'detail' ? t('Metin') : t('Oyun');
    meta.textContent =
      (content === 'detail' ? t('Daha okunaklı metin') : t('Daha akıcı görüntü')) +
      ' · ' +
      heightLabel(limit.height) +
      ' · ' +
      frameRateLabel(limit.fps);
    for (const [b, h, f] of presetButtons) {
      const chosen = limit.height === h && limit.fps === f && !b.disabled;
      b.classList.toggle('chosen', chosen);
      b.setAttribute('aria-pressed', String(chosen));
    }
    for (const [input, key, value] of fields) {
      const current =
        key === 'streamHeight'
          ? values.streamHeight === 0
            ? 0
            : limit.height
          : key === 'streamFps'
            ? limit.fps
            : content;
      input.checked = current === value;
    }
    settings.setAttribute('aria-expanded', String(!panel.hidden));
  }
  summary.append(mode, meta);
  presets.append(settings);
  bar.append(summary, presets);
  root.append(bar, panel);
  refresh();
  return {
    root,
    values,
    patch: () => Object.fromEntries([...changed].map((key) => [key, values[key]])),
    panel,
    settings,
  };
}
