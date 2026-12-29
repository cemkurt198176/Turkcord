import { t } from './i18n.js';
import { getPreferences } from './settings-store.js';

const builtinNames = new Set(['orbit', 'bloom', 'wave']);
const builtins = new Map();
export function builtinGifUrl(name) {
  return builtinNames.has(name) ? new URL('./assets/social-' + name + '.gif', import.meta.url).href : null;
}

async function firstFrame(blob) {
  // ImageBitmap decodes the default image of an animated source.
  const frame = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 768 / Math.max(frame.width, frame.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(frame.width * scale));
    canvas.height = Math.max(1, Math.round(frame.height * scale));
    canvas.getContext('2d').drawImage(frame, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally {
    frame.close();
  }
}

export function mountGifPlayback(signal) {
  const players = new Map();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let focused = document.hasFocus();
  function canPlay() {
    return (
      focused &&
      !document.hidden &&
      !reduced.matches &&
      document.documentElement.dataset.reducedMotion !== 'true' &&
      getPreferences().autoplayGifs !== false
    );
  }
  function updateImage(img, media, play) {
    const src = play ? media.source : media.still;
    img.dataset.gifState = play ? 'playing' : src ? 'still' : 'loading';
    if (src) {
      if (img.getAttribute('src') !== src) img.src = src;
    } else img.removeAttribute('src');
  }
  function update() {
    const play = canPlay();
    for (const [img, media] of players) {
      if (!img.isConnected) players.delete(img);
      else updateImage(img, media, play);
    }
  }
  function bind(img, source, poster) {
    const media = { source, still: null };
    players.set(img, media);
    updateImage(img, media, canPlay());
    poster
      .then((still) => {
        if (signal.aborted || !img.isConnected || players.get(img) !== media) return;
        media.still = still;
        updateImage(img, media, canPlay());
      })
      .catch(() => {
        if (!signal.aborted && img.isConnected && !canPlay()) img.dataset.gifState = 'unavailable';
      });
  }
  function bindBuiltins(root) {
    update();
    for (const img of root.querySelectorAll('img[data-builtin-gif]')) {
      const name = img.dataset.builtinGif;
      if (!builtinNames.has(name) || players.has(img)) continue;
      const source = builtinGifUrl(name);
      if (!builtins.has(name)) {
        builtins.set(
          name,
          fetch(source)
            .then((response) => {
              if (!response.ok) throw Error(t('GIF açılamadı.'));
              return response.blob();
            })
            .then(firstFrame)
        );
      }
      bind(img, source, builtins.get(name));
    }
  }
  // Attachments arrive as already-authorized local bytes. Only the three bundled
  // asset names above can initiate a fetch from this component.
  function bindAttachment(img, source, blob) {
    bind(img, source, firstFrame(blob));
  }
  window.addEventListener(
    'focus',
    () => {
      focused = true;
      update();
    },
    { signal }
  );
  window.addEventListener(
    'blur',
    () => {
      focused = false;
      update();
    },
    { signal }
  );
  window.addEventListener('settings-change', update, { signal });
  document.addEventListener('visibilitychange', update, { signal });
  reduced.addEventListener('change', update, { signal });
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduced-motion'] });
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect();
      players.clear();
    },
    { once: true }
  );
  return { bindBuiltins, bindAttachment };
}
