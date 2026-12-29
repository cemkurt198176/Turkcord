// Run with Electron on an isolated Win32 desktop. All media and visibility
// transitions belong to this fixture. It never captures a display or camera.
const { app, BrowserWindow, ipcMain, protocol, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const root = process.env.TURKCORD_BOARD_TEST_ROOT || path.resolve(__dirname, '..');
const { GRID_WINDOW: GRID, BRUSH_WINDOW: PILL, brushWindowOptions } = require(path.join(root, 'app/floating-native-contract.mjs'));
const action = (name) => '[data-float-action="' + name + '"]',
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
const failures = [],
  passed = [];
function check(name, condition) {
  (condition ? passed : failures).push(name);
}
async function until(fn, message) {
  for (let i = 0; i < 75; i++) {
    if (await fn()) return;
    await sleep(60);
  }
  throw Error(message);
}
const dom = (win, code) => win.webContents.executeJavaScript(code, true);
async function center(win, selector) {
  return dom(
    win,
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;
    const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
    return r.width&&r.height&&e.contains(document.elementFromPoint(x,y))?{x,y}:null;})()`
  );
}
async function mouse(win, type, p, button = type === 'mouseMoved' ? 'none' : 'left') {
  if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
    type,
    ...p,
    button,
    buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  });
}
function nativeRegionSize(win) {
  const query = `
import ctypes as c, sys
from ctypes import wintypes as w
c.windll.user32.SetProcessDpiAwarenessContext(c.c_void_p(-4))
hwnd=w.HWND(int(sys.argv[1]))
g=c.windll.gdi32
g.CreateRectRgn.restype=w.HRGN
region=w.HRGN(g.CreateRectRgn(0,0,0,0))
try:
    if c.windll.user32.GetWindowRgn(hwnd,region) < 2: raise ValueError('missing window region')
    r=w.RECT()
    g.GetRgnBox(region,c.byref(r))
    print(r.right-r.left,r.bottom-r.top)
finally:
    g.DeleteObject(region)
`;
  const handle = win.getNativeWindowHandle().readBigUInt64LE().toString();
  return require('node:child_process').execFileSync('python', ['-c', query, handle], {windowsHide:true,encoding:'utf8'}).trim().split(/\s+/).map(Number);
}
async function click(win, selector) {
  let at;
  await until(async () => (at = await center(win, selector)), 'missing click target ' + selector);
  await mouse(win, 'mousePressed', at);
  await mouse(win, 'mouseReleased', at);
}
async function sendAtScreen(win, kind, p) {
  const b = win.getBounds(),
    v = await dom(win, '[innerWidth,innerHeight]');
  return mouse(win, kind, { x: ((p.x - b.x) * v[0]) / b.width, y: ((p.y - b.y) * v[1]) / b.height });
}
async function run() {
  const scratch = process.env.TURKCORD_BOARD_TEST_ERROR
    ? path.dirname(path.resolve(process.env.TURKCORD_BOARD_TEST_ERROR))
    : os.tmpdir();
  app.setPath('userData', await fs.mkdtemp(path.join(scratch, 'turkcord-float-lifecycle-')));
  await app.whenReady();
  const settings = new Map();
  ipcMain.on('profile-setting', (event, op, key, value) => {
    if (op === 'set') settings.set(key, value);
    if (op === 'remove') settings.delete(key);
    if (op === 'clear') settings.clear();
    event.returnValue = { value: op === 'list' ? Array.from(settings, ([key,value]) => ({key,value})) : null };
  });
  ipcMain.on('desktop-language-read', event => { event.returnValue = 'tr'; });
  protocol.handle('app', async (req) => {
    const name = new URL(req.url).pathname.slice(1);
    if (name === 'fixture')
      return new Response('<body></body>', { headers: { 'content-type': 'text/html' } });
    if (
      !/^[\w.-]+$/.test(name) &&
      !/^icons\/[\w-]+\.svg$/.test(name) &&
      !/^locales\/[a-zA-Z-]+\.json$/.test(name) &&
      !/^characters\/[\w-]+\.mjs$/.test(name) &&
      name !== 'vendor/perfect-freehand/index.mjs'
    )
      return new Response('', { status: 404 });
    const type = name.endsWith('.html')
      ? 'text/html'
      : name.endsWith('.css')
        ? 'text/css'
        : name.endsWith('.svg')
          ? 'image/svg+xml'
          : name.endsWith('.json') ? 'application/json' : 'text/javascript';
    return new Response(await fs.readFile(path.join(root, 'app', name)), {
      headers: { 'content-type': type },
    });
  });
  const host = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(root, 'preload.cjs'), backgroundThrottling: false },
  });
  const children = new Map(),
    nativeActions = [];
  const { SourceWindows } = require(path.join(root, 'native', 'whiteboard', 'source-window.cjs'));
  const sourceBoard = new SourceWindows(screen);
  const drawFold = process.env.TURKCORD_TEST_DRAW_FOLD === '1';
  let sharedApp;
  let state = { revision: 1, visible: true, focused: true, auxiliaryFocused: false };
  const post = (s) => host.webContents.send('window-visibility-change', s);
  function focusMain(focused, auxiliaryFocused = false) {
    state = { revision: state.revision + 1, visible: true, focused, auxiliaryFocused };
    post(state);
  }
  const child = (name) => {
    const win = children.get(name);
    return win && !win.isDestroyed() ? win : null;
  };
  const grid = () => child(GRID),
    pill = () => child(PILL);
  const visible = (win) => Boolean(win && !win.isDestroyed() && win.isVisible());
  const floatState = (win) => ({
    ...win.getBounds(),
    workArea: screen.getDisplayMatching(win.getBounds()).workArea,
    visible: visible(win),
  });
  host.webContents.setWindowOpenHandler(({ frameName }) =>
    sourceBoard.canOpen(frameName)
      ? { action: 'allow', overrideBrowserWindowOptions: sourceBoard.options() }
      : frameName === GRID || frameName === PILL
        ? {
            action: 'allow',
            overrideBrowserWindowOptions: {
              frame: false,
              show: false,
              width: 460,
              height: 280,
              skipTaskbar: true,
              ...(frameName === PILL ? { thickFrame: false, resizable: false, ...brushWindowOptions } : {}),
              webPreferences: { backgroundThrottling: false },
            },
          }
        : { action: 'deny' }
  );
  host.webContents.on('did-create-window', (win, d) => {
    if (d.frameName === GRID || d.frameName === PILL) {
      children.set(d.frameName, win);
      sourceBoard.addFloatWindow(win);
      if (d.frameName === PILL) sourceBoard.addToolWindow(win);
    } else sourceBoard.attach(d.frameName, win);
  });
  let startSource;
  const sourceMayStart = new Promise((resolve) => {
    startSource = resolve;
  });
  ipcMain.handle('source-board', async (_e, act, lease, payload) => {
    if (act === 'prepare') {
      await sourceMayStart;
      if (drawFold)
        return sourceBoard.prepare({
          id: 'screen:0:0',
          displayId: String(screen.getPrimaryDisplay().id),
          token: 'display-lease',
        })
          ? 'display-lease'
          : null;
      return sharedApp && sourceBoard.prepare({ id: sharedApp.getMediaSourceId(), token: 'app-lease' })
        ? 'app-lease'
        : null;
    }
    if (act === 'start') return sourceBoard.start(lease);
    if (act === 'controls') return sourceBoard.setControls(lease, payload);
    if (act === 'ink') return sourceBoard.setInk(lease, payload);
    if (act === 'mode') return sourceBoard.mode(lease, payload);
    if (act === 'floating-tools') return sourceBoard.setFloatingTools?.(lease, payload);
    if (act === 'move-floating-tools') return sourceBoard.moveFloatingTools(lease, payload);
    if (act === 'close') sourceBoard.reset();
  });
  ipcMain.handle('window-visibility', () => state);
  ipcMain.handle('window-action', (_e, act) => {
    if (act === 'restore') {
      focusMain(true);
      return true;
    }
    return false;
  });
  ipcMain.handle('floating-window', (_e, req) => {
    const win = child(req.name);
    if (!win) return null;
    if (['hide', 'show', 'close'].includes(req.action)) nativeActions.push([req.name, req.action]);
    switch (req.action) {
      case 'move':
        win.setBounds(req.bounds);
        break;
      case 'shape':
        win.setShape(req.rects);
        break;
      case 'show':
        win.showInactive();
        break;
      case 'hide':
        win.hide();
        break;
      case 'close':
        win.close();
        return true;
    }
    return floatState(win);
  });
  await host.loadURL('app://lifecycle/fixture');
  await dom(
    host,
    `(async()=>{
    const feed=document.createElement('canvas');feed.width=160;feed.height=90;
    const ctx=feed.getContext('2d');ctx.fillStyle='green';ctx.fillRect(0,0,160,90);const stream=feed.captureStream(10);
    setInterval(()=>ctx.fillRect(0,0,160,90),100);
    const {configureWhiteboardTransport,setWhiteboardCall,receiveWhiteboardAnnouncement}=await import('./whiteboard.js');
    configureWhiteboardTransport({peers:()=>['fixture-peer'],send:()=>{}});setWhiteboardCall('fixture-call');
    const key='fixture-peer:screen';receiveWhiteboardAnnouncement(key,{serial:1,revision:0,epoch:crypto.randomUUID()});
    const {createFloatingViewer}=await import('./floating-viewer.js');const {syncFeed}=await import('./call-view.js');
    window.fixtureSources=[{key,self:false,lane:'screen',name:'Test screen',watching:true,stream}];
    window.fixtureViewer=createFloatingViewer({sources:()=>fixtureSources,syncFeed,
      isActive:()=>true,onReturn:()=>window.desktop.windowAction('restore')});fixtureViewer.update();
  })()`
  );
  if (drawFold) {
    startSource();
    focusMain(false);
    await dom(
      host,
      `(async()=>{
      const board=await import('./whiteboard.js'),source=await import('./whiteboard-source.js');
      const profile=(await import('./state.js')).getProfile();
      localStorage.setItem('turkcord.whiteboard.palette.'+(profile.peerId||profile.username||'local')+'.source',JSON.stringify({x:.76,y:.84,vertical:true,folded:true}));
      const stream=fixtureSources[0].stream,track=stream.getVideoTracks()[0];
      source.bindWhiteboardSource(track,'display-lease','display');board.setWhiteboardScreen(track);
      fixtureSources=[{key:'self:screen',self:true,lane:'screen',name:'Test display',stream}];fixtureViewer.update();
    })()`
    );
    await click(grid(), action('whiteboard'));
    await until(() => sourceBoard.ready, 'source board must be running');
    const ink = sourceBoard.windows.get('turkcord-board-canvas'),
      tools = sourceBoard.windows.get('turkcord-board-switch');
    const boardState = () =>
      dom(
        host,
        "import('./whiteboard.js').then(m=>{const s=m.whiteboardState('self:screen');return [s.epoch,...s.objects.map(o=>o.id)]})"
      );
    const initial = await boardState();
    for (let i = 0; i < 4; i++) {
      await click(grid(), action('brushes'));
      await until(
        async () => visible(tools) && (await center(tools, '.wb-grip')),
        'unfold the source palette ' + i
      );
      if (i === 2) await click(tools, '.wb-rotate');
      await click(tools, '[data-wb-tool=pen]');
      await until(() => sourceBoard.draw, 'select pen');
      ink.focus();
      const p = await center(ink, '.wb-canvas');
      assert.ok(p, 'drawing surface is available');
      await mouse(ink, 'mousePressed', p);
      for (let j = 1; j <= 7; j++) await mouse(ink, 'mouseMoved', { x: p.x + j * 3, y: p.y + j });
      await mouse(ink, 'mouseReleased', { x: p.x + 21, y: p.y + 7 });
      await until(async () => (await boardState()).length === i + 2, 'stroke was committed');
      const before = await boardState();
      await click(tools, '.wb-collapse');
      await until(() => !visible(tools), 'fold source palette ' + i);
      assert.ok(visible(grid()) && (await center(grid(), action('brushes'))));
      assert.equal(before[0], initial[0]);
      const origin = await center(grid(), action('brushes'));
      grid().focus();
      await mouse(grid(), 'mousePressed', origin);
      await mouse(grid(), 'mouseReleased', origin);
      await until(
        async () => visible(tools) && (await center(tools, '.wb-collapse')),
        'reopen after committed stroke ' + i
      );
      assert.ok(tools.isFocused(), 'the explicitly reopened palette must receive input');
      await click(tools, '[data-wb-tool=brush]');
      assert.equal(
        await dom(tools, "document.querySelector('[data-wb-tool=brush]').getAttribute('aria-pressed')"),
        'true'
      );
      assert.deepEqual(await boardState(), before);
      await click(tools, '.wb-collapse');
      await until(() => !visible(tools), 'fold before next stroke');
    }
    check('four strokes survive folding and reopening with horizontal and vertical palettes', true);
    return;
  }
  const first = state;
  focusMain(false);
  await until(
    async () => visible(grid()) && (await center(grid(), action('brushes'))),
    'automatic grid after leaving the call'
  );
  const original = grid();
  // A stale native event and a DOM focus event from a popup interaction must
  // never cause an auto grid to vanish, even for one native hide/show cycle.
  const grip = await center(grid(), '.float-window-grip'),
    origin = grid().getBounds();
  assert.ok(grip);
  const trace = nativeActions.length;
  await mouse(grid(), 'mousePressed', grip);
  await mouse(grid(), 'mouseMoved', { x: grip.x + 9, y: grip.y });
  focusMain(false, true);
  post(first);
  await dom(host, "dispatchEvent(new Event('focus'))");
  await sleep(230);
  check(
    'owner focus handoff keeps the auto grid visible throughout the drag',
    visible(grid()) && !nativeActions.slice(trace).some(([n, a]) => n === GRID && a === 'hide')
  );
  if (!visible(grid())) focusMain(false);
  await until(() => visible(grid()), 'restore auto grid after baseline regression');
  const end = { x: origin.x + grip.x + 62, y: origin.y + grip.y + 25 };
  await sendAtScreen(grid(), 'mouseMoved', end);
  await sendAtScreen(grid(), 'mouseReleased', end);
  await sleep(160);
  check('auto grid moved using its grip', Math.abs(grid().getBounds().x - origin.x) > 8);
  const b = grid().getBounds(),
    handle = await center(grid(), action('brushes'));
  assert.ok(handle);
  const outside = { x: b.x - 85, y: b.y + 65 };
  await mouse(grid(), 'mousePressed', handle);
  await mouse(grid(), 'mouseMoved', { x: handle.x - 14, y: handle.y + 2 });
  await until(
    async () => pill() && (await center(pill(), action('brushes'))),
    'lift the collapsed brush pill'
  );
  await sendAtScreen(pill(), 'mouseMoved', outside);
  await sendAtScreen(pill(), 'mouseReleased', outside);
  await until(() => visible(pill()), 'drop the remote brush pill outside the grid');
  await sleep(120);
  const tool = pill();
  async function checkSquare(win) {
    const box = await dom(win, `(()=>{const root=document.querySelector('#floating-call'), el=root.querySelector('button');
      return [el.offsetWidth,el.offsetHeight,root.offsetWidth,root.offsetHeight,root.querySelectorAll('button').length]})()`);
    assert.deepEqual(box, [25,25,25,25,1], 'folded panel contains one toolbar-sized button');
    const [width,height] = nativeRegionSize(win);
    const pixels = await dom(win, "25 * devicePixelRatio");
    assert.ok(Math.abs(width-pixels)<=1 && Math.abs(height-pixels)<=1, `native clickable region ${width} × ${height} should match the button (${pixels}px), window ${JSON.stringify(win.getBounds())}, viewport ${await dom(win,'[innerWidth,innerHeight]')}`);
  }
  await checkSquare(tool);
  await click(tool, action('brushes'));
  await until(
    () => dom(grid(), "!!document.querySelector('.wb-toolbar:not(.wb-collapsed):not([hidden])')"),
    'expand remote brushes from the lifted pill'
  );
  await dom(
    grid(),
    "window.originalPanel=document.querySelector('.wb-toolbar:not(.wb-collapsed)');window.originalVideo=document.querySelector('video');"
  );
  const toolGrip = await center(tool, action('brushes')),
    toolBounds = tool.getBounds();
  await mouse(tool, 'mousePressed', toolGrip);
  await mouse(tool, 'mouseMoved', { x: toolGrip.x + 4, y: toolGrip.y + 3 });
  const brushTrace = nativeActions.length;
  focusMain(false, true);
  post(first);
  await dom(host, "dispatchEvent(new Event('focus'))");
  await sleep(210);
  check(
    'detached brush interaction leaves both auto windows visible',
    visible(grid()) && visible(tool) && !nativeActions.slice(brushTrace).some(([, a]) => a === 'hide')
  );
  focusMain(false);
  await until(() => visible(grid()), 'restore automatic grid for collapse');
  const dropPoint = { x: toolBounds.x + toolGrip.x - 24, y: toolBounds.y + toolGrip.y + 31 };
  await sendAtScreen(tool, 'mouseMoved', dropPoint);
  await sendAtScreen(tool, 'mouseReleased', dropPoint);
  await sleep(120);
  check(
    'moving the detached brushes keeps the remote tools open',
    visible(tool) &&
      Math.abs(tool.getBounds().y - toolBounds.y) > 10 &&
      (await dom(grid(), "!originalPanel.classList.contains('wb-collapsed')"))
  );
  await click(grid(), action('collapse'));
  await until(
    () => dom(grid(), "document.querySelector('#floating-call')?.dataset.mode==='dock'"),
    'collapse the grid'
  );
  await dom(host, 'fixtureViewer.update()');
  await sleep(200);
  check(
    'collapsed grid stays visible alongside the same detached brush window',
    visible(grid()) && pill() === tool && visible(tool)
  );
  await click(grid(), action('expand'));
  await until(
    async () =>
      await dom(
        grid(),
        "document.querySelector('#floating-call')?.dataset.mode==='grid'&&!!document.querySelector('video')"
      ),
    'expand the grid again'
  );
  await sleep(220);
  check('expansion preserves the raised brush window', pill() === tool && visible(tool));
  check(
    'expanded remote toolbar retains its node, open state and video element',
    await dom(
      grid(),
      "originalPanel.isConnected&&originalVideo.isConnected&&!!originalPanel.getClientRects().length&&!originalPanel.hidden&&!originalPanel.classList.contains('wb-collapsed')"
    )
  );
  if (pill() === tool && visible(tool)) {
    await click(grid(), action('return'));
    await until(() => state.focused && !visible(grid()), 'legitimate main call return');
    await sleep(220);
    check(
      'returning to the owner hides the detached brushes without destroying their window',
      pill() === tool && !visible(tool)
    );
    focusMain(false);
    await until(() => visible(grid()) && visible(tool), 'leaving again restores both floating windows');
    await dom(tool, `document.querySelector('${action('brushes')}').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true}))`);
    await until(
      async () => !pill() && (await center(grid(), action('brushes'))),
      'return brushes to toolbar'
    );
  }
  await click(grid(), action('collapse'));
  await until(
    () => dom(grid(), "document.querySelector('#floating-call')?.dataset.mode==='dock'"),
    'shrink with brushes attached'
  );
  const dockBrush = await center(grid(), action('brushes'));
  check('attached brushes stay reachable on the rail', Boolean(dockBrush));
  if (dockBrush) {
    await click(grid(), action('brushes'));
    await until(
      () => dom(grid(), "document.querySelector('#floating-call')?.dataset.mode==='grid'"),
      'brush shortcut restores the grid'
    );
    check(
      'rail shortcut opens the same remote toolbar',
      await dom(
        grid(),
        "originalPanel.isConnected&&originalVideo.isConnected&&!originalPanel.hidden&&!originalPanel.classList.contains('wb-collapsed')"
      )
    );
  } else await click(grid(), action('expand'));
  await until(async () => await center(grid(), action('return')), 'expanded toolbar ready');
  check('automatic grid keeps its native window', grid() === original);
  await click(grid(), action('return'));
  await until(() => state.focused && !visible(grid()), 'real Return to call hides the grid');
  await sleep(220);
  check('return to main call hides the automatic grid', !visible(grid()));
  focusMain(false);
  await until(() => visible(grid()), 'leaving again restores the auto grid');
  await click(grid(), action('close'));
  await until(() => !visible(grid()), 'close the auto grid');
  await dom(host, 'fixtureViewer.update()');
  await sleep(200);
  check('explicit close remains dismissed while the user stays away', !visible(grid()));
  // A share of an application is followed by HWND. Cover it with another
  // test-owned window and exercise the sharer's real tools and their HWND.
  sharedApp = new BrowserWindow({
    x: 16,
    y: 20,
    width: 640,
    height: 480,
    frame: false,
    show: false,
    skipTaskbar: true,
  });
  await sharedApp.loadURL('data:text/html,<title>Test shared app</title>');
  sharedApp.showInactive();
  await dom(
    host,
    `(async()=>{
    const board=await import('./whiteboard.js'),{bindWhiteboardSource}=await import('./whiteboard-source.js');
    const raw=fixtureSources[0].stream.getVideoTracks()[0].clone();
    bindWhiteboardSource(raw,'fixture-application');board.setWhiteboardScreen(raw);
    fixtureSources=[{key:'self:screen',self:true,lane:'screen',name:'Shared app',stream:new MediaStream([raw])}];fixtureViewer.update();
  })()`
  );
  await until(
    async () => visible(grid()) && (await center(grid(), action('whiteboard'))),
    'automatic grid returned for a new local share'
  );
  await click(grid(), action('whiteboard'));
  await click(grid(), action('brushes'));
  startSource();
  await until(() => sourceBoard.ready && sourceBoard.bounds, 'native board follows the test app');
  let tools = sourceBoard.windows.get('turkcord-board-switch'),
    ink = sourceBoard.windows.get('turkcord-board-canvas');
  await until(
    async () => visible(tools) && sourceBoard.floatAnchor && (await center(tools, '.wb-grip')),
    'expand native brushes even when clicked during whiteboard startup'
  );
  // An owner activation after a tool-window handoff is a *current* Windows
  // focus report. No input was sent to the main call window.
  const ownerHandoff = async () => {
    focusMain(false, true);
    await sleep(75);
    focusMain(true);
    await sleep(190);
  };
  await ownerHandoff();
  check(
    'the sharer’s floating preview does not intercept clicks with a second inline brush palette',
    await dom(
      grid(),
      `(()=>{const o=document.querySelector('[data-whiteboard-owner="self:screen"]');return o&&o.querySelector('.wb-toolbar').hidden&&getComputedStyle(o.querySelector('canvas')).pointerEvents==='none';})()`
    )
  );
  check(
    'fresh owner activation after expanding brushes keeps the automatic grid visible',
    visible(grid()) && visible(tools)
  );
  const cover = new BrowserWindow({
    ...sharedApp.getBounds(),
    frame: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
  });
  try {
    await cover.loadURL('data:text/html,<title>Test covering app</title>');
    cover.showInactive();
    await until(() => !visible(ink), 'covered source hides its ink');
    check(
      'covering the shared app leaves the sharer’s expanded palette visible',
      visible(tools) && tools.getParentWindow() === null
    );
    if (visible(tools)) {
      const handle = await center(tools, '.wb-grip');
      assert.ok(handle);
      const before = tools.getBounds();
      const dest = { x: before.x + handle.x - 42, y: before.y + handle.y + 45 };
      await mouse(tools, 'mousePressed', handle);
      await sendAtScreen(tools, 'mouseMoved', dest);
      await sendAtScreen(tools, 'mouseReleased', dest);
      await sleep(140);
      const after = tools.getBounds();
      const moved = visible(tools) && Math.abs(before.x - after.x) + Math.abs(before.y - after.y) > 10;
      check('native palette moves while its source is covered', moved);
      if (!moved)
        failures.push(
          JSON.stringify({
            before,
            after,
            handle,
            dest,
            position: sourceBoard.floatPosition,
            anchor: sourceBoard.floatAnchor,
            shape: sourceBoard.controls,
            workArea: screen.getDisplayMatching(before).workArea,
          })
        );
      const fold = await center(tools, '.wb-collapse');
      await mouse(tools, 'mousePressed', fold);
      await sleep(450);
      await mouse(tools, 'mouseMoved', { x: fold.x + 1, y: fold.y + 1 });
      await mouse(tools, 'mouseReleased', fold);
      await sleep(100);
      check('a stationary long click on the expanded palette folds it', !visible(tools));
      if (visible(tools)) await click(tools, '.wb-collapse');
      await until(() => !visible(tools), 'fold native brushes while the source is covered');
      await until(
        async () => visible(pill()) && (await center(pill(), action('brushes'))),
        'a moved palette folds to a standalone button'
      );
      await checkSquare(pill());
      check(
        'the moved palette folds in place and has a single launcher',
        Math.abs(pill().getBounds().x - after.x) < 6 &&
          Math.abs(pill().getBounds().y - after.y) < 6 &&
          !(await center(grid(), action('brushes')))
      );
      await click(pill(), action('brushes'));
      await until(
        async () => !visible(pill()) && visible(tools) && (await center(tools, '.wb-close')),
        'the detached icon reopens the palette without a duplicate button'
      );
      await click(tools, '.wb-collapse');
      await until(() => visible(pill()) && !visible(tools), 'fold onto the same detached button');
      const start = await center(pill(), action('brushes'));
      const drop = await center(grid(), '.float-window-grip');
      const bar = grid().getBounds();
      const target = { x: bar.x + drop.x, y: bar.y + drop.y };
      await mouse(pill(), 'mousePressed', start);
      await sendAtScreen(pill(), 'mouseMoved', target);
      await until(
        () => dom(grid(), "!!document.querySelector('[data-brush-drop]')"),
        'the receiving bar highlights under the cursor'
      );
      await sendAtScreen(pill(), 'mouseReleased', target);
      await until(
        async () => !pill() && (await center(grid(), action('brushes'))),
        'a folded palette dropped on the bar reattaches'
      );
      check('the brush icon docks without stopping the board', sourceBoard.ready);
      await click(grid(), action('collapse'));
      await until(
        () => dom(grid(), "!!document.querySelector('.float-dock-grip')"),
        'collapse the receiving bar'
      );
      const dock = grid().getBounds(),
        grip = await center(grid(), '.float-dock-grip');
      const railIcon = await center(grid(), '.float-dock-controls ' + action('brushes'));
      await mouse(grid(), 'mousePressed', railIcon);
      const away = { x: dock.x - 100, y: dock.y - 85 };
      await sendAtScreen(grid(), 'mouseMoved', away);
      await until(
        async () => visible(pill()) && (await center(pill(), action('brushes'))),
        'drag the icon off the collapsed bar'
      );
      await sendAtScreen(pill(), 'mouseReleased', away);
      await until(
        async () => !(await center(grid(), '.float-dock-controls ' + action('brushes'))),
        'the collapsed bar releases its launcher'
      );
      const back = { x: dock.x + grip.x, y: dock.y + grip.y };
      await mouse(pill(), 'mousePressed', await center(pill(), action('brushes')));
      await sendAtScreen(pill(), 'mouseMoved', back);
      await sendAtScreen(pill(), 'mouseReleased', back);
      await until(
        async () => !pill() && (await center(grid(), '.float-dock-controls ' + action('brushes'))),
        'drop the icon back on the collapsed bar'
      );
      check('the collapsed bar accepts the same brush icon', sourceBoard.ready);
      await click(grid(), action('expand'));
      await until(
        async () => await center(grid(), '.float-bar ' + action('brushes')),
        'restore the expanded bar'
      );
      await ownerHandoff();
      // After a native toolbar folds away a follow-up click may be routed to
      // the underlying call window instead of the popup that just disappeared.
      await mouse(host, 'mousePressed', { x: 15, y: 15 });
      await mouse(host, 'mouseReleased', { x: 15, y: 15 });
      await sleep(90);
      check(
        'folding onto an automatically displayed grid leaves a visible and clickable brush button',
        visible(grid()) && Boolean(await center(grid(), action('brushes')))
      );
      if (visible(grid())) {
        for (let cycle = 0; cycle < 12; cycle++) {
          await click(grid(), action('brushes'));
          await until(
            async () => visible(tools) && (await center(tools, '.wb-collapse')),
            'reopen without revisiting the call'
          );
          await click(tools, '.wb-collapse');
          await until(() => !visible(tools), 'fold onto the grid');
          await mouse(host, 'mousePressed', { x: 16, y: 16 });
          await mouse(host, 'mouseReleased', { x: 16, y: 16 });
          assert.ok(
            visible(grid()) && (await center(grid(), action('brushes'))),
            'lost launcher on fold ' + (cycle + 1)
          );
        }
        check(
          'twelve folds keep the launcher available through follow-up clicks in the underlying app',
          visible(grid()) && Boolean(await center(grid(), action('brushes')))
        );
        const boardEpoch = await dom(
          host,
          "import('./whiteboard.js').then(m=>m.whiteboardState('self:screen').epoch)"
        );
        tools.destroy();
        await until(() => !sourceBoard.ready && ink.isDestroyed(), 'test closes the native controls');
        await dom(host, 'fixtureViewer.update()');
        await click(grid(), action('brushes'));
        await until(
          () => sourceBoard.ready && visible(sourceBoard.windows.get('turkcord-board-switch')),
          'reopen a lost palette using the same brush button'
        );
        tools = sourceBoard.windows.get('turkcord-board-switch');
        ink = sourceBoard.windows.get('turkcord-board-canvas');
        check(
          'replacing a lost palette keeps the same drawing session',
          (await dom(host, "import('./whiteboard.js').then(m=>m.whiteboardState('self:screen').epoch)")) ===
            boardEpoch
        );
        await click(tools, '.wb-collapse');
        await until(() => !visible(tools), 'fold recovered palette');
        await click(grid(), action('brushes'));
        await until(
          async () => visible(tools) && (await center(tools, '.wb-collapse')),
          'reopen native palette before closing its grid'
        );
        await click(grid(), action('close'));
        await until(() => !grid(), 'explicitly close the launcher');
        await until(
          () => !sourceBoard.ready && !visible(ink) && !visible(tools),
          'closing the main floating window ends the shared board'
        );
        check('closing the grid also removes detached drawing controls', !pill());
      }
    }
  } finally {
    cover.destroy();
  }
  check('uncovering the source after closing the grid cannot revive old ink', !visible(ink));
  await dom(host, "import('./whiteboard.js').then(b=>b.setWhiteboardScreen(null))");
  sharedApp.destroy();
  await dom(host, 'fixtureViewer.close()');
}
run()
  .catch((e) => failures.push(String(e.stack)))
  .finally(async () => {
    const message = JSON.stringify({ passed, failures });
    if (process.env.TURKCORD_BOARD_TEST_ERROR)
      await fs.writeFile(process.env.TURKCORD_BOARD_TEST_ERROR, message);
    console.log(message);
    app.exit(failures.length ? 1 : 0);
  });
