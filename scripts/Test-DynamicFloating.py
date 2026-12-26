"""Verify the dynamic floating viewer with live synthetic media on an isolated Windows desktop."""
import argparse
from contextlib import ExitStack, contextmanager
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
import time
from urllib.request import urlopen
import uuid

import psutil
import websocket

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('board_qa', HERE / 'Test-SharedWhiteboard.py')
board = importlib.util.module_from_spec(spec)
spec.loader.exec_module(board)
qa = board.qa


def on_isolated_desktop(command, timeout=220):
    """Run only the QA subprocess and its children on a distinct, never-displayed desktop."""
    class Startup(ctypes.Structure):
        _fields_ = [('cb', W.DWORD), ('reserved', W.LPWSTR), ('desktop', W.LPWSTR),
                    ('title', W.LPWSTR),
                    *((name, W.DWORD) for name in ('x', 'y', 'width', 'height', 'charsX', 'charsY', 'fill', 'flags')),
                    ('show', W.WORD), ('count', W.WORD), ('reserved2', ctypes.c_void_p),
                    ('stdin', W.HANDLE), ('stdout', W.HANDLE), ('stderr', W.HANDLE)]

    class Process(ctypes.Structure):
        _fields_ = [('process', W.HANDLE), ('thread', W.HANDLE), ('pid', W.DWORD), ('tid', W.DWORD)]

    user = ctypes.WinDLL('user32', use_last_error=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    name = 'Turkcord-QA-' + uuid.uuid4().hex
    user.CreateDesktopW.restype = W.HANDLE
    desk = user.CreateDesktopW(name, None, None, 0, 0x1ff, None)
    if not desk:
        raise ctypes.WinError(ctypes.get_last_error())
    startup = Startup(cb=ctypes.sizeof(Startup), desktop=name)
    info = Process()
    try:
        line = ctypes.create_unicode_buffer(subprocess.list2cmdline(command))
        if not kernel.CreateProcessW(None, line, None, None, False, 0x08000000, None, None,
                                      ctypes.byref(startup), ctypes.byref(info)):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            process = psutil.Process(info.pid)
            if kernel.WaitForSingleObject(W.HANDLE(info.process), timeout * 1000):
                # Only this test process tree may be stopped. Never enumerate or kill other app instances.
                descendants = process.children(recursive=True) if process.is_running() else []
                for child in reversed(descendants):
                    try:
                        child.terminate()
                    except psutil.NoSuchProcess:
                        pass
                if process.is_running():
                    process.terminate()
                psutil.wait_procs(descendants + [process], timeout=6)
                raise TimeoutError('Isolated floating-window verification exceeded its deadline')
            code = W.DWORD()
            kernel.GetExitCodeProcess(W.HANDLE(info.process), ctypes.byref(code))
            return code.value
        finally:
            kernel.CloseHandle(W.HANDLE(info.thread))
            kernel.CloseHandle(W.HANDLE(info.process))
    finally:
        user.CloseDesktop(W.HANDLE(desk))


def native(parent, name, action, **kwargs):
    request = {'name': name, 'action': action, **kwargs}
    return parent.js('desktop.floatingWindow(' + json.dumps(request) + ')')


def pages(parent):
    address, port = parent.client.sock.getpeername()[:2]
    assert address in ('127.0.0.1', '::1'), 'test debugger must be loopback'
    with urlopen(f'http://127.0.0.1:{port}/json/list', timeout=2) as response:
        return json.load(response)


@contextmanager
def child(parent, name):
    def find():
        for page in pages(parent):
            if not page['url'].endswith('/call-popout.html'):
                continue
            ws = websocket.create_connection(page['webSocketDebuggerUrl'], timeout=8, suppress_origin=True)
            w = qa.qa.Window(ws)
            try:
                w.wait("document.readyState!=='loading'")
                actual = w.js('window.name')
                if actual == name:
                    return w
            except Exception:
                pass
            ws.close()
        return None

    window = qa.eventually(find, 'a real renderer window named ' + name)
    try:
        yield window
    finally:
        window.client.close()


def child_names(parent):
    return parent.js("""[...qaFloatWindows.entries()].filter(([,w])=>w&&!w.closed).map(([name])=>name)""")


def click(w, selector):
    w.wait('!!document.querySelector(' + json.dumps(selector) + ')')
    return w.js('document.querySelector(' + json.dumps(selector) + ').click();true')


def element_rect(w, selector):
    w.wait('!!document.querySelector(' + json.dumps(selector) + ')')
    return w.js("""(selector=>{const r=document.querySelector(selector).getBoundingClientRect();
        return {x:r.x,y:r.y,width:r.width,height:r.height};})(SELECTOR)""".replace('SELECTOR', json.dumps(selector)))


def pointer_drag(w, selector, dx, dy, parent, name, rapid=False):
    rect = element_rect(w, selector)
    x, y = rect['x'] + rect['width']/2, rect['y'] + rect['height']/2
    origin = native(parent,name,'bounds')
    width = w.js('innerWidth')
    scale = origin['width']/width
    start_x, start_y = origin['x'] + x*scale, origin['y'] + y*scale
    w.command('Input.dispatchMouseEvent', type='mousePressed', x=x, y=y, button='left', buttons=1, clickCount=1)
    # A thin dock cannot receive a large CDP move outside its 30-DIP viewport.
    # Use small steps and follow its native origin so each event reaches it.
    steps = max(12, int(max(abs(dx),abs(dy))/8)+1) if min(origin['width'],origin['height'])<65 else 12
    if rapid:
        steps=1
    for i in range(1, steps+1):
        current = native(parent,name,'bounds')
        # Native bounds and screen coordinates use DIPs; CDP client coordinates
        # use the child renderer's CSS pixels, which can inherit app zoom.
        scale = current['width']/w.js('innerWidth')
        w.command('Input.dispatchMouseEvent', type='mouseMoved', x=(start_x + dx*i/steps - current['x'])/scale,
                  y=(start_y + dy*i/steps - current['y'])/scale,
                  button='none', buttons=1, clickCount=0)
        time.sleep(.02 if steps>12 else .012)
    current = native(parent,name,'bounds')
    scale=current['width']/w.js('innerWidth')
    w.command('Input.dispatchMouseEvent', type='mouseReleased', x=(start_x+dx-current['x'])/scale,y=(start_y+dy-current['y'])/scale,
              button='left', buttons=0, clickCount=1)


def capture_pointer_probe(window, name):
    window.js("""(name=>{
      globalThis[name]=[];
      for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','blur']){
        document.addEventListener(type,e=>{
          const t=e.target,trace=globalThis[name];
          if(trace.length<160)trace.push({type:e.type,pointerId:e.pointerId,buttons:e.buttons,
            x:e.screenX,y:e.screenY,cx:e.clientX,cy:e.clientY,
            target:t?.className?.baseVal||String(t?.className||t?.nodeName||'')});
        },true);
      }
      return true;
    })(NAME)""".replace('NAME',json.dumps(name)))


def pointer_screen(window, parent, name, x, y, kind, button='none'):
    bounds=native(parent,name,'bounds')
    viewport=window.js('({width:innerWidth,height:innerHeight})')
    client_x=(x-bounds['x'])*viewport['width']/bounds['width']
    client_y=(y-bounds['y'])*viewport['height']/bounds['height']
    window.command('Input.dispatchMouseEvent',type=kind,x=client_x,y=client_y,
                   button=button,buttons=0 if kind=='mouseReleased' else 1,
                   clickCount=0 if kind=='mouseMoved' else 1)
    return [client_x,client_y]


def drag_preview_out(grid, parent, grid_name, feed, report):
    """Follow the actual new native preview target as the pointer crosses windows."""
    probe=report['detachDragProbe']={}
    capture_pointer_probe(grid,'qaDetachPointer')
    origin=native(parent,grid_name,'bounds')
    selector='[data-feed="'+feed+'"] .floating-tile-content'
    rect=element_rect(grid,selector)
    sx=origin['x']+(rect['x']+rect['width']/2)*origin['width']/grid.js('innerWidth')
    sy=origin['y']+(rect['y']+rect['height']/2)*origin['height']/grid.js('innerHeight')
    area=origin['workArea']
    open_left=origin['x']-area['x']
    open_right=area['x']+area['width']-origin['x']-origin['width']
    direction=-1 if open_left>=open_right else 1
    target_x=(origin['x']-min(240,open_left/2)) if direction<0 else (origin['x']+origin['width']+min(240,open_right/2))
    probe.update(origin=origin,media=rect,start=[sx,sy],destination=[target_x,sy],source=[],preview=[])
    tile_rect=element_rect(grid,'[data-feed="'+feed+'"]')
    probe['originalCellDip']=[tile_rect['width']*origin['width']/grid.js('innerWidth'),tile_rect['height']*origin['height']/grid.js('innerHeight')]
    pointer_screen(grid,parent,grid_name,sx,sy,'mousePressed','left')
    # Crossing the movement threshold lifts the tile to its actual native preview.
    start_x=sx+direction*18
    pointer_screen(grid,parent,grid_name,start_x,sy,'mouseMoved')
    probe['source']=grid.js('qaDetachPointer')
    preview_name=qa.eventually(lambda:next((n for n in child_names(parent) if n.startswith('turkcord-float-tile-')),None),
                               'drag lifts a real native preview before exiting the grid')
    probe['name']=preview_name
    with child(parent,preview_name) as preview:
        preview.wait("document.querySelector('.detached-feed')?.dataset.feed==="+json.dumps(feed))
        capture_pointer_probe(preview,'qaPreviewPointer')
        try:
            probe['previewInitial']=native(parent,preview_name,'bounds')
            steps=max(8,int(abs(target_x-start_x)/32))
            for i in range(1,steps+1):
                x=start_x+(target_x-start_x)*i/steps
                pointer_screen(preview,parent,preview_name,x,sy,'mouseMoved')
                time.sleep(.045)
            pointer_screen(preview,parent,preview_name,target_x,sy,'mouseReleased','left')
            time.sleep(.35)
            probe['previewFinal']=native(parent,preview_name,'bounds')
        finally:
            probe['preview']=preview.js('qaPreviewPointer')
            probe['source']=grid.js('qaDetachPointer')
    return preview_name


def has_native_l_region(parent):
    """Check the true HWND region on the test process and the isolated desktop."""
    user = ctypes.WinDLL('user32', use_last_error=True)
    gdi = ctypes.WinDLL('gdi32', use_last_error=True)
    user.GetWindowRgn.argtypes = [W.HWND, W.HRGN]
    user.GetWindowRgn.restype = ctypes.c_int
    gdi.CreateRectRgn.restype = W.HRGN
    gdi.GetRgnBox.argtypes = [W.HRGN, ctypes.POINTER(W.RECT)]
    gdi.PtInRegion.argtypes = [W.HRGN, ctypes.c_int, ctypes.c_int]
    gdi.DeleteObject.argtypes = [W.HGDIOBJ]
    region_matches = []
    callback_type = ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)

    @callback_type
    def examine(hwnd, _):
        pid = W.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value != parent.process_id or not user.IsWindowVisible(hwnd):
            return True
        region = gdi.CreateRectRgn(0, 0, 0, 0)
        try:
            if user.GetWindowRgn(hwnd, region) != 3:  # COMPLEXREGION
                return True
            bounds = W.RECT()
            gdi.GetRgnBox(region, ctypes.byref(bounds))
            width, height = bounds.right - bounds.left, bounds.bottom - bounds.top
            if width < 100 or height < 100:
                return True
            high_left = bool(gdi.PtInRegion(region,bounds.left+width//4,bounds.top+height//4))
            high_right = bool(gdi.PtInRegion(region,bounds.left+3*width//4,bounds.top+height//4))
            low_left = bool(gdi.PtInRegion(region, bounds.left + width//4, bounds.top + 3*height//4))
            low_right = bool(gdi.PtInRegion(region, bounds.left + 3*width//4, bounds.top + 3*height//4))
            if high_left and high_right and low_left and not low_right:
                region_matches.append({'width':width,'height':height,'topLeft':high_left,'topRight':high_right,'bottomLeft':low_left,'bottomRight':low_right})
        finally:
            gdi.DeleteObject(region)
        return True

    user.EnumWindows(examine, 0)
    return region_matches[0] if region_matches else None


def tiles(window):
    return window.js("[...document.querySelectorAll('.floating-tile[data-feed]')].map(e=>e.dataset.feed)")


def tile_at(window, cell):
    return window.js("document.querySelector('.floating-tile[data-grid-cell=\""+cell+"\"]')?.dataset.feed||null")


def tile_cell(window, feed):
    return window.js('document.querySelector('+json.dumps('.floating-tile[data-feed="'+feed+'"]')+')?.dataset.gridCell||null')


def tile_pin(window, feed):
    selector='[data-feed="'+feed+'"] [data-float-action=tile-pin]'
    click(window,selector)
    return window.js('document.querySelector('+json.dumps(selector)+')?.getAttribute("aria-pressed")')


def revisit_grid(parent, grid, grid_name):
    previous=parent.js("desktop.windowVisibility().then(s=>s.revision)")
    click(grid,'[data-float-action=return]')
    qa.eventually(lambda:parent.js("desktop.windowVisibility().then(s=>s.visible&&s.revision>"+str(previous)+")") and not native(parent,grid_name,'bounds')['visible'],
                  'return to call restores native parent and hides its floating view')
    parent.js("desktop.windowAction('minimize')")
    qa.eventually(lambda:native(parent,grid_name,'bounds')['visible'],'native minimize returns to floating grid')
    grid.wait("document.querySelector('#floating-call')?.dataset.mode==='grid'")


def set_grid_layout(grid, name):
    click(grid,'[data-float-action=layout]')
    click(grid,'[data-layout-preset="'+name+'"]')


def settle_tile(window,feed):
    selector='.floating-tile[data-feed="'+feed+'"]'
    window.wait("!!document.querySelector("+json.dumps(selector)+")&&!document.querySelector("+json.dumps(selector)+").getAnimations().some(a=>a.playState==='running')")


def live_video_count(window):
    return window.js("[...document.querySelectorAll('.floating-tile video')].filter(v=>v.srcObject?.active && v.videoWidth>0).length")


def context_menu(grid, selector):
    grid.js("""(selector=>{
        const target=document.querySelector(selector),r=target.getBoundingClientRect();
        target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,
          clientX:r.left+r.width/2,clientY:r.top+r.height/2}));
    })(SELECTOR)""".replace('SELECTOR', json.dumps(selector)))
    grid.wait("!!document.querySelector('.float-feed-menu')")


def verify_hidden_feeds(grid, peer):
    camera, screen = peer + ':camera', peer + ':screen'
    original = set(tiles(grid))
    for key in (camera, screen):
        context_menu(grid, '.floating-tile[data-feed="' + key + '"]')
        click(grid, '[data-float-action=hide-feed]')
        qa.eventually(lambda: key not in tiles(grid), 'only the requested feed is hidden')
        if key == camera:
            assert screen in tiles(grid)
    assert set(tiles(grid)) == original - {camera, screen}
    context_menu(grid, '.float-cell-empty')
    assert grid.js("document.querySelectorAll('[data-float-action=restore-feed]').length") == 2
    click(grid, '[data-float-action=restore-feed][data-feed="' + screen + '"]')
    assert screen in tiles(grid) and camera not in tiles(grid)
    context_menu(grid, '.float-cell-empty')
    click(grid, '[data-float-action=restore-feed][data-feed="' + camera + '"]')
    qa.eventually(lambda: set(tiles(grid)) == original and live_video_count(grid) == 4,
                  'all original video tracks are visible again')


def set_transparency(grid, controls, percent):
    click(grid, controls + ' [data-float-action=transparency]')
    return grid.js("""(([controls,percent])=>{
        const input=document.querySelector(controls+' input[type=range]');
        const previous=Number(input.value);
        input.value=percent;
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.dispatchEvent(new Event('change',{bubbles:true}));
        input.blur();
        return previous;
    })(VALUES)""".replace('VALUES', json.dumps([controls, percent])))


def run(exe, report):
    grid_name = 'turkcord-float-grid'
    with tempfile.TemporaryDirectory(prefix='turkcord-floating-qa-') as tmp, ExitStack() as stack:
        base = Path(tmp)
        pw = secrets.token_urlsafe(27)
        a, b = [stack.enter_context(qa.opened(exe, base/name, name, pw)) for name in ('float.owner', 'float.peer')]
        for w in (a, b):
            w.js("import('./calls.js').then(m=>{if(m.floatingViewer.enabled())m.floatingViewer.toggleEnabled()})")
        # Observe the actual native windows opened by production code. No UI or stream mocks here.
        a.js("""globalThis.qaFloatWindows=new Map();{
          const real=window.open.bind(window);window.open=(...args)=>{
            const result=real(...args);if(result)qaFloatWindows.set(args[1],result);return result;
          };
        } true""")
        room = board.voice_room(a, [b])
        board.join(a, room)
        board.join(b, room)
        qa.eventually(lambda: a.js("qaBoardLinks.some(p=>p.connectionState==='connected')")
                      and b.js("qaBoardLinks.some(p=>p.connectionState==='connected')"), 'two voice peers connected', 40)
        for w in (a, b):
            click(w, '.call-dock [aria-label="Kamera"]')
            w.wait("""!!document.querySelector('[data-feed="self:camera"] video')?.videoWidth""")
            board.share_synthetic(w)
        board.wait_screen(a, board.member(a, b))
        board.wait_screen(b, board.member(b, a))
        a.wait("!!document.querySelector(" + json.dumps('[data-feed="' + board.member(a,b) + ':camera"] video') + ")?.videoWidth")
        # A generated local audio tone permits observation of real inbound RTP
        # speaking levels. QA app processes are launch-muted, so no user hears it.
        b.js("""(async scope=>{
          const {call}=await import('./calls.js'),{localCall}=await import('./peer-runtime.js');
          const ctx=new AudioContext(),osc=ctx.createOscillator(),gain=ctx.createGain(),dest=ctx.createMediaStreamDestination();
          osc.frequency.value=500;gain.gain.value=.15;osc.connect(gain);gain.connect(dest);
          await ctx.resume();osc.start();globalThis.qaTone={ctx,osc};
          localCall(scope,{voice:dest.stream.getAudioTracks()[0],camera:call.camera.getVideoTracks()[0],
            screen:call.shared.getVideoTracks()[0]});return true;
        })(SCOPE)""".replace('SCOPE',json.dumps(board.local_scope(b,room))))
        speaking=[]
        for _ in range(5):
            speaking.extend(a.js("import('./peer-runtime.js').then(m=>m.otherCallers().map(p=>p.speaking))") or [])
            time.sleep(.2)
        if not any(isinstance(v,(float,int)) and v>=.02 for v in speaking):
            extra=qa.eventually(lambda:a.js("import('./peer-runtime.js').then(m=>m.otherCallers().map(p=>p.speaking).filter(v=>v>=.02))") or None,
                                'generated peer audio yields measurable speaking activity',15)
            speaking.extend(extra)
        report['syntheticToneRemoteSpeakingLevels']=speaking
        report['passed'].append('A generated audio tone on a real WebRTC track produces nonzero remote speaking levels for active-speaker ordering.')
        assert grid_name not in child_names(a), 'disabled floating preference must prevent automatic windows'
        # A manual shortcut is independent of the auto-open preference. Inject
        # input only into this test renderer, never into the user's desktop.
        a.js("""import('./media-engine.js').then(m=>m.updateMediaPreferences({
            floatingShortcutEnabled:true,floatingShortcut:'Control+Alt+Shift+F9'}))""")
        assert a.js("desktop.setFloatingShortcut('Control+Alt+Shift+F9')"), 'native shortcut registration'
        def toggle_window():
            for kind in ('keyDown', 'keyUp'):
                a.command('Input.dispatchKeyEvent',type=kind,code='F9',key='F9',modifiers=11,windowsVirtualKeyCode=120)
        toggle_window()
        qa.eventually(lambda: grid_name in child_names(a), 'shortcut opens floating viewer')
        with child(a,grid_name) as shortcut_viewer:
            shortcut_viewer.wait("!!document.querySelector('.float-bar')")
            time.sleep(.4)
            toggle_window()
        qa.eventually(lambda: grid_name not in child_names(a), 'shortcut closes floating viewer')
        a.js("import('./media-engine.js').then(m=>m.updateMediaPreferences({floatingShortcutEnabled:false}))")
        assert a.js("import('./calls.js').then(m=>!m.floatingViewer.enabled())")
        report['passed'].append('A configured shortcut toggles the viewer without changing automatic opening.')
        # Explicit manual popout of a selected non-default live feed should honor that selection
        # without implicitly pinning or persisting a cell preference.
        a.js("window.dispatchEvent(new Event('focus'));import('./calls.js').then(m=>{if(!m.floatingViewer.enabled())m.floatingViewer.toggleEnabled()})")
        selected=board.member(a,b)+':screen'
        click(a,'[data-feed="'+selected+'"] .feed-hit')
        a.wait('!!document.querySelector('+json.dumps('.call-spotlight[data-feed="'+selected+'"]')+')')
        click(a,'.popout-call')
        qa.eventually(lambda:grid_name in child_names(a),'selected feed opens manual native floating viewer')
        with child(a,grid_name) as manual_grid:
            qa.eventually(lambda:tile_at(manual_grid,'0:0')==selected,'selected feed is placed temporarily in first free cell')
            assert manual_grid.js('document.querySelector('+json.dumps('[data-feed="'+selected+'"] [data-float-action=tile-pin]')+').getAttribute("aria-pressed")')=='false'
            remote_board = board.member(b,a)+':screen'
            click(a,'[data-whiteboard-toggle]')
            qa.eventually(lambda: board.same_objects((a,b),('self:screen',remote_board),0),
                          'sharer and viewer see the open whiteboard')
            click(manual_grid,'[data-float-action=close]')
        qa.eventually(lambda:grid_name not in child_names(a),'manual viewer closes')
        qa.eventually(lambda: not board.whiteboard_state(a,'self:screen') and not board.whiteboard_state(b,remote_board),
                      'closing the main floating viewer ends drawing for both peers')
        assert b.js("!!document.querySelector(" + json.dumps('[data-feed="'+remote_board+'"] video') + ")?.videoWidth")
        report['passed'].append('Closing the sharer’s floating window stops drawing on both ends while sharing continues.')
        click(a,'.call-spotlight .feed-hit')
        a.wait("!!document.querySelector('.call-grid')")
        report['passed'].append('A manually opened floating window prioritizes the selected camera/share in its first free cell without pinning it.')
        a.js("window.dispatchEvent(new Event('focus'));import('./calls.js').then(m=>{if(!m.floatingViewer.enabled())m.floatingViewer.toggleEnabled()})")
        assert grid_name not in child_names(a), 'a focused call view should keep the automatic viewer hidden'
        a.js("desktop.windowAction('minimize')")
        qa.eventually(lambda: grid_name in child_names(a), 'a live floating grid opens on native minimize')
        report['passed'].append('A real signed two-peer call with four live camera/screen tracks opens a native floating grid automatically when the main window minimizes.')
        with child(a, grid_name) as grid:
            grid.wait("document.querySelector('#floating-call')?.dataset.mode==='grid'")
            def tracks():
                return grid.js("""(() => {
                    const body = document.querySelector('[data-visible-count]');
                    return body && [+body.dataset.rows, +body.dataset.columns, +body.dataset.visibleCount];
                })()""")
            qa.eventually(lambda: tracks() == [1, 3, 3], 'Auto starts with one row of three live feeds')
            start = native(a, grid_name, 'bounds')
            # Grow toward the free space, since the default window opens near the bottom right.
            north = '.float-resize-handle[data-resize-direction=n]'
            west = '.float-resize-handle[data-resize-direction=w]'
            pointer_drag(grid, west, -220, 0, a, grid_name)
            qa.eventually(lambda: tracks() == [1, 4, 4], 'a wider Auto grid reveals the fourth live feed')
            pointer_drag(grid, west, native(a, grid_name, 'bounds')['width'] - start['width'], 0, a, grid_name)
            qa.eventually(lambda: tracks() == [1, 3, 3], 'narrowing Auto restores three columns')
            pointer_drag(grid, north, 0, -225, a, grid_name)
            qa.eventually(lambda: tracks() == [2, 2, 4], 'a taller Auto grid adds a second row')
            report['passed'].append('Auto starts with three cameras or shares across and adapts to both horizontal and vertical mouse resizes.')
            click(grid, '[data-float-action=layout]')
            click(grid, '[data-layout-preset="1x1"]')
            qa.eventually(lambda: len(tiles(grid)) == 1, 'one-cell layout limits displayed feeds')
            click(grid, '[data-float-action=layout]')
            click(grid, '[data-layout-preset="2x2"]')
            qa.eventually(lambda: len(tiles(grid)) == 4 and live_video_count(grid) == 4, 'four actual video tracks in 2x2 grid', 30)
            report['passed'].append('Grid presets change the number of visible feeds from one to four without stopping the call.')
            peer = board.member(a, b)
            speaker = '.floating-tile.speaking[data-feed="' + peer + ':camera"] .float-tile-controls'
            grid.wait("""(()=>{const row=document.querySelector(SELECTOR);
                return row && row.querySelector('.float-tile-name').textContent && getComputedStyle(row).opacity==='1';
            })()""".replace('SELECTOR', json.dumps(speaker)))
            verify_hidden_feeds(grid, peer)
            share = '.floating-tile[data-feed="' + peer + ':screen"]'
            context_menu(grid, share)
            click(grid, '[data-float-action=stop-watching]')
            grid.wait("!!document.querySelector(" + json.dumps(share + " .stream-watch") + ")")
            assert live_video_count(grid) == 3, 'Only the chosen stream should stop'
            a.wait("!!document.querySelector(" + json.dumps('[data-feed="' + peer + ':screen"] .stream-watch') + ")")
            click(grid, share + " .stream-watch")
            qa.eventually(lambda: live_video_count(grid) == 4, 'floating watch button resumes only this stream')
            report['passed'].append('Watch and stop controls agree between the floating window and voice channel.')
            report['passed'].append('Active speaker names are visible and camera and screen can be hidden and restored independently.')
            assert set_transparency(grid, '.float-bar', 60) == 0
            grid.command('Input.dispatchMouseEvent', type='mouseMoved', x=50, y=60, button='none', buttons=0)
            time.sleep(4)
            assert grid.js("getComputedStyle(document.querySelector('.float-bar')).opacity") == '1'
            grid.wait("getComputedStyle(document.querySelector('.float-bar')).opacity==='0.4'")
            assert live_video_count(grid) == 4
            grid.command('Input.dispatchMouseEvent', type='mouseMoved', x=35, y=15, button='none', buttons=0)
            grid.wait("getComputedStyle(document.querySelector('.float-bar')).opacity==='1'")
            report['passed'].append('The expanded bar fades after idle and pointer entry restores its opacity without interrupting video.')
            assert not grid.js("!!document.querySelector('[data-float-action=sources]')"), 'obsolete All Views button remains'
            assert not grid.js("!!document.querySelector('[data-float-action=pin-top]')"), 'pin must lock a tile, not toggle native z-order'
            collapse_icon=grid.js("document.querySelector('[data-float-action=collapse] .float-icon')?.style.getPropertyValue('--icon')")
            assert collapse_icon and 'chevron' in collapse_icon, collapse_icon
            report['passed'].append('The extra All Views and always-on-top buttons are removed; the former chevron icon collapses the grid.')
            # The annotation overlay remains mounted on the independent native document.
            settle_tile(grid,'self:screen')
            click(a,'[data-whiteboard-toggle]')
            remote_key=board.member(b,a)+':screen'
            qa.eventually(lambda:board.same_objects((a,b),('self:screen',remote_key),0),
                          'board opened from sharer while floating grid is live')
            collapse=board.overlay(grid,'self:screen')+' .wb-collapse'
            if grid.js("document.querySelector("+json.dumps(collapse)+").getAttribute('aria-expanded')==='false'"):
                click(grid,collapse)
            board.choose_tool(grid,'self:screen','line')
            if grid.js("document.querySelector("+json.dumps(collapse)+").getAttribute('aria-expanded')==='true'"):
                click(grid,collapse)
            canvas=board.canvas_bounds(grid,'self:screen')
            grid.js("""globalThis.qaBoardMouse=[];for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])
                document.addEventListener(type,e=>{if(qaBoardMouse.length<30)qaBoardMouse.push({type,cls:String(e.target.className),button:e.button,
                  clientX:e.clientX,clientY:e.clientY,screenX:e.screenX,screenY:e.screenY});},true);true""")
            hit=grid.js("""(rec=>{
              const {x,y,width,height}=rec;
              const el=document.elementFromPoint(x+width*.25,y+height*.68);
              const bar=document.querySelector('[data-feed="self:screen"] .wb-toolbar')?.getBoundingClientRect();
              return {target:el?.className,tag:el?.tagName,toolbar:bar&&{x:bar.x,y:bar.y,width:bar.width,height:bar.height},focused:document.hasFocus()};
            })(RECT)""".replace('RECT',json.dumps(canvas)))
            board.mouse(grid,'mousePressed',canvas,(.25,.68))
            # Native inactive windows do not always retain DOM pointer capture.
            # Force its loss when Chromium granted it to exercise the document fallback.
            released_capture=grid.js("""(()=>{const c=document.querySelector('[data-feed="self:screen"] .wb-canvas');
                const held=c.hasPointerCapture(1);if(held)c.releasePointerCapture(1);return held;})()""")
            for i in range(1,7):
                board.mouse(grid,'mouseMoved',canvas,(.25+i*.25/6,.68+i*.15/6))
            board.mouse(grid,'mouseReleased',canvas,(.5,.83))
            time.sleep(.65)
            report['floatingDrawingProbe']={'canvas':canvas,'hit':hit,'releasedNativePointerCapture':released_capture,'events':grid.js('qaBoardMouse'),
              'ownerObjects':len(board.objects(board.whiteboard_state(a,'self:screen'))),
              'viewerObjects':len(board.objects(board.whiteboard_state(b,remote_key)))}
            qa.eventually(lambda:board.same_objects((a,b),('self:screen',remote_key),1),
                          'drawing from the floating window reaches the other desktop peer',10)
            assert not any(name.startswith('turkcord-float-tile-') for name in child_names(a)), 'whiteboard ink gesture detached the underlying tile'
            click(a,'[data-whiteboard-toggle]')
            qa.eventually(lambda:not board.whiteboard_state(a,'self:screen') and not board.whiteboard_state(b,remote_key),
                          'closing board clears shared session even while grid is shown')
            report['passed'].append('A drawing entered inside the native floating window is visible on the real remote peer’s shared whiteboard; the sharer can clear it from the main call controls.')
            # Auto mode should vary visible cell count when the native window is resized.
            click(grid, '[data-float-action=layout]')
            click(grid, '[data-layout-preset=auto]')
            grid.js("""globalThis.qaResizePointer=[];
              for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture']){
                document.addEventListener(type,e=>{
                  if(qaResizePointer.length<60)qaResizePointer.push({type,cls:String(e.target.className),button:e.button,
                    screenX:e.screenX,screenY:e.screenY,clientX:e.clientX,clientY:e.clientY});
                },true);
              }true""")
            expanded = native(a,grid_name,'bounds')
            corner = element_rect(grid,'.float-resize-handle')
            pointer_drag(grid,'.float-resize-handle',218-expanded['width'],155-expanded['height'],a,grid_name)
            time.sleep(.8)
            report['adaptiveResize'] = {'initial':expanded,'corner':corner,'resized':native(a,grid_name,'bounds'),
                'count':len(tiles(grid)),'viewport':grid.js('({width:innerWidth,height:innerHeight})'),
                'events':grid.js('qaResizePointer')}
            qa.eventually(lambda: len(tiles(grid))==1,'auto layout adapts to a small native window',8)
            small=native(a,grid_name,'bounds')
            pointer_drag(grid,'.float-resize-handle',max(320,expanded['width']-small['width']),max(220,expanded['height']-small['height']),a,grid_name)
            qa.eventually(lambda: len(tiles(grid))>=3,'auto layout expands to accommodate additional live feeds')
            report['passed'].append('Dragging the native corner in Auto layout changes the number of displayed live feeds responsively.')
            click(grid,'[data-float-action=grid-lock]')
            grid.wait("document.querySelector('#floating-call')?.dataset.pinned==='true'")
            assert grid.js("document.querySelector('.float-resize-handle').hidden")
            locked_grid=native(a,grid_name,'bounds')
            pointer_drag(grid,'.float-window-grip',-80,-50,a,grid_name)
            time.sleep(.2)
            still=native(a,grid_name,'bounds')
            assert all(abs(still[k]-locked_grid[k])<=2 for k in ('x','y','width','height')),(locked_grid,still)
            click(grid,'[data-float-action=grid-lock]')
            grid.wait("document.querySelector('#floating-call')?.dataset.pinned==='false'")
            pointer_drag(grid,'.float-window-grip',-36,-24,a,grid_name)
            qa.eventually(lambda:abs(native(a,grid_name,'bounds')['x']-still['x'])>10,'unpin allows native grid movement')
            report['passed'].append('Grid pin locks native window placement; unpin allows movement. Always-on-top is no longer a pin action.')
            # Pin fixes each current cell independently, including while another speaker changes activity.
            set_grid_layout(grid,'2x2')
            qa.eventually(lambda:len(tiles(grid))==4,'all feeds visible for stable cell pin test')
            prior={cell:tile_at(grid,cell) for cell in ('0:0','1:0','0:1','1:1')}
            assert all(prior.values()), prior
            pin_key,second_pin=prior['1:1'],prior['1:0']
            assert tile_pin(grid,pin_key)=='true'
            assert tile_pin(grid,second_pin)=='true'
            qa.eventually(lambda:tile_at(grid,'1:1')==pin_key and tile_at(grid,'1:0')==second_pin,'both pins retain their original cells')
            # The generated remote microphone transitions from active to silent on its real RTP track.
            b.js("qaTone.osc.stop(); true")
            quiet=qa.eventually(lambda:a.js("import('./peer-runtime.js').then(m=>m.otherCallers().every(p=>(Number(p.speaking)||0)<.02))"),
                                'remote generated audio track becomes silent',12)
            time.sleep(.8)
            assert quiet and tile_at(grid,'1:1')==pin_key and tile_at(grid,'1:0')==second_pin
            report['pinnedCells']={'before':prior,'afterSpeakingChange':{cell:tile_at(grid,cell) for cell in prior},'remoteBecameSilent':quiet}
            revisit_grid(a,grid,grid_name)
            assert tile_at(grid,'1:1')==pin_key and tile_at(grid,'1:0')==second_pin,'pinned cells changed on revisit'
            report['passed'].append('Pinning two distinct live tiles preserves their exact original cells through changed speaking activity and window revisit.')
            assert tile_pin(grid,pin_key)=='false'
            assert tile_pin(grid,second_pin)=='false'
            revisit_grid(a,grid,grid_name)
            qa.eventually(lambda:set(tiles(grid))==set(prior.values()) and live_video_count(grid)==4,
                          'all four live feeds remain visible after unpin and return')
            report['passed'].append('Unpinning a tile does not hide it, even after returning to the main call and minimizing again.')
            # Custom L shape = top left, top right, bottom left, excluding bottom right.
            click(grid, '[data-float-action=layout]')
            grid.wait("document.querySelectorAll('.float-pattern-grid [data-grid-cell]').length===64")
            click(grid, '[data-float-action=clear-layout]')
            for position in ('0:0', '1:0', '0:1', '1:1'):
                selector = '.float-pattern-grid [data-grid-cell="' + position + '"]'
                grid.wait('!!document.querySelector('+json.dumps(selector)+')')
                selected = grid.js('document.querySelector(' + json.dumps(selector) + ').dataset.selected==="true"')
                wanted = position != '1:1'
                if selected != wanted:
                    board.physical_click(grid, selector)
            click(grid, '[data-float-action=apply-layout]')
            qa.eventually(lambda: len(tiles(grid)) == 3, 'L-shaped grid has three occupied video cells')
            report['nativeRegion'] = qa.eventually(lambda:has_native_l_region(a),'Windows region excludes bottom-right cell')
            # Change the normal local appearance preference, then re-open the native viewer.
            a.js("import('./settings-store.js').then(m=>m.savePreferences({zoom:125}))")
            revisit_grid(a,grid,grid_name)
            report['nativeRegionAfterRevisit']=qa.eventually(lambda:has_native_l_region(a),'L region remains physically shaped after hide/show with main app zoom changed')
            report['zoomVerification']={'mainAppPreference':a.js("import('./settings-store.js').then(m=>m.getPreferences().zoom)"),
              'floatingViewport':grid.js('({width:innerWidth,height:innerHeight,devicePixelRatio})')}
            shape_before=native(a,grid_name,'bounds')
            # Resize inward from the actual shape corner (there is no visual tile in the missing quarter).
            handle=element_rect(grid,'.float-resize-handle')
            pointer_drag(grid,'.float-resize-handle',-72,-40,a,grid_name)
            shape_after=qa.eventually(lambda:(v if (v:=native(a,grid_name,'bounds'))['width']<shape_before['width'] else None),'native custom shape resizes')
            report['nativeRegionAfterResize']=qa.eventually(lambda:has_native_l_region(a),'L region remains physically shaped after resize')
            report['shapeGeometryDip']={'before':shape_before,'after':shape_after,'handle':handle,'rendererViewport':grid.js('({width:innerWidth,height:innerHeight,zoom:devicePixelRatio})')}
            report['passed'].append('The custom grid has a true native L window region whose missing bottom-right corner is excluded by Win32, retained after hide/show and resize.')
            # Drag a grid tile into an independent native window.
            first = next((feed for feed in tiles(grid) if feed.endswith(':camera')),tiles(grid)[0])
            settle_tile(grid,first)
            detached_name=drag_preview_out(grid,a,grid_name,first,report)
            qa.eventually(lambda: detached_name in child_names(a) and first not in tiles(grid),
                          'dropping outside commits the native detached window')
            with child(a, detached_name) as detached:
                detached.wait("document.querySelector('.detached-feed')?.dataset.feed===" + json.dumps(first))
                detached.wait("!!document.querySelector('.detached-feed video')?.videoWidth")
                before = native(a, detached_name, 'bounds')
                assert not detached.js("!!document.querySelector('.float-single-bar')"), 'detached video must not have a dedicated title bar'
                for action in ('tile-pin','close','reattach'):
                    assert detached.js('!!document.querySelector('+json.dumps('[data-float-action='+action+']')+')'),action
                viewport=detached.js('({width:innerWidth,height:innerHeight})')
                content=element_rect(detached,'.detached-feed .floating-tile-content')
                assert content['width']>=viewport['width']*.94 and content['height']>=viewport['height']*.94, (viewport,content)
                detached.command('Input.dispatchMouseEvent',type='mouseMoved',x=content['x']+content['width']/2,y=content['y']+content['height']/2,button='none',buttons=0)
                detached.wait("Number(getComputedStyle(document.querySelector('.float-tile-controls')).opacity)>.8")
                report['detachedHoverControlsVisible']=True
                original=report['detachDragProbe']['originalCellDip']
                ratios=[before['width']/original[0],before['height']/original[1]]
                report['detachedSizeVsCell']={'originalDip':original,'detachedDip':[before['width'],before['height']],'ratios':ratios,'viewportCss':viewport,'contentCss':content}
                assert all(.90<=r<=1.33 for r in ratios),ratios
                report['passed'].append('Dragging on the video surface lifts a nearby-sized detached window with full-window media and overlaid controls, without a dedicated title bar.')
                assert tile_pin(detached,first)=='true'
                assert detached.js("document.querySelector('.float-resize-handle').hidden && document.querySelector('[data-float-action=reattach]').disabled")
                pinned=native(a,detached_name,'bounds')
                pointer_drag(detached,'.detached-feed .floating-tile-content',75,35,a,detached_name)
                time.sleep(.35)
                locked=native(a,detached_name,'bounds')
                assert all(abs(locked[k]-pinned[k])<=2 for k in ('x','y','width','height')),(pinned,locked)
                assert tile_pin(detached,first)=='false'
                report['passed'].append('Pinning a detached video locks its native position; unpinning re-enables media-surface interactions.')
                pointer_drag(detached, '.float-resize-handle', 92, 48,a,detached_name)
                after = qa.eventually(lambda: (v if (v := native(a, detached_name, 'bounds'))['width'] > before['width'] else None),
                                      'individual native tile resizes')
                report['detachedResizeDip'] = [[before['width'], before['height']], [after['width'], after['height']]]
                # Move the tile to the main grid's native centre. Pointer release inside snaps it back.
                target = native(a, grid_name, 'bounds')
                current = native(a, detached_name, 'bounds')
                dx = target['x'] + target['width']/4 - (current['x'] + current['width']/2)
                dy = target['y'] + 35 + (target['height']-35)/4 - (current['y'] + current['height']/2)
                capture_pointer_probe(detached,'qaReattachPointer')
                report['reattachProbe']={'grid':target,'before':current,'requestedDelta':[dx,dy],'visibleTilesBefore':tiles(grid),'feed':first}
                pointer_drag(detached, '.detached-feed .floating-tile-content', dx, dy,a,detached_name)
                time.sleep(.65)
                children=child_names(a)
                report['reattachProbe'].update(childrenAfter=children,visibleTilesAfter=tiles(grid))
                if detached_name in children:
                    report['reattachProbe'].update(nativeAfter=native(a,detached_name,'bounds'),events=detached.js('qaReattachPointer'))
            qa.eventually(lambda: detached_name not in child_names(a) and first in tiles(grid), 'tile snaps back into grid')
            report['passed'].append('Dragging a tile outside creates a real independent live video window. Resizing changes its native DIP bounds; dropping predominantly inside the grid reattaches it.')
            # Explicitly detach another tile, then close only that detached child.
            second = tiles(grid)[0]
            click(grid, '[data-feed="' + second + '"] [data-float-action=detach]')
            another = qa.eventually(lambda: next((n for n in child_names(a) if n.startswith('turkcord-float-tile-')), None),
                                    'explicit independent tile')
            with child(a, another) as detached:
                click(detached, '[data-float-action=close]')
            qa.eventually(lambda: another not in child_names(a) and grid_name in child_names(a), 'closing tile preserves main grid')
            report['passed'].append('An independently detached tile has its own close button; the main grid stays open.')
            # Collapse and drag the thin dock to the left edge.
            full = native(a, grid_name, 'bounds')
            click(grid, '[data-float-action=collapse]')
            grid.wait("document.querySelector('#floating-call')?.dataset.mode==='dock'")
            dock = qa.eventually(lambda: (v if min((v := native(a, grid_name, 'bounds'))['width'], v['height']) < 65 else None),
                                'animated native window shrinks to thin movable dock')
            grip = '.float-dock-grip'
            capture_pointer_probe(grid,'qaDockPointer')
            edge_x = dock['workArea']['x'] + 2
            # Select an unambiguous point at the middle of the left edge, away
            # from top/bottom corners where a closer edge wins docking.
            target_y = dock['workArea']['y'] + (dock['workArea']['height']-dock['height'])/2
            report['dockDragProbe']={'initial':dock,'edgeBefore':grid.js("document.querySelector('.float-dock')?.dataset.edge"),
              'target':[edge_x,target_y],'grip':element_rect(grid,grip)}
            pointer_drag(grid, grip, edge_x-dock['x'], target_y-dock['y'],a,grid_name)
            time.sleep(.5)
            report['dockDragProbe'].update(final=native(a,grid_name,'bounds'),edgeAfter=grid.js("document.querySelector('.float-dock')?.dataset.edge"),events=grid.js('qaDockPointer'))
            qa.eventually(lambda: grid.js("document.querySelector('.float-dock')?.dataset.edge==='left'"), 'thin dock snaps to left edge')
            vertical = native(a, grid_name, 'bounds')
            assert vertical['height'] > vertical['width'] and abs(vertical['x'] - vertical['workArea']['x']) <= 5
            assert set_transparency(grid, '.float-dock-controls', 100) == 60
            grid.command('Input.dispatchMouseEvent', type='mouseMoved', x=100, y=30, button='none', buttons=0)
            grid.wait("getComputedStyle(document.querySelector('.float-dock')).opacity==='0'")
            grid.command('Input.dispatchMouseEvent', type='mouseMoved', x=12, y=15, button='none', buttons=0)
            grid.wait("getComputedStyle(document.querySelector('.float-dock')).opacity==='1'")
            assert set_transparency(grid, '.float-dock-controls', 0) == 100
            report['passed'].append('The vertical dock can fade completely, reappear on hover and return to opaque.')
            click(grid, '[data-float-action=expand]')
            qa.eventually(lambda: grid.js("document.querySelector('#floating-call')?.dataset.mode==='grid'"), 'expanded grid restores')
            qa.eventually(lambda: grid.js("document.querySelector('.floating-grid')?.dataset.columns==='2'"), 'custom grid retained after expansion')
            report['dockDip'] = {'expanded': [full['width'], full['height']], 'collapsed': [dock['width'], dock['height']],
                                 'snappedVertical': [vertical['width'], vertical['height']]}
            report['passed'].append('Collapse animates the shaped grid to a thin dock, left-edge dragging snaps to a vertical bar, and expand restores the custom layout.')
            click(grid,'[data-float-action=return]')
            qa.eventually(lambda:a.js("desktop.windowVisibility().then(s=>s.visible)") and not native(a,grid_name,'bounds')['visible'],
                          'return to call restores the main app and hides the automatic grid')
            report['passed'].append('The native return control restores the main application window and hides its floating grid.')
            # The compact dock has a separate X control and can outlive a fold
            # of the desktop brush palette. Closing it must end the same board.
            a.js("desktop.windowAction('minimize')")
            qa.eventually(lambda: native(a,grid_name,'bounds')['visible'], 'show grid before drawing')
            click(a,'[data-whiteboard-toggle]')
            qa.eventually(lambda: board.same_objects((a,b),('self:screen',remote_board),0),
                          'drawing visible before collapsing the grid')
            click(grid, '[data-float-action=collapse]')
            grid.wait("document.querySelector('#floating-call')?.dataset.mode==='dock'")
            assert board.whiteboard_state(b,remote_board), 'collapsing should not end drawing'
            click(grid,'.float-dock-controls [data-float-action=close]')
        qa.eventually(lambda: not board.whiteboard_state(a,'self:screen') and not board.whiteboard_state(b,remote_board),
                      'compact close must end the shared whiteboard')
        qa.eventually(lambda: grid_name not in child_names(a), 'compact window stays closed')
        report['passed'].append('The collapsed dock also ends drawing for both peers when closed.')
        a.js("import('./calls.js').then(m=>m.endCall())")
        qa.eventually(lambda: not child_names(a), 'ending the call closes every floating native window')
        assert not a.js("import('./calls.js').then(m=>m.call.active)")
        report['passed'].append('Ending the call releases the dynamic viewer and closes every related native grid/window.')
        stored = a.js("JSON.parse(localStorage.getItem('turkcord.v1.floatingCall'))")
        assert isinstance(stored, dict) and stored.get('viewerEnabled') is True
        report['persistentPreference'] = True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.qa.DEFAULT_EXE)
    parser.add_argument('--output', type=Path, default=Path(tempfile.gettempdir())/'turkcord-peer-dynamic-floating.json')
    parser.add_argument('--child', type=Path)
    options = parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    if options.child:
        os.environ['TURKCORD_TEST_FLOATING'] = 'visible'
        report = {'scope': 'Isolated never-displayed Windows desktop, two disposable packaged profiles, real Iroh/WebRTC, generated video and fake media devices. No personal desktop capture or global mouse input.', 'passed': []}
        try:
            run(options.exe.resolve(strict=True), report)
            report['result'] = 'pass'
        except Exception as error:
            report['result'] = 'failed'
            report['failure'] = str(error)
            import traceback
            report['traceback'] = traceback.format_exc()
        finally:
            options.child.write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
        sys.exit(0 if report['result'] == 'pass' else 1)
    else:
        with tempfile.TemporaryDirectory(prefix='turkcord-floating-report-') as folder:
            temp_result = Path(folder) / 'result.json'
            code = on_isolated_desktop([sys.executable, str(Path(__file__).resolve()), '--exe',
                                        str(options.exe.resolve()), '--child', str(temp_result)])
            if not temp_result.is_file():
                raise RuntimeError('No report from isolated floating verification')
            report = temp_result.read_text(encoding='utf-8')
            options.output.write_text(report, encoding='utf-8')
            print(report)
            sys.exit(code)
