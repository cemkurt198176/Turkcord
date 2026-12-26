"""Test durable invitation choices and personal settings using the shipping Windows UI."""
from contextlib import ExitStack
from pathlib import Path
import importlib.util
import json
import os
import secrets
import tempfile
import uuid

spec = importlib.util.spec_from_file_location('embedded', Path(__file__).with_name('Test-EmbeddedPeers.py'))
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


def selector(action, key=None):
    s = '[data-social="' + action + '"]'
    return s if key is None else s + '[data-key=' + json.dumps(key) + ']'


def click(w, action, key=None):
    query = 'document.querySelector(' + json.dumps(selector(action, key)) + ')'
    w.wait('!!' + query)
    w.js(query + '.click()')


def cancel_setup(w):
    w.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")


def rooms(w, source):
    return [r for r in qa.invoke(w, 'status')['rooms'] if r['source'] == source]


def choices(owner, source, peer):
    return [entry['state'] for row in rooms(owner, source) for entry in row['responses'] if entry['peer'] == peer]


def saved(w, rid):
    return w.js("import('./social-service.mjs').then(m=>m.getSocialService().stored().serverInfo[" + json.dumps(rid) + "]||null)")


def run(report):
    with tempfile.TemporaryDirectory(prefix='turkcord-room-choice-') as tmp, ExitStack() as stack:
        password = secrets.token_urlsafe(27)
        a = stack.enter_context(qa.opened(qa.qa.DEFAULT_EXE, Path(tmp)/'owner', 'room.owner', password))
        client = stack.enter_context(ExitStack())

        def recipient(new):
            w = client.enter_context(qa.opened(qa.qa.DEFAULT_EXE, Path(tmp)/'guest', 'room.guest', password, new))
            cancel_setup(w)
            return w

        b = recipient(True)
        cancel_setup(a)
        qa.befriend(a, b)
        aid, bid = [qa.invoke(w, 'status')['id'] for w in (a, b)]
        members = [[aid, 63], [bid, 63]]
        source = str(uuid.uuid4())
        space = dict(source=source, channel='lobby', title='QA signed space', name='Lobby', type='text', members=members)
        qa.invoke(a, 'publishRoom', space)
        rid = qa.eventually(lambda: rooms(b, source), 'space invitation')[0]['id']
        click(b, 'tab', 'pending')
        click(b, 'decline-peer-room', rid)
        qa.eventually(lambda: 'declined' in choices(a, source, bid), 'signed decline at owner')
        b.wait('!document.querySelector('+json.dumps(selector('join-peer-room',rid))+')')
        report['passed'].append('Decline from Friends → Pending removes invitation and notifies owner')

        client.close()
        b = recipient(False)
        qa.invoke(a, 'publishRoom', {**space, 'channel':'later', 'name':'Later'})
        qa.eventually(lambda: len(rooms(b,source))==2, 'second grant after restart')
        assert all(r['choice']=='declined' and not r['accepted'] for r in rooms(b,source))
        click(b,'tab','pending')
        assert not b.js('!!document.querySelector('+json.dumps(selector('join-peer-room',rid))+')')
        click(b,'tab','add')
        click(b,'discover')
        click(b,'rejoin-peer-room',rid)
        qa.eventually(lambda: 'joined' in choices(a,source,bid),'owner sees explicit rejoin')
        click(b,'open-server',rid)
        click(b,'server-menu')
        click(b,'toggle-mute')
        click(b,'server-menu')
        click(b,'privacy')
        b.js("document.querySelector('[data-form=space-privacy] input').click();document.querySelector('[data-form=space-privacy]').requestSubmit()")
        click(b,'server-menu')
        click(b,'notify')
        b.js("const f=document.querySelector('[data-form=notify]');f.elements.mode.selectedIndex=2;f.requestSubmit()")
        muted = lambda: (saved(b,rid) or {}).get('muted') and saved(b,rid).get('allowMemberDM') is False and saved(b,rid).get('notifications')=='Hiçbiri'
        assert muted()
        qa.invoke(a,'publishRoom',{**space,'name':'Updated lobby'})
        qa.eventually(lambda:any(c['name']=='Updated lobby' for c in (saved(b,rid) or {}).get('channels',[])),'renderer channel projection')
        assert muted()
        report['passed'].append('Decline survives restart and new channel; explicit rejoin grants both channels. Normal mute, privacy and notification settings survive a signed channel update')
        click(b,'server-menu')
        click(b,'leave-peer-space')
        click(b,'confirm-peer-leave',rid)
        qa.eventually(lambda:'left' in choices(a,source,bid),'owner sees leave')
        qa.eventually(lambda:saved(b,rid) is None,'space removed from rail projection')
        click(b,'tab','add')
        click(b,'discover')
        click(b,'rejoin-peer-room',rid)
        qa.eventually(muted,'personal settings restored after rejoin')
        click(b,'dismiss')
        report['passed'].append('Server menu leaves all channels, removes joined space, notifies owner and restores personal settings on explicit rejoin')

        group = {**space,'source':str(uuid.uuid4()),'type':'group','channel':'group','title':'QA group'}
        qa.invoke(a,'publishRoom',group)
        invite = qa.eventually(lambda:rooms(b,group['source']), 'group invitation')[0]
        click(b,'tab','pending')
        click(b,'join-peer-room',invite['id'])
        group_button = 'document.querySelector('+json.dumps(selector('dm',invite['local'][3:]))+')'
        b.wait('!!'+group_button)
        b.js(group_button+".dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:32,clientY:100}))")
        click(b,'leave-peer-group',invite['id'])
        click(b,'confirm-peer-leave',invite['id'])
        qa.eventually(lambda:'left' in choices(a,group['source'],bid),'group leave receipt')
        b.wait("import('./social-service.mjs').then(m=>m.getSocialService().stored().conversations.find(c=>c.embeddedRoom==="+json.dumps(invite['id'])+")?.archived)")
        report['passed'].append('Group DM context menu leaves group, archives local DM, and delivers signed notice to owner')


if __name__ == '__main__':
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    report={'scope':'Two separate packaged processes, two synthetic Windows profiles on one host. Owner publishes signed test grants through renderer IPC. All participant choices use application UI controls.','passed':[]}
    try:
        run(report)
        report['result']='pass'
    except Exception as error:
        report.update(result='failed',failure=str(error))
        raise
    finally:
        (Path(tempfile.gettempdir())/'turkcord-peer-participation.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
        print(json.dumps(report,ensure_ascii=True))
