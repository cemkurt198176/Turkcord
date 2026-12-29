import { t } from './i18n.js';
import { AUTO_PREVIEW_BYTES, safeDownloadName } from './attachment-limits.mjs';

const imageTypes = {
  png: 'image/png',
  apng: 'image/apng',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};
const videoTypes = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
};
const audioTypes = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
};
const entries = Object.entries({ image: imageTypes, video: videoTypes, audio: audioTypes });

export function attachmentPreviewType(attachment) {
  const mime = (attachment?.type || '').toLowerCase().split(';')[0];
  const extension = (attachment?.name || '').toLowerCase().split('.').pop();
  for (const [kind, types] of entries) {
    if (
      Object.values(types).includes(mime) ||
      (kind === 'audio' && ['audio/x-wav', 'audio/webm', 'audio/x-flac'].includes(mime))
    )
      return { kind, mime };
  }
  // Browsers can report a generic MIME type for a supported device file.
  if (mime && mime !== 'application/octet-stream') return null;
  for (const [kind, types] of entries)
    if (Object.hasOwn(types, extension)) return { kind, mime: types[extension] };
  return null;
}
export function automaticAttachmentPreview(att) {
  return att?.size === undefined || att.size <= AUTO_PREVIEW_BYTES;
}

export function createAttachmentPreview(blob, attachment, { gifs, onLoad, onOpen } = {}) {
  const spec = attachmentPreviewType(attachment);
  if (!spec || !blob) return null;
  const container = document.createElement('div');
  container.className = 'sh-attachment-preview';
  const media = document.createElement(spec.kind === 'image' ? 'img' : spec.kind);
  const url = URL.createObjectURL(blob.type === spec.mime ? blob : new Blob([blob], { type: spec.mime }));
  const error = document.createElement('p');
  error.className = 'sh-attachment-error';
  error.hidden = true;
  error.textContent = t('Bu ek bu cihazda ön izlenemiyor. Dosyayı indirerek açabilirsin.');
  media.addEventListener(
    'error',
    () => {
      error.hidden = false;
    },
    { once: true }
  );
  if (spec.kind === 'image') {
    media.alt = t('Mesaj eki');
    media.addEventListener('load', () => onLoad?.(), { once: true });
    if (spec.mime === 'image/gif' && gifs) gifs.bindAttachment(media, url, blob);
    else media.src = url;
  } else {
    media.controls = true;
    media.preload = 'metadata';
    media.setAttribute('aria-label', attachment.name || t('Mesaj eki'));
    media.addEventListener('loadedmetadata', () => onLoad?.(), { once: true });
    media.src = url;
  }
  const open = () => onOpen?.(blob, spec.kind === 'image' ? undefined : media);
  container.append(media);
  if (onOpen) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = t('Medyayı aç');
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', open);
    button.className = spec.kind === 'image' ? 'sh-media-thumbnail' : 'sh-preview-expand';
    if (spec.kind === 'image') button.append(media);
    container.append(button);
  }
  container.append(error);
  return {
    element: container,
    open,
    dispose() {
      if (spec.kind !== 'image') media.pause();
      media.removeAttribute('src');
      URL.revokeObjectURL(url);
    },
  };
}
export function downloadAttachmentBlob(blob, name) {
  const url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.download = safeDownloadName(name);
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
