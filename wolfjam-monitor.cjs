const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

// Each helper is bound to a locally verified public video title. No arbitrary
// process, title or transport command comes from a channel participant.
module.exports = function startMonitor(title, launched, browser) {
  if (process.platform !== 'win32' || !title || /[\r\n\0]/.test(title)) return null;
  const args = [String(launched)];
  if (browser) {
    if (!['firefox.exe','chrome.exe','msedge.exe','brave.exe'].includes(browser)) return null;
    args.push(browser);
  }
  const child = spawn(join(__dirname,'native','WolfJamTransport.exe'), args, {
    windowsHide:true, stdio:['pipe','pipe','ignore'],
  });
  const lines = createInterface({input:child.stdout});
  let done = false, pending, timeout, watchdog, killTimer;
  function finish(value = null) {
    clearTimeout(timeout);
    const resolve = pending;
    pending = null;
    resolve?.(value);
  }
  function close(replace = false) {
    if (done) return;
    done = true;
    clearTimeout(watchdog);
    finish();
    if (child.stdin.writable) child.stdin.end(replace ? 'replace\n' : 'end\n');
    killTimer = setTimeout(()=>child.kill(),2500);
    killTimer.unref();
  }
  child.on('error',()=>close());
  child.stdin.on('error',()=>close());
  child.on('exit',()=>{
    done = true;
    clearTimeout(killTimer);
    clearTimeout(watchdog);
    finish();
  });
  lines.on('line',line=>{
    if (!pending) return;
    try { finish(JSON.parse(line)); } catch { finish(); }
  });
  child.stdin.write(title + '\n');
  function sample(hold,seek) {
    if (done || pending) return null;
    clearTimeout(watchdog);
    if (hold) watchdog = setTimeout(()=>sample(false),3000);
    return new Promise(resolve=>{
      pending = resolve;
      timeout = setTimeout(()=>close(),2400);
      if (seek) child.stdin.write('seek '+Math.floor(seek.time*1000)+' '+Math.round(seek.duration*1000)+'\n');
      else child.stdin.write(hold ? 'hold\n' : 'poll\n');
    });
  }
  return { close, sample };
};
