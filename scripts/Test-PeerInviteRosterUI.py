"""Exercise friend/space invitation cards and voice-channel presence through the packaged UI."""
import argparse
from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('spaces', HERE / 'Test-PeerSpaceUI.py')
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
qa = ui.qa


def visible(window, selector):
    return window.js('Boolean(document.querySelector(' + json.dumps(selector) + '))')


def check(report, label, predicate, timeout=20):
    try:
        value = qa.eventually(predicate, label, timeout)
    except AssertionError:
        report['missing'].append(label)
        print('MISSING ' + label, flush=True)
        return False
    report['passed'].append(label)
    print('PASS ' + label, flush=True)
    return value


def room(window, name):
    return next((row for row in qa.invoke(window, 'rooms') if row['name'] == name), None)


def roster(window, actor, scope=None):
    selector = '.sh-call-member[data-key="' + actor + '"]'
    if scope:
        selector += '[data-call-scope="' + scope + '"]'
    return window.js('''(sel=>[...document.querySelectorAll(sel)].map(b=>({
      connected:b.dataset.callConnected??null,muted:b.dataset.callMuted??null,deaf:b.dataset.callDeaf??null,
      camera:b.dataset.callCamera??null,screen:b.dataset.callScreen??null,
      labeled:Boolean(b.textContent.trim()),avatar:Boolean(b.querySelector('img,.sh-avatar,.avatar,svg'))
    })))(SEL)'''.replace('SEL', json.dumps(selector)))


def connected(window):
    return window.js("qaLinks.filter(p=>p.connectionState==='connected').length") == 1


def media_track(window, lane):
    return window.js('''(async index=>{
      const pc=qaLinks.find(p=>p.connectionState==='connected');if(!pc)return null;
      const receiver=pc.getTransceivers()[index]?.receiver;if(!receiver)return null;
      const stats=[...(await receiver.getStats()).values()].find(row=>row.type==='inbound-rtp'&&row.packetsReceived);
      if(!stats||(index&&!(stats.framesDecoded>2)))return null;
      return {packets:stats.packetsReceived,lost:stats.packetsLost??0,frames:stats.framesDecoded??null,
        width:stats.frameWidth??null,height:stats.frameHeight??null};
    })(INDEX)'''.replace('INDEX', str(lane)))


def submit_fields(window, selector, fields):
    window.wait('!!document.querySelector(' + json.dumps(selector) + ')')
    window.js('''(([selector,fields])=>{
      const form=document.querySelector(selector);for(const [name,value] of Object.entries(fields)){
        const field=form.elements.namedItem(name);field.value=value;
        field.dispatchEvent(new Event('input',{bubbles:true}));
      }form.requestSubmit();return true;
    })(ARGS)'''.replace('ARGS', json.dumps([selector, fields])))


def unpublish(window, code, report, label):
    def missing():
        try:
            request=Request('https://turkcord-coordination.turkcord.workers.dev/v1/friend/'+code.replace('-','')[2:],headers={'User-Agent':'Turkcord QA'})
            with urlopen(request, timeout=3):
                return False
        except HTTPError as error:
            return error.code == 404
        except URLError:
            return False
    try:
        prefs = qa.invoke(window,'preferences')
        qa.invoke(window,'configure',{**prefs,'publicDirectory':False})
        qa.eventually(missing,'synthetic directory record removed',18)
        report.setdefault('directoryCleanup',{})[label]=True
    except Exception:
        report.setdefault('directoryCleanup',{})[label]=False
        report['missing'].append('Synthetic directory record was not confirmed removed: '+label)


def run(exe, report, baseline, username_mode):
    absence = 4 if baseline else 25
    with tempfile.TemporaryDirectory(prefix='turkcord-invite-roster-') as tmp, ExitStack() as stack:
        password = secrets.token_urlsafe(27)
        tag=secrets.token_hex(5)
        users=('qainvite'+tag+'a','qainvite'+tag+'b') if username_mode else ('qa.invite.owner','qa.invite.guest')
        a, b = [stack.enter_context(qa.opened(exe, Path(tmp) / user, user, password))
                for user in users]
        for w in (a, b):
            w.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
            w.wait('!!document.querySelector("form.sh-request")')
            w.js("import('./calls.js').then(m=>{if(m.floatingViewer?.enabled())m.floatingViewer.toggleEnabled()})")
            w.js('''globalThis.qaLinks=[];const Native=RTCPeerConnection;
                globalThis.RTCPeerConnection=class extends Native {constructor(...args){super(...args);qaLinks.push(this)}};true''')
        aid, bid = [qa.invoke(w, 'status')['id'] for w in (a, b)]
        codes=[]
        if username_mode:
            for label,w in zip(('owner','guest'),(a,b)):
                code=qa.eventually(lambda: (v if re.fullmatch(r'TC-[0-9A-HJKMNP-TV-Z]{6}-[0-9A-HJKMNP-TV-Z]{6}',v:=qa.invoke(w,'status')['code']) else None),
                                   'published synthetic short friend code',40)
                codes.append(code)
                stack.callback(unpublish,w,code,report,label)
            ui.click(a,'[data-social=tab][data-key=add]')
            ui.click(a,'button.sh-friends-home[data-social=friends]')
            check(report,'Top Friends heading returns to the Online list.',
                  lambda: visible(a,'.sh-tab.active[data-key=online]'),absence)
            ui.click(a,'[data-social=tab][data-key=add]')
            check(report,'Add Friend submit control is labeled as a friend request action.',
                  lambda:a.js("document.querySelector('.sh-request .sh-primary')?.textContent.trim()==='Arkadaşlık İsteği Gönder'"),absence)
        submit_fields(a, 'form.sh-request', {'username': users[1] if username_mode else qa.invoke(b, 'status')['code']})
        qa.eventually(lambda: (qa.contact(b, aid) or {}).get('state') == 'incoming', 'signed incoming friend request')
        report['passed'].append('Actual Add Friend form sends a signed request to a second independent profile.')
        card = '[data-friend-request] [data-social=accept]'
        if username_mode:
            check(report,'Exact unique username sends the request and opens the sender’s pending DM automatically.',
                  lambda: visible(a,'[data-friend-request] [data-social=remove-relation]') and not visible(a,'form.sh-request'),absence)
        if check(report, 'Outgoing request appears in the sender’s direct-message list.',
                 lambda: visible(a, 'button.sh-dm'), absence):
            ui.click(a, 'button.sh-dm')
            check(report, 'Outgoing card offers cancel without enabling an unauthenticated message composer.',
                  lambda: visible(a, '[data-friend-request] [data-social=remove-relation]') and not visible(a, 'form.sh-composer'), absence)
        pending_dm = check(report, 'Incoming request appears as a clickable direct-message entry.',
                           lambda: visible(b, 'button.sh-dm'), absence)
        if pending_dm:
            ui.click(b, 'button.sh-dm')
        friend_card = pending_dm and check(report, 'Incoming DM has actionable friend-request card.',
                                           lambda: visible(b, card), absence)
        if friend_card:
            check(report, 'Incoming friend request exposes an accept action without displaying an invitation code.',
                  lambda: b.js("!/(?:tc:\\/\\/|turkcord:friend:|TC-[A-Z0-9]{6}-)/i.test(document.querySelector('[data-friend-request]').textContent)"), absence)
            check(report, 'Pending incoming friend request does not yet expose a chat composer.',
                  lambda: not visible(b, 'form.sh-composer'), absence)
            ui.click(b, card)
        else:
            ui.click(b, '[data-social=tab][data-key=pending]')
            ui.click(b, '[data-social=accept]')
        for w, remote in ((a, bid), (b, aid)):
            qa.eventually(lambda: (qa.contact(w, remote) or {}).get('state') == 'friend', 'bilateral friendship after UI acceptance')
            ui.click(w, 'button.sh-dm')
            w.wait('!!document.querySelector("form.sh-composer textarea")')
        report['passed'].append('One acceptance enables the direct-message composer for both users.')
        if friend_card:
            check(report, 'Accepted request remains represented in the DM and no longer offers an accept action.',
                  lambda: visible(b, '[data-friend-request]') and not visible(b, card), absence)
        a_actor = qa.contact(b, aid)['actor']
        b_actor = qa.contact(a, bid)['actor']
        message = 'QA DM ' + secrets.token_hex(6)
        ui.set_and_submit(a, 'form.sh-composer', 'body', message)
        qa.eventually(lambda: ui.in_timeline(b, message), 'actual direct-message replication')
        report['passed'].append('A message written in the direct-message composer arrives in the recipient’s timeline.')

        space_name = 'QA room ' + secrets.token_hex(5)
        voice_name = 'QA voice ' + secrets.token_hex(3)
        rail = '[aria-label="' + space_name + '"]'
        ui.click(a, '[aria-label="Bir Sunucu Ekle"]')
        ui.click(a, '[data-space=custom]')
        ui.click(a, '[data-space=friends-audience]')
        ui.set_and_submit(a, '.space-setup form', 'name', space_name)
        qa.eventually(lambda: visible(a, rail), 'space creation in rail')
        ui.click(a, '.sh-channel-heading[data-category=voice] [data-social=new-channel]')
        submit_fields(a, 'form[data-form=channel]', {'name': voice_name, 'type': 'voice'})
        voice_a = qa.eventually(lambda: room(a, voice_name), 'signed voice channel created from form')
        assert voice_a['type'] == 'voice'
        report['passed'].append('Owner creates a new space and a voice channel through normal setup and channel forms.')
        ui.click(a, '.sh-server-head [data-social=invite]')
        ui.invite_friend(a, b_actor)
        voice_b = qa.eventually(lambda: room(b, voice_name), 'peer receives signed space grant with voice channel')
        assert not voice_b['accepted']
        a.wait("!!document.querySelector('.tc-invite-link [data-social=copy-room-invite]')")
        ui.click(a, '.tc-invite-link [aria-label=Kapat]')
        ui.click(a, '.sh-server-head [data-social=invite]')
        check(report, 'A pending invitation immediately removes its recipient from the picker.',
              lambda: visible(a, '.tc-invite-picker .tc-invite-empty:not([hidden])')
              and not visible(a, '.tc-invite-picker [data-invite-member]'), absence)
        ui.click(a, '.tc-invite-picker [aria-label=Kapat]')
        space_card = '[data-space-invite] [data-social=join-space-invite]'
        received_card = check(report, 'Recipient sees a clickable space invitation in their existing DM.',
                              lambda: visible(b, space_card), absence)
        if received_card:
            if username_mode:
                check(report,'Space invitation card uses a Join button and contains no raw invite text.',
                      lambda:b.js(r"(()=>{const card=document.querySelector('[data-space-invite]'),button=card?.querySelector('[data-social=join-space-invite]');return button?.textContent.trim()==='Katıl'&&!card.querySelector('code')&&!/tc:\/\/s\/|TS-[A-Z0-9]/.test(card.textContent)})()"),absence)
            ui.click(b, space_card)
        else:
            ui.click(b, '[data-social=friends]')
            ui.click(b, '[data-social=tab][data-key=pending]')
            ui.click(b, '[data-social=join-peer-room]')
        qa.eventually(lambda: room(b, voice_name)['accepted'], 'voice membership accepted in guest')
        qa.eventually(lambda: visible(b, rail), 'accepted space appears in guest server rail')
        report['passed'].append('Guest explicitly accepts authenticated space access; the signed voice channel is visible.')
        if received_card:
            ui.click(b, '[aria-label="Direkt Mesajlar"]')
            ui.click(b, 'button.sh-dm')
            check(report, 'After joining, the original invitation in the DM opens the joined space.',
                  lambda: visible(b, '[data-space-invite] [data-social=open-server]'), absence)
        if username_mode:
            # Use two real short codes, as users do when pasting one into ordinary DM text.
            invite=qa.invoke(a,'roomInvite',{'id':voice_a['id'],'recipient':bid,'page':0})
            short_room=invite.get('shortLink')
            assert isinstance(short_room,str) and re.fullmatch(r'TS-[0-9A-HJKMNP-TV-Z]{6}-[0-9A-HJKMNP-TV-Z]{6}',short_room)
            a.js("document.querySelector('[role=dialog] [aria-label=Kapat]')?.click()")
            ui.click(a,'[aria-label="Direkt Mesajlar"]');ui.click(a,'button.sh-dm')
            ui.set_and_submit(a,'form.sh-composer','body','QA invite actions '+codes[0]+' '+short_room)
            check(report,'Pasted TC and TS codes are represented as labeled friend and space action buttons without raw text.',
                  lambda:b.js('''(([friend,room])=>{const message=[...document.querySelectorAll('.sh-timeline .sh-message')].find(x=>x.textContent.includes('QA invite actions'));
                    if(!message)return false;const controls=[...message.querySelectorAll('.sh-inline-invite[data-social=compact-peer-link]')];
                    return controls.some(b=>b.textContent.trim()==='Arkadaş Ekle')&&controls.some(b=>b.textContent.trim()==='Sunucuya Katıl')&&!message.textContent.includes(friend)&&!message.textContent.includes(room);
                  })(ARGS)'''.replace('ARGS',json.dumps([codes[0],short_room]))),absence)
            for title,code in (('Arkadaş Ekle',codes[0]),('Sunucuya Katıl',short_room)):
                b.js('''(label=>[...document.querySelectorAll('.sh-inline-invite[data-social=compact-peer-link]')].find(b=>b.textContent.trim()===label).click())(LABEL)'''.replace('LABEL',json.dumps(title)))
                check(report, title+' opens an actionable confirmation without exposing the code.',
                      lambda:b.js('''(code=>{const dialog=document.querySelector('[role=dialog]');return !!dialog?.querySelector('[data-social=confirm-peer-link]')&&!dialog.textContent.includes(code)})(CODE)'''.replace('CODE',json.dumps(code))),absence)
                b.js("document.querySelector('[role=dialog] [data-social=dismiss], [role=dialog] [aria-label=Kapat]')?.click()")
            # This mode is a focused regression of the new navigation and cards.
            # Voice/media behavior was already verified by the earlier packaged run.
            return
        a.js("document.querySelector('[role=dialog] [aria-label=Kapat]')?.click()")
        ui.click(a, rail)
        ui.click(b, rail)
        # A joins while B only observes the channel list. No media connection with B exists.
        def voice_click(w, row):
            ui.click(w, '.sh-channel[data-key="' + row['channel'] + '"]')
        voice_click(a, voice_a)
        qa.eventually(lambda: a.js("import('./calls.js').then(m=>m.call.active)"), 'owner call active')
        owner_roster = lambda: roster(a, b_actor, voice_a['local'])
        guest_roster = lambda: roster(b, a_actor, voice_b['local'])
        check(report, 'A passive room member sees the remote voice participant before joining or any WebRTC session.',
              lambda: any(row['labeled'] and row['avatar'] for row in guest_roster()) and not connected(b), absence)
        voice_click(b, voice_b)
        qa.eventually(lambda: connected(a) and connected(b), 'both actual voice-channel controls establish an authenticated call', 45)
        report['passed'].append('Actual voice-channel buttons connect both independent profiles over WebRTC.')
        check(report, 'Both sidebars include the other voice participant while no camera or screen is shared.',
              lambda: all(any(row['labeled'] and row['avatar'] and row['connected']=='true' and row['camera']=='false' and row['screen']=='false' for row in rows) for rows in (owner_roster(), guest_roster())), absence)
        report['rosterInitially'] = {'owner': owner_roster(), 'guest': guest_roster()}

        # Check the same live peer objects and monotonically increasing audio
        # counters. A visually seamless reconnect must still fail this check.
        for w in (a, b):
            w.js("globalThis.originalLink=qaLinks.find(pc=>pc.connectionState==='connected');true")
        before = [qa.eventually(lambda:media_track(w,0), 'first audio packets')['packets'] for w in (a,b)]
        c = stack.enter_context(qa.opened(exe, Path(tmp)/'third', 'qa.invite.third', password))
        ui.click(c,'[data-space=defer]')
        qa.befriend(a,c)
        third = qa.invoke(c,'status')['id']
        actor = qa.contact(a,third)['actor']
        a.wait("import('./embedded-peers.js').then(m=>m.peerState().contacts.filter(x=>x.state==='friend').length===2)")
        ui.click(a, '.sh-server-head [data-social=invite]')
        a.wait("!!document.querySelector('.tc-invite-picker input[type=search]')")
        assert a.js("""[...document.querySelectorAll('.tc-invite-picker [data-invite-member]')]
                    .map(b => b.dataset.inviteMember)""") == [actor]
        report['passed'].append('The searchable picker excludes the joined guest and offers only the new friend.')
        ui.invite_friend(a, actor)
        qa.eventually(lambda:room(c,voice_name), 'third person receives room invitation')
        ui.click(c, '[data-social=tab][data-key=pending]')
        ui.click(c, '[data-social=join-peer-room]')
        qa.eventually(lambda:room(c,voice_name)['accepted'], 'third person joins the space')
        qa.eventually(lambda: third in dict(room(b,voice_name)['members']), 'peer receives new signed policy')
        for w, count in zip((a,b),before):
            qa.eventually(lambda:(media_track(w,0) or {}).get('packets',0)>count, 'audio continues')
            assert w.js("originalLink.connectionState==='connected' && qaLinks.filter(pc=>pc.connectionState==='connected').length===1")
        report['passed'].append('An active voice connection survives a new friendship, space invitation and acceptance.')
        a.js("document.querySelector('[role=dialog] [aria-label=Kapat]')?.click()")
        ui.click(a, rail)
        voice_click(a,voice_a)

        ui.click(b, '#userdock [aria-label="Sustur"]')
        qa.eventually(lambda: b.js("import('./calls.js').then(m=>m.call.muted)"), 'own mute toggles from dock')
        check(report, 'Guest microphone mute appears on the owner’s voice roster.',
              lambda: any(row['muted'] == 'true' for row in owner_roster()), absence)
        ui.click(b, '#userdock [aria-label="Sağırlaştır"]')
        qa.eventually(lambda: b.js("import('./calls.js').then(m=>m.call.deaf)"), 'own deafen toggles from dock')
        check(report, 'Guest deafen state appears on the owner’s voice roster.',
              lambda: any(row['deaf'] == 'true' for row in owner_roster()), absence)
        ui.click(b, '#userdock [aria-label="Sağırlığı kaldır"]')
        ui.click(b, '#userdock [aria-label="Susturmayı kaldır"]')
        qa.eventually(lambda: media_track(a, 0), 'owner receives real synthetic microphone packets')
        report['passed'].append('Actual mute/deafen controls restore microphone media.')

        ui.click(b, '.call-dock [aria-label="Kamera"]')
        # Fake Chromium device only. If camera preview is configured, accept it.
        def camera_received():
            b.js("[...document.querySelectorAll('[role=dialog] button')].find(x=>x.textContent.trim()==='Kamerayı aç')?.click()")
            return media_track(a, 1)
        report['camera'] = qa.eventually(camera_received, 'owner decodes real synthetic camera frames', 35)
        check(report, 'Guest camera state appears on the voice roster while camera frames decode.',
              lambda: any(row['camera']=='true' for row in owner_roster()), absence)
        # Supply a generated screen track in the same live peer session. No desktop capture.
        b.js('''(async()=>{
          const {call}=await import('./calls.js'),{localCall}=await import('./peer-runtime.js');
          const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
          const ctx=canvas.getContext('2d');let n=0;
          const paint=()=>{ctx.fillStyle='#192330';ctx.fillRect(0,0,640,360);ctx.fillStyle='#ca5555';ctx.fillRect(n++%50*10,120,110,110)};
          paint();const timer=setInterval(paint,67),stream=canvas.captureStream(15);call.shared=stream;
          globalThis.qaScreen={timer,stream};
          localCall(SCOPE,{voice:call.mic?.stream.getAudioTracks()[0],camera:call.camera?.getVideoTracks()[0],screen:stream.getVideoTracks()[0]});
          window.dispatchEvent(new Event('call-change'));return true;
        })()'''.replace('SCOPE', json.dumps(voice_b['local'])))
        watch = '.call-tile[data-feed$=":screen"] .stream-watch'
        a.wait("!!document.querySelector(" + json.dumps(watch) + ")")
        time.sleep(1)
        assert not media_track(a, 2), 'screen frames were delivered before this viewer opted in'
        assert media_track(a, 1) and media_track(a, 0), 'camera and voice should remain connected'
        ui.click(a, watch)
        report['screen'] = qa.eventually(lambda: media_track(a, 2), 'owner decodes independent generated shared screen frames', 35)
        first = report['screen']['frames']
        time.sleep(2)
        assert media_track(a, 2)['frames'] > first
        report['passed'].append('Camera and synthetic shared-screen tracks both decode and screen frames advance.')
        check(report, 'Guest screen-sharing state appears on the voice roster while shared frames decode.',
              lambda: any(row['screen']=='true' for row in owner_roster()), absence)
        b.js('clearInterval(qaScreen.timer)')
        ui.click(b, '.call-dock [aria-label="Bağlantıyı Kes"]')
        qa.eventually(lambda: not connected(a) and not connected(b), 'voice connection closes on leave', 35)
        check(report, 'Leaving removes the guest from the owner’s roster and preserves the owner’s passive listing on the guest.',
              lambda: not owner_roster() and guest_roster(), absence)
        voice_click(b, voice_b)
        qa.eventually(lambda: connected(a) and connected(b), 'voice reconnect through actual sidebar channel control', 45)
        check(report, 'Rejoining restores the remote participant exactly once in each voice sidebar.',
              lambda: len(owner_roster()) == 1 and len(guest_roster()) == 1, absence)
        report['passed'].append('Leave and rejoin create a new authenticated media connection.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.qa.DEFAULT_EXE)
    parser.add_argument('--output', type=Path, default=Path(tempfile.gettempdir())/'turkcord-peer-invite-roster-ui.json')
    parser.add_argument('--baseline', action='store_true', help='Record known missing controls, then exercise alternative Pending workflow.')
    parser.add_argument('--username', action='store_true', help='Use unique synthetic public-directory usernames and verify automatic exact-name friend requests.')
    opts = parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    if opts.username:
        os.environ['TURKCORD_TEST_COORDINATION_URL']='https://turkcord-coordination.turkcord.workers.dev'
    report = {'scope': 'Disposable packaged profiles on one Windows PC; background test windows, fake camera and microphone, generated screen, no screenshots.',
              'baselineProbe': opts.baseline, 'usernameDirectory':opts.username, 'passed': [], 'missing': []}
    try:
        run(opts.exe.resolve(), report, opts.baseline, opts.username)
        report['result'] = 'incomplete' if report['missing'] else 'pass'
    except Exception as error:
        report['result'] = 'failed'
        report['failure'] = str(error)
    finally:
        opts.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    raise SystemExit(0 if report['result'] == 'pass' or opts.baseline and report['result'] == 'incomplete' else 1)
