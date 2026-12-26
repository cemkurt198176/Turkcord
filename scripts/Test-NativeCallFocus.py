"""Independent packaged call verification. Runs on a separate, never displayed Windows desktop."""
import argparse
import ctypes
from ctypes import wintypes as W
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import traceback
import uuid

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('login_driver', HERE / 'Test-LocalLogin.py')
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
floating_spec = importlib.util.spec_from_file_location('floating_driver', HERE / 'Test-DynamicFloating.py')
floating = importlib.util.module_from_spec(floating_spec)
floating_spec.loader.exec_module(floating)


def isolated(command):
    class Startup(ctypes.Structure):
        _fields_ = [('cb', W.DWORD),('reserved',W.LPWSTR),('desktop',W.LPWSTR),('title',W.LPWSTR),
                    *((name,W.DWORD) for name in ('x','y','width','height','charsX','charsY','fill','flags')),
                    ('show',W.WORD),('count',W.WORD),('reserved2',ctypes.c_void_p),
                    ('stdin',W.HANDLE),('stdout',W.HANDLE),('stderr',W.HANDLE)]

    class Process(ctypes.Structure):
        _fields_ = [('process',W.HANDLE),('thread',W.HANDLE),('pid',W.DWORD),('tid',W.DWORD)]

    user = ctypes.WinDLL('user32',use_last_error=True)
    kernel = ctypes.WinDLL('kernel32',use_last_error=True)
    name = 'Turkcord-QA-' + uuid.uuid4().hex
    user.CreateDesktopW.restype = W.HANDLE
    desk = user.CreateDesktopW(name,None,None,0,0x1ff,None)
    if not desk:
        raise ctypes.WinError(ctypes.get_last_error())
    startup = Startup(cb=ctypes.sizeof(Startup),desktop=name)
    info = Process()
    try:
        # Child windows inherit this desktop. No SwitchDesktop or global input calls.
        line = ctypes.create_unicode_buffer(subprocess.list2cmdline(command))
        if not kernel.CreateProcessW(None,line,None,None,False,0x08000000,None,None,ctypes.byref(startup),ctypes.byref(info)):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            if kernel.WaitForSingleObject(W.HANDLE(info.process),100000):
                raise TimeoutError('Isolated QA did not finish in time')
            code = W.DWORD()
            kernel.GetExitCodeProcess(W.HANDLE(info.process),ctypes.byref(code))
            return code.value
        finally:
            kernel.CloseHandle(W.HANDLE(info.thread))
            kernel.CloseHandle(W.HANDLE(info.process))
    finally:
        user.CloseDesktop(W.HANDLE(desk))


def verify(exe):
    with tempfile.TemporaryDirectory(prefix='turkcord-focused-call-') as tmp:
        flags = ['--background-test-window','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']
        with qa.launch(exe,Path(tmp),flags) as w:
            w.form('qa.focus',secrets.token_urlsafe(27),'Window QA')
            w.workspace('qa.focus')
            w.js("import('./calls.js').then(m=>{if(m.floatingViewer?.enabled())m.floatingViewer.toggleEnabled()})")
            if not w.js("!!document.querySelector('[data-space=custom]')"):
                w.js("""document.querySelector('[aria-label="Bir Sunucu Ekle"]').click()""")
            w.js("document.querySelector('[data-space=custom]').click();document.querySelector('[data-space=skip-audience]').click()")
            w.js("(()=>{const form=document.querySelector('.sg-dialog-body form');form.elements.name.value='QA Local Space';form.requestSubmit();})()")
            w.wait("!!document.querySelector('[data-social=channel]')")
            w.js("[...document.querySelectorAll('[data-social=channel]')].find(x=>x.textContent.trim()==='Genel').click()")
            w.wait("!!document.querySelector('.feed-hit')")
            get_tile = "document.querySelector('.call-tile')"
            who = w.js(get_tile + ".querySelector('.tile-label').textContent")
            assert who == 'Window QA', who
            w.js(get_tile + ".querySelector('.feed-hit').click()")
            w.wait("!!document.querySelector('.call-spotlight')")
            def left(selector):
                xy=w.js("(()=>{const b=document.querySelector("+json.dumps(selector)+").getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2};})()")
                for event in ('mousePressed','mouseReleased'):
                    w.command('Input.dispatchMouseEvent',type=event,button='left',clickCount=1,**xy)
            left('.call-spotlight .feed-hit')
            w.wait("!!document.querySelector('.call-grid')")
            left('.grid-feed .feed-hit')
            w.wait("!!document.querySelector('.call-spotlight')")
            # Send browser input events with a trusted user gesture to the isolated app.
            xy = w.js("(()=>{const b=document.querySelector('.call-spotlight').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2};})()")
            for event in ('mousePressed','mouseReleased'):
                w.command('Input.dispatchMouseEvent',type=event,button='right',clickCount=1,**xy)
            w.wait("!!document.querySelector('.call-context')")
            assert w.js("document.querySelector('.call-context').getAttribute('aria-label')") == who
            labels = w.js("[...document.querySelectorAll('.call-context [role=menuitem]')].map(b=>b.textContent)")
            assert {'Tam ekran','Izgara görünümü'}.issubset(labels), labels
            result = w.command('Runtime.evaluate',expression="[...document.querySelectorAll('.call-context button')].find(x=>x.textContent==='Tam ekran').click()",userGesture=True)
            assert 'exceptionDetails' not in result
            w.wait("document.fullscreenElement?.classList.contains('expanded-call')")
            assert w.js("document.fullscreenElement.querySelector('.tile-label').textContent") == who
            w.js("""window.focusLog=[]; for(const key of ['keydown','keyup','fullscreenchange'])document.addEventListener(key,e=>focusLog.push([e.type,e.key,!!document.fullscreenElement]),true)""")
            for event in ('keyDown','keyUp'):
                w.command('Input.dispatchKeyEvent',type=event,key='Escape',code='Escape',windowsVirtualKeyCode=27)
            try:
                w.wait("!document.fullscreenElement && !document.querySelector('.expanded-call') && !!document.querySelector('.call-spotlight')")
            except AssertionError:
                raise AssertionError(w.js("({events:focusLog,full:!!document.fullscreenElement,expanded:!!document.querySelector('.expanded-call'),focus:!!document.querySelector('.call-spotlight'),grid:!!document.querySelector('.call-grid')})"))
            w.js("window.dispatchEvent(new Event('focus'));import('./calls.js').then(m=>{if(!m.floatingViewer.enabled())m.floatingViewer.toggleEnabled()})")
            w.js("window.originalOpen=window.open;window.open=(...args)=>(window.testPopout=originalOpen(...args));")
            left('.popout-call')
            w.wait("window.testPopout?.document.querySelector('.floating-tile')?.dataset.feed==='self:camera'")
            w.js("document.querySelector('.call-dock [aria-label=\"Mikrofon\"]')?.click();window.dispatchEvent(new Event('call-change'));")
            assert w.js("testPopout.document.querySelector('.floating-tile').dataset.feed==='self:camera'")
            # Independently regress the corner-edge tie on a real native grid.
            grid_name='signalhouse-float-grid'
            with floating.child(w,grid_name) as grid:
                current=floating.native(w,grid_name,'bounds')
                area=current['workArea']
                floating.native(w,grid_name,'move',bounds={**current,'x':area['x']+(area['width']-current['width'])//2,
                    'y':area['y']+area['height']-current['height']})
                floating.click(grid,'[data-float-action=collapse]')
                grid.wait("document.querySelector('.float-dock')?.dataset.edge==='bottom'")
                dock=floating.native(w,grid_name,'bounds')
                assert dock['height']<dock['width'], dock
                floating.capture_pointer_probe(grid,'qaNativeCornerPointer')
                corner_before={'bounds':dock,'grip':floating.element_rect(grid,'.float-dock-grip'),'viewport':grid.js('({width:innerWidth,height:innerHeight})')}
                floating.pointer_drag(grid,'.float-dock-grip',area['x']+2-dock['x'],0,w,grid_name,rapid=True)
                try:
                    grid.wait("document.querySelector('.float-dock')?.dataset.edge==='left'")
                except AssertionError as error:
                    raise AssertionError({'before':corner_before,'after':floating.native(w,grid_name,'bounds'),
                        'edge':grid.js("document.querySelector('.float-dock')?.dataset.edge"),'pointerEvents':grid.js('qaNativeCornerPointer')}) from error
                snapped=floating.native(w,grid_name,'bounds')
                assert snapped['width']<snapped['height'] and abs(snapped['x']-area['x'])<=5, snapped
                corner_events=grid.js('qaNativeCornerPointer')
                floating.click(grid,'[data-float-action=expand]')
                grid.wait("document.querySelector('#floating-call')?.dataset.mode==='grid'")
            w.js("testPopout.document.querySelector('[data-float-action=detach]').click()")
            w.wait("window.testPopout?.document.querySelector('.detached-feed')?.dataset.feed==='self:camera'")
            w.js("testPopout.close();window.open=originalOpen")
            return {'executable':exe.name,'window':'isolated Windows desktop','screenshots':0,
                    'checks':['Created a new local space and entered its voice channel',
                              'Clicked the self tile to focus and opened its menu with real right-click input',
                              'Entered native Chromium fullscreen on that tile through its context menu',
                              'A repeated pointer click restores grid and the same tile can be focused again',
                              'Escape returned to the focused tile',
                              'A separate floating grid displays the selected feed across redraws, and its individual detach action opens that feed in another window',
                              'A rapid horizontal drag from the bottom dock into the lower-left corner prefers the left edge and rotates the native strip; expanding restores the grid'],
                    'menu':labels,'cornerDockDip':{'before':[dock['width'],dock['height']],'after':[snapped['width'],snapped['height']]},'cornerPointerEvents':corner_events}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe',type=Path,default=qa.DEFAULT_EXE)
    parser.add_argument('--output',type=Path)
    parser.add_argument('--child',type=Path)
    opts = parser.parse_args()
    if opts.child:
        os.environ['TURKCORD_TEST_FLOATING'] = 'visible'
        try:
            opts.child.write_text(json.dumps(verify(opts.exe.resolve(strict=True)),ensure_ascii=False,indent=2),encoding='utf-8')
        except Exception:
            opts.child.write_text(traceback.format_exc(),encoding='utf-8')
            sys.exit(1)
    else:
        with tempfile.TemporaryDirectory(prefix='turkcord-native-call-log-') as folder:
            log = Path(folder) / 'result'
            code = isolated([sys.executable,str(Path(__file__).resolve()),'--exe',str(opts.exe.resolve()),'--child',str(log)])
            result = log.read_text(encoding='utf-8') if log.exists() else 'No result from isolated test'
            print(result)
            if code:
                sys.exit(code)
            if opts.output:
                opts.output.write_text(result + chr(10),encoding='utf-8')
