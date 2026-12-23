// Optional Node helper for adapter authors. The wire contract is JSON files;
// this class just keeps multi-session aggregation and atomic publishing easy.
import path from 'node:path';
import {
  ATTENTION_KINDS,
  PROVIDER_ID_RE,
  STATES,
  SESSION_STATES,
  TASK_STATUSES,
  nowIso,
  resolveHome,
  statePriority,
  truncateText,
} from './protocol.mjs';
import { ensureHome, writeSnapshot } from './store.mjs';

function asObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function normalizeAttention(attention, fallbackSince) {
  if (!attention) return null;
  if (!ATTENTION_KINDS.includes(attention.kind)) {
    throw new Error(`attention.kind must be one of ${ATTENTION_KINDS.join(', ')}`);
  }
  const normalized = {
    kind: attention.kind,
    since: attention.since || fallbackSince || nowIso(),
  };
  if (attention.message !== undefined) normalized.message = truncateText(attention.message, 480);
  return normalized;
}

function cloneSession(session) {
  return {
    ...session,
    context: session.context ? { ...session.context } : undefined,
    tokens: session.tokens ? { ...session.tokens } : undefined,
    model: session.model ? { ...session.model } : undefined,
    tasks: session.tasks ? {
      ...session.tasks,
      items: session.tasks.items.map((item) => ({ ...item })),
    } : undefined,
    attention: session.attention ? { ...session.attention } : null,
  };
}

function publicSession(session) {
  // Keep only documented fields in the shared snapshot.
  const result = {
    id: session.id,
    title: session.title,
    state: session.state,
  };
  if (session.model) result.model = session.model;
  if (session.context) result.context = session.context;
  if (session.tokens) result.tokens = session.tokens;
  if (session.tasks) result.tasks = session.tasks;
  if (session.activity) result.activity = session.activity;
  return result;
}

/**
 * A small stateful adapter helper.
 *
 *   const adapter = new StatusAdapter({ id: 'my-tool', name: 'My Tool' });
 *   adapter.upsertSession('s1', { title: 'Fix the bug', state: 'working' });
 *   adapter.close(); // writes offline
 *
 * heartbeat mode updates the file periodically so the UI can expire a crashed
 * adapter. session mode trusts `close()` / the final snapshot.
 */
export class StatusAdapter {
  constructor(options = {}) {
    if (!PROVIDER_ID_RE.test(options.id ?? '')) {
      throw new Error('StatusAdapter: options.id must match ^[a-z0-9][a-z0-9-]{0,63}$');
    }
    if (typeof options.name !== 'string' || !options.name.trim()) {
      throw new Error('StatusAdapter: options.name is required');
    }
    this.id = options.id;
    this.name = options.name.trim().slice(0, 80);
    this.home = resolveHome(options.env ?? process.env);
    if (options.home) this.home = path.resolve(options.home);
    this.liveness = options.liveness ?? { mode: 'heartbeat', ttlMs: 8000 };
    if (this.liveness.mode !== 'heartbeat' && this.liveness.mode !== 'session') {
      throw new Error('StatusAdapter: liveness.mode must be heartbeat or session');
    }
    this.heartbeatIntervalMs = options.heartbeatIntervalMs
      ?? (this.liveness.mode === 'heartbeat'
        ? Math.max(1000, Math.min(30000, Math.floor(this.liveness.ttlMs / 3)))
        : 0);
    this.autoHeartbeat = options.autoHeartbeat ?? (this.liveness.mode === 'heartbeat');
    this.onError = options.onError ?? (() => {});
    this.sessions = new Map();
    this._clock = options.clock ?? (() => Date.now());
    this._closed = false;
    this._lastChangeAt = this._clock();
    this._flushTimer = undefined;
    this._heartbeatTimer = undefined;
    this._warned = false;
    ensureHome(this.home);

    if (this.autoHeartbeat) {
      this._heartbeatTimer = setInterval(() => {
        if (!this._closed) this._flushSafely();
      }, this.heartbeatIntervalMs);
      this._heartbeatTimer.unref?.();
    }
  }

  _report(error) {
    if (this._warned) return;
    this._warned = true;
    try { this.onError(error); } catch { /* never let logging break the host */ }
  }

  _touch() {
    this._lastChangeAt = this._clock();
    this.scheduleFlush();
  }

  /** Coalesce bursts of events into one atomic file write. */
  scheduleFlush(delayMs = 40) {
    if (this._closed) return;
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = undefined;
      this._flushSafely();
    }, delayMs);
    this._flushTimer.unref?.();
  }

  _flushSafely() {
    try {
      return this.flush();
    } catch (error) {
      this._report(error);
      return undefined;
    }
  }

  /** Synchronously write the current snapshot. */
  flush() {
    if (this._closed) return undefined;
    return writeSnapshot(this.home, this.snapshot());
  }

  /** Write a heartbeat even when no session data changed. */
  heartbeat() {
    return this.flush();
  }

  _normalizeSession(id, input, existing) {
    const sessionId = String(id);
    const base = existing ? cloneSession(existing) : {
      id: sessionId,
      title: '',
      state: 'idle',
      attention: null,
      updatedAt: nowIso(this._clock()),
    };
    const patch = asObject(input) ?? {};
    const next = { ...base, ...patch, id: sessionId };
    next.updatedAt = nowIso(this._clock());
    if (patch.title !== undefined) next.title = truncateText(patch.title, 480);
    if (patch.activity !== undefined) next.activity = truncateText(patch.activity, 280);
    if (patch.state !== undefined) {
      if (!SESSION_STATES.includes(patch.state)) throw new Error(`Invalid session state: ${patch.state}`);
      next.state = patch.state;
    }
    if (patch.model !== undefined) {
      next.model = patch.model === null ? undefined : { ...asObject(patch.model) };
    }
    if (patch.context !== undefined) {
      next.context = patch.context === null ? undefined : { ...asObject(patch.context) };
    }
    if (patch.tokens !== undefined) {
      next.tokens = patch.tokens === null ? undefined : { ...asObject(patch.tokens) };
    }
    if (patch.tasks !== undefined) {
      next.tasks = patch.tasks === null ? undefined : structuredClone(patch.tasks);
    }
    if (next.tasks) {
      if (!Array.isArray(next.tasks.items)) next.tasks.items = [];
      next.tasks.items = next.tasks.items.slice(0, 200).map((item) => ({
        title: truncateText(item.title, 280),
        status: TASK_STATUSES.includes(item.status) ? item.status : 'pending',
      }));
      if (next.tasks.current !== undefined) next.tasks.current = truncateText(next.tasks.current, 280);
    }

    if (patch.attention === null) next.attention = null;
    else if (patch.attention !== undefined) next.attention = normalizeAttention(patch.attention, base.attention?.since);
    if (next.state === 'needs_user' && !next.attention) {
      next.attention = { kind: 'other', message: '需要用户操作', since: nowIso(this._clock()) };
    }
    if (next.state !== 'needs_user' && next.state !== 'error') next.attention = null;
    if (next.state === 'error' && patch.attention === undefined && !next.attention) next.attention = null;
    if (next.attention) next.attention = normalizeAttention(next.attention, base.attention?.since);
    if (!SESSION_STATES.includes(next.state)) next.state = 'idle';
    if (typeof next.title !== 'string') next.title = '';
    return next;
  }

  /** Create or update one session. Nested objects are replaced, not deep-merged. */
  upsertSession(id, patch = {}) {
    const next = this._normalizeSession(id, patch, this.sessions.get(String(id)));
    this.sessions.set(String(id), next);
    this._touch();
    return cloneSession(next);
  }

  updateSession(id, patch = {}) {
    return this.upsertSession(id, patch);
  }

  removeSession(id) {
    if (this.sessions.delete(String(id))) this._touch();
  }

  /** Mark a session as waiting for the user and expose the reason on the Dock. */
  setAttention(id, attention) {
    return this.upsertSession(id, { state: 'needs_user', attention });
  }

  /** Clear attention and move the session back to working or idle. */
  clearAttention(id, state = 'working') {
    if (state === 'needs_user') throw new Error('clearAttention requires a non-needs_user state');
    return this.upsertSession(id, { state, attention: null });
  }

  _aggregateState() {
    if (this.sessions.size === 0) return 'idle';
    const states = [...this.sessions.values()].map((session) => session.state);
    if (states.includes('needs_user')) return 'needs_user';
    if (states.includes('error')) return 'error';
    if (states.includes('working')) return 'working';
    return 'idle';
  }

  _primarySession() {
    const sessions = [...this.sessions.values()];
    if (sessions.length === 0) return undefined;
    return sessions.sort((a, b) => {
      const byState = statePriority(b.state) - statePriority(a.state);
      if (byState !== 0) return byState;
      // Prefer a real conversation over a subagent when the adapter tells us.
      const bySidechain = Number(Boolean(a.isSubagent)) - Number(Boolean(b.isSubagent));
      if (bySidechain !== 0) return bySidechain;
      return Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0);
    })[0];
  }

  snapshot() {
    const now = this._clock();
    if (this._closed) {
      return {
        schemaVersion: 1,
        provider: { id: this.id, name: this.name },
        state: 'offline',
        liveness: { ...this.liveness },
        heartbeatAt: nowIso(now),
        updatedAt: nowIso(this._lastChangeAt),
        attention: null,
        summary: { sessionCount: 0, workingCount: 0, waitingCount: 0 },
        session: null,
      };
    }
    const sessions = [...this.sessions.values()];
    const state = this._aggregateState();
    const primary = this._primarySession();
    const workingCount = sessions.filter((session) => session.state === 'working' || session.state === 'needs_user').length;
    const waitingCount = sessions.filter((session) => session.state === 'needs_user').length;
    return {
      schemaVersion: 1,
      provider: { id: this.id, name: this.name },
      state,
      liveness: { ...this.liveness },
      heartbeatAt: nowIso(now),
      updatedAt: nowIso(this._lastChangeAt),
      attention: primary?.attention ? { ...primary.attention } : null,
      summary: { sessionCount: sessions.length, workingCount, waitingCount },
      session: primary ? publicSession(primary) : null,
    };
  }

  /**
   * Stop heartbeats and publish an offline snapshot. Safe to call twice.
   * `close()` should be called from adapter shutdown hooks.
   */
  close() {
    if (this._closed) return;
    this._closed = true;
    if (this._flushTimer) { clearTimeout(this._flushTimer); this._flushTimer = undefined; }
    if (this._heartbeatTimer) { clearInterval(this._heartbeatTimer); this._heartbeatTimer = undefined; }
    try {
      writeSnapshot(this.home, this.snapshot());
    } catch (error) {
      this._report(error);
    }
  }
}

export function isKnownState(state) {
  return STATES.includes(state);
}
