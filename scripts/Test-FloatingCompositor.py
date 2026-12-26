"""Test generated floating-window content on an isolated Windows desktop.

Samples only the synthetic Electron renderer, never desktop or personal
content. Native input routing is checked without moving the system cursor.
"""
import ctypes
from ctypes import wintypes as W
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


HARNESS = r"""
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const folder=__dirname, source=process.env.TURKCORD_SOURCE;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
app.setPath('userData',path.join(folder,'profile'));
app.on('window-all-closed',()=>{});
const pattern={columns:2,rows:2,cells:['0:0','1:0','0:1']};

async function report(win,back,phase,clipped) {
  const view=await win.webContents.executeJavaScript(`({
    width:innerWidth,height:innerHeight,
    header:document.querySelector('.floating-grid').getBoundingClientRect().top,
    video:document.querySelector('video').videoWidth,
    videoTime:document.querySelector('video').currentTime,
    clip:document.querySelector('#floating-call').style.clipPath,
    bodyBackground:getComputedStyle(document.body).backgroundColor
  })`);
  const image=await win.webContents.capturePage();
  const {width,height}=image.getSize(),buffer=image.toBitmap();
  function pixel(cx,cy){
    const index=(Math.floor(height*cy)*width+Math.floor(width*cx))*4;
    return [...buffer.subarray(index,index+4)]; // BGRA
  }
  const record={
    hwnd:win.getNativeWindowHandle().readBigUInt64LE().toString(),
    back:back.getNativeWindowHandle().readBigUInt64LE().toString(),
    clipped,view,bounds:win.getBounds(),bitmap:{width,height},
    occupiedPixel:pixel(.25,.25),holePixel:pixel(.75,.75),
    protected:win.isContentProtected()
  };
  fs.writeFileSync(path.join(folder,phase+'.json'),JSON.stringify(record));
  while(!fs.existsSync(path.join(folder,phase+'.ack')))await wait(40);
}

app.whenReady().then(async()=>{
  const {shapeRectangles,shapeClipPath}=await import(pathToFileURL(path.join(source,'app','floating-layout.mjs')).href);
  const back=new BrowserWindow({x:100,y:100,width:540,height:430,show:false,frame:false,backgroundColor:'#db001f'});
  await back.loadURL('data:text/html,<body style="background:%23db001f"></body>');
  back.showInactive();
  for(const transparent of [false,true]){
    const win=new BrowserWindow({
      x:140,y:140,width:400,height:300,frame:false,thickFrame:false,show:false,
      alwaysOnTop:true,skipTaskbar:true,resizable:false,movable:true,
      transparent,backgroundColor:transparent?'#00000000':'#151418',
      roundedCorners:false,hasShadow:false,
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}
    });
    await win.loadFile(path.join(source,'app','call-popout.html'));
    await win.webContents.executeJavaScript(`
      const root=document.querySelector('#floating-call');
      root.className='float-root';root.dataset.mode='grid';
      root.innerHTML='<header class="float-bar">Synthetic L grid</header><section class="float-grid-frame"><section class="floating-grid" style="--float-cols:2;--float-rows:2"><article class="floating-tile" style="grid-area:1/1"><div class="floating-tile-content"><video autoplay muted playsinline></video></div></article><article class="floating-tile" style="grid-area:1/2"></article><article class="floating-tile" style="grid-area:2/1"></article></section></section>';
      const surface=document.createElement('canvas');surface.width=320;surface.height=180;
      const ctx=surface.getContext('2d');let n=0;
      const tick=()=>{ctx.fillStyle='#22c55e';ctx.fillRect(0,0,320,180);ctx.fillStyle='#001133';ctx.fillRect((n++*2)%320,0,16,16)};
      tick();setInterval(tick,66);
      const video=document.querySelector('video');video.muted=true;video.srcObject=surface.captureStream(15);void video.play();
    `);
    async function apply(clipped=true){
      const view=await win.webContents.executeJavaScript(`({width:innerWidth,height:innerHeight,header:document.querySelector('.floating-grid').getBoundingClientRect().top})`);
      const {width,height}=win.getBounds();
      const native=clipped?shapeRectangles(width,height,view.header*height/view.height,pattern):[];
      const css=clipped&&transparent?shapeClipPath(shapeRectangles(view.width,view.height,view.header,pattern)):'';
      await win.webContents.executeJavaScript(`document.querySelector('#floating-call').dataset.shaped=${JSON.stringify(String(Boolean(css)))};
        document.querySelector('#floating-call').style.clipPath=${JSON.stringify(css)}`);
      win.setShape(native);
    }
    // Floating windows are eligible for capture unless the user explicitly
    // enables the streamer hide-window preference.
    win.setContentProtection(false);win.showInactive();
    await apply();await wait(650);
    await report(win,back,transparent?'transparent':'opaque',true);
    if(transparent){
      win.hide();await wait(100);win.showInactive();await apply();await wait(300);
      await report(win,back,'restored',true);
      win.webContents.setZoomFactor(1.25);
      win.setBounds({x:160,y:150,width:450,height:320});
      await wait(300);await apply();await wait(300);
      await report(win,back,'resized',true);
      await apply(false);await wait(200);
      await report(win,back,'editor',false);
      await apply();await wait(200);
      await report(win,back,'editorClosed',true);
    }
    win.destroy();
  }
  back.destroy();app.quit();
}).catch(error=>{fs.writeFileSync(path.join(folder,'error.txt'),String(error.stack||error));app.exit(1)});
"""


def hit_test(record):
    user = ctypes.WinDLL('user32', use_last_error=True)
    user.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    user.GetWindowRect.argtypes = [W.HWND, ctypes.POINTER(W.RECT)]
    user.WindowFromPoint.argtypes = [W.POINT]
    user.WindowFromPoint.restype = W.HWND
    user.GetAncestor.argtypes = [W.HWND, W.UINT]
    user.GetAncestor.restype = W.HWND
    user.GetWindowDisplayAffinity.argtypes = [W.HWND, ctypes.POINTER(W.DWORD)]
    hwnd, back = int(record['hwnd']), int(record['back'])
    rect = W.RECT()
    if not user.GetWindowRect(hwnd, ctypes.byref(rect)):
        raise ctypes.WinError(ctypes.get_last_error())
    def hit(x, y):
        point = W.POINT(rect.left + int((rect.right-rect.left)*x),
                        rect.top + int((rect.bottom-rect.top)*y))
        window = user.WindowFromPoint(point)
        root = user.GetAncestor(window, 2) if window else 0
        return 'floating' if root == hwnd else 'backing' if root == back else 'none/other'
    affinity = W.DWORD()
    ok = user.GetWindowDisplayAffinity(hwnd, ctypes.byref(affinity))
    return {'occupied': hit(.25,.25), 'hole': hit(.75,.75),
            'displayAffinity': affinity.value if ok else None}


def isolated(runtime, fixture, report_path):
    folder = Path(fixture)
    (folder/'package.json').write_text('{"main":"main.cjs"}', encoding='utf-8')
    (folder/'main.cjs').write_text(HARNESS, encoding='utf-8')
    env = dict(os.environ, TURKCORD_SOURCE=str(ROOT))
    child = subprocess.Popen([str(runtime), str(folder)], env=env, creationflags=0x08000000)
    results = {}
    try:
        for phase in ('opaque', 'transparent', 'restored', 'resized', 'editor', 'editorClosed'):
            file = folder/(phase+'.json')
            deadline = time.monotonic()+25
            while time.monotonic() < deadline:
                if (folder/'error.txt').exists():
                    raise RuntimeError((folder/'error.txt').read_text())
                if file.exists():
                    try:
                        record = json.loads(file.read_text())
                        break
                    except (OSError, json.JSONDecodeError):
                        pass
                time.sleep(.04)
            else:
                raise TimeoutError(phase)
            record.update(hit_test(record))
            record.pop('hwnd'); record.pop('back')
            results[phase] = record
            (folder/(phase+'.ack')).touch()
        assert child.wait(timeout=10)==0
    finally:
        if child.poll() is None:
            child.terminate()
        Path(report_path).write_text(json.dumps(results, indent=2)+'\n', encoding='utf-8')
    for phase in ('transparent','restored','resized','editorClosed'):
        state = results[phase]
        assert state['view']['video']>0 and state['occupiedPixel'][3]==255, phase
        assert state['holePixel'][3]==0, (phase,state)
        assert state['occupied']=='floating' and state['hole']=='backing', (phase,state)
        assert not state['protected'] and state['displayAffinity'] == 0, (phase,state)
    assert results['editor']['holePixel'][3]==255 and results['editor']['hole']=='floating'
    return 0


def main():
    if len(sys.argv)>1 and sys.argv[1]=='--isolated':
        return isolated(*sys.argv[2:])
    cache = Path(os.environ['LOCALAPPDATA'])/'electron'/'Cache'
    archive = next(cache.rglob('electron-v45.8.2-win32-x64.zip'))
    expected='995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3'
    with archive.open('rb') as data:
        assert hashlib.file_digest(data,'sha256').hexdigest()==expected
    spec=importlib.util.spec_from_file_location('float_qa',HERE/'Test-DynamicFloating.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    report=Path(tempfile.gettempdir())/'turkcord-floating-compositor.json'
    with tempfile.TemporaryDirectory(prefix='turkcord-compositor-') as name:
        base=Path(name);fixture=base/'fixture';fixture.mkdir()
        runtime=base/'electron'
        with zipfile.ZipFile(archive) as compressed:
            compressed.extractall(runtime)
        return module.on_isolated_desktop([sys.executable,str(Path(__file__).resolve()),'--isolated',
                                           str(runtime/'electron.exe'),str(fixture),str(report)])


if __name__=='__main__':
    raise SystemExit(main())
