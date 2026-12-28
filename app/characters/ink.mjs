// A shared cel-shaded palette. Light, main color, shadow, deep shadow.
export const colors = [
  null,
  ['#ead6ff', '#b687ff', '#824ede', '#49299b'],
  ['#ffdee5', '#ff759c', '#ed3f70', '#a62252'],
  ['#fff9b5', '#ffd546', '#ff9627', '#b5551c'],
  ['#ccedff', '#619dff', '#3768df', '#223798'],
  ['#c9fff6', '#49e8d7', '#1eb2bc', '#10708d'],
  ['#f4ffc3', '#a7ee56', '#5bb84a', '#2a7851'],
];
export const ink='#171127', gold=colors[3], pink=colors[2], ice=colors[5];
export const pearl=['#ffffff','#fff5ed','#e0d3ef','#9784bd'];
export const navy=['#7772aa','#403f6b','#2b264a','#1b1630'];
export const white='#fffdf7';

export function pens(c) {
  c.lineJoin=c.lineCap='round';
  const blend=(x,y,u,v,...stops)=>{
    const g=c.createLinearGradient(x,y,u,v);
    stops.forEach((s,i)=>g.addColorStop(i/(stops.length-1),s));
    return g;
  };
  const shade=(p,top,bottom)=>blend(0,top,0,bottom,p[0],p[1],p[1],p[2]);
  function shape(d,fill,edge=ink,size=8) {
    const path=typeof d==='string' ? new Path2D(d) : d;
    if (fill) { c.fillStyle=fill; c.fill(path); }
    if (edge && size) { c.strokeStyle=edge; c.lineWidth=size; c.stroke(path); }
  }
  const line=(d,col=ink,width=6)=>shape(d,null,col,width);
  function ellipse(x,y,rx,ry,fill,edge=ink,width=7,angle=0) {
    const d=new Path2D();
    d.ellipse(x,y,rx,ry,angle,0,Math.PI*2);
    shape(d,fill,edge,width);
  }
  const dot=(x,y,r,fill,edge=null,width=4)=>ellipse(x,y,r,r,fill,edge,width);
  const mark=(x,y,rx,ry,angle=-.45)=>ellipse(x,y,rx,ry,'#ffffffdd',null,0,angle);
  function at(x,y,sx,sy,angle,paint) {
    c.save();
    c.translate(x,y);
    if (angle) c.rotate(angle);
    c.scale(sx,sy);
    paint();
    c.restore();
  }
  function pair(paint) {
    for(const side of [-1,1]) at(0,0,side,1,0,()=>paint(side));
  }
  function sparkle(x,y,r,col=white) {
    at(x,y,r/20,r/20,0,()=>shape('M0 -22 Q2 -3 18 0 Q3 2 0 22 Q-2 3 -18 0 Q-2 -3 0 -22',col,null));
  }
  function gem(x,y,r,p=ice,w=5) {
    at(x,y,r/25,r/25,0,()=>{
      const d='M0 -28 22 -6 16 12 0 28 -16 12 -22 -6Z';
      shape(d,p[1],ink,w);
      shape('M0 -24 1 -6 -18 -6Z',white,null);
      shape('M1 -6 18 -6 0 24Z',p[3],null);
      shape('M1 -6 -18 -6 0 24Z',p[2],null);
      shape('M0 -24 9 -6 0 9 -8 -6Z',p[0],null);
      mark(-4,-11,5,2);
    });
  }
  function star(x,y,r,p=gold,angle=0) {
    at(x,y,r/32,r/32,angle,()=>{
      const d='M-3 -28 Q0 -35 4 -28 L12 -13 28 -10 Q36 -9 31 -3 L18 10 21 26 Q22 33 15 29 L0 22 -15 29 Q-23 33 -21 24 L-18 10 -31 -3 Q-36 -9 -27 -11 L-11 -13Z';
      shape(d,shade(p,-30,25),ink,6);
      shape('M-16 15 0 10 15 22 0 18 -17 26Z',p[2],null);
      line('M-20 -6 -8 -8 -2 -20',white,4);
    });
  }
  function heart(x,y,r,p=pink,angle=0) {
    at(x,y,r/32,r/32,angle,()=>{
      const d='M0 29C-54 -4 -26 -41 0 -19C26 -41 54 -4 0 29Z';
      shape(d,shade(p,-30,27),ink,6);
      line('M-13 11 Q0 26 12 11',p[2],5);
      mark(-15,-13,8,4,-.6);
    });
  }
  function bead(x,y,r,p=pearl,edge=ink,width=4) {
    dot(x,y,r,shade(p,y-r,y+r),edge,width);
    mark(x-r*.28,y-r*.38,r*.36,r*.2);
  }
  return {blend,shade,shape,line,ellipse,dot,mark,at,pair,sparkle,gem,star,heart,bead};
}
