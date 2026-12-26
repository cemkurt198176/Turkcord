export const emblems = [
  ['Varsayılan', 'mark'],
  ['Varyant 1', 'variation1'],
  ['Varyant 2', 'variation2'],
  ['Varyant 3', 'variation3'],
];
const previous = { Aurora: 'Varyant 1', Kömür: 'Varyant 2', Günbatımı: 'Varyant 3' };
export function currentEmblem(label) {
  return emblems.find(([name]) => name === (previous[label] || label)) || emblems[0];
}
export function emblemImage(id = 'mark') {
  const img = document.createElement('img');
  const safe = emblems.find(([, value]) => id === value)?.[1] || 'mark';
  img.src = 'assets/brand/' + safe + '.svg';
  img.className = 'turkcord-emblem';
  img.alt = '';
  return img;
}
