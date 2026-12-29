import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserStore, registerBrowserStore } from '../native/storage/browser-store.cjs';
import { openProfileDatabase } from '../native/storage/database.cjs';
import { readVaultFile, writeVaultBlock, writeVaultFile } from '../app/profile-storage.js';

const digest = data => createHash('sha256').update(data).digest('hex');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'turkcord-browser-vault-')), key = randomBytes(32);
  const database = join(dir, 'browser.sqlite');
  let store;
  const open = () => { store = new BrowserStore(openProfileDatabase(database,key)); };
  open();
  t.after(() => { store.close(); rmSync(dir, { recursive: true }); });
  return { dir, get store() {return store;}, reopen() { store.close(); open(); },
    api: { attachment: async (method,...args) => store[method](...args) } };
}

test('preferences, local attachments and peer blocks stay encrypted and reopen byte for byte', async t => {
  const f = fixture(t), marker = 'private-sample-file-content-cd34bbb9', name = 'private-local-file-name.txt';
  const data = Buffer.alloc(512 * 1024 + 39, 3);
  data.write(marker);
  const file = new File([data],name,{type:'text/plain',lastModified:1234});
  const block = new Blob([marker],{type:'text/plain'});
  const k = ['dm/example','a-message',digest(Buffer.from(marker))];
  for (let i=0;i<2;i++) {
    f.store.setting('import','turkcord.social.v1',marker);
    await writeVaultFile(f.api,'file-key',file,digest(data));
    await writeVaultBlock(f.api,[...k,0],block,true);
    await writeVaultBlock(f.api,[...k,-1],true,true);
  }
  for (const p of readdirSync(f.dir)) {
    const bytes=readFileSync(join(f.dir,p));
    for (const text of [marker,name,'turkcord.social.v1','dm/example']) assert.equal(bytes.includes(text),false,p);
  }
  f.reopen();
  const restored = await readVaultFile(f.api,'file-key');
  assert.equal(restored.name,name);
  assert.equal(restored.lastModified,1234);
  assert.equal(restored.type,'text/plain');
  assert.deepEqual(Buffer.from(await restored.arrayBuffer()),data);
  assert.equal(f.store.setting('list')[0].value,marker);
  assert.equal(f.store.block('read',[...k,0]).bytes.toString(),marker);
  assert.equal(f.store.block('read',[...k,-1]).bytes,null);
  assert.throws(() => f.store.setting('import','turkcord.social.v1','conflict'));
  await assert.rejects(() => writeVaultBlock(f.api,[...k,0],new Blob(['different']),true));
  f.store.block('clear',k);
  f.store.remove('file-key');
  assert.equal(f.store.block('read',[...k,-1]),null);
  assert.equal(await readVaultFile(f.api,'file-key'),undefined);
});

test('incomplete file chunks survive no visible commit, and retries verify the digest', async t => {
  const f=fixture(t), bytes=Buffer.from('test'), file=new File([bytes],'a',{lastModified:234});
  const fields={size:4,mime:'',modified:234,name:'a',digest:digest(bytes)};
  const token=f.store.begin('file',fields);
  f.store.append(token,0,bytes);
  f.reopen();
  assert.equal(f.store.describe('file'),null);
  assert.equal(f.store.db.prepare('select count(*) AS n from chunks').get().n,0);
  await assert.rejects(() => writeVaultFile(f.api,'file',file,digest(Buffer.from('other'))));
  assert.equal(f.store.describe('file'),null);
  await writeVaultFile(f.api,'file',file,fields.digest);
  await writeVaultFile(f.api,'empty',new Blob([]),digest(Buffer.alloc(0)));
  assert.equal((await readVaultFile(f.api,'empty')).size,0);
});

test('locked and foreign frames cannot read the active profile settings or attachment bytes', t => {
  const dir=mkdtempSync(join(tmpdir(),'turkcord-browser-ipc-')), handlers=new Map();
  const key=randomBytes(32), main={}, stranger={};
  let active='one';
  const close=registerBrowserStore({ directory:dir, translate:x=>x,
    ipcMain:{on:(n,fn)=>handlers.set(n,fn),handle:(n,fn)=>handlers.set(n,fn)},
    trustedProfile:event=>event.sender===main && active,
    openDatabase:file=>openProfileDatabase(join(dir,file.split(/[\\/]/).at(-2)+'.sqlite'),key) });
  t.after(()=>{close();rmSync(dir,{recursive:true});});
  function settings(sender,...args){const event={sender};handlers.get('profile-setting')(event,...args);return event.returnValue;}
  assert.equal(settings(main,'set','private','one').value,true);
  assert.ok(settings(stranger,'list').error);
  assert.throws(()=>handlers.get('profile-attachment')({sender:stranger},'describe','f'));
  active=null;
  assert.ok(settings(main,'list').error);
  active='two';
  assert.deepEqual(settings(main,'list').value,[]);
  active='one';
  assert.equal(settings(main,'list').value[0].value,'one');
});
