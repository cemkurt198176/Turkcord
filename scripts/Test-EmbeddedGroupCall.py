"""Exercise group media authorization and peer survival on three synthetic, isolated Windows profiles."""
import argparse
from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import secrets
import tempfile
import time
import uuid

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('embedded_peers',HERE/'Test-EmbeddedPeers.py')
qa=importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)

def exercise(exe):
    with tempfile.TemporaryDirectory(prefix='turkcord-group-call-') as tmp, ExitStack() as stack:
        owner=stack.enter_context(ExitStack())
        pw=secrets.token_urlsafe(27)
        peers=[ctx.enter_context(qa.opened(exe,Path(tmp)/name,name,pw)) for ctx,name in
               [(owner,'call.alpha'),(stack,'call.bravo'),(stack,'call.charlie')]]
        a,b,c=peers
        qa.befriend(a,b);qa.befriend(a,c)
        ids=[qa.invoke(w,'status')['id'] for w in peers]
        source=str(uuid.uuid4())
        qa.invoke(a,'publishRoom',{'source':source,'channel':'group','type':'group','name':'QA call','title':'QA call','members':[[id,63] for id in ids]})
        scopes=[]
        for i,w in enumerate(peers):
            def offer():
                return next((r for r in qa.invoke(w,'rooms') if r['source']==source),None)
            room=qa.eventually(offer,'signed group offer')
            if i: qa.invoke(w,'joinRoom',room['id'])
            scopes.append(room['local'])
        for w,scope in zip(peers,scopes):
            qa.eventually(lambda:w.js("import('./embedded-peers.js').then(m=>m.peerState()?.rooms.some(r=>r.local==="+json.dumps(scope)+"&&r.accepted))"),'local membership projection')
            w.js("""globalThis.links=[];const Native=RTCPeerConnection;
                globalThis.RTCPeerConnection=class extends Native {constructor(...args){super(...args);links.push(this)}};true""")
        for w,scope in zip(peers,scopes):
            assert w.js("import('./calls.js').then(m=>m.openCall({id:"+json.dumps(scope[3:])+",name:'QA room'}))")
        count="links.filter(p=>p.connectionState==='connected').length"
        for w in peers: qa.eventually(lambda:w.js(count)==2,'two authenticated group media sessions',35)
        # A is the initial host and membership signer. Completely terminate its instance.
        owner.close()
        for w in peers[1:]: qa.eventually(lambda:w.js(count)==1,'remaining two peers stay connected',45)
        def received(w):
            return w.js("""(async()=>{
              const p=links.find(c=>c.connectionState==='connected');if(!p)return null;
              const stats=await p.getStats();
              const audio=[...stats.values()].find(x=>x.type==='inbound-rtp'&&x.kind==='audio');
              const pair=[...stats.values()].find(x=>x.type==='candidate-pair'&&x.state==='succeeded'&&x.nominated);
              if(!audio||!audio.packetsReceived)return null;
              return {bytes:audio.bytesReceived, packets:audio.packetsReceived,packetsLost:audio.packetsLost,codec:stats.get(audio.codecId)?.mimeType,
                 jitterMs:Math.round(audio.jitter*1000),roundTripMs:Math.round((pair?.currentRoundTripTime||0)*1000),
                 jitterBufferMs:audio.jitterBufferEmittedCount ? Math.round(1000*audio.jitterBufferDelay/audio.jitterBufferEmittedCount) : null};
            })()""")
        first=[qa.eventually(lambda:received(w),'audio after original host exit') for w in [b,c]]
        start=time.monotonic()
        time.sleep(2)
        last=[received(w) for w in [b,c]]; elapsed=time.monotonic()-start
        for old,new in zip(first,last):
            assert new['bytes']>old['bytes'] and new['codec']=='audio/opus'
            new['receivedPayloadKbps']=round(8*(new['bytes']-old['bytes'])/elapsed/1000,2)
        # Sender and receiver share this Windows machine's clock. Observe a generated tone after decoding.
        b.js("""(async()=>{
          const ctx=new AudioContext(),osc=ctx.createOscillator(),gain=ctx.createGain(),out=ctx.createMediaStreamDestination();
          gain.gain.value=0;osc.frequency.value=1370;osc.connect(gain).connect(out);osc.start();await ctx.resume();
          globalThis.pulseSource={ctx,gain,out};
          const {localCall}=await import('./peer-runtime.js');localCall(SCOPE,{voice:out.stream.getAudioTracks()[0]});
          return true;
        })()""".replace('SCOPE',json.dumps(scopes[1])))
        c.js("""(async()=>{
          const pc=links.find(c=>c.connectionState==='connected'),ctx=new AudioContext(),an=ctx.createAnalyser();
          an.fftSize=1024;an.smoothingTimeConstant=0;
          const source=ctx.createMediaStreamSource(new MediaStream([pc.getTransceivers()[0].receiver.track]));
          const silent=ctx.createGain();silent.gain.value=0;source.connect(an).connect(silent).connect(ctx.destination);await ctx.resume();
          globalThis.pulseSink={ctx,an,source,silent};return true;
        })()""")
        time.sleep(0.5)
        c.js("""globalThis.pulseAt=0;const spec=new Float32Array(pulseSink.an.frequencyBinCount);
          const toneBin=Math.round(1370*pulseSink.an.fftSize/pulseSink.ctx.sampleRate);
          const timer=setInterval(()=>{pulseSink.an.getFloatFrequencyData(spec);
            if(spec[toneBin]>-35){globalThis.pulseAt=performance.timeOrigin+performance.now();clearInterval(timer);}},5);true""")
        planned=b.js("""(()=>{const t=pulseSource.ctx.currentTime+0.25;
          pulseSource.gain.gain.setValueAtTime(0.4,t);pulseSource.gain.gain.setValueAtTime(0,t+0.35);
          return performance.timeOrigin+performance.now()+250;})()""")
        observed=qa.eventually(lambda:c.js('pulseAt'),'remote tone onset',10)
        latency=round(observed-planned,1)
        assert 0<latency<2000, 'Invalid generated pulse timing'
        c.js("import('./calls.js').then(m=>{m.endCall(true);return true})")
        qa.eventually(lambda:b.js(count)==0,'media scope departure before rejoin')
        reconnect=time.monotonic()
        c.js("import('./calls.js').then(m=>m.openCall({id:"+json.dumps(scopes[2][3:])+",name:'QA room'}))")
        qa.eventually(lambda:b.js(count)==1 and c.js(count)==1,'fresh group media grant after reconnect')
        reconnect_ms=round((time.monotonic()-reconnect)*1000)
        return {'result':'pass','environment':'Three independent Turkcord processes on one physical Windows PC, disabled relays, synthetic Chromium audio devices',
                'pairwiseConnections':3,'ownerProcessFullyStopped':True,'remainingPeers':2,'survivingAudio':last,'rejoinMs':reconnect_ms,'syntheticAudioOnsetMs':latency,
                'audioMeasurement':'Incoming encoded audio payload, ICE round-trip and receiver jitter-buffer delay after original owner shutdown. Onset uses a 1370 Hz generated tone scheduled in one renderer and detected on the remote WebRTC receiver via Web Audio, same physical clock, 5 ms polling and 1024-sample FFT. Acoustic end-to-end voice latency unmeasured.'}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe',type=Path,default=qa.qa.DEFAULT_EXE)
    parser.add_argument('--output',type=Path,default=Path(tempfile.gettempdir())/'turkcord-embedded-group-call.json')
    opts=parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    result=exercise(opts.exe.resolve())
    opts.output.write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(result,indent=2))
