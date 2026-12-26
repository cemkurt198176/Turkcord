import { DurableObject } from 'cloudflare:workers';
import {
  domains,
  limits,
  verify,
  friendCode,
  claimValid,
  publishValid,
  unpublishValid,
  inviteValid,
  socketProofValid,
  packetValid,
  packetBody,
  endpoint,
  shortCode,
} from './protocol.mjs';

const response = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
const error = (reason, status) => response({ error: reason }, status);
const paths =
  /^\/v1\/(?:health|claim|publish|unpublish|search|friend\/[0-9A-Z]{12}|invite(?:\/[0-9A-Z]{12})?|socket)$/;
const parseRecord = (row) => JSON.parse(row.record);
async function boundedJSON(request, maximum = limits.bodyBytes) {
  if (!request.body || Number(request.headers.get('content-length') || 0) > maximum) return null;
  const reader = request.body.getReader(),
    chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return value &&
      Object.keys(value).length === 2 &&
      Array.isArray(value.body) &&
      typeof value.signature === 'string'
      ? value
      : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

// Public metadata and encrypted, recipient-sealed invitations have limited life.
// Relay packets never enter SQLite and are sent only to online authenticated peers.
export class CoordinationDirectory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.rates = new Map();
    this.allowedRelays = String(env.ALLOWED_RELAY_ORIGINS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => new URL(value).origin);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS directory (
      id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, username TEXT NOT NULL, name TEXT NOT NULL,
      issued INTEGER NOT NULL, expires INTEGER NOT NULL, record TEXT NOT NULL
    )`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS directory_expiry ON directory(expires)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS handles (username TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL)');
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS unpublished (id TEXT PRIMARY KEY, issued INTEGER NOT NULL, expires INTEGER NOT NULL)'
    );
    this.sql.exec('CREATE INDEX IF NOT EXISTS unpublished_expiry ON unpublished(expires)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY, owner TEXT NOT NULL, recipient TEXT NOT NULL, expires INTEGER NOT NULL, record TEXT NOT NULL
    )`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS invite_expiry ON invites(expires)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS invite_owner ON invites(owner)');
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS nonces (id TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(id,nonce))'
    );
    this.sql.exec('CREATE INDEX IF NOT EXISTS nonce_expiry ON nonces(expires)');
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  lookup(query, ...args) {
    return [...this.sql.exec(query, ...args)][0];
  }
  count(table) {
    return this.lookup('SELECT COUNT(*) AS n FROM ' + table).n;
  }
  clean(table, now) {
    this.sql.exec('DELETE FROM ' + table + ' WHERE expires<=?', now);
  }
  async schedulePrune() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 3600000);
  }
  async alarm() {
    let remaining = 0;
    const now = Date.now();
    for (const table of ['directory', 'unpublished', 'invites', 'nonces']) {
      this.clean(table, now);
      remaining += this.count(table);
    }
    if (remaining) await this.ctx.storage.setAlarm(now + 3600000);
  }
  rate(key, max, bytes = 0, maxBytes = Infinity) {
    const minute = Math.floor(Date.now() / 60000);
    let bucket = this.rates.get(key);
    if (!bucket || bucket.minute !== minute) {
      if (this.rates.size >= 2048) {
        for (const [entry, record] of this.rates) if (record.minute !== minute) this.rates.delete(entry);
        if (this.rates.size >= 2048) return false;
      }
      bucket = { minute, count: 0, bytes: 0 };
      this.rates.set(key, bucket);
    }
    if (bucket.count >= max || bucket.bytes + bytes > maxBytes) return false;
    bucket.count++;
    bucket.bytes += bytes;
    return true;
  }
  async fetch(request) {
    const url = new URL(request.url),
      path = url.pathname,
      now = Date.now();
    if (!paths.test(path)) return error('not_found', 404);
    const ip = (request.headers.get('CF-Connecting-IP') || 'unknown').slice(0, 64);
    if (!this.rate('http:global', 900) || !this.rate('http:' + ip, 180)) return error('rate_limit', 429);
    if (path === '/v1/health' && request.method === 'GET')
      return response({ ok: true, version: 1, directory: true, relay: true });
    if (path === '/v1/socket' && request.method === 'GET') {
      if (!this.rate('connect:' + ip, 40)) return error('rate_limit', 429);
      return this.connect(request, url, now);
    }
    if (
      request.method === 'POST' &&
      ['/v1/claim', '/v1/publish', '/v1/unpublish', '/v1/invite'].includes(path)
    ) {
      if (!this.rate('write:' + ip, 40)) return error('rate_limit', 429);
      const record = await boundedJSON(request, path.endsWith('/invite') ? limits.bodyBytes : 4096);
      if (!record) return error('invalid_record', 400);
      if (path === '/v1/claim') {
        const { body, signature } = record;
        if (!claimValid(body, now)) return error('invalid_record', 400);
        if (!(await verify(body[1], body, signature))) return error('invalid_signature', 401);
        return this.reserve(body[1], body[2]) || response({ username: body[2] });
      }
      if (path.endsWith('/unpublish')) return this.unpublish(record, now);
      return path.endsWith('/publish') ? this.publish(record, now) : this.invite(record, now);
    }
    if (request.method !== 'GET') return error('not_found', 404);
    if (path === '/v1/search') {
      const raw = url.searchParams.get('q');
      if (typeof raw !== 'string' || raw.trim().length < 2 || raw.length > 60)
        return error('invalid_query', 400);
      const q = raw.trim().toLowerCase();
      const matches = [
        ...this.sql.exec(
          `SELECT record FROM directory WHERE expires>?
        AND (instr(username,?)>0 OR instr(name,?)>0)
        ORDER BY CASE WHEN username=? THEN 0 WHEN instr(username,?)=1 THEN 1 ELSE 2 END, username,id LIMIT 20`,
          now,
          q,
          q,
          q,
          q
        ),
      ];
      return response({ records: matches.map(parseRecord) });
    }
    const code = path.split('/').at(-1);
    if (!shortCode(code)) return error('invalid_code', 400);
    if (path.startsWith('/v1/friend/')) {
      const row = this.lookup('SELECT record FROM directory WHERE code=? AND expires>?', code, now);
      return row ? response({ record: parseRecord(row) }) : error('not_found', 404);
    }
    if (path.startsWith('/v1/invite/')) {
      const recipient = url.searchParams.get('recipient');
      if (!endpoint(recipient)) return error('invalid_recipient', 400);
      const row = this.lookup(
        'SELECT record FROM invites WHERE code=? AND recipient=? AND expires>?',
        code,
        recipient,
        now
      );
      return row ? response({ record: parseRecord(row) }) : error('not_found', 404);
    }
    return error('not_found', 404);
  }
  reserve(id, username) {
    const owner = this.lookup('SELECT id FROM handles WHERE username=?', username);
    if (owner) return owner.id === id ? null : error('username_taken', 409);
    if (this.lookup('SELECT 1 FROM handles WHERE id=?', id)) return error('identity_has_username', 409);
    if (this.count('handles') >= 16384) return error('directory_full', 429);
    this.sql.exec('INSERT INTO handles(username,id) VALUES(?,?)', username, id);
    return null;
  }
  async publish(record, now) {
    const { body, signature } = record;
    if (!publishValid(body, now, this.allowedRelays)) return error('invalid_record', 400);
    const [, id, username, name, , issued, expires] = body;
    if (!(await verify(id, body, signature))) return error('invalid_signature', 401);
    if (!this.rate('publish:' + id, 6)) return error('rate_limit', 429);
    const code = await friendCode(id),
      serial = JSON.stringify({ body, signature });
    this.clean('directory', now);
    const unpublished = this.lookup('SELECT issued FROM unpublished WHERE id=? AND expires>?', id, now);
    if (unpublished && unpublished.issued >= issued) return error('stale_record', 409);
    const old = this.lookup('SELECT issued,record FROM directory WHERE id=?', id);
    if (old && old.issued >= issued)
      return old.record === serial ? response({ code }) : error('stale_record', 409);
    if (!old && this.count('directory') >= limits.records) return error('directory_full', 429);
    if (this.lookup('SELECT id FROM directory WHERE code=? AND id<>?', code, id))
      return error('code_collision', 409);
    const conflict = this.reserve(id, username);
    if (conflict) return conflict;
    this.sql.exec(
      `INSERT INTO directory(id,code,username,name,issued,expires,record) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET code=excluded.code,username=excluded.username,name=excluded.name,
      issued=excluded.issued,expires=excluded.expires,record=excluded.record`,
      id,
      code,
      username,
      name.toLowerCase(),
      issued,
      expires,
      serial
    );
    await this.schedulePrune();
    return response({ code });
  }
  async unpublish(record, now) {
    const { body, signature } = record;
    if (!unpublishValid(body, now)) return error('invalid_record', 400);
    const [, id, issued] = body;
    if (!(await verify(id, body, signature))) return error('invalid_signature', 401);
    if (!this.rate('publish:' + id, 6)) return error('rate_limit', 429);
    this.clean('unpublished', now);
    const existing = this.lookup('SELECT issued FROM directory WHERE id=?', id);
    const old = this.lookup('SELECT issued FROM unpublished WHERE id=?', id);
    if ((existing && existing.issued > issued) || (old && old.issued > issued))
      return error('stale_record', 409);
    if (!old && this.count('unpublished') >= limits.records) return error('directory_full', 429);
    this.sql.exec(
      `INSERT INTO unpublished(id,issued,expires) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET issued=excluded.issued,expires=excluded.expires`,
      id,
      issued,
      issued + limits.publishTTL + limits.proofSkew
    );
    this.sql.exec('DELETE FROM directory WHERE id=? AND issued<=?', id, issued);
    await this.schedulePrune();
    return response({ ok: true });
  }
  async invite(record, now) {
    const { body, signature } = record;
    if (!inviteValid(body, now)) return error('invalid_record', 400);
    const [, owner, recipient, code, , expires] = body;
    if (!(await verify(owner, body, signature))) return error('invalid_signature', 401);
    if (!this.rate('invite:' + owner, 12)) return error('rate_limit', 429);
    this.clean('invites', now);
    const serial = JSON.stringify({ body, signature }),
      old = this.lookup('SELECT record FROM invites WHERE code=?', code);
    if (old) return old.record === serial ? response({ code }) : error('code_collision', 409);
    if (
      this.count('invites') >= limits.invites ||
      this.lookup('SELECT COUNT(*) AS n FROM invites WHERE owner=?', owner).n >= limits.invitesPerOwner
    )
      return error('invite_limit', 429);
    this.sql.exec(
      'INSERT INTO invites(code,owner,recipient,expires,record) VALUES(?,?,?,?,?)',
      code,
      owner,
      recipient,
      expires,
      serial
    );
    await this.schedulePrune();
    return response({ code });
  }
  async connect(request, url, now) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return error('upgrade_required', 426);
    const id = url.searchParams.get('id'),
      nonce = url.searchParams.get('nonce'),
      rawIssued = url.searchParams.get('issued'),
      signature = url.searchParams.get('signature');
    const issued = Number(rawIssued),
      body = [domains.socket, id, nonce, issued];
    if (String(issued) !== rawIssued || !socketProofValid(body, now) || !(await verify(id, body, signature)))
      return error('invalid_socket_proof', 401);
    if (!this.rate('socket:' + id, 8)) return error('rate_limit', 429);
    this.clean('nonces', now);
    if (this.lookup('SELECT 1 FROM nonces WHERE id=? AND nonce=?', id, nonce))
      return error('replayed_socket_proof', 409);
    const previous = this.ctx.getWebSockets(id);
    if (
      (!previous.length && this.ctx.getWebSockets().length >= limits.sockets) ||
      this.count('nonces') >= limits.nonces
    )
      return error('relay_full', 429);
    this.sql.exec(
      'INSERT INTO nonces(id,nonce,expires) VALUES(?,?,?)',
      id,
      nonce,
      Math.max(now, issued) + limits.proofSkew + 1000
    );
    for (const socket of previous)
      try {
        socket.close(1000, 'new_connection');
      } catch {}
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id, minute: Math.floor(now / 60000), packets: 0, bytes: 0 });
    // Reserve the identity/socket slot before the asynchronous alarm lookup,
    // so concurrent authenticated reconnects cannot exceed one peer slot.
    await this.schedulePrune().catch(() => {});
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(socket, raw) {
    const attachment = socket.deserializeAttachment();
    if (!attachment || !endpoint(attachment.id) || typeof raw !== 'string' || raw.length > 350000) {
      socket.close(1008, 'invalid_packet');
      return;
    }
    const id = attachment.id,
      minute = Math.floor(Date.now() / 60000);
    if (attachment.minute !== minute) {
      attachment.minute = minute;
      attachment.packets = 0;
      attachment.bytes = 0;
    }
    if (
      attachment.packets >= 360 ||
      attachment.bytes + raw.length > 12 * 1024 * 1024 ||
      !this.rate('relay:global', 3200, raw.length, 48 * 1024 * 1024)
    ) {
      socket.close(1013, 'rate_limit');
      return;
    }
    attachment.packets++;
    attachment.bytes += raw.length;
    socket.serializeAttachment(attachment);
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      socket.close(1008, 'invalid_packet');
      return;
    }
    if (!packetValid(id, message) || !(await verify(id, packetBody(id, message), message.signature))) {
      socket.close(1008, 'invalid_signature');
      return;
    }
    const { to, mid, cipher, signature } = message;
    const target = this.ctx.getWebSockets(to).find((peer) => peer.readyState === 1);
    let routed = false;
    if (target)
      try {
        target.send(JSON.stringify({ type: 'packet', from: id, mid, cipher, signature }));
        routed = true;
      } catch {}
    if (socket.readyState === 1)
      try {
        socket.send(JSON.stringify({ type: routed ? 'routed' : 'unavailable', to, mid }));
      } catch {}
  }
  webSocketClose(socket, code, reason) {
    try {
      socket.close(code, reason);
    } catch {}
  }
  webSocketError(socket) {
    try {
      socket.close(1011, 'socket_error');
    } catch {}
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (!paths.test(url.pathname) || url.search.length > 4096) return error('not_found', 404);
    // One small namespace makes short-code lookup and delivery routing atomic.
    // It may hibernate while the attached WebSocket clients remain connected.
    return env.DIRECTORY.get(env.DIRECTORY.idFromName('turkcord-v1')).fetch(request);
  },
};
