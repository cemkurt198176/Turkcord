// Bind exactly one conversation scope to an authenticated, reliable and ordered data channel.
const VERSION = 1,
  FRAME = 16384,
  HEADS = 32,
  HIGH_WATER = 64 * 1024,
  LOW_WATER = 16 * 1024;
const encoder = new TextEncoder();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validSeq = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 2 ** 48;
const requireState = (ok, msg) => {
  if (!ok) throw new Error(msg);
};

export function attachHistoryChannel(
  channel,
  { scope, history, authorize, onChange = () => {}, onError = () => {} }
) {
  requireState(
    channel &&
      channel.ordered === true &&
      channel.maxRetransmits == null &&
      channel.maxPacketLifeTime == null,
    'Reliable ordered history channel required'
  );
  requireState(
    typeof history?.run === 'function' && typeof authorize === 'function',
    'A journal and membership authority are required'
  );
  requireState(
    /^(dm\/[\w.:-]{1,160}|server\/[\w.:-]{1,160}\/[\w.:-]{1,160})$/.test(scope),
    'Invalid conversation scope'
  );
  const listeners = new AbortController(),
    pending = new Map();
  let closed = false,
    requests = 0,
    waiting = 0,
    chain = Promise.resolve(),
    tail = Promise.resolve(),
    round = null,
    again = false,
    announceTimer = null;
  let readyResolve, readyReject;
  const ready = new Promise((yes, no) => {
    readyResolve = yes;
    readyReject = no;
  });
  ready.catch(() => {}); // Callers can observe onError, ready, or both.
  function close(error) {
    if (closed) return;
    closed = true;
    clearTimeout(announceTimer);
    const reason = error instanceof Error ? error : new Error('History channel closed');
    listeners.abort(reason);
    readyReject(reason);
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(reason);
    }
    pending.clear();
    if (channel.readyState !== 'closed') channel.close();
    if (error) onError(reason);
  }
  async function permit(action, event) {
    requireState(
      !closed && (await authorize({ action, scope, event })) === true && !closed,
      'History access denied'
    );
  }
  function drain() {
    if (channel.bufferedAmount <= HIGH_WATER) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        channel.removeEventListener('bufferedamountlow', low);
        listeners.signal.removeEventListener('abort', cancel);
      };
      const low = () => {
          cleanup();
          resolve();
        },
        cancel = () => {
          cleanup();
          reject(Error('History send interrupted'));
        };
      const timer = setTimeout(() => {
        cleanup();
        reject(Error('History backpressure timeout'));
      }, 15000);
      channel.addEventListener('bufferedamountlow', low, { once: true });
      listeners.signal.addEventListener('abort', cancel, { once: true });
      if (closed) cancel();
      else if (channel.bufferedAmount <= LOW_WATER) low();
    });
  }
  function send(body) {
    const sendTask = async () => {
      await drain();
      if (body.type === 'reply' && body.to === 'range') {
        for (const row of body.value) await permit('disclose', row);
      }
      await permit('exchange');
      requireState(channel.readyState === 'open', 'History channel is closed');
      const packet = JSON.stringify({ v: VERSION, scope, ...body });
      requireState(encoder.encode(packet).length <= FRAME, 'History packet exceeds limit');
      channel.send(packet);
    };
    const sent = tail.then(sendTask);
    tail = sent.catch(() => {});
    return sent;
  }
  function ask(type, params) {
    const id = ++requests;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('History request timed out'));
      }, 20000);
      pending.set(id, { resolve, reject, timer, type });
      send({ type, id, ...params }).catch((error) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      });
    });
  }
  async function pull() {
    let after = '';
    for (;;) {
      const entries = await ask('catalog', { after });
      requireState(Array.isArray(entries) && entries.length <= HEADS, 'Invalid catalog response');
      for (const entry of entries) {
        requireState(
          uuid.test(entry.origin) && entry.origin > after && validSeq(entry.seq) && entry.seq > 0,
          'Invalid catalog cursor'
        );
        after = entry.origin;
        let cursor = history.run('head', scope, entry.origin);
        requireState(typeof entry.proof === 'string' && entry.proof.length === 88, 'Invalid catalog proof');
        if (cursor >= entry.seq)
          requireState(
            history.run('proof', scope, entry.origin, entry.seq) === entry.proof,
            'Divergent history cursor'
          );
        while (cursor < entry.seq) {
          const rows = await ask('range', { origin: entry.origin, after: cursor });
          requireState(Array.isArray(rows) && rows.length > 0 && rows.length <= 32, 'Invalid history range');
          for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            requireState(
              row?.origin === entry.origin && row.scope === scope && row.seq === cursor + i + 1,
              'Non-contiguous history response'
            );
            if (row.seq === entry.seq)
              requireState(row.signature === entry.proof, 'Divergent advertised history');
            await permit('accept', row);
          }
          await permit('exchange');
          const count = history.run('apply', scope, rows);
          cursor = history.run('head', scope, entry.origin);
          if (count) {
            onChange(scope, count);
            if (typeof window !== 'undefined')
              window.dispatchEvent(new CustomEvent('history-change', { detail: { scope, remote: true } }));
          }
          if (cursor >= entry.seq)
            requireState(
              history.run('proof', scope, entry.origin, entry.seq) === entry.proof,
              'Divergent advertised history'
            );
        }
      }
      if (entries.length < HEADS) return;
    }
  }
  function refresh() {
    if (closed) return Promise.reject(Error('History channel closed'));
    if (round) {
      again = true;
      return round;
    }
    round = (async () => {
      do {
        again = false;
        await pull();
      } while (again && !closed);
    })()
      .catch((err) => {
        close(err);
        throw err;
      })
      .finally(() => {
        round = null;
      });
    return round;
  }
  function announce() {
    if (closed || channel.readyState !== 'open' || announceTimer) return;
    announceTimer = setTimeout(() => {
      announceTimer = null;
      send({ type: 'changed' }).catch(close);
    }, 60);
  }
  async function handle(message) {
    await permit('exchange');
    if (message.type === 'reply') {
      const p = pending.get(message.id);
      requireState(p && message.to === p.type, 'Unexpected history reply');
      pending.delete(message.id);
      clearTimeout(p.timer);
      p.resolve(message.value);
      return;
    }
    if (message.type === 'changed') {
      void refresh().catch(() => {});
      return;
    }
    requireState(validSeq(message.id) && message.id > 0, 'Invalid history request');
    let value;
    if (message.type === 'catalog') {
      requireState(message.after === '' || uuid.test(message.after), 'Invalid catalog cursor');
      value = history.run('heads', scope, message.after);
    } else if (message.type === 'range') {
      requireState(uuid.test(message.origin) && validSeq(message.after), 'Invalid history cursor');
      value = history.run('batch', scope, message.origin, message.after);
    } else throw Error('Unsupported history message');
    await send({ type: 'reply', to: message.type, id: message.id, value });
  }
  function receive(e) {
    try {
      requireState(
        typeof e.data === 'string' &&
          e.data.length <= FRAME &&
          encoder.encode(e.data).length <= FRAME &&
          waiting < 32,
        'History input limit exceeded'
      );
      const m = JSON.parse(e.data);
      requireState(m?.v === VERSION && m.scope === scope, 'Unexpected history scope/version');
      waiting++;
      chain = chain
        .then(() => handle(m))
        .catch(close)
        .finally(() => {
          waiting--;
        });
    } catch (error) {
      close(error);
    }
  }
  const opts = { signal: listeners.signal };
  channel.bufferedAmountLowThreshold = LOW_WATER;
  channel.addEventListener('message', receive, opts);
  channel.addEventListener('close', () => close(), opts);
  channel.addEventListener('error', () => close(Error('History channel error')), opts);
  const open = () => refresh().then(readyResolve, readyReject);
  channel.addEventListener('open', open, { ...opts, once: true });
  if (channel.readyState === 'open') queueMicrotask(open);
  else if (channel.readyState !== 'connecting') close(Error('History channel unavailable'));
  if (typeof window !== 'undefined')
    window.addEventListener(
      'history-change',
      (e) => {
        if (e.detail?.scope === scope) announce();
      },
      opts
    );
  return { ready, refresh, announce, close };
}
