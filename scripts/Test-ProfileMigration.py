"""Upgrade disposable profiles made by the last build before the storage migration."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('portable_local_qa', HERE / 'Test-LocalLogin.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
BACKGROUND = ['--background-test-window']


def run(previous, current):
    namespace = subprocess.check_output(
        ['node', '-p', "require('./profile-compat.cjs').previousNamespace"],
        cwd=HERE.parent, text=True).strip()
    passwords = [secrets.token_urlsafe(27) for _ in range(2)]
    users = ['qa.move.one', 'qa.move.two']
    identities = []
    with TemporaryDirectory(prefix='turkcord-migration-') as scratch:
        data = Path(scratch) / 'data'
        data.mkdir()
        with qa.launch(previous, data, BACKGROUND, namespace=namespace) as w:
            w.js("localStorage.setItem('turkcord.login.audioMuted','true')")
            for i, user in enumerate(users):
                if i:
                    w.switch()
                    w.js("document.querySelector('[data-mode=create]').click()")
                w.form(user, passwords[i], 'Migration Test')
                identities.append(w.workspace(user))
                w.js("desktop.history.run('write','dm/migration','create',null,{text:" +
                     json.dumps(user) + "})")
                # User content may contain the old namespace. Only keys change.
                w.js("localStorage.setItem(" + json.dumps(namespace + '.migration-test') +
                     "," + json.dumps(user + ':' + namespace) + ")")
                w.js("localStorage.setItem('turkcord.whiteboard.pressure.test','natural')")
                w.js("""(async () => {
                  const {saveAttachment} = await import('./social-service.mjs');
                  const file = new File([Uint8Array.of(0,255,1,87)], 'test.bin',
                    {type:'application/octet-stream',lastModified:123456789});
                  const ref = await saveAttachment(file);
                  localStorage.setItem('qa-attachment-key',ref.key);
                  const {attachmentCache} = await import('./attachment-cache.js');
                  for(let i=0;i<19;i++) await attachmentCache.put('scope','id','digest',i,
                    new Blob([Uint8Array.of(1,2,i)]));
                })()""")
            assert w.js("desktop.setRemember(true)")

        # A remembered account opens without the login form. Repeat that
        # first launch on a separate copy to check the direct-start path.
        remembered = Path(scratch) / 'remembered'
        shutil.copytree(data, remembered)
        with qa.launch(current, remembered, BACKGROUND, remembered=True) as w:
            assert w.workspace(users[1]) == identities[1]
            assert w.js("localStorage.getItem('turkcord.migration-test')") == users[1] + ':' + namespace
            assert w.js("desktop.history.run('project','dm/migration').map(m=>m.text)") == [users[1]]
        print('PASS remembered account upgrade', flush=True)

        # A partial transfer can leave a committed destination and an intact
        # source. Restore the original database directories to emulate this.
        # Only the disposable test profile is changed.
        old_dbs = data / 'web' / 'IndexedDB'
        copied_dbs = remembered / 'web' / 'IndexedDB'
        imported = 0
        for db in copied_dbs.iterdir():
            if db.is_dir() and identities[1]['id'] + '.turkcord' in db.name:
                shutil.copytree(db, old_dbs / db.name)
                imported += 1
        assert imported, 'Missing destination database in test profile'
        (data / 'remembered-session.json').unlink()

        for attempt in range(2):
            with qa.launch(current, data, BACKGROUND) as w:
                assert w.js("localStorage.getItem('turkcord.login.audioMuted')") == 'true'
                for i, user in enumerate(users):
                    if i:
                        w.switch()
                    w.form(user, passwords[i])
                    assert w.workspace(user) == identities[i]
                    assert w.js("desktop.history.run('project','dm/migration').map(m=>m.text)") == [user]
                    assert w.js("localStorage.getItem('turkcord.whiteboard.pressure.test')") == 'natural'
                    assert w.js("localStorage.getItem('turkcord.migration-test')") == (
                        None if attempt else user + ':' + namespace)
                    assert w.js("Object.keys(localStorage).some(k=>k.startsWith(" +
                                json.dumps(namespace + '.') + "))") is False
                    assert w.js("""(async () => {
                      const {loadAttachment} = await import('./social-service.mjs');
                      const f = await loadAttachment(localStorage.getItem('qa-attachment-key'));
                      return [f.name, f.type, f.lastModified, ...new Uint8Array(await f.arrayBuffer())];
                    })()""") == ['test.bin', 'application/octet-stream', 123456789, 0, 255, 1, 87]
                    assert w.js("""(async () => {
                      const {attachmentCache} = await import('./attachment-cache.js');
                      const b = await attachmentCache.load('scope','id','digest',18);
                      return [...new Uint8Array(await b.arrayBuffer())];
                    })()""") == [1, 2, 18]
                    w.js("localStorage.removeItem('turkcord.migration-test')")
            print('PASS', 'two accounts including interrupted transfer' if not attempt
                  else 'restart without reimport', flush=True)

        # Inspect the old origins using the previous executable, after the
        # checks above have proved that their replacement data is readable.
        with qa.launch(previous, data, BACKGROUND, namespace=namespace) as w:
            assert w.js("localStorage.getItem('turkcord.login.audioMuted')") is None
            for i, user in enumerate(users):
                if i:
                    w.switch()
                w.form(user, passwords[i])
                assert w.workspace(user) == identities[i]
                assert w.js("localStorage.getItem('qa-attachment-key')") is None
                assert w.js("localStorage.getItem(" + json.dumps(namespace + '.migration-test') + ")") is None
                assert w.js("""(async () => {
                    const {attachmentCache} = await import('./attachment-cache.js');
                    return !(await attachmentCache.load('scope','id','digest',18));
                })()""")
        print('PASS old settings and cached blocks cleared', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('previous', type=Path, help='Path to a v1.02 executable')
    parser.add_argument('--exe', type=Path, default=qa.DEFAULT_EXE)
    args = parser.parse_args()
    run(args.previous.resolve(strict=True), args.exe.resolve(strict=True))
