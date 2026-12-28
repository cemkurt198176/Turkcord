const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

// The marker is local, random and added only to the URL fragment. This helper
// opens the canonical watch URL on the first attempt only.
module.exports = function watchTab(video, startAt=null) {
  if (typeof video!=='string' || !/^[\w-]{11}$/.test(video)) throw Error('Invalid YouTube video');
  const exe=join(__dirname,'native','WolfJamTab.exe');
  if (process.platform!=='win32' || !existsSync(exe)) return null;
  const token=randomBytes(16).toString('hex');
  const sources=new Set(['chrome.exe','msedge.exe','brave.exe','firefox.exe']);
  let helper, startup, retry, closing, sent=false, done=false, resolve;
  let source='', observed='', attempts=0;
  let confirm;
  const opened=startAt===null ? null : new Promise(r=>{confirm=r;});
  const result=new Promise(r=>{resolve=r;});
  function detach() {
    clearTimeout(startup);
    const child=helper;
    helper=null;
    if (child && child.exitCode===null && !child.killed) child.kill();
  }
  function finish(success) {
    if (done) return;
    done=true;
    confirm?.(false);
    clearTimeout(closing);
    clearTimeout(retry);
    detach();
    resolve(success);
  }
  function watch() {
    if (sent || done) return;
    attempts++;
    // A browser can still be starting or its accessibility tree may be
    // late. Retry the same local marker without ever opening a new URL.
    const args=[token,video];
    if (opened && attempts===1) args.push(String(startAt));
    const child=helper=spawn(exe,args,{windowsHide:true,stdio:['pipe','pipe','ignore']});
    const lines=createInterface({input:child.stdout});
    function failed() {
      if (child!==helper || done) return;
      // Once claimed, never transfer close authority to another tab.
      if (sent || source || confirm) return finish(false);
      detach();
      retry=setTimeout(watch,Math.min(15000,1000*attempts));
      retry.unref();
    }
    startup=setTimeout(failed,11000);
    child.on('error',failed);
    child.once('close',failed);
    child.stdin.on('error',failed);
    lines.on('line',line=>{
      if (child!==helper || done) return;
      if (confirm && line==='opened') {
        confirm(true);
        confirm=null;
      } else if (!source && line.startsWith('ready:') && sources.has(line.slice(6))) {
        clearTimeout(startup);
        source=line.slice(6);
      } else if (source && line.startsWith('title:')) {
        const title=line.slice(6);
        if (title.length<=180 && !/[\0\r\n]/.test(title)) observed=title;
      } else finish(sent && !!source && line==='closed');
    });
  }
  watch();
  function release(title='',close=!!title) {
    if (sent || done) return result;
    sent=true;
    clearTimeout(retry);
    if (!helper || !close || typeof title!=='string' || title.length>180 || /[\0\r\n]/.test(title)) {
      finish(false);
      return result;
    }
    // Only the original helper can invoke its verified Close button.
    helper.stdin.end(title+'\n');
    closing=setTimeout(()=>finish(false),source ? 3600 : 11500);
    return result;
  }
  return {token,release,opened,
    get browser(){return source;},
    get pending(){return !done && !source && attempts===1 && !!helper;},
    get managed(){return !!source && !done;},
    get title(){return observed;}
  };
};
