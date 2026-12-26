import { readdirSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Only literal UI identifiers are collected. Values supplied by people or peers
// must always travel as variables, and must never become translation keys.
export function localeKeys() {
  const keys = new Map();
  function add(key, origin, plural = false) {
    const entry = keys.get(key) || { sources: new Set(), plural: false };
    entry.sources.add(origin);
    entry.plural ||= plural;
    keys.set(key, entry);
  }
  for (const dir of ['', 'app', 'native/transport']) {
    for (const file of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (!file.isFile() || !['.html', '.js', '.cjs', '.mjs'].includes(extname(file.name))) continue;
      const origin = join(dir, file.name);
      const source = readFileSync(join(root, origin), 'utf8');
      for (const match of source.matchAll(/(?<![\w$.])(?:t|msg|tp)\(\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")\s*(?=[,)])/gs)) {
        const key = match[1].slice(1, -1).replace(/\\(['"\\nrt])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' })[c] ?? c);
        add(key, origin, match[0].startsWith('tp('));
      }
      for (const match of source.matchAll(/\bdata-i18n(?:-(?:title|placeholder|aria-label))?="([^"$<>]+)"/g)) add(match[1], origin);
    }
  }
  return keys;
}
