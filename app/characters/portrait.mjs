import { characters, validOutfit, recolor, avatarLimit, tagPortrait, frameURL } from './catalogue.mjs';
import { colors, pens } from './ink.mjs';
import { artists, drawOutfit } from './tailoring.mjs';
import { lids, gesture } from './idle.mjs';
import { PORTRAIT_SIZE, refine } from './detail.mjs';
import { formFor } from './forms.mjs';
import { drawExpression } from './expressions.mjs';

// Catalogue cards use exactly the same pieces as the portrait.
export function paintSwatch(canvas,slot,item) {
  const c=canvas.getContext('2d');
  c.clearRect(0,0,canvas.width,canvas.height);
  const fit={left:176,right:336,y:220,rx:26,ry:41,chin:332,ear:171};
  const style=item&15;
  const bounds=[
    [0,79,[0,290,283,397,410,414,273,417,252][style],180],
    [0,87,526,212], [0,style===7?40:0,393,style===7?238:157],
    [0,style<=2?-53:89,489,style<=2?319:205],
    [0,77,style===5?417:307,189],
  ][slot];
  if (slot===0 && (style===2 || style===8)) bounds[0]+=style===2?70:89;
  if (slot===2 && style===7) { bounds[0]+=113; bounds[2]=246; }
  const [x,y,w,h]=bounds;
  const scale=Math.min(canvas.width/w,canvas.height/h);
  c.save();
  c.translate(canvas.width/2,canvas.height/2);
  c.scale(scale,scale);
  c.translate(-x,-y);
  artists[slot](pens(c),style,colors[recolor(slot,item)],slot===1 ? false : fit);
  c.restore();
}

// A single background worker is shared by the picker, the grid and popouts.
// Its input is a decoded bitmap cropped from the bundled artwork only.
let worker, serial=0;
const pending=new Map();
function preparePicture(bitmap,scale,bg) {
  if (worker===undefined) {
    try {
      worker=new Worker(new URL('./detail.mjs',import.meta.url),{type:'module'});
      worker.onmessage=({data})=>{
        const done=pending.get(data.id);
        pending.delete(data.id);
        done?.(data.picture);
      };
      worker.onerror=()=>{
        worker.terminate();
        worker=null;
        for (const done of pending.values()) done(null);
        pending.clear();
      };
    } catch { worker=null; }
  }
  if (!worker) return null;
  return new Promise(resolve=>{
    const id=++serial;
    pending.set(id,resolve);
    try { worker.postMessage({id,source:bitmap,scale,bg},[bitmap]); }
    catch { pending.delete(id); resolve(null); }
  });
}

function mouthBounds(fit) {
  const [x,y,r,b]=fit.mouth;
  // Keep a border around the exported mouth for antialiasing and the glow
  // on the digital characters. The outer few pixels are never composited.
  const pad=fit.digital ? 28 : 14;
  const left=(x-pad)&~3, top=(y-pad)&~3;
  return [left,top,((r+pad+4)&~3)-left,((b+pad+4)&~3)-top];
}

async function loadFrame(fit,pose,size) {
  const img=new Image();
  img.src=frameURL(fit.id,pose);
  await img.decode();
  const rect=pose ? mouthBounds(fit) : [0,0,512,512];
  const bitmap=await createImageBitmap(img,...rect);
  const picture=await preparePicture(bitmap,size/512,pose?null:fit.bg);
  if (picture) return picture;
  // Some older WebViews disallow workers. Reuse the exact same filter.
  const local=bitmap.width ? bitmap : await createImageBitmap(img,...rect);
  try { return refine(local,size/512,pose?null:fit.bg); }
  catch { return await createImageBitmap(img,...rect); }
  finally { local.close(); }
}

const images=new Map();
function framesFor(id,size) {
  const key=id+'/'+size;
  let set=images.get(key)?.deref();
  if (!set) {
    set=[];
    images.set(key,new WeakRef(set));
  }
  return set;
}
function load(set,fit,pose,size) {
  if (!set[pose]) {
    const entry={};
    set[pose]=entry;
    entry.promise=loadFrame(fit,pose,size).then(img=>entry.image=img).catch(error=>{
      if (set[pose]===entry) delete set[pose];
      throw error;
    });
  }
  return set[pose].promise;
}

function layers(size) {
  const layer=document.createElement('canvas');
  layer.width=layer.height=size;
  return layer;
}

// Remember the last complete portrait on each drawing surface. When only
// the mouth changes we can leave the head, shoulders and outfit untouched.
const lastPaint=new WeakMap();
export function portrait(outfit,size=PORTRAIT_SIZE) {
  if (!validOutfit(outfit)) throw new RangeError('Invalid outfit');
  const source=characters[outfit.id],set=framesFor(source.id,size);
  const fit=outfit.bg?{...source,bg:outfit.bg}:source;
  const form=outfit.gear.some(Boolean)?formFor(fit):null;
  const [x,y,w,h]=mouthBounds(fit);
  const token={};
  let prepared,gear,lastLids;
  return {
    fit, size,
    ready:load(set,source,0,size),
    prepareSpeech() {
      if (!prepared) prepared=Promise.all([1,2,3,4].map(i=>load(set,fit,i,size)));
      return prepared;
    },
    draw(canvas,pose=0,idle=null) {
      const still=set[0]?.image;
      if (!still) return false;
      const speech=pose ? set[pose]?.image : null;
      const c=canvas.getContext('2d');
      const nativeSize=canvas.width===size && canvas.height===size;
      const partial=!idle && nativeSize && lastPaint.get(canvas)===token;
      const lidState=idle?.blink ? idle.blink*(idle.wink ? idle.side*2 : 1) : 0;
      if (form && lastLids!==lidState) {
        gear??=layers(size);
        drawOutfit(gear,form,outfit.gear,idle);
        lastLids=lidState;
      }
      c.save();
      c.scale(canvas.width/512,canvas.height/512);
      c.imageSmoothingQuality=canvas.width<size ? 'high' : 'medium';
      if (form) {
        if (partial) {
          c.beginPath();
          c.rect(256-w/2,form.mouthY-h/2,w,h);
          c.clip();
        }
        c.drawImage(gear,0,0,512,512);
        drawExpression(c,form,speech||still,speech?[x,y,w,h]:[0,0,512,512]);
      } else {
        if (!partial) { c.fillStyle=fit.bg; c.fillRect(0,0,512,512); c.drawImage(still,0,0,512,512); }
        if (idle?.blink) lids(pens(c),fit,idle);
      }
      if (!form && (partial || speech)) {
        c.save();
        c.beginPath();
        c.rect(x+4,y+4,w-8,h-8);
        c.clip();
        if (speech) c.drawImage(speech,x,y,w,h);
        else c.drawImage(still,0,0,512,512);
        c.restore();
      }
      if (idle?.hand) gesture(pens(c),form||fit,outfit,idle);
      c.restore();
      lastPaint.set(canvas, idle || !nativeSize ? null : token);
      return true;
    },
  };
}

export async function staticAvatar(outfit) {
  const model=portrait(outfit);
  await model.ready;
  const canvas=document.createElement('canvas');
  for (const [size,quality] of [[512,.83],[480,.8],[448,.78],[416,.77],[384,.76],[352,.75],[320,.73],[256,.68]]) {
    canvas.width=canvas.height=size;
    model.draw(canvas);
    const url=canvas.toDataURL('image/webp',quality);
    if (url.length>avatarLimit) continue;
    const result=tagPortrait(url,outfit);
    if (result) return result;
  }
  throw new Error('Cannot encode the character within the profile image limit');
}
