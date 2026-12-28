// Only the mouth moves between the five bundled animation cels. Extract
// that channel in memory, once per decoded cel. Nothing is written back.
const mouths=new WeakMap();
function isolate(image) {
  const {width:w,height:h,data}=image;
  const outside=new Uint8Array(w*h);
  const queue=new Uint32Array(w*h);
  let end=0;
  // Flood in from the edges. The ink contour protects the enclosed teeth
  // and tongue, which can be the same color as the surrounding face.
  function enter(k) {
    if(outside[k]) return;
    const p=4*k;
    if(data[p]<34 && data[p+1]<30 && data[p+2]<57) return;
    outside[k]=1;
    queue[end++]=k;
  }
  for(let i=0;i<w;i++){enter(i);enter((h-1)*w+i);}
  for(let i=0;i<h;i++){enter(i*w);enter(i*w+w-1);}
  for(let i=0;i<end;i++){
    const k=queue[i];
    if(k%w) enter(k-1);
    if((k+1)%w) enter(k+1);
    if(k>=w) enter(k-w);
    if(k<(h-1)*w) enter(k+w);
  }
  for(let i=0;i<end;i++){
    const k=queue[i],p=k*4;
    // Keep a subpixel fringe at the ink boundary, without the matte.
    const edge=!outside[k-1]||!outside[k+1]||!outside[k-w]||!outside[k+w];
    const d=Math.max(data[p]-17,data[p+1]-13,data[p+2]-31);
    data[p+3]=edge && k>=w && k<w*(h-1) && k%w && (k+1)%w ? Math.max(0,142-d*2.2) : 0;
    data[p]=18; data[p+1]=14; data[p+2]=34;
  }
}

function digital(image, dark) {
  const {data}=image;
  for(let i=0;i<data.length;i+=4){
    const a=dark ? (121-data[i+1])/78 : (data[i+1]-135)/113;
    data[i+3]=Math.round(a*255);
    data[i]=dark?31:86;data[i+1]=dark?40:255;data[i+2]=dark?76:255;
  }
}

function mouth(bitmap,f,rect) {
  const existing=mouths.get(bitmap);
  if(existing)return existing;
  const [left,top,right,bottom]=f.mouth;
  const scale=bitmap.width/rect[2];
  // Odd boundaries on smaller bitmaps are resampled in the same positions.
  const w=right-left, h=bottom-top;
  const surface=new OffscreenCanvas(Math.round(w*scale),Math.round(h*scale));
  const ctx=surface.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(bitmap,(left-rect[0])*scale,(top-rect[1])*scale,w*scale,h*scale,0,0,surface.width,surface.height);
  const image=ctx.getImageData(0,0,surface.width,surface.height);
  if(f.digital)digital(image,f.name==='Bit');
  else isolate(image);
  ctx.putImageData(image,0,0);
  const part=surface.transferToImageBitmap();
  mouths.set(bitmap,part);
  return part;
}

export function drawExpression(c,f,bitmap,rect) {
  const [l,t,r,b]=f.mouth;
  const w=(r-l)*f.mouthScale, h=(b-t)*f.mouthScale;
  const sprite=mouth(bitmap,f,rect);
  c.save();
  if(f.digital && f.name!=='Bit'){
    c.shadowColor='#69feffc9';
    c.shadowBlur=6*c.canvas.width/512;
  }
  c.drawImage(sprite,256-w/2,f.mouthY-h/2,w,h);
  c.restore();
}
