import { msg, t } from './i18n.js';
import { el, glyph } from './ui.js';
import { blankOutfit, catalogue, characters, frameURL, outfitFromAvatar, recolor } from './characters/catalogue.mjs';
import { CharacterMotion, FRAME_MS } from './characters/motion.mjs';
import { colors } from './characters/ink.mjs';
import { portrait, paintSwatch, staticAvatar } from './characters/portrait.mjs';
import { PORTRAIT_SIZE } from './characters/detail.mjs';

function button(cls, label, run, icon) {
  const b = el('button', cls, label);
  b.type = 'button';
  if (icon) b.prepend(glyph(icon, 17));
  b.onclick = run;
  return b;
}
function pictogram(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const d = document.createElementNS(svg.namespaceURI, 'path');
  d.setAttribute('d', path);
  svg.append(d);
  return svg;
}
function radioGroup(cls, name) {
  const box = el('div', cls);
  box.setAttribute('role', 'radiogroup');
  box.setAttribute('aria-label', name);
  box.onkeydown = (e) => {
    const entries = [...box.children].filter(x => !x.hidden && !x.disabled && x.matches('button'));
    const i = entries.indexOf(e.target);
    if (i < 0) return;
    const cols = entries.filter(x => x.offsetTop === entries[0].offsetTop).length;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols, Home: -i, End: entries.length - i - 1 };
    if (!Object.hasOwn(step, e.key)) return;
    e.preventDefault();
    const next = entries[(i + step[e.key] + entries.length) % entries.length];
    next.click();
    next.focus();
  };
  return box;
}
function markSelection(group, index) {
  let focusable = false;
  const buttons = [...group.children].filter(x => x.matches('button'));
  buttons.forEach((b, i) => {
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(i === index));
    b.tabIndex = i === index && !b.hidden ? 0 : -1;
    if (b.tabIndex === 0) focusable = true;
  });
  if (!focusable) {
    const first = buttons.find(x => !x.hidden);
    if (first) first.tabIndex = 0;
  }
}
function tile(label, image, run) {
  const b = button('char-tile', '', run);
  b.append(image, el('span', 'char-caption', label), glyph('check', 13));
  return b;
}

function previewPane(pane, error, card) {
  const title = el('strong', 'char-name');
  title.setAttribute('aria-live', 'polite');
  const canvas = el('canvas', 'char-portrait');
  canvas.width = canvas.height = PORTRAIT_SIZE;
  const frameBox = el('div', 'char-frame');
  // Enlarge the live canvas in place, keeping both the outfit and the
  // current mouth / gesture preview active while inspecting its details.
  const zoom = button('char-zoom', '', () => {
    const enlarged = card.classList.toggle('char-enlarged');
    zoom.setAttribute('aria-expanded', String(enlarged));
    zoom.title = enlarged ? t('Tam ekrandan çık') : t('Tam ekran');
    zoom.setAttribute('aria-label', zoom.title);
    zoom.focus({ preventScroll: true });
  });
  zoom.title = t('Tam ekran');
  zoom.setAttribute('aria-label', zoom.title);
  zoom.setAttribute('aria-expanded', 'false');
  const indicator = el('span', 'char-zoom-icon');
  indicator.append(glyph('maximize', 16));
  zoom.append(canvas, indicator);
  frameBox.append(zoom);
  const demo = el('div', 'char-demo');
  const motion = new CharacterMotion(performance.now());
  motion.nextIdle = Infinity;
  let talking = false, model, timer;
  const talk = button('st-btn char-talk', t('Konuşma'), () => {
    talking = !talking;
    tick();
  }, 'audio-lines');
  const idle = button('st-btn char-idle', t('Hareket'), () => {
    talking = false;
    motion.startIdle(performance.now(), true);
    tick();
  }, 'smile');
  talk.setAttribute('aria-pressed', 'false');
  demo.append(talk, idle);
  pane.append(frameBox, title, demo, el('p', 'char-note', t('Sen konuşurken karakterin de konuşur. Sessizken 20 saniyede bir rastgele bir hareket yapar.')));
  function tick() {
    clearTimeout(timer);
    if (!pane.isConnected || !model) return;
    const now = performance.now();
    const frame = motion.sample(now, talking, .11 + .09 * Math.sin(now / 420));
    if (talking) model.prepareSpeech().catch(() => { error.textContent = t('Karakter yüklenemedi.'); });
    model.draw(canvas, frame.pose, frame.idle);
    talk.setAttribute('aria-pressed', String(talking));
    idle.classList.toggle('char-playing', Boolean(frame.idle));
    canvas.classList.toggle('char-speaking', talking);
    if (frame.running) timer = setTimeout(tick, FRAME_MS);
  }
  return (outfit) => {
    const next = portrait(outfit);
    model = next;
    title.textContent = next.fit.name;
    canvas.setAttribute('aria-label', next.fit.name);
    canvas.style.background = next.fit.bg;
    next.ready.then(() => {
      if (model === next) tick();
    }).catch(() => {
      if (model === next) error.textContent = t('Karakter yüklenemedi.');
    });
  };
}

function rosterPane(panel, outfit, refresh) {
  const filter = el('div', 'char-filter');
  const searchBox = el('div', 'char-search');
  const search = el('input', 'st-field');
  search.type = 'search';
  search.placeholder = t('Karakter ara');
  search.setAttribute('aria-label', search.placeholder);
  search.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.isComposing) grid.querySelector('button:not([hidden])')?.click();
    }
  };
  searchBox.append(glyph('search', 16), search);
  const groups = el('select', 'st-select');
  groups.setAttribute('aria-label', t('Karakter grubu'));
  for (const name of [t('Tümü'), t('Orijinaller'), t('Doğa'), t('Fantastik'), t('Okyanus'), t('Teknoloji'), t('Lezzetler'), t('Arkadaşlar')])
    groups.append(el('option', '', name));
  filter.append(searchBox, groups);
  const grid = radioGroup('char-grid', t('Karakterler'));
  const empty = el('p', 'char-empty', t('Karakter bulunamadı.'));
  empty.setAttribute('role', 'status');
  empty.hidden = true;
  for (const c of characters) {
    const img = el('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = c.id < 15 ? 'sync' : 'async';
    img.src = frameURL(c.id);
    img.style.background = c.bg;
    const b = tile(c.name, img, () => {
      outfit.id = c.id;
      markSelection(grid, c.id);
      refresh();
    });
    b.dataset.character = c.name;
    grid.append(b);
  }
  const filterRoster = () => {
    const term = search.value.trim().toLowerCase();
    const group = groups.selectedIndex - 1;
    for (const c of characters) grid.children[c.id].hidden =
      (group >= 0 && c.group !== group) || !c.name.toLowerCase().includes(term);
    empty.hidden = Boolean(grid.querySelector('button:not([hidden])'));
    grid.scrollTop = 0;
    markSelection(grid, outfit.id);
  };
  groups.onchange = search.oninput = filterRoster;
  markSelection(grid, outfit.id);
  panel.append(filter, grid, empty);
  requestAnimationFrame(() => grid.children[outfit.id]?.scrollIntoView({ block: 'nearest' }));
}

const categoryIcons = [
  'M2 6l5 4 5-7 5 7 5-4-3 11H5Z M5 21h14',
  'M8 3 2 6l2 6 3-1v10h10V11l3 1 2-6-6-3C15 8 9 8 8 3Z',
  'M2 14a4 4 0 1 0 8 0 4 4 0 1 0-8 0m12 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0M10 14q2-2 4 0M2 14l2-9m18 9-2-9',
  'M3 15v-3a9 9 0 1 1 18 0v3M3 14q0-2 4-2v8q-4 0-4-2Zm18 0q0-2-4-2v8q4 0 4-2Z',
  'M3 3q0 9 9 11 9-2 9-11M12 14l4 4-4 4-4-4Z',
];
const wardrobeLabels = {
  'Royale': msg('Gardırop · Kraliyet tacı'),
  'Bonbon': msg('Gardırop · Bonbon'),
  'Sketch': msg('Gardırop · Ressam beresi'),
  'Snowcap': msg('Gardırop · Kar beresi'),
  'Arcade': msg('Gardırop · Atari'),
  'Sprout': msg('Gardırop · Filiz'),
  'Moonspell': msg('Gardırop · Ay büyüsü'),
  'Sakura': msg('Gardırop · Kiraz çiçeği'),
  'Varsity': msg('Gardırop · Kolej ceketi'),
  'Sailor': msg('Gardırop · Denizci'),
  'Zip': msg('Gardırop · Fermuarlı'),
  'Stardust': msg('Gardırop · Yıldız tozu'),
  'Mecha': msg('Gardırop · Meka'),
  'Cable knit': msg('Gardırop · Örgü kazak'),
  'Gala': msg('Gardırop · Gala'),
  'Rugby': msg('Gardırop · Ragbi'),
  'Orbit': msg('Gardırop · Yörünge'),
  'Scholar': msg('Gardırop · Bilgin'),
  'Stargazer': msg('Gardırop · Yıldız gözlemcisi'),
  'Sweetheart': msg('Gardırop · Kalp'),
  'Cat eye': msg('Gardırop · Kedi gözü'),
  'Aviator': msg('Gardırop · Pilot'),
  'Monocle': msg('Gardırop · Tek gözlük'),
  'Visor': msg('Gardırop · Vizör'),
  'Bass': msg('Gardırop · Bas'),
  'Cloud': msg('Gardırop · Bulut'),
  'Hoops': msg('Gardırop · Halka küpe'),
  'Feathers': msg('Gardırop · Tüyler'),
  'Starlight': msg('Gardırop · Yıldız ışığı'),
  'Prism': msg('Gardırop · Prizma'),
  'Cherries': msg('Gardırop · Kiraz'),
  'Voltage': msg('Gardırop · Voltaj'),
  'Wish': msg('Gardırop · Dilek'),
  'Locket': msg('Gardırop · Madalyon'),
  'Sapphire': msg('Gardırop · Safir'),
  'Pearls': msg('Gardırop · İnciler'),
  'Bandana': msg('Gardırop · Bandana'),
  'Bow tie': msg('Gardırop · Papyon'),
  'Bell': msg('Gardırop · Çan'),
  'Bolt': msg('Gardırop · Şimşek'),
};

function wardrobePane(panel, outfit, refresh) {
  let slot = 0;
  const labels = [t('Başlıklar'), t('Giysiler'), t('Gözlükler'), t('Kulak aksesuarları'), t('Kolyeler')];
  const tints = [t('Mor'), t('Pembe'), t('Altın'), t('Mavi'), t('Turkuaz'), t('Yeşil')];
  const types = radioGroup('char-categories', t('Gardırop'));
  const grid = radioGroup('char-grid char-items', labels[0]);
  const palette = el('div', 'char-palette');
  const swatches = radioGroup('char-swatches', t('Renk'));
  const clear = button('char-clear', t('Kıyafeti sıfırla'), () => {
    outfit.gear.fill(0);
    update();
  });
  labels.forEach((name, i) => {
    const b = button('char-category', '', () => {
      slot = i;
      fill();
    });
    b.append(pictogram(categoryIcons[i]), el('span', '', name));
    types.append(b);
  });
  tints.forEach((name, i) => {
    const b = button('char-color', '', () => {
      const style = outfit.gear[slot] & 15;
      if (!style) return;
      outfit.gear[slot] = style | ((i + 1) << 4);
      update();
    }, 'check');
    b.style.setProperty('--dye', colors[i+1][1]);
    b.title = name;
    b.setAttribute('aria-label', name);
    swatches.append(b);
  });
  function update() {
    const choice = outfit.gear[slot];
    const style = choice & 15;
    markSelection(types, slot);
    markSelection(grid, style);
    markSelection(swatches, choice ? recolor(slot, choice) - 1 : -1);
    for (const btn of swatches.children) btn.disabled = !choice;
    for (let n = 0; n < types.children.length; n++) types.children[n].classList.toggle('char-worn', !!outfit.gear[n]);
    for (let n = 1; n < grid.children.length; n++) {
      const image = grid.children[n].firstElementChild;
      const item = style === n ? choice : n;
      if (image.dataset.item !== String(item)) {
        paintSwatch(image, slot, item);
        image.dataset.item = item;
      }
    }
    clear.disabled = !outfit.gear.some(Boolean);
    refresh();
  }
  function fill() {
    grid.setAttribute('aria-label', labels[slot]);
    grid.replaceChildren();
    [t('Yok'), ...catalogue[slot].map(name => t(wardrobeLabels[name]))].forEach((name, i) => {
      const image = i ? el('canvas') : pictogram('M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0M6 6l12 12');
      if (i) {
        image.width = 320;
        image.height = 164;
      }
      const b = tile(name, image, () => {
        if ((outfit.gear[slot] & 15) === i) return;
        outfit.gear[slot] = i;
        update();
      });
      grid.append(b);
    });
    grid.scrollTop = 0;
    update();
  }
  palette.append(swatches, clear);
  panel.append(types, grid, palette);
  fill();
}

export function characterPicker({card, controls, error, submit, done}, avatar, save) {
  const outfit = outfitFromAvatar(avatar) || blankOutfit(0);
  card.classList.add('character-studio');
  const heading = card.querySelector('h2');
  const close = button('char-close', '', done, 'x');
  close.setAttribute('aria-label', t('Kapat'));
  heading.prepend(glyph('sparkles', 22));
  heading.append(close);
  const body = el('div', 'char-body');
  const preview = el('div', 'char-preview');
  const chooser = el('div', 'char-chooser');
  const tabs = el('div', 'char-tabs');
  tabs.setAttribute('role', 'tablist');
  const panels = [el('div', 'char-panel char-roster'), el('div', 'char-panel char-wardrobe')];
  const render = previewPane(preview, error, card);
  const palette=el('label','char-background');
  const color=el('input');
  color.type='color';
  color.setAttribute('aria-label',t('Arka plan rengi'));
  color.oninput=()=>{ outfit.bg=color.value; refresh(); };
  const reset=button('char-bg-reset','↺',()=>{delete outfit.bg; refresh();});
  reset.title=t('Orijinal renge dön');
  reset.setAttribute('aria-label',reset.title);
  palette.append(color,el('span','',color.getAttribute('aria-label')));
  const row=el('div','char-backdrop');
  row.append(palette,reset);
  preview.querySelector('.char-demo').after(row);
  let last = '';
  function refresh() {
    const key = [outfit.id, ...outfit.gear,outfit.bg].join('/');
    if (last === key) return;
    last = key;
    error.textContent = '';
    color.value=outfit.bg || characters[outfit.id].bg;
    render({ ...outfit, gear: [...outfit.gear] });
  }
  function select(index) {
    for (const [i, panel] of panels.entries()) {
      panel.hidden = i !== index;
      tabs.children[i].setAttribute('aria-selected', String(i === index));
      tabs.children[i].tabIndex = i === index ? 0 : -1;
    }
    if (index === 1 && !panels[1].childElementCount) wardrobePane(panels[1], outfit, refresh);
  }
  [t('Karakterler'), t('Gardırop')].forEach((label, i) => {
    const tab = button('char-tab', label, () => select(i), i ? 'palette' : 'smile');
    if (!i) tab.append(el('span', 'char-count', characters.length));
    tab.id = 'char-tab-' + i;
    panels[i].id = 'char-panel-' + i;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panels[i].id);
    panels[i].setAttribute('role', 'tabpanel');
    panels[i].setAttribute('aria-labelledby', tab.id);
    tab.onkeydown = e => {
      if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
      e.preventDefault();
      select(1-i);
      tabs.children[1-i].focus();
    };
    tabs.append(tab);
  });
  chooser.append(tabs, ...panels);
  body.append(preview, chooser);
  card.append(body);
  controls.firstElementChild.textContent = t('İptal');
  const back = button('char-back', t('Geri'), () => preview.querySelector('.char-zoom').click(), 'arrow-left');
  controls.prepend(back);
  rosterPane(panels[0], outfit, refresh);
  select(0);
  refresh();
  submit(t('Karakteri kullan'), async () => {
    body.inert = true;
    try {
      const value = await staticAvatar({ ...outfit, gear: [...outfit.gear] });
      if (card.isConnected) await save(value);
    } finally {
      body.inert = false;
    }
  });
}
