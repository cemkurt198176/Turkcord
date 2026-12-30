'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { PeerNetwork } = require('../peer-network.cjs');
const { directScope } = require('../peer-contract.cjs');
const { openProfileDatabase } = require('../native/storage/database.cjs');
const { mailReady } = require('../peer-mail.cjs');
const { roomId, scope: roomScope } = require('../peer-rooms.cjs');

class FixtureNetwork extends PeerNetwork {
  runTransport() {}
  runCoordination() {}
  kick() {}
}
async function fixture(t,names) {
  await mailReady;
  const dir = mkdtempSync(join(realpathSync(tmpdir()),'turkcord-signal-routes-'));
  const wires = [], peers = new Map(), offline = new Set();
  for (const name of names) {
    const key = randomBytes(32);
    const node = new FixtureNetwork(join(dir,name),{name,username:name.toLowerCase(),peerId:randomUUID()},{
      protect: Buffer.from, unprotect: Buffer.from,
      openDatabase: file => openProfileDatabase(file,key),
    });
    peers.set(node.ledger.id,node);
    clearInterval(node.timer);
    await node.mail.ready();
    node.state='ready';
    node.transport = {
      async send(id, packet) {
        if (offline.has(id)) throw Error('offline test peer');
        wires.push({id,packet});
        await peers.get(id).receive(node.ledger.id,structuredClone(packet));
        return {path:'direct',rttMs:1};
      },
      async close() {},
    };
  }
  t.after(async () => {
    for (const node of peers.values()) {
      await node.signalRoutes.close();
      node.close();
    }
    rmSync(dir,{recursive:true,force:true});
  });
  return {nodes:[...peers.values()],wires,offline};
}
async function connect(a,b,note='') {
  a.ledger.request(b.ledger.friendCode(),undefined,note);
  for(const frame of a.ledger.pending(b.ledger.id)) await a.send(b.ledger.id,'ledger',frame);
  b.ledger.accept(a.ledger.id);
  for(const frame of b.ledger.pending(a.ledger.id)) await b.send(a.ledger.id,'ledger',frame);
  assert.ok(a.ledger.trusted(b.ledger.id));
}
test('authenticated friends receive a signed chat and a fallback file frame exclusively through Signal',async t=>{
  const {nodes:[a,b],wires}=await fixture(t,['Ada','Bora']);
  const recipient=b.ledger.id, source=a.ledger.id, scope=directScope(source,recipient);
  await connect(a,b,'PRIVATE REQUEST NOTE');
  a.history.write(scope,'create',null,{text:'PRIVATE MESSAGE CONTENT'},randomUUID());
  await a.pump(recipient);
  assert.equal(b.history.project(scope)[0].text,'PRIVATE MESSAGE CONTENT');
  const data={kind:'file',payload:JSON.stringify({type:'part',token:1,offset:0,data:Buffer.from('PRIVATE FILE BLOCK').toString('base64')})};
  let received;
  b.on('event',e=>{if(e.type==='signal') received=e.data;});
  await a.command('signal',{id:recipient,scope,data});
  assert.deepEqual(received,data);
  for (const {packet} of wires) {
    const text=JSON.stringify(packet);
    for(const word of ['PRIVATE REQUEST NOTE','PRIVATE MESSAGE CONTENT',Buffer.from('PRIVATE FILE BLOCK').toString('base64')])
      assert.equal(text.includes(word),false);
  }
  assert.ok(wires.some(row=>row.packet.kind==='signal-content'));
  received=null;
  await b.receive(source,{v:1,kind:'signal',body:{scope,generation:b.ledger.generation(source),revision:0,data}});
  assert.equal(received,null);
});

test('encrypted offline delivery and redelivery work without contacting the sender',async t=>{
  const {nodes:[a,b,relay],wires,offline}=await fixture(t,['Ada','Bora','Relay']);
  await connect(a,b,'establish session');
  await connect(a,relay);
  await connect(b,relay);
  const sender=a.ledger.id, recipient=b.ledger.id, via=relay.ledger.id, scope=directScope(sender,recipient);
  a.mail.mail.configure({serve:false,relays:[via]});
  b.mail.mail.configure({serve:false,relays:[via]});
  relay.mail.mail.configure({serve:true,relays:[]});
  relay.mail.mail.enroll(recipient);
  relay.mail.mail.enroll(sender);
  a.history.write(scope,'create',null,{text:'OFFLINE SIGNAL MESSAGE'},randomUUID());
  offline.add(recipient);
  await a.mail.stage(via,recipient);
  a.mail.db.prepare('UPDATE batches SET retry_after=0 WHERE peer=?').run(recipient);
  await a.mail.stage(via,recipient);
  const deposits = wires.filter(row=>row.id===via && row.packet.body?.op==='deposit');
  assert.equal(deposits.length,2);
  assert.deepEqual(deposits[0].packet.body.envelope,deposits[1].packet.body.envelope);
  offline.delete(recipient);
  offline.add(sender);
  const [envelope]=relay.mail.mail.pull(recipient,1,0);
  assert.ok(envelope);
  const inner=b.mail.mail.open(via,envelope).payload;
  assert.equal(inner.type,'signal');
  assert.equal(JSON.stringify(inner).includes('OFFLINE SIGNAL MESSAGE'),false);
  for(let n=0;n<2;n++) await b.mail.receive(via,{op:'delivery',envelope});
  assert.deepEqual(b.history.project(scope).map(m=>m.text),['OFFLINE SIGNAL MESSAGE']);
});

test('only admitted room members receive Signal-encrypted space history',async t=>{
  const {nodes:[owner,member,other],wires} = await fixture(t,['Owner','Member','Other']);
  await connect(owner,member,'initial session');
  await connect(owner,other,'separate session');
  const config = {source:randomUUID(),channel:'text',name:'general',type:'text',title:'Private space'};
  const members = [owner,member].map(p=>[p.ledger.id,63]);
  owner.rooms.publish({...config,members});
  const [doc] = owner.rooms.queue(member.ledger.id);
  const scope = roomScope(doc.policy);
  await owner.send(member.ledger.id,'room',doc);
  member.rooms.accept(roomId(owner.ledger.id,config.source));
  owner.history.write(scope,'create',null,{text:'MEMBER-ONLY POST'},randomUUID());
  await owner.pump(member.ledger.id);
  assert.equal(member.history.project(scope)[0].text,'MEMBER-ONLY POST');
  assert.ok(wires.every(row=>!JSON.stringify(row.packet).includes('MEMBER-ONLY POST')));
  const body = {scope,rev:doc.policy.rev,rows:owner.history.batch(scope,owner.history.origin,0)};
  await assert.rejects(owner.send(other.ledger.id,'history',body));
  owner.rooms.publish({...config,members:[members[0]]});
  await assert.rejects(owner.send(member.ledger.id,'history',body));
});

test('space role updates and member invitations synchronize across independent encrypted peers on reconnect', async t => {
  const {nodes:[owner, inviter, guest], offline, wires} = await fixture(t,['Host','Admin','Guest']);
  const host = owner.ledger.id, sponsor = inviter.ledger.id, target = guest.ledger.id;
  await connect(owner, inviter, 'first friendship');
  await connect(inviter, guest, 'second friendship');
  const source = randomUUID(), id = roomId(host,source);
  const config = {source, name:'General', title:'Space', type:'text', members:[[host,63],[sponsor,3]],
    invitePaused:false, inviteBans:[]};
  owner.rooms.publish({...config, channel:'general', inviteRights:3});
  owner.rooms.publish({...config, channel:'locked', inviteRights:null});
  await owner.pump(sponsor);
  const {spaceLink} = await import('../app/peer-links.mjs');
  await inviter.command('joinRoom',spaceLink(id));
  await inviter.pump(host);
  assert.equal((await owner.command('spaceGovernance',{id,operation:'promote',target:sponsor})).status,'applied');
  const oldOwnerCheckpoint = owner.rooms.governance.snapshot(id);
  await owner.pump(sponsor);
  const scope = 'server/' + id + '/general';
  const access = peer => peer.rooms.governance.describe(peer.rooms.rows.get(scope));
  assert.equal(access(inviter).canManage,true);
  offline.add(host);
  const invite = await inviter.command('spaceGovernance',{id,operation:'invite',target});
  assert.equal(invite.status,'queued');
  await assert.rejects(inviter.pump(host));
  assert.equal(access(inviter).pending.find(row => row.id === invite.id).status,'queued');
  assert.equal(guest.rooms.rows.size,0);
  const chat = directScope(sponsor,target);
  assert.equal(guest.history.project(chat).length,0);
  offline.delete(host);
  offline.add(target);
  await inviter.pump(host);
  await owner.pump(sponsor);
  assert.deepEqual(inviter.history.project(chat).map(row => row.text),[spaceLink(id)]);
  offline.add(host);
  offline.delete(target);
  await inviter.pump(target);
  assert.equal(guest.rooms.rows.size,1);
  assert.equal(guest.rooms.rows.get(scope).accepted,false);
  assert.deepEqual(guest.history.project(chat).map(row => row.text),[spaceLink(id)]);
  await guest.command('joinRoom',spaceLink(id));
  await inviter.pump(target);
  assert.equal(guest.history.project(chat).length,1);
  assert.equal(guest.ledger.trusted(host),false);
  offline.delete(host);
  await guest.pump(host);
  assert.equal(owner.rooms.participation.get(id,target).state,'joined');
  await inviter.pump(host);
  assert.equal((await inviter.command('spaceGovernance',{id,operation:'demote',target:host})).status,'queued');
  await inviter.pump(host);
  assert.equal(access(owner).canManage,false);
  assert.equal(access(inviter).canManage,true);
  assert.equal((await inviter.command('spaceGovernance',{id,operation:'invitePolicy',value:'admins'})).status,'queued');
  await inviter.pump(host);
  await owner.pump(target);
  assert.equal(access(inviter).invitePolicy,'admins');
  assert.equal(access(guest).canInvite,false);
  assert.equal(access(owner).canInvite,false);
  assert.equal(wires.some(({packet}) => packet.kind === 'space-governance'),false);
  assert.equal(wires.some(({packet}) => JSON.stringify(packet).includes(invite.id)),false);
  assert.equal(wires.some(({packet}) => packet.kind === 'signal-content'),true);
  // Restore both local governance databases to the same older owner-signed
  // checkpoint. The member's newer signed version must freeze old privileges.
  for (const db of [owner.ledger.db, owner.rooms.db])
    db.prepare('DELETE FROM space_governance_floor WHERE room=?').run(id);
  owner.rooms.governance.save(oldOwnerCheckpoint);
  assert.equal(access(owner).canManage,true);
  await inviter.pump(host);
  assert.equal(access(owner).recoveryPending,true);
  assert.equal(access(owner).canManage,false);
  assert.equal(access(owner).canInvite,false);
});

test('RTC files arrive intact, music controls are encrypted, and calls still use their original path',async t=>{
  const { SignalChannel } = await import('../app/signal-channel.mjs');
  const { attachFileChannel } = await import('../app/attachment-channel.js');
  const { fileDigest } = await import('../app/attachment-cache.js');
  const {nodes:[a,b],wires} = await fixture(t,['Ada','Bora']);
  const scope = directScope(a.ledger.id,b.ledger.id), leftCall=randomUUID(), rightCall=randomUUID();
  await connect(a,b,'initial session');
  await a.command('signal',{id:b.ledger.id,scope,data:{kind:'call',session:leftCall}});
  await b.command('signal',{id:a.ledger.id,scope,data:{kind:'call',session:rightCall}});
  assert.equal(wires.filter(row=>row.packet.kind==='signal' && row.packet.body.data.kind==='call').length,2);
  const frames = [];
  class Pipe extends EventTarget {
    readyState='open'; bufferedAmount=0; ordered=true; bufferedAmountLowThreshold=0;
    send(data) { frames.push(data); this.other.dispatchEvent(new MessageEvent('message',{data})); }
    close() { this.readyState='closed'; this.dispatchEvent(new Event('close')); }
  }
  const pair = kind => {
    const raw = [new Pipe(),new Pipe()];
    raw[0].other=raw[1]; raw[1].other=raw[0];
    return [a,b].map((self,i)=>{
      const peer = i ? a : b;
      const grant = {scope,signalEndpoint:peer.ledger.id,localCall:i ? rightCall : leftCall,
        remoteCall:i ? leftCall : rightCall,revoked:new AbortController().signal,
        authorize:()=>true,expiresAt:Date.now()+60000};
      return new SignalChannel(raw[i],grant,kind,(op,arg)=>self.command(op,arg));
    });
  };
  const [sendFile,receiveFile] = pair('files');
  const bytes = Buffer.concat([Buffer.from('FILE HEADER CONFIDENTIAL'),randomBytes(24867)]), file = new Blob([bytes]);
  const att = {key:'fixture',size:file.size,digest:await fileDigest(file),type:'application/octet-stream'};
  const options = {scope,history:{run:()=>({author:'me',attachment:att})},authorize:()=>true,loadLocal:async()=>file};
  const sender = attachFileChannel(sendFile,options), receiver = attachFileChannel(receiveFile,options);
  const block = await receiver.fetchBlock('message',att,0);
  assert.deepEqual(Buffer.from(await block.arrayBuffer()),bytes);
  sender.close(); receiver.close();
  const [sendCommand,receiveCommand] = pair('wolfjam');
  const heard = new Promise((ok,no)=>{
    receiveCommand.addEventListener('message', event=>ok(event.data),{once:true});
    receiveCommand.addEventListener('close', ()=>no(Error('command channel closed')),{once:true});
  });
  const command = JSON.stringify({command:'pause',track:'PRIVATE ROOM COMMAND'});
  sendCommand.send(command);
  assert.equal(await heard,command);
  assert.ok(frames.length>4);
  for (const data of frames) {
    assert.doesNotMatch(data,/PRIVATE ROOM COMMAND|FILE HEADER|fixture|"type":"part"/);
    assert.ok(!data.includes(att.digest) && !data.includes(bytes.subarray(0,21).toString('base64')));
  }
  sendCommand.close(); receiveCommand.close();
  await a.receive(b.ledger.id,{v:1,kind:'hello',body:{inventory:[],name:'Bora',presence:'online'}});
  assert.match(a.status().contacts.find(c=>c.id===b.ledger.id).connectionError,/güncelle/);
});
