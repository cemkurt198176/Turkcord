// Stable IDs follow the supplied Voice-Avatars-54 manifest. Coordinates are
// measured in the original 512 px frames. Keep the order for saved outfits.
// Each row gives the name followed by four groups of landmarks:
// 1. Left/right eye centers, eye Y and eye radii.
// 2. Union of the changing mouth regions across all five supplied poses.
// 3. Hat half-width and seat, temple reach, ear pad X/Y, earring post X/Y.
// 4. Chin, jaw rise at the shoulder, half-hem width and neckline radius.
// Paired accessories use horizontal distances from the portrait center.
// The final fields give the sleeve palette, backdrop and eyelid color.
const fits = [
  ['Nova', [180, 337, 237, 28, 46], [215, 263, 300, 329], [164, 158, 128, 182, 248, 176, 303], [357, 31, 226, 102], 1, '#d4a0fd', '#42336a'],
  ['Ember', [178, 330, 224, 27, 45], [210, 258, 296, 326], [193, 151, 168, 181, 233, 167, 268], [364, 22, 211, 112], 2, '#feb993', '#fcf3f4'],
  ['Pip', [148, 369, 135, 38, 51], [176, 218, 334, 317], [104, 85, 189, 201, 152, 186, 233], [358, 20, 248, 123], 3, '#aefcd1', '#fff4f7'],
  ['Byte', [183, 329, 230, 14, 45], [225, 235, 287, 290], [184, 157, 148, 193, 226, 189, 282], [366, 14, 244, 104], 4, '#7ed2fe', '#12355b'],
  ['Finn', [182, 337, 225, 29, 44], [210, 273, 302, 345], [165, 146, 161, 173, 232, 189, 267], [369, 18, 227, 109], 5, '#85fae7', '#ff5545'],
  ['Berry', [185, 330, 232, 28, 43], [218, 281, 294, 342], [180, 155, 152, 178, 240, 168, 288], [370, 22, 213, 99], 2, '#fdb2db', '#fdf0f7'],
  ['Maple', [180, 336, 217, 29, 44], [210, 261, 302, 334], [192, 151, 175, 181, 231, 173, 261], [365, 25, 238, 117], 2, '#fde174', '#ffcd51'],
  ['Bandit', [187, 334, 205, 28, 41], [210, 246, 302, 318], [166, 132, 158, 176, 222, 174, 256], [335, 28, 237, 108], 1, '#d9aafc', '#45394d'],
  ['Euca', [182, 330, 198, 27, 41], [210, 243, 302, 315], [189, 132, 148, 171, 209, 145, 249], [331, 34, 228, 109], 3, '#a7fbd3', '#aef5d6'],
  ['Bao', [188, 327, 194, 29, 43], [210, 238, 302, 311], [170, 128, 134, 178, 202, 171, 251], [338, 32, 234, 107], 2, '#89d6fe', '#37324d'],
  ['Floss', [187, 334, 209, 27, 40], [210, 238, 302, 311], [174, 139, 138, 165, 219, 153, 269], [346, 27, 234, 112], 2, '#daa8fb', '#ffeef1'],
  ['Tora', [184, 329, 201, 28, 42], [210, 234, 302, 307], [178, 131, 169, 174, 216, 166, 259], [341, 16, 220, 110], 2, '#fcb1a4', '#fba729'],
  ['Frost', [182, 333, 227, 28, 42], [210, 246, 302, 318], [175, 150, 150, 169, 230, 170, 267], [337, 12, 230, 119], 4, '#86e2fc', '#fdf0f5'],
  ['Tide', [186, 327, 198, 27, 41], [210, 231, 302, 303], [144, 133, 128, 151, 214, 149, 256], [319, 32, 224, 101], 5, '#8cfbe6', '#36dfdf'],
  ['Opal', [189, 326, 200, 26, 40], [210, 231, 302, 304], [158, 128, 135, 157, 205, 151, 253], [320, 28, 234, 104], 1, '#fda8d7', '#f7f5f6'],
  ['Hex', [188, 326, 201, 27, 40], [210, 235, 302, 307], [158, 132, 141, 151, 211, 170, 242], [322, 27, 229, 104], 1, '#d08ffb', '#b36ced'],
  ['Jelly', [181, 332, 191, 29, 44], [210, 231, 302, 303], [145, 122, 145, 169, 210, 166, 244], [325, 23, 250, 110], 5, '#fef76a', '#bcfa46'],
  ['Yuki', [187, 328, 192, 28, 42], [210, 231, 302, 304], [168, 127, 141, 161, 205, 152, 239], [333, 33, 250, 118], 4, '#77d0fd', '#f2f3f7'],
  ['Morel', [188, 327, 198, 26, 40], [210, 231, 302, 304], [232, 135, 143, 157, 214, 152, 266], [337, 32, 246, 111], 6, '#ffad9d', '#ffefe2'],
  ['Sol', [186, 328, 196, 27, 40], [210, 231, 302, 303], [148, 129, 131, 153, 209, 137, 239], [324, 31, 235, 107], 3, '#cd8efa', '#fff86d'],
  ['Rune', [188, 325, 203, 27, 41], [210, 231, 302, 303], [199, 128, 137, 154, 222, 140, 256], [332, 25, 239, 107], 1, '#a6fcc8', '#8586ec'],
  ['Grove', [188, 326, 197, 26, 40], [210, 231, 302, 304], [167, 129, 125, 151, 211, 123, 241], [338, 46, 241, 100], 6, '#7cfaf4', '#fee9d2'],
  ['Coral', [180, 335, 201, 26, 42], [210, 246, 302, 318], [172, 134, 147, 163, 215, 153, 258], [341, 28, 239, 106], 2, '#fea0d9', '#fcc4e5'],
  ['Reef', [177, 338, 199, 27, 43], [210, 250, 302, 322], [174, 129, 154, 201, 240, 193, 282], [352, 23, 245, 110], 4, '#91d0fd', '#3d93f6'],
  ['Inky', [182, 335, 211, 26, 42], [218, 255, 294, 314], [208, 141, 169, 171, 224, 153, 260], [345, 28, 208, 102], 1, '#d39ffc', '#c785f6'],
  ['Mist', [177, 336, 207, 26, 39], [210, 234, 302, 307], [191, 140, 166, 177, 221, 171, 258], [347, 27, 250, 117], 4, '#a7fbc8', '#f2f0fc'],
  ['Moss', [170, 342, 189, 26, 41], [210, 227, 302, 300], [199, 122, 174, 173, 204, 154, 234], [339, 30, 246, 118], 6, '#fde471', '#f5f7b4'],
  ['Claw', [181, 335, 214, 25, 39], [210, 246, 302, 318], [163, 146, 163, 176, 222, 164, 245], [352, 26, 240, 121], 4, '#fd99a6', '#fdaeb9'],
  ['Tang', [174, 339, 190, 26, 41], [210, 242, 302, 315], [159, 121, 153, 175, 211, 150, 251], [350, 24, 241, 113], 3, '#fdbd78', '#fd8f15'],
  ['Aura', [181, 331, 172, 25, 39], [210, 220, 302, 292], [192, 110, 161, 182, 188, 180, 222], [306, 30, 228, 98], 1, '#89edf9', '#d7affc'],
  ['Pearl', [176, 344, 200, 26, 40], [210, 246, 302, 318], [176, 133, 144, 190, 218, 182, 260], [345, 25, 226, 106], 4, '#ec9bf8', '#5e98df'],
  ['Jet', [190, 322, 211, 25, 39], [218, 235, 294, 296], [173, 141, 131, 164, 221, 159, 270], [327, 21, 236, 102], 2, '#fd8ea6', '#f5ebf3'],
  ['Pixel', [180, 325, 197, 26, 41], [218, 212, 293, 280], [185, 128, 141, 188, 211, 173, 278], [331, 6, 242, 107], 5, '#feeaa3', '#22294f'],
  ['Bolt', [185, 331, 208, 25, 40], [210, 224, 302, 296], [191, 137, 131, 160, 225, 157, 271], [327, 12, 229, 100], 3, '#fde669', '#faeff7'],
  ['Orbit', [183, 332, 190, 30, 49], [218, 236, 294, 296], [158, 120, 123, 162, 203, 158, 256], [317, 35, 238, 103], 6, '#a9faac', '#c8f57b'],
  ['Vesper', [183, 331, 189, 27, 42], [225, 222, 287, 278], [168, 121, 147, 187, 212, 182, 265], [331, 22, 244, 112], 1, '#d8a2fd', '#49219e'],
  ['Glacier', [185, 333, 190, 26, 41], [218, 228, 294, 289], [163, 121, 135, 152, 207, 133, 240], [311, 27, 246, 105], 4, '#83e3fe', '#f3ebf7'],
  ['Bit', [191, 328, 179, 26, 40], [229, 192, 282, 240], [173, 116, 125, 179, 207, 161, 268], [357, 9, 241, 109], 5, '#a8fce2', '#8ff2a3'],
  ['Flare', [189, 323, 195, 24, 39], [210, 220, 302, 292], [166, 125, 126, 152, 207, 143, 249], [318, 28, 225, 103], 3, '#ffc081', '#f8ebf4'],
  ['Echo', [194, 323, 215, 24, 37], [218, 243, 294, 303], [151, 146, 118, 157, 221, 151, 262], [327, 25, 236, 103], 2, '#fda9e0', '#f6ecf4'],
  ['Matcha', [183, 329, 226, 27, 40], [220, 245, 291, 300], [185, 166, 157, 167, 234, 143, 269], [351, 12, 229, 92], 6, '#a2fab8', '#c9e352'],
  ['Ruby', [180, 333, 210, 28, 42], [210, 250, 302, 322], [178, 146, 176, 179, 223, 168, 261], [350, 24, 236, 103], 2, '#fe97b3', '#fb4860'],
  ['Custard', [180, 333, 204, 27, 39], [210, 239, 302, 311], [157, 139, 168, 176, 229, 175, 276], [340, 13, 244, 122], 3, '#fce289', '#fde58d'],
  ['Sunny', [180, 333, 212, 27, 41], [210, 250, 302, 323], [166, 142, 149, 162, 226, 167, 265], [350, 22, 248, 113], 3, '#c8fb93', '#fabe26'],
  ['Grape', [178, 334, 205, 28, 42], [210, 239, 302, 311], [165, 137, 139, 175, 229, 159, 269], [334, 26, 249, 107], 1, '#d294fb', '#9340d3'],
  ['Sundae', [182, 330, 211, 26, 40], [218, 235, 294, 296], [159, 143, 158, 169, 223, 156, 251], [336, 25, 244, 112], 2, '#feb993', '#feefd9'],
  ['Rex', [177, 338, 174, 29, 44], [210, 243, 302, 315], [162, 106, 146, 172, 203, 171, 243], [347, 26, 240, 108], 6, '#9ffcc6', '#79de78'],
  ['Buzz', [180, 333, 187, 28, 42], [210, 220, 302, 292], [157, 122, 131, 171, 212, 164, 257], [340, 25, 222, 101], 3, '#fcdf6c', '#fed339'],
  ['Dusk', [182, 332, 202, 28, 43], [210, 243, 301, 314], [158, 138, 129, 166, 220, 165, 266], [341, 27, 226, 107], 1, '#fca79b', '#4d4070'],
  ['Clover', [181, 334, 163, 29, 43], [210, 216, 302, 288], [151, 102, 152, 165, 145, 162, 158], [316, 26, 247, 111], 4, '#99dcfc', '#fdf0e9'],
  ['Biscuit', [174, 339, 161, 27, 41], [210, 220, 302, 292], [206, 104, 168, 165, 190, 162, 233], [329, 19, 243, 119], 6, '#fea6d6', '#e39765'],
  ['Cheddar', [182, 333, 179, 28, 42], [210, 227, 302, 300], [152, 113, 146, 172, 188, 187, 191], [325, 32, 240, 104], 2, '#9fc6fb', '#ddcce2'],
  ['Rusty', [182, 330, 191, 27, 40], [210, 231, 302, 304], [182, 124, 169, 181, 219, 178, 246], [324, 20, 249, 115], 3, '#febc85', '#ffddad'],
  ['Mochi', [181, 331, 184, 28, 42], [210, 231, 302, 304], [165, 117, 153, 176, 206, 168, 249], [322, 18, 243, 113], 1, '#d9acfb', '#fdfbfc'],
];

export const characters = fits.map((row, id) => {
  const [name, [left, right, y, rx, ry], mouth,
    [hat, seat, temple, ear, earY, stud, studY], [chin, rise, hem, neck], sleeve, bg, lid] = row;
  return {
    id, name, left, right, y, rx, ry, mouth, hat, seat, temple, ear, earY, stud, studY,
    chin, rise, hem, neck, sleeve, bg, lid,
    group: [4, 13, 22, 31, 40, 46, 54].findIndex(end => id < end),
    digital: [3, 32, 35, 37].includes(id),
  };
});

// Slot order and item numbers are persisted in the portrait. Zero removes a
// layer. The low nibble selects a design, the high nibble a colorway.
export const catalogue = [
  ['Royale', 'Bonbon', 'Sketch', 'Snowcap', 'Arcade', 'Sprout', 'Moonspell', 'Sakura'],
  ['Varsity', 'Sailor', 'Zip', 'Stardust', 'Mecha', 'Cable knit', 'Gala', 'Rugby'],
  ['Orbit', 'Scholar', 'Stargazer', 'Sweetheart', 'Cat eye', 'Aviator', 'Monocle', 'Visor'],
  ['Bass', 'Cloud', 'Hoops', 'Feathers', 'Starlight', 'Prism', 'Cherries', 'Voltage'],
  ['Wish', 'Locket', 'Sapphire', 'Pearls', 'Bandana', 'Bow tie', 'Bell', 'Bolt'],
];
export const defaultColors = [
  [3,2,4,2,5,6,1,2], [2,4,1,1,4,2,5,6], [3,1,3,2,1,4,3,5],
  [1,2,3,5,3,4,2,3], [3,2,4,1,2,2,3,5],
];
export const blankOutfit = id => ({id, gear:[0,0,0,0,0]});
export function validOutfit(value) {
  return Number.isInteger(value?.id) && value.id>=0 && value.id<characters.length &&
    (value.bg===undefined || (typeof value.bg==='string' && /^#[0-9a-f]{6}$/.test(value.bg))) &&
    Array.isArray(value.gear) && value.gear.length===catalogue.length &&
    catalogue.every((items,i)=>{
      const v=value.gear[i];
      return Number.isInteger(v) && (v===0 || (v>0 && v<112 && (v&15)>0 && (v&15)<=items.length));
    });
}
export function frameURL(id,pose=0) {
  if (!Number.isInteger(id) || !characters[id] || !Number.isInteger(pose) || pose<0 || pose>4)
    throw new RangeError('Unknown character frame');
  return new URL('../assets/characters/'+characters[id].name+'/'+pose+'.webp',import.meta.url).href;
}
export function recolor(slot,gear) {
  return (gear>>4) || defaultColors[slot][(gear&15)-1];
}

// A normal still WebP is the entire signed avatar, including for older peers.
// Its final optional RIFF chunk records the exact outfit. This avoids a second
// profile field drifting out of sync on upload, profile reset, or transfer.
// TCAV | payload size | version | character | 5 items | reserved
const prefix='data:image/webp;base64,';
export const avatarLimit=48000;
const tag='TCAV\x08\0\0\0\x01';
const colorTag='TCAV\x0c\0\0\0\x02';
const uint32=(s,i)=>(s.charCodeAt(i)|(s.charCodeAt(i+1)<<8)|(s.charCodeAt(i+2)<<16)|
  (s.charCodeAt(i+3)<<24))>>>0;
// Accept a tag only as its own chunk after a still image. A random sequence
// inside an uploaded WebP, a second tag, or a truncated chunk isn't an outfit.
function webp(s, tail) {
  if (s.length<30+tail || s.length%2 || !s.startsWith('RIFF') || s.slice(8,12)!=='WEBP' ||
      uint32(s,4)!==s.length-8) return false;
  let image=false, i=12;
  const end=s.length-tail;
  while(i<end) {
    if(i+8>end) return false;
    const type=s.slice(i,i+4), n=uint32(s,i+4);
    if (type==='TCAV' || type==='ANIM' || type==='ANMF') return false;
    if (type==='VP8 ' || type==='VP8L') {
      if(image || n<5) return false;
      image=true;
    }
    i+=8+n+(n&1);
  }
  return image && i===end;
}
export function tagPortrait(url,outfit) {
  if (!validOutfit(outfit) || typeof url!=='string' || !url.startsWith(prefix) || url.length>avatarLimit) return '';
  let src;
  try { src=atob(url.slice(prefix.length)); } catch { return ''; }
  if (!webp(src,0)) return '';
  const extra=outfit.bg ? String.fromCharCode(...outfit.bg.slice(1).match(/../g).map(x=>parseInt(x,16)),0) : '';
  const size=src.length+8+extra.length;
  const result=prefix+btoa('RIFF'+String.fromCharCode(size&255,size>>8,0,0)+src.slice(8)+(extra?colorTag:tag)+
    String.fromCharCode(outfit.id,...outfit.gear,0)+extra);
  return result.length<=avatarLimit ? result : '';
}

export function outfitFromAvatar(url) {
  if (typeof url!=='string' || url.length>avatarLimit || !url.startsWith(prefix)) return null;
  try {
    const bytes=atob(url.slice(prefix.length));
    const custom=bytes.slice(-20,-11)===colorTag;
    const tail=custom?20:16;
    if ((!custom && bytes.slice(-16,-7)!==tag) || bytes.at(-1)!=='\0' || !webp(bytes,tail)) return null;
    const payload=bytes.slice(9-tail);
    if (payload[6]!=='\0') return null;
    const [id,...gear]=Array.from(payload.slice(0,6),v=>v.charCodeAt(0));
    const outfit={id,gear};
    if (custom) outfit.bg='#'+Array.from(payload.slice(7,10),v=>v.charCodeAt(0).toString(16).padStart(2,'0')).join('');
    return validOutfit(outfit) ? outfit : null;
  } catch { return null; }
}
