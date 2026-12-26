"""A Stage participant with a signed, listen-only grant receives Opus without opening a microphone."""
from contextlib import ExitStack
from pathlib import Path
import importlib.util
import json
import os
import secrets
import tempfile
import time

spec=importlib.util.spec_from_file_location('space_ui',Path(__file__).with_name('Test-PeerSpaceUI.py'))
ui=importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
qa=ui.qa


def stats(w):
    return w.js("""(async()=>{
      const pc=qaLinks.find(p=>p.connectionState==='connected');
      if(!pc)return null;
      const t=pc.getTransceivers()[0], rows=await pc.getStats();
      const audio=[...rows.values()].filter(r=>r.kind==='audio');
      const packets=(type,key)=>audio.filter(r=>r.type===type).reduce((n,r)=>n+(r[key]||0),0);
      const incoming=audio.find(r=>r.type==='inbound-rtp'&&r.packetsReceived>0);
      const {call}=await import('./calls.js');
      return {direction:t.currentDirection,mic:!!call.mic,stage:!!call.info?.stage,speaker:!!call.stageSpeaker,
        publishedVoice:t.sender.track?.kind||null,received:packets('inbound-rtp','packetsReceived'),
        sent:packets('outbound-rtp','packetsSent'),codec:rows.get(incoming?.codecId)?.mimeType||null,
        receivedSamples:incoming?.totalSamplesReceived||0,concealedSamples:incoming?.concealedSamples||0,
        acquiredMicrophone:qaMicRequests};
    })()""")


def run(report):
    with tempfile.TemporaryDirectory(prefix='turkcord-stage-audience-') as tmp,ExitStack() as stack:
        pw=secrets.token_urlsafe(27)
        a,b=[stack.enter_context(qa.opened(qa.qa.DEFAULT_EXE,Path(tmp)/name,name,pw)) for name in ('stage.owner','stage.listener')]
        b.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
        title='QA signed stage '+secrets.token_hex(4)
        ui.click(a,'[data-space=custom]');ui.click(a,'[data-space=friends-audience]')
        ui.set_and_submit(a,'.space-setup form','name',title)
        first=qa.eventually(lambda:next(iter(qa.invoke(a,'rooms')),None),'creation of signed space')
        source=first['source']
        qa.befriend(a,b);bid=qa.invoke(b,'status')['id']
        actor=qa.contact(a,bid)['actor']
        qa.eventually(lambda:a.js("import('./embedded-peers.js').then(m=>m.peerState().contacts.some(c=>c.state==='friend'))"),'accepted friend in space UI')
        # Use the normal owner policy producer so the guest receives the actual signed representation.
        stage=a.js("""(async([source,actor])=>{
          const {getSocialService}=await import('./social-service.mjs');
          const {publishSpace}=await import('./embedded-peers.js');
          const s=getSocialService();
          s.change(v=>{v.serverInfo[source].everyone={view:true,connect:true,speak:false,stream:false,send:false,react:false};});
          const id=s.channel(source,'QA stage','stage');
          await publishSpace(source,[actor]);return id;
        })(PARAMS)""".replace('PARAMS',json.dumps([source,actor])))
        guest=qa.eventually(lambda:next((r for r in qa.invoke(b,'rooms') if r['type']=='stage'),None),'signed Stage invitation')
        assert dict(guest['members'])[bid]==64
        ui.click(b,'[data-social=tab][data-key=pending]');ui.click(b,'[data-social=join-peer-room]')
        ui.click(b,'[aria-label="'+title+'"]')
        perms=b.js("""(async([room,channel])=>{
          const {serverCan}=await import('./server-policy.js'),{getSocialService}=await import('./social-service.mjs');
          const space=getSocialService().read().serverInfo[room];
          return Object.fromEntries(['connect','speak','stream','manageChannels'].map(k=>[k,serverCan(space,'me',k,channel)]));
        })(PARAMS)""".replace('PARAMS',json.dumps([guest['id'],stage])))
        assert perms=={'connect':True,'speak':False,'stream':False,'manageChannels':False}
        report['signedAudienceBits']=64
        report['receiverProjectedPermissions']=perms
        for w in (a,b):
            w.js("""globalThis.qaLinks=[];globalThis.qaMicRequests=0;
             const Native=RTCPeerConnection;
             globalThis.RTCPeerConnection=class extends Native {constructor(...args){super(...args);qaLinks.push(this)}};
             const devices=navigator.mediaDevices, get=devices.getUserMedia.bind(devices);
             devices.getUserMedia=(options)=>{if(options.audio)qaMicRequests++;return get(options);};true""")
        selector='[data-social=channel][data-key="'+stage+'"]'
        for w in (a,b):ui.click(w,selector)
        first=qa.eventually(lambda:next((s for s in [stats(b)] if s and s['received']>0),None),'audience Opus packets',45)
        time.sleep(1.5)
        viewer=stats(b);speaker=stats(a)
        assert viewer['stage'] and speaker['stage'] and not viewer['speaker'] and speaker['speaker']
        assert viewer['direction']=='recvonly' and speaker['direction']=='sendonly'
        assert viewer['codec']=='audio/opus' and viewer['received']>first['received'] and speaker['sent']>0
        assert viewer['receivedSamples']>first['receivedSamples'] and viewer['receivedSamples']>viewer['concealedSamples']
        assert viewer['sent']==0 and not viewer['mic'] and viewer['publishedVoice'] is None and viewer['acquiredMicrophone']==0
        assert speaker['mic'] and speaker['publishedVoice']=='audio' and speaker['received']==0
        report['listener']=viewer;report['speaker']=speaker
        report['passed'].append('Owner and audience joined through Stage channel controls. Only the owner opened a synthetic microphone and published voice. The listen-only device negotiated recvonly, decoded Opus packets, sent zero audio packets, and never requested its microphone.')
        # A Stage invite may only activate speech after the signed owner grant
        # independently allows it. The original listen-only test above stays
        # valid, including the absence of a microphone request.
        eligible=lambda:a.js("import('./peer-runtime.js').then(m=>m.canInviteStageSpeaker("+json.dumps(actor)+"))")
        assert not eligible()
        a.js("""(async source=>{
          const {getSocialService}=await import('./social-service.mjs');
          const {publishSpace}=await import('./embedded-peers.js');
          getSocialService().change(s=>{s.serverInfo[source].everyone.speak=true;});
          await publishSpace(source);
        })(PARAMS)""".replace('PARAMS',json.dumps(source)))
        qa.eventually(lambda:next((r for r in qa.invoke(b,'rooms') if r['type']=='stage' and dict(r['members']).get(bid,0)&16),None),
                      'guest receives signed new speaker grant',30)
        qa.eventually(eligible,'owner can now invite the listener to speak',45)
        assert b.js("import('./calls.js').then(m=>!m.call.stageSpeaker&&!m.call.mic)")
        remote="""[...document.querySelectorAll('.stage-person')].find(b=>!b.textContent.includes('(sen)'))"""
        # The signed room revision can temporarily renegotiate media and remove the
        # old tile. Wait for the actual new visible stage participant before clicking.
        qa.eventually(lambda:a.js("Boolean("+remote+")") and eligible(),'guest stage participant is rendered and eligible',30)
        clicked=a.js("(()=>{const target="+remote+";if(!target)return false;target.click();return true;})()")
        assert clicked,'No rendered stage participant was clicked'
        invite="""[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Konuşmaya Davet Et')"""
        report['stageInviteProbe']={'eligible':eligible(),'participants':a.js("[...document.querySelectorAll('.stage-person')].map(e=>e.textContent)"),
              'dialog':a.js("[...document.querySelectorAll('[role=dialog] button')].map(e=>e.textContent)")}
        a.wait("Boolean("+invite+")");a.js("("+invite+").click()")
        accept="""[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Konuşmaya Başla')"""
        b.wait("Boolean("+accept+")");b.js("("+accept+").click()")
        activated=qa.eventually(lambda:next((s for s in [stats(b)] if s and s['speaker'] and s['mic'] and s['sent']>0),None),
                                'accepted Stage invitation actually publishes voice',45)
        assert activated['acquiredMicrophone']>0 and activated['publishedVoice']=='audio'
        qa.eventually(lambda:a.js("import('./peer-runtime.js').then(m=>m.otherCallers().some(p=>p.id==="+json.dumps(actor)+"&&p.stageSpeaker===true))"),
                      'owner sees confirmed speaker role',15)
        report['invitedSpeaker']=activated
        report['passed'].append('The owner could not invite a peer with signed receive-only permissions. After the owner published a SPEAKER grant, the Stage participant menu offered an authenticated invitation. Accepting it opened the guest microphone, transmitted voice and updated the owner’s speaker list.')


if __name__=='__main__':
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    report={'scope':'Two separate Windows processes on one host. Signed Stage invite, unmodified call UI and media pipeline, synthetic Chromium audio inputs.','passed':[]}
    try:
        run(report);report['result']='pass'
    except Exception as exc:
        report['result']='failed';report['failure']=str(exc);raise
    finally:
        (Path(tempfile.gettempdir())/'turkcord-peer-stage-audience.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(report,indent=2))
