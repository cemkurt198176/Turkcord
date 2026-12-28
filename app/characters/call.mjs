import { characters, outfitFromAvatar } from './catalogue.mjs';
import { tileResolution } from './detail.mjs';
import { CharacterMotion, FRAME_MS } from './motion.mjs';
import { portrait } from './portrait.mjs';

// A tile's container is stable across level updates. Decode a signed profile
// picture once when it changes, never on every audio meter sample.
const entries = new WeakMap();

export function characterFeed(parent, avatar, speaking, level) {
  let entry = entries.get(parent);
  if (!entry || entry.avatar !== avatar) {
    entry?.player?.dispose();
    const outfit = outfitFromAvatar(avatar);
    entry = { avatar, player: outfit ? player(parent.ownerDocument, avatar, outfit) : null };
    entries.set(parent, entry);
  }
  entry.player?.update(speaking, level);
  return entry.player?.node || null;
}

function player(doc, avatar, outfit) {
  const node = doc.createElement('span');
  const still = doc.createElement('img');
  const canvas = doc.createElement('canvas');
  const fit = characters[outfit.id];
  let model, targetSize = 0, disposed = false;
  const motion = new CharacterMotion(performance.now());
  node.className = 'call-character';
  node.dataset.character = fit.name;
  node.setAttribute('aria-hidden', 'true');
  node.style.setProperty('--character-color', outfit.bg || fit.bg);
  still.alt = '';
  still.src = avatar;
  node.append(still);
  let speaking = false, level = 0, timer = null, reduced = false;
  let speechRequested = false, speechReady = false;
  let dirty = true, last = null;
  const win = doc.defaultView;
  function stop() {
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
    dirty = true;
  }
  function tick() {
    stop();
    if (disposed || !model || !node.isConnected || doc.hidden || win.closed) return;
    dirty = false;
    if (speaking && !speechReady) {
      // Decode once on first speech. Keep the previous image until a complete
      // speech sequence is ready, including on the reduced-motion setting.
      if (!speechRequested) {
        speechRequested = true;
        const activeModel=model;
        activeModel.prepareSpeech().then(() => {
          if (model !== activeModel || disposed) return;
          speechReady = true;
          if (speaking) tick();
        }).catch(() => {});
      }
      if (last === 0) return;
    }
    const moving = speaking && speechReady;
    const frame = motion.sample(performance.now(), moving, level, reduced || !moving && speaking);
    if (frame.idle || frame.pose !== last) {
      if (model.draw(canvas, frame.pose, frame.idle)) {
        if (still.parentNode) still.replaceWith(canvas);
        last = frame.idle ? null : frame.pose;
        canvas.dataset.pose = String(frame.pose);
        canvas.dataset.motion = moving ? 'talk' : (frame.idle ? motion.move.kind : 'rest');
      }
    }
    if (frame.running) timer = win.setTimeout(tick, FRAME_MS);
  }
  // Keep the saved still (or the previous size) while changing layouts.
  // The gesture clock survives camera resizes and transitions to fullscreen.
  const observer = new win.ResizeObserver(([{contentRect}]) => {
    if (disposed || !contentRect.width || !contentRect.height) return;
    const size=tileResolution(contentRect.width,contentRect.height,win.devicePixelRatio);
    if (size===targetSize) return;
    targetSize=size;
    if (model?.size===size) return;
    const next=portrait(outfit,size);
    next.ready.then(() => {
      if (disposed || targetSize!==size) return;
      stop();
      model=next;
      speechRequested=speechReady=false;
      last=null;
      canvas.width=canvas.height=size;
      update(speaking,level);
    }).catch(() => {});
  });
  observer.observe(node);
  function update(active, value) {
    const minimize = doc.documentElement.dataset.reducedMotion === 'true';
    const changed = active !== speaking || minimize !== reduced;
    speaking = active;
    level = value;
    reduced = minimize;
    if (!model || disposed) return;
    if (doc.hidden) {
      if (!dirty) stop();
      return;
    }
    if (dirty || changed || (!speaking && !reduced && timer === null && performance.now() >= motion.nextIdle)) tick();
  }
  function dispose() {
    disposed=true;
    observer.disconnect();
    stop();
  }
  return { node, update, dispose };
}
