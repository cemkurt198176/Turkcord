const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RETAIN = 120000;
const fields = ['muted', 'deaf', 'camera', 'screen'];
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const identity = (id, session) => id + ':' + session;
export const voiceState = (value) => Object.fromEntries(fields.map((key) => [key, value?.[key] === true]));
export const voiceStateChanged = (one, two) => fields.some((key) => one?.[key] !== two?.[key]);

// Each endpoint can participate in one voice session. Only an authenticated,
// currently-authorized call heartbeat reaches this projection. No stored
// membership or online-profile status is treated as voice participation.
export class VoiceRoster {
  constructor(max = 512) {
    this.max = max;
    this.entries = new Map();
    this.recent = new Map();
  }
  remember(id, session, sequence, closed, now) {
    const key = identity(id, session),
      old = this.recent.get(key);
    this.recent.delete(key);
    this.recent.set(key, {
      closed: closed || Boolean(old?.closed),
      sequence: Math.max(sequence || 0, old?.sequence || 0),
      until: now + RETAIN,
    });
    while (this.recent.size > this.max * 4) this.recent.delete(this.recent.keys().next().value);
  }
  heartbeat(id, scope, data, { now = Date.now(), revision = 0 } = {}) {
    if (
      typeof id !== 'string' ||
      !id ||
      typeof scope !== 'string' ||
      !scope ||
      !SESSION.test(data?.session || '')
    )
      return { accepted: false };
    const sequenced = data.started !== undefined || data.sequence !== undefined;
    if (sequenced && (!positive(data.started) || !positive(data.sequence))) return { accepted: false };
    const sequence = sequenced ? data.sequence : null,
      started = sequenced ? data.started : null;
    const prior = this.entries.get(id),
      retired = this.recent.get(identity(id, data.session));
    if (
      retired &&
      retired.until > now &&
      (retired.closed || (sequence !== null && sequence <= retired.sequence))
    )
      return { accepted: false };
    const continuing = prior?.session === data.session;
    if (continuing) {
      if (
        prior.scope !== scope ||
        (prior.started !== null && started !== prior.started) ||
        (prior.sequence !== null && (sequence === null || sequence <= prior.sequence))
      )
        return { accepted: false };
    } else if (prior) {
      if (started !== null && prior.started !== null && started <= prior.started) return { accepted: false };
      this.remember(id, prior.session, prior.sequence, true, now);
    } else if (this.entries.size >= this.max) return { accepted: false };
    const state = voiceState(data.presence),
      speaker = data.stageSpeaker === true;
    const mediaPresence = data.presence !== undefined;
    const changed =
      !continuing ||
      prior.mediaPresence !== mediaPresence ||
      prior.revision !== revision ||
      voiceStateChanged(prior.state, state) ||
      prior.speaker !== speaker;
    this.entries.set(id, {
      id,
      scope,
      session: data.session,
      started,
      sequence,
      last: now,
      revision,
      state,
      speaker,
      mediaPresence,
    });
    return { accepted: true, changed, previousScope: prior?.scope };
  }
  leave(id, scope, session, now = Date.now()) {
    if (typeof id !== 'string' || !id || !SESSION.test(session || '')) return false;
    const prior = this.entries.get(id);
    this.remember(id, session, prior?.session === session ? prior.sequence : null, true, now);
    if (prior?.session === session && prior.scope === scope) {
      this.entries.delete(id);
      return true;
    }
    return false;
  }
  prune(valid, now = Date.now()) {
    let changed = false;
    for (const [id, entry] of this.entries)
      if (!valid(entry, now)) {
        this.remember(id, entry.session, entry.sequence, false, now);
        this.entries.delete(id);
        changed = true;
      }
    for (const [key, value] of this.recent) if (value.until <= now) this.recent.delete(key);
    return changed;
  }
  list(scope) {
    return [...this.entries.values()].filter((entry) => entry.scope === scope);
  }
  clear() {
    this.entries.clear();
    this.recent.clear();
  }
}
