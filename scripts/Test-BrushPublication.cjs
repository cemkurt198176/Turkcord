// Real Windows capture from an explicitly selected, test-owned offscreen HWND.
const { app, BrowserWindow, ipcMain, protocol } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const root = process.env.TURKCORD_BOARD_TEST_ROOT || path.resolve(__dirname, '..');
const { startFilteredDisplay } = require(path.join(root, 'native', 'whiteboard', 'filtered-display.cjs'));
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
async function eventually(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 70));
  }
  throw Error(message);
}
async function run() {
  app.setPath('userData', await fs.mkdtemp(path.join(os.tmpdir(), 'turkcord-rtc-brush-test-')));
  await app.whenReady();
  protocol.handle('app', async (req) => {
    const name = new URL(req.url).pathname.slice(1);
    if (name === 'fixture')
      return new Response('<body></body>', { headers: { 'content-type': 'text/html' } });
    if (name !== 'vendor/perfect-freehand/index.mjs' && !/^[\w.-]+$/.test(name))
      return new Response('', { status: 404 });
    return new Response(await fs.readFile(path.join(root, 'app', name)), {
      headers: { 'content-type': 'text/javascript' },
    });
  });
  const host = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(root, 'preload.cjs'),
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  await host.loadURL('app://rtc-test/fixture');
  const fromHost = (text) => host.webContents.executeJavaScript(text, true);
  let gpuFixture, capture, commitState, filterFailure, filterStarted;
  ipcMain.handle('source-board', async (_event, action, lease) => {
    if (action === 'filter-start') {
      // Supplying only the fixture HWND makes an accidental monitor capture impossible.
      capture = startFilteredDisplay({
        token: lease,
        target: host.webContents.mainFrame,
        fixtureWindow: gpuFixture,
        onFailure: (e) => {
          filterFailure = e.message;
        },
      });
      filterStarted = true;
      await capture.ready;
      return true;
    }
    if (action === 'filter-commit') {
      commitState = await fromHost(
        `({raw:rawCopy.readyState,local:displayTrack.readyState,switched:publication.outgoingScreen(displayTrack)!==rawCopy})`
      );
      return true;
    }
    if (action === 'filter-stop') {
      capture?.close();
      return true;
    }
  });
  // WGC reads only the test-owned green window by its HWND. A separate raw
  // track painted magenta proves the substitution at the RTC receiver.
  gpuFixture = new BrowserWindow({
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
  await gpuFixture.loadURL(
    'data:text/html,<style>html{background:lime}i{display:block;width:25vw;height:20vh;animation:f 0.3s infinite alternate}@keyframes f{from{background:green}to{background:lime}}</style><i></i>'
  );
  gpuFixture.showInactive();
  await fromHost(`(async()=>{
    const raw=document.createElement('canvas');raw.width=160;raw.height=90;
    const ctx=raw.getContext('2d');ctx.fillStyle='#ff00ff';ctx.fillRect(0,0,160,90);
    const stream=raw.captureStream(20);window.displayTrack=stream.getVideoTracks()[0];
    window.fixtureTicker=setInterval(()=>ctx.fillRect(0,0,160,90),50);
    window.importedCount=0;addEventListener('message',e=>{if(e.data?.type==='turkcord-private-display-frame')importedCount++;});
    const {bindWhiteboardSource}=await import('./whiteboard-source.js');
    const {syncFeed}=await import('./call-view.js');
    window.publication=await import('./display-publication.js');
    bindWhiteboardSource(displayTrack,'display','display');
    window.rawCopy=publication.outgoingScreen(displayTrack);
    const previewHolder=document.createElement('div');document.body.append(previewHolder);
    window.selfPreview=syncFeed(previewHolder,{key:'self:screen',self:true,lane:'screen',stream});
    await selfPreview.play();
    window.pixelAt=image=>{const sample=document.createElement('canvas');sample.width=1;sample.height=1;
      const read=sample.getContext('2d');read.drawImage(image,0,0,1,1);return [...read.getImageData(0,0,1,1).data].slice(0,3);};
    window.senderPc=new RTCPeerConnection({iceServers:[]});window.watcherPc=new RTCPeerConnection({iceServers:[]});
    const sender=senderPc.addTrack(rawCopy,new MediaStream([rawCopy]));window.replaceFailure='';
    window.remoteVideo=document.createElement('video');remoteVideo.muted=true;remoteVideo.autoplay=true;
    document.body.append(remoteVideo);
    watcherPc.ontrack=e=>{remoteVideo.srcObject=new MediaStream([e.track]);};
    window.replaceOutgoing=()=>{void sender.replaceTrack(publication.outgoingScreen(displayTrack)).catch(e=>{replaceFailure=e.message;});};
    addEventListener('screen-publication-changed',replaceOutgoing);
    const completeIce=pc=>new Promise((resolve,reject)=>{
      if(pc.iceGatheringState==='complete'){resolve();return;}
      const timer=setTimeout(()=>reject(Error('loopback ICE gathering timed out')),6500);
      pc.addEventListener('icegatheringstatechange',()=>{if(pc.iceGatheringState==='complete'){clearTimeout(timer);resolve();}});
    });
    await senderPc.setLocalDescription(await senderPc.createOffer());await completeIce(senderPc);
    await watcherPc.setRemoteDescription(senderPc.localDescription);
    await watcherPc.setLocalDescription(await watcherPc.createAnswer());await completeIce(watcherPc);
    await senderPc.setRemoteDescription(watcherPc.localDescription);
  })()`);
  try {
    await eventually(
      () => fromHost('remoteVideo.readyState>=2&&pixelAt(remoteVideo)[0]>225&&pixelAt(remoteVideo)[1]<20'),
      'local peer did not receive the original synthetic magenta screen'
    );
    await fromHost("publication.beginPrivateDisplay(displayTrack,'lease',()=>true)");
    await eventually(() => commitState, 'packaged GPU fixture never produced a consumable frame').catch(
      (e) => {
        throw Error(
          e.message +
            ' (helper started: ' +
            Boolean(filterStarted) +
            ', helper error: ' +
            (filterFailure || 'none') +
            ')'
        );
      }
    );
    assert.deepEqual(
      commitState,
      { raw: 'ended', local: 'live', switched: true },
      'discard the old outgoing clone before enabling capture of the local palette'
    );
    const filtered = await fromHost(`(async()=>{
      const output=publication.outgoingScreen(displayTrack),reader=new MediaStreamTrackProcessor({track:output}).readable.getReader();
      let timeout;
      try{
        const frame=await Promise.race([reader.read().then(r=>r.value),new Promise((_,fail)=>timeout=setTimeout(()=>fail(Error('outgoing frame timeout')),4000))]);
        try{return [frame.displayWidth,frame.displayHeight,...pixelAt(frame)];}finally{frame.close();}
      }finally{clearTimeout(timeout);await reader.cancel();}
    })()`);
    assert.ok(
      filtered[0] >= 64 && filtered[1] >= 64 && filtered[2] < 12 && filtered[3] > 240 && filtered[4] < 12,
      'expected green fixture in outgoing track, got ' + filtered
    );
    await eventually(
      () => fromHost('selfPreview.readyState>=2&&pixelAt(selfPreview)[1]>240&&pixelAt(selfPreview)[0]<12'),
      'local self-preview did not display the filtered green source'
    ).catch(async (e) => {
      throw Error(
        e.message +
          ' ' +
          (await fromHost('JSON.stringify([selfPreview.readyState,selfPreview.paused,pixelAt(selfPreview)])'))
      );
    });
    await eventually(
      () => fromHost('remoteVideo.readyState>=2&&pixelAt(remoteVideo)[1]>225&&pixelAt(remoteVideo)[0]<20'),
      'WebRTC receiver did not switch from raw magenta to filtered green'
    ).catch(async (e) => {
      const state = await fromHost(`(async()=>{
        const stats=[...(await senderPc.getStats()).values(),...(await watcherPc.getStats()).values()];
        return {pixel:pixelAt(remoteVideo),color:pixelAt(selfPreview),replaceFailure,connection:senderPc.connectionState,importedCount,
          sender:senderPc.getSenders()[0].track?.readyState,outgoing:publication.outgoingScreen(displayTrack).readyState,
          source:stats.filter(x=>x.type==='media-source').map(x=>[x.width,x.height,x.frames,x.framesPerSecond]),
          rtp:stats.filter(x=>['outbound-rtp','inbound-rtp'].includes(x.type)).map(x=>[x.type,x.frameWidth,x.frameHeight,x.framesEncoded,x.framesDecoded])};
      })()`);
      throw Error(e.message + ' ' + JSON.stringify(state));
    });
    capture.close();
    host.webContents.send('source-board-filter-ended', 'lease');
    await eventually(
      () => fromHost('remoteVideo.readyState>=2&&pixelAt(remoteVideo)[0]>225&&pixelAt(remoteVideo)[1]<20'),
      'local peer did not resume the ordinary screen after closing brushes'
    );
  } finally {
    await fromHost(
      "removeEventListener('screen-publication-changed',replaceOutgoing);senderPc.close();watcherPc.close();publication.forgetDisplay(displayTrack);clearInterval(fixtureTicker);displayTrack.stop();selfPreview.remove();remoteVideo.remove();"
    );
    capture?.close();
    gpuFixture.destroy();
  }
  console.log(
    'PASS: generated window, filtered outgoing and local preview, WebRTC loopback receiver, old-track retirement.'
  );
}
const deadline = setTimeout(() => {
  console.error('Timed out waiting for the RTC fixture');
  app.exit(1);
}, 35000);
run().then(
  () => {
    clearTimeout(deadline);
    app.exit(0);
  },
  (err) => {
    clearTimeout(deadline);
    console.error(err);
    app.exit(1);
  }
);
