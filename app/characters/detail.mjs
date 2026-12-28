// The 512px frames were exported from a smaller atlas. Reconstruct at 2x
// using the local contrast on both sides of an ink line. Keep the output
// inside the local color range so dark outlines don't grow bright halos.
export const PORTRAIT_SIZE = 1024;

export function tileResolution(width,height,ratio=1) {
  const pixels=Math.min(width,height)*ratio;
  if (pixels<=110) return 256;
  if (pixels<=245) return 512;
  return PORTRAIT_SIZE;
}

export function restoreEdges(image) {
  const { width, height, data } = image;
  const source = data.slice();
  const step = 3 * 4, stride = step * width;
  for (let y=3; y<height-3; y++) {
    const end = ((y+1)*width-3)*4;
    for (let i=(y*width+3)*4; i<end; i+=4) {
      for (let j=i; j<i+3; j++) {
        const a=source[j-step], b=source[j+step], u=source[j-stride], v=source[j+stride];
        const high=Math.max(a,b,u,v), low=Math.min(a,b,u,v);
        const range = high-low;
        if (range<19) continue;
        const mid=source[j];
        if (mid>=high || mid<=low) continue;
        const horizontal=Math.abs(b-a), vertical=Math.abs(v-u);
        const across=((a+b)*horizontal+(u+v)*vertical)/(2*(horizontal+vertical)||1);
        const amount=Math.min(1.18,(range-19)/78);
        if (horizontal+vertical>10) data[j]=Math.max(low,Math.min(high,mid+(mid-across)*amount));
      }
    }
  }
  return image;
}

// Run once per decoded character and once per small speech crop, never per
// animation tick. Small tiles keep the detail pass but release the large copy.
// Only erase backdrop pixels reachable from an outer edge. Matching
// colors inside the character's ink outlines must survive.
export function cutBackdrop(image,bg) {
  const {width:w,height:h,data:d}=image;
  const [r,g,b]=bg.slice(1).match(/../g).map(v=>parseInt(v,16));
  const queue=new Uint32Array(w*h);
  let n=0;
  function visit(i) {
    const p=i*4;
    if (!d[p+3] || Math.max(Math.abs(d[p]-r),Math.abs(d[p+1]-g),Math.abs(d[p+2]-b))>53) return;
    d[p+3]=0;
    queue[n++]=i;
  }
  for(let x=0;x<w;x++){visit(x);visit(w*(h-1)+x);}
  for(let y=0;y<h;y++){visit(y*w);visit(y*w+w-1);}
  for(let k=0;k<n;k++){
    const i=queue[k];
    if(i%w)visit(i-1);
    if(i%w<w-1)visit(i+1);
    if(i>=w)visit(i-w);
    if(i<w*(h-1))visit(i+w);
  }
  return image;
}
export function refine(source, scale, bg) {
  const w=source.width*2, h=source.height*2;
  const working=new OffscreenCanvas(w,h);
  const c=working.getContext('2d',{willReadFrequently:true,alpha:!!bg});
  c.imageSmoothingQuality='high';
  c.drawImage(source,0,0,w,h);
  const pixels=restoreEdges(c.getImageData(0,0,w,h));
  c.putImageData(bg?cutBackdrop(pixels,bg):pixels,0,0);
  if (scale===2) return working.transferToImageBitmap();
  const small=new OffscreenCanvas(Math.round(source.width*scale),Math.round(source.height*scale));
  const out=small.getContext('2d',{alpha:!!bg});
  out.imageSmoothingQuality='high';
  out.drawImage(working,0,0,small.width,small.height);
  return small.transferToImageBitmap();
}

if (typeof WorkerGlobalScope!=='undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({data:{id,source,scale,bg}}) => {
    try {
      const picture=refine(source,scale,bg);
      self.postMessage({id,picture},[picture]);
    } catch {
      self.postMessage({id,picture:null});
    } finally { source.close(); }
  };
}
