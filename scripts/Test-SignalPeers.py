"""Verify encrypted desktop storage and delivery using two isolated packaged clients."""
import argparse
from contextlib import ExitStack
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import tempfile
import uuid

spec = importlib.util.spec_from_file_location('embedded', Path(__file__).with_name('Test-EmbeddedPeers.py'))
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def run(exe):
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    os.environ.pop('TURKCORD_TEST_COORDINATION_URL', None)
    password = secrets.token_urlsafe(27)
    text = 'Private journal fixture ' + secrets.token_hex(16)
    payload = secrets.token_bytes(44000)
    with tempfile.TemporaryDirectory(prefix='turkcord-signal-peers-') as tmp:
        root = Path(tmp)
        with ExitStack() as stack:
            a, b = [stack.enter_context(qa.opened(exe, root/name, name, password)) for name in ('secure.ada','secure.bora')]
            print('Two separate local Windows clients signed in', flush=True)
            dm = qa.befriend(a,b)
            mid = qa.send(a,dm,text)
            assert qa.eventually(lambda: qa.has(b,dm,mid), 'direct message')['text'] == text
            print('DM delivered', flush=True)

            ids = [qa.invoke(w,'status')['id'] for w in (a,b)]
            source = str(uuid.uuid4())
            qa.invoke(a,'publishRoom',{'source':source,'channel':'lobby','type':'text','title':'QA room',
                'name':'Lobby','members':[[peer,63] for peer in ids]})
            def room(w):
                return next((r for r in qa.invoke(w,'rooms') if r['source']==source), None)
            guest = qa.eventually(lambda:room(b),'signed space invitation')
            qa.invoke(b,'joinRoom',guest['id'])
            msg = qa.send(a,room(a)['local'],text+' room')
            assert qa.eventually(lambda:qa.has(b,room(b)['local'],msg),'joined space post')['text'] == text+' room'
            print('Space membership and message delivered', flush=True)

            import base64
            b64 = base64.b64encode(payload).decode('ascii')
            descriptor = a.js("""(async data=>{
              const {saveAttachment}=await import('./social-service.mjs');
              return saveAttachment(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],
                'generated.bin',{type:'application/octet-stream'}));
            })("""+json.dumps(b64)+')')
            mid = qa.journal(a,'write',dm,'create',None,{'text':'','attachment':descriptor})
            remote = qa.eventually(lambda:qa.has(b,dm,mid),'file descriptor')['attachment']
            assert remote['digest'] == hashlib.sha256(payload).hexdigest()
            b.js("""(async([scope,id,att])=>{
              const {downloadPeerAttachment}=await import('./peer-runtime.js');
              const file=await downloadPeerAttachment(scope,id,att);
              return btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())));
            })("""+json.dumps([dm,mid,remote])+""").then(bytes=>globalThis.received={bytes},
               err=>globalThis.received={error:String(err)});true""")
            result = qa.eventually(lambda:b.js('globalThis.received || null'),'authenticated file bytes',65)
            if result.get('error'):
                raise AssertionError(result['error'])
            assert base64.b64decode(result['bytes'])==payload
            print('44,000 random file bytes matched at the recipient', flush=True)
        for username in ('secure.ada','secure.bora'):
            folder = root/username
            dbs = list((folder/'peers').rglob('*.sqlite'))
            assert any(db.name.startswith('signal-') for db in dbs)
            for db in dbs:
                data = db.read_bytes()
                assert data[:16] != b'SQLite format 3\0' and text.encode() not in data, db.name
            print(f'{username}: {len(dbs)} encrypted peer databases, including Signal', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe', type=Path, default=qa.qa.DEFAULT_EXE)
    run(parser.parse_args().exe)
