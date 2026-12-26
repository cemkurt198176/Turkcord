import { getLanguage, t } from './i18n.js';

const percentFormats = new Map();
export function percentLabel(fraction) {
  const language = getLanguage();
  if (!percentFormats.has(language)) {
    percentFormats.set(language, new Intl.NumberFormat(language, { style: 'percent' }));
  }
  return percentFormats.get(language).format(fraction);
}

export function frameRateLabel(rate) {
  return t('{rate} FPS', { rate: Math.round(rate) });
}
