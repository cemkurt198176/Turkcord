// Only pass a fixed YouTube watch URL to the OS. Never forward a peer-supplied URL.
const { LocalTimeline, browserSeek } = require('./app/wolfjam-sync.mjs');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { isAbsolute, join } = require('node:path');
const idOK = id => typeof id === 'string' && /^[\w-]{11}$/.test(id);

// Only a local click can use this alternative. No path or launch arguments
// are accepted from the renderer, the network, or the Windows search path.
function chromeLauncher() {
  if (process.platform!=='win32') return null;
  const exe=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
    .filter(dir=>dir && isAbsolute(dir))
    .map(dir=>join(dir,'Google','Chrome','Application','chrome.exe')).find(existsSync);
  if (!exe) return null;
  return url=>new Promise((resolve,reject)=>{
    const child=spawn(exe,[url],{stdio:'ignore'});
    child.once('error',reject);
    child.once('spawn',()=>{ child.unref(); resolve(); });
  });
}
module.exports = function createWolfJam({
  shell, watchTab = require('./wolfjam-window.cjs'), clock = () => performance.now(),
  fetchMetadata = fetch, now = Date.now, monitor = require('./wolfjam-monitor.cjs'),
  openChrome = chromeLauncher(),
}) {
  let lastOpen = -Infinity, lastLookup = -Infinity;
  let active, lookupTimer;
  const titles = new Map(), pendingTitles = new Map();
  function releaseTab(launch,close) {
    if (launch.closing) return launch.closing;
    const tab = launch.tab;
    launch.tab = null;
    // Both the URL marker and the expected title come from this PC.
    return launch.closing=tab?.release(close ? tab.title || launch.title || '' : '',close);
  }
  function stop(replace = false) {
    const prior = active;
    active = null;
    if (!prior) return;
    // Never resume a held player during replacement. If the guard refuses
    // to close the old tab, still stop its uniquely matched media session.
    prior.helper?.close(replace);
    return releaseTab(prior,replace);
  }
  async function dismiss() {
    // Detach before awaiting anything. A later launch owns a different tab.
    const prior = active;
    active = null;
    if (!prior || prior.timeline.current.mode === 'ended') return true;
    prior.helper?.close(false);
    if (!prior.tab) return false;
    // The host can dismiss before the first timeline sample. Only this
    // computer's tab guard or local metadata may identify the video.
    if (!prior.title && !prior.tab.title) prior.title = await title(prior.video);
    return releaseTab(prior,true);
  }
  async function disable() {
    const prior = active;
    active = null;
    if (!prior || prior.timeline.current.mode === 'ended') return true;
    // Stop our own browser playback without changing the room's queue.
    // An untracked tab has no close permission. The monitor can only pause
    // an unambiguous session matching this local launch.
    prior.helper?.close(true);
    const closed = await releaseTab(prior,true);
    return closed === true || (closed == null && !!prior.helper);
  }
  async function open(video,startAt=0,retryChrome=false) {
    if (!idOK(video)) throw Error('Invalid YouTube video');
    if (retryChrome!==false) {
      const old=active;
      if (retryChrome!==true || !openChrome || !old?.canRetry || old.video!==video ||
          old.tab?.browser!=='msedge.exe' || !old.tab.managed || old.retrying) return 'unavailable';
      old.retrying=true;
      // Do not create a second player if Edge navigated away or lost the
      // original tab. A new /play, disable or dismiss cancels the handoff.
      const closed=await old.tab.release(old.tab.title || old.title);
      if (old!==active) return 'unavailable';
      if (closed!==true) {
        old.retrying=false;
        old.canRetry=false;
        return 'unavailable';
      }
      old.helper?.close(false);
      active=null;
    }
    const stamp = now();
    if (stamp - lastOpen < 1200) throw Error('Please wait before opening another video');
    lastOpen = stamp;
    const prior = stop(true);
    const launch = active = { video, stamp, timeline:new LocalTimeline(), retryChrome };
    try {
      const closed=prior ? await prior : undefined;
      if (launch !== active) return;
      const seconds=Number.isSafeInteger(startAt) && startAt>0 && startAt<86400 ? startAt : 0;
      try { launch.tab = watchTab(video,retryChrome ? null : seconds); } catch { launch.tab = null; }
      const fragment = launch.tab ? '#wolfjam=' + launch.tab.token : '';
      const offset = Number.isSafeInteger(startAt) && startAt>0 && startAt<86400 ? '&t='+startAt+'s' : '';
      const url='https://www.youtube.com/watch?v=' + video + offset + fragment;
      if (retryChrome) await openChrome(url);
      else if (launch.tab?.opened) {
        if (!await launch.tab.opened) throw Error('Browser launch failed');
      } else await shell.openExternal(url);
      if (closed===false) return 'closeFailed';
      return launch.tab ? 'tracked' : 'unmanaged';
    } catch (e) { if (active === launch) stop(); throw e; }
  }

  // The local provider lookup also supplies the match key. Never trust a title
  // received from a peer to identify a Windows session.
  // Rate-limit actual network lookups, not reads of a known title. A
  // playlist can share in-flight lookups with the local playback monitor.
  function pumpTitles() {
    if (lookupTimer || !pendingTitles.size) return;
    const wait = lastLookup + 1000 - now();
    if (wait > 0) {
      lookupTimer = setTimeout(()=>{ lookupTimer=null; startLookup(); },wait);
    } else startLookup();
  }
  function startLookup() {
    const id = pendingTitles.has(active?.video) ? active.video : pendingTitles.keys().next().value;
    const resolve = pendingTitles.get(id);
    pendingTitles.delete(id);
    lastLookup = now();
    void fetchTitle(id).then(value=>{
      const item=titles.get(id);
      if (item) item.expires=now()+(value ? 300000 : 15000);
      resolve(value);
    });
    pumpTitles();
  }
  async function title(video) {
    if (!idOK(video)) return '';
    const cached=titles.get(video);
    if (cached && cached.expires>now()) return cached.result;
    if (pendingTitles.size>=25 && active?.video!==video) return '';
    titles.delete(video);
    if (titles.size>=64) titles.delete(titles.keys().next().value);
    const result=new Promise(resolve=>pendingTitles.set(video,resolve));
    titles.set(video,{result,expires:Infinity});
    pumpTitles();
    return result;
  }
  async function fetchTitle(video) {
    try {
      // Public title metadata only. Never request media, browser cookies or a user token.
      const url = new URL('https://www.youtube.com/oembed');
      url.searchParams.set('url', 'https://www.youtube.com/watch?v=' + video);
      url.searchParams.set('format','json');
      const r = await fetchMetadata(url, { redirect:'error', signal:AbortSignal.timeout(5000), credentials:'omit' });
      if (!r.ok) return '';
      const data = await r.json();
      return typeof data.title === 'string' ? data.title.slice(0,180) : '';
    } catch { return ''; }
  }
  async function sample(video, hold, seek) {
    const launch = active;
    if (!launch || video !== launch.video || launch.retrying) return null;
    if (launch.timeline.current.mode === 'ended') return launch.timeline.current;
    // Wait for the local tab claim before selecting between different
    // browsers with identical titles. Never use a peer's browser or title.
    const browser = launch.tab?.browser || (launch.retryChrome ? 'chrome.exe' : '');
    if (launch.tab?.pending && !launch.helper)
      return {mode:'waiting',time:0,duration:0,issue:'detecting'};
    // Public metadata may differ from the browser's localized title. Prefer a
    // late title from the verified tab until we have matched a local player.
    if (launch.helper && ((browser && launch.browser!==browser) ||
        (!launch.matched && launch.tab?.title && launch.tab.title!==launch.title))) {
      launch.helper.close();
      launch.helper=null;
      launch.matched=false;
    }
    if (!launch.helper) {
      const waiting = issue=>({ mode:'waiting',time:0,duration:0,issue });
      if (now() < (launch.retry || 0)) return waiting('monitor');
      // Keep polling the verified tab even if oEmbed takes several seconds.
      const known = (launch.matched && launch.title) || launch.tab?.title;
      const fallback = known || await Promise.race([title(video),
        new Promise(resolve=>setTimeout(()=>resolve(''),200))]);
      if (launch !== active) return null;
      const expected = known || launch.tab?.title || fallback;
      if (!expected) return waiting('metadata');
      launch.title = expected;
      launch.browser = launch.tab?.browser || browser;
      launch.measurement=null;
      try { launch.helper = monitor(expected,launch.stamp,launch.browser); } catch { launch.helper=null; }
      if (!launch.helper) { launch.retry=now()+2000; return waiting('monitor'); }
    }
    if (seek != null) {
      const {time,duration} = seek;
      // A second drag may arrive before Windows publishes the first new
      // position. Only reuse the duration measured on this same launch.
      const length = launch.timeline.current.duration || launch.seekDuration;
      if (!Number.isFinite(time) || !Number.isFinite(duration) || time<0 || time>=duration ||
          duration>86400 || !length || Math.abs(length-duration)>1.5 || time>=length)
        return {mode:'waiting',seeked:false};
      const reply = await launch.helper?.sample(true,{time,duration});
      if (launch !== active) return null;
      // Scrubbing back from the final seconds must never count as an end.
      if (reply?.seeked) {
        launch.seekDuration = length;
        launch.measurement=null;
        launch.seekTarget=time;
        launch.timeline = new LocalTimeline();
      }
      return {mode:'waiting',seeked:reply?.seeked===true};
    }
    let reading;
    try { reading = await launch.helper.sample(hold === true); } catch { reading=null; }
    if (launch !== active || launch.retrying) return null;
    // Only local measurements may confirm an end. Peer reports affect queue
    // timing but cannot request a tab close or supply a browser control.
    if (!reading) {
      // An exited helper will never deliver another reading. Recover on
      // this launch without opening another tab or discarding its marker.
      launch.helper.close();
      launch.helper=null;
      launch.retry=now()+2000;
    }
    const at=clock(), previous=launch.measurement;
    const local = launch.timeline.read(reading,at);
    const moved=launch.seekTarget==null && previous && launch.tab?.managed &&
      browserSeek(previous.reading,reading,at-previous.at);
    // Never echo a delayed confirmation of our own shared or corrective seek.
    if (local.duration && Math.abs(local.time-launch.seekTarget)<=0.5) delete launch.seekTarget;
    launch.measurement=local.duration && ['playing','paused','held'].includes(local.mode)
      ? {reading,at} : null;
    launch.canRetry=false;
    if (local.mode==='waiting') {
      const issue = !reading ? 'monitor' : reading.mode==='ambiguous' ? 'ambiguous'
        : reading.mode==='missing' ? (['start','stale','title'].includes(reading.reason) ? reading.reason : 'browser')
        : 'timeline';
      if (!launch.matched && !launch.retryChrome && browser==='msedge.exe' &&
          launch.tab?.managed && openChrome && ['start','timeline','title','stale'].includes(issue)) {
        launch.missingSince ??= clock();
        if (clock()-launch.missingSince>=6000) {
          launch.canRetry=true;
          return {...local,issue,canRetryChrome:true};
        }
      } else launch.missingSince=null;
      return {...local,issue};
    }
    launch.missingSince=null;
    if (local.duration) launch.matched=true;
    if (moved && launch.measurement) return {...local,browserSeek:true};
    if (hold && local.mode==='playing') return {...local,issue:'control'};
    if (local.mode === 'ended') {
      launch.helper?.close(false);
      launch.helper = null;
      const closed = await releaseTab(launch,true);
      if (launch !== active) return null;
      if (closed === false) return {...local,closeFailed:true};
    }
    return local;
  }
  return { open, title, sample, stop, disable, dismiss };
};
