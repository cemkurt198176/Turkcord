"""Exercise the actual Add Friend, pending, DM sidebar and composer controls in two Windows clients."""
from contextlib import ExitStack
import base64
from pathlib import Path
import importlib.util
import json
import os
import secrets
import tempfile

spec=importlib.util.spec_from_file_location('embedded',Path(__file__).with_name('Test-EmbeddedPeers.py'))
qa=importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def click(w,selector):
    w.wait('!!document.querySelector('+json.dumps(selector)+')')
    w.js('document.querySelector('+json.dumps(selector)+').click()')


def run(report):
    with tempfile.TemporaryDirectory(prefix='turkcord-friend-ui-') as tmp, ExitStack() as stack:
        password=secrets.token_urlsafe(27)
        peers=[stack.enter_context(qa.opened(qa.qa.DEFAULT_EXE,Path(tmp)/label,label,password)) for label in ('ui.alpha','ui.bravo')]
        a,b=peers
        for w in peers:
            w.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
            w.wait('!!document.querySelector("form.sh-request")')
            # Keep the user's OS clipboard untouched; observe only the payload passed by this test window.
            w.js("Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.qaClipboard=text}}})")
        click(b,'[data-social=copy-peer-code]')
        b.wait("typeof window.qaClipboard==='string' && document.body.textContent.includes('bağlantın kopyalandı')")
        click(b,'[data-social=dismiss]')
        code=b.js('window.qaClipboard')
        assert code.startswith('tc://f/') and len(code)==50
        assert base64.urlsafe_b64decode(code[7:]+'=').hex()==qa.invoke(b,'status')['id']
        report['passed'].append('Actual copy button emits the correct friend code and shows confirmation, using an isolated clipboard sink')
        a.js("""(code=>{const f=document.querySelector('form.sh-request');f.elements.username.value=code;
          f.elements.username.dispatchEvent(new Event('input',{bubbles:true}));f.requestSubmit();})(CODE)""".replace('CODE',json.dumps(code)))
        click(b,'[data-social=tab][data-key=pending]')
        click(b,'[data-social=accept]')
        for w in peers:
            click(w,'button.sh-dm')
            w.wait('!!document.querySelector("form.sh-composer textarea")')
        report['passed'].append('Receiver accepts from Pending and both peers can open the real DM sidebar entry')
        msg='Sent through real composer '+secrets.token_hex(4)
        a.js("""(msg=>{const f=document.querySelector('form.sh-composer');f.elements.body.value=msg;
           f.elements.body.dispatchEvent(new Event('input',{bubbles:true}));f.requestSubmit();})(BODY)""".replace('BODY',json.dumps(msg)))
        qa.eventually(lambda:b.js("document.querySelector('.sh-timeline')?.textContent.includes("+json.dumps(msg)+")"),
                      'remote timeline repaint with sent DM')
        assert b.js("document.querySelector('.sh-timeline').textContent.split("+json.dumps(msg)+").length") == 2
        report['passed'].append('Message committed through actual form, sent automatically and shown once in remote timeline')
        aid=qa.invoke(a,'status')['id']
        a.js("""(async()=>{
          const {updateProfile}=await import('./state.js');
          updateProfile({name:'QA public identity',about:'Synthetic bio for peer QA',pronouns:'QA'});
          window.dispatchEvent(new Event('profile-change'));
        })()""")
        qa.eventually(lambda:(qa.contact(b,aid).get('profile') or {}).get('bio')=='Synthetic bio for peer QA',
                      'friend receives updated profile under default sharing policy')
        report['passed'].append('Profile change propagates biography to an accepted peer')
        a.js("import('./peer-settings.js').then(m=>m.showPeerSettings())")
        a.wait("!!document.querySelector('.peer-fingerprint')")
        assert a.js("document.querySelector('.peer-fingerprint').textContent.replaceAll(' ','')")==aid
        retire="""(pw=>{const box=[...document.querySelectorAll('[role=dialog]')].find(e=>e.querySelector('.peer-fingerprint'));
          const field=[...box.querySelectorAll('label')].find(k=>k.textContent.includes('İptal için yerel profil parolası')).querySelector('input');
          field.value=pw;[...box.querySelectorAll('button')].find(k=>k.textContent==='Bu kimliği kalıcı olarak iptal et').click();
        })(PW)"""
        a.js(retire.replace('PW',json.dumps(secrets.token_urlsafe(27))))
        a.wait("!![...document.querySelectorAll('[role=dialog] [role=status]')].find(n=>n.textContent.length)")
        assert not qa.invoke(a,'status')['retired']
        a.js(retire.replace('PW',json.dumps(password)))
        qa.eventually(lambda:(qa.contact(b,aid) or {}).get('state')=='retired','signed identity retirement at other peer')
        qa.eventually(lambda:qa.invoke(a,'status')['retired'],'owner sees retired identity')
        assert not qa.invoke(a,'status')['code']
        report['passed'].append('Identity dialog presents full fingerprint; permanent retirement verifies local password and reaches an existing friend')


if __name__=='__main__':
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    report={'scope':'Two separate packaged processes, test profiles, one Windows host, no screenshots','passed':[]}
    try:
        run(report);report['result']='pass'
    except Exception as error:
        report['result']='failed';report['failure']=str(error);raise
    finally:
        (Path(tempfile.gettempdir())/'turkcord-peer-frontend.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report,indent=2))
