// WolfJam owns this Chromium window. The user's default browser is never consulted.
const {randomUUID} = require('node:crypto');

function watchURL(video, seconds) {
  if (typeof video !== 'string' || !/^[\w-]{11}$/.test(video) ||
      !Number.isFinite(seconds) || seconds < 0 || seconds >= 86400) throw Error('Invalid watch link');
  const url = new URL('https://www.youtube.com/watch');
  url.searchParams.set('v', video);
  if (Math.floor(seconds)) url.searchParams.set('t', Math.floor(seconds) + 's');
  return url.href;
}

function allowed(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      ['www.youtube.com','youtube.com','m.youtube.com','consent.youtube.com','consent.google.com'].includes(u.hostname);
  } catch { return false; }
}

module.exports = function createWolfJam({BrowserWindow, session, closed = () => {}, startMonitor = require('./wolfjam-monitor.cjs')}) {
  let tab, partition, navigation, monitor;
  function makeWindow() {
    if (!partition) {
      partition = session.fromPartition('wolfjam-' + randomUUID());
      partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      partition.setPermissionCheckHandler(() => false);
      partition.on('will-download', event => event.preventDefault());
    }
    const win = new BrowserWindow({title:'WolfJam · Turkcord', width:980, height:640, show:false,
      autoHideMenuBar:true, backgroundColor:'#19191b', webPreferences:{
        session:partition, sandbox:true, contextIsolation:true, nodeIntegration:false, webviewTag:false,
        autoplayPolicy:'document-user-activation-required',
      }});
    if (process.platform==='win32') win.setAppDetails({appId:'Turkcord.WolfJam'});
    win.setMenu(null);
    const contents = win.webContents;
    contents.setWindowOpenHandler(() => ({action:'deny'}));
    for (const event of ['will-navigate','will-redirect']) contents.on(event,(e,url) => {
      if (!allowed(e.url ?? url)) e.preventDefault();
    });
    contents.on('media-started-playing', () => { if (navigation && tab === win) navigation.media = 'playing'; });
    contents.on('media-paused', () => { if (navigation && tab === win) navigation.media = 'paused'; });
    win.on('closed', () => {
      if (tab !== win) return;
      const key = navigation?.key;
      monitor?.stop(); monitor=null;
      tab = navigation = null;
      if (key) closed(key);
    });
    return win;
  }
  async function open(video, seconds=0, key) {
    const url = watchURL(video,seconds);
    if (typeof key !== 'string' || !/^[\da-f-]{36}\.\d{1,16}$/i.test(key)) throw Error('Invalid room track');
    if (!tab) tab = makeWindow();
    const entry = navigation = {video, key, media:'waiting', failed:false};
    try { await tab.loadURL(url); }
    catch (error) {
      if (navigation !== entry) return;
      entry.failed = true;
      throw error;
    }
  }
  function show() {
    if (!tab || tab.isDestroyed()) return false;
    if (tab.isMinimized()) tab.restore();
    tab.show();
    tab.focus();
    return true;
  }
  function stop() {
    const old = tab;
    tab = navigation = null;
    monitor?.stop(); monitor=null;
    if (old && !old.isDestroyed()) old.destroy();
    return true;
  }
  async function sample(video) {
    const entry=navigation;
    if (!tab || entry?.video !== video) return null;
    const url = new URL(tab.webContents.getURL() || 'about:blank');
    const matches = allowed(url.href) && url.pathname === '/watch' && url.searchParams.get('v') === video;
    const title=matches ? tab.webContents.getTitle().replace(/\s*[-–]\s*YouTube\s*$/i,'').trim().slice(0,180) : '';
    const status={mode:entry.failed ? 'error' : entry.media,title};
    if (!title || title==='YouTube' || entry.media==='waiting') return status;
    monitor ??= startMonitor();
    const raw=await monitor?.sample();
    if (entry!==navigation) return null;
    const reading=measuredPosition(raw,title,Date.now());
    if (reading?.ended) {
      // A player may publish Paused at its exact end. Require prior playback
      // and a stable terminal reading instead of treating each pause as completion.
      if (entry.lastTime>=reading.duration-5 && entry.lastTime<=reading.duration) {
        entry.terminalSince ??= performance.now();
        if (performance.now()-entry.terminalSince>=1500) Object.assign(status,reading);
      }
    } else {
      entry.terminalSince=null;
      if (reading && status.mode==='playing') {
        entry.lastTime=reading.time;
        Object.assign(status,reading,{sourceAgeMs:Math.max(0,Date.now()-raw.updated)});
      }
    }
    return status;
  }
  return {open,show,stop,sample,reset(){ stop(); partition = null; }};
};
module.exports.watchURL = watchURL;

function measuredPosition(raw,title,now) {
  if (!raw || typeof raw.title!=='string' || raw.title.trim().normalize('NFC')!==title.normalize('NFC') ||
      !Number.isFinite(raw.duration) || raw.duration<1 || raw.duration>=86400 ||
      !Number.isFinite(raw.seconds) || raw.seconds<0 || raw.seconds>raw.duration+0.2) return null;
  if (['stopped','paused'].includes(raw.mode) && Math.abs(raw.duration-raw.seconds)<0.05)
    return {time:raw.duration,duration:raw.duration,ended:true};
  const age=(now-raw.updated)/1000;
  if (raw.mode!=='playing' || raw.rate!==1 || !Number.isFinite(age) || age < -1 || age>raw.duration+2) return null;
  // Windows timestamps the last position change. Polling frequently does
  // not mean Windows refreshes that timestamp every time.
  const time=raw.seconds+Math.max(0,age);
  if (time>=raw.duration) return null;
  return {time,duration:raw.duration};
}
module.exports.measuredPosition=measuredPosition;
