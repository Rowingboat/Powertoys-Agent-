#!/usr/bin/env node
// Claude Code hook adapter for the Agent Status Dock.
// Observes hook JSON on stdin, updates per-session state, and writes the shared
// provider snapshot. It always exits 0 and prints nothing, so it never makes a
// permission or Stop decision on Claude's behalf.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StatusAdapter } from '../../core/adapter-sdk.mjs';
import { nowIso, resolveHome, truncateText } from '../../core/protocol.mjs';
import {
  atomicWriteJson,
  ensureHome,
  writeOfflineSnapshot,
  writeSnapshot,
} from '../../core/store.mjs';

const ADAPTER_ID = 'claude-code';
const ADAPTER_NAME = 'Claude Code';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCK_STALE_MS = 15000;
const LOCK_WAIT_MS = 2500;

function adapterDirs(home) {
  const root = path.join(home, 'adapters', ADAPTER_ID);
  return { root, sessions: path.join(root, 'sessions'), lock: path.join(root, 'state.lock') };
}

function sessionFileName(sessionId) {
  return `${crypto.createHash('sha1').update(sessionId).digest('hex')}.json`;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(lockPath, fn) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, `${process.pid} ${nowIso()}\n`);
      fs.closeSync(fd);
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') return fn(); // filesystem without exclusive create: best effort
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch { /* lock disappeared; retry */ }
      if (Date.now() > deadline) throw new Error('Agent Status hook state lock timed out');
      sleepSync(20);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* best effort */ }
  }
}

function readSessionFile(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && typeof value.id === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function listSessionFiles(sessionsDir) {
  let names;
  try { names = fs.readdirSync(sessionsDir); } catch { return []; }
  return names.filter((name) => name.endsWith('.json')).map((name) => path.join(sessionsDir, name));
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function newTranscript(transcriptPath) {
  return {
    path: transcriptPath,
    offset: 0,
    lineCount: 0,
    usageById: {},
    lastAssistantId: null,
    tokens: null,
    contextUsed: null,
    model: null,
    title: null,
  };
}

/**
 * Incrementally scan complete JSONL lines appended since the last hook call.
 * We only retain usage numbers, model ids and the AI-generated title; no
 * conversation text is copied into our state.
 */
function scanTranscript(transcriptPath, session) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return;
  if (!session.transcript || session.transcript.path !== transcriptPath) {
    session.transcript = newTranscript(transcriptPath);
  }
  const t = session.transcript;
  let size;
  try { size = fs.statSync(transcriptPath).size; } catch { return; }
  if (!Number.isFinite(size) || size <= t.offset) {
    if (size < t.offset) {
      session.transcript = newTranscript(transcriptPath);
      // The file was truncated or replaced: rescan it from the beginning.
      scanTranscript(transcriptPath, session);
    } else finalizeTranscript(session.transcript);
    return;
  }

  let fd;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const length = size - t.offset;
    const buffer = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buffer, 0, length, t.offset);
    const chunk = buffer.subarray(0, bytesRead);
    const lastNewline = chunk.lastIndexOf(0x0a);
    if (lastNewline < 0) return; // an incomplete line will be retried next event
    const ready = chunk.subarray(0, lastNewline + 1).toString('utf8');
    t.offset += lastNewline + 1;

    for (const rawLine of ready.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      t.lineCount += 1;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      if (!record || typeof record !== 'object') continue;

      const title = record.type === 'ai-title' ? record.aiTitle
        : (typeof record.customTitle === 'string' ? record.customTitle : undefined);
      if (typeof title === 'string' && title.trim()) t.title = truncateText(title.trim(), 480);

      if (record.type === 'assistant' && record.isSidechain !== true) {
        const message = record.message;
        if (!message || typeof message !== 'object') continue;
        if (typeof message.model === 'string' && message.model.trim()) t.model = truncateText(message.model.trim(), 180);
        const usage = message.usage;
        if (usage && typeof usage === 'object') {
          const key = typeof message.id === 'string' && message.id ? message.id : `line-${t.lineCount}`;
          t.usageById[key] = {
            input: number(usage.input_tokens),
            cacheWrite: number(usage.cache_creation_input_tokens),
            cacheRead: number(usage.cache_read_input_tokens),
            output: number(usage.output_tokens),
            reasoning: number(usage.output_tokens_details?.thinking_tokens),
          };
          t.lastAssistantId = key;
        }
      }
    }
  } catch {
    // A transient read failure must never disturb Claude Code.
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
  finalizeTranscript(t);
}

function finalizeTranscript(t) {
  const totals = {
    uncachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
  let count = 0;
  for (const u of Object.values(t.usageById ?? {})) {
    totals.uncachedInputTokens += number(u.input);
    totals.cacheReadTokens += number(u.cacheRead);
    totals.cacheWriteTokens += number(u.cacheWrite);
    totals.outputTokens += number(u.output);
    totals.reasoningTokens += number(u.reasoning);
    count += 1;
  }
  if (count > 0) {
    t.tokens = { ...totals, totalTokens: totals.uncachedInputTokens + totals.cacheReadTokens + totals.cacheWriteTokens + totals.outputTokens };
    const last = t.lastAssistantId ? t.usageById[t.lastAssistantId] : undefined;
    if (last) t.contextUsed = last.input + last.cacheRead + last.cacheWrite + last.output;
  }
}

function newSession(sessionId, input) {
  const now = nowIso();
  return {
    id: sessionId,
    state: 'idle',
    attention: null,
    activity: null,
    title: null,
    fallbackTitle: null,
    model: null,
    contextWindowLimit: null,
    tasks: { source: null, items: [] },
    transcript: null,
    createdAt: now,
    updatedAt: now,
    cwd: typeof input?.cwd === 'string' ? input.cwd : undefined,
  };
}

function taskSummary(tasks) {
  const raw = Array.isArray(tasks?.items) ? tasks.items : [];
  const items = raw.slice(0, 200).map((item) => ({
    title: truncateText(item.title ?? '', 280),
    status: ['pending', 'in_progress', 'completed'].includes(item.status) ? item.status : 'pending',
  })).filter((item) => item.title.length > 0);
  if (items.length === 0) return undefined;
  const completed = items.filter((item) => item.status === 'completed').length;
  const inProgress = items.filter((item) => item.status === 'in_progress').length;
  const current = items.find((item) => item.status === 'in_progress')?.title
    ?? items.find((item) => item.status === 'pending')?.title;
  return { completed, total: items.length, inProgress, ...(current ? { current } : {}), items };
}

function normalizeTaskStatus(status) {
  if (status === 'in_progress' || status === 'completed' || status === 'pending') return status;
  if (status === 'inProgress') return 'in_progress';
  if (status === 'done') return 'completed';
  return undefined;
}

function taskContainer(state) {
  if (!state.tasks || typeof state.tasks !== 'object') state.tasks = { source: null, items: [] };
  if (!Array.isArray(state.tasks.items)) state.tasks.items = [];
  return state.tasks;
}

function replaceWithTodoWrite(state, toolInput) {
  const todos = Array.isArray(toolInput?.todos) ? toolInput.todos : [];
  state.tasks = {
    source: 'todo_write',
    items: todos.slice(0, 200).map((todo) => ({
      title: truncateText(todo?.content ?? todo?.title ?? '', 280),
      status: normalizeTaskStatus(todo?.status) ?? 'pending',
    })).filter((task) => task.title.length > 0),
  };
}

function ensureTaskTools(state) {
  if (state.tasks?.source !== 'task_tools') state.tasks = { source: 'task_tools', items: [] };
  return taskContainer(state);
}

function addOrUpdateTask(state, taskId, title, status) {
  if (!taskId) return;
  const tasks = ensureTaskTools(state);
  let existing = tasks.items.find((item) => item.id === taskId);
  if (!existing) {
    existing = { id: taskId, title: truncateText(title || taskId, 280), status: 'pending' };
    tasks.items.push(existing);
  }
  if (title) existing.title = truncateText(title, 280);
  if (status) existing.status = status;
  if (tasks.items.length > 200) tasks.items = tasks.items.slice(-200);
}

function taskUpdate(state, toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return;
  const taskId = String(toolInput.taskId ?? toolInput.task_id ?? toolInput.id ?? '');
  if (!taskId) return;
  const rawStatus = String(toolInput.status ?? '');
  if (rawStatus === 'deleted') {
    const tasks = taskContainer(state);
    tasks.items = tasks.items.filter((item) => item.id !== taskId);
    return;
  }
  const status = normalizeTaskStatus(rawStatus);
  const title = typeof toolInput.subject === 'string' ? toolInput.subject : undefined;
  if (status || title) addOrUpdateTask(state, taskId, title, status);
}

function addAttention(state, kind, message) {
  state.state = 'needs_user';
  state.attention = { kind, message: truncateText(message, 240), since: nowIso() };
  state.activity = state.attention.message;
}

function clearAttention(state, stateName = 'working') {
  state.attention = null;
  state.state = stateName;
  state.activity = null;
}

/**
 * Windows UAC is a desktop prompt outside Claude Code's hook system. A Bash
 * command that asks for elevation therefore produces no further hook event
 * while it waits for the user. Recognise the common explicit elevation forms
 * in the tool input at PreToolUse so the Dock can show "needs user" until the
 * tool call returns. The command text itself is never copied to our state.
 */
function requestsWindowsElevation(tool, toolInput) {
  if (tool !== 'Bash' && tool !== 'PowerShell') return false;
  const command = typeof toolInput?.command === 'string' ? toolInput.command : '';
  if (!command) return false;
  if (/\bStart-Process\b[\s\S]*?-Verb\b\s*:?\s*['"]?RunAs\b/i.test(command)) return true;
  if (/\bVerb\s*=\s*['"]RunAs['"]/i.test(command)) return true;
  return /(?:^|[\r\n;|&(`])\s*(?:(?:&|\.)\s+)?(?:gsudo|sudo|runas)(?:\.exe)?\b/i.test(command);
}

/** Apply one hook event to the in-memory session object. Returns false when the session is over. */
function applyEvent(state, input) {
  const type = input.hook_event_name;
  if (typeof input.model === 'string' && input.model.trim()) state.model = truncateText(input.model.trim(), 180);
  if (typeof input.session_title === 'string' && input.session_title.trim()) {
    state.title = truncateText(input.session_title.trim(), 480);
  }
  const windowSize = input.context_window?.context_window_size;
  if (typeof windowSize === 'number' && Number.isFinite(windowSize) && windowSize > 0) {
    state.contextWindowLimit = Math.round(windowSize);
  }
  if (typeof input.cwd === 'string' && input.cwd) state.cwd = input.cwd;
  state.updatedAt = nowIso();

  switch (type) {
    case 'SessionStart':
      state.state = 'idle';
      state.attention = null;
      state.activity = null;
      if (input.source === 'clear') state.tasks = { source: null, items: [] };
      break;
    case 'UserPromptSubmit': {
      state.attention = null;
      state.activity = null;
      state.state = 'working';
      // Deliberately do not copy prompt text into our local state. The title
      // comes from session_title or the transcript's AI-generated ai-title.
      if (state.tasks?.items?.length > 0 && state.tasks.items.every((item) => item.status === 'completed')) {
        state.tasks = { source: state.tasks.source, items: [] };
      }
      break;
    }
    case 'PreToolUse': {
      const tool = typeof input.tool_name === 'string' && input.tool_name ? input.tool_name : 'tool';
      if (tool === 'TodoWrite') replaceWithTodoWrite(state, input.tool_input);
      if (tool === 'TaskUpdate') taskUpdate(state, input.tool_input);
      if (tool === 'AskUserQuestion') {
        addAttention(state, 'question', '等待回答：Claude 需要你的选择');
      } else if (tool === 'ExitPlanMode') {
        addAttention(state, 'plan_review', '等待确认：Claude 的计划');
      } else if (requestsWindowsElevation(tool, input.tool_input)) {
        addAttention(state, 'permission', '等待管理员权限：Windows UAC');
      } else {
        if (state.attention?.kind !== 'question' && state.attention?.kind !== 'plan_review') {
          state.attention = null;
          state.state = 'working';
        }
        state.activity = `正在执行 ${truncateText(tool, 80)}`;
      }
      break;
    }
    case 'PermissionRequest': {
      const tool = typeof input.tool_name === 'string' && input.tool_name ? input.tool_name : '工具';
      addAttention(state, 'permission', `等待权限：${truncateText(tool, 80)}`);
      break;
    }
    case 'Notification': {
      const kind = typeof input.notification_type === 'string' ? input.notification_type : '';
      if (kind === 'permission_prompt') {
        addAttention(state, 'permission', `等待权限：${truncateText(input.title || 'Claude Code', 80)}`);
      } else if (kind === 'elicitation_dialog' || kind === 'elicitation_url_dialog' || kind === 'agent_needs_input') {
        addAttention(state, 'question', '等待回答：Claude 需要你的输入');
      }
      break;
    }
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionDenied':
      clearAttention(state, 'working');
      break;
    case 'Stop':
      clearAttention(state, 'idle');
      break;
    case 'StopFailure':
      state.state = 'error';
      state.attention = {
        kind: 'error',
        message: truncateText(`请求失败：${input.error ?? input.error_type ?? '请检查模型或网络'}`, 240),
        since: nowIso(),
      };
      state.activity = state.attention.message;
      break;
    case 'Interrupt':
      clearAttention(state, 'idle');
      break;
    case 'TaskCreated':
      addOrUpdateTask(state, String(input.task_id ?? input.taskId ?? ''), input.task_subject ?? input.subject, 'pending');
      break;
    case 'TaskCompleted':
      addOrUpdateTask(state, String(input.task_id ?? input.taskId ?? ''), input.task_subject ?? input.subject, 'completed');
      break;
    case 'SessionEnd':
      return false;
    case 'PreCompact':
    case 'PostCompact':
      // Only useful for refreshing transcript-derived counters.
      break;
    default:
      break;
  }
  return true;
}

function buildPatch(state) {
  const t = state.transcript ?? {};
  const title = state.title || t.title || `Claude Code · ${state.id.slice(0, 8)}`;
  const modelName = state.model || t.model;
  const patch = {
    title: truncateText(title, 480),
    state: state.state,
    attention: state.attention ?? null,
    ...(modelName ? { model: { name: truncateText(modelName, 180) } } : {}),
  };
  if (state.activity) patch.activity = truncateText(state.activity, 280);

  const used = t.contextUsed;
  const limit = state.contextWindowLimit;
  if (typeof used === 'number' && Number.isFinite(used)) {
    const context = { usedTokens: Math.max(0, Math.round(used)), estimated: true };
    if (typeof limit === 'number' && limit > 0) {
      context.limitTokens = limit;
      context.percent = Math.round((used / limit) * 1000) / 10;
    }
    patch.context = context;
  }
  if (t.tokens) patch.tokens = { ...t.tokens };
  const tasks = taskSummary(state.tasks);
  if (tasks) patch.tasks = tasks;
  return patch;
}

function rebuildProviderSnapshot(home) {
  const dirs = adapterDirs(home);
  const states = listSessionFiles(dirs.sessions).map(readSessionFile).filter(Boolean);
  if (states.length === 0) {
    writeOfflineSnapshot(home, { id: ADAPTER_ID, name: ADAPTER_NAME }, { mode: 'session' });
    return;
  }
  const adapter = new StatusAdapter({
    id: ADAPTER_ID,
    name: ADAPTER_NAME,
    home,
    liveness: { mode: 'session' },
    autoHeartbeat: false,
  });
  for (const state of states) adapter.upsertSession(state.id, buildPatch(state));
  writeSnapshot(home, adapter.snapshot());
}

function appendErrorLog(home, error) {
  try {
    const { root } = adapterDirs(home);
    fs.mkdirSync(root, { recursive: true });
    const file = path.join(root, 'hook-errors.log');
    try {
      if (fs.statSync(file).size > 128 * 1024) fs.writeFileSync(file, '');
    } catch { /* missing is fine */ }
    fs.appendFileSync(file, `${nowIso()} ${error instanceof Error ? error.stack : String(error)}\n`);
  } catch { /* never surface errors into Claude */ }
}

function main() {
  const home = resolveHome();
  let input;
  try {
    const raw = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return;
    input = JSON.parse(raw);
  } catch (error) {
    appendErrorLog(home, new Error(`invalid hook stdin: ${error?.message ?? error}`));
    return;
  }
  const sessionId = typeof input?.session_id === 'string' ? input.session_id : '';
  if (!sessionId) return;

  ensureHome(home);
  const dirs = adapterDirs(home);
  fs.mkdirSync(dirs.sessions, { recursive: true });
  withLock(dirs.lock, () => {
    const file = path.join(dirs.sessions, sessionFileName(sessionId));
    let state = readSessionFile(file) ?? newSession(sessionId, input);
    const type = input.hook_event_name;
    if (type !== 'SessionEnd') scanTranscript(input.transcript_path, state);
    const keep = applyEvent(state, input);
    if (keep) atomicWriteJson(file, state);
    else { try { fs.unlinkSync(file); } catch { /* already removed */ } }
    rebuildProviderSnapshot(home);
  });
}

try {
  main();
} catch (error) {
  try { appendErrorLog(resolveHome(), error); } catch { /* ignore */ }
}
process.exitCode = 0;
