import { ink, gold, ice, navy, pearl, white } from './ink.mjs';

// A local body runs from the chin at 0 through the bottom seam at 180.
export function clothing(art,style,p,hasNecklace=false,outline) {
  const {shape,line,pair,star,gem,heart,bead,shade}=art;
  const base=outline || 'M-231 193Q-212 92 -158 40Q-133 16 -100 0Q0 27 100 0Q133 16 158 40Q212 92 231 193Z';
  const sleeve='M158 40Q212 92 231 193H136Q146 72 158 40Z';
  const seam='M-1 80V184';
  const collar='M-87 -6 Q0 29 87 -6 L102 26 Q88 69 0 89 Q-88 68 -102 26Z';
  if (style===1) {
    shape(base,shade(p,18,170));
    pair(()=>{
      shape(sleeve,shade(pearl,50,182));
      line('M166 67Q193 97 199 120',white,8);
      line('M147 149Q173 126 205 125',p[2],14);
      line('M144 167Q173 144 212 143',p[1],6);
      line('M108 159 69 184',p[3],11);
      line('M108 158 69 183',white,4);
    });
    line(seam,p[3],13);
    line(seam,ink,4);
    shape(collar,shade(navy,0,91));
    line('M-85 12 Q-90 43 0 72 Q90 43 85 12',pearl[1],7);
    for(const y of (hasNecklace ? [165] : [108,150]))bead(5,y,9,pearl,ink,4);
    star(86,100,30,gold,.11);
    line('M-123 67 -113 61',white,6);
  } else if (style===2) {
    shape(base,shade(pearl,24,165));
    pair(()=>{
      line('M154 124 134 185',ink,7);
      line('M156 153 206 134',p[2],12);
      line('M153 171 215 152',p[3],5);
      shape('M0 96 80 -6 154 46 34 124Z',shade(p,0,109));
      line('M18 96 133 44 93 14',white,6);
    });
    shape('M-78 9Q0 45 78 9L0 102Z',white);
    line('M-40 37H40',p[1],8);
    if (hasNecklace) return;
    pair(()=>{
      shape('M2 112 54 181 57 155 87 158 27 96Z',shade(gold,106,173),ink,6);
      shape('M6 94 Q75 48 75 112Q75 154 9 116Z',shade(gold,80,126),ink,7);
      line('M15 108 43 100',gold[3],5);
    });
    heart(0,104,29,p);
  } else if (style===3) {
    shape(base,shade(p,12,189));
    pair(()=>{
      line('M117 185Q130 102 161 78',ink,8);
      line('M165 119 186 145M163 141 176 158',p[3],7);
      shape('M0 112Q20 25 109 9Q177 -6 186 53Q153 82 86 96Z',shade(p,17,111));
      line('M12 109Q44 47 150 40',p[3],11);
      line('M82 29Q118 9 148 24',white,8);
      bead(76,91,14,navy,ink,4);
      line('M76 91Q88 123 81 161',ink,16);
      line('M76 91Q88 123 81 161',white,7);
      bead(81,161,9,gold,ink,4);
    });
    line('M0 118V193',ink,22);
    line('M0 128V193',p[0],8);
    shape('M-9 118Q0 107 9 118L16 141Q0 154 -16 141Z',white,ink,5);
    line('M-3 137H3',ink,4);
  } else if (style===4) {
    shape(base,shade(navy,15,184));
    pair(()=>{
      shape('M31 44Q104 -15 170 6Q121 47 178 89L244 192H99Q39 146 31 44Z',shade(p,6,172));
      shape('M24 59 108 29 36 85 7 72Z',p[3],ink,6);
      line('M33 65Q60 152 136 186',ink,19);
      line('M33 65Q60 152 136 186',gold[1],9);
      line('M91 15Q113 6 138 11',white,6);
      star(135,115,23,gold,.3);
      star(168,155,12,pearl,.2);
    });
    shape('M0 51 48 94 0 177 -48 94Z',shade(p,48,169),ink,7);
    if (!hasNecklace) {
      star(0,76,44,gold);
      gem(0,76,17,ice);
    }
  } else if (style===5) {
    shape(base,shade(navy,0,177));
    pair(()=>{
      shape('M89 0 177 32 230 98 158 123 103 90 85 60Z',shade(p,0,107));
      shape('M111 21 157 44 182 76 147 78Z',p[0],null);
      line('M161 108 215 90',p[3],8);
      shape('M171 120 219 105 243 182 156 185Z',shade(pearl,103,180));
      shape('M0 80 90 36 153 84 117 180 0 152Z',shade(p,50,175));
      line('M83 78 114 94 106 114',white,8);
      line('M41 127 80 137',p[3],9);
      line('M41 127 80 137',ice[0],4);
    });
    shape('M-77 19Q0 38 77 19L0 87Z',shade(navy,14,88));
    if (!hasNecklace) {
      shape('M0 49 54 79 35 129 0 148 -35 129 -54 79Z',shade(pearl,49,140));
      gem(0,98,31,ice);
    }
  } else if (style===6) {
    shape(base,shade(p,15,183));
    pair(()=>{
      line('M110 88 Q141 119 149 191',ink,7);
      for (const d of ['M39 86Q-3 108 41 135T41 193','M34 88Q87 107 41 135T35 195']) {
        line(d,p[2],13);
        line(d,p[0],5);
      }
      line('M85 82L103 188M144 102 176 178',p[2],8);
      line('M77 82L95 188M135 102 167 178',p[0],5);
    });
    shape('M-118 -7Q0 30 118 -7Q159 14 130 56Q0 114 -130 56Q-159 14 -118 -7Z',shade(p,1,81));
    pair(()=>{
      for(let i=0;i<5;i++){
        const x=12+25*i,y=26-x*x*.0014;
        line('M'+x+' '+y+'q10 17 -3 42',p[3],5);
        line('M'+(x-7)+' '+y+'q10 17 -3 42',p[0],5);
      }
    });
    heart(87,114,22,pearl,.22);
  } else if (style===7) {
    shape(base,shade(navy,30,185));
    shape('M-90 6 Q0 27 90 6L0 171Z',shade(pearl,4,152));
    pair(()=>{
      shape('M0 68 70 -3 105 15 62 81Z',white);
      shape('M72 -1 157 45 99 59 132 87 0 178Z',shade(p,18,168));
      line('M96 20 124 38',p[0],6);
      line('M152 103 126 181',ink,7);
    });
    if (!hasNecklace) {
      shape('M-28 60 0 41 28 60 13 79 21 123 0 167 -21 123 -13 79Z',shade(p,45,148));
      line('M-16 106 15 95',white,7);
    }
    bead(0,172,9,gold);
  } else if (style===8) {
    shape(base,shade(pearl,29,178));
    pair(()=>{
      shape('M108 35Q193 61 214 129L143 149 117 104Z',shade(p,41,142));
      line('M146 124 197 106',white,10);
      line('M118 101 140 185',ink,7);
    });
    shape('M-126 89Q0 109 126 89L134 138Q0 166 -134 138Z',shade(p,89,143),ink,6);
    shape('M-88 -2 Q0 36 88 -2L108 32 19 90H-19L-108 32Z',shade(p,0,84));
    shape('M-61 22 Q0 44 61 22L0 86Z',white,ink,6);
    if (!hasNecklace) star(0,123,27,gold);
  }
}

export function neckwear(art,style,p) {
  const {shape,line,dot,mark,pair,gem,star,heart,bead,sparkle,shade}=art;
  const cord='M-112 13 Q-95 53 0 88 Q95 53 112 13';
  if (style===5) {
    shape('M-141 21Q-140 -5 -110 -2Q0 39 110 -2Q140 -5 141 21L0 129Z',shade(p,0,128));
    line('M-106 28 0 106 106 28',p[0],7);
    line('M-93 39 0 49 55 35',p[3],6);
    star(0,74,17,pearl,.12);
    shape('M121 17Q163 -22 191 21L153 40Q185 52 179 94Q125 86 119 39Z',shade(p,5,79));
    bead(122,25,20,p);
    return;
  }
  if (style===6) {
    pair(()=>{
      shape('M0 52 Q93 -14 103 43 Q124 132 3 91Z',shade(p,27,100));
      line('M19 72 68 57M19 80 57 93',p[3],6);
      line('M44 37Q71 21 86 37',white,6);
    });
    shape('M-27 48Q0 32 27 48L23 95Q0 107 -23 95Z',shade(p,37,99));
    mark(-10,58,9,4);
    return;
  }
  line(cord,ink,style===4?14:19);
  line(cord,style===8?navy[0]:gold[1],style===4?6:9);
  pair(()=>{
    for(let j=1;j<=6;j++){
      const u=j/6;
      const x=190*u-78*u*u,y=88-70*u-5*u*u;
      if (style===4 || j===2 || j===5) bead(x,y,style===4?14:9,style===4 && j%2?pearl:p,ink,4);
      else dot(x,y,3,white);
    }
  });
  if (style===1) {
    star(0,101,47,p,-.09);
    sparkle(28,81,14);
  } else if (style===2) {
    heart(0,103,50,gold);heart(0,103,36,p);
    sparkle(16,94,10);
  } else if (style===3) {
    gem(0,101,44,gold);gem(0,101,34,p);
    sparkle(-9,82,12);
  } else if (style===4) {
    bead(0,89,18,pearl);
    gem(0,125,18,p);
  } else if (style===7) {
    bead(0,73,15,p);
    bead(0,114,40,p,ink,8);
    line('M-40 109H40M0 121V150',ink,7);
    dot(0,126,9,ink);
  } else if (style===8) {
    bead(0,100,43,navy,ink,8);
    shape('M-2 59 -26 105H-4L-13 141 28 88H6L22 59Z',shade(p,59,135),ink,5);
    line('M-13 93 -3 72',white,4);
  }
}
