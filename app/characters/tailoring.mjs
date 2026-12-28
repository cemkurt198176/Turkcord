import { colors, ink, pens } from './ink.mjs';
import { recolor } from './catalogue.mjs';
import { headwear } from './headwear.mjs';
import { clothing, neckwear } from './clothing.mjs';
import { eyewear, earwear } from './facewear.mjs';
import { rear, face, templeEdge } from './anatomy.mjs';
import { markings, fringe, eyes } from './features.mjs';

export const artists=[headwear,clothing,eyewear,earwear,neckwear];

const leftClips=new Set(['Floss','Grape','Mochi','Bit','Cheddar','Pearl','Jet','Yuki']);
const cuts={
  // Shoulder slope, neck opening, collar height and pendant drop.
  tuft:[-12,1.01,12,1], wisp:[-7,1,15,.98], bear:[-15,1.03,15,1], frog:[-9,1.04,13,.92],
  shell:[-21,.95,18,.97], case:[-18,1.08,13,1], box:[-16,1.11,11,.93],
  bell:[-14,.9,14,1.03], flan:[-12,1.08,10,1.01], wood:[-18,.86,15,1.02],
  cup:[-21,.93,10,1], round:[-18,.98,14,1], fur:[-17,1,16,.97], berry:[-17,1,14,1],
  jelly:[-15,1.05,9,1], crab:[-18,1.03,13,.97],
};

function torso(art,f,shirt,p,neck,dye) {
  const {at,shape,line,pair,shade}=art;
  const [slope,neckWidth,raise,drop]=cuts[f.shape];
  const base=f.chin-raise, neckSpan=f.neck*neckWidth, shoulder=f.shoulders;
  const sy=(512-base)/180;
  // A continuous back yoke joins both sleeves and disappears behind the
  // chin. The seams terminate on the fitted outline, never on the backdrop.
  at(0,base,shoulder/231,sy,0,()=>{
    const w=Math.round(neckSpan*231/shoulder);
    const edge='M-231 193Q-212 92 -158 40Q-133 16 -'+w+' '+slope+
      'Q0 -76 '+w+' '+slope+'Q133 16 158 40Q212 92 231 193Z';
    if(shirt)clothing(art,shirt,p,Boolean(neck),edge);
    else {
      // The starter layer is a fitted jersey in the character's palette.
      shape(edge,shade(p,slope,140),ink,8);
      pair(()=>{
        shape('M158 40Q212 92 231 193H143Q161 128 158 40Z',shade(p,68,170));
        line('M159 129L203 120',p[3],12);
        line('M159 127L203 118',p[0],5);
        line('M131 49Q109 28 88 27',p[0],9);
        line('M114 181Q119 144 136 121',p[2],6);
      });
      shape('M-100 -9Q0 27 100 -9Q106 54 0 65Q-106 54 -100 -9Z',shade(p,-10,62));
      line('M-79 11Q0 72 79 11',p[3],12);
      line('M-77 9Q0 69 77 9',p[0],5);
      if(!neck){
        const badge=f.sleeve===3?colors[4]:colors[3];
        if(f.sleeve===2)art.heart(0,117,33,badge);
        else if(f.shape==='shell'||f.shape==='case'||f.sleeve===5)art.gem(0,117,30,badge);
        else art.star(0,117,32,badge,-.16);
        art.sparkle(29,91,11);
      }
    }
  });
  if(neck) {
    const sash=neck===5, bow=neck===6;
    const sx=Math.min(1.04,neckSpan/(sash?123:112));
    const y=f.chin-(bow?15:sash?11:32);
    const length=Math.min(sy*drop,1.09);
    at(0,y,sx,bow?.81:sash?.9:length,0,()=>neckwear(art,neck,dye));
  }
}

function headdress(art,f,cap,dye) {
  const paint=()=>headwear(art,cap,dye);
  const frog=f.shape==='frog';
  if(cap===2 || cap===8) {
    const side=leftClips.has(f.name)?-1:1;
    const k=frog?.57:Math.min(.78,f.brim/211);
    const x=frog?78:f.brim*.53;
    const y=frog?84:Math.min(f.seat-49,f.top+16);
    art.at(side*(x-(cap===2?72:92)*k),y-82*k,side*k,k,0,paint);
    return;
  }
  if(cap===1 || cap===6) {
    const crown=cap===1;
    const seat=frog?117:Math.min(f.seat-2,f.top+(crown?49:41));
    const k=Math.min((seat-6)/(crown?125:111),f.brim/168);
    art.at(0,seat-k*(crown?125:111),k,k,0,paint);
    return;
  }
  // Fit the curved front edge to the brow, leaving room for eye movement.
  const [span,brim,shift]={
    3:[163,113,10],4:[174,125,0],5:[155,135,-8],7:[167,121,0],
  }[cap];
  const sx=Math.min(1.17,f.brim/span);
  const scaleY=Math.min(1.04,(f.seat-8)/brim);
  art.at(shift*sx,f.seat-scaleY*brim,sx,scaleY,0,paint);
}

function eyeFit(c,f,pads,glasses) {
  const rad=f.shape==='frog'?56:f.shape==='box'?41:Math.min(51,f.rx+22);
  const extension=glasses===5?1.18:glasses===4?1.13:glasses===3?1.04:1;
  const room=f.padX-f.eye;
  // Keep the inner cushion outside the frame, including heart and cat-eye
  // corners. The tips of the temple arms tuck beneath the cups.
  const padScale=pads ? Math.min(.96,(246-f.padX)/66,
    glasses?Math.max(.62,(room-rad*extension-5)/66):1) : 0;
  const lensRoom=pads ? Math.max(34,(room-66*padScale-3)/extension) : rad;
  let temple=glasses?templeEdge(c,f)-3:f.width;
  if(pads)temple=Math.min(temple,f.padX-47*padScale);
  return {...f, temple, lensRoom, padScale, bandTop:f.shape==='frog'?63:Math.max(26,f.top-12)};
}

// Paint a complete character, using the same coordinate system for the
// fitted layers and the underlying art. Re-render only on an outfit change
// or blink. Speech is drawn as a separate, small animation channel.
export function drawOutfit(canvas,f,gear,idle) {
  const c=canvas.getContext('2d');
  const art=pens(c);
  const [cap,shirt,glasses,ear,neck]=gear.map(v=>v&15);
  const dye=slot=>colors[recolor(slot,gear[slot])];
  const pads=ear===1 || ear===2;
  const fit=eyeFit(c,f,pads,glasses);
  c.save();
  c.scale(canvas.width/512,canvas.height/512);
  c.translate(256,0);
  c.fillStyle=f.bg;c.fillRect(-256,0,512,512);
  rear(art,f,pads,cap);
  torso(art,f,shirt,shirt?dye(1):colors[f.sleeve],neck,dye(4));
  face(c,art,f,cap,()=>markings(art,f));
  fringe(art,f,cap);
  eyes(art,f,idle);
  if(pads)art.at(0,f.y,1,1,0,()=>earwear(art,ear,dye(3),fit,'band'));
  if(glasses) {
    const y=f.y-[0,2,0,4,1,1,2,2,4][glasses];
    const k=[0,.93,1.02,.9,1,.98,.97,.91,.98][glasses];
    art.at(0,y,1,k,0,()=>eyewear(art,glasses,dye(2),fit));
  }
  if(cap) headdress(art,f,cap,dye(0));
  if(ear)art.at(0,f.y,1,1,0,()=>earwear(art,ear,dye(3),fit,'front'));
  c.restore();
}
