"""Exercise the call regressions on an isolated Windows desktop using generated media."""
import importlib.util
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
from contextlib import ExitStack
from share_audio_fixture import synthetic_package

HERE=Path(__file__).resolve().parent
def load(name):
    spec=importlib.util.spec_from_file_location(name,HERE/(name+'.py'))
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

native=load('Test-NativeCallFocus')
settings=load('Test-FloatingSettingsLifecycle')
qa=settings.qa

def verify(exe):
    passed=[]
    def check(label, condition):
        if not condition: raise AssertionError(label)
        passed.append(label)
    with tempfile.TemporaryDirectory(prefix='turkcord-call-media-') as folder, ExitStack() as stack:
        people=['media.a','media.b']
        windows=[]
        fixture=HERE.parent/'app/assets/invite-confirm.wav'
        for person in people:
            w=stack.enter_context(qa.qa.launch(exe,Path(folder)/person,['--background-test-window',
                '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+str(fixture)]))
            w.form(person,secrets.token_urlsafe(30),person);w.workspace(person)
            qa.eventually(lambda:qa.invoke(w,'status')['transport']=='ready','isolated networking ready')
            windows.append(w)
        a,b=windows
        settings.register_windows(a)
        a_id=qa.invoke(a,'status')['id']
        b_state=qa.invoke(b,'status')
        qa.invoke(a,'request',b_state['addressCode'])
        qa.eventually(lambda:(qa.contact(b,a_id) or {}).get('state')=='incoming','local addressed delivery')
        qa.invoke(b,'accept',a_id)
        qa.eventually(lambda:(qa.contact(a,b_state['id']) or {}).get('state')=='friend','accepted direct connection')
        scope=qa.contact(a,b_state['id'])['scope']
        for w in (a,b):
            w.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
            w.js("import('./media-engine.js').then(m=>m.updateMediaPreferences({profile:'studio',previewCameraBeforeCall:false}))")
            w.js("window.dispatchEvent(new CustomEvent('incoming-call-accept',{detail:{id:"+json.dumps(scope[3:])+",name:'Media QA',incoming:true}}))")
            w.wait("!!document.querySelector('.call-stage')")
        get_remote="import('./peer-runtime.js').then(m=>m.otherCallers().some(p=>p.connected))"
        qa.eventually(lambda:a.js(get_remote) and b.js(get_remote),'RTC connected',35)
        a.js("document.querySelector('.call-dock [aria-label=Kamera]').click()")
        selector='.call-tile:not([data-feed^="self:"])[data-feed$=":camera"]'
        video='document.querySelector('+json.dumps(selector+' video')+')'
        b.wait(video+"?.videoWidth>0")
        b.js('globalThis.qaMediaVideo='+video+';qaMediaVideo.pause()')
        b.wait("!qaMediaVideo.paused && qaMediaVideo.videoWidth>0")
        before=b.js('qaMediaVideo.getVideoPlaybackQuality().totalVideoFrames')
        b.js("window.dispatchEvent(new Event('focus'))")
        b.wait('qaMediaVideo.getVideoPlaybackQuality().totalVideoFrames>'+str(before+2))
        check('Remote camera frames advance after pause and focus restoration',b.js(video+'===qaMediaVideo'))
        try:
            b.wait("!!document.querySelector("+json.dumps(selector+'.speaking')+")")
        except AssertionError as err:
            details=[w.js("Promise.all([import('./calls.js'),import('./peer-runtime.js')]).then(([m,p])=>({mic:!!m.call.mic,muted:m.microphoneMuted(),unavailable:m.call.micUnavailable,peers:p.otherCallers().map(x=>[x.speaking,x.muted])}))") for w in (a,b)]
            raise AssertionError('No remote speaking indicator '+str(details)) from err
        a.wait("!!document.querySelector('[data-feed=\"self:camera\"].speaking')")
        check('Main call marks both local and received microphone activity',True)
        # A fake camera stands in for screen pixels. Generated PCM enters on the
        # share-audio IPC boundary while the independent microphone lane is muted.
        a.js("import('./calls.js').then(m=>{if(!m.microphoneMuted())m.toggleMute()})")
        a.js("navigator.mediaDevices.getDisplayMedia=()=>navigator.mediaDevices.getUserMedia({audio:false,video:{width:640,height:360}});true")
        settings.floating.click(a,'.call-dock [aria-label="Ekran Paylaş"]')
        a.wait("!!document.querySelector('.share-source')")
        a.js("const toggle=document.querySelector('.stream-audio-option input');if(!toggle.checked)toggle.click();true")
        settings.floating.click(a,'.share-source')
        idle = "import('./peer-runtime.js').then(m=>m.otherCallers().some(p=>p.screen&&!p.watching&&p.connected&&!p.systemLevel))"
        qa.eventually(lambda: b.js(idle), 'screen announced without system audio')
        settings.board.wait_screen(b,settings.board.member(b,a))
        a.wait("!!document.querySelector('[data-feed=\"self:screen\"].speaking')")
        b.wait("!!document.querySelector('[data-feed$=\":screen\"].speaking')")
        check('Generated share activity lights both screen tiles independently of the muted microphone',True)
        b.js("""document.querySelector('[data-feed$=":screen"] video').dispatchEvent(
            new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:240,clientY:180}))""")
        b.wait("!!document.querySelector('.call-context')")
        assert settings.click_menu(b, 'Yayını izlemeyi bırak')
        qa.eventually(lambda: b.js(idle), 'system audio silenced on stop')
        check('Viewer can stop watching independently and leave the remote camera connected',
              b.js(video+'===qaMediaVideo && !qaMediaVideo.paused'))
        settings.board.wait_screen(b,settings.board.member(b,a))
        b.wait("""!!document.querySelector('[data-feed$=":screen"].speaking')""")
        check('Clicking the placeholder starts the same share again with its audio',True)
        a.js("import('./calls.js').then(m=>m.floatingViewer.detach('self:camera'))")
        qa.eventually(lambda:any('float-tile' in name for name in settings.floating.child_names(a)),'detached camera opened')
        settings.revisit(a)
        label='Kayan pencereyi aktifleştir'
        check('Context menu shows the master switch enabled',settings.share_menu(a,label).get('checked')=='true')
        assert settings.click_menu(a,label)
        settings.leave(a)
        check('Disabling the master switch closes the grid and detached feeds',not settings.floating.child_names(a))
        settings.revisit(a)
        settings.stop_share(a)
        b.wait("!document.querySelector('.call-tile[data-feed$=\":screen\"]')")
        check('Stopping share removes the remote screen tile during the same call',True)
        settings.board.share_synthetic(a)
        settings.board.wait_screen(b,settings.board.member(b,a))
        check('A new share requires a new watch request',True)
        settings.leave(a)
        check('Resharing honors saved global off state',not settings.grid_visible(a) and a.js("JSON.parse(localStorage.getItem('turkcord.v1.floatingCall')).viewerEnabled===false"))
        settings.revisit(a)
        check('The switch remains off after revisiting the main app',settings.share_menu(a,label).get('checked')=='false')
        assert settings.click_menu(a,label)
        settings.leave(a);settings.wait_visible(a,'re-enabled global viewer')
        check('Enabling restores the floating grid',True)
    return passed

if __name__=='__main__':
    exe=Path(sys.argv[1]).resolve()
    if len(sys.argv)>2:
        os.environ['TURKCORD_TEST_FLOATING']='visible'
        os.environ['TURKCORD_RELAY_MODE']='disabled'
        import traceback
        try:
            with synthetic_package(exe) as fixture_exe:
                Path(sys.argv[2]).write_text(json.dumps(verify(fixture_exe),indent=2),encoding='utf-8')
        except Exception:
            Path(sys.argv[2]).write_text(traceback.format_exc(),encoding='utf-8')
            sys.exit(1)
    else:
        with tempfile.TemporaryDirectory(prefix='turkcord-call-media-result-') as folder:
            log=Path(folder)/'result'
            code=native.isolated([sys.executable,str(Path(__file__).resolve()),str(exe),str(log)])
            print(log.read_text(encoding='utf-8') if log.exists() else 'No result')
            sys.exit(code)
