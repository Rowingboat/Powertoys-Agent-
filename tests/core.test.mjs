import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateSnapshot,
  effectiveState,
  isHeartbeatExpired,
  resolveHome,
  stateLabel,
  providerPath,
} from '../core/protocol.mjs';
import {
  readSelection,
  readSnapshot,
  writeSelection,
  ensureHome,
  atomicWriteJson,
} from '../core/store.mjs';
import { StatusAdapter } from '../core/adapter-sdk.mjs';

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-dock-'));
}

function adapter(home, extra = {}) {
  return new StatusAdapter({
    id: 'demo',
    name: 'Demo Tool',
    home,
    liveness: { mode: 'session' },
    autoHeartbeat: false,
    ...extra,
  });
}

test('resolveHome uses override, LOCALAPPDATA, then user local app data', () => {
  assert.equal(resolveHome({ AGENT_STATUS_DOCK_HOME: 'C:/custom' }), path.resolve('C:/custom'));
  assert.match(resolveHome({ LOCALAPPDATA: 'C:/Local' }), /AgentStatusDock$/);
});

test('new adapter is idle and produces a valid snapshot', () => {
  const home = tempHome();
  const a = adapter(home);
  const snap = a.snapshot();
  assert.equal(snap.state, 'idle');
  assert.equal(snap.session, null);
  assert.deepEqual(validateSnapshot(snap), []);
  a.close();
});

test('working session publishes title/model/context/tokens/tasks', () => {
  const home = tempHome();
  const a = adapter(home);
  a.upsertSession('s1', {
    title: 'Fix the login flow',
    state: 'working',
    model: { name: 'deepseek-v4', provider: 'deepseek' },
    context: { usedTokens: 64000, limitTokens: 200000, percent: 32, estimated: true },
    tokens: {
      totalTokens: 1000,
      uncachedInputTokens: 500,
      cacheReadTokens: 100,
      cacheWriteTokens: 50,
      outputTokens: 350,
    },
    tasks: {
      completed: 1,
      total: 3,
      inProgress: 1,
      current: 'Write tests',
      items: [
        { title: 'Investigate', status: 'completed' },
        { title: 'Write tests', status: 'in_progress' },
        { title: 'Ship', status: 'pending' },
      ],
    },
    activity: 'run_code',
  });
  a.flush();
  const snap = readSnapshot(home, 'demo');
  assert.equal(snap.state, 'working');
  assert.equal(snap.session.title, 'Fix the login flow');
  assert.equal(snap.session.tasks.current, 'Write tests');
  assert.deepEqual(validateSnapshot(snap), []);
  a.close();
  assert.equal(readSnapshot(home, 'demo').state, 'offline');
  assert.equal(readSnapshot(home, 'demo').session, null);
});

test('attention turns the provider into needs_user and is cleared explicitly', () => {
  const home = tempHome();
  const a = adapter(home);
  a.upsertSession('s1', { title: 'Task', state: 'working' });
  a.setAttention('s1', { kind: 'approval', message: '等待批准：run_code' });
  let snap = a.snapshot();
  assert.equal(snap.state, 'needs_user');
  assert.equal(snap.attention.kind, 'approval');
  assert.equal(snap.session.state, 'needs_user');
  assert.deepEqual(validateSnapshot(snap), []);
  a.clearAttention('s1', 'working');
  snap = a.snapshot();
  assert.equal(snap.state, 'working');
  assert.equal(snap.attention, null);
  a.close();
});

test('aggregation priority: needs_user > error > working > idle; active session wins', () => {
  const home = tempHome();
  const a = adapter(home);
  a.upsertSession('idle-session', { title: 'Idle one', state: 'idle' });
  a.upsertSession('working-session', { title: 'Working one', state: 'working' });
  assert.equal(a.snapshot().state, 'working');
  assert.equal(a.snapshot().session.id, 'working-session');
  a.upsertSession('error-session', { title: 'Broken one', state: 'error', activity: 'API error' });
  assert.equal(a.snapshot().state, 'error');
  a.setAttention('idle-session', { kind: 'question', message: '等待回答' });
  assert.equal(a.snapshot().state, 'needs_user');
  assert.equal(a.snapshot().session.id, 'idle-session');
  assert.equal(a.snapshot().summary.waitingCount, 1);
  a.close();
});

test('removing the last session returns to idle while the adapter lives', () => {
  const home = tempHome();
  const a = adapter(home);
  a.upsertSession('s1', { title: 'Task', state: 'working' });
  a.removeSession('s1');
  assert.equal(a.snapshot().state, 'idle');
  assert.equal(a.snapshot().summary.sessionCount, 0);
  a.close();
});

test('heartbeat expiry turns a stale snapshot offline; session mode does not expire', () => {
  const now = Date.parse('2026-12-23T12:00:00.000Z');
  const snapshot = {
    schemaVersion: 1,
    provider: { id: 'dsh', name: 'DSH' },
    state: 'working',
    liveness: { mode: 'heartbeat', ttlMs: 8000 },
    heartbeatAt: new Date(now - 1000).toISOString(),
    updatedAt: new Date(now - 1000).toISOString(),
    attention: null,
    summary: { sessionCount: 1, workingCount: 1, waitingCount: 0 },
    session: { id: 's1', title: 'Task', state: 'working' },
  };
  assert.equal(effectiveState(snapshot, now), 'working');
  assert.equal(effectiveState(snapshot, now + 8999), 'working');
  assert.equal(effectiveState(snapshot, now + 9001), 'offline');
  assert.equal(effectiveState(snapshot, now + 11001), 'offline');
  assert.equal(isHeartbeatExpired(snapshot, now + 11001), true);
  assert.equal(isHeartbeatExpired(snapshot, now + 1000), false);
  snapshot.liveness = { mode: 'session' };
  snapshot.heartbeatAt = new Date(now - 86400000).toISOString();
  assert.equal(effectiveState(snapshot, now), 'working');
  assert.equal(isHeartbeatExpired(snapshot, now), false);
});

test('validator reports malformed fields with useful paths', () => {
  const bad = {
    schemaVersion: 2,
    provider: { id: 'Bad ID', name: '' },
    state: 'busy',
    liveness: { mode: 'heartbeat', ttlMs: 50 },
    heartbeatAt: 'yesterday',
    attention: null,
    session: {
      id: '',
      title: 4,
      state: 'sleeping',
      tasks: { items: [{ title: '', status: 'done' }] },
    },
  };
  const errors = validateSnapshot(bad);
  assert.ok(errors.length >= 8);
  assert.ok(errors.some((e) => e.startsWith('provider.id')));
  assert.ok(errors.some((e) => e.startsWith('session.tasks.items[0].status')));
  assert.equal(stateLabel('needs_user'), '需要操作');
});

test('needs_user without attention is rejected by the protocol validator', () => {
  const snap = adapter(tempHome()).snapshot();
  snap.state = 'needs_user';
  snap.session = { id: 's', title: 't', state: 'needs_user' };
  const errors = validateSnapshot(snap);
  assert.ok(errors.some((e) => e.startsWith('attention')));
});

test('selection is validated and persisted atomically', () => {
  const home = tempHome();
  ensureHome(home);
  assert.equal(readSelection(home), undefined);
  writeSelection(home, 'claude-code');
  assert.equal(readSelection(home), 'claude-code');
  assert.throws(() => writeSelection(home, '../evil'), /Invalid provider id/);
});

test('atomic write leaves valid JSON and no temp files', () => {
  const home = tempHome();
  const file = path.join(home, 'providers', 'x.json');
  atomicWriteJson(file, { ok: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ok: true });
  const leftovers = fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('default heartbeat mode writes a heartbeat timestamp', () => {
  const home = tempHome();
  const a = new StatusAdapter({
    id: 'beat',
    name: 'Beat',
    home,
    liveness: { mode: 'heartbeat', ttlMs: 3000 },
    heartbeatIntervalMs: 1000,
    autoHeartbeat: false,
  });
  a.flush();
  const snap = readSnapshot(home, 'beat');
  assert.equal(snap.liveness.mode, 'heartbeat');
  assert.equal(snap.liveness.ttlMs, 3000);
  assert.ok(Date.parse(snap.heartbeatAt) <= Date.now());
  a.close();
  assert.equal(fs.existsSync(providerPath(home, 'beat')), true);
});

