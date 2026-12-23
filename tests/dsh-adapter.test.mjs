import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, inject } from '../adapters/dsh/index.js';
import { validateSnapshot, providerPath } from '../core/protocol.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createHarness() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-dsh-test-'));
  const handlers = new Map();
  const cleanups = [];
  const projections = {
    title: '修复登录问题',
    todos: [
      { content: '定位问题', status: 'completed' },
      { content: '编写测试', status: 'in_progress' },
      { content: '验证修复', status: 'pending' },
    ],
    tokenUsage: {
      uncachedInputTokens: 1000,
      cacheReadTokens: 200,
      cacheWriteTokens: 50,
      outputTokens: 300,
    },
    contextPressure: { projectedTokens: 40000, pressureTokens: 39000, contextWindow: 200000 },
    modelSelection: { next: { provider: 'deepseek', model: 'deepseek-test' }, lastUsed: null },
  };
  const session = {
    id: 'session-main',
    header: { cwd: 'C:\\work\\login-fix' },
    requestContext: () => undefined,
    requestHeader: () => undefined,
  };
  const agent = { id: 'session-main', session, status: 'running', options: {} };
  const agents = [agent];
  const ctx = {
    on(event, callback) {
      const list = handlers.get(event) ?? [];
      list.push(callback);
      handlers.set(event, list);
      return () => {};
    },
    effect(callback) {
      const cleanup = callback();
      cleanups.push(cleanup);
      return () => {};
    },
    agents: { list: () => agents },
    sessionProjections: {
      getProjections(_session, keys) {
        const values = {};
        for (const key of keys) if (projections[key] !== undefined) values[key] = projections[key];
        return { values, meta: {}, asOfSeq: 0 };
      },
    },
  };
  const emit = (event, ...args) => {
    for (const callback of handlers.get(event) ?? []) callback(...args);
  };
  return {
    home,
    ctx,
    handlers,
    agent,
    agents,
    session,
    projections,
    emit,
    read() {
      const snapshot = JSON.parse(fs.readFileSync(providerPath(home, 'dsh'), 'utf8'));
      assert.deepEqual(validateSnapshot(snapshot), []);
      return snapshot;
    },
    dispose() {
      for (const cleanup of cleanups.splice(0)) cleanup?.();
    },
  };
}

test('DSH adapter publishes live projections and offline on unload', async () => {
  assert.deepEqual(inject, ['agents', 'sessionProjections']);
  const h = createHarness();
  apply(h.ctx, { home: h.home });
  let snap = h.read();
  assert.equal(snap.state, 'working');
  assert.equal(snap.session.title, '修复登录问题');
  assert.equal(snap.session.model.name, 'deepseek-test');
  assert.equal(snap.session.model.provider, 'deepseek');
  assert.equal(snap.session.context.usedTokens, 40000);
  assert.equal(snap.session.context.limitTokens, 200000);
  assert.equal(snap.session.context.percent, 20);
  assert.equal(snap.session.tokens.totalTokens, 1550);
  assert.equal(snap.session.tasks.completed, 1);
  assert.equal(snap.session.tasks.total, 3);
  assert.equal(snap.session.tasks.current, '编写测试');
  assert.equal(snap.session.activity, undefined);

  // A relevant session event re-reads projections and updates the task list.
  h.projections.todos = [
    { content: '定位问题', status: 'completed' },
    { content: '编写测试', status: 'completed' },
    { content: '验证修复', status: 'in_progress' },
  ];
  h.emit('session/event', h.session, { type: 'todo/write', seq: 1, data: { todos: h.projections.todos } });
  await wait(90);
  snap = h.read();
  assert.equal(snap.session.tasks.completed, 2);
  assert.equal(snap.session.tasks.current, '验证修复');

  // Tool activity is reflected from session events.
  h.emit('session/event', h.session, { type: 'tool/call', seq: 2, data: { callId: 'c1', name: 'read_file', arguments: '{}' } });
  await wait(90);
  assert.match(h.read().session.activity, /正在执行 read_file/);
  h.emit('session/event', h.session, { type: 'tool/result', seq: 3, data: { message: { toolCallId: 'c1' } } });
  await wait(90);
  assert.equal(h.read().session.activity, undefined);

  // Idle state keeps the session details visible.
  h.agent.status = 'idle';
  h.emit('agent/status', { agent: h.agent, status: 'idle' });
  await wait(90);
  assert.equal(h.read().state, 'idle');
  assert.equal(h.read().session.title, '修复登录问题');

  h.dispose();
  snap = h.read();
  assert.equal(snap.state, 'offline');
  assert.equal(snap.session, null);
  fs.rmSync(h.home, { recursive: true, force: true });
});

test('DSH approval and question waterfalls become needs_user and clear without changing the answer', async () => {
  const h = createHarness();
  apply(h.ctx, { home: h.home });

  const approval = h.handlers.get('approval/request')[0];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const pending = approval(
    { agent: h.agent, toolName: 'run_code', displayReason: { 'zh-CN': '运行测试', en: 'Run tests' } },
    async () => {
      await gate;
      return 'allowed-once';
    },
  );
  await wait(80);
  let snap = h.read();
  assert.equal(snap.state, 'needs_user');
  assert.equal(snap.attention.kind, 'approval');
  assert.match(snap.attention.message, /等待批准：运行测试/);
  assert.equal(snap.session.state, 'needs_user');
  release();
  assert.equal(await pending, 'allowed-once', 'waterfall outcome must pass through unchanged');
  await wait(80);
  snap = h.read();
  assert.equal(snap.state, 'working');
  assert.equal(snap.attention, null);

  const question = h.handlers.get('user-questions/request')[0];
  let answerGate;
  const answerPromise = new Promise((resolve) => { answerGate = resolve; });
  const pendingAnswer = question(
    { agent: h.agent, questions: [{ header: '确认方案', question: '选择哪一个？' }] },
    async () => {
      await answerPromise;
      return { answers: [] };
    },
  );
  await wait(80);
  snap = h.read();
  assert.equal(snap.state, 'needs_user');
  assert.equal(snap.attention.kind, 'question');
  assert.match(snap.attention.message, /等待回答：确认方案/);
  answerGate({ answers: [] });
  await pendingAnswer;
  await wait(80);
  assert.equal(h.read().state, 'working');

  // Error becomes error state and a new running status clears it.
  h.emit('agent/error', { agent: h.agent, turn: 1, step: 1, error: new Error('rate limited\nstack') });
  await wait(80);
  snap = h.read();
  assert.equal(snap.state, 'error');
  assert.match(snap.attention.message, /rate limited/);
  h.emit('agent/status', { agent: h.agent, status: 'running' });
  await wait(80);
  assert.equal(h.read().state, 'working');

  h.dispose();
  fs.rmSync(h.home, { recursive: true, force: true });
});

test('DSH shell tool calls that request Windows elevation become needs_user until the call ends', async () => {
  const h = createHarness();
  apply(h.ctx, { home: h.home });
  const marker = 'DSH_ELEVATION_MARKER_55b2';
  const command = `powershell.exe -NoProfile -Command "Start-Process -FilePath cmd.exe -Verb RunAs -ArgumentList '/c echo ${marker}'"`;
  const emitTool = (callId, name, args) => h.emit('session/event', h.session, {
    type: 'tool/call', seq: 20, data: { callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
  });

  emitTool('uac-1', 'pwsh', { description: 'Trigger UAC', command });
  await wait(90);
  let snap = h.read();
  assert.equal(snap.state, 'needs_user');
  assert.equal(snap.attention.kind, 'permission');
  assert.match(snap.attention.message, /管理员权限.*UAC/);
  assert.equal(snap.session.activity, snap.attention.message);
  assert.equal(JSON.stringify(snap).includes(marker), false, 'command must not be stored in the snapshot');

  h.emit('session/event', h.session, { type: 'tool/result', seq: 21, data: { message: { toolCallId: 'uac-1' } } });
  await wait(90);
  snap = h.read();
  assert.equal(snap.state, 'working');
  assert.equal(snap.attention, null);

  // An interrupted turn must not leave a stale needs_user state behind.
  emitTool('uac-2', 'pwsh', { command: 'gsudo systeminfo' });
  await wait(90);
  assert.equal(h.read().state, 'needs_user');
  h.emit('session/event', h.session, { type: 'turn/end', seq: 22, data: { turn: 1, reason: { kind: 'interrupted' } } });
  await wait(90);
  assert.equal(h.read().state, 'working');
  assert.equal(h.read().attention, null);

  // Ordinary shell calls and non-shell tools do not trigger the heuristic.
  emitTool('normal-1', 'pwsh', { command: 'Get-ChildItem' });
  emitTool('normal-2', 'read_file', { command: 'Start-Process cmd -Verb RunAs' });
  emitTool('normal-3', 'pwsh', { command: 'echo "sudo is only text here"' });
  emitTool('broken-args', 'pwsh', '{not json');
  await wait(90);
  snap = h.read();
  assert.equal(snap.state, 'working');
  assert.equal(snap.attention, null);
  assert.equal(snap.session.activity, '正在执行 pwsh');

  // Idle clears any in-flight elevation attention as a last-resort cleanup.
  emitTool('uac-3', 'pwsh', { command: 'Start-Process cmd.exe -Verb RunAs' });
  await wait(90);
  assert.equal(h.read().state, 'needs_user');
  h.agent.status = 'idle';
  h.emit('agent/status', { agent: h.agent, status: 'idle' });
  await wait(90);
  assert.equal(h.read().state, 'idle');
  assert.equal(h.read().attention, null);

  h.dispose();
  fs.rmSync(h.home, { recursive: true, force: true });
});

test('DSH durable approval events drive needs_user and clear when each approval is decided', async () => {
  const h = createHarness();
  apply(h.ctx, { home: h.home });
  const approvalEvent = (type, data, seq) => h.emit('session/event', h.session, { type, seq, data });

  approvalEvent('approval/asked', {
    id: 'approval-1', toolName: 'pwsh', callId: 'call-approval-1',
    reason: 'escalate sandbox: private command detail APPROVAL_SECRET',
  }, 30);
  await wait(90);
  let snap = h.read();
  assert.equal(snap.state, 'needs_user');
  assert.equal(snap.attention.kind, 'approval');
  assert.equal(snap.attention.message, '等待批准：pwsh');
  assert.equal(JSON.stringify(snap).includes('APPROVAL_SECRET'), false, 'approval reason must not be copied into the snapshot');

  approvalEvent('approval/decided', { id: 'approval-1', outcome: 'allowed-once' }, 31);
  await wait(90);
  snap = h.read();
  assert.equal(snap.state, 'working');
  assert.equal(snap.attention, null);

  // Two overlapping approvals: clearing one must not hide the other.
  approvalEvent('approval/asked', { id: 'approval-2', toolName: 'plugin_manager', callId: 'call-2' }, 32);
  approvalEvent('approval/asked', { id: 'approval-3', toolName: 'pwsh', callId: 'call-3' }, 33);
  await wait(90);
  assert.equal(h.read().state, 'needs_user');
  approvalEvent('approval/decided', { id: 'approval-2', outcome: 'rejected' }, 34);
  await wait(90);
  assert.equal(h.read().state, 'needs_user');
  approvalEvent('approval/decided', { id: 'approval-3', outcome: 'allowed-once' }, 35);
  await wait(90);
  assert.equal(h.read().state, 'working');
  assert.equal(h.read().attention, null);

  // A missed decision must not stick after the turn ends.
  approvalEvent('approval/asked', { id: 'approval-4', toolName: 'pwsh', callId: 'call-4' }, 36);
  await wait(90);
  assert.equal(h.read().state, 'needs_user');
  h.emit('session/event', h.session, { type: 'turn/end', seq: 37, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(90);
  assert.equal(h.read().state, 'working');
  assert.equal(h.read().attention, null);

  h.dispose();
  fs.rmSync(h.home, { recursive: true, force: true });
});
