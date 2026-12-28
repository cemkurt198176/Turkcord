export const FRAME_MS=125;
export const IDLE_INTERVAL_MS=20_000;
const speech=[[1,2,1],[3,1,2,3],[4,3,2,4,1,3]];
const moves=['blink','scratch','nails','comb'];
const length={blink:10,scratch:17,nails:18,comb:17};
const blink=[0,.48,1,.48,0,0,.48,1,.48,0];
const hands={
  // Each key pose is [horizontal offset from right ear, Y relative to eye, wrist angle].
  scratch:[[12,340,.1],[21,226,.06],[24,120,-.18],[29,39,-.32],[24,-37,-.5],
    [0,-85,-.65],[-9,-95,-.84],[-11,-76,-.55],[-9,-95,-.84],[-11,-76,-.55],
    [-9,-95,-.84],[-11,-76,-.55],[0,-85,-.65],[22,-38,-.46],[28,45,-.27],[33,161,.03],[8,336,.06]],
  nails:[[-16,341,.24],[-28,275,.24],[-45,207,.13],[-54,169,-.05],[-58,144,-.19],
    [-65,133,-.29],[-63,133,-.29],[-59,132,-.13],[-54,130,.05],[-50,130,.17],
    [-50,130,.17],[-50,130,.17],[-54,130,.04],[-60,132,-.12],[-59,144,-.2],
    [-52,178,-.15],[-29,245,.1],[-19,338,.22]],
  comb:[[39,374,.15],[31,274,.09],[29,176,-.06],[29,66,-.08],[31,0,.01],
    [23,-55,.09],[8,-90,.13],[-4,-114,.14],[6,-95,.07],[24,-72,-.09],
    [33,-62,-.15],[13,-108,.14],[15,-95,.11],[31,-65,-.07],[36,20,-.23],[23,175,-.12],[26,374,.18]],
};
function idlePose(kind,i,side) {
  if(kind==='blink') return {blink:blink[i]};
  const close=kind==='nails' ? [9,10,11] : [6,7,8];
  const index=close.indexOf(i);
  return {kind,hand:hands[kind][i],i,side,blink:index<0?0:[.48,1,.48][index],wink:kind==='nails'};
}

// A single state machine is reused by the studio and the call tiles. No
// timers run while a portrait is still. The call meter supplies wakeups.
export class CharacterMotion {
  constructor(now,random=Math.random) {
    this.random=random;
    this.nextIdle=now+IDLE_INTERVAL_MS;
    this.lastMove=null;
    this.speakingSince=null;
    this.move=null;
  }
  startIdle(now,preview=false) {
    const choices=moves.filter(kind=>kind!==this.lastMove);
    const kind=choices[Math.floor(this.random()*choices.length)];
    this.lastMove=kind;
    this.move={kind,start:now,side:this.random()<.5?1:-1};
    this.speakingSince=null;
    if (!preview) this.nextIdle=now+IDLE_INTERVAL_MS;
  }
  sample(now,speaking,level,reduced=false) {
    if (speaking || reduced) this.move=null;
    if (speaking) {
      this.speakingSince??=now;
      const seq=speech[level>.15?2:level>.065?1:0];
      const i=Math.floor((now-this.speakingSince)/FRAME_MS);
      return {pose:reduced?1:seq[i%seq.length],running:!reduced};
    }
    this.speakingSince=null;
    if (!reduced && now>=this.nextIdle && !this.move) this.startIdle(now);
    if (this.move) {
      const {kind,start,side}=this.move;
      const i=Math.floor((now-start)/FRAME_MS);
      if(i>=0 && i<length[kind])return {pose:0,idle:idlePose(kind,i,side),running:true};
      this.move=null;
    }
    return {pose:0,running:false};
  }
}
