import { WolfJam, command, trackKey, upcoming, ListenerAccess, validListener } from './wolfjam-core.mjs';
import { ListeningGroup, POLL_MS, timestamp, listenerStates, freshPosition, durationMismatch } from './wolfjam-sync.mjs';
import { msg, t } from './i18n.js';
import { el, glyph, textButton, notify } from './ui.js';
import { read, write, getProfile } from './state.js';

const api = () => window.desktop?.wolfJam;
const labels = {
  invalid: msg('YouTube bağlantısından önce /play veya /play next yaz.'),
  duplicate: msg('Zaten sırada'),
  full: msg('Sıra dolu (25)'),
  slow: msg('Çok fazla istek. Biraz sonra tekrar dene.'),
  seekFailed: msg('YouTube’da konum değiştirilemedi. Videoyu kontrol et veya başka bir zaman seç.'),
  sent: msg('İstek gönderildi'),
  appended: msg('Çalma listesine eklendi'),
  queued: msg('Sıradaki şarkı olarak eklendi'),
  replaced: msg('Şarkı değiştiriliyor'),
  started: msg('YouTube oynatıcı açılıyor'),
  unmanaged: msg('Otomatik kapatma kullanılamıyor. Bu videoyu kendin kapat.'),
  closeFailed: msg('Önceki sekme doğrulanamadı. Hâlâ açıksa kendin kapat.'),
  disabled: msg('WolfJam senin için devre dışı.'),
  checkTab: msg('WolfJam kapalı. Video hâlâ oynuyorsa YouTube’da duraklat.'),
  retryFailed: msg('Güvenli geçiş yapılamadı. İlk YouTube sekmesini kontrol et.'),
  offline: msg('WolfJam bağlantısı kesildi. Tekrar dene.'),
  error: msg('YouTube açılamadı. /play ve bağlantıyla tekrar dene.'),
};
const label = code => t(labels[code]);
let scope = null, dialog, currentKey, pendingOpen, lastOpen = -Infinity;
let rendered = '';
function feedback(code) {
  if (dialog?.open) dialog.querySelector('[role=status]').textContent = label(code);
  else notify('♫ WolfJam · ' + label(code));
}
function send(peer, packet) {
  const ch = peer.channel;
  if (ch.readyState !== 'open' || ch.bufferedAmount > 32768 || !peer.allowed()) return false;
  try { ch.send(JSON.stringify(packet)); return true; } catch { return false; }
}
const myName = () => {
  const profile = getProfile();
  return profile.name || profile.username || t('Sen');
};
const jam = new WolfJam({ send, changed, feedback, name:myName });
const access = new ListenerAccess(read('wolfJamEnabled',true));
let members = () => [];
let group, interval, view, openedKey, launchGeneration = 0;
let sampleNow, frozen, deferredStart, disabledBy;
const enabled = () => access.enabled;
const broadcast = packet => {
  for (const peer of jam.peers) send(peer,packet);
};
function stopTracking(action = 'release') {
  clearInterval(interval);
  if (group) broadcast({type:'position',key:group.key,mode:'off'});
  group = view = sampleNow = frozen = null;
  // The tab guard must remain attached until the requested close runs.
  if (action === 'dismiss') {
    const generation = ++launchGeneration;
    void api()?.dismiss().catch(()=>false).then(closed=>{
      if (!closed && generation === launchGeneration && !currentKey) feedback('unmanaged');
    });
  } else if (action !== 'detach') void api()?.stop().catch(()=>{});
}
function toggleListening() {
  access.toggle();
  write('wolfJamEnabled',access.personal);
  applyListening();
}
function applyListening(actor) {
  const startAt = group?.joinTime(performance.now()) || 0;
  const generation = ++launchGeneration;
  disabledBy = access.blocked ? actor : null;
  clearTimeout(pendingOpen);
  deferredStart = null;
  stopTracking('detach');
  openedKey = null;
  broadcast(access.packet());
  if (dialog?.open) dialog.querySelector('[role=status]').textContent = '';
  startTracking();
  if (!enabled()) {
    void api()?.disable().catch(()=>false).then(stopped=>{
      if (!stopped && generation === launchGeneration && !enabled()) feedback('checkTab');
    });
  } else if (currentKey) {
    const delay = Math.max(0,lastOpen+1300-Date.now());
    pendingOpen = setTimeout(()=>openVideo(startAt),delay);
  }
  paint();
}
function participants() {
  const people = new Map(members().map(p=>[p.id,{name:p.name || p.id}]));
  for (const peer of jam.peers) {
    if (peer.allowed()) people.set(peer.id,{name:peer.name,peer});
  }
  return people;
}
function updateListeners(local) {
  const ids=[];
  for (const {peer} of participants().values()) {
    // Older clients can join the call without speaking the WolfJam protocol.
    if (peer?.access?.mode === 'on') ids.push(peer);
  }
  local.setListeners(ids);
}
function startTracking() {
  clearInterval(interval);
  if (!currentKey) return;
  const local = group = new ListeningGroup(currentKey,jam.state.seek?.rev);
  local.revision = jam.state.playback?.rev;
  let busy = false, finished = false, measured;
  async function poll() {
    if (busy || local !== group) return;
    jam.checkReplicas();
    updateListeners(local);
    if (!enabled()) {
      if (!jam.coordinator && !jam.pausedBy && local.listenersFinished(performance.now())) jam.finishTrack();
      else paint();
      return;
    }
    if (openedKey !== currentKey || !api()) {
      if (local.openFailed || !api()) {
        view = local.updatePosition({mode:'waiting',time:0,duration:0,issue:'open'},performance.now());
        broadcast(view.packet);
        paint();
      }
      return;
    }
    const revision = local.seekRev;
    const request = local.nextSeek(measured);
    const shared = !!jam.pausedBy;
    // Start in a hold when another enabled voice member is still loading.
    const hold = shared || local.shouldHold(view?.local,performance.now());
    busy = true;
    let sample = null;
    if (!finished) {
      try { sample = await api().sample(jam.state.queue[0],hold,request); } catch {}
    }
    busy = false;
    if (local !== group) return;
    if (request && local.seekRev===revision && !sample?.seeked && local.goal?.attempts===1)
      feedback('seekFailed');
    if (sample?.closeFailed) {
      feedback('unmanaged');
      delete sample.closeFailed;
    }
    if (sample?.duration) measured=sample;
    if (revision!==local.seekRev) { void poll(); return; }
    // A real browser jump uses exactly the same revision-checked request as
    // the slider. Send it before drift correction can undo a backward seek.
    if (sample?.browserSeek && !request && !local.goal && (local.listeners.size || jam.pausedBy)) {
      jam.seek(sample.time,sample.duration);
      if (revision!==local.seekRev) return;
    }
    view = local.updatePosition(finished ? view.local : sample,performance.now(),!!jam.pausedBy);
    finished = view.local.mode === 'ended';
    if (jam.pausedBy && !frozen && view.local.duration) frozen = view.local;
    broadcast(view.packet);
    if (view.complete && !jam.coordinator) jam.finishTrack();
    else paint();
  }
  sampleNow = poll;
  interval = setInterval(poll,POLL_MS);
  void poll();
}
function openVideo(startAt=0) {
  clearTimeout(pendingOpen);
  if (!enabled()) return feedback('disabled');
  if (!currentKey || !jam.state || !api()) return;
  if (jam.pausedBy) { deferredStart=startAt; return; }
  const key = currentKey, generation=++launchGeneration;
  lastOpen = Date.now();
  void api().open(jam.state.queue[0],startAt).then(mode => {
    if (key !== currentKey || generation !== launchGeneration || !enabled()) return;
    if (mode === 'unmanaged') feedback('unmanaged');
    if (mode === 'closeFailed') feedback('closeFailed');
    openedKey = key;
    void sampleNow?.();
  }).catch(() => {
    if (key === currentKey && generation === launchGeneration && enabled()) {
      if (group) group.openFailed=true;
      feedback('error');
    }
  });
}
async function retryChrome() {
  if (!currentKey || openedKey!==currentKey || !enabled() || jam.pausedBy ||
      !view?.local?.canRetryChrome || group.retrying) return;
  const local=group;
  const offset=Math.floor(local.goal?.time ?? local.joinTime(performance.now()));
  local.retrying=true;
  paint();
  try {
    const result=await api().retryChrome(jam.state.queue[0],offset);
    if (local!==group) return;
    if (result==='unavailable') return feedback('retryFailed');
    lastOpen=Date.now();
    if (result==='unmanaged') feedback('unmanaged');
    void sampleNow?.();
  } catch {
    if (local===group) feedback('error');
  } finally {
    local.retrying=false;
  }
}
function changed(state,reason) {
  const key = state && trackKey(state);
  const session = state?.id ?? null;
  if (access.session !== session) {
    access.enter(session);
    disabledBy = null;
    broadcast(access.packet());
  }
  if (key !== currentKey) {
    if (dialog?.open) dialog.querySelector('[role=status]').textContent = '';
    const first = !currentKey;
    const launch = key && enabled();
    if (currentKey) stopTracking(launch ? 'detach' : reason);
    openedKey = null;
    currentKey = key;
    deferredStart = null;
    clearTimeout(pendingOpen);
    if (key) {
      // Coalesce rapid peer changes. Title and queue updates keep the same
      // track key and cannot open additional tabs.
      if (launch) {
        const delay = lastOpen + 1300 - Date.now();
        if (delay <= 0) openVideo();
        else pendingOpen = setTimeout(openVideo,delay);
      }
      startTracking();
      if (jam.coordinator && first && enabled()) notify(t('WolfJam ses kanalına katıldı'));
    }
  } else if (key && state.seek && state.seek.rev>group.seekRev) {
    group.beginSeek(state.seek);
    if (jam.pausedBy) frozen = {...state.seek,mode:'held'};
    void sampleNow?.();
  } else if (key && state.playback?.rev !== group?.revision) {
    if (jam.pausedBy) frozen = view?.local?.duration ? view.local : null;
    else {
      frozen = null;
      if (deferredStart != null) {
        const offset = Math.floor(group?.goal?.time ?? (group?.joinTime(performance.now()) || deferredStart));
        deferredStart = null;
        openVideo(offset);
      }
    }
    void sampleNow?.();
  }
  // If the first client leaves during the lookup, the next one can
  // supply the title without reopening the video or resetting the clock.
  if (key && !jam.coordinator && !state.title && !group.titleRequested) {
    group.titleRequested=true;
    void api()?.title(state.queue[0]).then(title => {
      if (title) jam.setTitle(key,title);
    }).catch(() => {});
  }
  if (group) group.revision = state?.playback?.rev;
  paint();
}

export function changeJamScope(next,participants = () => []) {
  members = participants;
  dialog?.close();
  jam.leave();
  scope = next?.startsWith('server/') ? next : null;
}
export function bindJam(grant, channel) {
  if (!scope || grant.scope !== scope) { channel.close(); return; }
  let detached = false, start = 0, count = 0;
  const peer = {
    id:grant.remoteId, name:grant.displayName || grant.remoteId, channel,
    localCall:grant.localCall, remoteCall:grant.remoteCall,
    allowed:() => !detached && grant.scope === scope && !grant.revoked.aborted && grant.expiresAt > Date.now()
      && grant.authorize({action:'media', scope}) === true,
  };
  function leave() {
    if (detached) return;
    detached = true;
    group?.reports.delete(peer);
    jam.remove(peer);
    paint();
  }
  channel.onclose = leave;
  channel.onopen = () => {
    if (!peer.allowed()) return channel.close();
    if (!jam.peers.has(peer)) {
      jam.add(peer);
      send(peer,access.packet());
      paint();
    }
  };
  if (channel.readyState === 'open') channel.onopen();
  channel.onmessage = ({data}) => {
    if (!peer.allowed() || typeof data !== 'string' || data.length > 4096) return;
    if (Date.now() - start > 1000) { start = Date.now(); count = 0; }
    // Rejoining while paused exchanges presence, state and clock packets
    // together. Leave room for a full transition without dropping Resume.
    if (++count > 48) return;
    let packet;
    try { packet = JSON.parse(data); } catch { return; }
    if (!jam.peers.has(peer)) return;
    if (packet?.type === 'listening') {
      if (!validListener(packet) || packet.rev < (peer.access?.rev ?? 0)) return;
      peer.access = packet;
      if (packet.mode!=='on') group?.reports.delete(peer);
      paint();
      return;
    }
    if (packet?.type === 'listen') {
      if (access.accept(packet)==='changed') applyListening(peer.name);
      return;
    }
    if (packet?.type === 'position') {
      if (peer.access?.mode === 'on') group?.report(peer,packet,performance.now());
      return;
    }
    jam.receive(peer,packet);
  };
  return leave;
}
export function jamCommand(text, chat) {
  const parsed = command(text);
  if (!parsed) return false;
  if (!scope || (chat && !chat.startsWith(scope.slice(0,scope.lastIndexOf('/') + 1)))) {
    notify(t('Önce bu sunucuda bir ses kanalına katıl.'));
    return true;
  }
  if (currentKey && !parsed.next && parsed.video && parsed.video === jam.state?.queue[0]) openVideo();
  else feedback(jam.request(parsed.video,parsed.next));
  return true;
}

function title(s) {
  if (s.type==='playlist') return s.queue.length ? t('Çalma listesi hazır') : t('Bitti');
  return s.title || 'YouTube · ' + s.queue[0];
}
// The native range handles pointer capture, touch, and keyboard controls.
// Draw previews locally. Only a committed change goes to the room.
function paintSeek(progress,current) {
  const track=progress.querySelector('.wj-scrub');
  const slider=track.querySelector('input');
  const bar=track.querySelector('progress');
  const tip=track.querySelector('output');
  const time=progress.querySelector('time');
  const duration=current?.duration;
  const key=currentKey;
  const draw=(value,preview)=>{
    bar.value=value;
    time.textContent=timestamp(value)+' / '+timestamp(duration);
    slider.setAttribute('aria-valuetext',time.textContent);
    tip.hidden=!preview;
    if (preview) {
      tip.textContent=timestamp(value);
      tip.style.left='clamp(26px,'+(value/duration*100)+'%,100% - 26px)';
    }
  };
  if (slider.dataset.drag===key && key) return;
  delete slider.dataset.drag;
  track.hidden=!duration;
  if (!duration) {
    time.textContent='';
    bar.value=0;
    bar.max=1;
    slider.disabled=true;
    return;
  }
  bar.max=duration;
  slider.max=duration;
  slider.value=current.time;
  slider.disabled=['ended','checking'].includes(current.mode);
  slider.setAttribute('aria-label',t('Herkes için konumu değiştir'));
  draw(current.time,false);
  slider.onpointerdown=()=>{ slider.dataset.drag=key; draw(slider.valueAsNumber,true); };
  slider.oninput=()=>{
    slider.dataset.drag=key;
    draw(slider.valueAsNumber,true);
  };
  slider.onchange=()=>{
    const value=Math.min(slider.valueAsNumber,Math.max(0,duration-.1));
    delete slider.dataset.drag;
    tip.hidden=true;
    if (key===currentKey && !slider.disabled) jam.seek(value,duration);
  };
  const cancel=()=>{ delete slider.dataset.drag; tip.hidden=true; paint(); };
  slider.onpointercancel=cancel;
  slider.onblur=()=>{ if (slider.dataset.drag) cancel(); };
  slider.onpointerup=()=>setTimeout(()=>{ if (slider.dataset.drag===key && !slider.matches(':active')) cancel(); },0);
  slider.onclick=event=>event.stopPropagation();
}
function showTrack(node,s) {
  node.hidden = !s;
  if (!s) return;
  node.classList.toggle('wj-off',!enabled());
  node.querySelector('.wj-tag').textContent = enabled() ? t('Bot etiketi') : t('KAPALI');
  const progress = node.querySelector('.wj-sync');
  const pausedBy = jam.pausedBy;
  const remote = !enabled() && group?.positions(performance.now()).find(p=>p.duration && !['ended','checking'].includes(p.mode));
  const current = remote || (pausedBy && frozen) || (group?.goal && !view?.local?.duration ? group.goal : view?.local);
  progress.hidden = !pausedBy && !remote && (!enabled() || !openedKey);
  if (progress.hidden) {
    paintSeek(progress,null);
  } else {
    const correcting = view?.hold && current?.mode==='held';
    const mode = pausedBy ? 'shared' : correcting ? 'correcting' : group?.goal ? 'seeking' : current?.mode || 'waiting';
    const labels = {
      waiting:current?.issue==='start' && Date.now()-lastOpen > 3000
        ? t('YouTube sekmende oynat')
        : Date.now()-lastOpen > 6000
        ? t('YouTube’da oynatmayı kontrol et')
        : t('Tarayıcı bekleniyor'),
      checking:t('Bitiş kontrolü'),
      seeking:t('Konum bekleniyor'),
      paused:t('Duraklatıldı'),
      shared:t('Duraklatan: {name}', { name: pausedBy }),
      correcting:t('Eşitlenmemiş kullanıcılar nedeniyle duraklatıldı'),
      held:t('Eşitleniyor'),
      playing:view?.synced ? t('Eşitlendi') : t('Çalıyor'),
      ended:view?.pending ? t('Bekleniyor') + ' · ' + view.pending : t('Bitti'),
    };
    progress.classList.toggle('wj-wait',['shared','correcting','held','checking','ended','seeking'].includes(mode));
    paintSeek(progress,current);
    progress.querySelector('.wj-mode').textContent = labels[mode];
  }
  const name = node.querySelector('.wj-title');
  name.textContent = name.title = title(s);
  const count = upcoming(s).length;
  node.querySelector('.wj-count').textContent = count ? '+' + count : '';
}
const card = '<span class="wj-head"><span class="wj-icon">♫</span><b>WolfJam</b><span class="wj-tag"></span><span class="wj-count"></span></span>' +
  '<span class="wj-title" dir="auto"></span><span class="wj-sync" hidden>' +
  '<span class="wj-scrub" hidden><progress aria-hidden="true"></progress><input type="range" min="0" step="0.1" class="wj-seek"><output hidden></output></span>' +
  '<span class="wj-bottom"><span class="wj-mode"></span><time></time></span></span>';
export const jamRow = '<div class="wj-card wj-roster" hidden>' +
  card.replace('class="wj-head"','class="wj-head" role="button" tabindex="0"') + '</div>';
export function refreshJamRows() {
  for (const row of document.querySelectorAll('.wj-roster')) {
    row.onclick = event=>{ if (!event.target.closest('.wj-scrub')) showJam(); };
    row.querySelector('.wj-head').onkeydown = event=>{
      if (event.key==='Enter' || event.key===' ') { event.preventDefault(); showJam(); }
    };
    showTrack(row,jam.state);
  }
}
function timingDetail(row,now,rows) {
  const p=row.position;
  if (!row.self && !row.peer) return t('WolfJam bağlantısı yok · uygulama sürümünü kontrol et');
  if (!p) return t('Zaman bilgisi bekleniyor');
  if (!freshPosition(p,now)) return t('Zaman bilgisi kesildi · ses bağlantısını kontrol et');
  if (p.mode==='paused') return t('YouTube duraklatıldı · orada oynat');
  const issues={
    detecting:t('Açılan YouTube sekmesi aranıyor'),
    metadata:t('Video başlığı bekleniyor · YouTube sekmesini kontrol et'),
    start:row.self
      ? t('Medya oturumu yok · YouTube’da oynat. Tekrar durursa youtube.com için otomatik oynatmaya izin ver.')
      : t('Dinleyicinin YouTube’da oynatması bekleniyor'),
    title:t('Medya başlığı farklı · reklam oynatılıyor olabilir. İstenen sekmede oynatmayı kontrol et.'),
    stale:t('Eski oynatma bilgisi · yeni sekmede oynat'),
    browser:row.self
      ? t('Windows’ta eşleşen YouTube oynatıcısı yok · açılan sekmede kal ve bir kez oynat.')
      : t('Windows’ta eşleşen YouTube oynatıcısı yok'),
    ambiguous:t('Birden fazla oynatıcı eşleşiyor · yinelenen sekmeleri kapat'),
    monitor:t('Windows medya denetimleri yeniden deneniyor'),
    timeline:t('Oynatma zamanı yok · tarayıcının medya denetimlerini kontrol et'),
    seek:t('Yeni konum bekleniyor'),
    control:t('Tarayıcı duraklatılamadı'),
    open:t('Video açılamadı'),
  };
  if (issues[p.issue]) return issues[p.issue];
  if (p.mode==='waiting') return t('Tarayıcı bekleniyor');
  if (p.mode==='ended' || p.mode==='checking') return t('Video bitiyor');
  if (durationMismatch(p,rows,now))
    return t('Video süreleri farklı · istenen YouTube sekmesini kontrol et');
  return t('Oynatma süreleri farklı');
}
function paintPeople() {
  if (!dialog?.open) return;
  const list = dialog.querySelector('.wj-people');
  const people = participants();
  const rows = [{id:'me',name:myName(),self:true,enabled:enabled(),
    position:openedKey || group?.openFailed ? view?.packet : null}];
  for (const [id,{name,peer}] of people) {
    const status = peer?.access;
    rows.push({id,name,peer,status,enabled:status?.mode==='on',
      position:group?.reports.get(peer)});
  }
  const now=performance.now();
  const states = listenerStates(rows,now,!!jam.pausedBy,group?.hold);
  dialog.querySelector('.wj-listeners .wj-total').textContent = String(rows.length);
  const existing = new Map([...list.children].map(row=>[row.dataset.id,row]));
  rows.forEach(({id,name,self,peer,status,enabled:on},i)=>{
    let row = existing.get(id);
    existing.delete(id);
    if (!row) {
      row = el('div','wj-person');
      row.setAttribute('role','listitem');
      row.dataset.id = id;
      const details = el('div','wj-identity');
      const label = el('strong');
      label.dir = 'auto';
      details.append(label,el('span','wj-state'),el('small','wj-detail'));
      row.append(details,textButton('',null,'wj-listen'));
      list.append(row);
    }
    const label = row.querySelector('strong'), state = row.querySelector('.wj-state');
    const who = self ? t('{name} (sen)', { name }) : name;
    if (label.textContent!==who) label.textContent = label.title = who;
    const text = states[i]==='off' ? t('KAPALI') : states[i]==='synced'
      ? t('Eşitlenmiş') : t('Eşitlenmemiş');
    if (state.textContent!==text) state.textContent = text;
    const detail=row.querySelector('.wj-detail');
    const reason=status && status.sharedControls!==true
      ? t('Eski WolfJam sürümü · Türkcord’u güncelleyip yeniden başlat')
      : currentKey && on ? (states[i]==='unsynced' ? timingDetail(rows[i],now,rows) :
      !self && rows[i].position?.syncWait ? t('Diğer dinleyiciler bekleniyor') : '') : '';
    if (detail.textContent!==reason) detail.textContent=reason;
    detail.hidden=!reason;
    state.title=reason || text;
    row.dataset.status = states[i];
    const button = row.querySelector('button');
    const action = on ? t('Devre dışı bırak') : t('Etkinleştir');
    if (button.textContent!==action) button.textContent = action;
    button.setAttribute('aria-label',action+' · '+who);
    const personal = status?.mode==='personal';
    button.disabled = !self && (personal || !currentSession(status));
    button.title = personal ? t('Yalnızca bu dinleyici yeniden açabilir.')
      : button.disabled ? t('Ortak WolfJam oturumu bekleniyor')
      : self ? t('Kendi oynatmanı değiştir')
      : t('Bu oturum için oynatmayı değiştir');
    button.onclick = self ? toggleListening : () => {
      if (peer.access!==status || !currentSession(status)) return;
      if (!send(peer,{type:'listen',id:status.id,rev:status.rev,enable:!on})) feedback('offline');
    };
  });
  for (const row of existing.values()) row.remove();
}
function currentSession(status) {
  return !!jam.state && status?.id===jam.state.id;
}
function paintTransport() {
  const button = dialog?.querySelector('.wj-transport');
  if (!button) return;
  const paused = !!jam.pausedBy;
  button.setAttribute('aria-pressed',String(paused));
  const text = paused ? t('Devam et') : t('Duraklat');
  if (button.textContent!==text) button.textContent = text;
  button.title = paused ? t('Herkes için devam et') : t('Herkes için duraklat');
}
function paint() {
  refreshJamRows();
  const s = jam.state;
  if (!dialog?.open) return;
  showTrack(dialog.querySelector('.wj-card'),s);
  paintPeople();
  paintTransport();
  dialog.querySelector('.wj-recovery').hidden=!(currentKey && openedKey===currentKey &&
    enabled() && !jam.pausedBy && !group?.retrying && view?.local?.canRetryChrome);
  const content = dialog.querySelector('.wj-settings section');
  const on = enabled();
  const signature = JSON.stringify([s?.id, s?.type, s?.queue, on, disabledBy]);
  if (signature === rendered) return;
  rendered = signature;
  const toggle=dialog.querySelector('.wj-toggle');
  toggle.textContent = on ? t('WolfJam’i devre dışı bırak') : t('WolfJam’i etkinleştir');
  toggle.setAttribute('aria-pressed',String(on));
  dialog.querySelector('.wj-personal small').textContent = on ? t('Yalnızca bu cihazda') :
    disabledBy ? t('Kapatan: {name}', { name: disabledBy }) : t('Senin için kapalı');
  content.replaceChildren();
  paintPlaylist(upcoming(s));
  if (!s) {
    content.append(el('p','',t('Bir YouTube bağlantısı ekle, ardından Listeyi oynat’a bas.')));
    return;
  }
  const tools = el('div','wj-tools');
  const idle = s.type==='playlist';
  if (!idle) tools.append(textButton('', () => jam.togglePause(), 'wj-transport'));
  if (idle && s.queue.length) tools.append(textButton(t('Listeyi oynat'), () => jam.advance(), 'wj-start'));
  if (!idle && s.queue.length > 1) tools.append(textButton(t('Sonrakini oynat'), () => jam.advance(), 'wj-next'));
  tools.append(textButton(t('Botu çıkar'), () => jam.dismiss(), 'wj-dismiss'));
  content.append(el('p','',t('Bu ses kanalındaki herkes oynatmayı kontrol edebilir.')),tools);
  paintTransport();
}

function paintPlaylist(ids) {
  const pane = dialog.querySelector('.wj-playlist');
  const list = pane.querySelector('ol');
  pane.querySelector('.wj-total').textContent = String(ids.length);
  pane.querySelector('.wj-empty').hidden = ids.length>0;
  list.hidden = !ids.length;
  const existing = new Map([...list.children].map(row=>[row.dataset.id,row]));
  const rows = ids.map((id,i)=>{
    let row = existing.get(id);
    if (!row) {
      row = el('li');
      row.dataset.id = id;
      const name = el('span','wj-song',t('Başlık yükleniyor…'));
      name.dir = 'auto';
      row.append(el('span','wj-index'),name);
      const display = value => {
        const title = value?.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
        name.textContent = title || t('Başlık alınamadı') + ' · ' + id;
        name.title = name.textContent;
        row.classList.toggle('wj-unknown',!title);
      };
      void api().title(id).then(display,()=>display(''));
    }
    row.querySelector('.wj-index').textContent = String(i+1).padStart(2,'0');
    return row;
  });
  const scroll = list.scrollTop;
  list.replaceChildren(...rows);
  list.scrollTop = scroll;
}
export function showJam() {
  if (!scope || dialog?.open) return;
  rendered = '';
  const box = el('dialog','wj-dialog');
  dialog = box;
  box.setAttribute('aria-label','WolfJam');
  const header = el('header');
  const brand = el('strong','wj-brand','WolfJam');
  brand.prepend(glyph('music-2',20));
  header.append(brand,textButton(t('Kapat'),()=>box.close()));
  const now = el('div','wj-card');
  now.innerHTML = card;
  const form = el('form'), field = el('input');
  field.placeholder = t('YouTube bağlantısı yapıştır');
  field.setAttribute('aria-label',field.placeholder);
  field.maxLength = 1040;
  field.required = true;
  const queue = textButton(t('Sıraya ekle'),null,'wj-queue');
  queue.type = 'submit';
  form.append(field,queue);
  form.onsubmit = event => {
    event.preventDefault();
    const value = field.value.trim();
    // Only chat commands can replace playback. Every form submission appends.
    const parsed = command(value.startsWith('/') ? value : '/play ' + value);
    if (!scope || !parsed?.video) return feedback('invalid');
    const result = jam.enqueue(parsed.video);
    feedback(result);
    if (result==='appended' || result==='sent') field.value='';
    field.focus();
  };
  const status = el('small');
  status.setAttribute('role','status');
  const personal = el('div','wj-personal');
  personal.append(el('small'),textButton('',toggleListening,'wj-toggle'));
  const recovery = el('div','wj-recovery');
  recovery.hidden=true;
  recovery.append(el('small','',t('Edge oynatma zamanını bildirmedi. Yeniden denersen bu video yalnızca bu bilgisayarda Edge’de kapanıp Chrome’da açılır.')),
    textButton(t('Chrome’da yeniden dene'),retryChrome,'wj-retry'));
  const columns = el('div','wj-columns'), controls = el('div','wj-settings');
  const pane = el('aside','wj-playlist');
  const heading = el('h3','',t('Çalma listesi'));
  heading.append(el('span','wj-total','0'));
  const empty = el('div','wj-empty');
  empty.append(glyph('music-2',30),el('strong','',t('Sırada video yok')),
    el('small','',t('Eklediğin videolar burada görünecek.')));
  const list = el('ol');
  list.setAttribute('aria-label',t('Sıradaki videolar'));
  pane.append(heading,empty,list);
  const listeners = el('aside','wj-listeners');
  const voice = el('h3','',t('Ses kanalı'));
  voice.append(el('span','wj-total','0'));
  const people = el('div','wj-people');
  people.setAttribute('role','list');
  people.setAttribute('aria-label',t('Ses kanalı dinleyicileri'));
  listeners.append(voice,people);
  controls.append(personal, now, recovery, el('section'), form, status, listeners,
    el('small','',t('Herkes için konumu değiştirmek üzere çubuğu sürükle. WolfJam oynatma süreni kanalla paylaşır. YouTube’da otomatik oynatmayı kapalı tut.')));
  columns.append(controls,pane);
  box.append(header,columns);
  const refresh = setInterval(()=>{
    // Active playback already refreshes the roster with every sample.
    if (dialog===box && box.open && !openedKey) { paintPeople(); paintTransport(); }
  },500);
  box.onclose = () => { clearInterval(refresh); box.remove(); };
  document.body.append(box);
  box.showModal();
  paint();
}
