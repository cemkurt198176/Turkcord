const video = /^[\w-]{11}$/;
export const validId = id => typeof id === 'string' && video.test(id);
const uuid = id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id);
const MAX = 25;

export function youtubeId(input) {
  if (typeof input !== 'string' || input.length > 1024 ||
      !/^https:\/\/[a-z0-9.-]+\/[^\s\\]*$/i.test(input)) return null;
  try {
    const { hostname, pathname, searchParams } = new URL(input);
    let id;
    if (hostname === 'youtu.be') id = pathname.slice(1);
    else if (['www.youtube.com', 'youtube.com', 'music.youtube.com', 'm.youtube.com'].includes(hostname)) {
      if (pathname === '/watch' && searchParams.getAll('v').length === 1) id = searchParams.get('v');
      else id = pathname.match(/^\/(?:shorts|live)\/([\w-]{11})\/?$/)?.[1];
    }
    return validId(id) ? id : null;
  } catch { return null; }
}

export function command(text) {
  const match = /^\/play(?:\s+(next)(?=\s|$))?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const input=(match[2] || '').replace(/^\((.*)\)$/, '$1').trim();
  const link=input.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
  const id=link ? youtubeId(link[2]) : youtubeId(input);
  return { next: !!match[1], video: link && youtubeId(link[1])!==id ? null : id };
}

function validPlayback(value) {
  return value === undefined || (value !== null && Number.isSafeInteger(value.rev) && value.rev > 0 &&
    (value.by === null || (typeof value.by === 'string' && value.by.length <= 80 && !!sanitize(value.by))));
}

function validTarget({time,duration}) {
  return Number.isFinite(duration) && duration>0 && duration<=86400 &&
    Number.isFinite(time) && time>=0 && time<duration;
}

function validState(m) {
  if (m.linkTime !== undefined && (!Number.isFinite(m.linkTime) || m.linkTime<0 || m.linkTime>=86400)) return false;
  if (m.seek !== undefined && (!m.seek || m.type!=='state' || !validTarget(m.seek) ||
      !Number.isSafeInteger(m.seek.rev) || m.seek.rev<1)) return false;
  if (m.version !== undefined && (!Number.isSafeInteger(m.version) || m.version < 1)) return false;
  return uuid(m.id) && validPlayback(m.playback) && Number.isSafeInteger(m.seq) && m.seq > 0 &&
    Array.isArray(m.queue) && (m.queue.length > 0 || (m.type==='playlist' && m.seq>1)) && m.queue.length <= MAX &&
    m.queue.every(validId) && new Set(m.queue).size === m.queue.length &&
    typeof m.title === 'string' && m.title.length <= 180;
}

// A playlist without a current song must never be interpreted as a launch.
export const trackKey = state => state.type==='playlist' ? null : state.id + '.' + state.seq;
export const upcoming = state => state ? state.queue.slice(state.type==='playlist' ? 0 : 1) : [];
const sanitize = s => s.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,180);

// Room controls never write another person's saved preference. Each client
// accepts only commands addressed to its own current session and revision.
export class ListenerAccess {
  session = null;
  revision = 0;
  blocked = false;
  constructor(personal = true) { this.personal = personal; }
  get enabled() { return this.personal && !this.blocked; }
  get mode() { return !this.personal ? 'personal' : this.blocked ? 'room' : 'on'; }
  enter(id) {
    if (this.session === id) return;
    this.session = id;
    this.blocked = false;
    this.revision++;
  }
  toggle() {
    this.personal = !this.enabled;
    this.blocked = false;
    this.revision++;
  }
  packet() {
    return {type:'listening',id:this.session,rev:this.revision,mode:this.mode,sharedControls:true};
  }
  accept(request) {
    if (!this.personal || !this.session || request.id !== this.session ||
        request.rev !== this.revision || request.type !== 'listen' ||
        typeof request.enable !== 'boolean' || request.enable === this.enabled) return 'ignored';
    this.blocked = !request.enable;
    this.revision++;
    return 'changed';
  }
}
export function validListener(m) {
  return m.type === 'listening' && (m.id === null || uuid(m.id)) &&
    Number.isSafeInteger(m.rev) && m.rev >= 0 && ['on','room','personal'].includes(m.mode);
}

// A channel is bound to an authenticated voice peer. The transport supplies the
// identity, never the packet. Everyone holds the queue and has the same
// controls. A temporary coordinator serializes edits and automatic ends.
// null means this replica orders edits until it leaves the voice channel.
export class WolfJam {
  constructor({ send, changed, feedback, now = Date.now, clock = () => performance.now(), name = ()=>'Listener' }) {
    Object.assign(this, { send, changed, feedback, now, clock, name });
    this.peers = new Set();
    this.last = new Map();
    this.retired = new Set();
    this.reconnecting = new Set();
    this.nextCheck = this.nextRefresh = 0;
    this.coordinator = null;
    this.state = null;
  }
  // The room clock measures elapsed room time. Each device uses its own
  // monotonic clock, so differences between Windows clock settings do not matter.
  linkPosition() {
    const a=this.anchor;
    if (!a) return 0;
    return Math.max(0,Math.min(86399,a.seconds + (a.paused ? 0 : (this.clock()-a.at)/1000)));
  }
  anchorState(remoteSeconds) {
    const s=this.state, key=s && trackKey(s);
    if (!key) { this.anchor=null; return; }
    const seek=s.seek?.rev || 0, paused=!!s.playback?.by, prior=this.anchor;
    let seconds;
    if (!prior || prior.key!==key) seconds=remoteSeconds ?? s.seek?.time ?? 0;
    else if (seek!==prior.seek) seconds=remoteSeconds ?? s.seek.time;
    else if (paused!==prior.paused) seconds=remoteSeconds ?? this.linkPosition();
    else return;
    this.anchor={key,seek,paused,seconds,at:this.clock()};
  }
  sendState(peer) {
    this.send(peer,this.anchor ? {...this.state,linkTime:this.linkPosition()} : this.state);
  }
  add(peer) {
    this.peers.add(peer);
    if (this.state && !this.coordinator) {
      // Two copies that were both ordering edits can meet on a new link.
      // Only the first snapshot on that link may reconcile the replicas.
      this.reconnecting.add(peer);
      this.sendState(peer);
    }
  }
  remove(peer) {
    this.reconnecting.delete(peer);
    if (!this.peers.delete(peer) || this.coordinator !== peer || !this.state) return;
    // The voice connection supplies a stable call nonce for each member.
    // Choose the same surviving replica independently of names, order of
    // arrival, listening preference and who originally started the music.
    this.coordinator = null;
    for (const p of this.peers) {
      if (p.access?.id !== this.state.id || !p.remoteCall || !p.localCall ||
          p.remoteCall >= p.localCall || (p.allowed && !p.allowed())) continue;
      if (!this.coordinator || p.remoteCall < this.coordinator.remoteCall) this.coordinator = p;
    }
    if (this.coordinator) this.send(this.coordinator,{type:'sync',id:this.state.id});
    else this.publish();
  }
  leave() {
    this.peers.clear();
    this.reconnecting.clear();
    if (this.state) this.stop();
    this.retired.clear();
  }
  broadcast() {
    this.state.version=(this.state.version ?? 0)+1;
    this.publish();
  }
  publish() {
    this.anchorState();
    for (const peer of this.peers) this.sendState(peer);
    this.changed(this.state);
  }
  // A full data-channel buffer can drop a state update. Position reports
  // for a different seek or track are deliberately ignored, so a small
  // revision check must also run when playback is held or locally OFF.
  checkReplicas() {
    const s=this.state;
    if (!s || this.coordinator || !s.version || !this.peers.size) return;
    const now=this.now();
    if (now < this.nextCheck) return;
    this.nextCheck=now+2000;
    for (const p of this.peers) this.send(p,{type:'revision',id:s.id,version:s.version});
  }
  enqueue(id) { return this.request(id,true,true); }
  request(id, next = false, append = false) {
    if (!validId(id)) return 'invalid';
    if (!this.state) {
      this.started = this.now();
      this.state = { type:append?'playlist':'state', id:crypto.randomUUID(), seq:1, queue:[id], title:'' };
      this.broadcast();
      return append ? 'appended' : 'started';
    }
    if (this.coordinator) {
      const packet = { type:'request', id:this.state.id, video:id, next };
      if (append) packet.append=true;
      return this.send(this.coordinator,packet) ? 'sent' : 'offline';
    }
    return this.applyRequest('self',id,next,append);
  }
  applyRequest(peer,id,next,append=false) {
    const queue = this.state.queue;
    const idle = this.state.type==='playlist';
    if (!validId(id)) return 'invalid';
    const index = queue.indexOf(id);
    if ((!idle && index===0) || (next && index>=0)) return 'duplicate';
    if ((next || (idle && index<0)) && queue.length >= MAX) return 'full';
    // A queued request must not block an immediate change of track.
    const bucket = (next ? 'next:' : 'play:') + peer;
    const now = this.now();
    // Permit consecutive requests while bounding bursts from a single peer.
    for (const [key,items] of this.last) if (now-items.at(-1)>=1000) this.last.delete(key);
    const recent=(this.last.get(bucket) || []).filter(t=>now-t<1000);
    if (recent.length>=6) return 'slow';
    this.last.set(bucket,[...recent,now]);
    if (!next) {
      // Promote an existing queued track without leaving a duplicate behind.
      if (index >= 0) queue.splice(index, 1);
      if (idle) queue.unshift(id);
      else queue[0] = id;
      this.resetTrack();
      return idle ? 'started' : 'replaced';
    }
    if (append) queue.push(id);
    else queue.splice(idle ? 0 : 1, 0, id);
    this.broadcast();
    return append ? 'appended' : 'queued';
  }
  get pausedBy() { return this.state?.playback?.by || null; }
  seek(time,duration) {
    const s = this.state;
    if (s?.type!=='state' || !validTarget({time,duration})) return;
    if (!this.coordinator) return this.applySeek(time,duration);
    if (!this.send(this.coordinator,{type:'seek',id:s.id,seq:s.seq,rev:s.seek?.rev ?? 0,time,duration}))
      this.feedback('offline');
  }
  applySeek(time,duration) {
    this.state.seek = {rev:(this.state.seek?.rev ?? 0)+1,time,duration};
    this.broadcast();
  }
  togglePause(time) {
    const s = this.state;
    if (s?.type !== 'state') return;
    if (!this.coordinator) return this.applyPause(this.name(),!this.pausedBy,time);
    // Send the desired state and revision, never an unconditional toggle.
    const request = { type:'transport', id:s.id, seq:s.seq, rev:s.playback?.rev ?? 0, pause:!this.pausedBy };
    if (request.pause && Number.isFinite(time) && time>=0 && time<86400) request.time=time;
    if (!this.send(this.coordinator,request)) this.feedback('offline');
  }
  applyPause(name,pause,time) {
    if (pause && this.anchor && Number.isFinite(time) && time>=0 && time<86400)
      this.anchor={...this.anchor,seconds:time,at:this.clock()};
    const by = pause ? sanitize(String(name)).slice(0,80) || 'Listener' : null;
    this.state.playback = { rev:(this.state.playback?.rev ?? 0)+1, by };
    this.broadcast();
  }
  dismiss() {
    const s=this.state;
    if (!s) return;
    if (!this.coordinator) return this.stop('dismiss');
    if (!this.send(this.coordinator,{type:'dismiss',id:s.id,seq:s.seq})) this.feedback('offline');
  }
  stop(reason) {
    if (this.state && reason==='dismiss') {
      this.retired.add(this.state.id);
      if (this.retired.size>64) this.retired.delete(this.retired.values().next().value);
    }
    if (this.state && !this.coordinator && reason==='dismiss') {
      const end = { type:'end', id:this.state.id, reason, seq:this.state.seq };
      for (const p of this.peers) this.send(p, end);
    }
    this.anchor=null;
    this.coordinator = this.state = null;
    this.reconnecting.clear();
    this.last.clear();
    this.changed(null,reason);
  }
  complete() {
    const s=this.state;
    if (!s || s.type!=='state' || this.pausedBy || s.queue.length!==1) return;
    if (this.coordinator) this.send(this.coordinator,{type:'complete',id:s.id,seq:s.seq});
    else this.finishTrack();
  }
  finishTrack() {
    if (!this.state || this.coordinator || this.state.type==='playlist' || this.pausedBy) return;
    delete this.state.playback;
    delete this.state.seek;
    if (this.state.queue.length>1) return this.advance();
    // Keep the panel available, with no completed song to restart when the
    // next person queues a link. Only an explicit Play starts this playlist.
    this.state.type='playlist';
    this.state.queue=[];
    this.state.title='';
    this.state.seq++;
    this.broadcast();
  }
  advance() {
    const s=this.state;
    const video=upcoming(s)[0];
    if (!video) return;
    // Bind a click to both the current track revision and the next video.
    // Two simultaneous clicks (or a click racing completion) advance once.
    if (this.coordinator) {
      if (!this.send(this.coordinator,{type:'advance',id:s.id,seq:s.seq,video})) this.feedback('offline');
      return;
    }
    if (s.type==='state') s.queue.shift();
    this.resetTrack();
  }
  resetTrack() {
    delete this.state.playback;
    delete this.state.seek;
    this.state.type='state';
    this.state.seq++;
    this.state.title = '';
    this.broadcast();
  }
  setTitle(key, title) {
    if (this.coordinator || !this.state || !key || trackKey(this.state) !== key || typeof title !== 'string') return;
    this.state.title = sanitize(title);
    this.broadcast();
  }
  receive(peer, m) {
    if (!this.peers.has(peer) || !m || !uuid(m.id) || this.retired.has(m.id)) return;
    const reconnected=this.reconnecting.delete(peer);
    const s = this.state;
    if (m.type==='revision') {
      if (!Number.isSafeInteger(m.version) || m.version<1) return;
      if (s ? (m.id!==s.id || peer!==this.coordinator || m.version<=(s.version ?? 0))
            : peer.access?.id!==m.id) return;
      const now=this.now();
      if (now < this.nextRefresh) return;
      this.nextRefresh=now+1000;
      this.send(peer,{type:'sync',id:m.id});
      return;
    }
    if (m.type === 'state' || m.type === 'playlist') {
      if (!validState(m)) return;
      // Reconnected replicas can each have been ordering changes while
      // apart. Prefer the latest track, then the latest edit, then the
      // lower call nonce. A reconnect never restarts an unchanged track.
      if (s && s.id===m.id) {
        if (m.seq<s.seq || (m.seq===s.seq && ((m.version ?? 0)<(s.version ?? 0) ||
            m.type!==s.type || (s.type==='state' && m.queue[0]!==s.queue[0])))) return;
        if (this.coordinator && this.coordinator!==peer) return;
        if (!this.coordinator) {
          if (!reconnected || peer.access || !peer.localCall || !peer.remoteCall || !m.version) return;
          if (m.seq===s.seq && m.version===s.version && peer.remoteCall>=peer.localCall) return;
        }
      } else if (s) {
        // Resolve simultaneous starts consistently without displacing
        // an established session with another playlist.
        if (this.coordinator || this.started==null || this.now() - this.started > 1500 || s.seq !== 1 || m.id >= s.id) return;
        const first = s.queue[0];
        // Hand off to the winner and preserve the competing request.
        for (const p of this.peers) this.send(p, { type:'end', id:s.id });
        this.last.clear();
        if (first && !m.queue.includes(first)) this.send(peer,{ type:'request', id:m.id, video:first, next:true });
      }
      const same = s && s.id===m.id && s.seq===m.seq;
      const prior = same ? s.playback?.rev ?? 0 : 0;
      const rev = m.playback?.rev ?? 0;
      const by = m.playback?.by ? sanitize(m.playback.by) : null;
      if (rev < prior || (rev && (m.type!=='state' || (rev===prior && by!==s.playback.by)))) return;
      const previousSeek = same && s.seek;
      if (previousSeek && (!m.seek || m.seek.rev < previousSeek.rev ||
          (m.seek.rev===previousSeek.rev &&
            (m.seek.time!==previousSeek.time || m.seek.duration!==previousSeek.duration)))) return;
      this.started = null;
      this.coordinator = peer;
      this.state = { type:m.type, id:m.id, seq:m.seq, queue:m.queue.slice(), title:sanitize(m.title) };
      if (m.version) this.state.version=m.version;
      if (m.seek) this.state.seek = {rev:m.seek.rev,time:m.seek.time,duration:m.seek.duration};
      if (rev) this.state.playback = {rev,by};
      this.anchorState(m.linkTime);
      this.changed(this.state);
    } else if (s && m.id === s.id) {
      if (this.coordinator) {
        if (peer !== this.coordinator) return;
        if (m.type === 'end') {
          if (m.reason !== 'dismiss') this.stop();
          else if (m.seq === s.seq) this.stop('dismiss');
        }
        if (m.type === 'result' && ['duplicate','invalid','queued','appended','started','replaced','full','slow'].includes(m.code))
          this.feedback(m.code);
      } else if (m.type==='complete' && m.seq===s.seq) {
        this.complete();
      } else if (m.type==='sync') {
        this.sendState(peer);
      } else if (m.type==='dismiss' && m.seq===s.seq) {
        this.dismiss();
      } else if (m.type==='advance' && m.seq===s.seq && validId(m.video) && m.video===upcoming(s)[0]) {
        this.advance();
      } else if (m.type==='seek' && s.type==='state' && m.seq===s.seq &&
                 m.rev===(s.seek?.rev ?? 0) && validTarget(m)) {
        this.applySeek(m.time,m.duration);
      } else if (m.type === 'transport' && s.type==='state' && m.seq===s.seq &&
                 m.rev===(s.playback?.rev ?? 0) && m.pause===!this.pausedBy) {
        this.applyPause(peer.name || peer.id,m.pause,m.time);
      } else if (m.type === 'request' && typeof m.next === 'boolean') {
        if (m.append !== undefined && (m.append !== true || !m.next)) return;
        const code = this.applyRequest(peer.id, m.video, m.next, m.append===true);
        this.send(peer, { type:'result', id:s.id, code });
      }
    }
  }
}
