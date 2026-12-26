import { t } from './i18n.js';
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENT_BATCH_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENT_FILES = 10;
export const AUTO_PREVIEW_BYTES = 16 * 1024 * 1024;
const utf8 = new TextEncoder();

export function attachmentSizeLabel(size) {
  if (!Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
  return (size / (1024 * 1024)).toFixed(1) + ' MB';
}
export function validAttachmentSize(size) {
  return Number.isSafeInteger(size) && size >= 0 && size <= MAX_ATTACHMENT_BYTES;
}
export function validateAttachmentFile(file) {
  if (
    !file ||
    typeof file.stream !== 'function' ||
    typeof file.name !== 'string' ||
    !file.name ||
    utf8.encode(file.name).length > 768 ||
    typeof file.type !== 'string' ||
    utf8.encode(file.type).length > 256
  )
    throw Error(t('Dosya adı veya türü geçersiz.'));
  if (!validAttachmentSize(file.size)) throw Error(t('Bir dosya en fazla 100 MB olabilir.'));
  return file;
}
export function addAttachmentFiles(current, newFiles) {
  const next = [
    ...current,
    ...Array.from(newFiles, (file) => ({ file: validateAttachmentFile(file), sensitive: false })),
  ];
  if (next.length > MAX_ATTACHMENT_FILES) throw Error(t('Bir defada en fazla 10 dosya ekleyebilirsin.'));
  if (next.reduce((total, row) => total + row.file.size, 0) > MAX_ATTACHMENT_BATCH_BYTES)
    throw Error(t('Bir defada eklenen dosyaların toplamı en fazla 100 MB olabilir.'));
  return next;
}
export function safeDownloadName(name) {
  const value = String(name || 'dosya')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 200);
  return !value || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) ? 'dosya-' + value : value;
}
