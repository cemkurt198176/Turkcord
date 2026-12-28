// Clock readings are estimates from Windows, in seconds. Do not exchange
// measured audio levels, process details or local media metadata with peers.
export const POLL_MS = 250;
const PAUSE_SPREAD = 1, RESUME_SPREAD = 0.5;
const DURATION_TOLERANCE = 1.5, END_WINDOW = 1.5, SILENCE_MS = 5000;
const FRESH_MS = 3000;
const empty = () => ({ mode:'waiting', time:0, duration:0 });
const timed = m => Number.isFinite(m?.duration) && m.duration > 0 && m.duration <= 86400 &&
  Number.isFinite(m.time) && m.time >= 0 && m.time <= m.duration;
const live = m => (m.mode === 'playing' || m.mode === 'held') && m.issue!=='control';
// Only send a small status code. The browser, its title and other sessions
// stay on the listener's device.
const issues = new Set(['browser','ambiguous','monitor','timeline','seek','control','open',
  'detecting','metadata','start','title','stale']);

// A fresh Windows timeline update can reveal a browser seek. Compare only
// consecutive readings on this PC, never a peer's clock or a network gap.
// Include both stationary and moving time in the normal range so a pause,
// buffering, playback speed or a late sampling tick cannot look like a drag.
export function browserSeek(previous,current,elapsedMs) {
  if (!(elapsedMs>=0 && elapsedMs<=1000) || !timed(previous) || !timed(current) ||
      !Number.isSafeInteger(previous.updated) || !Number.isSafeInteger(current.updated) ||
      current.updated<=previous.updated || Math.abs(previous.duration-current.duration)>.25 ||
      current.time>=current.duration || current.duration-previous.time<=END_WINDOW && current.time<2)
    return false;
  for (const p of [previous,current]) {
    if (!['playing','paused','held'].includes(p.mode) || !Number.isFinite(p.rate) ||
        p.rate<0 || p.rate>4) return false;
  }
  const delta=current.time-previous.time;
  const travel=elapsedMs/1000*Math.max(previous.rate,current.rate);
  return delta < -RESUME_SPREAD || delta > travel+RESUME_SPREAD;
}

export function timestamp(seconds) {
  const total = Math.floor(seconds), h = Math.floor(total / 3600);
  const pad = n => String(n).padStart(2,'0');
  return (h ? h + ':' + pad(Math.floor(total/60)%60) : Math.floor(total/60)) + ':' + pad(total%60);
}

export class LocalTimeline {
  current = empty();
  lastAt = null;
  nearEnd = false;
  absentSince = null;
  quietSince = null;
  heard = false;

  read(sample, now) {
    if (this.current.mode === 'ended') return this.current;
    // A delayed IPC response or laptop sleep cannot count as measured silence.
    if (this.lastAt !== null && now - this.lastAt > 1600) {
      this.nearEnd = false;
      this.quietSince = null;
    }
    this.lastAt = now;
    // Windows can leave the same video paused near zero after it ends.
    // Check for the jump before a paused reading overwrites the final sample.
    const reset = sample?.mode === 'paused' && timed(sample) && sample.time < 2 &&
      this.current.time - sample.time > 3 && Math.abs(sample.duration-this.current.duration) <= DURATION_TOLERANCE;
    // A pause alone is never sufficient. A reset must satisfy the same end
    // and continuous silence checks as a disappearing session.
    if (sample?.mode === 'stopped' && timed(sample) && this.nearEnd &&
        sample.duration-sample.time <= 0.25 && Math.abs(sample.duration-this.current.duration) <= DURATION_TOLERANCE)
      return this.finish();
    if (this.nearEnd && this.heard && (reset || ['missing','stopped'].includes(sample?.mode))) {
      // The browser-wide meter may trail the session. Allow a short tail,
      // but count only consecutive quiet readings toward the five seconds.
      this.absentSince ??= now;
      if (sample.sound === 0) {
        this.quietSince ??= now;
        if (now - this.quietSince >= SILENCE_MS) return this.finish();
        return this.current = { ...this.current, mode:'checking' };
      }
      if (sample.sound === 1 && now - this.absentSince < 2000) {
        this.quietSince = null;
        return this.current = { ...this.current, mode:'checking' };
      }
    }
    this.absentSince = null;
    this.quietSince = null;
    if (timed(sample) && ['playing','held','paused'].includes(sample.mode)) {
      const { mode,time,duration } = sample;
      if (Math.abs(duration-this.current.duration) > DURATION_TOLERANCE) this.heard = false;
      if (mode === 'playing' && sample.sound === 1) this.heard = true;
      this.nearEnd = mode === 'playing' && duration-time <= END_WINDOW;
      return this.current = {mode,time,duration};
    }
    this.nearEnd = false;
    return this.current = empty();
  }
  finish() {
    const duration = this.current.duration;
    return this.current = {mode:'ended',time:duration,duration};
  }
}

// A roster entry stays in the barrier until the voice member leaves or
// explicitly reports OFF. Stale timing is missing evidence, never consent.
export const freshPosition = (p,now) => p && (p.seen===undefined || now-p.seen<=FRESH_MS);
export function durationMismatch(position, rows, now) {
  return timed(position) && rows.some(({enabled,position:p})=>enabled && freshPosition(p,now) &&
    live(p) && timed(p) && Math.abs(p.duration-position.duration)>DURATION_TOLERANCE);
}
const terminal = p => p?.mode==='ended' || p?.mode==='checking';
const spread = numbers => numbers.length ? Math.max(...numbers)-Math.min(...numbers) : 0;
function reference(values) {
  const times=values.map(p=>p.time).sort((a,b)=>a-b);
  return times[Math.floor(times.length/2)];
}
const allowedSpread = waiting => waiting ? RESUME_SPREAD : PAUSE_SPREAD;
export function listenerStates(rows,now,paused=false,waiting=false) {
  const limit=allowedSpread(paused || waiting);
  const ready = rows.filter(({enabled,position:p})=>enabled && freshPosition(p,now) && timed(p) && live(p) &&
    (!paused || p.mode==='held'));
  const positions = ready.map(row=>row.position);
  // Use the same full time spread as playback. Prefer newer positions on ties.
  let best=[], latest=-1;
  for (const p of positions) {
    const cluster=ready.filter(({position:r})=>Math.abs(r.duration-p.duration)<=DURATION_TOLERANCE &&
      r.time<=p.time && p.time-r.time<=limit);
    if (cluster.length>best.length || (cluster.length===best.length && p.time>latest)) {
      best=cluster;
      latest=p.time;
    }
  }
  const synced = new Set(best);
  return rows.map(row=>!row.enabled ? 'off' : synced.has(row) ? 'synced' : 'unsynced');
}

export class ListeningGroup {
  constructor(key,seekRev=0) {
    this.key = key;
    this.clock = new LocalTimeline();
    this.reports = new Map();
    this.hold = false;
    this.started = false;
    this.joinUntil = 0;
    this.finishedAt = null;
    this.seekRev = seekRev;
    this.goal = null;
  }
  setListeners(listeners) {
    const previous = this.listeners;
    this.listeners = new Set(listeners);
    if (this.goal?.automatic && previous && [...previous].some(peer=>!this.listeners.has(peer)))
      this.goal=null;
    for (const peer of this.reports.keys()) if (!this.listeners.has(peer)) this.reports.delete(peer);
  }
  positions(now) {
    return [...(this.listeners || this.reports.keys())].map(peer=>{
      const p=this.reports.get(peer);
      return freshPosition(p,now) ? p : empty();
    });
  }
  report(peer,m,now) {
    if (m?.key !== this.key || m.type !== 'position' || (m.seekRev ?? 0)!==this.seekRev) return;
    if (m.mode === 'off') { this.reports.delete(peer); return; }
    if (!['waiting','checking','playing','paused','held','ended'].includes(m.mode)) return;
    if (m.mode !== 'waiting' && !timed(m)) return;
    const value = m.mode === 'waiting' ? empty() : { mode:m.mode,time:m.time,duration:m.duration };
    if (m.syncWait===true && !terminal(value)) value.syncWait=true;
    if (issues.has(m.issue)) value.issue=m.issue;
    this.reports.set(peer,{ ...value, seen:now });
  }
  beginSeek({rev,time,duration}) {
    if (rev<=this.seekRev) return;
    this.seekRev=rev;
    this.reports.clear();
    this.finishedAt=null;
    this.hold=true;
    this.goal={time,duration};
  }
  shouldHold(last,now) {
    if (this.goal) return true;
    const peers=this.positions(now);
    if (!peers.length) return false;
    // When the other listener is already parked waiting for us, sample
    // the newly available player before issuing a blind Pause. Firefox
    // can discard its first media session when paused during startup.
    // Limit this to one verified partner. Never relax a shared pause,
    // seek, missing report or an out-of-tolerance measured gap.
    const partner=peers.length===1 && live(peers[0]) ? peers[0] : null;
    if (partner?.mode==='held' && partner.syncWait && last?.mode==='waiting' && !this.started) {
      this.joinUntil=now+2*POLL_MS;
      return false;
    }
    if (this.joinUntil && now<=this.joinUntil && partner && last?.mode==='playing' &&
        Math.abs(last.time-partner.time)<=RESUME_SPREAD &&
        Math.abs(last.duration-partner.duration)<=DURATION_TOLERANCE) return false;
    this.joinUntil=0;
    if (!last || this.hold) return true;
    const active=[last,...peers].filter(p=>!terminal(p));
    // Remember a pre-poll pause even if the next reading lands back in
    // the 0.5–1 second band before Windows confirms the hold.
    this.hold = peers.some(p=>p.syncWait) || !active.every(live) || spread(active.map(p=>p.time))>PAUSE_SPREAD ||
      spread(active.map(p=>p.duration))>DURATION_TOLERANCE;
    return this.hold;
  }
  // Never acknowledge a seek from the API result alone. Wait for a
  // subsequent measured timestamp, even if the OS accepted the command.
  nextSeek(position,now=performance.now()) {
    const g=this.goal;
    if (!g || !timed(position) || terminal(position) ||
        Math.abs(position.duration-g.duration)>DURATION_TOLERANCE) return;
    // Some browsers publish a session before seeking is available. A
    // rejected or lost command must not leave a permanent pending goal.
    // Only retry on a fresh reading, with backoff, on this seek revision.
    if (g.sent && (now<g.retryAfter || !g.measuredAgain)) return;
    g.sent=true;
    g.measuredAgain=false;
    g.attempts=(g.attempts || 0)+1;
    // The Windows helper accepts the previous position for two seconds
    // during a seek. Allow one more sampling interval for confirmation.
    g.retryAfter=now+Math.min(8000,(2000+POLL_MS)*2**Math.min(2,g.attempts-1));
    return {time:g.time,duration:g.duration};
  }
  listenersFinished(now) {
    const listeners=this.positions(now);
    if (!listeners.length || listeners.some(m=>m.mode!=='ended')) {
      this.finishedAt=null;
      return false;
    }
    this.finishedAt ??= now;
    return now-this.finishedAt>=1000;
  }
  joinTime(now) {
    const current=this.positions(now).filter(live);
    return current.length ? Math.floor(reference(current)) : 0;
  }
  update(sample, now) {
    return this.updatePosition(this.clock.read(sample,now),now);
  }
  updatePosition(position, now, paused=false) {
    const local = position || empty();
    if (live(local) || local.mode==='paused' || paused) this.started=true;
    if (paused || this.goal) this.joinUntil=0;
    const others = this.positions(now);
    if (local.mode==='ended') this.finishedAt ??= now;
    if (this.goal?.sent) this.goal.measuredAgain=false;
    if (this.goal?.sent && timed(local) && Math.abs(this.goal.duration-local.duration)<=DURATION_TOLERANCE) {
      if (Math.abs(this.goal.time-local.time)<=RESUME_SPREAD) this.goal=null;
      else this.goal.measuredAgain=true;
    }
    // A player already finishing the last seconds must not block the tail
    // of the other videos. Completion still requires every enabled listener.
    const active=[local,...others].filter(p=>!terminal(p));
    const ready = active.every(live) && spread(active.map(p=>p.duration))<=DURATION_TOLERANCE;
    // A playing group may drift by one second. After a hold, require
    // the entire group to converge to half a second before releasing.
    const limit = allowedSpread(this.hold || paused || local.mode==='held');
    const aligned = ready && spread(active.map(p=>p.time))<=limit;
    // A held clock alone cannot distinguish "ready to resume" from "I
    // have no timing from a third listener". Share our own readiness but
    // never echo a peer's wait, or the group could never release itself.
    const waitingHere = !terminal(local) && (!!this.goal || (others.length>0 && !aligned));
    this.hold = waitingHere || (!terminal(local) && others.some(p=>p.syncWait));
    const correcting = !paused && this.hold;
    // When every clock is verified and held, bring outliers to a common
    // time without playing any audio to catch up. Personal pauses stay put.
    if (correcting && !this.goal && ready && !aligned && active.every(p=>p.mode==='held')) {
      const time=reference(active);
      // With three or more clocks, two outliers can straddle the median.
      if (Math.abs(local.time-time)>RESUME_SPREAD/2 && time<local.duration)
        this.goal={time,duration:local.duration,automatic:true};
    }
    const pending = others.filter(m=>m.mode!=='ended').length;
    const synced = !this.hold && live(local) && others.length>0 && aligned;
    const complete = !paused && local.mode==='ended' && pending===0 && now-this.finishedAt>=1000;
    const {mode,time,duration}=this.goal ? empty() : local;
    const packet = {type:'position',key:this.key,mode,time,duration};
    if (waitingHere) packet.syncWait=true;
    if (issues.has(local.issue)) packet.issue=local.issue;
    else if (this.goal) packet.issue='seek';
    if (this.seekRev) packet.seekRev=this.seekRev;
    return { local, pending, complete, synced, hold:correcting, packet };
  }
}

// Compare only current, matching track reports. A split vote cannot decide
// which timeline a listener should follow. Require a tight cluster and a
// clearly separated outlier so network jitter never restarts a browser tab.
export function majorityPosition(reports,local,now) {
  const values=[];
  for (const p of reports) {
    if (!p || !Number.isFinite(p.at) || now-p.at>4500 || now<p.at ||
        !Number.isFinite(p.time) || !Number.isFinite(p.duration) ||
        Math.abs(p.duration-local.duration)>1 || p.time<0 || p.time>=p.duration) return null;
    values.push(p.time+(now-p.at)/1000);
  }
  values.sort((a,b)=>a-b);
  const localTime=local.time+(now-local.at)/1000;
  if (values.length<3) return null;
  let best=[];
  for (let i=0;i<values.length;i++) {
    const cluster=values.slice(i).filter(t=>t-values[i]<=1.5);
    if (cluster.length>best.length) best=cluster;
  }
  if (best.length<=values.length/2) return null;
  const target=best[Math.floor(best.length/2)];
  return Math.abs(target-localTime)>4 && target<local.duration-3 ? target : null;
}

// A browser can keep publishing the last song timestamp while no song is
// playing. After a gap, require a new OS anchor and stable forward progress.
export class PlaybackContinuity {
  constructor(startedAt) {
    this.startedAt=startedAt;
    this.gap=null;
    this.last=null;
    this.stableSince=null;
    this.interrupted=false;
    this.everPlayed=false;
  }
  observe(sample,now,otherPlaying) {
    if (sample?.ended && this.everPlayed) return {ended:true};
    const usable=sample?.mode==='playing' && Number.isFinite(sample.time) &&
      Number.isFinite(sample.duration) && sample.duration>0 && sample.time>=0 && sample.time<sample.duration &&
      Number.isFinite(sample.sourceAgeMs) && sample.sourceAgeMs>=0;
    if (!usable) {
      this.gap ??= this.everPlayed ? now : this.startedAt;
      if (now-this.gap>=1500 && (this.everPlayed || otherPlaying)) this.interrupted=true;
      this.last=null;
      this.stableSince=null;
      return null;
    }
    const last=this.last;
    if (last && (Math.abs(last.duration-sample.duration)>1 ||
        Math.abs(sample.time-last.time-(now-last.at)/1000)>2)) {
      this.interrupted ||= this.everPlayed;
      this.gap=last.at;
      this.stableSince=null;
    }
    if (now-sample.sourceAgeMs<(this.gap ?? this.startedAt)-250) {
      this.interrupted ||= this.everPlayed || otherPlaying;
      this.stableSince=null;
      return null;
    }
    this.gap=null;
    this.stableSince ??= now;
    this.last={time:sample.time,duration:sample.duration,at:now};
    if (now-this.stableSince<1500) return null;
    this.everPlayed=true;
    return {ended:false};
  }
}

// Only listeners who kept playing can guide a returning listener. A single
// uninterrupted friend is enough in a two-person room. Disagreement needs a
// strict majority. Never coordinate a batch while anyone's reading is missing.
export function recoveryReference(reports,now) {
  if (reports.length<2 || !reports.some(p=>p?.recovery) ||
      reports.some(p=>!p || p.ended || p.at>now || now-p.at>3500 ||
        Math.abs(p.duration-reports[0].duration)>1)) return null;
  const anchors=reports.filter(p=>!p.recovery);
  const times=(anchors.length ? anchors : reports).map(p=>p.time+(now-p.at)/1000).sort((a,b)=>a-b);
  // Without an uninterrupted reference, acknowledge a group already in sync
  // but never restart a listener on the basis of other interrupted clocks.
  if (!anchors.length && times.at(-1)-times[0]>1.5) return null;
  let group=[];
  for (let i=0;i<times.length;i++) {
    const near=times.slice(i).filter(t=>t-times[i]<=1.5);
    if (near.length>group.length) group=near;
  }
  if (group.length*2<=times.length) return null;
  const time=group[Math.floor(group.length/2)];
  return time<reports[0].duration-3 ? time : null;
}
