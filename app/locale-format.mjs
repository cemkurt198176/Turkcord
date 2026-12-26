export const languages = Object.freeze([
  { code: 'en', name: 'English' },
  { code: 'de', name: 'Deutsch' },
  { code: 'fr', name: 'Français' },
  { code: 'es', name: 'Español' },
  { code: 'it', name: 'Italiano' },
  { code: 'pt-BR', name: 'Português (Brasil)' },
  { code: 'nl', name: 'Nederlands' },
  { code: 'pl', name: 'Polski' },
  { code: 'ru', name: 'Русский' },
  { code: 'uk', name: 'Українська' },
  { code: 'ja', name: '日本語' },
  { code: 'tr', name: 'Türkçe' },
]);

const pluralRules = new Map();
const numberFormats = new Map();

export function formatMessage(catalog, locale, key, variables = {}) {
  let phrase = Object.hasOwn(catalog, key) ? catalog[key] : key;
  if (typeof phrase === 'object' && phrase !== null) {
    if (!pluralRules.has(locale)) pluralRules.set(locale, new Intl.PluralRules(locale));
    const form = pluralRules.get(locale).select(variables.count);
    phrase = phrase[form] ?? phrase.other ?? key;
  }
  return String(phrase).replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (token, name) => {
    if (!Object.hasOwn(variables, name)) return token;
    if (name === 'count' && typeof variables.count === 'number') {
      if (!numberFormats.has(locale)) numberFormats.set(locale, new Intl.NumberFormat(locale));
      return numberFormats.get(locale).format(variables.count);
    }
    return String(variables[name]);
  });
}

// Keep stable event, option and error values until their UI is rendered.
export const msg = (key) => key;
