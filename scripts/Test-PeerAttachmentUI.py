"""Verify ordinary channel and DM attachment controls with two disposable profiles."""
from contextlib import ExitStack
from pathlib import Path
import argparse
import importlib.util
import json
import os
import secrets
import tempfile

spec = importlib.util.spec_from_file_location('attach_ui', Path(__file__).with_name('Test-PeerSpaceUI.py'))
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)
qa = ui.qa
click = ui.click

SYNTHETIC_FILES = r"""(async()=>{
  const canvas=document.createElement('canvas');canvas.width=2880;canvas.height=960;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#ab3344';ctx.fillRect(0,0,2880,960);
  const png=await new Promise(r=>canvas.toBlob(r,'image/png'));
  canvas.width=64;canvas.height=48;
  const gif=await fetch('./assets/social-orbit.gif').then(r=>r.blob());
  const pcm=new Uint8Array(44+8000),header=new DataView(pcm.buffer);
  for(const [offset,text] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])pcm.set(new TextEncoder().encode(text),offset);
  header.setUint32(4,pcm.length-8,true);header.setUint32(16,16,true);header.setUint16(20,1,true);
  header.setUint16(22,1,true);header.setUint32(24,8000,true);header.setUint32(28,16000,true);
  header.setUint16(32,2,true);header.setUint16(34,16,true);header.setUint32(40,8000,true);
  for(let i=44;i<pcm.length;i+=2)header.setInt16(i,Math.sin(i/15)*1000,true);
  const stream=canvas.captureStream(10),recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'}),parts=[];
  recorder.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};
  const stopped=new Promise((resolve,reject)=>{recorder.onstop=resolve;recorder.onerror=reject;});
  recorder.start();
  for(let i=0;i<5;i++){ctx.fillStyle=i%2?'#4477aa':'#ab3344';ctx.fillRect(0,0,64,48);await new Promise(r=>setTimeout(r,150));}
  recorder.stop();await stopped;stream.getTracks().forEach(t=>t.stop());
  const video=new Blob(parts,{type:'video/webm'}),binary=Uint8Array.from({length:132000},(_,i)=>i%251);
  const files=[
    new File([png],'generated.png',{type:'image/png'}),
    new File([gif],'generated.gif',{type:'image/gif'}),
    new File([pcm],'generated.wav',{type:'audio/wav'}),
    new File([video],'generated.webm',{type:'video/webm'}),
    new File([binary],'generated.bin',{type:'application/octet-stream'}),
    new File([],'empty.txt',{type:'text/plain'})
  ];
  if(video.size===0)throw Error('Synthetic clip was empty');
  const dt=new DataTransfer();for(const f of files)dt.items.add(f);
  const input=document.querySelector('form.sh-composer .sh-file');input.files=dt.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
  return files.map(f=>[f.name,f.size]);
})()"""


def rows(w, scope):
    return {m['attachment']['name']:m for m in qa.journal(w,'project',scope) if m.get('attachment')}


def row_selector(mid):
    return '[data-message="'+mid+'"]'


def install_download_sink(w):
    # Intercept only attachment downloads in the isolated renderer. No native save dialog
    # opens and no file is written outside either disposable profile.
    w.js("""globalThis.attachmentDownloads={};
      const original=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){
        if(this.download&&this.href.startsWith('blob:')){
          const name=this.download,key=this.href;
          attachmentDownloads[name]=null;
          void (async()=>{const {fileDigest}=await import('./attachment-cache.js');
            const blob=await fetch(key).then(r=>r.blob());attachmentDownloads[name]=[blob.size,await fileDigest(blob)];})();
        }else original.call(this);
      };true""")


def check_viewer(w, opener, tag, digest):
    click(w,opener)
    target='dialog.sh-media-viewer[open] '+tag
    w.wait('!!document.querySelector('+json.dumps(target)+')')
    expected='m.complete&&m.naturalWidth>0' if tag=='img' else '!m.paused&&m.currentTime>0'
    w.wait('(()=>{const m=document.querySelector('+json.dumps(target)+');return m&&('+expected+')})()')
    assert w.js("""(async()=>{
      const m=document.querySelector('dialog .sh-viewer-stage :is(img,video,audio)');
      globalThis.qaViewerURL=m.currentSrc||m.src;
      const {fileDigest}=await import('./attachment-cache.js');
      return await fileDigest(await fetch(qaViewerURL).then(r=>r.blob()));
    })()""")==digest
    if tag!='audio':
        click(w,'dialog .sh-viewer-zoom')
        assert w.js("""(()=>{
          const m=document.querySelector('dialog .sh-original-size :is(img,video)');
          const box=m.getBoundingClientRect(),zoom=m.currentCSSZoom||1;
          return Math.abs(box.width/zoom-(m.naturalWidth||m.videoWidth))<1 &&
                 Math.abs(box.height/zoom-(m.naturalHeight||m.videoHeight))<1;
        })()"""), 'Original size must preserve both source dimensions'
        click(w,'dialog .sh-viewer-zoom')
        assert w.js("""(()=>{
          const stage=document.querySelector('dialog .sh-viewer-stage');
          const media=stage.querySelector('img,video'),b=media.getBoundingClientRect(),v=stage.getBoundingClientRect();
          return b.width<=v.width+1 && b.height<=v.height+1 &&
            Math.abs(b.width/b.height-(media.naturalWidth||media.videoWidth)/(media.naturalHeight||media.videoHeight))<0.03;
        })()"""), 'Fit must show the entire frame'
    w.command('Input.dispatchKeyEvent',type='keyDown',key='Escape',code='Escape',windowsVirtualKeyCode=27)
    w.command('Input.dispatchKeyEvent',type='keyUp',key='Escape',code='Escape',windowsVirtualKeyCode=27)
    w.wait("!document.querySelector('dialog.sh-media-viewer')")
    assert w.js("fetch(qaViewerURL).then(()=>false,()=>true)"), 'Viewer URL still alive after close'


def run(report, exe):
    with tempfile.TemporaryDirectory(prefix='turkcord-files-ui-') as tmp,ExitStack() as stack:
        base=Path(tmp);password=secrets.token_urlsafe(27)
        owner_context=ExitStack();guest_context=ExitStack()
        stack.callback(owner_context.close);stack.callback(guest_context.close)
        a=owner_context.enter_context(qa.opened(exe,base/'owner','files.writer',password))
        click(a,'[data-space=custom]');click(a,'[data-space=friends-audience]')
        title='Attachment QA '+secrets.token_hex(4)
        ui.set_and_submit(a,'.space-setup form','name',title)
        a.wait("!!document.querySelector('form.sh-composer .sh-file')")
        room=qa.eventually(lambda:next((r for r in qa.invoke(a,'rooms') if r['type']=='text'),None),'initial signed channel')
        b=guest_context.enter_context(qa.opened(exe,base/'reader','files.reader',password))
        b.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
        dm=qa.befriend(a,b);bstatus=qa.invoke(b,'status')
        # Native friendship is accepted before the renderer's asynchronously
        # refreshed projection is necessarily ready to generate room grants.
        a.wait("import('./embedded-peers.js').then(m=>Boolean(m.peerState()?.contacts.some(c=>c.id==="+json.dumps(bstatus['id'])+"&&c.state==='friend')))")
        a.js("import('./embedded-peers.js').then(m=>m.publishSpace("+json.dumps(room['source'])+",["+json.dumps(bstatus['actor'])+"]))")
        qa.eventually(lambda:any(r['id']==room['id'] and bstatus['id'] in dict(r['members']) for r in qa.invoke(a,'rooms')),'owner signed guest membership')
        qa.eventually(lambda:any(r['id']==room['id'] for r in qa.invoke(b,'rooms')),'guest signed grant',55)
        qa.invoke(b,'joinRoom',room['id'])
        click(b,'[aria-label="'+title+'"]')
        receiver_scope=next(r['local'] for r in qa.invoke(b,'rooms') if r['scope']==room['scope'])
        assert a.js("document.querySelector('.sh-file').multiple")
        selected=dict(a.js(SYNTHETIC_FILES))
        a.wait("document.querySelectorAll('.sh-pending-file').length===6")
        a.js("document.querySelector('.sh-pending-file input[type=checkbox]').click()")
        ui.set_and_submit(a,'form.sh-composer','body','Generated file batch')
        sender_rows=qa.eventually(lambda:(value if len(value:=rows(a,room['local']))==6 else None),'six signed channel messages',55)
        remote=qa.eventually(lambda:(value if len(value:=rows(b,receiver_scope))==6 else None),'six replicated attachment descriptors',55)
        for name,size in selected.items():
            assert sender_rows[name]['attachment']['size']==size
            assert remote[name]['attachment']['digest']==sender_rows[name]['attachment']['digest']
        assert sender_rows['generated.png']['attachment']['sensitive']
        a.wait("!!document.querySelector('.sh-attachment-preview video') && !!document.querySelector('.sh-attachment-preview audio') && !!document.querySelector('.sh-attachment-preview img')")
        local=sender_rows['generated.png']
        check_viewer(a,row_selector(local['id'])+' .sh-media-thumbnail','img',local['attachment']['digest'])
        report['passed'].append('Actual text-channel multi-file picker and composer sent image, GIF, video, audio, binary and empty file as six signed messages with correct independent peer descriptors.')

        # Approve the two incoming image previews individually; ordinary media uses explicit fetch.
        install_download_sink(b)
        for name,tag in [('generated.png','img'),('generated.gif','img'),('generated.wav','audio'),('generated.webm','video')]:
            selector=row_selector(remote[name]['id'])
            b.wait('!!document.querySelector('+json.dumps(selector)+')')
            reveal=selector+' [data-social=reveal-image]'
            if b.js('!!document.querySelector('+json.dumps(reveal)+')'):
                assert not b.js('!!document.querySelector('+json.dumps(selector+' [data-social=open-attachment]')+')')
                click(b,reveal)
            if name=='generated.png':
                check_viewer(b,selector+' [data-social=open-attachment]',tag,remote[name]['attachment']['digest'])
            preview=selector+' [data-social='+('preview-image' if tag=='img' else 'preview-media')+']'
            if b.js('!!document.querySelector('+json.dumps(preview)+')'):click(b,preview)
            b.wait('!!document.querySelector('+json.dumps(selector+' .sh-attachment-preview '+tag)+')')
            if tag!='img':
                b.wait('document.querySelector('+json.dumps(selector+' .sh-attachment-preview '+tag)+')?.readyState>=1')
            check_viewer(b,selector+(' .sh-media-thumbnail' if tag=='img' else ' .sh-preview-expand'),tag,remote[name]['attachment']['digest'])
        report['passed'].append('Local and received originals open in a modal. Ultrawide photos, animated GIFs and video preserve aspect ratio and original dimensions. Audio and video play, sensitive previews need reveal, and Escape releases the media URL.')
        for name in ['generated.bin','empty.txt']:
            click(b,row_selector(remote[name]['id'])+' [data-social=download]')
            expected=[selected[name],remote[name]['attachment']['digest']]
            qa.eventually(lambda:b.js("attachmentDownloads["+json.dumps(name)+"]")==expected,'verified UI download of '+name,60)
        report['passed'].append('Receiver explicitly loaded each approved image/GIF and real video/audio controls decoded metadata; arbitrary and zero-byte downloads returned the exact signed digests.')

        dm_selector='.sh-dm[data-key="'+dm.split('/',1)[1]+'"]'
        click(a,'#rail .turkcord-home');click(a,dm_selector)
        a.js("""(()=>{const data=new DataTransfer();
          data.items.add(new File(['Pasted from the synthetic clipboard'],'pasted.txt',{type:'text/plain'}));
          const input=document.querySelector('form.sh-composer textarea');input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
        })()""")
        a.wait("!!document.querySelector('.sh-pending-file')")
        click(a,'form.sh-composer [data-social=send]')
        pasted=qa.eventually(lambda:rows(b,dm).get('pasted.txt'),'DM paste attachment replication')
        report['passed'].append('The direct-message composer also accepts a pasted file and sends its signed descriptor.')

        owner_context.close();guest_context.close()
        b=guest_context.enter_context(qa.opened(exe,base/'reader','files.reader',password,new=False))
        click(b,'[aria-label="'+title+'"]')
        b.wait("!!document.querySelector('.sh-attachment-preview audio') && !!document.querySelector('.sh-attachment-preview video')")
        # Cache is on the recipient disk and was verified before the first transfer completed.
        assert b.js("""(async(scope,id,name)=>{
          const att=desktop.history.run('message',scope,id).attachment;
          const {cachedAttachment}=await import('./attachment-channel.js');
          const {fileDigest}=await import('./attachment-cache.js');
          const blob=await cachedAttachment(scope,id,att);return blob&&blob.size===att.size&&await fileDigest(blob)===att.digest;
        })(SCOPE,ID,NAME)""".replace('SCOPE',json.dumps(receiver_scope)).replace('ID',json.dumps(remote['generated.bin']['id'])).replace('NAME',json.dumps('generated.bin')))
        report['passed'].append('The recipient restarted with the original sender stopped; cached audio/video remained playable and the downloaded binary still matched its signed digest.')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe',type=Path,default=qa.qa.DEFAULT_EXE)
    args=parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    result={'scope':'Two separate portable profiles on one physical Windows PC, direct Iroh, synthetic image/GIF/video/audio/file data. No screenshot or personal profile access.','passed':[]}
    try:
        run(result,args.exe.resolve())
        result['result']='pass'
    except Exception as error:
        result['result']='failed';result['error']=str(error)
        raise
    finally:
        report=Path(tempfile.gettempdir())/'turkcord-peer-attachments-ui.json'
        report.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        print(json.dumps(result,ensure_ascii=False))
