"""Focused native small-grid drop regression: disposable profile, synthetic share, no capture."""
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
spec = importlib.util.spec_from_file_location('settings_qa', HERE / 'Test-FloatingSettingsLifecycle.py')
settings = importlib.util.module_from_spec(spec)
spec.loader.exec_module(settings)
resize, floating, qa, board = settings.resize, settings.floating, settings.qa, settings.board
GRID = settings.GRID
FEED = 'self:screen'
CONTENT = '.detached-feed .floating-tile-content'
DETACH = '[data-feed="self:screen"] [data-float-action=detach]'
KEYS = ('x', 'y', 'width', 'height')


def dims(value):
    return {key: value[key] for key in KEYS}


def attached(parent, grid, name):
    return name not in floating.child_names(parent) and FEED in floating.tiles(grid)


def detach(parent, grid):
    floating.settle_tile(grid, FEED)
    floating.click(grid, DETACH)
    return qa.eventually(lambda: next((n for n in floating.child_names(parent) if n.startswith('signalhouse-float-tile-')), None),
                         'independent shared screen window')


def place(parent, name, x, y, w, h):
    # Force a renderer resize when a previously saved detached size is being reused.
    current = floating.native(parent, name, 'bounds')
    if current['width'] == w and current['height'] == h:
        resize.settle_bounds(parent, name, {'x': x, 'y': y, 'width': w+2, 'height': h})
    return dims(resize.settle_bounds(parent, name, {'x': x, 'y': y, 'width': w, 'height': h}))


def drag_to(parent, tile, name, target, fraction):
    rect = floating.element_rect(tile, CONTENT)
    vp = tile.js('({width:innerWidth,height:innerHeight})')
    origin = floating.native(parent, name, 'bounds')
    start = (origin['x']+(rect['x']+rect['width']*fraction[0])*origin['width']/vp['width'],
             origin['y']+(rect['y']+rect['height']*fraction[1])*origin['height']/vp['height'])
    floating.pointer_screen(tile,parent,name,*start,'mousePressed','left')
    for i in range(1,13):
        point = tuple(start[j]+(target[j]-start[j])*i/12 for j in range(2))
        floating.pointer_screen(tile,parent,name,*point,'mouseMoved')
        time.sleep(.018)
    floating.pointer_screen(tile,parent,name,*target,'mouseReleased','left')
    time.sleep(.6)
    return [round(v,2) for v in start]


def run_drop(parent, grid, report, label, target, fraction, size, expected=True, explicit_after=False):
    name=detach(parent,grid)
    with floating.child(parent,name) as tile:
        tile.wait("!!document.querySelector('.detached-feed video')?.videoWidth")
        area=floating.native(parent,name,'bounds')['workArea']
        initial=place(parent,name,area['x']+40,area['y']+60,*size)
        floating.capture_pointer_probe(tile,'qaDropTrace')
        result={'grid':dims(floating.native(parent,GRID,'bounds')),'tileStart':initial,
                'dropPointer':[round(v,2) for v in target],'grabFraction':fraction,'expectedReattach':expected}
        result['press']=drag_to(parent,tile,name,target,fraction)
        did_attach=attached(parent,grid,name)
        result['reattached']=did_attach
        if not did_attach:
            result['after']=dims(floating.native(parent,name,'bounds'))
            result['release']=next((e for e in reversed(tile.js('qaDropTrace')) if e['type']=='pointerup'),None)
        report['probes'][label]=result
        resize.check(report,label,did_attach==expected)
        if not did_attach:
            floating.click(tile,'[data-float-action=reattach]')
            qa.eventually(lambda: attached(parent,grid,name),'explicit return to grid')
            if explicit_after:
                resize.check(report,'Explicit grid action returns the screen independently of its size',attached(parent,grid,name))


def run(exe, report, baseline):
    with tempfile.TemporaryDirectory(prefix='turkcord-float-drop-') as tmp:
        with qa.opened(exe,Path(tmp)/'owner','drop.qa',secrets.token_urlsafe(27)) as a:
            settings.register_windows(a)
            room=board.voice_room(a,[])
            board.join(a,room)
            board.share_synthetic(a)
            settings.leave(a)
            settings.wait_visible(a,'automatic floating screen')
            with floating.child(a,GRID) as grid:
                floating.set_grid_layout(grid,'1x1')
                qa.eventually(lambda: floating.live_video_count(grid)==1,'live synthetic share in grid')
                area=floating.native(a,GRID,'bounds')['workArea']
                gx=area['x']+round(area['width']*.48)
                gy=area['y']+round(area['height']*.43)
                small=place(a,GRID,gx,gy,218,200)
                gx,gy=small['x'],small['y']
                large=(650,440)
                run_drop(a,grid,report,'Large shared-screen tile reattaches to narrower grid at its center',
                         (gx+109,gy+116),(.5,.5),large,explicit_after=baseline)
                if baseline:
                    return
                run_drop(a,grid,report,'Pointer over a selected cell snaps an oversized tile with little overlap',
                         (gx+18,gy+47),(.9,.9),large)
                run_drop(a,grid,report,'A large detached tile covering the smaller grid snaps with pointer just outside',
                         (gx-30,gy-45),(.1,.1),large)
                # The custom L includes bottom-right, but its top-right quadrant is a real cut-out.
                place(a,GRID,gx-100,gy-140,420,350)
                resize.choose_custom_l(grid)
                custom=place(a,GRID,gx,gy,260,236)
                gx,gy=custom['x'],custom['y']
                run_drop(a,grid,report,'Oversized tile drops onto a visible cell of an irregular grid',
                         (gx+195,gy+183),(.1,.1),large)
                run_drop(a,grid,report,'Dropping a tile within the empty custom-shape pocket leaves it detached',
                         (gx+195,gy+82),(.5,.5),(104,78),expected=False,explicit_after=True)
            a.js("import('./calls.js').then(m=>m.endCall())")


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe',type=Path,default=qa.ROOT/'release'/'Turkcord-Portable-0.6.1'/'Turkcord.exe')
    parser.add_argument('--output',type=Path,default=Path(tempfile.gettempdir())/'turkcord-peer-floating-small-drop-068.json')
    parser.add_argument('--child',type=Path)
    parser.add_argument('--baseline',action='store_true')
    opts=parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    if opts.child:
        os.environ['TURKCORD_TEST_FLOATING']='visible'
        report={'scope':'Isolated native Windows desktop, one disposable local profile, synthetic screen-share and CDP drag interactions. No screenshots.',
                'baseline':opts.baseline,'passed':[],'missing':[],'probes':{}}
        try:
            run(opts.exe.resolve(),report,opts.baseline)
            report['result']='incomplete' if report['missing'] else 'pass'
        except Exception as error:
            report['result']='failed'
            report['failure']=repr(error)
        finally:
            opts.child.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        sys.exit(0 if report['result']=='pass' or opts.baseline and report['result']=='incomplete' else 1)
    with tempfile.TemporaryDirectory(prefix='turkcord-small-drop-report-') as tmp:
        result=Path(tmp)/'result.json'
        command=[sys.executable,str(Path(__file__).resolve()),'--exe',str(opts.exe.resolve()),'--child',str(result)]
        if opts.baseline:
            command.append('--baseline')
        code=floating.on_isolated_desktop(command,timeout=160)
        if not result.exists():
            raise RuntimeError('No isolated drop report')
        opts.output.write_text(result.read_text(encoding='utf-8'),encoding='utf-8')
        sys.exit(code)
