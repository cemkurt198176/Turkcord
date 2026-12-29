'use strict';
const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { verifiedProfile } = require('./peer-profile.cjs');

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const vaultFile = /^vault-[a-f0-9]{32}\.bin$/;
function hasProfileVault(folder, id) {
  const root = join(folder, 'peers', id);
  return existsSync(root) && readdirSync(root).some(file => vaultFile.test(file));
}
function readOne(file, query) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(query).get(); }
  finally { db.close(); }
}

// Older builds could write a blank registry over a copy of a protected profile.
// Use only its own signed profile, its history actor and its existing vault.
// No conversation rows, contacts, or credentials are returned to the login page.
function discoverProfiles(folder, accounts) {
  const peers = join(folder, 'peers');
  if (!existsSync(peers)) return [];
  const found = [];
  for (const entry of readdirSync(peers, { withFileTypes: true })) {
    const id = entry.name;
    if (!entry.isDirectory() || !(uuid.test(id) || id === 'default') ||
        accounts.some(a => a.id === id && !a.legacy)) continue;
    const root = join(peers, id);
    try {
      const vaults = readdirSync(root).filter(file => vaultFile.test(file));
      if (vaults.length !== 1) continue;
      const index = join(root, 'profile-index.json');
      if (existsSync(index)) {
        if (statSync(index).size > 8192) continue;
        const { username, sealed } = JSON.parse(readFileSync(index, 'utf8'));
        if (typeof username === 'string' && /^[a-z0-9._]{2,32}$/.test(username) && typeof sealed === 'string') {
          found.push({ id, username, name: username, verifier: { salt: vaults[0].slice(6, -4) } });
        }
        continue;
      }
      if (!existsSync(join(root, 'identity.sqlite'))) continue;
      const row = readOne(join(root, 'options.sqlite'), "SELECT v FROM options WHERE k='selfProfile' AND length(v)<250000");
      if (!row) continue;
      const doc = JSON.parse(row.v);
      const profile = verifiedProfile(doc.id, doc);
      if (!profile || !/^[a-z0-9._]{2,32}$/.test(profile.username) || !profile.name.trim()) continue;
      const history = readOne(join(folder, 'history', id, 'messages.sqlite'), 'SELECT actor FROM device WHERE id=1');
      if (!uuid.test(history?.actor)) continue;
      found.push({ id, peerId: history.actor, username: profile.username, name: profile.name.trim(),
        usernameOwner: doc.id, verifier: { salt: vaults[0].slice(6, -4) } });
    } catch { /* Incomplete, ambiguous or unsupported copies must stay locked. */ }
  }
  return found.filter(a => !accounts.some(b => !b.legacy && (b.username === a.username || b.peerId === a.peerId))
    && !found.some(b => b !== a && (b.username === a.username || (a.peerId && b.peerId === a.peerId))));
}
module.exports = { discoverProfiles, hasProfileVault, readOne };
