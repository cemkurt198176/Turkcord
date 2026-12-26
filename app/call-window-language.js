import { localizeDocument } from './i18n.js';

// These windows share their opener's renderer. Refresh only labels declared by
// the interface, keeping live video elements, strokes and user text in place.
const bindings = new WeakMap();
const attached = new WeakSet();

export function watchCallLanguage(doc) {
  if (attached.has(doc)) return;
  attached.add(doc);
  localizeDocument(doc);
  const refresh = () => {
    localizeDocument(doc);
    for (const element of doc.querySelectorAll('[data-call-language]')) {
      for (const update of bindings.get(element)?.values() || []) update();
    }
  };
  window.addEventListener('turkcord-language-change', refresh);
  doc.defaultView.addEventListener('pagehide', () => {
    window.removeEventListener('turkcord-language-change', refresh);
    attached.delete(doc);
  }, { once: true });
}

export function callLabel(element, property, read) {
  const update = () => {
    const value = typeof read === 'function' ? read() : read;
    if (property === 'text') {
      // A caption can share its label with a select, slider, or icon.
      const first = element.firstChild;
      if (first?.nodeType === 3) first.data = value;
      else element.prepend(element.ownerDocument.createTextNode(value));
    } else if (property === 'label') {
      element.title = value;
      element.setAttribute('aria-label', value);
    } else element.setAttribute(property, value);
  };
  if (typeof read === 'function') {
    watchCallLanguage(element.ownerDocument);
    if (!bindings.has(element)) bindings.set(element, new Map());
    bindings.get(element).set(property, update);
    element.dataset.callLanguage = '';
  }
  update();
}
