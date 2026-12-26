// Run with the portable Electron runtime. WGC captures only an offscreen
// window containing generated colors. Never reads the desktop.
const { app, BrowserWindow, protocol } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = process.env.TURKCORD_BOARD_TEST_ROOT || path.resolve(__dirname, '..');
const { startFilteredDisplay } = require(path.join(root, 'native', 'whiteboard', 'filtered-display.cjs'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'turkcord-display-fixture-'));
app.setPath('userData', profile);
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);
const page = '<!doctype html><meta charset="utf-8"><canvas width="128" height="128"></canvas>';
let capture, fixture, source;
app
  .whenReady()
  .then(async () => {
    console.log(
      execFileSync(path.join(root, 'native', 'whiteboard', 'FilteredDisplay.exe'), ['--probe'], {
        encoding: 'utf8',
        windowsHide: true,
      }).trim()
    );
    protocol.handle('app', () => new Response(page, { headers: { 'Content-Type': 'text/html' } }));
    fixture = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(root, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    await fixture.loadURL('app://fixture/screen');
    source = new BrowserWindow({
      x: -30000,
      y: -30000,
      width: 128,
      height: 128,
      frame: false,
      show: false,
      skipTaskbar: true,
      backgroundColor: '#00ff00',
      webPreferences: { backgroundThrottling: false },
    });
    await source.loadURL(
      'data:text/html,<style>html{background:lime}i{display:block;width:2px;height:2px;animation:mark 0.3s infinite alternate}@keyframes mark{from{background:black}to{background:white}}</style><i></i>'
    );
    source.showInactive();
    await fixture.webContents.executeJavaScript(`
    window.received=0;
    window.addEventListener('message',e=>{
      if(e.data?.type!=='turkcord-private-display-frame'||e.data.lease!=='fixture-lease')return;
      const f=e.data.frame;
      try{
        const ctx=document.querySelector('canvas').getContext('2d',{willReadFrequently:true});
        ctx.drawImage(f,0,0);
        const pixel=ctx.getImageData(32,24,1,1).data;
        if(f.displayWidth>=100&&f.displayHeight>=100&&pixel[1]>245&&pixel[2]<10&&pixel[0]<10)window.received++;
      }finally{f.close();}
    });
  `);
    let markEnded;
    const ended = new Promise((resolve) => {
      markEnded = resolve;
    });
    capture = startFilteredDisplay({
      fixtureWindow: source,
      target: fixture.webContents.mainFrame,
      token: 'fixture-lease',
      onFailure: markEnded,
    });
    await capture.ready;
    capture.setFrameRate(24);
    let received = 0;
    for (let i = 0; i < 100 && received < 9; i++) {
      await new Promise((resolve) => setTimeout(resolve, 70));
      received = await fixture.webContents.executeJavaScript('window.received');
    }
    assert.ok(
      received >= 9,
      'Expected GPU fixture frames to reach sandboxed page and re-use all three native buffers; received ' +
        received
    );
    console.log(received + ' WGC frames from the generated window verified through the production preload.');
    source.destroy();
    source = null;
    const stopped = await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 3000))]);
    assert.ok(stopped, 'The native helper did not retire when the fixture window closed.');
    console.log('Closing the captured window retired its session.');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    capture?.close();
    fixture?.destroy();
    source?.destroy();
    app.exit(process.exitCode || 0);
  });
