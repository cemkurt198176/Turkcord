import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { languages, formatMessage } from '../app/locale-format.mjs';
import { localeKeys } from '../scripts/locale-keys.mjs';

const root = new URL('../app/', import.meta.url);
const keys = localeKeys();
const slots = (text) => [...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((m) => m[1]).sort();
const expected = [...keys.keys()].sort();

test('English is the first choice and every language is bundled offline', () => {
  assert.equal(languages[0].code, 'en');
  assert.equal(new Set(languages.map(({ code }) => code)).size, languages.length);
  assert.deepEqual(readdirSync(new URL('locales/', root)).sort(), languages.map(({ code }) => code + '.json').sort());
});
for (const { code } of languages) {
  test(code + ' covers every interface message and keeps all parameters', () => {
    const catalog = JSON.parse(readFileSync(new URL('locales/' + code + '.json', root), 'utf8'));
    assert.deepEqual(Object.keys(catalog).sort(), expected);
    for (const [key, usage] of keys) {
      const phrase = catalog[key];
      const origin = [...usage.sources].join(', ') + ' — ' + key;
      if (usage.plural) assert.ok(phrase.other, origin + ' needs a plural fallback');
      for (const form of typeof phrase === 'object' ? Object.values(phrase) : [phrase]) {
        assert.equal(typeof form, 'string', origin);
        assert.ok(form.trim(), origin);
        assert.deepEqual(slots(form), slots(key), origin);
        assert.doesNotMatch(form, /<2\w+>|\uFFFD|\b8170[1-9]\b/, origin);
      }
    }
  });
}
test('count forms use the selected language and substitutions keep names literal', () => {
  const key = '{count} / {name}';
  const pl = { [key]: { one: '{count} osoba: {name}', few: '{count} osoby: {name}', other: '{count} osób: {name}' } };
  assert.equal(formatMessage(pl, 'pl', key, { count: 2, name: '{count}' }), '2 osoby: {count}');
  assert.equal(formatMessage(pl, 'pl', key, { count: 5, name: 'Arkadaşlar' }), '5 osób: Arkadaşlar');
});
test('buttons, notifications and inline text use catalog keys', () => {
  for (const name of readdirSync(root).filter((file) => file.endsWith('.js'))) {
    const source = readFileSync(new URL(name, root), 'utf8');
    assert.doesNotMatch(source, /\b(?:textButton|notify|modal)\(\s*['"][\p{L}]|[.](?:placeholder|textContent|innerText|title)\s*=\s*['"][\p{L}]/u, name);
  }
});
