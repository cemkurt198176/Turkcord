"""Copy a closed disposable portable data folder, unlock it with its password and verify identity continuity."""
from contextlib import ExitStack
from pathlib import Path
import importlib.util
import json
import os
import secrets
import shutil
import tempfile

spec=importlib.util.spec_from_file_location('embedded',Path(__file__).with_name('Test-EmbeddedPeers.py'))
qa=importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def run(report):
    with tempfile.TemporaryDirectory(prefix='turkcord-vault-copy-') as tmp:
        base=Path(tmp); original=base/'original'; copy=base/'relocated'
        old,new,wrong=[secrets.token_urlsafe(27) for _ in range(3)]
        with ExitStack() as stack:
            a=stack.enter_context(qa.opened(qa.qa.DEFAULT_EXE,original,'vault.sender',old))
            b=stack.enter_context(qa.opened(qa.qa.DEFAULT_EXE,base/'recipient','vault.reader',old))
            scope=qa.befriend(a,b); aid=qa.invoke(a,'status')['id']; bid=qa.invoke(b,'status')['id']
            mid=qa.send(a,scope,'record before moving')
            assert qa.eventually(lambda:qa.has(b,scope,mid),'DM before relocation')
            # Remember is opt-in. Clear explicitly before copying a closed test folder.
            a.js('desktop.setRemember(false)')
        assert not (original/'remembered-session.json').exists()
        shutil.copytree(original,copy)
        assert any((copy/'peers').glob('*/vault-*.bin'))
        with qa.qa.launch(qa.qa.DEFAULT_EXE,copy,['--background-test-window']) as w:
            w.form('vault.sender',wrong)
            w.wait("document.querySelector('#error')?.textContent.length > 0")
            assert w.js("desktop.peer.run('status').then(()=>false,()=>true)")
            w.form('vault.sender',old);w.workspace('vault.sender')
            assert qa.invoke(w,'status')['id']==aid and qa.contact(w,bid)['state']=='friend'
            assert qa.has(w,scope,mid)['text']=='record before moving'
            report['passed'].append('Copied closed data folder unlocks with password; wrong password leaves network locked; endpoint, friend and prior DM preserved')
            result=w.js("desktop.changePassword(..."+json.dumps([old,new])+")")
        with qa.qa.launch(qa.qa.DEFAULT_EXE,copy,['--background-test-window']) as w:
            w.form('vault.sender',old);w.wait("document.querySelector('#error')?.textContent.length > 0")
            w.form('vault.sender',new);w.workspace('vault.sender')
            assert qa.invoke(w,'status')['id']==aid and qa.contact(w,bid)['state']=='friend'
            assert qa.has(w,scope,mid)['text']=='record before moving'
            report['passed'].append('After password rotation and restart, old password fails and new password opens the same identity and journal')
        with qa.opened(qa.qa.DEFAULT_EXE,original,'vault.sender',old,new=False) as w:
            assert qa.invoke(w,'status')['id']==aid
        report['passed'].append('Original offline copy continues to unlock independently with its original password')


if __name__=='__main__':
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    report={'scope':'Two separate filesystem locations, same Windows account and physical computer. Remembered session explicitly disabled.', 'passed':[]}
    try:
        run(report);report['result']='pass'
    except Exception as error:
        report['result']='failed';report['failure']=str(error);raise
    finally:
        (Path(tempfile.gettempdir())/'turkcord-peer-vault-copy.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report,indent=2))
