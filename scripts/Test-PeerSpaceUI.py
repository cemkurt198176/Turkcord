"""Verify the first server composer message predates any invitation and can be shared later."""
from pathlib import Path
import importlib.util
import json
import os
import secrets
import subprocess
import tempfile

spec = importlib.util.spec_from_file_location('frontend', Path(__file__).with_name('Test-PeerFrontend.py'))
frontend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(frontend)
qa, click = frontend.qa, frontend.click


def set_and_submit(w, selector, name, value):
    w.wait('!!document.querySelector('+json.dumps(selector)+')')
    w.js("""(([sel,name,text])=>{
        const f=document.querySelector(sel),el=f.elements.namedItem(name);
        el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));f.requestSubmit();
    })(ARGS)""".replace('ARGS', json.dumps([selector,name,value])))


def invite_friend(w, actor):
    click(w, '.tc-invite-picker button[data-invite-member=' + json.dumps(actor) + ']')


def in_timeline(w, text):
    return w.js("document.querySelector('.sh-timeline')?.textContent.includes("+json.dumps(text)+")")


def legacy_fixture(exe, directory, account, local_scope, text):
    # This is the archived offline journal implementation, acting on the closed QA profile.
    database = directory/'history'/account['id']/'messages.sqlite'
    assert database.is_file() and database.resolve().is_relative_to(directory.resolve())
    script = """const {HistoryStore}=require(process.argv[1]);
    const journal=new HistoryStore(process.argv[2],process.argv[3]);
    try {console.log(journal.write(process.argv[4],'create',null,{text:process.argv[5]}));}
    finally {journal.close();}"""
    result = subprocess.run([str(exe),'-e',script,str(exe.parent/'resources/app/sync-store.cjs'),
                             str(database),account['peerId'],local_scope,text],
                            env={**os.environ,'ELECTRON_RUN_AS_NODE':'1'},capture_output=True,check=True,
                            timeout=20,text=True,creationflags=subprocess.CREATE_NO_WINDOW)
    return result.stdout.strip()


def run(report):
    exe=qa.qa.DEFAULT_EXE
    with tempfile.TemporaryDirectory(prefix='turkcord-preinvite-ui-') as tmp:
        base=Path(tmp); owner=base/'owner'; guest=base/'guest'
        password=secrets.token_urlsafe(27)
        title='QA preinvite '+secrets.token_hex(4)
        rail='[aria-label="'+title+'"]'
        first='First composer message '+secrets.token_hex(8)
        prior='Existing local private history '+secrets.token_hex(8)
        with qa.opened(exe,owner,'space.writer',password) as a:
            empty=qa.invoke(a,'status')
            assert not empty['contacts'] and not empty['rooms']
            click(a,'[data-space=custom]');click(a,'[data-space=friends-audience]')
            set_and_submit(a,'.space-setup form','name',title)
            # Send immediately through the first active composer, without polling room creation first.
            set_and_submit(a,'form.sh-composer','body',first)
            qa.eventually(lambda: in_timeline(a,first),'initial owner composer timeline')
            published=qa.eventually(lambda: next((r for r in qa.invoke(a,'rooms') if r['type']=='text'),None),
                                    'signed policy for first text channel')
            state=qa.invoke(a,'status')
            assert not state['contacts'] and all(len(r['members'])==1 and r['members'][0][0]==empty['id'] for r in state['rooms'])
            local,scope=published['local'],published['scope']
            rows=qa.journal(a,'project',local)
            row=next(r for r in rows if r['text']==first)
            mid=row['id']; origin=mid.split(':')[1]
            event=next(e for e in qa.journal(a,'batch',scope,origin,0) if e['target']==mid)
            assert event['actor']==state['actor'] and event['payload']['text']==first and event['signature']
            account=a.js('desktop.accountStart()')
            report['passed'].append('Fresh owner created a space through the wizard and immediately sent through the starter-channel composer before any friend, invitation or second profile existed. The event used the network identity.')
        lid=legacy_fixture(exe,owner,account,local,prior)
        with qa.opened(exe,owner,'space.writer',password,new=False) as a, qa.opened(exe,guest,'space.reader',password) as b:
            b.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
            click(a,rail)
            qa.eventually(lambda:in_timeline(a,first) and in_timeline(a,prior),'owner sees older private and current signed messages after restart')
            assert qa.has(a,local,lid)['text']==prior and qa.has(a,local,mid)['text']==first
            qa.befriend(a,b)
            qa.eventually(lambda:a.js("import('./embedded-peers.js').then(m=>m.peerState().contacts.some(c=>c.state==='friend'))"),'accepted friend in owner UI')
            click(a,'.sh-server-head [data-social=invite]')
            guest_id=qa.invoke(b,'status')['id']
            actor=qa.contact(a,guest_id)['actor']
            invite_friend(a, actor)
            click(b,'[data-social=tab][data-key=pending]')
            click(b,'[data-social=join-peer-room]')
            click(b,rail)
            qa.eventually(lambda:in_timeline(b,first),'previously sent text appears in guest timeline after accepting invitation')
            assert not in_timeline(b,prior)
            r=next(r for r in qa.invoke(b,'rooms') if r['scope']==scope)
            assert qa.has(b,r['local'],mid)['author']==event['actor']
            assert next(e for e in qa.journal(b,'batch',scope,origin,0) if e['target']==mid)==event
            assert not qa.has(b,r['local'],lid)
            report['passed'].append('After owner restart and first invitation the guest accepted through Pending, opened the channel and saw the original signed event unchanged. Existing private history for that channel stayed readable only on the owner.')
            click(b,'.sh-server-name');click(b,'[data-social=leave-peer-space]');click(b,'[data-social=confirm-peer-leave]')
            qa.eventually(lambda:any(x['peer']==guest_id and x['state']=='left' for room in qa.invoke(a,'rooms') for x in room['responses']),
                          'owner sees confirmed leave')
            post='Written after guest left '+secrets.token_hex(6)
            set_and_submit(a,'form.sh-composer','body',post)
            qa.eventually(lambda:in_timeline(a,post),'author sees post-leave message')
            post_id=next(x['id'] for x in qa.journal(a,'project',local) if x['text']==post)
            # Use an independently delivered DM as a synchronization barrier after the channel write.
            dm_scope=qa.contact(a,guest_id)['scope']
            barrier=qa.send(a,dm_scope,'leave synchronization barrier')
            qa.eventually(lambda:qa.has(b,dm_scope,barrier),'independent DM arrived after channel write')
            qa.invoke(a,'sync');qa.invoke(b,'sync')
            assert not qa.has(b,r['local'],post_id)
        with qa.opened(exe,guest,'space.reader',password,new=False) as b:
            room=next(x for x in qa.invoke(b,'rooms') if x['scope']==scope)
            assert not room['accepted'] and room['choice']=='left'
            assert not b.js("!!document.querySelector("+json.dumps(rail)+")")
            assert not qa.has(b,room['local'],post_id) and not qa.has(b,room['local'],lid)
            report['passed'].append('Guest left through the server menu. Owner received the signed departure, a subsequent DM arrived, later channel content stayed absent, and the guest still showed the left state after restart.')


if __name__=='__main__':
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    report={'scope':'Two separate packaged Windows profiles on one physical computer, off-screen, no remote infrastructure. A legacy journal fixture was seeded only into a closed temporary profile.','passed':[]}
    try:
        run(report);report['result']='pass'
    except Exception as exc:
        report['result']='failed';report['failure']=str(exc);raise
    finally:
        (Path(tempfile.gettempdir())/'turkcord-peer-space-ui.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report,indent=2))
