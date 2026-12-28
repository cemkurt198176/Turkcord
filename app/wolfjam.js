import { WolfJam, command, trackKey, upcoming, ListenerAccess, validListener } from './wolfjam-core.mjs';
import { timestamp, majorityPosition, recoveryReference, PlaybackContinuity } from './wolfjam-sync.mjs';
import { msg, t } from './i18n.js';
import { el, glyph, textButton, notify } from './ui.js';
import { getProfile } from './state.js';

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
let scope = null, dialog, currentKey = null;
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
// Listening is an explicit choice on this computer for the current voice room.
const access = new ListenerAccess(false);
let members = () => [];
let interval, openRevision, localMedia = 'waiting', disabledBy;
let localReport, driftSince, lastCorrection=-Infinity, pollBusy=false;
let continuity, recoveryId=0, nextRecoveryId=0, correctionLock;
const enabled = () => access.enabled;
const broadcast = packet => { for (const peer of jam.peers) send(peer,packet); };
function participants() {
  const people = new Map(members().map(p=>[p.id,{name:p.name || p.id}]));
  for (const peer of jam.peers) if (peer.allowed()) people.set(peer.id,{name:peer.name,peer});
  return people;
}
function referenceTime() {
  const now=performance.now();
  const live=reports().filter(p=>p && !p.ended && (now-p.at)<4500).map(p=>p.time+(now-p.at)/1000).sort((a,b)=>a-b);
  if (!live.length || (live.length===2 && live[1]-live[0]>2)) return jam.linkPosition();
  return Math.min(86399,live[Math.floor((live.length-1)/2)]);
}
function revisionOfRoom() {
  return [currentKey,jam.state?.seek?.rev || 0,jam.state?.playback?.rev || 0].join('/');
}
function applyRecovery(plan) {
  const now=performance.now(), local=localReport;
  if (!local || !enabled() || jam.pausedBy || plan.revision!==openRevision ||
      !recoveryId || plan.recovery!==recoveryId || now-local.at>2500 || local.ended ||
      !Number.isFinite(plan.target) || plan.target<0 || plan.target>=local.duration ||
      Math.abs(plan.duration-local.duration)>1 || !Number.isFinite(plan.duration)) return;
  const lag=plan.target-(local.time+(now-local.at)/1000);
  if (lag>3 && correctionLock) return;
  recoveryId=0;
  continuity.interrupted=false;
  local.recovery=0;
  if (lag>3) {
    correctionLock={time:plan.target,at:now};
    lastCorrection=now;
    navigate(true,plan.target);
  }
}
function reconcileReturns() {
  if (jam.coordinator || !currentKey || jam.pausedBy) return;
  const now=performance.now(), readings=reports(), target=recoveryReference(readings,now);
  if (target===null) return;
  const plans=[];
  if (enabled() && localReport?.recovery) plans.push([null,localReport]);
  for (const peer of jam.peers) {
    if (peer.allowed() && peer.access?.mode==='on' && peer.report?.recovery) plans.push([peer,peer.report]);
  }
  for (const [peer,report] of plans) {
    const plan={type:'link-rejoin',key:currentKey,revision:revisionOfRoom(),target,
      duration:report.duration,recovery:report.recovery};
    if (peer) send(peer,plan);
    else applyRecovery(plan);
  }
}
function toggleListening() {
  access.toggle();
  applyListening();
  if (enabled() && currentKey && !jam.pausedBy) void api()?.show();
}
function applyListening(actor) {
  disabledBy = access.blocked ? actor : null;
  broadcast(access.packet());
  changed(jam.state);
}
api()?.onClosed?.(key => {
  if (key===currentKey && enabled()) { access.toggle(); applyListening(); }
});
function navigate(force=false,seconds=jam.linkPosition()) {
  const state=jam.state;
  if (!api() || !currentKey || !enabled() || jam.pausedBy) return;
  const revision=revisionOfRoom();
  if (!force && openRevision===revision) return;
  if (openRevision!==revision) { lastCorrection=-Infinity; correctionLock=null; }
  continuity=new PlaybackContinuity(performance.now());
  recoveryId=0;
  if (openRevision!==revision) for (const peer of jam.peers) peer.report=null;
  openRevision=revision;
  localReport=null; driftSince=null;
  localMedia='waiting';
  void api().open(state.queue[0],seconds,currentKey).catch(()=>{
    if (openRevision===revision) { localMedia='error'; feedback('error'); paint(); }
  });
}
function reports() {
  const peers=[...jam.peers].filter(peer=>peer.allowed() && peer.access?.mode==='on');
  return [...(enabled() ? [localReport] : []),...peers.map(p=>p.report)];
}
async function refreshMedia() {
  jam.checkReplicas();
  const key=currentKey, revision=openRevision, observer=continuity;
  if (key && !jam.coordinator && !enabled() && !jam.pausedBy) {
    const readings=reports();
    if (readings.length && readings.every(p=>p?.ended && performance.now()-p.at<4500)) jam.finishTrack();
  }
  if (!key || !revision || pollBusy) return;
  let info;
  pollBusy=true;
  try { info=await api()?.sample(jam.state.queue[0]); } catch { info=null; }
  finally { pollBusy=false; }
  if (key!==currentKey || revision!==openRevision || observer!==continuity) return;
  info ??= {mode:'waiting'};
  const now=performance.now();
  localMedia=info.mode;
  if (!jam.coordinator && info.title && info.title!=='YouTube' && !jam.state.title) jam.setTitle(key,info.title);
  const paused=!!jam.pausedBy;
  const otherPlaying=[...jam.peers].some(p=>p.allowed() && p.access?.mode==='on' &&
    p.report && !p.report.ended && now-p.report.at<3500);
  const ready=observer.observe(info,now,otherPlaying);
  if (!paused && ready) {
    if (correctionLock && Math.abs(info.time-correctionLock.time-(now-correctionLock.at)/1000)<2)
      correctionLock=null;
    if (observer.interrupted && !recoveryId) recoveryId=++nextRecoveryId;
    localReport={time:info.time,duration:info.duration,at:now,ended:ready.ended,recovery:recoveryId};
    broadcast({type:'link-clock',key,revision,time:info.time,duration:info.duration,
      ended:ready.ended,recovery:recoveryId});
  } else {
    localReport=null;
    broadcast({type:'link-wait',key,revision});
  }
  reconcileReturns();
  const readings=reports();
  if (!jam.coordinator && readings.every(p=>p?.ended && now-p.at<4500)) {
    jam.finishTrack();
    return;
  }
  const target=localReport && !paused && !correctionLock && !readings.some(p=>p?.recovery) ?
    majorityPosition(readings,localReport,now) : null;
  if (target==null) driftSince=null;
  else if (driftSince==null) driftSince=now;
  else if (now-driftSince>=3500 && now-lastCorrection>45000) {
    lastCorrection=now;
    correctionLock={time:target,at:now};
    navigate(true,target);
  }
  paint();
}
function changed(state) {
  const session=state?.id ?? null;
  if (access.session!==session) {
    access.enter(session);
    disabledBy=null;
    broadcast(access.packet());
  }
  const next=state && trackKey(state);
  if (next!==currentKey || jam.pausedBy) {
    recoveryId=0; correctionLock=null;
    for (const peer of jam.peers) peer.report=null;
    localReport=null; driftSince=null;
  }
  currentKey=next;
  if (!currentKey || !enabled() || jam.pausedBy) {
    if (openRevision) void api()?.stop();
    openRevision=null;
    localMedia='waiting';
  } else navigate();
  if (state && !interval) interval=setInterval(refreshMedia,1000);
  if (!state) { clearInterval(interval); interval=null; }
  paint();
}

export function changeJamScope(next,participants = () => []) {
  if (next !== scope && access.personal) access.toggle();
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
    jam.remove(peer);
    reconcileReturns();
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
      if (packet.mode!=='on') { peer.report=null; reconcileReturns(); }
      paint();
      return;
    }
    if (packet?.type === 'listen') {
      if (access.accept(packet)==='changed') applyListening(peer.name);
      return;
    }
    if (packet?.type==='link-wait' && currentKey && packet.key===currentKey && packet.revision===revisionOfRoom()) {
      peer.report=null;
      return;
    }
    if (packet?.type==='link-rejoin') {
      if (peer===jam.coordinator && packet.key===currentKey) applyRecovery(packet);
      return;
    }
    if (packet?.type==='link-clock') {
      if (!currentKey || packet.key!==currentKey || peer.access?.mode!=='on' ||
          packet.revision!==revisionOfRoom() ||
          (packet.recovery!==undefined && (!Number.isSafeInteger(packet.recovery) || packet.recovery<0)) ||
          !Number.isFinite(packet.time) || !Number.isFinite(packet.duration) || packet.duration<=0 ||
          packet.duration>=86400 || packet.time<0 || packet.time>packet.duration || typeof packet.ended!=='boolean' || (packet.ended && packet.time!==packet.duration)) return;
      peer.report={time:packet.time,duration:packet.duration,ended:packet.ended,recovery:packet.recovery || 0,at:performance.now()};
      reconcileReturns();
      return;
    }
    if (packet?.type === 'position') return;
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
  if (currentKey && !parsed.next && parsed.video && parsed.video === jam.state?.queue[0]) navigate(true);
  else feedback(jam.request(parsed.video,parsed.next));
  return true;
}

function title(s) {
  if (s.type==='playlist') return s.queue.length ? t('Çalma listesi hazır') : t('Bitti');
  return s.title || 'YouTube · ' + s.queue[0];
}
function showTrack(node,s) {
  node.hidden=!s;
  if (!s) return;
  node.classList.toggle('wj-off',!enabled());
  node.querySelector('.wj-tag').textContent=enabled() ? t('Bot etiketi') : t('KAPALI');
  const progress=node.querySelector('.wj-sync');
  progress.hidden=!currentKey;
  progress.querySelector('time').textContent=timestamp(jam.linkPosition());
  const mode=jam.pausedBy ? t('Duraklatan: {name}',{name:jam.pausedBy}) :
    !enabled() ? t('Senin için kapalı') : localMedia==='playing' ? t('Çalıyor') : t('YouTube sekmende oynat');
  progress.querySelector('.wj-mode').textContent=mode;
  const name = node.querySelector('.wj-title');
  name.textContent = name.title = title(s);
  const count = upcoming(s).length;
  node.querySelector('.wj-count').textContent = count ? '+' + count : '';
}
const card = '<span class="wj-head"><span class="wj-icon">♫</span><b>WolfJam</b><span class="wj-tag"></span><span class="wj-count"></span></span>' +
  '<span class="wj-title" dir="auto"></span><span class="wj-sync" hidden>' +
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
function paintPeople() {
  if (!dialog?.open) return;
  const list=dialog.querySelector('.wj-people');
  const rows=[{id:'me',name:myName(),self:true,enabled:enabled()}];
  for (const [id,{name,peer}] of participants())
    rows.push({id,name,peer,status:peer?.access,enabled:peer?.access?.mode==='on'});
  dialog.querySelector('.wj-listeners .wj-total').textContent=String(rows.length);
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
    const text=on ? t('Etkin') : t('KAPALI');
    state.textContent=text;
    const detail=row.querySelector('.wj-detail'), reading=self ? localReport : peer?.report;
    detail.hidden=!on || !currentKey;
    detail.textContent=reading && performance.now()-reading.at<4500 ? timestamp(reading.time) : t('Zaman bilgisi bekleniyor');
    row.dataset.status=on ? 'on' : 'off';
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
  dialog.querySelector('.wj-recovery').hidden=!(currentKey && enabled() && !jam.pausedBy);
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
  if (!idle) {
    tools.append(textButton('', () => jam.togglePause(referenceTime()), 'wj-transport'));
    const form=el('form','wj-time-form'), seconds=el('input');
    seconds.type='number'; seconds.min='0'; seconds.max='86399'; seconds.step='1';
    seconds.placeholder=t('Saniye'); seconds.setAttribute('aria-label',t('Saniye')); seconds.required=true;
    const seek=textButton(t('Herkes için konumu değiştir'),null); seek.type='submit';
    form.append(seconds,seek);
    form.onsubmit=event=>{ event.preventDefault(); jam.seek(seconds.valueAsNumber,86400); };
    tools.append(form);
    if (s.queue.length===1) tools.append(textButton(t('Bitti'),()=>jam.complete(),'wj-finish'));
  }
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
      display(id);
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
  form.className='wj-queue-form';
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
  recovery.append(
    textButton(t('WolfJam sekmesini göster'),()=>api()?.show(),'wj-open-player'),
    textButton(t('Odanın zamanına dön'),()=>navigate(true,referenceTime()),'wj-catch-up'));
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
    el('small','',t('Oda saati ortaktır. YouTube oynatmayı başlatmazsa WolfJam sekmesinde oynat düğmesine bas.')));
  columns.append(controls,pane);
  box.append(header,columns);
  const refresh = setInterval(()=>{
    // Active playback already refreshes the roster with every sample.
    if (dialog===box && box.open) { paintPeople(); paintTransport(); }
  },500);
  box.onclose = () => { clearInterval(refresh); box.remove(); };
  document.body.append(box);
  box.showModal();
  paint();
}
