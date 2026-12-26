// Run with Electron. Uses a synthetic stream and a window created by the test.
const { app, BrowserWindow, ipcMain, protocol, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = process.env.TURKCORD_BOARD_TEST_ROOT || path.resolve(__dirname, '..');
const { SourceWindows } = require(path.join(root, 'native', 'whiteboard', 'source-window.cjs'));
const origin = 'app://board-test';
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
let boards, target, host;
function hitInsideTarget() {
  const bounds = target.getBounds(),
    point = screen.dipToScreenPoint({ x: bounds.x + 70, y: bounds.y + 190 });
  const packed = (BigInt.asUintN(32, BigInt(point.y)) << 32n) | BigInt.asUintN(32, BigInt(point.x));
  // Query the OS hit test at a point in our fixture without moving or clicking the user's mouse.
  const script = `Add-Type -Name Hit -Namespace Qa -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long p);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr w, uint f);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);';
    [void][Qa.Hit]::SetThreadDpiAwarenessContext([IntPtr](-4)); [Qa.Hit]::GetAncestor([Qa.Hit]::WindowFromPoint(${BigInt.asIntN(64, packed)}),2).ToInt64()`;
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    windowsHide: true,
    encoding: 'utf8',
  }).trim();
}
async function eventually(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 70));
  }
  throw Error(message);
}
// Read one pixel of a test-owned window through Win32 without sampling the desktop.
async function capturedWindowPixel(win, x, y) {
  const script = `Add-Type -AssemblyName System.Drawing
  Add-Type -Name InkCapture -Namespace Qa -MemberDefinition '
    [StructLayout(LayoutKind.Sequential)] public struct R { public int l,t,r,b; }
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out R rect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);'
  [void][Qa.InkCapture]::SetThreadDpiAwarenessContext([IntPtr](-4))
  $hw=[IntPtr]${win.getNativeWindowHandle().readBigUInt64LE()}
  $r=New-Object 'Qa.InkCapture+R'
  if(![Qa.InkCapture]::GetClientRect($hw,[ref]$r)){throw 'Invalid fixture HWND'}
  $bitmap=New-Object System.Drawing.Bitmap($r.r,$r.b)
  $g=[Drawing.Graphics]::FromImage($bitmap)
  $dc=$g.GetHdc();try{$ok=[Qa.InkCapture]::PrintWindow($hw,$dc,2)}finally{$g.ReleaseHdc($dc)}
  if(!$ok){throw 'Windows window capture failed'}
  $pixel=$bitmap.GetPixel([int]($r.r*${x}),[int]($r.b*${y})); $pixel.R; $pixel.G; $pixel.B
  $g.Dispose();$bitmap.Dispose()`;
  const run = require('node:util').promisify(require('node:child_process').execFile);
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', script], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 8500,
  });
  return stdout.trim().split(/\s+/).map(Number);
}
async function capturedInkPixel(win, x = 0.5, y = 0.75, channel = 'G') {
  return (await capturedWindowPixel(win, x, y))[{ R: 0, G: 1, B: 2 }[channel]];
}
async function verifyPaletteCapture(win) {
  assert.ok(win.isVisible(), 'native brush window is visible');
  assert.equal(win.isContentProtected(), false, 'brush window allows local screenshots');
  // Expanding and attaching the close control can reflow the swatches. Wait
  // until the DOM hit target and native viewport align on successive polls.
  let sample, previous;
  await eventually(async () => {
    sample = await win.webContents.executeJavaScript(`(()=>{
    const swatch=document.querySelector('[data-wb-color="#e05255"]'),rect=swatch.getBoundingClientRect();
    const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    if(!swatch.contains(document.elementFromPoint(x,y)))return null;
    return [x/innerWidth,y/innerHeight];
    })()`);
    const stable = sample && previous && sample.every((v, i) => v > 0 && v < 1 && v === previous[i]);
    previous = sample;
    return stable;
  }, 'expanded brush swatch lies within the palette window');
  const rgb = await capturedWindowPixel(win, ...sample);
  assert.ok(
    rgb.every((value, i) => Math.abs(value - [224, 82, 85][i]) < 12),
    'Windows capture lost the coral brush swatch: ' + rgb
  );
}
const dom = (win, js) => win.webContents.executeJavaScript(js, true);
async function controlCenter(win, selector) {
  return dom(
    win,
    `(()=>{
    const control=document.querySelector(${JSON.stringify(selector)});
    if(!control||control.disabled)return null;
    const r=control.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
    return r.width>0&&r.height>0&&control.contains(document.elementFromPoint(x,y))?
      {x:screenX+x,y:screenY+y}:null;
  })()`
  );
}
// Send pointer events to the same child DOMs used by a cross-window drag. The
// screen coordinates are synthetic and the physical mouse never moves.
async function pointer(win, selector, type, p) {
  await dom(
    win,
    `(()=>{
    const target=${selector ? 'document.querySelector(' + JSON.stringify(selector) + ')' : 'document'};
    target.dispatchEvent(new PointerEvent(${JSON.stringify(type)},{bubbles:true,cancelable:true,
      pointerType:'mouse',pointerId:9,isPrimary:true,button:${type === 'pointermove' ? -1 : 0},buttons:${type === 'pointerup' ? 0 : 1},
      screenX:${p.x},screenY:${p.y},clientX:${p.x}-screenX,clientY:${p.y}-screenY}));
  })()`
  );
}
// Two otherwise identical synthetic overlays distinguish snipping from ordinary occlusion.
async function testClipping(boards, target, canvas, directory) {
  const source = path.join(directory, 'Cover.cs'),
    compiler = path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await fs.writeFile(
    source,
    `using System; using System.Drawing; using System.Windows.Forms;
    class Cover { [STAThread] static void Main(string[] a) { var f=new Form();
      f.FormBorderStyle=FormBorderStyle.None;f.ShowInTaskbar=false;f.StartPosition=FormStartPosition.Manual;
      f.Bounds=new Rectangle(int.Parse(a[0]),int.Parse(a[1]),int.Parse(a[2]),int.Parse(a[3]));
      f.TopMost=true;f.Shown+=(s,e)=>{f.Activate();Console.WriteLine("ready");};
      var t=new Timer();t.Interval=15000;t.Tick+=(s,e)=>f.Close();t.Start();Application.Run(f); } }`
  );
  const ordinary = path.join(directory, 'QaCover.exe'),
    snip = path.join(directory, 'ScreenClippingHost.exe');
  execFileSync(
    compiler,
    ['/nologo', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/out:' + ordinary, source],
    { windowsHide: true }
  );
  await fs.copyFile(ordinary, snip);
  for (const [exe, keep] of [
    [ordinary, false],
    [snip, true],
  ]) {
    const r = target.getBounds(),
      child = require('node:child_process').spawn(exe, [r.x, r.y, r.width, r.height].map(String), {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    try {
      await new Promise((ok, fail) => {
        child.stdout.once('data', ok);
        child.once('error', fail);
        child.once('exit', () => fail(Error('cover closed early')));
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (!keep) await eventually(() => !canvas.isVisible(), 'ordinary covering window must hide source ink');
      else {
        assert.ok(boards.bounds && canvas.isVisible(), 'screen clipping overlay dismissed visible ink');
        assert.ok(
          (await capturedInkPixel(canvas)) > 145,
          'Windows capture of the test whiteboard lost the green annotation during snipping'
        );
        await verifyPaletteCapture(boards.windows.get('turkcord-board-switch'));
      }
    } finally {
      child.kill();
    }
    target.focus();
    await eventually(() => canvas.isVisible(), 'source did not return after clipping fixture');
  }
}
async function run() {
  app.setPath('userData', await fs.mkdtemp(path.join(os.tmpdir(), 'turkcord-board-test-')));
  await app.whenReady();
  protocol.handle('app', async (req) => {
    const name = new URL(req.url).pathname.slice(1);
    if (name === 'fixture')
      return new Response('<p id="notice"></p><canvas width="512" height="320"></canvas>', {
        headers: { 'content-type': 'text/html' },
      });
    if (/^icons\/[\w-]+\.svg$/.test(name))
      return new Response(await fs.readFile(path.join(root, 'app', name)), {
        headers: { 'content-type': 'image/svg+xml' },
      });
    if (name !== 'vendor/perfect-freehand/index.mjs' && !/^[\w.-]+$/.test(name))
      return new Response('', { status: 404 });
    return new Response(await fs.readFile(path.join(root, 'app', name)), {
      headers: {
        'content-type': name.endsWith('.html')
          ? 'text/html'
          : name.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
      },
    });
  });
  let copied, filterProbe;
  const floatingWindows = new Map();
  boards = new SourceWindows(screen, {
    onInkInVideo: (lease, on) => host.webContents.send('source-board-ink', lease, on),
    onFilterEnd: (lease) => host.webContents.send('source-board-filter-ended', lease),
    createFilter(options) {
      let markReady;
      const ready = new Promise((resolve) => {
        markReady = resolve;
      });
      filterProbe = { ...options, markReady, closed: false };
      return {
        ready,
        setExcluded: async (windows) => {
          filterProbe.exclude = windows;
        },
        close() {
          filterProbe.closed = true;
        },
      };
    },
  });
  host = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(root, 'preload.cjs'), backgroundThrottling: false },
  });
  target = new BrowserWindow({ width: 512, height: 320, frame: false, show: false, title: 'Whiteboard QA' });
  await target.loadURL(
    'data:text/html,<title>Whiteboard QA</title><body style="background:%23434248">Whiteboard QA</body>'
  );
  await target.webContents
    .executeJavaScript(`document.body.innerHTML='<input aria-label="Test input">';const input=document.querySelector('input');
    input.oninput=()=>document.body.style.background=input.value.length===1?'rgb(230,20,20)':'rgb(20,230,20)';input.focus();`);
  ipcMain.handle('window-visibility', () => ({ visible: true, focused: true }));
  ipcMain.handle('floating-window', (_event, req) => {
    const win = floatingWindows.get(req.name);
    if (!win || win.isDestroyed()) return null;
    if (req.action === 'move' && req.bounds) win.setBounds(req.bounds);
    if (req.action === 'show') win.showInactive();
    if (req.action === 'hide') win.hide();
    if (req.action === 'shape') win.setShape(req.rects);
    const bounds = win.getBounds();
    return {
      ...bounds,
      workArea: screen.getDisplayMatching(bounds).workArea,
      visible: win.isVisible(),
      minimized: false,
    };
  });
  host.webContents.setWindowOpenHandler(({ frameName }) =>
    boards.canOpen(frameName)
      ? { action: 'allow', overrideBrowserWindowOptions: boards.options() }
      : frameName.startsWith('turkcord-float')
        ? {
            action: 'allow',
            overrideBrowserWindowOptions: {
              show: false,
              frame: false,
              width: 440,
              height: 270,
              webPreferences: { backgroundThrottling: false },
            },
          }
        : { action: 'deny' }
  );
  host.webContents.on('did-create-window', (child, details) => {
    if (details.frameName.startsWith('turkcord-float')) {
      floatingWindows.set(details.frameName, child);
      boards.addFloatWindow(child);
      if (details.frameName === 'turkcord-float-tile-00000000-0000-4000-8000-000000000016')
        boards.addToolWindow(child);
    } else boards.attach(details.frameName, child);
  });
  ipcMain.handle('source-board', async (_event, action, token, draw) => {
    if (action === 'prepare') {
      const source =
        token === 'display'
          ? { id: 'screen:0:0', displayId: String(screen.getPrimaryDisplay().id) }
          : token === 'selected'
            ? { id: target.getMediaSourceId() }
            : null;
      return source && boards.prepare({ ...source, token: 'lease' }) ? 'lease' : null;
    }
    if (action === 'start') return boards.start(token);
    if (action === 'mode') return boards.mode(token, draw);
    if (action === 'floating-tools') return boards.setFloatingTools(token, draw);
    if (action === 'move-floating-tools') return boards.moveFloatingTools(token, draw);
    if (action === 'controls') return boards.setControls(token, draw);
    if (action === 'ink') return boards.setInk(token, draw);
    if (action === 'tools-image') return boards.toolsImage(token);
    if (action === 'copy-image') {
      copied = require('electron').nativeImage.createFromBuffer(Buffer.from(draw));
      return true;
    }
    if (action === 'close') boards.reset();
  });
  await host.loadURL(origin + '/fixture');
  target.showInactive();
  const fromHost = (js) => host.webContents.executeJavaScript(js, true);
  assert.equal(
    await fromHost(`(async()=>{
    const {DesktopWhiteboard}=await import('./whiteboard-source.js');
    const open=DesktopWhiteboard.prototype.open;
    DesktopWhiteboard.prototype.open=function(...args){globalThis.testBoard=this;return open.apply(this,args);};
    globalThis.errors=[];addEventListener('error',e=>errors.push(String(e.message)));
    globalThis.board=await import('./whiteboard.js');
    const {bindWhiteboardSource}=await import('./whiteboard-source.js');
    const fixture=document.querySelector('canvas'),ctx=fixture.getContext('2d');
    ctx.fillStyle='#080b10';ctx.fillRect(0,0,512,320);
    globalThis.track=fixture.captureStream(12).getVideoTracks()[0];
    setInterval(()=>{ctx.fillRect(0,0,512,320);track.requestFrame?.();},100);
    board.configureWhiteboardTransport({peers:()=>['test-peer'],send:()=>{}});
    bindWhiteboardSource(track,'selected');board.setWhiteboardCall('call');board.setWhiteboardScreen(track);
    return board.toggleWhiteboard();})()`),
    true
  );
  await eventually(() => boards.ready, 'native overlay did not start');
  await eventually(() => boards.bounds?.width > 0, 'source did not follow selected window');
  const canvas = boards.windows.get('turkcord-board-canvas'),
    chip = boards.windows.get('turkcord-board-switch');
  assert.equal(canvas.isVisible(), true);
  assert.equal(chip.isVisible(), true);
  assert.equal(boards.draw, false);
  const cb = canvas.getBounds(),
    tb = target.getBounds();
  for (const k of ['x', 'y', 'width', 'height'])
    assert.ok(Math.abs(cb[k] - tb[k]) < 12, `anchor ${k} ${cb[k]} versus ${tb[k]}`);
  await eventually(
    () => hitInsideTarget() === target.getNativeWindowHandle().readBigUInt64LE().toString(),
    'native click-through'
  );
  const js = (expr) => canvas.webContents.executeJavaScript(expr, true);
  const affinity = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      'Add-Type -Name Capture -Namespace Qa -MemberDefinition \'[DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr w, out uint f);\'; ' +
        [canvas, chip]
          .map(
            (win) =>
              '[uint32]$affinity=0; if([Qa.Capture]::GetWindowDisplayAffinity([IntPtr]' +
              win.getNativeWindowHandle().readBigUInt64LE() +
              ',[ref]$affinity)){$affinity}'
          )
          .join('; '),
    ],
    { windowsHide: true, encoding: 'utf8' }
  )
    .trim()
    .split(/\s+/);
  assert.deepEqual(
    affinity,
    ['0', '0'],
    'both layers must allow Windows screenshots while sharing an application'
  );
  const palette = (expr) => chip.webContents.executeJavaScript(expr, true);
  assert.equal(
    await palette(
      "!!document.querySelector('.wb-toolbar.wb-collapsed')&&!document.querySelector('.wb-source-switch')"
    ),
    true
  );
  await eventually(
    () => chip.getBounds().width < 85 && chip.getBounds().height < 85,
    'folded tools occupied the shared application'
  );
  const initial = chip.getBounds(),
    grip = await palette(
      "(()=>{const r=document.querySelector('.wb-collapse').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()"
    );
  chip.webContents.debugger.attach('1.3');
  try {
    const mouse = (type, x, buttons) =>
      chip.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type,
        x,
        y: grip[1],
        button: 'left',
        buttons,
        clickCount: 1,
      });
    await mouse('mousePressed', grip[0], 1);
    await new Promise((r) => setTimeout(r, 420));
    await mouse('mouseMoved', grip[0] + 54, 1);
    await eventually(
      () => chip.getBounds().x >= initial.x + 30,
      'folded palette did not follow its long-press drag'
    );
    await mouse('mouseReleased', grip[0], 0);
  } finally {
    chip.webContents.debugger.detach();
  }
  assert.equal(
    await palette("document.querySelector('.wb-collapse').getAttribute('aria-expanded')"),
    'false'
  );
  await palette("document.querySelector('.wb-collapse').click()");
  await eventually(
    () => palette("!document.querySelector('.wb-toolbar').classList.contains('wb-collapsed')"),
    'palette did not expand'
  );
  assert.equal(
    await palette("document.querySelector('.wb-close').getClientRects().length"),
    0,
    'no close action without a launcher'
  );
  await palette("document.querySelector('[data-wb-tool=pen]').click()");
  await eventually(
    () => boards.draw && chip.isVisible(),
    'failed to enter drawing mode with palette visible'
  );
  assert.equal(
    hitInsideTarget(),
    canvas.getNativeWindowHandle().readBigUInt64LE().toString(),
    'native drawing hit surface'
  );
  await js(`(()=>{const c=document.querySelector('.wb-canvas');
    const point=(kind,x,y)=>c.dispatchEvent(new PointerEvent(kind,{bubbles:true,clientX:x,clientY:y,button:0,pointerId:7,pointerType:'pen',pressure:.5}));
    point('pointerdown',70,190);point('pointermove',160,190);})()`);
  const heldPixel = () =>
    js(`(()=>{const c=document.querySelector('.wb-canvas'),r=c.getBoundingClientRect();
    return c.getContext('2d').getImageData(Math.round((120-r.x)*c.width/r.width),Math.round((190-r.y)*c.height/r.height),1,1).data[3]})()`);
  await eventually(async () => (await heldPixel()) > 0, 'ink failed to paint while the pen was still down');
  const location = await js('[120/innerWidth,190/innerHeight]');
  assert.ok(
    (await capturedInkPixel(canvas, ...location, 'R')) > 145,
    'Windows did not present the live stroke before pointer release'
  );
  await js(
    "document.querySelector('.wb-canvas').dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:160,clientY:190,button:0,pointerId:7,pointerType:'pen'}))"
  );
  await eventually(
    () => fromHost("board.whiteboardState('self:screen').objects.length===1"),
    'source drawing did not enter shared board'
  );
  // The text field belongs to the ink window, even while the tools live in
  // a separate native window. A click on a tool should commit exactly once.
  await palette("document.querySelector('[data-wb-tool=text]').click()");
  await eventually(
    () => js("document.querySelector('.wb-canvas').getBoundingClientRect().height>260"),
    'native canvas has not resized yet'
  );
  const placeText = () =>
    js(`(()=>{
    const canvas=document.querySelector('.wb-canvas');
    canvas.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:240,clientY:215,button:0,pointerId:11}));
    const input=document.activeElement,box=input.getBoundingClientRect();
    return input.matches('textarea.wb-text-editor')&&Math.abs(box.left-240)<1&&Math.abs(box.top-215)<1;
  })()`);
  assert.ok(await placeText(), 'inline editor is placed on the native ink surface');
  await canvas.webContents.insertText('Ekran notu');
  await palette("document.querySelector('[data-wb-tool=pen]').click()");
  await eventually(
    () => fromHost("board.whiteboardState('self:screen').objects[1]?.text==='Ekran notu'"),
    'toolbar click did not commit text'
  );
  await palette("document.querySelector('[data-wb-undo]').click()");
  await eventually(
    () => fromHost("board.whiteboardState('self:screen').objects.length===1"),
    'native text was not undone'
  );
  await palette("document.querySelector('[data-wb-tool=view]').click()");
  await eventually(
    () => !boards.draw && chip.isVisible(),
    'failed to restore click-through and switch button'
  );
  assert.equal(await palette("document.querySelector('.wb-collapse').getAttribute('aria-expanded')"), 'true');
  assert.equal(
    hitInsideTarget(),
    target.getNativeWindowHandle().readBigUInt64LE().toString(),
    'view mode passes input with palette open'
  );
  // Observe presented frames of our target only, while its ordinary input is changing.
  const presented = new Set();
  target.webContents.beginFrameSubscription(false, (img) => {
    const b = img.getSize(),
      p = img
        .crop({ x: Math.floor(b.width / 2), y: Math.floor(b.height / 2), width: 1, height: 1 })
        .toBitmap();
    if (p[2] > 180 && p[1] < 40) presented.add('red');
    if (p[1] > 180 && p[2] < 40) presented.add('green');
  });
  try {
    await target.webContents.insertText('a');
    await eventually(() => presented.has('red'), 'first typed change was not presented');
    await target.webContents.insertText('b');
    await eventually(() => presented.has('green'), 'next typed change was not presented');
  } finally {
    target.webContents.endFrameSubscription();
  }
  await fromHost(`(()=>{
    const state=board.whiteboardState('self:screen');
    board.receiveWhiteboardPacket('test-peer',{type:'submit',serial:state.serial,epoch:state.epoch,op:crypto.randomUUID(),
      edit:{action:'put',object:{id:crypto.randomUUID(),type:'line',color:'#62ceac',width:.012,points:[[.25,.75,.5],[.75,.75,.5]]}}},true);
  })()`);
  assert.equal(await fromHost("board.whiteboardState('self:screen').objects.length"), 2);
  await eventually(
    () =>
      js(
        `(()=>{const c=document.querySelector('.wb-canvas');return c.getContext('2d').getImageData(Math.floor(c.width/2),Math.round(c.height*.75),1,1).data[3]>0})()`
      ),
    'remote annotation did not render on source canvas in click-through mode'
  ).catch(async (error) => {
    const dbg =
      await js(`(()=>{const c=document.querySelector('.wb-canvas'),a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      return [c.width,c.height,document.visibilityState,c.parentElement.hidden,c.getBoundingClientRect().toJSON(),a.filter((n,i)=>i%4===3&&n>0).length]})()`);
    throw Error(
      error.message +
        ' ' +
        JSON.stringify([
          dbg,
          boards.bounds,
          boards.draw,
          canvas.isVisible(),
          await fromHost(`(()=>{const i=testBoard.current.instance;
      return [errors,i.closed,i.refreshFrame,i.cachedObjects.map(o=>o.type),i.container.isConnected,
       ...([i.committedLayer,i.canvas].map(layer=>{const ctx=layer.getContext('2d');return [layer.width,layer.height,ctx.isContextLost(),[...ctx.getImageData(layer.width>>1,Math.round(layer.height*.75),1,1).data]]})),
       i.item.sourceSurface,board.whiteboardState('self:screen').objects.map(o=>[o.type,o.points.length]),i.win.closed]})()`),
        ])
    );
  });
  await palette("document.querySelector('[data-wb-snapshot]').click()");
  await eventually(() => copied && !copied.isEmpty(), 'copy annotated screenshot of synthetic source').catch(
    async (error) => {
      throw Error(error.message + ' ' + (await js("document.querySelector('.wb-status').textContent")));
    }
  );
  const size = copied.getSize();
  assert.deepEqual(size, { width: 512, height: 320 });
  const pixel = (x, y) => Array.from(copied.crop({ x, y, width: 1, height: 1 }).toBitmap());
  assert.ok(pixel(256, 240)[1] > 160, 'copied image includes green remote ink');
  const bar = await palette(
    "(()=>{const r=document.querySelector('.wb-toolbar').getBoundingClientRect();return [Math.floor(r.x+9),Math.floor(r.y+9)]})()"
  );
  const frame = chip.getBounds(),
    source = canvas.getBounds();
  const bx = ((frame.x - source.x + bar[0]) * size.width) / source.width,
    by = ((frame.y - source.y + bar[1]) * size.height) / source.height;
  assert.ok(pixel(Math.floor(bx), Math.floor(by))[2] > 21, 'copied image includes private palette');
  await testClipping(boards, target, canvas, app.getPath('userData'));
  target.setBounds({ x: tb.x + 50, y: tb.y + 32, width: 480, height: 300 });
  target.focus();
  await eventually(
    () => Math.abs(canvas.getBounds().width - 480) < 12 && Math.abs(canvas.getBounds().x - (tb.x + 50)) < 12,
    'source resize/move did not follow target'
  );
  target.minimize();
  await eventually(
    () => !canvas.isVisible() && !chip.isVisible(),
    'minimized source left the overlay on the desktop'
  );
  target.restore();
  target.focus();
  await eventually(() => canvas.isVisible() && chip.isVisible(), 'restored source did not restore overlay');
  await fromHost('board.toggleWhiteboard()');
  await eventually(() => boards.windows.size === 0, 'close previous board');
  await fromHost(`(async()=>{
    const {createFloatingViewer}=await import('./floating-viewer.js'),stream=new MediaStream([track]);
    window.fixtureFeeds=[{key:'self:screen',self:true,lane:'screen',name:'QA share',stream}];
    const sources=()=>fixtureFeeds;
    window.viewer=createFloatingViewer({sources,isActive:()=>true,syncFeed:(c,i)=>{
      let v=c.querySelector('video');if(!v){v=document.createElement('video');v.srcObject=i.stream;c.prepend(v);}return v;
    }});
    viewer.open();
  })()`);
  const grid = () => floatingWindows.get('turkcord-float-grid');
  const boardControl = '.float-bar [data-float-action=whiteboard]',
    brushControl = '.float-bar [data-float-action=brushes]';
  const click = (win, selector) =>
    dom(win, 'document.querySelector(' + JSON.stringify(selector) + ').click()');
  await eventually(
    async () => grid() && (await controlCenter(grid(), boardControl)),
    'floating grid toolbar whiteboard control'
  );
  assert.equal(
    await dom(grid(), "!!document.querySelector('.floating-tile [data-float-action=whiteboard]')"),
    false
  );
  const gridBounds = grid().getBounds();
  grid().setBounds({
    x: screen.getPrimaryDisplay().workArea.x + 60,
    y: gridBounds.y,
    width: 245,
    height: 190,
  });
  await eventually(() => controlCenter(grid(), boardControl), 'board action fits a narrow toolbar');
  await click(grid(), boardControl);
  await eventually(() => boards.ready, 'toolbar did not enable the whiteboard');
  const nativePalette = boards.windows.get('turkcord-board-switch');
  await eventually(() => controlCenter(grid(), brushControl), 'collapsed brushes absent from toolbar');
  await eventually(
    () => !nativePalette.isVisible(),
    'duplicate collapsed desktop palette beside the toolbar'
  );
  await click(grid(), brushControl);
  await eventually(
    async () =>
      nativePalette.isVisible() &&
      (await dom(nativePalette, "!document.querySelector('.wb-toolbar').classList.contains('wb-collapsed')")),
    'toolbar click did not expand brushes'
  );
  await eventually(() => controlCenter(nativePalette, '.wb-close'), 'expanded palette has a return action');
  await verifyPaletteCapture(nativePalette);
  await click(nativePalette, '.wb-collapse');
  await eventually(
    () => !nativePalette.isVisible(),
    'folding the palette failed to return control to the toolbar'
  );
  await eventually(() => controlCenter(grid(), brushControl), 'folded brushes are back on the toolbar');
  await click(grid(), brushControl);
  await eventually(() => controlCenter(nativePalette, '.wb-close'), 'close button with launcher available');
  await click(nativePalette, '.wb-close');
  await eventually(
    async () => !nativePalette.isVisible() && (await controlCenter(grid(), brushControl)),
    'closing the palette failed to restore the launcher'
  );
  assert.ok(boards.ready, 'closing the palette must not end the drawing session');
  async function detachedBrush() {
    for (const [name, win] of floatingWindows) {
      if (
        name.startsWith('turkcord-float-tile-') &&
        !win.isDestroyed() &&
        (await dom(win, "!!document.querySelector('.float-brush-detached')"))
      )
        return win;
    }
  }
  for (const method of ['drag', 'button']) {
    const gripPoint = await controlCenter(grid(), brushControl),
      bounds = grid().getBounds();
    const away = { x: bounds.x + bounds.width + 140, y: gripPoint.y + 26 };
    await pointer(grid(), brushControl, 'pointerdown', gripPoint);
    await pointer(grid(), null, 'pointermove', away);
    await eventually(detachedBrush, 'dragging folded brushes off the toolbar did not lift a separate window');
    const detached = await detachedBrush();
    await pointer(detached, null, 'pointerup', away);
    await eventually(
      async () => !(await controlCenter(grid(), brushControl)),
      'drop outside did not detach brushes'
    );
    if (method === 'button') {
      await eventually(
        () => controlCenter(detached, '[data-float-action=reattach]'),
        'detached brushes have no return action'
      );
      await click(detached, '[data-float-action=reattach]');
    } else {
      const handle = '[data-float-action=brushes]';
      const start = await controlCenter(detached, handle),
        drop = await controlCenter(grid(), boardControl);
      assert.ok(start && drop, 'standalone brushes and the receiving toolbar are both reachable');
      await pointer(detached, handle, 'pointerdown', start);
      await pointer(detached, null, 'pointermove', drop);
      await pointer(detached, null, 'pointerup', drop);
    }
    await eventually(
      async () => detached.isDestroyed() && (await controlCenter(grid(), brushControl)),
      method + ' failed to re-dock brushes'
    );
  }
  await fromHost("viewer.detach('self:screen')");
  await eventually(
    () => controlCenter(grid(), boardControl),
    'toolbar whiteboard control disappeared when the video was detached'
  );
  await click(grid(), boardControl);
  await eventually(() => !boards.ready, 'toolbar did not stop the desktop whiteboard');
  await fromHost(`fixtureFeeds=[{key:'peer-test:screen',self:false,lane:'screen',watching:true,name:'Remote QA',stream:new MediaStream([track])}];
    board.receiveWhiteboardAnnouncement('peer-test:screen',{serial:1,epoch:crypto.randomUUID(),revision:0});viewer.update();`);
  await eventually(
    () => controlCenter(grid(), brushControl),
    'viewer did not get local brush controls for a remote whiteboard'
  );
  assert.equal(await controlCenter(grid(), boardControl), null, 'viewers cannot disable the sharer’s board');
  await click(grid(), brushControl);
  await eventually(
    () =>
      dom(
        grid(),
        '!!document.querySelector(\'[data-feed="peer-test:screen"] .wb-toolbar:not(.wb-collapsed):not([hidden])\')'
      ),
    'viewer could not expand their private palette'
  );
  assert.ok(await fromHost("board.whiteboardActive('peer-test:screen')"));
  await fromHost('viewer.close()');
  await fromHost('board.setWhiteboardScreen(null)');
  await eventually(
    () => !boards.windows.size && !boards.worker,
    'stopping share left native overlays running'
  );
  assert.equal(await fromHost("!!board.whiteboardState('self:screen')"), false);
  // The actual media track here is generated. Only the two test overlay HWNDs
  // are examined when exercising the whole-display window arrangement.
  await fromHost(`(async()=>{
    const source=document.createElement('canvas');source.width=800;source.height=450;
    globalThis.displayTrack=source.captureStream(1).getVideoTracks()[0];
    const {bindWhiteboardSource}=await import('./whiteboard-source.js');
    bindWhiteboardSource(displayTrack,'display','display');board.setWhiteboardScreen(displayTrack);board.toggleWhiteboard();
  })()`);
  await eventually(() => boards.ready && boards.bounds, 'full display whiteboard did not attach');
  const displayInk = boards.windows.get('turkcord-board-canvas'),
    privateTools = boards.windows.get('turkcord-board-switch');
  assert.equal(displayInk.isContentProtected(), false);
  assert.equal(privateTools.isContentProtected(), true);
  await eventually(() => privateTools.getBounds().width < 85, 'private tools masked the monitor');
  // Keep the mock track generated. The monitor source is never sampled.
  const prepared = boards.startFilter('lease', { fps: 60 });
  assert.deepEqual(filterProbe.exclude, [privateTools], 'only the brush palette is a private window');
  assert.equal(
    boards.commitFilter('lease'),
    false,
    'protect local controls until a clean display source is ready'
  );
  filterProbe.markReady();
  assert.equal(await prepared, true);
  assert.equal(privateTools.isContentProtected(), true, 'raw sender still active before commit');
  assert.equal(boards.commitFilter('stale'), false);
  assert.equal(boards.commitFilter('lease'), true);
  await click(privateTools, '.wb-collapse');
  await eventually(
    async () =>
      await dom(privateTools, "!document.querySelector('.wb-toolbar').classList.contains('wb-collapsed')"),
    'whole-display palette did not open'
  );
  await verifyPaletteCapture(privateTools);
  filterProbe.onFailure(Error('test filter loss'));
  assert.ok(
    filterProbe.closed && privateTools.isContentProtected(),
    'on filter failure, protect brushes before raw sharing resumes'
  );
  await fromHost(`(()=>{const state=board.whiteboardState('self:screen');
    board.receiveWhiteboardPacket('test-peer',{type:'submit',serial:state.serial,epoch:state.epoch,op:crypto.randomUUID(),
      edit:{action:'put',object:{id:crypto.randomUUID(),type:'rectangle',color:'#62ceac',width:.03,points:[[.12,.73,.5],[.86,.75,.5]]}}},true);
  })()`);
  await eventually(() => boards.ink?.rects?.length, 'display compositor has no ink region');
  await eventually(
    async () =>
      await displayInk.webContents.executeJavaScript(`(()=>{const c=document.querySelector('.wb-canvas');
    return c.getContext('2d').getImageData(c.width>>1,Math.floor(c.height*.75),1,1).data[3]>0})()`),
    'display ink vanished on the sharer'
  );
  assert.equal(await fromHost("board.whiteboardState('self:screen').inkInVideo"), true);
  await fromHost('board.setWhiteboardScreen(null)');
  await eventually(() => !boards.windows.size, 'full-display overlays remained after the share ended');
  console.log(
    'PASS: local brush capture, toolbar drag-out and return, protected handoff, drawing and cleanup.'
  );
}
function failed(err) {
  console.error(err);
  if (process.env.TURKCORD_BOARD_TEST_ERROR)
    require('node:fs').writeFileSync(process.env.TURKCORD_BOARD_TEST_ERROR, String(err.stack));
  boards?.reset();
  app.exit(1);
}
process.once('uncaughtException', failed);
run().then(() => app.exit(0), failed);
