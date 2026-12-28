import { colors, ink, gold, pearl, white, navy, ice, pink } from './ink.mjs';

// Features drawn *inside* the face, underneath the expression and glasses.
export function markings(art,f) {
  const {shape,ellipse,line,mark,dot,shade,blend,pair,at,sparkle}=art;
  const n=f.name;
  const y=f.y;
  if(f.shape==='shell'){
    const border=colors[f.sleeve];
    shape('M-183 40H183L179 278L133 315L118 194Q60 120 0 161Q-60 120 -118 194L-133 315L-179 278Z',shade(border,63,164));
    shape('M-131 203L-65 127L0 165L65 127L131 203Q130 318 0 333Q-130 318 -131 203Z',f.fill,ink,6);
    pair(()=>{
      line('M121 125L136 157L121 168',border[0],7);
      line('M134 224L143 210',border[3],7);
    });
    if(n==='Glacier'||n==='Flare')art.gem(0,118,32,n==='Flare'?gold:ice);
    if(n==='Bolt')line('M-40 143L0 158L40 143',gold[1],8);
    if(n==='Jet')shape('M-21 73H21L13 139L0 146L-13 139Z',white,ink,6);
  }
  if (f.digital) {
    const bit=n==='Bit', space=n==='Vesper';
    const screen=bit?'M-124 131Q-124 110 -103 110H103Q124 110 124 131V255Q124 266 110 266H-110Q-124 266 -124 255Z':
      space?'M-136 209Q-136 92 0 91Q136 92 136 209Q136 313 0 313Q-136 313 -136 209Z':
        'M-148 204Q-147 117 -97 116Q0 104 97 116Q147 117 148 204L142 262Q134 306 0 306Q-134 306 -142 262Z';
    shape(screen,bit?shade(['#35b098','#91ffae','#47d4b1'],118,277):space?blend(0,99,0,314,'#6522bb','#29126b','#4a22a0','#f39dff'):
      blend(0,96,0,291,'#40446b','#202747','#191d37'),ink,19);
    line(screen,space?'#eea1ff':bit?'#4f4271':'#6de5ff',5);
    if (space) {
      for (const [x,h,r] of [[0,131,11],[-49,164,4],[-113,230,7],[94,249,5],[105,157,9],[-78,275,5],[36,150,7]])sparkle(x,h,r);
      line('M-84 280Q-52 306 4 299Q68 298 92 267','#ffaeff',6);
    } else if (bit) {
      shape('M-107 288H-83V279H-64V289H-49V308H-65V324H-84V311H-107Z',navy[1],ink,5);
      for(const x of [66,102])art.bead(x,311-(x-66)*.45,14,pink,ink,6);
      line('M-9 316L6 302M12 316L27 302',ink,7);
    } else {
      mark(-96,137,19,5,-.27);mark(-67,130,6,4);
      line('M82 286Q113 282 121 259','#37426b',7);
    }
    return;
  }
  const muzzleColors={
    Pip:'#fff4bf',Finn:'#fff0e6',Maple:'#ffebcf',Bandit:'#fff2ea',Tora:'#ffeade',Reef:'#ecedff',Moss:'#fbf6b9',
    Claw:'#ffaab5',Tang:'#fff2ed',Pearl:'#eaeafe',Cheddar:'#ffeded',Rex:'#ffedcd',Rusty:'#ffe8ce',
  };
  if(n==='Aura')shape('M-221 0H221V335H-221Z',blend(0,100,0,320,'#906be4','#c396f6','#fbb9f1','#c0f9ff'),null);
  if(n==='Matcha'){
    shape('M-159 129H159L104 380H-104Z',blend(-135,186,135,186,'#9fc24a','#ebff9f','#c8eb46','#94b832'),null);
    line('M-123 176L-108 272',white,7);
    for(const [x,h] of [[-105,310],[-72,324],[-46,318],[-7,330],[52,323],[87,305],[100,332]])art.bead(x,h,14,navy,ink,4);
  }
  if(n==='Sunny'){
    for(let i=-4;i<=4;i++)pair(()=>line('M'+(i*76-168)+' 66l340 286','#e2771e',6));
  }
  pair(()=>{
    if(n==='Pip') {
      ellipse(96,179,67,65,'#fff9ef',null);
      line('M57 131Q86 110 125 125','#edf8bb',6);
      dot(157,241,16,'#6eac29');dot(177,259,8,'#6eac29');
    }
    if(n==='Maple')shape('M137 84L154 160L128 148L133 184L98 97Z','#ed8c22',null);
    if(n==='Clover'){
      shape('M46 27C17 137 78 170 109 160Q145 155 153 208L194 141L147 60Z','#52415c',null);
      ellipse(159,264,38,49,'#5c4766',null);
    }
    if(n==='Bandit'||n==='Rusty'||n==='Tora'){
      const b=n==='Bandit'?'#49374e':n==='Tora'?'#542039':'#ad412c';
      if(n==='Bandit')shape('M-1 134L26 104L55 126L0 178Z','#635075',null);
      shape('M21 228Q61 93 139 186Q176 225 221 186L210 287H58Z','#fff1db',null);
      shape('M28 253Q61 111 117 193Q152 229 210 187L169 226L189 251Q141 300 77 286Z',b,null);
      if(n==='Tora'){
        shape('M9 54L31 57L9 136L0 145V56ZM63 65L96 70L52 126ZM155 153L187 165L128 203Z',b,null);
      }
      if(n==='Rusty')shape('M85 192Q116 132 171 172L139 191L180 226Q130 217 85 258Z','#fff6e7',null);
    }
    if(n==='Bao')ellipse(74,y,49,68,'#39314f',null,0,-.3);
    if(n==='Mist'){ellipse(132,243,12,18,'#a1a3bf',null,0,.49);dot(115,266,7,'#a1a3bf');}
    if(n==='Moss'){dot(63,121,30,'#87ae2b');dot(130,159,19,'#8caa25');dot(138,222,17,'#759f25');}
    if(n==='Ruby'){
      for (const [x,h] of [[118,151],[132,209],[115,272],[88,308],[46,127]])ellipse(x,h,6,12,'#ffdf66','#e92c58',2,.22);
    }
    if(n==='Grape')mark(115,156,14,7,.32);
    if(n==='Jelly'||n==='Aura'||n==='Inky'||n==='Coral'){
      for (const [x,h,r] of [[106,138,9],[129,154,4],[131,229,12],[114,246,6]])dot(x,h,r,'#ffffff70');
    }
    if(n==='Biscuit')shape('M111 261Q131 241 154 243L190 251L191 295H127L144 277Z','#fbd19c',null);
    if(n==='Grove')line('M122 137Q145 195 119 235Q144 272 63 309','#a85c37',7);
    if(n==='Finn'||n==='Frost'||n==='Mochi'||n==='Rusty')shape('M18 261Q102 246 151 211L139 232L207 208L185 237L112 297H18Z',n==='Finn'?'#fff2ec':n==='Rusty'?'#ffe8c9':white,null);
    if(n==='Echo')ellipse(107,265,17,10,'#ff96ca',null);
  });
  if (muzzleColors[n]) {
    const width=n==='Pip'?169:['Tang','Cheddar'].includes(n)?135:125;
    ellipse(0,f.mouthY+23,width,n==='Pip'?85:91,muzzleColors[n],null);
  }
  if (n==='Biscuit')shape('M-44 224Q-13 178 0 204Q9 184 44 224Q2 214 -44 224','#bb6957',null);
  if (n==='Tide')art.gem(0,128,28,ice);
  if (n==='Jelly')line('M-139 201Q-127 154 -110 143','#f5ffbd',9);
  if(!['Bandit','Tora','Sunny','Moss'].includes(n)) {
    const col=f.fill==='#fffaff'?'#ef9fd1':n==='Nova'||n==='Dusk'?'#a189ef':'#ed6787';
    pair(()=>{ellipse(f.eye+25,y+49,18,8,col+'48',null);});
  }
  mark(-f.width*.49,f.top+44,18,7,-.46);
  mark(-f.width*.49+30,f.top+29,7,4);
}

function leaf(art,p,x,y,angle,k=1) {
  art.at(x,y,k,k,angle,()=>{
    art.shape('M0 0Q-48 -52 0 -96Q57 -41 0 0Z',art.shade(p,-84,0),ink,6);
    art.line('M0 -3L-2 -64',p[3],5);
    art.mark(-11,-56,11,4,-1.17);
  });
}

// Elements with real depth. Tall crests and hair tuck behind full hats.
// Side locks, the folded fringe and short horns remain in front of the face.
export function fringe(art,f,cap) {
  const {at,shape,line,ellipse,dot,mark,shade,pair,sparkle}=art;
  const n=f.name, full=[3,4,5,7].includes(cap);
  const top=cap?1:0;
  if(['Nova','Dusk','Finn','Hex','Opal','Rune','Mochi','Frost','Rusty'].includes(n)){
    const palettes={
      Nova:['#9773d5','#503875','#2e1e52','#231d4a'],
      Dusk:['#aa86f3','#643f91','#392860','#272349'],
      Finn:['#ffb69f','#ff584e','#cc2f46','#b23146'],
      Hex:['#fae2ff','#d6a6ff','#8e55d8','#7549b9'],
      Opal:['#ffbcf6','#b3bfff','#c48bee','#995ac0'],
      Rune:['#99a2ff','#5b63e0','#3731a9','#262181'],
      Rusty:['#ffbe8b','#f48b3b','#bc512e','#942741'],
    };
    const p=palettes[n]||pearl;
    const mirror=n==='Mochi'||n==='Hex'?-1:1;
    at(0,f.top+3,mirror*(f.width/168),full?.82:1,0,()=>{
      shape('M68 16Q-5 -25 -85 15Q-116 24 -149 71Q-102 103 -47 68L-63 111C-19 113 48 66 52 44Q67 70 117 75Q100 48 109 31Q94 15 68 16Z',shade(p,1,101),ink,7);
      line('M-119 65Q-81 77 -37 43M-41 91Q-3 71 3 56',p[2],6);
      mark(-70,38,19,7,-.4);mark(-45,27,7,5);
      mark(12,56,13,6,-.8);
    });
  }
  if(n==='Euca'||n==='Clover'||n==='Floss'||n==='Yuki'){
    const p=n==='Euca'?['#e4ffed','#abf5d7','#75d9aa']:n==='Floss'?['#fff6fb','#ffcaeb','#fa92c4']:pearl;
    const w=n==='Floss'?141:n==='Yuki'?94:81;
    at(0,f.top+(full?21:4),w/112,full?.64:.89,0,()=>{
      shape('M-63 57C-125 73 -140 7 -76 4C-45 -50 -6 -21 13 -19Q64 -44 82 5C149 16 106 72 67 57Q28 96 5 71Q-43 104 -63 57Z',shade(p,-18,77));
      line('M-60 53Q-62 39 -48 30M2 71Q26 49 8 42',p[2],7);
      mark(-82,23,11,6);
    });
  }
  if(n==='Morel'){
    const spread=full?188:227;
    at(0,full?70:29,spread/226,full?.56:.86,0,()=>{
      shape('M-220 192C-233 148 -183 16 -78 1Q128 -35 208 126Q253 220 173 246Q155 184 126 162Q0 118 -126 162Q-186 229 -173 246Q-214 226 -220 192Z',shade(['#ff9e88','#f64755','#ad2247'],7,246));
      shape('M-215 186Q-187 121 0 113Q187 121 215 186Q218 226 173 245Q151 141 0 148Q-151 141 -173 245Q-218 226 -215 186Z',shade(pearl,141,227));
      for(const [x,y,r] of [[-119,66,26],[-47,39,24],[36,73,29],[144,97,17]])ellipse(x,y,r,r*.77,white,null);
    });
  }
  if(n==='Custard'||n==='Sundae'){
    const p=n==='Sundae'?['#d58474','#a45541','#71302e']:['#ffc579','#dd6f13','#9c4617'];
    at(0,full?88:68,.91,full?.68:.91,0,()=>{
      shape('M-142 51Q-146 -4 0 -5Q138 -4 145 49V99Q132 122 119 76Q108 49 84 75Q45 94 29 53Q10 35 2 80Q-17 102 -31 58Q-57 71 -79 57Q-109 38 -108 81Q-128 123 -142 93Z',shade(p,9,99));
      line('M-111 33Q-56 10 0 18',p[0],9);
      if(n==='Sundae') for(let j=-3;j<=3;j++)line('M'+j*34+' '+(j%2?36:50)+'l12 -9',colors[1+(j+3)%6][1],7);
    });
  }
  if(n==='Matcha'){
    if([0,2,8].includes(cap)){
      line('M-20 129L-7 18',ink,30);line('M-20 129L-7 18','#467358',15);
      leaf(art,colors[6],50,97,.84,.96);
    }
    shape('M-138 126Q-124 60 -75 77Q-59 48 -3 67Q35 31 70 79Q128 72 138 126Z',shade(pearl,63,128));
    shape('M-176 154Q-188 126 -163 115H162Q183 124 176 154Z',shade(pearl,125,157));
    line('M-161 139H153','#aab862',7);
  }
  if(['Ruby','Grape','Grove','Sunny'].includes(n)){
    const large=n==='Sunny'||n==='Grove';
    const green=colors[6];
    const y=n==='Grove'?121:n==='Sunny'?109:96;
    if(!full && cap!==1 && cap!==6) {
      for(let i=-2;i<=2;i++)leaf(art,green,i*9,y,i*.73,large?1.04:.88);
    }
    if(n==='Grove')pair(()=>{
      leaf(art,green,128,166,.84,.95);
      leaf(art,green,113,136,.25,1.03);
      leaf(art,green,90,106,-.21,.9);
    });
    if(!full && (n==='Ruby'||n==='Grape')){
      leaf(art,green,-5,92,-2.21,.92);
      leaf(art,green,12,91,2.22,.73);
    }
  }
  if (n==='Rex'&&!cap) {
    shape('M-29 82Q-17 35 0 12Q19 32 29 82Q10 107 -29 82Z',shade(gold,15,86));
  }
  if((n==='Opal'||n==='Pearl')&&[0,2,8].includes(cap)){
    const p=n==='Pearl'?ice:pearl;
    const x=cap?0:-3;
    at(x,107,.93,top?.76:1,0,()=>{
      shape('M-25 -3Q-14 -82 0 -97Q14 -82 25 -3Q10 20 -25 -3Z',shade(p,-95,11));
      for(let k=1;k<=3;k++)line('M'+(-25+k*4)+' '+(-k*20)+'l'+(50-k*8)+' 9',k%2?pink[1]:ice[1],6);
    });
  }
}

export function eyes(art,f,idle) {
  const {at,ellipse,shape,blend,line,mark}=art;
  const byte=f.name==='Byte';
  const luminous=f.digital && f.name!=='Bit';
  for(const sign of [-1,1]) {
    const blink=idle?.wink && sign!==idle.side ? 0 : idle?.blink || 0;
    const hue=luminous?'#59ffff':ink;
    const ry=f.ry, rx=f.rx;
    at(sign*f.eye,f.y,1,1,f.name==='Orbit'?sign*.48:0,()=>{
      if(blink===1) {line('M-'+rx+' 3Q0 21 '+rx+' 3',hue,8);return;}
      if(byte){
        const bar=new Path2D();
        bar.roundRect(-14,-ry*(1-blink),28,ry*2*(1-blink),13);
        shape(bar,hue,'#52faff44',10);
      } else {
        at(0,0,1,1-blink,0,()=>{
          const rim=f.name==='Vesper'?'#cc9cff':'#86edff';
          ellipse(0,0,rx,ry,blend(0,-ry,0,ry,'#19162c','#0c0b1e','#121022','#383058'),luminous?rim:null,4);
          ellipse(-rx*.27,-ry*.47,rx*.36,ry*.28,white,null,0,.25);
          mark(rx*.42,ry*.54,rx*.18,ry*.105,-.85);
        });
      }
    });
  }
}
