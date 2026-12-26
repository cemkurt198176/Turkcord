"""Targeted native floating settings, share visibility and preference lifecycle checks."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('resize_qa', HERE / 'Test-FloatingMoveResize.py')
resize = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resize)
floating, qa, board = resize.floating, resize.qa, resize.board
GRID = resize.GRID
KEYS = ('x', 'y', 'width', 'height')
CELLS = ['1:0', '2:0', '1:1', '2:1', '1:2', '2:2']
PATTERN = {'columns': 5, 'rows': 3, 'cells': CELLS}
LEGACY = {'x': 200, 'y': 120, 'width': 1000, 'height': 400}
SCREEN = '[data-feed="self:screen"]'
MENU_LABEL = 'Kayan pencereyi aktifleştir'


def check(report, label, condition):
    resize.check(report, label, condition)


def bounds(a):
    actual = floating.native(a, GRID, 'bounds')
    return {key: actual[key] for key in KEYS}


def same(one, two, tolerance=4):
    return all(abs(one[k]-two[k]) <= tolerance for k in KEYS)


def register_windows(a):
    a.js("""globalThis.qaFloatWindows=new Map();{
        const real=window.open.bind(window);window.open=(...args)=>{const w=real(...args);if(w)qaFloatWindows.set(args[1],w);return w;};
    }true""")


def grid_visible(a):
    if GRID not in floating.child_names(a):
        return False
    try:
        return floating.native(a, GRID, 'bounds')['visible']
    except RuntimeError:
        return False


def wait_visible(a, description, visible=True):
    qa.eventually(lambda: grid_visible(a)==visible, description, timeout=12)


def revisit(a):
    a.js("desktop.windowAction('restore')")
    a.wait("desktop.windowVisibility().then(s=>s.visible)")
    a.js("window.dispatchEvent(new Event('focus'))")
    time.sleep(.12)


def leave(a):
    a.js("desktop.windowAction('minimize')")
    a.wait("desktop.windowVisibility().then(s=>!s.visible)")


def share_menu(a, label):
    # Dispatch the renderer's actual context-menu gesture on a test feed.
    rect = floating.element_rect(a, SCREEN+' .feed-hit')
    x, y = rect['x']+rect['width']/2, rect['y']+rect['height']/2
    a.command('Input.dispatchMouseEvent', type='mousePressed', x=x, y=y, button='right', buttons=2, clickCount=1)
    a.command('Input.dispatchMouseEvent', type='mouseReleased', x=x, y=y, button='right', buttons=0, clickCount=1)
    a.wait("!!document.querySelector('.call-context')")
    return a.js("""(label=>{const b=[...document.querySelectorAll('.call-context button')].find(b=>b.textContent.trim()===label);
      return b?{role:b.getAttribute('role'),checked:b.getAttribute('aria-checked')}:null;})(LABEL)""".replace('LABEL',json.dumps(label)))


def click_menu(a, label):
    return a.js("""(label=>{const b=[...document.querySelectorAll('.call-context button')].find(b=>b.textContent.trim()===label);if(!b)return false;b.click();return true;})(LABEL)""".replace('LABEL',json.dumps(label)))


def stop_share(a):
    # Stop through the normal call command, even if the main window is minimized.
    floating.click(a, '.call-dock [aria-label="Ekran Paylaş"]')
    a.wait("[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Yayını durdur')")
    a.js("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Yayını durdur').click()")
    a.wait("!document.querySelector('[data-feed=\"self:screen\"]')")


def footprint(a, grid):
    current=bounds(a)
    result=grid.js("""(()=>{
      const viewport=document.querySelector('#floating-call').getBoundingClientRect();
      const visible=[...document.querySelectorAll('.float-bar,.floating-tile,.float-cell-empty')].map(e=>e.getBoundingClientRect());
      return {width:viewport.width,height:viewport.height,x1:Math.min(...visible.map(r=>r.left-viewport.left)),
        y1:Math.min(...visible.map(r=>r.top-viewport.top)),x2:Math.max(...visible.map(r=>r.right-viewport.left)),
        y2:Math.max(...visible.map(r=>r.bottom-viewport.top))};
    })()""")
    sx,sy=current['width']/result['width'],current['height']/result['height']
    return {'x':current['x']+round(result['x1']*sx),'y':current['y']+round(result['y1']*sy),
            'width':round((result['x2']-result['x1'])*sx),'height':round((result['y2']-result['y1'])*sy)}


def open_editor(grid):
    floating.click(grid, '[data-float-action=layout]')
    grid.wait("!!document.querySelector('.float-layout-panel')")
    time.sleep(.25)


def close_editor(grid):
    floating.click(grid, '[data-float-action=close-layout]')
    grid.wait("!document.querySelector('.float-layout-panel')")
    time.sleep(.25)


def checked_cells(grid):
    return grid.js("[...document.querySelectorAll('.float-pattern-grid [data-selected=true]')].map(e=>e.dataset.gridCell)")


def join_existing(a, room):
    register_windows(a)
    a.js("document.querySelector('.space-setup [aria-label=Kapat]')?.click()")
    selector='[aria-label='+json.dumps(room['title'])+']'
    floating.click(a, selector)
    board.join(a, room)


def run(exe, report, baseline):
    password=secrets.token_urlsafe(27)
    with tempfile.TemporaryDirectory(prefix='turkcord-float-settings-') as directory:
        profile=Path(directory)/'owner'
        with qa.opened(exe,profile,'settings.qa',password) as a:
            room=board.voice_room(a,[])
            # Reproduce the old saved invisible envelope and accidentally unchecked setting.
            old={'enabled':bool(baseline),'preset':'custom','pattern':PATTERN,'gridBounds':LEGACY}
            a.js("localStorage.setItem('signalhouse.v1.floatingCall',JSON.stringify("+json.dumps(old)+"))")
        with qa.opened(exe,profile,'settings.qa',password,new=False) as a:
            join_existing(a,room)
            board.share_synthetic(a)
            leave(a)
            wait_visible(a,'automatic floating after restarting and sharing')
            with floating.child(a,GRID) as grid:
                qa.eventually(lambda: floating.live_video_count(grid)==1,'local synthetic screen feed')
                if not baseline:
                    check(report,'Legacy disabled switch cannot prevent automatic display after restart',grid_visible(a))
                before=bounds(a)
                visible=footprint(a,grid)
                open_editor(grid)
                opened=bounds(a)
                report['geometry']={'beforeNative':before,'beforeVisible':visible,'settings':opened}
                check(report,'Settings keep the original visible footprint and position',same(opened,visible))
                check(report,'Old automatic display checkbox is absent',not grid.js("document.querySelector('.float-layout-panel').textContent.includes('Uygulamadan ayrılınca göster')"))
                check(report,'Editor still retains all six selected cells in the original 5×3 pattern',set(checked_cells(grid))==set(CELLS))
                handle=resize.preferred_handle(grid,'se')
                check(report,'Settings expose a hittable bottom-right resize handle',bool(handle))
                if baseline:
                    return
                if handle:
                    floating.pointer_drag(grid,handle['selector'],80,60,a,GRID)
                    time.sleep(.25)
                resized=bounds(a)
                report['geometry']['resized']=resized
                check(report,'Dragging settings corner resizes both axes without moving opposite edges',resized['width']-opened['width']>35 and resized['height']-opened['height']>30 and abs(resized['x']-opened['x'])<=4 and abs(resized['y']-opened['y'])<=4)
                close_editor(grid)
                time.sleep(.15)
                closed=bounds(a)
                report['geometry']['afterSettingsClose']=closed
                check(report,'Closing settings retains the new size and position',same(closed,resized) and same(footprint(a,grid),resized))
                stored=a.js("JSON.parse(localStorage.getItem('signalhouse.v1.floatingCall'))")
                report['savedShape']={'bounds':stored.get('gridBounds'),'pattern':stored.get('pattern')}
                check(report,'Selected custom cells and resized dimensions are saved',same(stored['gridBounds'],resized) and set(stored['pattern']['cells'])==set(CELLS))
            # Disable and re-enable the viewer through the screen context menu.
            revisit(a)
            menu=share_menu(a,MENU_LABEL)
            check(report,'Shared screen context menu exposes the checked master switch',menu=={'role':'menuitemcheckbox','checked':'true'})
            assert click_menu(a,MENU_LABEL),'missing screen context action'
            leave(a)
            time.sleep(.35)
            check(report,'Disabling the viewer closes its automatic floating window',not grid_visible(a))
            revisit(a)
            menu=share_menu(a,MENU_LABEL)
            # A deliberate workspace visit does not change the saved master switch.
            check(report,'Visibility menu exposes the disabled master switch',menu=={'role':'menuitemcheckbox','checked':'false'})
            if menu and menu.get('checked')=='false':
                assert click_menu(a,MENU_LABEL)
            leave(a)
            wait_visible(a,'re-enabled shared screen opens floating')
            check(report,'Re-enabling from screen context restores auto floating',grid_visible(a))
            # Resharing honors a deliberate global opt-out.
            revisit(a)
            menu=share_menu(a,MENU_LABEL)
            if menu and menu.get('checked')=='true':
                assert click_menu(a,MENU_LABEL)
            stop_share(a)
            board.share_synthetic(a)
            leave(a)
            wait_visible(a,'fresh screen share honors disabled viewer',False)
            check(report,'Stopping and re-sharing honors the saved global switch',not grid_visible(a))
            revisit(a)
            assert share_menu(a,MENU_LABEL)['checked']=='false'
            assert click_menu(a,MENU_LABEL)
            leave(a)
            wait_visible(a,'explicitly enabled viewer opens')
            with floating.child(a,GRID) as grid:
                floating.click(grid,'[data-float-action=close]')
            wait_visible(a,'closed floating window remains dismissed',False)
            time.sleep(.3)
            check(report,'Closing floating window dismisses the current presentation',not grid_visible(a))
            revisit(a)
            leave(a)
            wait_visible(a,'revisiting the app then leaving opens floating again')
            check(report,'App visit resets manual closing and auto floating returns on departure',grid_visible(a))
            with floating.child(a,GRID) as grid:
                floating.click(grid,'[data-float-action=close]')
            wait_visible(a,'second manual close',False)
            # Without a main-window visit, replace the stream using its ordinary controls.
            stop_share(a)
            board.share_synthetic(a)
            wait_visible(a,'new share reopens dismissed floating while still away')
            check(report,'New screen share reopens manually closed floating without revisiting the app',grid_visible(a))
            revisit(a)
            a.js("import('./calls.js').then(m=>m.endCall())")
        with qa.opened(exe,profile,'settings.qa',password,new=False) as a:
            join_existing(a,room)
            board.share_synthetic(a)
            leave(a)
            wait_visible(a,'restarted app restores automatic viewer')
            with floating.child(a,GRID) as grid:
                qa.eventually(lambda:floating.live_video_count(grid)==1,'resumed floating stream')
                reloaded=bounds(a)
                open_editor(grid)
                report['geometry']['afterRestart']=reloaded
                check(report,'Restarted app restores saved custom dimensions, position and selected cells',same(reloaded,resized) and set(checked_cells(grid))==set(CELLS))
                close_editor(grid)
                compact={**reloaded,'width':245,'height':190}
                resize.settle_bounds(a,GRID,compact)
                compact=bounds(a)
                open_editor(grid)
                check(report,'Compact grid settings do not automatically enlarge or move the window',same(bounds(a),compact))
                check(report,'Compact settings keep controls accessible through a scrollable panel',grid.js("(()=>{const panel=document.querySelector('.float-layout-panel');return panel.scrollHeight>panel.clientHeight&&['auto','scroll'].includes(getComputedStyle(panel).overflowY);})()"))
                close_editor(grid)
            revisit(a)
            a.js("import('./calls.js').then(m=>m.endCall())")


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe',type=Path,default=qa.qa.DEFAULT_EXE)
    parser.add_argument('--output',type=Path,default=Path(tempfile.gettempdir())/'turkcord-peer-floating-settings-lifecycle-067.json')
    parser.add_argument('--child',type=Path)
    parser.add_argument('--baseline',action='store_true')
    opts=parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    if opts.child:
        os.environ['TURKCORD_TEST_FLOATING']='visible'
        report={'scope':'Isolated Windows desktop; disposable profile with legacy floating preference fixture, generated screen stream, native window bounds, CDP interactions, no screenshots.', 'baseline':opts.baseline, 'passed':[], 'missing':[]}
        try:
            run(opts.exe.resolve(),report,opts.baseline)
            report['result']='incomplete' if report['missing'] else 'pass'
        except Exception as error:
            report['result']='failed';report['failure']=repr(error)
        finally:
            opts.child.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        sys.exit(0 if report['result']=='pass' or opts.baseline and report['result']=='incomplete' else 1)
    with tempfile.TemporaryDirectory(prefix='turkcord-float-settings-result-') as tmp:
        result=Path(tmp)/'result.json'
        command=[sys.executable,str(Path(__file__).resolve()),'--exe',str(opts.exe.resolve()),'--child',str(result)]
        if opts.baseline:command.append('--baseline')
        code=floating.on_isolated_desktop(command,timeout=150)
        if not result.exists():raise RuntimeError('No report from isolated settings lifecycle test')
        opts.output.write_text(result.read_text(encoding='utf-8'),encoding='utf-8')
        sys.exit(code)
