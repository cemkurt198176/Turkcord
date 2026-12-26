"""Isolated native floating movement and border resize checks; no screen capture."""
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
spec = importlib.util.spec_from_file_location('shape_qa', HERE / 'Test-FloatingShapeCaptureEligibility.py')
shape_qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shape_qa)
floating, qa, board = shape_qa.floating, shape_qa.qa, shape_qa.board
GRID = 'turkcord-float-grid'
DIRECTIONS = ('n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw')
KEYS = ('x', 'y', 'width', 'height')


def check(report, label, condition):
    report['passed' if condition else 'missing'].append(label)


def settle_bounds(parent, name, target):
    floating.native(parent, name, 'move', bounds=target)
    time.sleep(.18)
    return floating.native(parent, name, 'bounds')


def preferred_handle(window, direction):
    return window.js("""(direction=>{
      const handles=[...document.querySelectorAll('.float-resize-handle[data-resize-direction="'+direction+'"]')];
      for(const h of handles){
        const r=h.getBoundingClientRect();
        if(r.width<1||r.height<1||h.hidden)continue;
        if(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==h)continue;
        h.dataset.qaResizeProbe='yes';
        return {selector:'[data-qa-resize-probe=yes]',box:{x:r.x,y:r.y,width:r.width,height:r.height},cursor:getComputedStyle(h).cursor};
      }
      return null;
    })(DIRECTION)""".replace('DIRECTION', json.dumps(direction)))


def check_resize(parent, window, name, report, label, initial, directions):
    report[label] = {}
    for direction in directions:
        before = settle_bounds(parent, name, initial)
        window.js("document.querySelectorAll('[data-qa-resize-probe]').forEach(h=>delete h.dataset.qaResizeProbe)")
        handle = preferred_handle(window, direction)
        if not handle:
            check(report, label + ' ' + direction + ' has a usable resize handle', False)
            continue
        dx = 60 if 'e' in direction else -60 if 'w' in direction else 0
        dy = 48 if 's' in direction else -48 if 'n' in direction else 0
        floating.pointer_drag(window, handle['selector'], dx, dy, parent, name)
        time.sleep(.14)
        after = floating.native(parent, name, 'bounds')
        dx_actual = after['width'] - before['width']
        dy_actual = after['height'] - before['height']
        move_x = after['x'] - before['x']
        move_y = after['y'] - before['y']
        # Native DIPs can differ from CDP CSS coordinates under scaled rendering.
        # Validate movement, unchanged axis, and the opposite-edge anchor.
        tolerance = 5
        horizontal = (dx_actual > 25 and abs(move_x + (dx_actual if 'w' in direction else 0)) <= tolerance
                      if dx else abs(dx_actual) <= tolerance and abs(move_x) <= tolerance)
        vertical = (dy_actual > 20 and abs(move_y + (dy_actual if 'n' in direction else 0)) <= tolerance
                    if dy else abs(dy_actual) <= tolerance and abs(move_y) <= tolerance)
        expected_cursor = {'n':'ns-resize','s':'ns-resize','e':'ew-resize','w':'ew-resize',
                           'ne':'nesw-resize','sw':'nesw-resize','nw':'nwse-resize','se':'nwse-resize'}[direction]
        cursor = handle['cursor'] in (expected_cursor, direction + '-resize')
        report[label][direction] = {'before':{k:before[k] for k in KEYS},'after':{k:after[k] for k in KEYS},
                                    'delta':[dx,dy],'handle':handle}
        check(report, label + ' ' + direction + ' resizes intended axis and anchors opposite edge with matching cursor', horizontal and vertical and cursor)


def choose_custom_l(grid):
    floating.click(grid, '[data-float-action=layout]')
    grid.wait("document.querySelectorAll('.float-pattern-grid [data-grid-cell]').length===64")
    floating.click(grid, '[data-float-action=clear-layout]')
    for cell in ('0:0', '0:1', '1:1'):
        selector = '.float-pattern-grid [data-grid-cell="'+cell+'"]'
        if not grid.js('document.querySelector('+json.dumps(selector)+').dataset.selected==="true"'):
            board.physical_click(grid, selector)
    floating.click(grid, '[data-float-action=apply-layout]')
    grid.wait("document.querySelector('#floating-call')?.dataset.shaped==='true'")


def run(exe, report, baseline):
    with tempfile.TemporaryDirectory(prefix='turkcord-float-move-resize-') as tmp:
        with qa.opened(exe, Path(tmp)/'owner', 'resize.qa', secrets.token_urlsafe(27)) as a:
            a.js("""globalThis.qaFloatWindows=new Map();{
                const real=window.open.bind(window);window.open=(...args)=>{const w=real(...args);if(w)qaFloatWindows.set(args[1],w);return w;};
            }true""")
            room = board.voice_room(a, [])
            board.join(a, room)
            floating.click(a, '.call-dock [aria-label="Kamera"]')
            a.wait("!!document.querySelector('[data-feed=\"self:camera\"] video')?.videoWidth")
            a.js("window.dispatchEvent(new Event('focus'));import('./calls.js').then(m=>{if(!m.floatingViewer.enabled())m.floatingViewer.toggleEnabled()})")
            a.js("desktop.windowAction('minimize')")
            qa.eventually(lambda: GRID in floating.child_names(a), 'automatic floating window')
            with floating.child(a, GRID) as grid:
                floating.set_grid_layout(grid, '2x2')
                qa.eventually(lambda: floating.live_video_count(grid) == 1, 'one local synthetic camera feed')
                area = floating.native(a, GRID, 'bounds')['workArea']
                wide = {'x':area['x']+round(area['width']*.13),'y':area['y']+70,
                        'width':round(area['width']*.65),'height':min(380,area['height']-150)}
                origin = settle_bounds(a, GRID, wide)
                viewport = grid.js("({screenX,screenY,innerWidth,innerHeight,devicePixelRatio})")
                grip = floating.element_rect(grid, '.float-window-grip')
                expected_press = [origin['x']+(grip['x']+grip['width']/2)*origin['width']/viewport['innerWidth'],
                                  origin['y']+(grip['y']+grip['height']/2)*origin['height']/viewport['innerHeight']]
                floating.capture_pointer_probe(grid,'qaMoveEvents')
                target_x = area['x']+round(area['width']*.57)
                floating.pointer_drag(grid, '.float-window-grip',target_x-origin['x'],0,a,GRID)
                time.sleep(.25)
                after = floating.native(a,GRID,'bounds')
                events = grid.js('qaMoveEvents')
                report['rightMove'] = {'initial':origin,'viewport':viewport,'expectedPressDip':expected_press,
                                       'press':next((e for e in events if e['type']=='pointerdown'),None),
                                       'release':next((e for e in reversed(events) if e['type']=='pointerup'),None),
                                       'targetX':target_x,'after':after}
                check(report,'Wide grid reaches the right half while remaining partially visible on the monitor',
                      after['x']>=area['x']+area['width']*.5 and after['x']<area['x']+area['width'] and abs(after['width']-origin['width'])<=5)
                if baseline:
                    report['baselineHandles'] = grid.js("[...document.querySelectorAll('.float-resize-handle')].map(h=>h.dataset.resizeDirection||'undirected')")
                    check(report, 'All eight border and corner resizing directions are present', set(report['baselineHandles']) == set(DIRECTIONS))
                    return
                # Actual gesture to bring the visible grip back onto the monitor.
                floating.pointer_drag(grid,'.float-window-grip',wide['x']-after['x'],0,a,GRID)
                time.sleep(.2)
                recovered=floating.native(a,GRID,'bounds')
                report['rightMove']['recovered']=recovered
                check(report,'Partially offscreen grid can be dragged fully back', abs(recovered['x']-wide['x'])<=25)
                display = recovered['displayBounds']
                for edge, target_y in [('top', display['y']),
                                       ('bottom', display['y'] + display['height'] - recovered['height'])]:
                    prior = floating.native(a, GRID, 'bounds')
                    floating.pointer_drag(grid, '.float-window-grip', 0, target_y-prior['y'], a, GRID)
                    time.sleep(.17)
                    after = floating.native(a, GRID, 'bounds')
                    report[edge + 'Edge'] = after
                    check(report, 'Grid reaches the physical ' + edge + ' edge', abs(after['y']-target_y)<=4)
                    check(report, 'A fixed grid keeps its rows and columns at the ' + edge + ' edge',
                          grid.js("!!document.querySelector('[data-columns=\"2\"][data-rows=\"2\"]')"))
                small={'x':area['x']+round(area['width']*.2),'y':area['y']+round(area['height']*.24),
                       'width':min(580,round(area['width']*.5)),'height':min(350,round(area['height']*.5))}
                check_resize(a,grid,GRID,report,'Regular grid',small,DIRECTIONS)
                settle_bounds(a,GRID,small)
                choose_custom_l(grid)
                check_resize(a,grid,GRID,report,'Irregular grid',small,('w','e','sw','se'))
                probe=shape_qa.shape_probe(a,grid,'left')
                check(report,'Irregular native region survives border resizing',probe['shapeRegionsCorrect'])
                report['irregularRegion']=probe['native']
                feed=floating.tiles(grid)[0]
                floating.click(grid,'[data-feed="'+feed+'"] [data-float-action=detach]')
                name=qa.eventually(lambda:next((n for n in floating.child_names(a) if n.startswith('turkcord-float-tile-')),None),'native detached tile')
                with floating.child(a,name) as tile:
                    tile.wait("!!document.querySelector('.detached-feed video')?.videoWidth")
                    detached={'x':small['x'],'y':small['y'],'width':min(360,small['width']),'height':min(230,small['height'])}
                    check_resize(a,tile,name,report,'Detached tile',detached,DIRECTIONS)
            a.js("import('./calls.js').then(m=>m.endCall())")


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe',type=Path,default=qa.qa.DEFAULT_EXE)
    parser.add_argument('--output',type=Path,default=Path(tempfile.gettempdir())/'turkcord-peer-floating-move-resize-066.json')
    parser.add_argument('--child',type=Path)
    parser.add_argument('--baseline',action='store_true')
    opts=parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE']='disabled'
    if opts.child:
        os.environ['TURKCORD_TEST_FLOATING']='visible'
        report={'scope':'Isolated Windows desktop, one disposable profile, synthetic camera, native window bounds and CDP pointer interactions. No screenshots.', 'baseline':opts.baseline, 'passed':[], 'missing':[]}
        try:
            run(opts.exe.resolve(),report,opts.baseline)
            report['result']='incomplete' if report['missing'] else 'pass'
        except Exception as error:
            report['result']='failed'
            report['failure']=repr(error)
        finally:
            opts.child.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        sys.exit(0 if report['result']=='pass' or opts.baseline and report['result']=='incomplete' else 1)
    with tempfile.TemporaryDirectory(prefix='turkcord-float-resize-report-') as tmp:
        result=Path(tmp)/'result.json'
        command=[sys.executable,str(Path(__file__).resolve()),'--exe',str(opts.exe.resolve()),'--child',str(result)]
        if opts.baseline:
            command.append('--baseline')
        code=floating.on_isolated_desktop(command,timeout=200)
        if not result.exists():
            raise RuntimeError('No report from isolated move/resize test')
        opts.output.write_text(result.read_text(encoding='utf-8'),encoding='utf-8')
        sys.exit(code)
