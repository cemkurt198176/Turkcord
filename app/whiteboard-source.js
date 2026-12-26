import { watchCallLanguage } from './call-window-language.js';
import { t } from './i18n.js';
import { followWindowMotion } from './settings-store.js';
import { installButtonSounds } from './button-sounds.js';
import { setPreviewSource } from './share-preview.mjs';
import { registerDisplay, forgetDisplay, beginPrivateDisplay } from './display-publication.js';
const sources = new WeakMap();
export function toolsInCapture(track, win) {
  const view = sources.get(track)?.captureView;
  return view === 'display' || view === (win.name || 'main');
}
export function bindWhiteboardSource(track, token, captureView = null, displayId = null) {
  if (track && token) {
    setPreviewSource(track, captureView, displayId);
    if (captureView === 'display') registerDisplay(track);
    sources.set(track, { token, captureView });
    track.addEventListener('ended', () => forgetWhiteboardSource(track), { once: true });
  }
}
export function forgetWhiteboardSource(track) {
  const token = sources.get(track)?.token;
  if (token) {
    sources.delete(track);
    forgetDisplay(track);
    void window.desktop.sourceBoard('release', token).catch(() => {});
  }
}

function waitForDocument(child, isCurrent) {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const check = () => {
      if (!isCurrent() || child.closed || ++attempts > 120) {
        reject(new Error(t('Beyaz tahta penceresi açılamadı.')));
        return;
      }
      let root;
      try {
        root = child.document.getElementById('wb-source');
      } catch {
        /* Initial about:blank may still be navigating. */
      }
      if (root) {
        watchCallLanguage(root.ownerDocument);
        installButtonSounds(root.ownerDocument);
        followWindowMotion(root.ownerDocument);
        resolve(root);
        return;
      }
      setTimeout(check, 35);
    };
    check();
  });
}

export class DesktopWhiteboard {
  constructor() {
    this.current = null;
  }
  needsWindow() {
    const state = this.current;
    return !state || Boolean(state.canvas?.closed || state.tools?.closed || state.instance?.closed);
  }
  anchorTools(anchor) {
    const state = this.current;
    if (!state || !anchor) return;
    if (!state.started) {
      state.pendingAnchor = anchor;
      return;
    }
    state.floating = true;
    void window.desktop.sourceBoard('floating-tools', state.lease, anchor).catch(() => {});
  }
  presentTools() {
    const state = this.current;
    if (!state) return;
    if (state.started) state.layout(true);
    else state.pendingPresent = true;
  }
  moveTools(x, y, pointer) {
    const state = this.current;
    if (!state?.floating) return false;
    void window.desktop.sourceBoard('move-floating-tools', state.lease, { x, y, pointer }).catch(() => {});
    return true;
  }
  close() {
    const state = this.current;
    if (!state) return;
    this.current = null;
    state.clean?.();
    state.instance?.close();
    if (state.lease) void window.desktop.sourceBoard('close', state.lease).catch(() => {});
  }
  async open(track, mount) {
    this.close();
    const token = sources.get(track)?.token;
    if (!token || !window.desktop?.sourceBoard) return;
    const state = {};
    this.current = state;
    const current = () => this.current === state;
    try {
      const lease = await window.desktop.sourceBoard('prepare', token);
      if (!lease)
        throw Error(t('Paylaşılan kaynağın masaüstü konumu bulunamadı. Beyaz tahta arama içinde açık.'));
      if (!current()) {
        await window.desktop.sourceBoard('close', lease);
        return;
      }
      state.lease = lease;
      const url = new URL('./whiteboard-source.html', location.href).href;
      const canvas = window.open(url, 'turkcord-board-canvas', 'popup');
      const tools = window.open(url, 'turkcord-board-switch', 'popup');
      if (!canvas || !tools) throw Error(t('Masaüstü beyaz tahta penceresi açılamadı.'));
      state.canvas = canvas;
      state.tools = tools;
      const [root, switcher] = await Promise.all([
        waitForDocument(canvas, current),
        waitForDocument(tools, current),
      ]);
      if (!current()) return;
      const mode = (draw) => {
        if (!current()) return;
        root.classList.toggle('wb-source-draw', draw);
        void window.desktop.sourceBoard('mode', lease, draw).catch(() => {});
      };
      let signature = '',
        inkSignature = '';
      // Lay out against the entire source, but give only the occupied toolbar
      // rectangle a native window. A capture-excluded full-monitor window can
      // prevent applications underneath from presenting their updated frames.
      const sizeControls = () => {
        switcher.style.width = canvas.innerWidth + 'px';
        switcher.style.height = canvas.innerHeight + 'px';
      };
      const layout = (present = false) => {
        if (!current()) return;
        const host = switcher.getBoundingClientRect();
        const rects = [...switcher.querySelectorAll('.wb-toolbar,.wb-preset-panel:not([hidden])')]
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width && r.height)
          .map((r) => ({ x: r.x - host.x, y: r.y - host.y, width: r.width, height: r.height }));
        if (!host.width || !host.height) return;
        const shape = { width: host.width, height: host.height, rects },
          next = JSON.stringify(shape);
        if (next === signature && present !== true) return;
        signature = next;
        if (rects.length) {
          switcher.style.left = -Math.floor(Math.min(...rects.map((r) => r.x))) + 'px';
          switcher.style.top = -Math.floor(Math.min(...rects.map((r) => r.y))) + 'px';
        }
        void window.desktop
          .sourceBoard('controls', lease, present === true ? { ...shape, present: true } : shape)
          .catch(() => {});
      };
      const inkLayout = (rects) => {
        if (!current()) return;
        const shape = { width: canvas.innerWidth, height: canvas.innerHeight, rects },
          next = JSON.stringify(shape);
        if (next === inkSignature) return;
        inkSignature = next;
        void window.desktop.sourceBoard('ink', lease, shape).catch(() => {});
      };
      sizeControls();
      canvas.addEventListener('resize', sizeControls);
      const screenshot = async (ink, baked) => {
        const crop = await window.desktop.sourceBoard('tools-image', lease);
        if (!current() || (!crop?.hidden && !crop?.png?.length)) throw Error(t('Ekran görüntüsü alınamadı.'));
        const palette =
          crop.hidden || crop.inCapture
            ? null
            : await createImageBitmap(new Blob([crop.png], { type: 'image/png' }));
        let frame, video, timer;
        try {
          try {
            frame = await new ImageCapture(track).grabFrame();
          } catch {
            video = document.createElement('video');
            video.muted = true;
            video.srcObject = new MediaStream([track]);
            await Promise.race([
              video.play(),
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error(t('Paylaşım görüntüsü hazır değil.'))), 3500);
              }),
            ]);
            if (!video.videoWidth) throw Error(t('Paylaşım görüntüsü hazır değil.'));
          }
          const image = frame || video,
            out = document.createElement('canvas');
          out.width = frame?.width || video.videoWidth;
          out.height = frame?.height || video.videoHeight;
          const ctx = out.getContext('2d');
          ctx.drawImage(image, 0, 0, out.width, out.height);
          if (!baked) ctx.drawImage(ink, 0, 0, out.width, out.height);
          if (palette)
            ctx.drawImage(
              palette,
              crop.x * out.width,
              crop.y * out.height,
              crop.width * out.width,
              crop.height * out.height
            );
          const png = await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
          if (
            !current() ||
            !png ||
            !(await window.desktop.sourceBoard('copy-image', lease, new Uint8Array(await png.arrayBuffer())))
          )
            throw Error(t('Ekran görüntüsü kopyalanamadı.'));
        } finally {
          clearTimeout(timer);
          frame?.close();
          palette?.close();
          if (video) {
            video.pause();
            video.srcObject = null;
          }
        }
      };
      const instance = mount(root, mode, switcher, layout, screenshot, inkLayout);
      state.instance = instance;
      state.layout = layout;
      const observer = new tools.ResizeObserver(() => layout());
      for (const el of [switcher, instance.toolbar, instance.presetPanel]) observer.observe(el);
      state.clean = () => {
        observer.disconnect();
        canvas.removeEventListener('resize', sizeControls);
      };
      layout();
      if (!(await window.desktop.sourceBoard('start', lease)))
        throw Error(t('Paylaşılan pencereye beyaz tahta yerleştirilemedi.'));
      if (!current()) return;
      state.started = true;
      if (state.pendingAnchor) {
        this.anchorTools(state.pendingAnchor);
        state.pendingAnchor = null;
      }
      if (state.pendingPresent) {
        state.pendingPresent = false;
        state.layout(true);
      }
      if (sources.get(track)?.captureView === 'display') {
        const filtered = await beginPrivateDisplay(track, lease, current).catch(() => false);
        if (current() && filtered === false)
          window.dispatchEvent(
            new CustomEvent('whiteboard-source-error', {
              detail:
                t('Bu ekranda fırçalar gizlilik için Windows ekran görüntülerinden de gizlendi. Fırçaları dahil etmek için araç çubuğundaki Ekran görüntüsünü kopyala düğmesini kullan.'),
            })
          );
      }
    } catch (error) {
      if (current()) {
        this.close();
        window.dispatchEvent(new CustomEvent('whiteboard-source-error', { detail: error.message }));
      }
    }
  }
}
