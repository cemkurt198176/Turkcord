import { formatMessage, languages, msg } from './locale-format.mjs';
import en from './locales/en.json' with { type: 'json' };
import de from './locales/de.json' with { type: 'json' };
import fr from './locales/fr.json' with { type: 'json' };
import es from './locales/es.json' with { type: 'json' };
import it from './locales/it.json' with { type: 'json' };
import ptBR from './locales/pt-BR.json' with { type: 'json' };
import nl from './locales/nl.json' with { type: 'json' };
import pl from './locales/pl.json' with { type: 'json' };
import ru from './locales/ru.json' with { type: 'json' };
import uk from './locales/uk.json' with { type: 'json' };
import ja from './locales/ja.json' with { type: 'json' };
import tr from './locales/tr.json' with { type: 'json' };

export { languages, msg };
const catalogs = Object.freeze({ en, de, fr, es, it, 'pt-BR': ptBR, nl, pl, ru, uk, ja, tr });
const storageKey = 'turkcord.ui.language';
const win = globalThis.window;
function savedLocale() {
  try {
    return win?.desktop?.language?.() ?? win?.opener?.desktop?.language?.() ?? win?.localStorage?.getItem(storageKey);
  } catch {
    return undefined;
  }
}
let active = savedLocale();
if (!Object.hasOwn(catalogs, active)) active = 'en';
export const getLanguage = () => active;
export const t = (key, vars) => formatMessage(catalogs[active], active, key, vars);
export const tp = (key, count, vars) => t(key, { ...vars, count });

export function localizeDocument(doc = win?.document) {
  if (!doc?.documentElement) return;
  doc.documentElement.lang = active;
  for (const node of doc.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const attribute of ['title', 'placeholder', 'aria-label']) {
    const marker = 'data-i18n-' + attribute;
    for (const node of doc.querySelectorAll('[' + marker + ']')) node.setAttribute(attribute, t(node.getAttribute(marker)));
  }
}

function applyLocale(code) {
  if (!Object.hasOwn(catalogs, code) || code === active) return;
  active = code;
  localizeDocument();
  win?.dispatchEvent(new CustomEvent('turkcord-language-change', { detail: code }));
}

export function setLanguage(code) {
  if (!Object.hasOwn(catalogs, code)) return false;
  applyLocale(code);
  if (win) {
    const desktop = win.desktop || win.opener?.desktop;
    if (desktop?.setLanguage) desktop.setLanguage(code);
    else {
      try { win.localStorage.setItem(storageKey, code); } catch { /* Optional browser preference. */ }
    }
  }
  return true;
}

if (win) {
  localizeDocument();
  win.addEventListener('DOMContentLoaded', () => localizeDocument(), { once: true });
  win.addEventListener('storage', (event) => {
    if (event.key === storageKey) applyLocale(event.newValue);
  });
  win.desktop?.onLanguage?.(applyLocale);
}
