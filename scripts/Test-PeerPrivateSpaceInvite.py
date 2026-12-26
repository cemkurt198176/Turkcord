"""Redeem a private signed space link while its owner and every history holder are offline."""
from contextlib import ExitStack
from pathlib import Path
import importlib.util
import json
import os
import secrets
import tempfile

spec=importlib.util.spec_from_file_location('space_ui',Path(__file__).with_name('Test-PeerSpaceUI.py'))
ui=importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
qa=ui.qa


def import_with_wizard(w,link):
    if not w.js("!!document.querySelector('[data-space=join]')"):
        ui.click(w,'[aria-label="Bir Sunucu Ekle"]')
    ui.click(w,'[data-space=join]')
    ui.set_and_submit(w,'.space-setup form','code',link)


def give(w,actor):
    qa.eventually(lambda:w.js("import('./embedded-peers.js').then(m=>m.peerState().contacts.some(c=>c.state==='friend'&&c.actor==="+json.dumps(actor)+"))"),'recipient in owner UI projection')
    ui.click(w,'.sh-server-head [data-social=invite]')
    w.wait("!!document.querySelector('form[data-form=share-space] option[value="+json.dumps(actor)+"]')")
    ui.set_and_submit(w,'form[data-form=share-space]','member',actor)
    try:
        ui.click(w,'[data-social=show-offline-room-invite]')
        ui.click(w,'[data-social=copy-offline-room-invite]')
    except AssertionError as error:
        details=w.js("""({dialogs:[...document.querySelectorAll('[role=dialog] h2')].map(e=>e.textContent),
            alerts:[...document.querySelectorAll('[role=alert],.sh-toast,.toast')].map(e=>e.textContent.slice(0,160))})""")
        raise AssertionError('Invite confirmation unavailable after choosing an accepted friend: '+json.dumps(details)) from error
    return qa.eventually(lambda:w.js("globalThis.qaPrivateInvite || null"),'recipient-specific copied invite')


def run(report):
    with tempfile.TemporaryDirectory(prefix='turkcord-private-invite-') as tmp,ExitStack() as clean:
        base=Path(tmp);pw=secrets.token_urlsafe(27)
        def window(ctx,label,new=True):
            return ctx.enter_context(qa.opened(qa.qa.DEFAULT_EXE,base/label,'invite.'+label,pw,new))
        owner=clean.enter_context(ExitStack());held=clean.enter_context(ExitStack())
        a=window(owner,'owner')
        # Both the intended recipient and unrelated existing friend have local identities when invited.
        parties={}
        for label in ('reader','other'):
            with ExitStack() as once:
                p=window(once,label);qa.befriend(a,p)
                parties[label]=qa.invoke(p,'status')['id']
                assert not qa.invoke(p,'rooms')
        c=window(held,'holder');qa.befriend(a,c)
        parties['holder']=qa.invoke(c,'status')['id']
        a.js("Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{globalThis.qaPrivateInvite=text}}})")
        c.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
        title='QA invitation '+secrets.token_hex(4)
        rail='[aria-label="'+title+'"]'
        ui.click(a,'[data-space=custom]');ui.click(a,'[data-space=friends-audience]')
        ui.set_and_submit(a,'.space-setup form','name',title)
        msg='Preserved by authorized holder '+secrets.token_hex(7)
        ui.set_and_submit(a,'form.sh-composer','body',msg)
        qa.eventually(lambda:ui.in_timeline(a,msg),'owner entry in starter channel')
        source=qa.eventually(lambda:next((r for r in qa.invoke(a,'rooms') if r['type']=='text'),None),'signed starter channel')
        scope=source['scope']
        mid=next(r['id'] for r in qa.journal(a,'project',source['local']) if r['text']==msg)
        actor=lambda label:qa.contact(a,parties[label])['actor']
        give(a,actor('holder'))
        ui.click(c,'[data-social=tab][data-key=pending]');ui.click(c,'[data-social=join-peer-room]')
        assert qa.eventually(lambda:qa.has(c,scope,mid),'remaining member cached signed history')['text']==msg
        a.js("document.querySelector('[data-social=copy-offline-room-invite]').closest('[role=dialog]').querySelector('[aria-label=Kapat]').click();globalThis.qaPrivateInvite=null")
        link=give(a,actor('reader'))
        assert link.startswith('turkcord://join/v1/')
        qa.eventually(lambda:any(r['scope']==scope and dict(r['members']).get(parties['reader']) is not None
                                 for r in qa.invoke(c,'rooms')),'holder knows reader is entitled')
        owner.close();held.close()
        report['passed'].append('Recipient was offline from before the space existed until after the inviter exited. Only the retained member cached the history before going offline.')
        with ExitStack() as once:
            other=window(once,'other',False)
            assert not qa.invoke(other,'rooms')
            import_with_wizard(other,link)
            other.wait("document.querySelector('.space-setup .space-error')?.textContent.length > 0")
            assert not qa.invoke(other,'rooms') and not qa.journal(other,'scopes')
            report['passed'].append('Another accepted friend pasted the same link into the wizard. The app displayed an error and admitted no room or channel history.')
        b=window(clean,'reader',False)
        assert not qa.invoke(b,'rooms')
        import_with_wizard(b,link)
        b.wait("!!document.querySelector('form.sh-composer') && !document.querySelector('.space-setup')")
        assert b.js("!!document.querySelector("+json.dumps(rail)+")")
        room=next(r for r in qa.invoke(b,'rooms') if r['scope']==scope)
        assert room['accepted'] and not qa.has(b,room['local'],mid)
        report['passed'].append('Intended reader redeemed its first space while both inviter and holder were shut down. The wizard opened its channel, and the original message was still absent.')
        c=window(clean,'holder',False)
        qa.eventually(lambda:ui.in_timeline(b,msg),'history arrives from restarted retained member',65)
        assert qa.has(b,room['local'],mid)['text']==msg
        reply='Owner-offline reply '+secrets.token_hex(7)
        ui.set_and_submit(b,'form.sh-composer','body',reply)
        qa.eventually(lambda:any(row['text']==reply for row in qa.journal(c,'project',scope)),'holder received reader reply without inviter',45)
        report['passed'].append('After only the holder restarted, the exact prior message ID and text appeared on the recipient. A reply via the composer reached the holder with the original owner still offline.')


if __name__=='__main__':
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    report={'scope':'Four isolated Windows app profiles on one physical computer, app relay disabled, private clipboard sink and owner process stopped for redemption and catch-up.','passed':[]}
    try:
        run(report);report['result']='pass'
    except Exception as exc:
        report['result']='failed';report['failure']=str(exc);raise
    finally:
        (Path(tempfile.gettempdir())/'turkcord-peer-private-space-invite.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report,indent=2))
