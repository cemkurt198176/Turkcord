import { t } from './i18n.js';
import { serverCan } from './server-policy.js';
import { getPreferences } from './settings-store.js';
import { ignoredPerson, messageTime } from './chat-interactions.js';
import { action, el, textButton } from './ui.js';
import { sticker } from './social-icons.js';
import { saveAttachment, loadAttachment, removeAttachment } from './social-service.mjs';
import { addAttachmentFiles, attachmentSizeLabel, AUTO_PREVIEW_BYTES } from './attachment-limits.mjs';
import {
  attachmentPreviewType,
  automaticAttachmentPreview,
  createAttachmentPreview,
  downloadAttachmentBlob,
} from './attachment-preview.js';
import { cachedAttachment } from './attachment-channel.js';
import { isImageAttachment, imagePolicy, imageRevealKey } from './incoming-images.js';
import { createAttachmentViewer } from './attachment-viewer.js';
import { builtinGifUrl } from './gif-playback.js';

export function createThreadPanel({
  serverId,
  threadId,
  service,
  getPerson,
  formatted,
  close,
  expand,
  ensureScope,
  fetchFile,
  gifs,
}) {
  const scope = 'server/' + serverId + '/' + threadId,
    cursors = [null],
    revealed = new Set();
  const mediaViewer = createAttachmentViewer();
  const element = el('aside', 'sh-thread-panel'),
    head = el('header'),
    title = el('strong'),
    list = el('section', 'sh-thread-log');
  const footer = el('form', 'sh-thread-composer'),
    body = el('textarea'),
    send = textButton(t('Gönder'), () => {}, 'primary');
  const chooser = el('input');
  chooser.type = 'file';
  chooser.multiple = true;
  chooser.hidden = true;
  const attach = action(t('Dosya Ekle'), 'plus', () => chooser.click()),
    pendingList = el('div', 'sh-pending-files');
  let pendingFiles = [],
    sending = false,
    sendStatus = '',
    disposed = false,
    drawId = 0;
  const images = new Set(),
    views = new Map(),
    explicit = new Map(),
    busy = new Set();
  const status = el('p', 'sh-thread-status'),
    previous = textButton(t('Daha önceki mesajlar'), () => page(-1)),
    next = textButton(t('Daha yeni mesajlar'), () => page(1));
  let firstMessage;
  element.setAttribute('aria-label', t('Konu'));
  list.setAttribute('role', 'log');
  list.setAttribute('aria-live', 'polite');
  const full = action(t('Tam Görünümde Aç'), 'maximize', expand),
    dismiss = action(t('Konuyu Kapat'), 'x', close);
  full.dataset.threadAction = 'full';
  dismiss.dataset.threadAction = 'close';
  head.append(title, full, dismiss);
  body.name = 'threadBody';
  body.rows = 2;
  body.setAttribute('aria-label', t('Konuya mesaj yaz'));
  send.type = 'submit';
  send.dataset.threadAction = 'send';
  status.setAttribute('role', 'status');
  footer.append(attach, chooser, body, send);
  element.append(head, list, pendingList, status, footer);

  function filePolicy(message, state) {
    const policy = imagePolicy(scope, message, state.relations[message.author], getPreferences());
    return policy === 'conceal' && images.has(imageRevealKey(scope, message)) ? 'show' : policy;
  }
  function availableMessage(id) {
    if (disposed) return;
    const state = service.read();
    if (!serverCan(state.serverInfo[serverId], 'me', 'view', threadId)) return;
    const message = service.message(scope, id);
    if (message && (message.author === 'me' || !ignoredPerson(getPerson(state, message.author), getPreferences()))) return message;
  }
  function attachmentFor(message, state, retained, generation, atEnd) {
    const att = message.attachment,
      identity = imageRevealKey(scope, message),
      box = el('div', 'sh-attachment');
    const policy = filePolicy(message, state),
      spec = attachmentPreviewType(att);
    if (policy === 'block') {
      box.textContent = t('Görsel içerik ayarlarınla engellendi.');
      return box;
    }
    if (policy === 'conceal') {
      box.append(
        textButton(t('Görseli göster'), () => {
          images.add(identity);
          refresh();
        })
      );
      return box;
    }
    const controls = el('div', 'sh-file-actions'),
      progress = el('p', 'sh-file-status');
    progress.setAttribute('role', 'status');
    const available = () => {
      const current = availableMessage(message.id);
      return !!current?.attachment && imageRevealKey(scope, current) === identity && filePolicy(current, service.read()) === 'show';
    };
    async function open(mode) {
      if (mode === 'view' && views.has(identity)) {
        views.get(identity).open();
        return;
      }
      if (busy.has(identity)) return;
      busy.add(identity);
      progress.textContent = att.remote ? t('Dosya indiriliyor…') : t('Dosya açılıyor…');
      for (const button of controls.children) button.disabled = true;
      try {
        const blob =
          explicit.get(identity) ||
          (att.remote
            ? await fetchFile(scope, message.id, att, (done, total) => {
                progress.textContent =
                  `${t('Dosya indiriliyor…')} ` + (total ? Math.round((done / total) * 100) : 100) + '%';
              })
            : await loadAttachment(att.key));
        if (!blob) throw Error(t('Ek dosyası bulunamadı.'));
        const current = service.message(scope, message.id),
          fresh = service.read();
        if (
          disposed ||
          !current?.attachment ||
          imageRevealKey(scope, current) !== identity ||
          filePolicy(current, fresh) !== 'show'
        )
          return;
        if (mode === 'view') mediaViewer.open(blob, att, available);
        else if (mode === 'preview') {
          explicit.clear();
          explicit.set(identity, blob);
          refresh();
        } else downloadAttachmentBlob(blob, att.name);
      } catch (error) {
        progress.textContent = error.message;
      } finally {
        busy.delete(identity);
        for (const button of controls.children) button.disabled = false;
      }
    }
    controls.append(
      textButton(att.name + ' · ' + attachmentSizeLabel(att.size), () => open(spec ? 'view' : 'download'), 'sh-download-file')
    );
    if (spec) controls.append(textButton(t('Dosyayı İndir'), () => open('download')));
    if (spec && getPreferences().embeds)
      controls.append(textButton(t('Ön izlemeyi yükle'), () => open('preview'), 'sh-thread-preview-button'));
    box.append(controls, progress);
    if (!spec || !getPreferences().embeds) return box;
    const existing = views.get(identity),
      requested = explicit.get(identity);
    if (existing && spec.kind !== 'image') {
      retained.add(identity);
      box.prepend(existing.element);
      controls.querySelector('.sh-thread-preview-button')?.remove();
      return box;
    }
    if (!requested && !automaticAttachmentPreview(att)) return box;
    const blob =
      requested || (att.remote ? cachedAttachment(scope, message.id, att) : loadAttachment(att.key));
    Promise.resolve(blob)
      .then((value) => {
        if (!value || disposed || generation !== drawId || (!requested && value.size > AUTO_PREVIEW_BYTES))
          return;
        const view = createAttachmentPreview(value, att, {
          gifs,
          onOpen: (original, inline) => mediaViewer.open(original, att, available, inline),
          onLoad: () => {
            if (atEnd) list.scrollTop = list.scrollHeight;
          },
        });
        if (view) {
          box.prepend(view.element);
          views.set(identity, view);
          controls.querySelector('.sh-thread-preview-button')?.remove();
        }
      })
      .catch(() => {
        progress.textContent = t('Ön izleme açılamadı.');
      });
    return box;
  }
  function renderPending(canSend) {
    pendingList.replaceChildren();
    pendingList.hidden = !canSend || !pendingFiles.length;
    for (let i = 0; i < pendingFiles.length; i++) {
      const row = pendingFiles[i],
        item = el('div', 'sh-pending-file');
      item.append(el('span', '', row.file.name + ' · ' + attachmentSizeLabel(row.file.size)));
      if (isImageAttachment(row.file)) {
        const label = el('label', '', t('Hassas görsel')),
          check = el('input');
        check.type = 'checkbox';
        check.checked = row.sensitive;
        check.disabled = sending;
        check.onchange = () => {
          row.sensitive = check.checked;
        };
        label.prepend(check);
        item.append(label);
      }
      const remove = action(t('Eki Kaldır'), 'x', () => {
        pendingFiles.splice(i, 1);
        renderPending(allowed());
      });
      remove.disabled = sending;
      item.append(remove);
      pendingList.append(item);
    }
  }
  function select(files) {
    if (sending || !allowed()) return;
    try {
      pendingFiles = addAttachmentFiles(pendingFiles, files);
      sendStatus = '';
    } catch (error) {
      sendStatus = error.message;
    }
    refresh();
  }
  chooser.onchange = () => {
    if (chooser.files.length) select(chooser.files);
    chooser.value = '';
  };
  element.addEventListener('dragover', (e) => {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = allowed() && !sending ? 'copy' : 'none';
    }
  });
  element.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      e.stopPropagation();
      select(e.dataTransfer.files);
    }
  });
  body.addEventListener('paste', (e) => {
    if (e.clipboardData?.files?.length) {
      e.preventDefault();
      e.stopPropagation();
      select(e.clipboardData.files);
    }
  });

  function page(direction) {
    if (direction < 0 && firstMessage) cursors.push({ at: firstMessage.at, id: firstMessage.id });
    if (direction > 0 && cursors.length > 1) cursors.pop();
    refresh();
    list.scrollTop = direction < 0 ? list.scrollHeight : 0;
  }
  function textFor(message, state, prefs) {
    const paragraph = el('p', 'sh-thread-text'),
      person = getPerson(state, message.author);
    if (message.author !== 'me' && ignoredPerson(person, prefs)) {
      paragraph.textContent = t('Yoksayılan mesaj');
      return paragraph;
    }
    const plain = message.text || (message.attachment ? t('Ek dosyası') : '');
    const always =
      prefs.spoilers === 'Her zaman' ||
      (prefs.spoilers === 'Yönettiğim sunucularda' &&
        serverCan(state.serverInfo[serverId], 'me', 'manageMessages', threadId));
    for (const [index, part] of plain.split(/(\|\|[\s\S]+?\|\|)/g).entries()) {
      const spoiler = index % 2 === 1,
        key = message.id + '/' + index;
      if (spoiler && !always && !revealed.has(key)) {
        const reveal = textButton(
          t('Spoiler'),
          () => {
            revealed.add(key);
            refresh();
          },
          'sh-spoiler'
        );
        paragraph.append(reveal);
      } else {
        const span = el('span');
        span.innerHTML = formatted(spoiler ? part.slice(2, -2) : part);
        paragraph.append(span);
      }
    }
    if (message.sticker) paragraph.insertAdjacentHTML('beforeend', sticker(message.sticker));
    if (builtinGifUrl(message.animation)) {
      const img = el('img', 'sh-inline-gif');
      img.dataset.builtinGif = message.animation;
      img.alt = t('Hareketli GIF');
      const button = action(t('Medyayı aç'), null, () => mediaViewer.openGif(message.animation,
        () => availableMessage(message.id)?.animation === message.animation), 'sh-media-thumbnail');
      button.append(img);
      paragraph.append(button);
    }
    return paragraph;
  }
  function refresh(state = service.read()) {
    mediaViewer.check();
    const room = state.serverInfo[serverId],
      thread = room?.channels.find((c) => c.id === threadId);
    if (thread?.type !== 'thread' || !serverCan(room, 'me', 'view', threadId)) return false;
    const canSend = serverCan(room, 'me', 'send', threadId),
      prefs = getPreferences();
    const oldTop = list.scrollTop,
      atEnd = list.scrollHeight - list.clientHeight - oldTop < 40,
      generation = ++drawId,
      retained = new Set();
    const records = service.page(scope, cursors.at(-1)),
      fragment = document.createDocumentFragment();
    if (records.hasEarlier) fragment.append(previous);
    firstMessage = records.rows[0];
    for (const m of records.rows) {
      const row = el('article'),
        label = el('div', 'sh-thread-byline'),
        person = getPerson(state, m.author);
      label.append(el('strong', '', person.name), el('time', '', messageTime(m.at, prefs.timeFormat)));
      row.dataset.threadMessage = m.id;
      row.append(label, textFor(m, state, prefs));
      fragment.append(row);
      if (m.attachment && (m.author === 'me' || !ignoredPerson(person, prefs)))
        row.append(attachmentFor(m, state, retained, generation, atEnd));
    }
    if (!records.rows.length) fragment.append(el('p', 'sh-thread-empty', t('Bu konuda henüz mesaj yok.')));
    if (cursors.length > 1) fragment.append(next);
    list.replaceChildren(fragment);
    gifs?.bindBuiltins(list);
    title.textContent = thread.name;
    element.setAttribute('aria-label', t('{name} · Konu', { name: thread.name }));
    for (const [identity, view] of views)
      if (!retained.has(identity)) {
        view.dispose();
        views.delete(identity);
      }
    list.scrollTop = atEnd ? list.scrollHeight : oldTop;
    footer.hidden = !canSend;
    status.textContent = canSend ? sendStatus : t('Bu konuda mesaj gönderme iznin yok.');
    renderPending(canSend);
    attach.disabled = sending;
    send.disabled = sending;
    body.readOnly = sending;
    const saved = state.drafts[scope] || '';
    if (saved !== body.value) body.value = saved;
    body.placeholder = t('{name} konusuna mesaj gönder', { name: thread.name });
    send.hidden = prefs.sendButton === false && !pendingFiles.length;
    return true;
  }
  function allowed() {
    const state = service.read(),
      room = state.serverInfo[serverId];
    return serverCan(room, 'me', 'view', threadId) && serverCan(room, 'me', 'send', threadId);
  }
  body.oninput = () => {
    if (!allowed()) return;
    service.change((s) => {
      if (body.value) s.drafts[scope] = body.value;
      else delete s.drafts[scope];
    });
  };
  element.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
    if (e.target === body && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      footer.requestSubmit();
    }
  };
  footer.onsubmit = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (sending || !allowed()) {
      refresh();
      return;
    }
    let text = body.value;
    if (getPreferences().emojiConversion) text = text.replace(/(^|\s):\)(?=\s|$)/g, '$1🙂');
    if (!text.trim() && !pendingFiles.length) return;
    sending = true;
    let sent = 0;
    sendStatus = t('Dosyalar hazırlanıyor…');
    refresh();
    try {
      await ensureScope?.(scope);
      for (const row of pendingFiles.length ? pendingFiles.slice() : [null]) {
        let attachment;
        if (row) {
          sendStatus = t('Dosya hazırlanıyor · {name}', { name: row.file.name });
          status.textContent = sendStatus;
          attachment = await saveAttachment(row.file);
          if (row.sensitive && isImageAttachment(attachment)) attachment.sensitive = true;
        }
        try {
          service.send(scope, { text: sent ? '' : text, attachment }, { preserveDraft: sent > 0 });
        } catch (error) {
          if (attachment) await removeAttachment(attachment.key);
          throw error;
        }
        pendingFiles.shift();
        sent++;
      }
      sendStatus = '';
      cursors.splice(1);
    } catch (error) {
      sendStatus = error.message;
    } finally {
      sending = false;
      if (!disposed) {
        refresh();
        list.scrollTop = list.scrollHeight;
        body.focus();
      }
    }
  };
  return {
    element,
    scope,
    refresh,
    focus: () => {
      (footer.hidden ? full : body).focus();
    },
    resetReveals: () => {
      revealed.clear();
      images.clear();
      explicit.clear();
    },
    dispose() {
      disposed = true;
      mediaViewer.close();
      for (const view of views.values()) view.dispose();
      views.clear();
      explicit.clear();
    },
  };
}
