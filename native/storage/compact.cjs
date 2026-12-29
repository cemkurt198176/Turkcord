'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const marker = dir => path.join(dir,'vault-compaction.pending');

function request(dir) {
  const pending = marker(dir);
  fs.writeFileSync(pending + '.tmp', randomUUID(), { flush: true });
  fs.renameSync(pending + '.tmp', pending);
}
function launch(dir, afterExit = false) {
  if (!fs.existsSync(marker(dir))) return;
  const args = [__filename, dir];
  const opts = { windowsHide:true, stdio:'ignore', env:{ ...process.env, ELECTRON_RUN_AS_NODE:'1' } };
  if (afterExit) {
    const child = spawn(process.execPath,[...args,String(process.pid)],opts);
    child.on('error', () => {}); // Startup retries the durable request.
    child.unref();
  } else {
    // Let the maintenance process release the LevelDB lock before Chromium opens it.
    spawnSync(process.execPath,args,opts);
  }
}
async function compact(dir, parentPid) {
  if (parentPid) {
    for (let i=0; i<120; i++) {
      try { process.kill(parentPid,0); } catch { break; }
      if (i===119) return;
      await delay(250);
    }
    // A replacement process performs maintenance itself before opening its session.
    if (fs.existsSync(dir + '.running.pid')) return;
  }
  const pending = marker(dir);
  if (!fs.existsSync(pending)) return;
  const token = fs.readFileSync(pending,'utf8');
  const dbPath = path.join(dir,'web','Local Storage','leveldb');
  if (fs.existsSync(path.join(dbPath,'CURRENT'))) {
    if (fs.realpathSync(dbPath) !== path.join(fs.realpathSync(dir),'web','Local Storage','leveldb'))
      throw Error('Unsupported browser storage path');
    const { ClassicLevel } = require('classic-level');
    for (let attempt=0;;attempt++) {
      const db = new ClassicLevel(dbPath,{ createIfMissing:false, keyEncoding:'buffer', valueEncoding:'buffer', compression:false });
      try {
        await db.open();
        // Chromium DOM-storage record keys begin with ASCII prefixes. Full-range
        // compaction drops obsolete values and preserves every live origin.
        await db.compactRange(Buffer.alloc(0),Buffer.from([255,255]));
        break;
      } catch (error) {
        if (error.code !== 'LEVEL_DATABASE_NOT_OPEN' || attempt >= 20) throw error;
        await delay(100);
      } finally { await db.close(); }
    }
  }
  if (fs.existsSync(pending) && fs.readFileSync(pending,'utf8') === token) fs.unlinkSync(pending);
}
if (require.main === module) compact(path.resolve(process.argv[2]),Number(process.argv[3])).catch(()=>{process.exitCode=1;});
module.exports = { request, launch, compact };
