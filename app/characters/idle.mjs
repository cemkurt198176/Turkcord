import { colors, ink, white, pearl, navy } from './ink.mjs';
import { recolor } from './catalogue.mjs';

// Draw the upper and lower lids over the idle frame, below the eyewear.
// The two alien eyes slant in opposite directions. Screen faces glow.
export function lids(art,fit,{blink,wink,side}) {
  const {at,ellipse,line,shape}=art;
  for(const dir of [-1,1]) {
    if(wink && dir!==side) continue;
    const x=dir<0?fit.left:fit.right;
    const shade=fit.digital && fit.id!==37 ? '#63ffff':ink;
    const rx=fit.rx+3, ry=fit.ry+3;
    at(x,fit.y,1,1,fit.id===34?dir*.51:0,()=>{
      if(fit.id===3) {
        // Byte has glowing capsule-shaped eyes with straight sides.
        const screen=new Path2D();
        screen.roundRect(-20,-51,40,102,17);
        shape(screen,fit.lid,null);
        if(blink===1) line('M-13 2Q0 15 13 2',shade,8);
        else ellipse(0,0,13,21,shade,null);
        return;
      }
      if(blink===1) {
        ellipse(0,0,rx,ry,fit.lid,null);
        line('M-'+(rx-2)+' 3 Q0 21 '+(rx-2)+' 3',shade,fit.digital?8:9);
      } else {
        const w=rx+1;
        shape('M-'+w+' 0 A'+w+' '+ry+' 0 0 1 '+w+' 0 Q0 -24 -'+w+' 0',fit.lid,null);
        shape('M-'+w+' 13 Q0 29 '+w+' 13 A'+w+' '+(ry-9)+' 0 0 1 -'+w+' 13',fit.lid,null);
        line('M-'+(w-3)+' -2 Q0 -18 '+(w-3)+' -2',shade,6);
      }
    });
  }
}

function scratching(art,p,i) {
  const {shape,line,mark}=art;
  shape('M-27 42 Q-59 34 -52 -12 L-68 -44 C-80 -66 -55 -79 -41 -56L-21 -31 Q-12 -60 8 -38 Q20 -52 34 -27 Q48 -33 54 -12 Q62 9 32 43Z',p);
  line('M-21 -31 -11 -14M8 -38 15 -21M34 -27 38 -17','#89799d',5);
  line('M-43 -11Q-11 -17 -7 14','#bcacc4',5);
  mark(-57,-50,9,4,.9);
  if(i>=6 && i<=11 && i%2===0) {
    line('M-89 -58 -111 -70M-86 -34 -108 -32',ink,10);
    line('M-89 -58 -111 -70M-86 -34 -108 -32',white,4);
  }
}

function manicure(art,p,tint,i) {
  const {shape,line,mark,at,ellipse,sparkle}=art;
  shape('M-36 48Q-56 39 -54 -16Q-40 -51 46 -27Q61 28 35 49Z',p);
  for (const [x,y,r] of [[-33,-28,-.22],[-8,-40,-.04],[18,-34,.15],[40,-19,.25]]) {
    at(x,y,1,1,r,()=>{
      shape('M-14 17V-2C-14 -31 15 -31 15 -3L15 16Q2 32 -14 17Z',p,ink,5);
      ellipse(0,-4,8,11,tint[1],tint[2],2);
      mark(-2,-8,4,2,-.9);
    });
  }
  shape('M-47 42Q-86 8 -56 -8Q-38 -16 -23 12',p,ink,7);
  if(i>=5 && i<=14) {
    const r=[7,14,22,13,6,10,22,18,11,4][i-5];
    sparkle(-56,-65,r+4,ink);
    sparkle(-56,-65,r);
    sparkle(50,-52,25-r,'#fff6ac');
  }
}
function grooming(art,p,tint) {
  const {shape,line,mark,shade}=art;
  for(let i=0;i<6;i++){
    const x=-130+15*i;
    line('M'+x+' -32v40',ink,13);
    line('M'+x+' -32v40',tint[0],5);
  }
  shape('M-139 -52H24Q48 -52 47 -34Q46 -20 24 -20H-139Q-152 -35 -139 -52Z',shade(tint,-53,-20));
  line('M-127 -43H-53',white,5);
  shape('M-35 43Q-62 23 -53 -12Q-51 -46 -24 -28Q-15 -63 6 -43Q28 -54 34 -32Q60 -38 56 -9Q61 20 33 46Z',p);
  line('M-24 -28 -16 -14 M6 -43 9 -18 M34 -32 34 -12','#877b9a',6);
  mark(-36,-15,9,4);
}

export function gesture(art,fit,outfit,{kind,hand,i,side}) {
  const {shape,line,at,shade}=art;
  const [dx,dy,angle]=hand;
  const x=Math.min(438,256+fit.ear+dx);
  const y=Math.max(kind==='nails'?325:72,fit.y+dy);
  const sleeve=colors[outfit.gear[1] ? recolor(1,outfit.gear[1]) : fit.sleeve];
  at(256,0,side,1,0,()=>{
    // The elbow remains below the tile. Animate a separate sleeve, cuff
    // and hand so the face and the original mouth never deform.
    const wrist=x-256-39*Math.sin(angle);
    const top=y+39*Math.cos(angle);
    const shapeArm='M'+(wrist-38)+' '+top+'Q'+(wrist-58)+' '+(top+57)+' 111 546L252 546Q'+(wrist+78)+' '+(top+60)+' '+(wrist+38)+' '+top+'Z';
    shape(shapeArm,shade(sleeve,top,Math.max(530,top+130)));
    line('M'+(wrist-10)+' '+(top+74)+'q21 7 42 -2',sleeve[3],6);
    at(x-256,y,1,1,angle,()=>{
      const fill=shade(pearl,-38,42);
      if(kind==='scratch')scratching(art,fill,i);
      if(kind==='nails')manicure(art,fill,sleeve,i);
      if(kind==='comb')grooming(art,fill,sleeve);
      shape('M-47 31Q2 47 47 31Q63 39 53 68Q4 85 -53 68Q-60 39 -47 31Z',shade(sleeve,31,76));
      line('M-41 47Q-15 55 10 52',white,5);
      line('M-39 62Q9 76 42 61',sleeve[3],4);
    });
  });
}
