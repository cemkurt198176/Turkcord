import { t } from './i18n.js';
import { action, avatar, el, placeOverlay } from './ui.js';
import { activeAudioLevel, maintainPlayback } from './call-media.mjs';
import { decorateWhiteboard } from './whiteboard.js';
import { previewStreamFor } from './share-preview.mjs';
import { characterFeed } from './characters/call.mjs';

const waitingForShare = (item) => item.lane === 'screen' && !item.self && (!item.watching || !item.stream);
const portraits = new WeakMap();

// Keep the live camera unobstructed. When it is on, the animated portrait
// fits in the existing name tag instead of replacing the video.
function cameraBadge(label, item) {
  const badge = label.firstElementChild;
  const next = item.stream && item.lane === 'camera'
    ? characterFeed(label, item.user?.avatar, activeAudioLevel(item.speaking), item.speaking) : null;
  if (next === badge) return;
  badge?.remove();
  if (next) label.prepend(next);
}

function cameraLabel(label, item) {
  const text = item.name + (item.connected === false ? ' · ' + t('Bağlanıyor…') : '');
  if (label.textContent !== text) label.textContent = text;
  cameraBadge(label, item);
}

export function syncFeed(parent, item) {
  const doc = parent.ownerDocument,
    current = parent.firstElementChild;
  let next;
  if (waitingForShare(item)) {
    // The main grid already has a native button around its content. Detached
    // windows have a plain container and need a keyboard-accessible button.
    const loading = item.watching;
    const cls = loading ? 'stream-loading' : 'stream-watch';
    const standalone = !parent.matches('button');
    if (current?.classList.contains(cls)) return current;
    next = doc.createElement(standalone && !loading ? 'button' : 'span');
    next.className = cls;
    next.textContent = loading ? t('Bağlanıyor…') : t('Yayını izle');
    if (loading) next.setAttribute('role', 'status');
    else if (standalone) {
      next.type = 'button';
      next.setAttribute('aria-label', item.name + ' · ' + t('Yayını izle'));
      next.onclick = () => item.setWatching(true);
    }
  } else if (item.stream) {
    const video = current?.tagName === 'VIDEO' ? current : doc.createElement('video');
    if (video !== current) {
      video.playsInline = true;
      video.autoplay = true;
      video.muted = true;
    }
    const stream = previewStreamFor(video, item);
    if (video.srcObject !== stream) video.srcObject = stream;
    const transform = item.mirror ? 'scaleX(-1)' : '';
    if (video.style.transform !== transform) video.style.transform = transform;
    if (video === current) return video;
    next = video;
  } else {
    const user = item.user;
    if (item.lane === 'camera') {
      next = characterFeed(parent, user?.avatar, activeAudioLevel(item.speaking), item.speaking);
      if (next && next === current) return next;
    }
    if (!next) {
      const prev = portraits.get(current);
      if (prev && prev.name === item.name && prev.avatar === user?.avatar &&
        prev.icon === user?.icon && prev.color === user?.color) return current;
      next = avatar(user || { name: item.name, color: '#615257' }, 'call-avatar');
      portraits.set(next, { name: item.name, avatar: user?.avatar, icon: user?.icon, color: user?.color });
    }
  }
  if (current?.tagName === 'VIDEO') {
    current.pause();
    current.srcObject = null;
  }
  if (current) current.replaceWith(next);
  else parent.prepend(next);
  return next;
}

// Keep attached video elements playing across call status updates and layout moves.
function place(parent, node, before = null) {
  if (parent.moveBefore && parent.isConnected && node.isConnected) parent.moveBefore(node, before);
  else parent.insertBefore(node, before);
}
function arrange(parent, nodes, prune = true) {
  let at = parent.firstChild;
  for (const node of nodes) {
    if (node !== at) place(parent, node, at);
    at = node.nextSibling;
  }
  if (prune)
    while (at) {
      const next = at.nextSibling;
      at.remove();
      at = next;
    }
}

export function createCallViewer({ sources, visible = sources, redraw, menuControls, popout, report }) {
  let escapeHandled = false;
  let selected = null,
    hideStrip = false,
    menu = null,
    full = null,
    fullKey = null,
    clickTimer = null;
  let root = null,
    strip = null,
    actions = null,
    lastSuggestion = null;
  const tiles = new Map();
  let gridSize = 0;
  function updateMedia(restored = false) {
    if (!root?.isConnected && !full) return;
    const current = sources();
    for (const item of current) {
      const tile = tiles.get(item.key);
      if (tile?.isConnected) {
        tile.classList.toggle('speaking', activeAudioLevel(item.speaking));
        if (item.lane === 'camera') {
          if (!item.stream) syncFeed(tile.firstElementChild, item);
          cameraBadge(tile.children[1], item);
        }
        if (item.self && item.lane === 'screen') syncFeed(tile.firstElementChild, item);
        maintainPlayback(tile.querySelector('.feed-hit > video'), item.lane === 'camera', restored);
      }
      if (full && fullKey === item.key) {
        full.classList.toggle('speaking', activeAudioLevel(item.speaking));
        if (item.lane === 'camera') {
          if (!item.stream) syncFeed(full.querySelector('.expanded-feed'), item);
          cameraBadge(full.querySelector('.tile-label'), item);
        }
        if (item.self && item.lane === 'screen') syncFeed(full.querySelector('.expanded-feed'), item);
        maintainPlayback(full.querySelector('.expanded-feed > video'), item.lane === 'camera', restored);
      }
    }
  }
  function fitGrid() {
    if (!root?.classList.contains('multi-feed') || !root.clientHeight) return;
    const width = root.clientWidth,
      height = root.clientHeight;
    let columns = 1,
      best = 0;
    for (let n = 1; n <= gridSize; n++) {
      const rows = Math.ceil(gridSize / n);
      const usable = Math.min((width - 8 * (n - 1)) / n, (((height - 8 * (rows - 1)) / rows) * 16) / 9);
      if (usable > best) {
        best = usable;
        columns = n;
      }
    }
    root.style.setProperty('--feed-columns', String(columns));
  }
  const observer = new ResizeObserver(fitGrid);
  function refresh() {
    redraw();
  }
  function focus(key) {
    selected = key;
    refresh();
    document.querySelector('.call-spotlight .feed-hit')?.focus({ preventScroll: true });
  }
  function returnGrid() {
    const prior = selected;
    selected = null;
    refresh();
    for (const node of document.querySelectorAll('.call-grid [data-feed]')) {
      if (node.dataset.feed === prior) node.querySelector('.feed-hit')?.focus({ preventScroll: true });
    }
  }
  function closeMenu(restore = false) {
    if (!menu) return;
    const { node, anchor } = menu;
    menu = null;
    node.remove();
    if (restore && anchor?.isConnected) anchor.focus({ preventScroll: true });
  }
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (menu && !menu.node.contains(e.target)) closeMenu();
    },
    true
  );
  window.addEventListener('blur', () => {
    escapeHandled = false;
    closeMenu();
  });
  window.addEventListener('resize', () => closeMenu());
  window.addEventListener('focus', () => updateMedia(true));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) updateMedia(true);
  });
  function dismissFullscreen() {
    const host = full;
    full = null;
    fullKey = null;
    closeMenu();
    host?.remove();
    document.querySelector('.call-spotlight .feed-hit')?.focus({ preventScroll: true });
  }
  async function exitFullscreen() {
    if (!full) return;
    const host = full;
    try {
      if (document.fullscreenElement === host) await document.exitFullscreen();
    } finally {
      if (full === host) dismissFullscreen();
    }
  }
  document.addEventListener('fullscreenchange', () => {
    if (full && document.fullscreenElement !== full) dismissFullscreen();
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (menu) {
        escapeHandled = true;
        e.preventDefault();
        e.stopImmediatePropagation();
        closeMenu(true);
        return;
      }
      if (full) {
        escapeHandled = true;
        e.preventDefault();
        e.stopImmediatePropagation();
        void exitFullscreen();
        return;
      }
      if (
        selected &&
        document.querySelector('.call-spotlight') &&
        !document.querySelector('[aria-modal=true]')
      ) {
        e.preventDefault();
        returnGrid();
      }
    },
    true
  );
  // Windows can consume Escape keydown in native fullscreen and deliver only keyup.
  document.addEventListener(
    'keyup',
    (e) => {
      if (e.key !== 'Escape') return;
      if (escapeHandled) {
        escapeHandled = false;
        return;
      }
      if (!full || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (menu) closeMenu(true);
      else void exitFullscreen();
    },
    true
  );
  function openMenu(item, anchor, point) {
    closeMenu();
    const node = el('div', 'call-context');
    node.setAttribute('role', 'menu');
    node.setAttribute('aria-label', item.name);
    const makeCommand = (
      target,
      name,
      fn,
      { checked, disabled = false, danger = false, icon, external = false } = {}
    ) => {
      const b = el('button', danger ? 'call-menu-danger' : '');
      b.type = 'button';
      b.disabled = disabled;
      b.setAttribute('role', typeof checked === 'boolean' ? 'menuitemcheckbox' : 'menuitem');
      if (icon) {
        const marker = el('span', 'sg-icon');
        marker.setAttribute('aria-hidden', 'true');
        marker.style.setProperty('--icon', "url('icons/" + icon + ".svg')");
        marker.style.setProperty('--size', '18px');
        b.append(marker);
      }
      b.append(el('span', 'call-menu-text', name));
      if (typeof checked === 'boolean') {
        b.setAttribute('aria-checked', String(checked));
        const check = el('span', 'call-menu-check');
        check.setAttribute('aria-hidden', 'true');
        b.append(check);
      }
      b.onclick = async () => {
        if (b.disabled) return;
        closeMenu();
        try {
          if (external && full) await exitFullscreen();
          await fn();
        } catch (e) {
          report(e.message);
        }
      };
      target.append(b);
      return b;
    };
    const command = (name, fn, opts) => makeCommand(node, name, fn, opts);
    const separator = () => {
      if (node.lastElementChild && !node.lastElementChild.matches('.call-menu-separator')) {
        const hr = el('div', 'call-menu-separator');
        hr.setAttribute('role', 'separator');
        node.append(hr);
      }
    };
    let panel;
    function dismissSubmenu() {
      if (panel) {
        const button = panel.opener;
        button?.setAttribute('aria-expanded', 'false');
        panel.remove();
        panel = null;
      }
    }
    function submenu(name, entries) {
      const b = el('button', 'call-submenu-trigger');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.setAttribute('aria-haspopup', 'menu');
      b.setAttribute('aria-expanded', 'false');
      b.append(el('span', 'call-menu-text', name), el('span', 'call-menu-arrow'));
      function show(moveFocus = false) {
        if (panel?.opener === b) {
          if (moveFocus) panel.querySelector('button:not(:disabled)')?.focus();
          return;
        }
        dismissSubmenu();
        panel = el('div', 'call-context call-context-submenu');
        panel.opener = b;
        panel.setAttribute('role', 'menu');
        panel.setAttribute('aria-label', name);
        for (const [label, run, opts] of entries) makeCommand(panel, label, run, opts);
        node.append(panel);
        b.setAttribute('aria-expanded', 'true');
        const r = b.getBoundingClientRect(),
          size = panel.getBoundingClientRect();
        placeOverlay(
          panel,
          r.right + size.width + 6 <= innerWidth ? r.right + 3 : r.left - size.width - 3,
          r.top
        );
        if (moveFocus) panel.querySelector('button:not(:disabled)')?.focus();
      }
      b.onpointerenter = () => show();
      b.onclick = () => show(true);
      b.onkeydown = (e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          show(true);
        }
      };
      node.append(b);
    }
    node.addEventListener('pointerover', (e) => {
      const b = e.target.closest('button');
      if (b && b.parentNode === node && !b.matches('.call-submenu-trigger')) dismissSubmenu();
    });
    const views = () => {
      if (!full) {
        if (selected === item.key) command(t('Izgara görünümü'), returnGrid);
        else command(t('Odaklan'), () => focus(item.key));
        if (!waitingForShare(item)) command(t('Tam ekran'), () => void fullscreen(item));
        command(t('Kullanıcıyı Ayrı Pencereye Al'), () => popout(item.key), { icon: 'external-link' });
      } else {
        command(t('Tam ekrandan çık'), () => void exitFullscreen());
        command(t('Kullanıcıyı Ayrı Pencereye Al'), () => popout(item.key), {
          icon: 'external-link',
          external: true,
        });
      }
    };
    menuControls(item, node, command, { separator, submenu, views });
    (full || document.body).append(node);
    menu = { node, anchor };
    const r = anchor.getBoundingClientRect();
    placeOverlay(node, point?.x ?? r.right, point?.y ?? r.bottom);
    node.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    node.onkeydown = (e) => {
      if (e.key === 'ArrowLeft' && panel?.contains(e.target)) {
        e.preventDefault();
        const opener = panel.opener;
        dismissSubmenu();
        opener.focus();
        return;
      }
      if (e.target.type === 'range' || !['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(e.key))
        return;
      if (e.key === 'Tab') {
        closeMenu(true);
        return;
      }
      const group = panel?.contains(e.target) ? panel : node;
      const items = [...group.querySelectorAll('button:not(:disabled),input:not(:disabled)')].filter(
          (n) => group !== node || !panel?.contains(n)
        ),
        i = items.indexOf(e.target);
      if (!items.length) return;
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      e.preventDefault();
      items[next].focus();
    };
  }
  function tile(item, size) {
    let tileNode = tiles.get(item.key);
    if (!tileNode) {
      tileNode = el('article', 'call-tile');
      tileNode.dataset.feed = item.key;
      tiles.set(item.key, tileNode);
      tileNode.append(el('button', 'feed-hit'), el('span', 'tile-label'), el('div', 'feed-tools'));
    }
    tileNode.className = 'call-tile ' + size;
    tileNode.classList.toggle('speaking', activeAudioLevel(item.speaking));
    tileNode.dataset.callConnected = String(item.connected !== false);
    tileNode.dataset.callMuted = String(Boolean(item.muted));
    tileNode.dataset.callDeaf = String(Boolean(item.deaf));
    const [hit, label, tools] = tileNode.children;
    hit.type = 'button';
    const waiting = waitingForShare(item);
    const actionLabel = waiting
      ? item.watching
        ? t('Bağlanıyor…')
        : t('Yayını izle')
      : size === 'call-spotlight'
        ? t('Izgara görünümü')
        : t('Odaklan');
    hit.setAttribute('aria-label', item.name + ' · ' + actionLabel);
    if (waiting) hit.removeAttribute('aria-pressed');
    else hit.setAttribute('aria-pressed', String(size === 'call-spotlight'));
    if (waiting && item.watching) hit.setAttribute('aria-disabled', 'true');
    else hit.removeAttribute('aria-disabled');
    syncFeed(hit, item);
    cameraLabel(label, item);
    const activate = () => {
      if (waiting) {
        if (!item.watching) item.setWatching(true);
        return;
      }
      if (selected === item.key) returnGrid();
      else focus(item.key);
    };
    hit.onclick = (e) => {
      clearTimeout(clickTimer);
      if (e.detail === 0 || waiting) {
        activate();
        return;
      }
      if (e.detail > 1) return;
      clickTimer = setTimeout(() => {
        if (hit.isConnected) activate();
      }, 230);
    };
    hit.ondblclick = (e) => {
      e.preventDefault();
      clearTimeout(clickTimer);
      if (waiting) return;
      void fullscreen(item);
    };
    tileNode.oncontextmenu = (e) => {
      e.preventDefault();
      openMenu(item, hit, { x: e.clientX, y: e.clientY });
    };
    hit.onkeydown = (e) => {
      // Enter and Space activate the native button, including click feedback.
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        openMenu(item, hit);
      }
      if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void fullscreen(item);
      }
    };
    if (!tools.childElementCount) {
      const latest = () => sources().find((s) => s.key === tileNode.dataset.feed);
      tools.append(
        action(t('Tam ekran'), 'maximize', () => {
          const src = latest();
          if (src) void fullscreen(src);
        }),
        action(t('Görüntü seçenekleri'), 'ellipsis', (e) => {
          const src = latest();
          if (src) openMenu(src, e.currentTarget);
        })
      );
    }
    tools.firstElementChild.hidden = waiting;
    decorateWhiteboard(tileNode, item);
    return tileNode;
  }
  function syncFull() {
    if (!full) return;
    const item = sources().find((t) => t.key === fullKey);
    if (!item || waitingForShare(item)) {
      if (item) syncFeed(full.querySelector('.expanded-feed'), item);
      void exitFullscreen();
      return;
    }
    const feed = full.querySelector('.expanded-feed');
    syncFeed(feed, item);
    full.classList.toggle('speaking', activeAudioLevel(item.speaking));
    full.dataset.callConnected = String(item.connected !== false);
    cameraLabel(full.querySelector('.tile-label'), item);
    decorateWhiteboard(full, item);
  }
  async function fullscreen(item) {
    clearTimeout(clickTimer);
    closeMenu();
    if (waitingForShare(item)) {
      focus(item.key);
      return;
    }
    if (full) return;
    selected = item.key;
    refresh();
    fullKey = item.key;
    full = el('section', 'expanded-call');
    full.tabIndex = -1;
    full.setAttribute('aria-label', item.name + ' · ' + t('Tam ekran'));
    const host = full,
      feed = el('button', 'expanded-feed'),
      controls = el('div', 'expanded-tools'),
      label = el('span', 'tile-label');
    feed.type = 'button';
    feed.setAttribute('aria-label', item.name + ' · ' + t('Tam ekrandan çık'));
    const exit = action(t('Tam ekrandan çık'), 'maximize', () => void exitFullscreen());
    const options = action(t('Görüntü seçenekleri'), 'ellipsis', (e) =>
      openMenu(sources().find((s) => s.key === fullKey) || item, e.currentTarget)
    );
    feed.onclick = (e) => {
      clearTimeout(clickTimer);
      if (!e.detail) {
        void exitFullscreen();
        return;
      }
      if (e.detail === 1)
        clickTimer = setTimeout(() => {
          if (full === host) void exitFullscreen();
        }, 230);
    };
    feed.ondblclick = (e) => {
      clearTimeout(clickTimer);
      e.preventDefault();
      void exitFullscreen();
    };
    host.onkeydown = (e) => {
      if (e.key.toLowerCase() === 'f' && !menu) {
        e.preventDefault();
        void exitFullscreen();
      }
    };
    host.oncontextmenu = (e) => {
      e.preventDefault();
      openMenu(sources().find((s) => s.key === fullKey) || item, options, { x: e.clientX, y: e.clientY });
    };
    controls.append(options, exit);
    host.append(feed, label, controls);
    document.body.append(host);
    syncFull();
    try {
      await host.requestFullscreen();
      if (host.isConnected) exit.focus();
    } catch (error) {
      if (host === full) dismissFullscreen();
      report(t("Tam ekran açılamadı. {reason}", { reason: error.message }));
    }
  }
  function layout(stage, suggestion) {
    const items = visible(),
      primary = items.find((i) => i.key === selected);
    syncFull();
    if (!root) {
      root = el('div');
      observer.observe(root);
    }
    if (root.parentNode !== stage) place(stage, root, stage.firstChild);
    if (!primary) {
      selected = null;
      root.className =
        items.length > 2
          ? 'call-grid multi-feed'
          : items.length === 1 && sources().length !== 1
            ? 'call-grid single-feed'
            : 'call-grid';
      const nodes = items.map((i) => tile(i, 'grid-feed'));
      if (suggestion && items.length === 1 && sources().length === 1) {
        if (!lastSuggestion || suggestion.textContent !== lastSuggestion.textContent)
          lastSuggestion = suggestion;
        nodes.push(lastSuggestion);
      } else if (!items.length) {
        root.classList.add('single-feed');
        nodes.push(
          el(
            'p',
            'call-empty-view',
            t('Gösterilecek görüntü yok. Görüntü seçeneklerinden katılımcıları yeniden gösterebilirsin.')
          )
        );
      }
      arrange(root, nodes);
      gridSize = items.length;
      fitGrid();
    } else {
      root.className = 'call-focus';
      if (!actions) {
        actions = el('div', 'focus-actions');
        const grid = action(t('Izgara görünümü'), 'users', returnGrid);
        grid.append(el('span', '', t('Izgara görünümü')));
        actions.append(grid);
      }
      const others = items.filter((i) => i.key !== selected);
      if (others.length) {
        const show = hideStrip ? t('Üyeleri göster') : t('Üyeleri gizle');
        const button =
          actions.children[1] ||
          action(show, 'users', () => {
            hideStrip = !hideStrip;
            refresh();
          });
        button.title = show;
        button.setAttribute('aria-label', show);
        button.setAttribute('aria-pressed', String(!hideStrip));
        if (!button.parentNode) actions.append(button);
      } else actions.children[1]?.remove();
      const nodes = [actions, tile(primary, 'call-spotlight')];
      if (!hideStrip && others.length) {
        strip ||= el('div', 'call-thumbnails');
        nodes.push(strip);
        arrange(root, nodes, false);
        arrange(
          strip,
          others.map((i) => tile(i, 'thumbnail'))
        );
      }
      arrange(root, nodes);
    }
    for (const key of tiles.keys())
      if (!items.some((i) => i.key === key) || !tiles.get(key).isConnected) tiles.delete(key);
    if (menu && !menu.anchor.isConnected) closeMenu();
    return root;
  }
  return {
    layout,
    fullscreen,
    updateMedia,
    selected: () => selected,
    focus,
    menuFor(key, anchor, point) {
      const item = sources().find((source) => source.key === key);
      if (item) openMenu(item, anchor, point);
    },
    reset() {
      clearTimeout(clickTimer);
      selected = null;
      hideStrip = false;
      tiles.clear();
      observer.disconnect();
      actions = null;
      strip = null;
      root = null;
      lastSuggestion = null;
      closeMenu();
      if (full) void exitFullscreen();
    },
  };
}
