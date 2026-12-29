'use strict';
const { msg } = require('./app/locale-format.mjs');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { HistoryStore } = require('./sync-store.cjs');

function registerHistoryIpc({ ipcMain, dataDir, accountFor, identityFor, openDatabase, networkFor = () => null }) {
  const operations = new Set([
    'identity',
    'proveDevice',
    'scopes',
    'project',
    'page',
    'message',
    'sharedMessage',
    'head',
    'proof',
    'heads',
    'batch',
    'write',
    'apply',
  ]);
  let current = null;
  ipcMain.on('local-history', (event, operation, args) => {
    try {
      const account = accountFor(event);
      if (
        typeof account !== 'string' ||
        !/^([a-zA-Z0-9_-]{1,80})$/.test(account) ||
        !operations.has(operation) ||
        !Array.isArray(args)
      )
        throw Error(msg('Geçmiş erişimine izin verilmedi.'));
      if (current?.account !== account) {
        current?.store.close();
        current = null;
        const directory = join(dataDir, 'history', account);
        mkdirSync(directory, { recursive: true });
        const store = new HistoryStore(join(directory, 'messages.sqlite'), identityFor(event).peerId, null, openDatabase);
        current = { account, store };
      }
      const peer = networkFor(),
        info = peer?.scopeInfo(args[0]);
      let value;
      if (operation === 'sharedMessage') {
        // Peer file serving may use only the signed shared journal. Ordinary local
        // history can also contain older, private pre-sharing records.
        value =
          info && peer.rights(info, peer.ledger.id) !== null ? peer.journal('message', args, info) : null;
      } else if (operation === 'scopes' && peer) {
        value = [
          ...new Set([
            ...current.store.scopes(),
            ...peer.history.scopes().map((scope) => peer.scopeInfo(scope)?.local || scope),
          ]),
        ];
      } else if (
        info &&
        operation === 'write' &&
        args[1] !== 'create' &&
        typeof args[2] === 'string' &&
        current.store.message(args[0], args[2])
      ) {
        // Entries created by an older offline profile keep its author and visibility.
        value = current.store.write(...args);
      } else if (info) {
        value = peer.journal(operation, args, info);
        // Keep the owner's pre-sharing local timeline readable alongside signed network history.
        if (['project', 'page'].includes(operation)) {
          value = [...current.store[operation](...args), ...value].sort(
            (a, b) => a.at - b.at || a.id.localeCompare(b.id)
          );
          if (operation === 'page') value = value.slice(-(args[2] ?? 60));
        } else if (operation === 'message' && !value) value = current.store.message(...args);
      } else if (typeof args[0] === 'string' && args[0].startsWith('dm/n1.'))
        throw Error(msg('Bu eş geçmişi kullanılamıyor.'));
      else value = current.store[operation](...args);
      event.returnValue = { ok: true, value };
    } catch (e) {
      event.returnValue = { ok: false, error: String(e.message || msg('Geçmiş işlemi başarısız.')) };
    }
  });
  return () => {
    current?.store.close();
    current = null;
  };
}
module.exports = { registerHistoryIpc };
