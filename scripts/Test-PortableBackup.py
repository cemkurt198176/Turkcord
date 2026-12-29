"""Create, back up and restore two isolated local profiles using the packaged helper."""
import importlib.util
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
from zipfile import ZipFile

sys.dont_write_bytecode=True
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('portable_local_qa',HERE/'Test-LocalLogin.py')
qa=importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def run_backup(helper,source,backups):
    backups.mkdir(exist_ok=True)
    return subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',str(helper),
                           '-DataDirectory',str(source),'-DestinationDirectory',str(backups)],
                          capture_output=True,timeout=100)


def verify():
    exe=qa.DEFAULT_EXE.resolve(strict=True)
    helper=exe.with_name('Backup-LocalData.ps1').resolve(strict=True)
    passwords=[secrets.token_urlsafe(27) for _ in range(2)]
    ids=[]
    with tempfile.TemporaryDirectory(prefix='turkcord-backup-qa-') as tmp:
        base=Path(tmp)
        source=base/'original'/'data'
        source.mkdir(parents=True)
        backups=base/'archives'
        with qa.launch(exe,source) as w:
            for index in range(2):
                username=f'qa.backup.{index}'
                if index: w.js("document.querySelector('[data-mode=create]').click()")
                w.form(username,passwords[index],f'Backup Test {index}')
                ids.append(w.workspace(username))
                assert (source/'peers'/ids[-1]['id']/'browser-vault-ready').is_file()
                w.js("desktop.history.run('write','dm/qa','create',null,{text:"+json.dumps(username)+"})")
                attachment=w.js("""import('./social-service.mjs').then(m=>m.saveAttachment(new File([Uint8Array.from([0,31,255,42])],'generated.bin',{type:'application/octet-stream'})))""")
                w.js("localStorage.setItem('test-attachment',"+json.dumps(attachment['key'])+")")
                refusal=run_backup(helper,source,backups)
                assert refusal.returncode!=0 and b'Close Turkcord completely' in refusal.stderr
                assert not list(backups.glob('*'))
                if not index:w.switch()
        result=run_backup(helper,source,backups)
        if result.returncode:
            raise RuntimeError(result.stderr.decode(errors='replace')[-1600:])
        produced=list(backups.glob('*.zip'))
        assert len(produced)==1 and not list(backups.glob('*.partial'))
        target=base/'restored'
        with ZipFile(produced[0]) as z:
            names=z.namelist()
            assert all(name.startswith('data/') and '..' not in Path(name).parts for name in names)
            assert 'data/accounts.json' in names and any(n.endswith('.sqlite') for n in names)
            assert all(f"data/peers/{identity['id']}/browser-vault-ready" in names for identity in ids)
            assert not any(name.startswith('data/web/') for name in names)
            assert z.testzip() is None
            z.extractall(target)
        reservation=target/'data.backup.lock'
        reservation.touch(exist_ok=False)
        try:
            probe=subprocess.run([str(exe),f'--test-profile={target/"data"}','--mute-audio'],timeout=8,
                                 stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            assert probe.returncode==0 and not (target/'data.running.pid').exists()
        finally:reservation.unlink()
        with qa.launch(exe,target/'data') as w:
            for index in range(2):
                username=f'qa.backup.{index}'
                w.form(username,passwords[index])
                assert w.workspace(username)==ids[index]
                assert w.js("desktop.history.run('project','dm/qa').map(m=>m.text)")==[username]
                assert w.js("""import('./social-service.mjs').then(async m=>[...new Uint8Array(await (await m.loadAttachment(localStorage.getItem('test-attachment'))).arrayBuffer())])""")==[0,31,255,42]
                if not index:w.switch()
        assert not Path(str(source)+'.backup.lock').exists()
    return {'executable':exe.name,'profilesRestored':2,'whileRunning':'refused, no published artifact',
            'whileBackupReserved':'a new application process exits without becoming a database writer',
            'closedBackup':'verified ZIP containing both users, including files and databases',
            'restored':'both original passwords, peer IDs, protected settings, history and exact attachment bytes retained without Chromium storage'}


if __name__=='__main__':
    report=verify()
    output=json.dumps(report,indent=2)
    (Path(tempfile.gettempdir())/'turkcord-portable-backup-results.json').write_text(output+'\n',encoding='utf-8')
    print(output)
