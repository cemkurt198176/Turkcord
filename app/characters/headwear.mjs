import { ink, gold, ice, pink, navy, pearl, white, colors } from './ink.mjs';

// All hats share a forehead line. Keep the ends of the ears or antennae
// visible on sprites where they extend beyond the chosen piece.
export function headwear(art,style,p) {
  const {shape,line,ellipse,dot,mark,at,pair,sparkle,gem,star,heart,bead,blend,shade}=art;
  if (style===1) {
    const metal=blend(-96,0,96,0,p[2],p[0],p[1],p[0],p[2]);
    shape('M-89 111 -117 37 -58 69 0 15 58 69 117 37 89 111Z',shade(p,33,109));
    shape('M-85 98 -102 63 -57 86 0 38 55 86 100 63 83 99Z',p[2],null);
    line('M-95 61 -59 80 -28 53',p[0],6);
    shape('M-94 103Q0 82 94 103L90 132Q0 113 -90 132Z',metal);
    line('M-80 111Q0 95 77 111',white,4);
    pair(()=>{
      bead(115,36,12,p,ink,6);
      bead(59,90,10,pink);
      dot(76,117,4,p[3]);
    });
    bead(0,16,12,p,ink,6);
    gem(0,79,30,p===ice?pink:ice);
    sparkle(89,57,13);
  } else if (style===2) {
    at(72,84,.97,.97,.17,()=>{
      pair(()=>{
        shape('M7 12Q28 48 58 73L67 51 94 52 56 2Z',shade(p,4,62));
        line('M32 20 64 47',p[3],5);
        shape('M5 -12Q52 -72 85 -52Q112 -34 104 19Q99 63 14 19Z',shade(p,-56,38));
        shape('M16 -3Q78 3 89 29Q77 43 17 15Z',p[2],null);
        line('M15 3Q39 -13 66 -10',p[3],6);
        line('M29 -21Q61 -53 77 -44',white,6);
        mark(88,-29,7,4,.7);
      });
      shape('M-23 -16Q0 -30 23 -16L21 17Q-1 30 -21 17Z',p[2]);
      heart(0,-2,23,gold);
    });
  } else if (style===3) {
    at(-10,79,1,1,-.092,()=>{
      shape('M-151 26Q-203 -19 -114 -48Q-73 -63 12 -63Q159 -60 157 -1Q155 20 124 39Q9 6 -151 26Z',shade(p,-63,30));
      shape('M-154 18Q-90 -38 54 -33Q124 -29 147 -11Q119 -57 12 -58Q-125 -60 -154 18',p[0],null);
      line('M-135 -25Q-102 -43 -52 -46',white,7);
      shape('M-132 22 Q-28 -7 130 24 L128 48Q22 20 -125 45Z',shade(p,10,50));
      line('M-108 27 Q-4 8 94 27',p[0],6);
      star(93,6,36,gold,.2);
      star(53,5,15,pearl,-.25);
    });
  } else if (style===4) {
    shape('M-159 119C-139 -24 132 -23 159 119Z',shade(p,14,99));
    pair(()=>{
      line('M40 31Q94 45 103 99M88 44Q118 63 129 104',p[3],5);
      line('M5 30Q38 49 41 102',p[2],6);
    });
    shape('M-31 39Q-48 25 -33 16Q-30 1 -13 7Q5 -4 16 8Q39 2 38 22Q49 39 29 43Q17 55 0 47Q-26 55 -31 39Z',shade(pearl,4,42),ink,7);
    shape('M-176 131Q-174 90 -155 84Q0 45 155 84Q174 91 176 131L170 146Q0 107 -170 146Z',shade(p,67,137));
    pair(()=>{
      for(let i=1;i<5;i++) {
        const x=30+i*27,y=72+x*x*.00073;
        line('M'+x+' '+y+'l5 43',p[3],5);
      }
    });
    line('M-145 95Q-81 79 -44 81',white,5);
    shape('M-36 83Q0 76 36 83L35 125H-35Z',white,ink,6);
    heart(0,103,20,p);
  } else if (style===5) {
    shape('M-153 110Q-136 14 -6 14Q130 14 148 112Q0 97 -153 110Z',shade(p,8,110));
    pair(()=>line('M20 18Q74 36 79 104',p[3],5));
    ellipse(-3,15,19,9,p[1],ink,6);
    line('M-121 65Q-115 53 -91 45',white,7);
    star(0,64,35,pearl,-.12);
    shape('M-148 100Q-18 78 126 102Q171 110 193 138Q86 117 -76 140Q-159 155 -148 100Z',shade(p,89,137));
    line('M-133 123Q20 93 162 124',p[0],6);
    line('M51 109 86 110',white,4);
  } else if (style===6) {
    const leaf=colors[6];
    ellipse(0,110,72,20,'#2c163448',null);
    line('M0 110Q4 85 -12 62',ink,20);
    line('M0 110Q4 85 -12 62',leaf[1],8);
    at(-3,70,1,1,.12,()=>{
      shape('M0 5Q-79 31 -110 -44Q-12 -70 0 5Z',shade(p,-46,4));
      line('M-70 -26Q-39 -21 -7 5',p[3],6);
      mark(-43,-32,17,5,.22);
    });
    shape('M-1 77Q12 -6 113 16Q99 91 -1 77Z',shade(leaf,13,77));
    line('M-2 77Q37 43 80 34',leaf[3],6);
    bead(73,48,14,ice,ink,4);
    dot(53,53,5,white);
    sparkle(-84,85,12);
  } else if (style===7) {
    shape('M-127 101Q-63 11 50 8Q100 9 137 65L90 47 111 112Z',shade(p,11,100));
    shape('M-104 96Q-57 26 42 15Q-18 32 -26 96Z',p[0],null);
    line('M-89 90Q-72 72 -53 64',white,5);
    shape('M-105 77 Q12 47 101 87L111 113 -117 115Z',shade(gold,72,113));
    shape('M-188 132 Q-159 96 -39 83 Q87 70 180 139 Q113 124 -6 122Q-106 120 -188 132Z',shade(p,81,130));
    star(-11,84,30,gold,-.18);
    line('M134 65 Q144 76 145 94',ink,6);
    star(145,97,22,gold,.2);
    sparkle(29,35,13);
    dot(52,44,4,white);
  } else if (style===8) {
    at(92,85,1,1,.25,()=>{
      shape('M-33 8Q-106 15 -110 -41Q-51 -45 -33 8M14 17Q95 0 111 37Q35 70 14 17',shade(colors[6],-38,25));
      line('M-78 -24 -38 1 M43 30 80 35',colors[6][3],5);
      for(let i=0;i<5;i++)at(0,0,1,1,i*Math.PI*.4,()=>{
        shape('M-9 4C-57 -31 -27 -83 0 -64C28 -85 57 -32 9 4Z',shade(p,-70,-6),ink,6);
        mark(-15,-46,9,5,-.75);
      });
      bead(0,0,25,gold,ink,6);
      star(68,-30,23,pearl,.19);
    });
  }
}
