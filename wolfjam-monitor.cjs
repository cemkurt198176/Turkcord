const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

// Reads only the OS-published media session for this app. An absent, stalled,
// or ambiguous session produces no reading and cannot trigger a correction.
module.exports=function startMonitor() {
  if (process.platform !== 'win32') return null;
  const exe=join(__dirname,'native','WolfJamTimeline.exe');
  const proc=spawn(exe,[],
    {stdio:['pipe','pipe','ignore'],windowsHide:true});
  const lines=createInterface({input:proc.stdout});
  let pending, ended=false, timer;
  function settle(value) {
    clearTimeout(timer);
    const resolve=pending;
    pending=null;
    resolve?.(value);
  }
  function stop(){
    ended=true;
    settle(null);
    if (!proc.killed) proc.kill();
  }
  proc.on('error',()=>{ended=true;settle(null);});
  proc.once('exit',()=>{ended=true;settle(null);});
  proc.stdin.on('error',stop);
  lines.on('line',line=>{
    try { settle(line.length<=2048 ? JSON.parse(line) : null); } catch { settle(null); }
  });
  return {stop,sample(){
    if (pending || ended) return null;
    return new Promise(resolve=>{
      pending=resolve;
      timer=setTimeout(stop,4000);
      proc.stdin.write('sample\n');
    });
  }};
};
