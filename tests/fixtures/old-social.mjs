const samples = [
  ['defne', 'Defne Yıldız', 'online', '#bf777b', 'Defterime eskizler çiziyorum.'],
  ['baris', 'Barış', 'idle', '#747ebc', 'Akşam bir oyun var mı?'],
  ['mira', 'Mira', 'online', '#548b7a', 'Ses ve ritim.'],
  ['deniz', 'Deniz', 'offline', '#5f93bd', 'Küçük oyunlar yapıyorum.'],
  ['kivilcim', 'Kıvılcım', 'dnd', '#b8764c', 'Üretim zamanı'],
  ['ege', 'Ege', 'offline', '#9d71aa', 'Merhaba!'],
  ['selin', 'Selin', 'online', '#6c998d', 'Piksel sanatını seviyorum.'],
  ['arda', 'Arda', 'offline', '#756599', ''],
  ['poyraz', 'Poyraz', 'idle', '#847850', 'Birlikte çalışalım.'],
  ['lale', 'Lale', 'offline', '#9b5b79', ''],
  ['toprak', 'Toprak', 'offline', '#517386', ''],
];

export function defaultChannels() {
  return [
    ['genel','genel','text'], ['oyunlar','oyunlar','text'], ['muzik','müzik','text'],
    ['atolye','atölye','forum'], ['duyurular','duyurular','announcement'],
    ['yayin','Yayın Odası','voice'], ['salon','Salon','voice'], ['sahne','Açık Sahne','stage']
  ].map(([id,name,type])=>({id,name,type}));
}

export function createLegacyFixture(now = Date.now()) {
  const people = Object.fromEntries(samples.map(([id,name,status,color,bio])=>[id,{id,name,status,color,bio}]));
  const relations = Object.fromEntries(samples.map(([id],i)=>[id,i<8?'friend':i===8?'incoming':i===9?'blocked':'none']));
  const conversations = samples.slice(0,8).map(([person])=>({id:'dm-'+person, people:[person], name:''}));
  conversations.unshift({id:'group-studio',people:['mira','deniz','defne'],name:'Akşam Ekibi'});
  const serverInfo = {}, messages = {};
  const ago = n=>now-n*60000;
  for(const [index, conversation] of conversations.entries()){
    messages['dm/'+conversation.id]=[{id:'hello-'+index,author:conversation.people[0],text:index===0?'Bu akşam buradan haberleşelim mi?':'Merhaba! Bugün nasılsın?',at:ago(360+index*110),reactions:{}}];
  }
  for(const server of ['studio','atlas','garden']){
    serverInfo[server]={channels:defaultChannels(),roles:[],assignments:{},members:Object.keys(people).slice(0,8)};
    messages['server/'+server+'/genel']=[
      {author:'mira',text:'Akşam oturumuna hoş geldiniz!',kind:'join',at:ago(3200)},
      {author:'defne',text:'Çizimler hazır! Küçük bir ön izleme bırakıyorum.',at:ago(3140)},
      {author:'defne',text:'',sticker:'moon',at:ago(3138)},
      {author:'deniz',text:'Bu renkler gün batımını hatırlatıyor. Çok güzel olmuş.',at:ago(1700)},
      {author:'baris',text:'Selam, ben de buradayım.',kind:'join',at:ago(1400)},
      {author:'mira',text:'Bu akşam ses kanalında buluşalım mı?',at:ago(62)},
      {author:'kivilcim',text:'Olur! Yeni projemi de göstermek istiyorum.',reply:'seed-5',at:ago(48)}
    ].map((msg,i)=>({...msg,id:'seed-'+i,reactions:{}}));
  }
  serverInfo.garden.members.push('toprak');
  return {version:1,people,relations,conversations,serverInfo,messages,drafts:{}};
}
