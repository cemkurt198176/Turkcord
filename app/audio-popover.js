import { el, popover, closePopover, textButton } from './ui.js';
import { readMediaPreferences, updateMediaPreferences } from './media-engine.js';

export function showAudioPopover(anchor, input, openSettings) {
  const values = readMediaPreferences(),
    controls = [],
    refreshers = [];
  for (const isInput of input === null ? [true, false] : [input]) {
    const device = isInput ? 'inputDevice' : 'outputDevice';
    const volume = isInput ? 'inputVolume' : 'outputVolume',
      kind = isInput ? 'audioinput' : 'audiooutput';
    const label = isInput ? 'Mikrofon' : 'Hoparlör';
    const selector = el('select'),
      group = el('label', 'dock-audio-control', label);
    selector.setAttribute('aria-label', label);
    const automatic = new Option('Sistem varsayılanı', '');
    selector.append(automatic);
    const prior = values[device];
    if (prior) selector.append(new Option('Seçili cihaz', prior, true, true));
    group.append(selector);
    selector.onchange = () => updateMediaPreferences({ [device]: selector.value });
    const level = el('label', 'dock-audio-control', label + ' ses seviyesi');
    const range = el('input'),
      output = el('output', '', values[volume] + '%');
    range.type = 'range';
    range.min = '0';
    range.max = isInput ? '100' : '200';
    range.value = values[volume];
    range.setAttribute('aria-label', label + ' ses seviyesi');
    range.oninput = () => {
      output.textContent = range.value + '%';
      updateMediaPreferences({ [volume]: Number(range.value) });
    };
    level.append(output, range);
    controls.push(group, level);
    const devices = navigator.mediaDevices;
    async function refresh(menu) {
      if (!devices) return;
      try {
        const entries = (await devices.enumerateDevices()).filter(
          (d) => d.kind === kind && d.deviceId && d.deviceId !== 'default'
        );
        if (!menu.isConnected) return;
        const selected = readMediaPreferences()[device];
        selector.replaceChildren(automatic);
        for (const [index, d] of entries.entries())
          selector.append(new Option(d.label || label + ' ' + (index + 1), d.deviceId));
        if (selected && !entries.some((d) => d.deviceId === selected))
          selector.append(new Option('Seçili cihaz kullanılamıyor', selected));
        selector.value = selected;
      } catch {
        /* The system default remains available without device enumeration. */
      }
    }
    refreshers.push(refresh);
  }
  if (input !== false) {
    const label = el('label', 'dock-audio-control', 'Giriş Modu'),
      select = el('select');
    select.setAttribute('aria-label', 'Giriş Modu');
    select.append(new Option('Ses Etkinliği', 'voice'), new Option('Bas-Konuş', 'ptt'));
    select.value = values.pushToTalk ? 'ptt' : 'voice';
    select.onchange = () => updateMediaPreferences({ pushToTalk: select.value === 'ptt' });
    label.append(select);
    controls.push(label);
  }
  controls.push(
    textButton('Ses ve Görüntü ayarları', () => {
      closePopover();
      openSettings('voice');
    })
  );
  const menu = popover(anchor, controls);
  menu.setAttribute(
    'aria-label',
    input === null ? 'Ses ayarları' : input ? 'Mikrofon ayarları' : 'Hoparlör ayarları'
  );
  for (const refresh of refreshers) void refresh(menu);
  return menu;
}

export function showCameraPopover(anchor, openSettings, preview) {
  const label = el('label', 'dock-audio-control', 'Kamera'),
    select = el('select');
  select.setAttribute('aria-label', 'Kamera');
  label.append(select);
  const fallback = new Option('Sistem varsayılanı', ''),
    previous = readMediaPreferences().cameraDevice;
  select.append(fallback);
  if (previous) select.append(new Option('Seçili cihaz', previous, true, true));
  select.onchange = () => updateMediaPreferences({ cameraDevice: select.value });
  const menu = popover(anchor, [
    label,
    textButton('Kamera Önizlemesi', () => {
      closePopover();
      void preview();
    }),
    textButton('Kamera ayarları', () => {
      closePopover();
      openSettings('camera');
    }),
  ]);
  void (async () => {
    try {
      const entries = (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === 'videoinput' && d.deviceId && d.deviceId !== 'default'
      );
      if (!menu.isConnected) return;
      const chosen = readMediaPreferences().cameraDevice;
      select.replaceChildren(fallback);
      for (const [index, d] of entries.entries())
        select.append(new Option(d.label || 'Kamera ' + (index + 1), d.deviceId));
      if (chosen && !entries.some((d) => d.deviceId === chosen))
        select.append(new Option('Seçili cihaz kullanılamıyor', chosen));
      select.value = chosen;
    } catch {
      /* The automatic option remains available. */
    }
  })();
  return menu;
}
