import {ink, white, gold, ice, pearl, navy, pink, colors} from './ink.mjs';

// Lens centers follow the two pupils independently, including Pip's wide eyes.
export function eyewear(art,style,p,fit) {
  const {shape,line,ellipse,dot,mark,pair,at,sparkle,gem,star,bead,blend,shade}=art;
  // Short muzzles need a wider bridge so the lower rims clear an open
  // mouth. Keep a monocle centered on its pupil and a visor in one piece.
  const left=256-fit.left, right=fit.right-256;
  const radius=fit.shape==='frog'?56:fit.shape==='box'?41:Math.min(51,fit.rx+22);
  const half=Math.min(radius,(left+right)*.33,fit.lensRoom??58)*(style===3?.91:style===5?.88:1);
  const dark=style===5 || style===8;
  const lens=dark ? blend(0,-50,0,50,p[3]+'eb',navy[3]+'bf',p[1]+'ba') :
    blend(0,-49,0,52,p[0]+'60','#ffffff12',p[1]+'44');
  const metal=shade(p,-54,54);
  const rim=(d,col=metal)=>{
    shape(d,lens,ink,15);
    line(d,col,7);
  };
  const glint=()=>{
    line('M-42 8 -18 -30 M-32 14 -22 -2','#ffffff88',5);
    line('M16 36Q36 32 41 18','#ffffffaa',4);
  };
  if(style===8) {
    at((right-left)/2,0,(fit.temple||165)/167,.94,0,()=>{
      const visor='M-147 -37Q0 -63 147 -37Q155 6 134 39Q82 54 48 30Q0 -20 -48 30Q-82 54 -134 39Q-155 6 -147 -37Z';
      rim(visor);
      line('M-130 -22Q0 -40 129 -22',p[0],6);
      line('M-118 11H-44M43 11H117',p[0]+'77',4);
      line('M-121 27 -83 -25 M-98 26 -77 -1M57 27 95 -24','#ffffff77',7);
      pair(()=>shape('M141 -28H164V21H140Z',shade(navy,-28,21),ink,6));
    });
    return;
  }
  if (style===7){
    const radius=Math.min(58,half);
    const chain='M'+(right+radius-3)+' 9 q14 85 -8 91 q-15 8 '+(31-radius)+' -7';
    line(chain,ink,10);
    line(chain,gold[1],4);
    gem(right+20,96,12,p);
    at(right,0,radius/57,1,0,()=>{
      rim('M-57 0a57 57 0 1 0 114 0a57 57 0 1 0 -114 0Z');
      glint();
      star(51,-38,15,gold,.2);
    });
    return;
  }
  const reach=half*(style===3?.77:.9);
  const bridge='M'+(reach-left)+' -4 Q0 -28 '+(right-reach)+' -4';
  line(bridge,ink,15);
  line(bridge,style===6?gold[1]:p[1],6);
  if(style===6)line('M-'+(left-18)+' -42Q0 -50 '+(right-18)+' -42',ink,7);
  pair(side=>{
    const x=side===1?right:left;
    const length=fit.temple||fit.ear;
    const arm='M'+(x+half-8)+' -14Q'+(length-10)+' -24 '+length+' -16';
    line(arm,ink,13);
    line(arm,p[1],5);
    at(x,0,half/58,style===4?.9:1,0,()=>{
      if(style===1) {
        rim('M-55 0a55 55 0 1 0 110 0a55 55 0 1 0 -110 0Z');
      } else if (style===2) {
        rim('M-57 -36Q-55 -53 39 -49Q63 -50 58 -28L52 26Q51 53 -12 42Q-48 41 -53 12Z');
        dot(47,-30,4,white);
      } else if (style===3) {
        rim('M-9 -53Q-1 -71 9 -52L26 -25 54 -19Q71 -16 58 -3L35 20 39 47Q41 66 23 56L0 42 -27 56Q-43 64 -39 45L-35 19 -56 -5Q-67 -18 -48 -22L-22 -26Z');
        sparkle(34,-32,15);
      } else if(style===4) {
        rim('M-2 53 C-109 -16 -41 -77 0 -38 C47 -79 116 -19 -2 53Z');
        mark(39,-32,12,5,.4);
      } else if (style===5) {
        rim('M-54 -24Q-34 -49 29 -43L74 -63 52 11Q32 62 -15 38 Q-57 33 -54 -24Z');
        dot(50,-39,5,white);
      } else if (style===6) {
        rim('M-53 -17Q-54 -45 -17 -45Q59 -56 57 -22Q58 54 13 52Q-51 35 -53 -17Z',gold[1]);
      }
      if(style===3 || style===4)line('M-29 2 -17 -15','#ffffff9c',6);
      else glint();
    });
  });
}

export function earwear(art,style,p,fit,part='all') {
  const {shape,line,ellipse,dot,mark,at,pair,sparkle,gem,star,bead,shade}=art;
  const e=fit.padX??fit.ear;
  const headphones=style<=2;
  const x=headphones ? e : (fit.postX ?? e+15);
  const y=(headphones ? fit.padY : fit.postY) ?? (fit.y+(headphones?17:40));
  const size=headphones ? fit.padScale??1 : Math.min(.83,(249-x)/(style===4?65:50),(fit.neck??112)/132);
  if(headphones && part!=='front') {
    const top=(fit.bandTop??21)-fit.y;
    const start=y-fit.y;
    const arch='M-'+e+' '+start+'Q-'+e+' '+top+' 0 '+top+'Q'+e+' '+top+' '+e+' '+start;
    line(arch,ink,29);
    line(arch,p[2],17);
    line(arch,p[0],7);
  }
  if(part==='band')return;
  pair(()=>{
    // Each attachment is relative to its own post or ear cup.
    at(x,y-fit.y,size,size,headphones?-.09:0,()=>{
      if (style===1) {
        shape('M-35 -56Q-15 -96 8 -58L22 -4 -27 4Z',shade(p,-76,-10),ink,7);
        ellipse(-9,1,50,77,shade(navy,-72,75),ink,8);
        ellipse(8,1,44,72,shade(p,-72,75),ink,7);
        ellipse(21,1,37,64,shade(p,-61,60),ink,6);
        ellipse(22,4,29,48,shade(navy,-43,55),p[0],5);
        at(22,3,.83,1,0,()=>star(0,0,25,p));
        mark(11,-53,13,6,-.75);
        line('M-28 -33 Q-40 0 -28 30',navy[0],5);
      } else if (style===2) {
        shape('M-45 -40Q-44 -73 -17 -63Q8 -83 26 -54Q63 -50 51 -18Q73 9 50 31Q54 61 19 59Q-8 85 -28 58Q-67 58 -54 23Q-76 -8 -52 -21Z',shade(pearl,-60,56));
        bead(0,0,40,p,ink,6);
        star(0,0,21,pearl);
        mark(24,-42,9,5);
      } else if (style===3) {
        ellipse(3,42,33,44,null,ink,17);
        ellipse(3,42,33,44,null,shade(p,4,88),9);
        line('M-19 65Q-31 47 -24 30',white,4);
        bead(0,-2,14,p);
        sparkle(27,58,13);
      } else if (style===4) {
        at(-8,7,1,1,.17,()=>{
          shape('M-18 30 Q-32 1 -5 -7L45 -68Q69 -56 32 -10Q66 -36 58 -7Q54 7 28 14Q65 9 46 32Q19 54 -18 30Z',shade(pearl,-66,38));
          line('M-4 7 27 -24 M6 18 33 4 M10 29 32 26',pearl[3],5);
          gem(-12,13,24,p);
        });
      } else if (style===5) {
        bead(-4,0,15,p);
        line('M-4 9Q18 38 4 54',ink,11);
        line('M-4 9Q18 38 4 54',gold[1],5);
        star(4,74,39,p,.18);
        sparkle(25,44,12);
      } else if (style===6) {
        star(0,0,19,gold);
        bead(0,29,9,pearl);
        gem(0,71,34,p);
        sparkle(19,50,13);
      } else if (style===7) {
        const stems='M2 -1Q-2 21 -22 46M2 -1Q32 10 22 42';
        line(stems,ink,13);
        line(stems,colors[6][1],6);
        bead(-20,59,23,p,ink,6);
        bead(21,52,21,p,ink,6);
        shape('M2 1Q-16 -26 -38 -4Q-22 20 2 1Z',colors[6][1],ink,5);
        bead(2,1,10,gold);
      } else if (style===8) {
        bead(0,0,13,navy,ink,5);
        shape('M-11 9H25L7 38H32L-26 101 -6 55H-33Z',shade(p,14,94));
        line('M-11 37 0 19',white,5);
        sparkle(32,9,11);
      }
    });
  });
}
