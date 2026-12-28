import { colors, ink, gold, pink, ice, navy, pearl, white } from './ink.mjs';

// Silhouettes are drawn behind the features and reused as clipping paths.
// No area of the original jacket, hat or accessories enters these layers.
const outlines = {
  round:'M0 0C113 0 163 74 163 159C163 249 92 286 0 286C-92 286 -163 249 -163 159C-163 74 -113 0 0 0Z',
  bear:'M0 0C88 0 141 49 154 125C194 246 99 286 0 286C-99 286 -194 246 -154 125C-141 49 -88 0 0 0Z',
  wisp:'M0 0Q129 -2 151 152Q155 203 209 213C236 216 231 252 191 252Q200 283 152 275L48 285Q0 288 -48 285L-152 275Q-200 283 -191 252C-231 252 -236 216 -209 213Q-155 203 -151 152Q-129 -2 0 0Z',
  tuft:'M0 0Q141 1 160 139Q168 182 203 173Q197 196 175 201L197 213Q189 231 161 232L171 245Q143 256 123 251Q68 286 0 286Q-68 286 -123 251Q-143 256 -171 245L-161 232Q-189 231 -197 213L-175 201Q-197 196 -203 173Q-168 182 -160 139Q-141 1 0 0Z',
  fur:'M0 0C88 0 114 38 153 68L131 72Q160 116 198 130Q194 143 174 150L211 187Q201 197 179 196Q201 217 195 241L160 228L168 255L130 242Q66 287 0 286Q-66 287 -130 242L-168 255L-160 228L-195 241Q-201 217 -179 196Q-201 197 -211 187L-174 150Q-194 143 -198 130Q-160 116 -131 72L-153 68Q-114 38 0 0Z',
  frog:'M-4 54C-51 -40 -180 -9 -155 112C-190 185 -158 282 0 286C158 282 190 185 155 112C180 -9 51 -40 4 54Z',
  jelly:'M0 0C104 0 114 78 164 138C196 183 163 231 131 204Q123 282 0 286Q-123 282 -131 204C-163 231 -196 183 -164 138C-114 78 -104 0 0 0Z',
  case:'M0 0C154 0 163 51 163 152C163 268 136 286 0 286C-136 286 -163 268 -163 152C-163 51 -154 0 0 0Z',
  shell:'M0 0Q159 -3 163 140L154 206Q150 275 0 286Q-150 275 -154 206L-163 140Q-159 -3 0 0Z',
  wood:'M0 0Q143 -7 157 117Q181 197 116 233L41 267L21 286H-21L-41 267L-116 233Q-181 197 -157 117Q-143 -7 0 0Z',
  bell:'M0 0Q103 0 155 141C216 294 80 278 0 286C-80 278 -216 294 -155 141Q-103 0 0 0Z',
  crab:'M0 0Q111 -3 134 108L161 111L155 136L192 152L165 181Q147 286 0 286Q-147 286 -165 181L-192 152L-155 136L-161 111L-134 108Q-111 -3 0 0Z',
  box:'M-120 0H120Q163 0 163 43V245Q163 286 123 286H-123Q-163 286 -163 245V43Q-163 0 -120 0Z',
  cup:'M-163 53H163L132 271Q125 286 104 286H-104Q-125 286 -132 271Z',
  berry:'M0 14C148 -13 196 122 147 204Q100 289 0 286Q-100 289 -147 204C-196 122 -148 -13 0 14Z',
  flan:'M-132 46Q-129 0 0 0Q129 0 132 46L182 231C202 284 82 286 0 286C-82 286 -202 284 -182 231Z',
};

function facePath(f,cap) {
  const path=new Path2D();
  const brow=f.shape==='frog' && [1,3,4,5,6,7].includes(cap);
  const contour=brow ? 'M0 2C-112 -11 -178 16 -155 112C-190 185 -158 282 0 286C158 282 190 185 155 112C178 16 112 -11 0 2Z' : outlines[f.shape];
  path.addPath(new Path2D(contour),{a:f.width/163,d:(f.chin-f.top)/286,f:f.top});
  return path;
}

export function templeEdge(c,f) {
  const contour=facePath(f);
  let left=f.eye, right=244;
  while (right-left>1) {
    const x=(left+right)/2;
    if(c.isPointInPath(contour,x,f.y-17)) left=x;
    else right=x;
  }
  return Math.round(left);
}
function wing(art,name) {
  const {shape,shade,line}=art;
  if(name==='Buzz'){
    shape('M117 437C192 457 267 359 230 318Q168 278 115 391Z',shade(pearl,333,426));
    line('M150 406L222 343M185 375L209 378M164 392L170 357','#b1b3e6',5);
  } else if(name==='Flare'){
    for(let i=0;i<3;i++)art.at(152,307+i*40,1,1,.14*i,()=>{
      shape('M-22 0Q43 7 90 -33Q92 28 13 54Z',shade(pearl,-19,47));
      line('M15 27L67 0','#ada2d7',5);
    });
  } else {
    const p=name==='Tide'?ice:colors[1];
    const edge=name==='Tide'?gold:p;
    shape('M120 430Q158 288 213 284Q219 307 246 393Q212 383 181 451L155 429Z',shade(p,277,423));
    shape('M119 403Q149 286 211 272Q225 309 246 382Q225 362 209 304Q175 329 151 407Z',shade(edge,278,397));
    line('M211 309L195 382',ink,6);
  }
}

function sideHair(art,f) {
  const {shape,line,shade,mark}=art;
  const hues={
    Opal:['#e1faff','#b7afff','#ee8bc8','#615ac1'],Rune:['#a3aeff','#5c6de6','#262586','#141249'],
    Floss:['#fff7fe','#ffcae4','#ee82be','#ae458e'], Aura:['#92fcff','#5fc4ff','#796aea','#6837ce'],
  };
  const p=hues[f.name];
  if(!p)return;
  shape('M87 107C201 93 226 155 199 213C184 243 252 277 210 329Q192 348 211 375Q160 371 167 323Q159 367 135 382Q91 354 87 285Z',shade(p,110,343));
  line('M185 158Q186 200 169 205Q147 226 187 264Q216 299 191 320',p[3],7);
  line('M196 265Q214 293 202 306',p[0],6);
  mark(187,245,11,6,.95);
  if(f.name==='Floss'){
    shape('M139 235Q178 217 198 247C238 287 171 353 146 314Q111 304 139 272Z',shade(p,231,321));
    line('M187 289Q205 262 177 260Q152 261 163 287',p[2],7);
  }
}

const points=new Set(['Nova','Finn','Bandit','Frost','Opal','Dusk','Rusty','Mochi']);
function ears(art,f,pads) {
  const {shape,line,ellipse,mark,at,shade,blend}=art;
  const n=f.name;
  if(points.has(n)){
    const tufts=['Mochi','Rusty','Frost'].includes(n);
    const outside=n==='Opal'?'#bed8ff':f.fill;
    at(f.postX-168,0,1,1,0,()=>{
      shape('M55 102Q98 43 163 16Q211 22 180 172Q93 178 55 102Z',blend(113,21,138,158,outside,outside,f.shadow));
      shape('M95 104Q134 66 158 45Q176 77 161 139Z',shade(n==='Frost'?colors[4]:pink,98,29),ink,6);
      if(tufts)shape('M172 119L182 80L160 102L144 82L147 135Z',white,null);
      line('M93 86Q118 55 145 42','#ffffff77',7);
    });
  }else if(['Maple','Tora','Biscuit','Bao','Cheddar','Euca'].includes(n)){
    const mouse=n==='Cheddar', koala=n==='Euca';
    const [cx,cy,rx,ry]=mouse?[146,115,90,98]:koala?[160,154,80,97]:[153,100,66,68];
    const outer=n==='Bao'?'#342f4a':f.fill;
    const tint=blend(cx,cy-ry,cx,cy+ry,outer,outer,f.shadow);
    if(koala){
      shape('M105 93Q125 36 175 62Q214 48 228 91Q252 102 235 141Q264 165 232 188Q240 226 202 227Q188 263 141 244Q96 217 105 93Z',tint);
    }else ellipse(cx,cy,rx,ry,tint,ink,9);
    const inside=n==='Bao'?['#6a5873','#463b57']:koala?['#ffe0cd','#fff4d4']:['#d96a96','#ffb7c8'];
    ellipse(cx,cy+3,rx*.72,ry*.71,blend(cx,cy-ry*.65,cx,cy+ry*.5,...inside),'#46223e88',5);
    mark(cx+rx*.38,cy-ry*.76,rx*.27,6,.43);
  } else if(n==='Berry'||n==='Echo'){
    at(n==='Echo'?103:117,108,1,1,.42,()=>{
      ellipse(0,0,47,107,f.fill,ink,9);
      ellipse(0,0,26,83,shade(pink,-73,67),'#c5639b',4);
      mark(-18,-84,13,7,-.62);
    });
  } else if(n==='Clover'||n==='Floss'){
    // Ears fold inward under the cups, instead of protruding through them.
    at(116,n==='Clover'?146:167,pads?.72:1,pads?.77:1,pads?.45:0,()=>{
      shape('M-17 -2C20 -61 135 -13 124 19Q99 99 7 52Z',shade(pearl,-21,66));
      shape('M8 23C57 -17 80 46 123 10Q105 84 15 59Z',shade(pink,65,13),ink,6);
      if(n==='Clover')shape('M8 13C44 -33 126 -2 122 15Q97 42 64 23Q25 15 8 28Z','#504158',null);
      mark(61,-8,20,5,.16);
    });
  } else if(n==='Grove'||n==='Hex'){
    shape('M112 173Q168 151 235 171Q208 233 137 249Z',f.fill);
    shape('M144 208Q172 170 206 180Q181 222 138 230Z',f.shadow,null);
    line('M144 203Q169 176 199 181','#29113b8a',5);
  }
}

// Behind the head and the garment. Anatomy such as fins is independent of
// headwear. Soft parts fold out of the way when a headset is selected.
export function rear(art,f,pads,cap) {
  const {shape,ellipse,dot,line,at,pair,mark,shade,blend}=art;
  const n=f.name;
  const full=[3,4,5,7].includes(cap);
  pair(()=>{
    if (['Tide','Dusk','Hex','Flare','Buzz'].includes(n))wing(art,n);
    if (n==='Moss'){
      shape('M37 296Q225 234 249 501L160 496Z',shade(['#ffda8b','#c5672b','#5f301c'],299,494));
      line('M115 324Q188 330 227 452M162 358L198 343','#793621',9);
    }
    if(n==='Inky'){
      for(let i=0;i<2;i++)at(169,331+92*i,.94,.96,i*.36,()=>{
        shape('M-71 35Q-24 17 -11 -37C-3 -103 97 -67 62 1Q43 33 18 5Q9 -11 24 -28Q-1 -26 6 33Q5 82 -57 86Z',shade(colors[1],-68,48));
        mark(13,-50,14,6);
        for(let j=0;j<3;j++)dot(36+9*j,6-j*10,6,'#fbc2ff','#792da1',3);
      });
    }
    if(n==='Claw'){
      shape('M98 320C137 265 212 281 237 337L188 416L97 404Z',f.shadow);
      shape('M132 316Q112 269 157 245Q147 283 174 289Q206 293 206 248C285 316 234 420 161 388Q132 371 132 316Z',shade(['#ffd1ca','#ff7360','#d91e47'],247,389));
      mark(219,305,23,8,1.2);
    }
    if(n==='Sol'||n==='Rex'){
      const sunshine=n==='Sol';
      for(let i=0;i<5;i++)at(0,206,i===0?.81:1,1,-1.22+i*.58,()=>{
        shape(sunshine?'M105 -57Q172 -58 220 -11Q207 20 242 37Q183 70 104 26Z':
          'M136 -38Q205 -55 207 -8Q201 17 156 38Z',shade(gold,-42,47));
        if(sunshine)line('M156 -43Q182 -36 200 -16',white,6);
      });
    }
    if(n==='Coral'){
      for(let i=0;i<3;i++)at(132,220,1,1,-.88+i*.69,()=>{
        shape('M0 -14Q87 -62 87 -31Q113 -21 100 0Q123 19 106 30Q69 48 4 16Z',shade(pink,-32,32));
        line('M19 -8L86 -20','#a1246a',6);
        mark(94,18,12,5,.3);
      });
    }
    if(n==='Tang'||n==='Tide'){
      shape(n==='Tang'?'M127 204Q235 122 241 225Q242 316 130 261Z':'M131 158Q188 103 237 139Q200 170 222 207L232 252Q185 227 122 277Z',
        shade(n==='Tang'?gold:ice,145,245));
      for(let i=-1;i<=1;i++)line('M147 220L'+(i===0?216:202)+' '+(219+35*i),n==='Tang'?'#ba5b22':'#167b93',6);
    }
    if(n==='Reef'||n==='Pearl'){
      shape('M55 312Q113 269 195 353Q240 403 120 382Z',f.fill);
      line('M166 359L132 331','#c4e9ff',8);
    }
    if(n==='Jelly'){
      dot(172,88,15,f.fill,ink,6);dot(202,133,8,f.fill,ink,5);mark(166,84,6,4);
      shape('M125 280Q148 267 185 301Q213 339 184 337Q164 307 124 307Z',f.fill);
    }
    if(n==='Grape'||n==='Sundae'){
      const berry= n==='Grape';
      for (const [x,y] of berry?[[90,108],[150,151],[153,237],[118,302]]:[[160,277]]) {
        const fill=berry?['#e7a5ff','#9d37dc','#511783']:['#eaffcf','#83efce','#35aa99'];
        dot(x,y,berry?64:59,shade(fill,y-62,y+60),ink,8);
        mark(x+21,y-39,20,8,.45);
        if(!berry) {dot(x+38,y+3,6,'#7d4058');dot(x+19,y+27,8,'#974f53');}
      }
    }
    if(['Buzz','Pixel','Jet','Orbit','Vesper'].includes(n)){
      const x=full?187:cap===1||cap===6?136:cap?149:110;
      const y=full?49:25;
      line('M83 120L'+x+' '+y,ink,18);
      line('M83 120L'+x+' '+y,white,6);
      art.bead(x,y,n==='Jet'?12:19,n==='Orbit'?colors[6]:gold,ink,7);
    }
    if(n==='Reef'&&[0,2,8].includes(cap)){
      shape('M-19 81Q-11 42 1 13Q44 34 61 96Z',f.fill);
    }
    if(n==='Claw'&&!full){
      dot(115,100,40,'#f45470',ink,8);
      dot(115,100,26,ink);
      dot(119,93,11,white);
    }
    if(n==='Hex'||n==='Tide'||n==='Yuki'||n==='Clover'){
      const p=n==='Hex'?colors[1]:n==='Tide'?gold:n==='Yuki'?ice:pearl;
      at((full?143:118)+(n==='Clover'?9:0),98,n==='Clover'?.85:1,n==='Clover'?.83:1,0,()=>{
        shape('M-43 7Q-26 -7 12 -74Q35 -105 41 -56Q55 -1 16 35Z',shade(p,-67,15));
        if(n!=='Clover')line('M-4 -42Q16 -37 38 -24M-23 -16Q-2 -5 23 1',p[2],8);
        mark(23,-59,15,5,1.31);
      });
    }
    if(n==='Glacier'||n==='Flare'){
      const p=n==='Glacier'?colors[4]:gold;
      shape('M101 96L214 17Q202 91 164 118L194 112L141 183Z',shade(p,22,177));
      line('M129 98L192 46',white,8);
    }
    if(f.shape==='shell'||f.shape==='case'||f.shape==='box'){
      if(!pads){
        const p=colors[f.sleeve];
        const x=f.width-20;
        at(x,f.padY,1,1,0,()=>{
          shape('M-10 -53L21 -56Q49 -52 51 -27V35Q50 56 10 58L-4 52Z',shade(p,-54,50));
          line('M26 -30V25',p[3],10);
          line('M36 -27V4',white,5);
        });
      }
    }
    sideHair(art,f);
    ears(art,f,pads);
  });
}

export function face(c,art,f,cap,details) {
  const path=facePath(f,cap);
  const fill=art.blend(0,f.top,0,f.chin,f.fill,f.fill,f.fill,f.fill,f.shadow);
  art.shape(path,fill,null);
  c.save();
  c.clip(path);
  // A rim shadow follows the actual silhouette, including cheeks and fur.
  art.shape(path,null,f.shadow+'90',27);
  details();
  c.restore();
  art.shape(path,null,ink,8);
}
