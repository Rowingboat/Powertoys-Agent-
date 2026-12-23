// Agent Status Dock - protocol v1, shared by all adapters and validation tools.
import os from 'node:os';
import path from 'node:path';

export const SCHEMA_VERSION = 1;
export const STATES = Object.freeze(['offline', 'idle', 'working', 'needs_user', 'error']);
export const SESSION_STATES = Object.freeze(['idle', 'working', 'needs_user', 'error']);
export const TASK_STATUSES = Object.freeze(['pending', 'in_progress', 'completed']);
export const ATTENTION_KINDS = Object.freeze(['approval', 'permission', 'question', 'plan_review', 'error', 'other']);
export const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const BUILTIN_PROVIDERS = Object.freeze({
  dsh: Object.freeze({ id: 'dsh', name: 'DSH', glyph: '\uE895' }),
  'claude-code': Object.freeze({ id: 'claude-code', name: 'Claude Code', glyph: '\uE895' }),
});

/** Resolve the shared IPC directory. Adapters and the UI must use the same value. */
export function resolveHome(env = process.env) {
  if (env.AGENT_STATUS_DOCK_HOME) return path.resolve(env.AGENT_STATUS_DOCK_HOME);
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'AgentStatusDock');
}

export function providersDir(home) {
  return path.join(home, 'providers');
}

export function selectionPath(home) {
  return path.join(home, 'selection.json');
}

export function providerPath(home, id) {
  return path.join(providersDir(home), `${id}.json`);
}

export function nowIso(now = Date.now()) {
  return new Date(now).toISOString();
}

export function truncateText(value, max = 240) {
  if (value === null || value === undefined) return '';
  // Collapse whitespace and drop control characters except ordinary spaces.
  const text = String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidDate(value) {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

function validCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Validate a snapshot's shape and semantics. Returns an array of error strings.
 * The schema is intentionally small so any language can implement a producer.
 */
export function validateSnapshot(s) {
  const errors = [];
  const add = (condition, message) => {
    if (!condition) errors.push(message);
  };

  if (!isObject(s)) return ['snapshot: must be an object'];
  add(s.schemaVersion === SCHEMA_VERSION, `schemaVersion: must be ${SCHEMA_VERSION}`);

  if (!isObject(s.provider)) {
    errors.push('provider: must be an object');
  } else {
    add(typeof s.provider.id === 'string' && PROVIDER_ID_RE.test(s.provider.id),
      'provider.id: must match ^[a-z0-9][a-z0-9-]{0,63}$');
    add(typeof s.provider.name === 'string' && s.provider.name.trim().length > 0 && s.provider.name.length <= 80,
      'provider.name: must be a non-empty string of at most 80 characters');
  }

  add(STATES.includes(s.state), `state: must be one of ${STATES.join(', ')}`);
  add(isValidDate(s.heartbeatAt), 'heartbeatAt: must be an ISO 8601 timestamp');
  if (s.updatedAt !== undefined) add(isValidDate(s.updatedAt), 'updatedAt: must be an ISO 8601 timestamp');

  if (!isObject(s.liveness)) {
    errors.push('liveness: must be an object');
  } else if (s.liveness.mode === 'heartbeat') {
    add(Number.isInteger(s.liveness.ttlMs) && s.liveness.ttlMs >= 1000 && s.liveness.ttlMs <= 86400000,
      'liveness.ttlMs: must be an integer between 1000 and 86400000');
  } else if (s.liveness.mode !== 'session') {
    errors.push('liveness.mode: must be "heartbeat" or "session"');
  }

  if (s.attention !== undefined && s.attention !== null) {
    add(isObject(s.attention), 'attention: must be null or an object');
    if (isObject(s.attention)) {
      add(ATTENTION_KINDS.includes(s.attention.kind), `attention.kind: must be one of ${ATTENTION_KINDS.join(', ')}`);
      if (s.attention.message !== undefined) {
        add(typeof s.attention.message === 'string' && s.attention.message.length <= 500,
          'attention.message: must be a string of at most 500 characters');
      }
      if (s.attention.since !== undefined) add(isValidDate(s.attention.since), 'attention.since: must be an ISO 8601 timestamp');
    }
  }
  add(s.state !== 'needs_user' || (isObject(s.attention) && ATTENTION_KINDS.includes(s.attention.kind)),
    'attention: required with a valid kind when state is needs_user');

  if (s.summary !== undefined) {
    add(isObject(s.summary), 'summary: must be an object when present');
    if (isObject(s.summary)) {
      for (const key of ['sessionCount', 'workingCount', 'waitingCount']) {
        if (s.summary[key] !== undefined) add(validCount(s.summary[key]), `summary.${key}: must be a non-negative number`);
      }
    }
  }

  if (s.session !== undefined && s.session !== null) {
    const session = s.session;
    add(isObject(session), 'session: must be null or an object');
    if (isObject(session)) {
      add(typeof session.id === 'string' && session.id.length > 0 && session.id.length <= 200,
        'session.id: must be a non-empty string of at most 200 characters');
      add(typeof session.title === 'string' && session.title.length <= 500,
        'session.title: must be a string of at most 500 characters');
      add(SESSION_STATES.includes(session.state),
        `session.state: must be one of ${SESSION_STATES.join(', ')}`);
      if (session.activity !== undefined) {
        add(typeof session.activity === 'string' && session.activity.length <= 300,
          'session.activity: must be a string of at most 300 characters');
      }
      if (session.model !== undefined) {
        add(isObject(session.model), 'session.model: must be an object when present');
        if (isObject(session.model)) {
          add(typeof session.model.name === 'string' && session.model.name.length > 0 && session.model.name.length <= 200,
            'session.model.name: must be a non-empty string of at most 200 characters');
          if (session.model.provider !== undefined) {
            add(typeof session.model.provider === 'string' && session.model.provider.length <= 100,
              'session.model.provider: must be a string of at most 100 characters');
          }
        }
      }
      if (session.context !== undefined) {
        add(isObject(session.context), 'session.context: must be an object when present');
        if (isObject(session.context)) {
          for (const key of ['usedTokens', 'limitTokens', 'percent']) {
            if (session.context[key] !== undefined) add(validCount(session.context[key]), `session.context.${key}: must be a non-negative number`);
          }
          if (session.context.estimated !== undefined) add(typeof session.context.estimated === 'boolean', 'session.context.estimated: must be a boolean');
        }
      }
      if (session.tokens !== undefined) {
        add(isObject(session.tokens), 'session.tokens: must be an object when present');
        if (isObject(session.tokens)) {
          for (const [key, value] of Object.entries(session.tokens)) {
            add(validCount(value), `session.tokens.${key}: must be a non-negative number`);
          }
        }
      }
      if (session.tasks !== undefined) {
        const tasks = session.tasks;
        add(isObject(tasks), 'session.tasks: must be an object when present');
        if (isObject(tasks)) {
          for (const key of ['completed', 'total', 'inProgress']) {
            if (tasks[key] !== undefined) add(validCount(tasks[key]), `session.tasks.${key}: must be a non-negative number`);
          }
          if (tasks.current !== undefined) add(typeof tasks.current === 'string' && tasks.current.length <= 300, 'session.tasks.current: invalid');
          add(Array.isArray(tasks.items), 'session.tasks.items: must be an array');
          if (Array.isArray(tasks.items)) {
            add(tasks.items.length <= 200, 'session.tasks.items: at most 200 entries');
            for (const [index, item] of tasks.items.entries()) {
              add(isObject(item), `session.tasks.items[${index}]: must be an object`);
              if (isObject(item)) {
                add(typeof item.title === 'string' && item.title.length > 0 && item.title.length <= 300,
                  `session.tasks.items[${index}].title: must be a non-empty string of at most 300 characters`);
                add(TASK_STATUSES.includes(item.status), `session.tasks.items[${index}].status: invalid`);
              }
            }
          }
        }
      }
    }
  }

  return errors;
}

export function assertValidSnapshot(snapshot) {
  const errors = validateSnapshot(snapshot);
  if (errors.length > 0) throw new Error(`Invalid Agent Status snapshot:\n- ${errors.join('\n- ')}`);
  return snapshot;
}

/**
 * Return the state the UI should display. Heartbeat snapshots that stopped
 * updating become offline after their TTL + a small grace period.
 */
export function effectiveState(snapshot, now = Date.now(), graceMs = 2000) {
  if (snapshot?.liveness?.mode === 'heartbeat') {
    const beat = Date.parse(snapshot.heartbeatAt);
    if (!Number.isFinite(beat)) return 'offline';
    if (now > beat + snapshot.liveness.ttlMs + graceMs) return 'offline';
  }
  return STATES.includes(snapshot?.state) ? snapshot.state : 'offline';
}

export function isHeartbeatExpired(snapshot, now = Date.now(), graceMs = 2000) {
  return snapshot?.liveness?.mode === 'heartbeat'
    && !(now <= Date.parse(snapshot.heartbeatAt) + snapshot.liveness.ttlMs + graceMs);
}

export function stateLabel(state) {
  switch (state) {
    case 'idle': return '空闲';
    case 'working': return '工作中';
    case 'needs_user': return '需要操作';
    case 'error': return '出错';
    default: return '未启动';
  }
}

export function statePriority(state) {
  switch (state) {
    case 'needs_user': return 4;
    case 'error': return 3;
    case 'working': return 2;
    case 'idle': return 1;
    default: return 0;
  }
}

export function emptySummary() {
  return { sessionCount: 0, workingCount: 0, waitingCount: 0 };
}
