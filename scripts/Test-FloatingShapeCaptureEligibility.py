"""Verify native floating toolbar geometry and capture policy without capturing pixels."""
import argparse
from contextlib import ExitStack
import ctypes
from ctypes import wintypes as W
import importlib.util
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('floating', HERE / 'Test-DynamicFloating.py')
floating = importlib.util.module_from_spec(spec)
spec.loader.exec_module(floating)
qa = floating.qa
board = floating.board
GRID = 'turkcord-float-grid'


def native_windows(parent, toolbar_fraction=None):
    """Only top-level, visible, non-minimized windows owned by our synthetic app process."""
    user = ctypes.WinDLL('user32', use_last_error=True)
    gdi = ctypes.WinDLL('gdi32', use_last_error=True)
    user.GetWindowRgn.argtypes = [W.HWND, W.HRGN]
    user.GetWindowRgn.restype = ctypes.c_int
    user.GetWindowDisplayAffinity.argtypes = [W.HWND, ctypes.POINTER(W.DWORD)]
    user.GetWindowDisplayAffinity.restype = W.BOOL
    user.GetWindowRect.argtypes = [W.HWND, ctypes.POINTER(W.RECT)]
    user.GetWindowRect.restype = W.BOOL
    gdi.CreateRectRgn.restype = W.HRGN
    gdi.GetRgnBox.argtypes = [W.HRGN, ctypes.POINTER(W.RECT)]
    gdi.PtInRegion.argtypes = [W.HRGN, ctypes.c_int, ctypes.c_int]
    gdi.DeleteObject.argtypes = [W.HGDIOBJ]
    rows = []
    callback_type = ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)

    @callback_type
    def examine(hwnd, _):
        pid = W.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value != parent.process_id or not user.IsWindowVisible(hwnd) or user.IsIconic(hwnd):
            return True
        rect = W.RECT()
        if not user.GetWindowRect(hwnd, ctypes.byref(rect)):
            return True
        width, height = rect.right - rect.left, rect.bottom - rect.top
        # Chromium creates 50×50 helper surfaces. Actual media windows in
        # this test exceed the 100×75 detached-tile minimum and are visible.
        if width < 90 or height < 70:
            return True
        affinity = W.DWORD()
        affinity_ok = bool(user.GetWindowDisplayAffinity(hwnd, ctypes.byref(affinity)))
        region = gdi.CreateRectRgn(0, 0, 0, 0)
        try:
            kind = user.GetWindowRgn(hwnd, region)
            row = {'width': width, 'height': height, 'affinity': affinity.value if affinity_ok else None,
                   'affinityQueryOk': affinity_ok, 'regionKind': kind}
            if toolbar_fraction is not None and kind == 3:
                # Coordinates are native physical pixels relative to the window.
                top = max(1, round(height * toolbar_fraction))
                header_y = max(1, top // 2)
                upper_y = top + (height - top) // 4
                lower_y = top + (height - top) * 3 // 4
                left, right = width // 4, width * 3 // 4
                row['regionPoints'] = {name: bool(gdi.PtInRegion(region, x, y)) for name, x, y in
                                       [('headerLeft', left, header_y), ('headerRight', right, header_y),
                                        ('upperLeft', left, upper_y), ('upperRight', right, upper_y),
                                        ('lowerLeft', left, lower_y), ('lowerRight', right, lower_y)]}
            rows.append(row)
        finally:
            gdi.DeleteObject(region)
        return True

    user.EnumWindows(examine, 0)
    return sorted(rows, key=lambda row: row['width'] * row['height'], reverse=True)


def choose_l(grid, side):
    floating.click(grid, '[data-float-action=layout]')
    grid.wait("document.querySelectorAll('.float-pattern-grid [data-grid-cell]').length===64")
    floating.click(grid, '[data-float-action=clear-layout]')
    # Select diagonal islands before adding the bridge in both orientations.
    order = ('0:0', '1:1', '0:1') if side == 'left' else ('1:0', '0:1', '1:1')
    for cell in order:
        selector = '.float-pattern-grid [data-grid-cell="' + cell + '"]'
        selected = grid.js('document.querySelector(' + json.dumps(selector) + ').dataset.selected==="true"')
        if not selected:
            # The compact one-row viewer scrolls its layout editor. Bring
            # each cell into the viewport before sending a real mouse click.
            grid.js('document.querySelector(' + json.dumps(selector) + ').scrollIntoView({block:"center",behavior:"instant"})')
            board.physical_click(grid, selector)
    chosen = set(grid.js("[...document.querySelectorAll('.float-pattern-grid [data-selected=true]')].map(e=>e.dataset.gridCell)"))
    assert chosen == set(order), (chosen, order)
    floating.click(grid, '[data-float-action=apply-layout]')
    qa.eventually(lambda: len(floating.tiles(grid)) == 3, 'three live cells in custom L shape')


def bar_geometry(grid):
    return grid.js('''(()=>{
      const box=document.querySelector('.float-bar'),root=document.querySelector('#floating-call'),grid=document.querySelector('.floating-grid');
      if(!box||!grid)return null;
      const rect=box.getBoundingClientRect(),body=grid.getBoundingClientRect(),viewport=root.getBoundingClientRect();
      const buttons=[...box.querySelectorAll('button')].map(button=>button.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);
      return {viewport:{width:viewport.width,height:viewport.height},bar:{x:rect.x-viewport.x,width:rect.width,height:rect.height},
        headerHeight:body.top-viewport.top,controlsWithinBar:buttons.length>0&&buttons.every(r=>r.left>=rect.left-2&&r.right<=rect.right+2),
        clipApplied:getComputedStyle(root).clipPath!=='none',density:box.dataset.toolbarDensity||null};
    })()''')


def shape_probe(parent, grid, side):
    geom = qa.eventually(lambda: bar_geometry(grid), 'floating toolbar exists')
    fraction = geom['headerHeight'] / geom['viewport']['height']
    native = qa.eventually(lambda: next((row for row in native_windows(parent, fraction) if row['regionKind'] == 3), None),
                           'true complex native window region')
    tolerance = 3
    dom_ok = abs(geom['bar']['x']) <= tolerance and abs(geom['bar']['width'] - geom['viewport']['width']) <= tolerance
    expected = {'headerLeft': True, 'headerRight': True,
                'upperLeft': side == 'left', 'upperRight': side == 'right', 'lowerLeft': True, 'lowerRight': True}
    return {'dom': geom, 'native': native, 'toolbarFollowsWidestRow': dom_ok and geom['controlsWithinBar'],
            'shapeRegionsCorrect': native.get('regionPoints') == expected}


def check(report, label, value):
    report['passed' if value else 'missing'].append(label)


def run(exe, report, baseline):
    with tempfile.TemporaryDirectory(prefix='turkcord-shape-affinity-') as tmp, ExitStack() as stack:
        base = Path(tmp)
        password = secrets.token_urlsafe(27)
        a, b = [stack.enter_context(qa.opened(exe, base/name, name, password)) for name in ('shape.qa.a', 'shape.qa.b')]
        for w in (a, b):
            w.js("import('./calls.js').then(m=>{if(m.floatingViewer.enabled())m.floatingViewer.toggleEnabled()})")
        a.js("""globalThis.qaFloatWindows=new Map();{
          const real=window.open.bind(window);window.open=(...args)=>{const w=real(...args);if(w)qaFloatWindows.set(args[1],w);return w;};
        }true""")
        room = board.voice_room(a, [b])
        board.join(a, room)
        board.join(b, room)
        qa.eventually(lambda: a.js("qaBoardLinks.some(p=>p.connectionState==='connected')") and
                      b.js("qaBoardLinks.some(p=>p.connectionState==='connected')"), 'two authenticated voice peers', 45)
        for w in (a, b):
            floating.click(w, '.call-dock [aria-label="Kamera"]')
            w.wait("!!document.querySelector('[data-feed=\"self:camera\"] video')?.videoWidth")
            board.share_synthetic(w)
        board.wait_screen(a, board.member(a, b))
        a.js("window.dispatchEvent(new Event('focus'));import('./calls.js').then(m=>{if(!m.floatingViewer.enabled())m.floatingViewer.toggleEnabled()})")
        a.js("desktop.windowAction('minimize')")
        qa.eventually(lambda: GRID in floating.child_names(a), 'native automatic floating grid')
        with floating.child(a, GRID) as grid:
            floating.set_grid_layout(grid, '2x2')
            qa.eventually(lambda: floating.live_video_count(grid) == 4, 'four actual camera and generated screen tracks', 35)
            for side in ('left', 'right'):
                choose_l(grid, side)
                probe = shape_probe(a, grid, side)
                # A shaped HWND may update a moment after CSS layout settles.
                if not baseline and not (probe['toolbarFollowsWidestRow'] and probe['shapeRegionsCorrect']):
                    try:
                        probe = qa.eventually(lambda: (v if (v := shape_probe(a, grid, side))['toolbarFollowsWidestRow'] and v['shapeRegionsCorrect'] else None),
                                              side + ' native toolbar placement', 8)
                    except AssertionError:
                        probe = shape_probe(a, grid, side)
                report[side + 'TopCell'] = probe
                check(report, side + ' toolbar fits its widest occupied row', probe['toolbarFollowsWidestRow'])
                check(report, side + ' HWND excludes the unused body region', probe['shapeRegionsCorrect'])
            floating.revisit_grid(a, grid, GRID)
            restored = shape_probe(a, grid, 'right')
            report['afterRevisit'] = restored
            check(report, 'Irregular toolbar and native region survive window revisit',
                  restored['toolbarFollowsWidestRow'] and restored['shapeRegionsCorrect'])

            # The normal grid and detached media window must both remain screenshot eligible.
            feed = floating.tiles(grid)[0]
            floating.click(grid, '[data-feed="' + feed + '"] [data-float-action=detach]')
            detached = qa.eventually(lambda: next((name for name in floating.child_names(a) if name.startswith('turkcord-float-tile-')), None),
                                     'separate native floating media window')
            with floating.child(a, detached) as tile:
                tile.wait("!!document.querySelector('.detached-feed video')?.videoWidth")
                def affinity(expected, timeout=7):
                    def valid():
                        rows = native_windows(a)
                        return rows if len(rows) == 2 and all(row['affinity'] == expected for row in rows) else None
                    try:
                        return qa.eventually(valid, 'both floating window display affinities', timeout)
                    except AssertionError:
                        return native_windows(a)
                def same_affinity(rows, expected):
                    return len(rows) == 2 and all(row['affinityQueryOk'] and row['affinity'] == expected for row in rows)
                rows = affinity(0, 2 if baseline else 7)
                report['defaultAffinity'] = rows
                check(report, 'Default native grid and detached window are eligible for OS capture', same_affinity(rows, 0))
                a.js("import('./settings-store.js').then(m=>m.savePreferences({streamer:true,streamerHideWindow:true}))")
                protected = affinity(17)
                report['explicitStreamerAffinity'] = protected
                check(report, 'Explicit streamer hide-window preference excludes both native floating windows from capture', same_affinity(protected, 17))
                a.js("import('./settings-store.js').then(m=>m.savePreferences({streamer:false,streamerHideWindow:true}))")
                restored = affinity(0, 2 if baseline else 7)
                report['restoredAffinity'] = restored
                check(report, 'Turning off streamer mode restores OS capture eligibility for both floating windows', same_affinity(restored, 0))
            a.js("import('./calls.js').then(m=>m.endCall())")
            qa.eventually(lambda: not floating.child_names(a), 'call shutdown closes native windows')
        report['passed'].append('Ending the synthetic call closes all test floating windows.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--exe', type=Path, default=qa.qa.DEFAULT_EXE)
    parser.add_argument('--output', type=Path, default=Path(tempfile.gettempdir())/'turkcord-peer-floating-shape-affinity.json')
    parser.add_argument('--child', type=Path)
    parser.add_argument('--baseline', action='store_true')
    opts = parser.parse_args()
    os.environ['TURKCORD_RELAY_MODE'] = 'disabled'
    if opts.child:
        os.environ['TURKCORD_TEST_FLOATING'] = 'visible'
        report = {'scope': 'Isolated, never-displayed Windows desktop, two disposable peers on one PC, generated media. Geometry and capture-affinity flags only; no pixels captured.',
                  'baselineProbe': opts.baseline, 'passed': [], 'missing': []}
        try:
            run(opts.exe.resolve(), report, opts.baseline)
            report['result'] = 'incomplete' if report['missing'] else 'pass'
        except Exception as error:
            report['result'] = 'failed'
            report['failure'] = str(error)
        finally:
            opts.child.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        sys.exit(0 if report['result'] == 'pass' or opts.baseline and report['result'] == 'incomplete' else 1)
    else:
        with tempfile.TemporaryDirectory(prefix='turkcord-shape-affinity-report-') as temp:
            child_path = Path(temp)/'result.json'
            command = [sys.executable, str(Path(__file__).resolve()), '--exe', str(opts.exe.resolve()), '--child', str(child_path)]
            if opts.baseline:
                command.append('--baseline')
            code = floating.on_isolated_desktop(command)
            if not child_path.is_file():
                raise RuntimeError('No report from isolated geometry and affinity verification')
            opts.output.write_text(child_path.read_text(encoding='utf-8'), encoding='utf-8')
            sys.exit(code)
