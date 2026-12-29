import { t } from './i18n.js';
import { action, el, textButton } from './ui.js';
import { attachmentPreviewType } from './attachment-preview.js';
import { builtinGifUrl } from './gif-playback.js';

// Keep the full-size view independent of the timeline's recycled thumbnails.
export function createAttachmentViewer() {
  let active;
  function close() {
    active?.dialog.close();
    active?.release();
  }
  function show(src, kind, name, available, inline, revoke) {
    close();
    const dialog = el('dialog', 'sh-media-viewer');
    dialog.setAttribute('aria-label', name);
    dialog.setAttribute('aria-modal', 'true');
    const bar = el('header', 'sh-viewer-bar'), title = el('strong', '', name), size = el('small');
    title.title = name;
    const stage = el('div', 'sh-viewer-stage');
    const media = el(kind === 'image' ? 'img' : kind);
    const error = el('p', 'sh-viewer-error', t('Bu ek bu cihazda ön izlenemiyor. Dosyayı indirerek açabilirsin.'));
    error.hidden = true;
    let original = false;
    const zoom = textButton(t('Orijinal boyut'), () => {
      original = !original;
      stage.classList.toggle('sh-original-size', original);
      zoom.textContent = original ? t('Pencereye sığdır') : t('Orijinal boyut');
      if (!original) stage.scrollTo(0, 0);
    }, 'sh-viewer-zoom');
    const dismiss = action(t('Kapat'), 'x', close, 'sh-viewer-close');
    bar.append(title, size);
    if (kind !== 'audio') {
      bar.append(zoom);
      zoom.disabled = true;
      media.addEventListener(kind === 'image' ? 'load' : 'loadedmetadata', () => {
        const w = media.naturalWidth || media.videoWidth, h = media.naturalHeight || media.videoHeight;
        if (!w || !h) return;
        size.textContent = w + ' × ' + h;
        media.style.setProperty('--media-ratio', String(w / h));
        zoom.disabled = false;
      });
    }
    bar.append(dismiss);
    stage.append(media, error);
    dialog.append(bar, stage);
    const player = kind !== 'image';
    const startTime = inline?.currentTime || 0;
    const wasPlaying = player && inline && !inline.paused;
    if (player) {
      inline?.pause();
      media.controls = true;
      media.playsInline = true;
      media.setAttribute('aria-label', name);
      if (inline) {
        media.muted = inline.muted;
        media.volume = inline.volume;
        media.playbackRate = inline.playbackRate;
      }
      if (startTime) media.addEventListener('loadedmetadata', () => { media.currentTime = startTime; }, { once: true });
    } else {
      media.alt = name;
      media.addEventListener('click', () => zoom.click());
    }
    let released = false;
    function release() {
      if (released) return;
      released = true;
      if (active?.dialog === dialog) active = null;
      if (player) {
        const resume = wasPlaying && !media.paused && !media.ended;
        media.pause();
        if (inline?.isConnected && media.readyState >= 1 && available()) {
          inline.currentTime = media.currentTime;
          inline.muted = media.muted;
          inline.volume = media.volume;
          inline.playbackRate = media.playbackRate;
          if (resume) void inline.play().catch(() => {});
        }
      }
      media.removeAttribute('src');
      if (player) media.load();
      dialog.remove();
      if (revoke) URL.revokeObjectURL(src);
    }
    media.addEventListener('error', () => {
      media.hidden = true;
      zoom.hidden = true;
      error.hidden = false;
    }, { once: true });
    dialog.addEventListener('close', release, { once: true });
    dialog.addEventListener('click', event => {
      if (event.target === dialog || event.target === stage) close();
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    active = { dialog, available, release };
    document.body.append(dialog);
    dialog.showModal();
    dismiss.focus({ preventScroll: true });
    media.src = src;
    if (player) void media.play().catch(() => {});
  }
  return {
    open(blob, att, available, inline) {
      const spec = attachmentPreviewType(att);
      if (!spec || !available()) return;
      const url = URL.createObjectURL(blob.type === spec.mime ? blob : blob.slice(0, blob.size, spec.mime));
      show(url, spec.kind, att.name || t('Mesaj eki'), available, inline, true);
    },
    openGif(name, available) {
      const src = builtinGifUrl(name);
      if (src && available()) show(src, 'image', t('Hareketli GIF'), available);
    },
    check() { if (active && !active.available()) close(); },
    close,
  };
}
