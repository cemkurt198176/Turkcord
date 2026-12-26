import {
  applyBoardEdit,
  boardBytes,
  cleanBoardAnnouncement,
  cleanBoardPacket,
  cleanBoardEdit,
  MAX_BOARD_BYTES,
  MAX_BOARD_OBJECTS,
  splitBoardSnapshot,
} from './whiteboard-protocol.mjs';

export const SELF_BOARD = 'self:screen';
const newBoard = (state, ready = false) => ({
  ...state,
  ready,
  objects: new Map(),
  previews: new Map(),
  pending: new Map(),
  queued: [],
  assembly: null,
  lastRequest: 0,
  undo: [],
  redo: [],
});
const objectEdit = (id, object, expect) =>
  object ? { action: 'put', object, expect } : { action: 'delete', id, expect };

// Keep the same object references while awaiting the owner's acknowledgments.
// The canvas can reuse its committed raster until an edit or snapshot changes.
function visibleObjects(board) {
  if (!board.pending.size && !board.queued.length) {
    board.projection = null;
    return [...board.objects.values()];
  }
  const entries = [...board.pending.values(), ...board.queued],
    previous = board.projection;
  if (
    previous?.base === board.objects &&
    previous.revision === board.revision &&
    entries.length === previous.entries.length &&
    entries.every((entry, i) => entry === previous.entries[i])
  ) {
    return previous.objects.slice();
  }
  const objects = new Map(board.objects);
  for (const { edit } of entries) applyBoardEdit(objects, edit);
  board.projection = {
    base: board.objects,
    revision: board.revision,
    entries,
    objects: [...objects.values()],
  };
  return board.projection.objects.slice();
}

export class WhiteboardSync {
  constructor({
    send = () => {},
    peers = () => [],
    change = () => {},
    now = Date.now,
    uuid = () => crypto.randomUUID(),
  } = {}) {
    this.send = send;
    this.peers = peers;
    this.change = change;
    this.now = now;
    this.uuid = uuid;
    this.session = null;
    this.screen = null;
    this.serial = 0;
    this.boards = new Map();
    this.seen = new Map();
    this.snapshots = new Map();
    this.recent = new Map();
    this.previewTimes = new Map();
  }
  configure({ send, peers }) {
    this.send = send;
    this.peers = peers;
  }
  announcement() {
    const board = this.boards.get(SELF_BOARD);
    return {
      serial: this.serial,
      epoch: board?.epoch || null,
      revision: board?.revision || 0,
      ...(board && typeof board.inkInVideo === 'boolean' ? { inkInVideo: board.inkInVideo } : {}),
    };
  }
  setInkInVideo(value) {
    const board = this.boards.get(SELF_BOARD);
    if (!board || Boolean(board.inkInVideo) === value) return;
    board.inkInVideo = value;
    this.broadcast({ type: 'state', ...this.announcement() });
    this.change(SELF_BOARD);
  }
  sessionChanged(session) {
    if (this.session === session) return;
    const keys = [...this.boards.keys()];
    this.session = session;
    this.screen = null;
    this.serial = 0;
    this.boards.clear();
    this.seen.clear();
    this.snapshots.clear();
    this.recent.clear();
    this.previewTimes.clear();
    for (const key of keys) this.change(key);
  }
  screenChanged(track) {
    if (this.screen === track) return;
    if (this.boards.has(SELF_BOARD)) this.enable(false);
    this.screen = track || null;
  }
  enable(enabled) {
    if (enabled && (!this.session || !this.screen)) return false;
    if (enabled === this.boards.has(SELF_BOARD)) return enabled;
    this.serial++;
    this.recent.clear();
    this.previewTimes.clear();
    if (enabled)
      this.boards.set(SELF_BOARD, newBoard({ serial: this.serial, epoch: this.uuid(), revision: 0 }, true));
    else this.boards.delete(SELF_BOARD);
    this.change(SELF_BOARD);
    this.broadcast({ type: 'state', ...this.announcement() });
    return enabled;
  }
  emit(peer, packet) {
    const session = this.session;
    return Promise.resolve()
      .then(() => {
        if (session && this.session === session) return this.send(peer, packet);
      })
      .catch(() => {});
  }
  broadcast(packet, except = null) {
    for (const peer of this.peers()) if (peer !== except) void this.emit(peer, packet);
  }
  forget(peer) {
    this.seen.delete(peer);
    this.snapshots.delete(peer);
    if (this.boards.delete(peer)) this.change(peer);
  }
  observe(peer, value) {
    if (!this.session || peer === SELF_BOARD) return;
    const state = cleanBoardAnnouncement(value);
    if (!state) return;
    const previous = this.seen.get(peer);
    if (
      previous &&
      (state.serial < previous.serial || (state.serial === previous.serial && state.epoch !== previous.epoch))
    )
      return;
    const revision = Math.max(state.revision, previous?.serial === state.serial ? previous.revision : 0);
    this.seen.set(peer, { ...state, revision });
    if (!state.epoch) {
      if (this.boards.delete(peer)) this.change(peer);
      return;
    }
    let board = this.boards.get(peer);
    if (!board || board.epoch !== state.epoch) {
      board = newBoard({ ...state, revision: 0 }, state.revision === 0);
      this.boards.set(peer, board);
      this.change(peer);
    }
    if (typeof state.inkInVideo === 'boolean' && board.inkInVideo !== state.inkInVideo) {
      board.inkInVideo = state.inkInVideo;
      this.change(peer);
    }
    if (!board.ready || board.revision < revision) this.request(peer, board);
  }
  request(peer, board) {
    const now = this.now();
    if (board.lastRequest && now - board.lastRequest < 750) return;
    board.lastRequest = now || 1;
    void this.emit(peer, { type: 'request', serial: board.serial, epoch: board.epoch });
  }
  async snapshot(peer, board) {
    if (this.snapshots.has(peer)) return;
    const marker = {};
    this.snapshots.set(peer, marker);
    const { serial, epoch, revision } = board,
      parts = splitBoardSnapshot(board.objects.values());
    try {
      for (let index = 0; index < parts.length; index++) {
        if (
          this.boards.get(SELF_BOARD) !== board ||
          this.snapshots.get(peer) !== marker ||
          !this.peers().includes(peer)
        )
          return;
        await this.emit(peer, {
          type: 'snapshot',
          serial,
          epoch,
          revision,
          index,
          count: parts.length,
          objects: parts[index],
        });
      }
    } finally {
      if (this.snapshots.get(peer) === marker) this.snapshots.delete(peer);
    }
  }
  state(key) {
    const board = this.boards.get(key);
    if (!board) return null;
    return {
      active: true,
      inkInVideo: Boolean(board.inkInVideo),
      epoch: board.epoch,
      serial: board.serial,
      revision: board.revision,
      ready: board.ready,
      objects: visibleObjects(board),
      previews: [...board.previews.values()].map((item) => item.object),
      canUndo: Boolean(!board.pending.size && !board.queued.length && board.undo.length),
      canRedo: Boolean(!board.pending.size && !board.queued.length && board.redo.length),
    };
  }
  commit(board, op, edit, peer = null) {
    const prior = this.recent.get(op);
    if (prior) {
      if (peer) void this.emit(peer, prior);
      return;
    }
    const objectId = edit.action === 'put' ? edit.object.id : edit.id;
    const before = board.objects.get(objectId) || null;
    if (board.revision >= 0x7ffffffe || !applyBoardEdit(board.objects, edit)) {
      if (peer) void this.emit(peer, { type: 'reject', serial: board.serial, epoch: board.epoch, op });
      return null;
    }
    board.previews.delete(objectId);
    board.revision++;
    // The owner appends a local-frame mask to the latest object. The
    // authoritative revision uses the ordinary full-object update, so
    // concurrent mask requests accumulate rather than replacing each other.
    const committed = edit.action === 'mask' ? { action: 'put', object: board.objects.get(objectId) } : edit;
    const packet = {
      type: 'commit',
      serial: board.serial,
      epoch: board.epoch,
      revision: board.revision,
      op,
      edit: committed,
      before,
    };
    this.recent.set(op, packet);
    if (this.recent.size > 1024) this.recent.delete(this.recent.keys().next().value);
    // Local submissions notify after recording their undo information.
    if (peer) this.change(SELF_BOARD);
    this.broadcast(packet);
    return packet;
  }
  remember(key, board, packet, intent = {}) {
    if (intent.mode) {
      const from = board[intent.mode],
        to = board[intent.mode === 'undo' ? 'redo' : 'undo'];
      if (from.at(-1) === intent.record) {
        from.pop();
        to.push(intent.record);
        const group = intent.record.group;
        if (group && from.at(-1)?.group === group)
          queueMicrotask(() => {
            if (this.boards.get(key) === board) this.history(key, intent.mode, group);
          });
      }
      return;
    }
    const after = packet.edit.object || null,
      id = packet.edit.object?.id || packet.edit.id,
      before = packet.before;
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    board.undo.push({
      group: intent.group,
      undo: objectEdit(id, before, after),
      redo: objectEdit(id, after, before),
    });
    if (board.undo.length > 40) {
      let actions = 0,
        previous;
      for (let i = board.undo.length - 1; i >= 0; i--) {
        const group = board.undo[i].group;
        if (!group || group !== previous) actions++;
        if (actions > 40) {
          board.undo.splice(0, i + 1);
          break;
        }
        previous = group;
      }
    }
    // Bound the retained payload even when several gestures use hundreds of segments.
    while (board.undo.length > 40 + MAX_BOARD_OBJECTS) {
      const oldest = board.undo.shift();
      while (oldest.group && board.undo[0]?.group === oldest.group) board.undo.shift();
    }
    board.redo.length = 0;
  }
  submit(key, edit, intent = {}) {
    const board = this.boards.get(key),
      clean = cleanBoardEdit(edit);
    if (!board || !clean || !board.ready) return false;
    if (!this.submitClean(key, board, clean, intent)) return false;
    this.change(key);
    return true;
  }
  // The caller refreshes the UI once per gesture, even when it touches many
  // objects. Each edit still has its own validated packet and revision.
  submitClean(key, board, clean, intent) {
    const op = this.uuid();
    if (key === SELF_BOARD) {
      const packet = this.commit(board, op, clean);
      if (!packet) return false;
      this.remember(key, board, packet, intent);
      return true;
    }
    if (board.pending.size >= 16) return false;
    const packet = { type: 'submit', serial: board.serial, epoch: board.epoch, op, edit: clean };
    board.pending.set(op, { edit: clean, packet, at: this.now(), attempts: 1, intent });
    board.previews.delete(clean.action === 'put' ? clean.object.id : clean.id);
    void this.emit(key, packet);
    return true;
  }
  submitMany(key, edits, group) {
    const board = this.boards.get(key);
    if (!board || !board.ready || !Array.isArray(edits) || edits.length > MAX_BOARD_OBJECTS) return false;
    const clean = edits.map(cleanBoardEdit);
    if (clean.some((edit) => !edit)) return false;
    const intent = { group: group || (clean.length > 1 ? this.uuid() : undefined) };
    if (key === SELF_BOARD) {
      let accepted = true;
      for (const edit of clean) if (!this.submitClean(key, board, edit, intent)) accepted = false;
      this.change(key);
      return accepted;
    }
    if (board.queued.length + clean.length > MAX_BOARD_OBJECTS) return false;
    board.queued.push(...clean.map((edit) => ({ edit, intent })));
    this.drain(key, board);
    this.change(key);
    return true;
  }
  drain(key, board) {
    while (board.pending.size < 16 && board.queued.length) {
      const { edit, intent } = board.queued.shift();
      this.submitClean(key, board, edit, intent);
    }
  }
  history(key, mode, group) {
    const board = this.boards.get(key);
    if (
      !board ||
      !board.ready ||
      board.pending.size ||
      board.queued.length ||
      !['undo', 'redo'].includes(mode)
    )
      return false;
    const log = board[mode];
    while (log.length) {
      const record = log.at(-1),
        edit = record[mode];
      if (group && record.group !== group) return false;
      // Another collaborator's later change wins; stale local history can
      // never overwrite it. Skip stale entries to reach an applicable edit.
      if (!applyBoardEdit(new Map(board.objects), edit)) {
        log.pop();
        continue;
      }
      return this.submit(key, edit, { mode, record });
    }
    this.change(key);
    return false;
  }
  preview(key, object) {
    const board = this.boards.get(key);
    if (!board || !board.ready) return;
    const packet = cleanBoardPacket({ type: 'preview', serial: board.serial, epoch: board.epoch, object });
    if (!packet) return;
    if (key === SELF_BOARD) this.broadcast(packet);
    else void this.emit(key, packet);
  }
  receive(peer, raw, canHost = true) {
    if (!this.session || !this.peers().includes(peer) || peer === SELF_BOARD) return;
    const packet = cleanBoardPacket(raw);
    if (!packet) return;
    if (packet.type === 'state') {
      if (canHost) this.observe(peer, packet);
      return;
    }
    const self = this.boards.get(SELF_BOARD);
    const matches = (board) => board?.serial === packet.serial && board.epoch === packet.epoch;
    if (packet.type === 'request' || packet.type === 'submit') {
      if (!matches(self)) return;
      if (packet.type === 'request') {
        void this.snapshot(peer, self);
        return;
      }
      this.commit(self, packet.op, packet.edit, peer);
      return;
    }
    if (packet.type === 'preview' && matches(self)) {
      const last = this.previewTimes.get(peer) || 0;
      if (last && this.now() - last < 65) return;
      this.previewTimes.set(peer, this.now());
      if (self.previews.size >= 24 && !self.previews.has(packet.object.id)) return;
      self.previews.set(packet.object.id, { object: packet.object, at: this.now() });
      this.change(SELF_BOARD);
      this.broadcast(packet, peer);
      return;
    }
    if (!canHost) return;
    const board = this.boards.get(peer);
    if (!matches(board)) return;
    if (packet.type === 'reject') {
      const pending = board.pending.get(packet.op);
      if (pending?.intent?.mode && board[pending.intent.mode].at(-1) === pending.intent.record)
        board[pending.intent.mode].pop();
      if (board.pending.delete(packet.op)) {
        this.request(peer, board);
        this.drain(peer, board);
        this.change(peer);
      }
      return;
    }
    if (packet.type === 'preview') {
      if (board.previews.size < 24 || board.previews.has(packet.object.id)) {
        board.previews.set(packet.object.id, { object: packet.object, at: this.now() });
        this.change(peer);
      }
      return;
    }
    if (packet.type === 'commit') {
      const observed = this.seen.get(peer);
      if (observed?.epoch === board.epoch && packet.revision > observed.revision)
        this.seen.set(peer, { ...observed, revision: packet.revision });
      const pending = board.pending.get(packet.op);
      board.pending.delete(packet.op);
      if (pending) this.remember(peer, board, packet, pending.intent);
      const objectId = packet.edit.action === 'put' ? packet.edit.object.id : packet.edit.id;
      board.previews.delete(objectId);
      if (packet.revision <= board.revision) {
        this.drain(peer, board);
        this.change(peer);
        return;
      }
      if (
        !board.ready ||
        packet.revision !== board.revision + 1 ||
        !applyBoardEdit(board.objects, packet.edit)
      ) {
        this.request(peer, board);
        this.drain(peer, board);
        this.change(peer);
        return;
      }
      board.revision = packet.revision;
      this.drain(peer, board);
      this.change(peer);
      return;
    }
    if (packet.type === 'snapshot') {
      if (board.ready && packet.revision < board.revision) return;
      let assembly = board.assembly;
      if (assembly && packet.revision < assembly.revision) return;
      if (!assembly || assembly.revision !== packet.revision || assembly.count !== packet.count) {
        assembly = {
          revision: packet.revision,
          count: packet.count,
          parts: new Map(),
          at: this.now(),
          bytes: 0,
          size: 0,
        };
        board.assembly = assembly;
      }
      if (!assembly.parts.has(packet.index)) {
        assembly.bytes += boardBytes(packet.objects);
        assembly.size += packet.objects.length;
        if (assembly.bytes > MAX_BOARD_BYTES + 2048 || assembly.size > MAX_BOARD_OBJECTS) {
          board.assembly = null;
          return;
        }
        assembly.parts.set(packet.index, packet.objects);
      }
      if (assembly.parts.size !== assembly.count) return;
      const objects = new Map();
      for (let index = 0; index < assembly.count; index++)
        for (const object of assembly.parts.get(index)) {
          if (objects.has(object.id)) {
            board.assembly = null;
            return;
          }
          objects.set(object.id, object);
        }
      if (boardBytes(objects.values()) > MAX_BOARD_BYTES) {
        board.assembly = null;
        return;
      }
      board.assembly = null;
      board.objects = objects;
      board.revision = packet.revision;
      board.ready = true;
      board.previews.clear();
      this.change(peer);
    }
  }
  tick() {
    const now = this.now();
    for (const [key, board] of this.boards) {
      let changed = false;
      for (const [id, preview] of board.previews)
        if (now - preview.at > 2400) {
          board.previews.delete(id);
          changed = true;
        }
      if (board.assembly && now - board.assembly.at > 12000) board.assembly = null;
      if (key !== SELF_BOARD) {
        if (!board.ready || board.revision < (this.seen.get(key)?.revision || 0)) this.request(key, board);
        for (const [id, p] of board.pending) {
          if (now - p.at < 1800) continue;
          if (p.attempts >= 3) {
            board.pending.delete(id);
            changed = true;
            this.request(key, board);
            continue;
          }
          p.at = now;
          p.attempts++;
          void this.emit(key, p.packet);
        }
        this.drain(key, board);
      }
      if (changed) this.change(key);
    }
  }
}
