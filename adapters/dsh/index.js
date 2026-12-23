// DSH host-only bundle: publishes agent status for the PowerToys Agent Status Dock.
// This file deliberately avoids blocking or altering any DSH decision.
import path from 'node:path';
import { StatusAdapter } from './lib/adapter-sdk.mjs';
import { nowIso, resolveHome, truncateText } from './lib/protocol.mjs';

export const name = 'agent-status-dock-dsh';
export const inject = ['agents', 'sessionProjections'];

const WATCH_EVENTS = new Set([
  'session/title',
  'todo/write',
  'turn/start',
  'turn/end',
  'user/message',
  'assistant/message',
  'request/context',
  'request/header',
  'model/selection',
  'tool/call',
  'tool/result',
  'approval/asked',
  'approval/decided',
]);

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function textOrUndefined(value) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function shortError(error) {
  let text;
  if (error instanceof Error) text = error.message;
  else if (typeof error === 'string') text = error;
  else if (error && typeof error === 'object') {
    text = typeof error.message === 'string' ? error.message : undefined;
  }
  const firstLine = (text ?? '').split(/[\r\n]+/)[0];
  return truncateText(firstLine || '执行出错', 160);
}

const ELEVATION_SHELL_TOOLS = new Set(['pwsh', 'powershell', 'bash', 'sh', 'shell', 'cmd']);

function toolArguments(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Windows UAC is not a DSH event. If the model asks a shell tool to elevate,
 * PreToolUse-style attention must be raised from the recorded tool/call
 * arguments and held until that call's tool/result (or turn end). The command
 * text is only inspected here; it is never written to the snapshot.
 */
function requestsWindowsElevation(toolName, rawArguments) {
  if (!ELEVATION_SHELL_TOOLS.has(String(toolName ?? '').toLowerCase())) return false;
  const input = toolArguments(rawArguments);
  const command = typeof input?.command === 'string' ? input.command : '';
  if (!command) return false;
  if (/\bStart-Process\b[\s\S]*?-Verb\b\s*:?\s*['"]?RunAs\b/i.test(command)) return true;
  if (/\bVerb\s*=\s*['"]RunAs['"]/i.test(command)) return true;
  return /(?:^|[\r\n;|&(`])\s*(?:(?:&|\.)\s+)?(?:gsudo|sudo|runas)(?:\.exe)?\b/i.test(command);
}

/**
 * @param {import('node:fs').PathLike | string} config.home optional override for tests
 */
export function apply(ctx, config = {}) {
  const home = config?.home ? path.resolve(String(config.home)) : resolveHome(process.env);
  let adapter;
  let logged = false;
  const logError = (error) => {
    if (logged) return;
    logged = true;
    try {
      console.warn(`[agent-status-dock] ${error instanceof Error ? error.message : String(error)}`);
    } catch { /* logging must never affect DSH */ }
  };

  try {
    adapter = new StatusAdapter({
      id: 'dsh',
      name: 'DSH',
      home,
      liveness: { mode: 'heartbeat', ttlMs: 8000 },
      heartbeatIntervalMs: 2000,
      onError: logError,
    });
  } catch (error) {
    logError(error);
    return;
  }

  // agentId -> Map<token, attention>
  const pending = new Map();
  // agentId -> short error text; cleared when the agent runs again or a new turn starts
  const errors = new Map();
  // agentId -> Map<callId, toolName>
  const activeTools = new Map();
  // agentId -> Map<callId, attention token> for explicit Windows elevation calls
  const elevationTools = new Map();
  // agentId -> Map<approval id, attention token> from durable approval events.
  // The approval/request waterfall may be claimed by an earlier answerer, so
  // these session events are the reliable observer source for the popup.
  const approvalEvents = new Map();
  let disposed = false;
  let refreshTimer;

  const pendingFor = (agentId, create) => {
    let map = pending.get(agentId);
    if (!map && create) {
      map = new Map();
      pending.set(agentId, map);
    }
    return map;
  };

  const addAttention = (agentId, attention) => {
    const token = Symbol('attention');
    pendingFor(agentId, true).set(token, attention);
    return token;
  };

  const currentAttention = (agentId) => {
    const entries = pendingFor(agentId, false);
    if (entries && entries.size > 0) {
      let latest;
      for (const value of entries.values()) latest = value;
      return latest;
    }
    if (errors.has(agentId)) {
      return { kind: 'error', message: `执行出错：${errors.get(agentId)}`, since: nowIso() };
    }
    return null;
  };

  const addElevationAttention = (agentId, callId) => {
    let map = elevationTools.get(agentId);
    if (!map) {
      map = new Map();
      elevationTools.set(agentId, map);
    }
    if (map.has(callId)) return;
    const token = addAttention(agentId, {
      kind: 'permission',
      message: '等待管理员权限：Windows UAC',
      since: nowIso(),
    });
    map.set(callId, token);
  };

  const clearElevationAttention = (agentId, callId) => {
    const map = elevationTools.get(agentId);
    if (!map) return;
    const entries = pendingFor(agentId, false);
    const keys = callId === undefined ? [...map.keys()] : [callId];
    for (const key of keys) {
      const token = map.get(key);
      if (token === undefined) continue;
      map.delete(key);
      entries?.delete(token);
    }
    if (map.size === 0) elevationTools.delete(agentId);
    if (entries && entries.size === 0) pending.delete(agentId);
  };

  const addApprovalEventAttention = (agentId, approval) => {
    const approvalId = approval?.id === undefined ? undefined : String(approval.id);
    if (approvalId === undefined) return;
    let map = approvalEvents.get(agentId);
    if (!map) {
      map = new Map();
      approvalEvents.set(agentId, map);
    }
    if (map.has(approvalId)) return;
    const toolName = typeof approval?.toolName === 'string' && approval.toolName
      ? truncateText(approval.toolName, 100)
      : '工具请求';
    const token = addAttention(agentId, {
      kind: 'approval',
      message: `等待批准：${toolName}`,
      since: nowIso(),
    });
    map.set(approvalId, token);
  };

  const clearApprovalEventAttention = (agentId, approvalId) => {
    const map = approvalEvents.get(agentId);
    if (!map) return;
    const entries = pendingFor(agentId, false);
    const keys = approvalId === undefined ? [...map.keys()] : [approvalId];
    for (const key of keys) {
      const token = map.get(key);
      if (token === undefined) continue;
      map.delete(key);
      entries?.delete(token);
    }
    if (map.size === 0) approvalEvents.delete(agentId);
    if (entries && entries.size === 0) pending.delete(agentId);
  };

  const titleFallback = (session) => {
    const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : '';
    const tail = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1);
    if (tail) return `${truncateText(tail, 60)} · 新对话`;
    return `DSH · 会话 ${String(session?.id ?? '').slice(-8)}`;
  };

  const buildModel = (agent, session, projections) => {
    let requestContext;
    let requestHeader;
    try { requestContext = session.requestContext?.(); } catch { /* optional */ }
    try { requestHeader = session.requestHeader?.(); } catch { /* optional */ }
    const selection = projections?.modelSelection;
    const name = textOrUndefined(requestContext?.model)
      ?? textOrUndefined(requestHeader?.config?.model)
      ?? textOrUndefined(selection?.next?.model)
      ?? textOrUndefined(selection?.lastUsed?.model)
      ?? textOrUndefined(agent?.options?.model);
    if (!name) return undefined;
    const provider = textOrUndefined(requestContext?.provider)
      ?? textOrUndefined(requestHeader?.config?.provider)
      ?? textOrUndefined(selection?.next?.provider)
      ?? textOrUndefined(selection?.lastUsed?.provider)
      ?? textOrUndefined(agent?.options?.provider);
    return provider ? { name: truncateText(name, 180), provider: truncateText(provider, 90) } : { name: truncateText(name, 180) };
  };

  const buildContext = (pressure) => {
    if (!pressure || typeof pressure !== 'object') return undefined;
    const used = finiteNumber(pressure.projectedTokens) ?? finiteNumber(pressure.pressureTokens);
    const limit = finiteNumber(pressure.contextWindow);
    if (used === undefined && limit === undefined) return undefined;
    const result = {};
    if (used !== undefined) {
      result.usedTokens = Math.max(0, Math.round(used));
      result.estimated = true;
    }
    if (limit !== undefined && limit > 0) {
      result.limitTokens = Math.round(limit);
      if (used !== undefined) result.percent = Math.round((used / limit) * 1000) / 10;
    }
    return Object.keys(result).length ? result : undefined;
  };

  const buildTokens = (usage) => {
    if (!usage || typeof usage !== 'object') return undefined;
    const uncachedInputTokens = Math.max(0, Math.round(finiteNumber(usage.uncachedInputTokens) ?? 0));
    const outputTokens = Math.max(0, Math.round(finiteNumber(usage.outputTokens) ?? 0));
    const cacheReadTokens = Math.max(0, Math.round(finiteNumber(usage.cacheReadTokens) ?? 0));
    const cacheWriteTokens = Math.max(0, Math.round(finiteNumber(usage.cacheWriteTokens) ?? 0));
    return {
      uncachedInputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      totalTokens: uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
    };
  };

  const buildTasks = (todos) => {
    if (!Array.isArray(todos) || todos.length === 0) return undefined;
    const items = todos.slice(0, 200).map((todo) => ({
      title: truncateText(todo?.content ?? todo?.title ?? '(unnamed task)', 280),
      status: ['pending', 'in_progress', 'completed'].includes(todo?.status) ? todo.status : 'pending',
    })).filter((item) => item.title.length > 0);
    if (items.length === 0) return undefined;
    const completed = items.filter((item) => item.status === 'completed').length;
    const inProgress = items.filter((item) => item.status === 'in_progress').length;
    const current = items.find((item) => item.status === 'in_progress')?.title
      ?? items.find((item) => item.status === 'pending')?.title;
    return { completed, total: items.length, inProgress, ...(current ? { current } : {}), items };
  };

  const activeToolName = (agentId) => {
    const tools = activeTools.get(agentId);
    if (!tools || tools.size === 0) return undefined;
    let last;
    for (const name of tools.values()) last = name;
    return last;
  };

  function rebuild() {
    if (disposed) return;
    try {
      let liveAgents = [];
      try {
        liveAgents = ctx.agents.list();
      } catch (error) {
        logError(error);
      }
      const liveIds = new Set(liveAgents.map((agent) => String(agent.id)));

      for (const agent of liveAgents) {
        const agentId = String(agent.id);
        const session = agent.session;
        let projections = {};
        try {
          const snapshot = ctx.sessionProjections.getProjections(session, [
            'title',
            'todos',
            'tokenUsage',
            'contextPressure',
            'modelSelection',
          ]);
          projections = snapshot?.values ?? {};
        } catch (error) {
          // A future DSH may rename or remove a projection. Keep the basic state.
          logError(error);
        }

        const attention = currentAttention(agentId);
        const state = attention
          ? (attention.kind === 'error' ? 'error' : 'needs_user')
          : (agent.status === 'running' ? 'working' : 'idle');
        const title = textOrUndefined(projections.title) ?? titleFallback(session);
        const tasks = buildTasks(projections.todos);
        const model = buildModel(agent, session, projections);
        const context = buildContext(projections.contextPressure);
        const tokens = buildTokens(projections.tokenUsage);
        const active = activeToolName(agentId);
        const activity = attention
          ? attention.message
          : (active ? `正在执行 ${truncateText(active, 80)}` : undefined);
        const isSubagent = session?.header?.origin === 'subagent' || Boolean(session?.header?.parentSession);

        const patch = {
          title,
          state,
          attention: attention ?? null,
          isSubagent,
          // Pass explicit null/empty values so removed data does not linger in
          // the SDK's previous-session merge (e.g. a cleared todo list or tool).
          model: model ?? null,
          context: context ?? null,
          tokens: tokens ?? null,
          tasks: tasks ?? null,
          activity: activity ?? '',
        };
        adapter.upsertSession(agentId, patch);
      }

      for (const id of [...adapter.sessions.keys()]) {
        if (!liveIds.has(id)) adapter.removeSession(id);
      }
      // Even an empty live registry must produce a fresh idle snapshot.
      adapter.flush();
    } catch (error) {
      logError(error);
    }
  }

  function scheduleRefresh(delay = 30) {
    if (disposed || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      rebuild();
    }, delay);
    refreshTimer.unref?.();
  }

  // ----- lifecycle and attention events -----
  ctx.on('agent/created', () => scheduleRefresh(0));
  ctx.on('agent/disposed', (payload) => {
    const id = payload?.agent?.id === undefined ? undefined : String(payload.agent.id);
    if (id !== undefined) {
      pending.delete(id);
      errors.delete(id);
      activeTools.delete(id);
      elevationTools.delete(id);
      approvalEvents.delete(id);
    }
    scheduleRefresh(0);
  });
  ctx.on('agent/status', (payload) => {
    const id = payload?.agent?.id === undefined ? undefined : String(payload.agent.id);
    if (payload?.status === 'running' && id !== undefined) errors.delete(id);
    if (payload?.status === 'idle' && id !== undefined) {
      activeTools.delete(id);
      clearElevationAttention(id);
      clearApprovalEventAttention(id);
    }
    scheduleRefresh(0);
  });
  ctx.on('agent/error', (payload) => {
    const id = payload?.agent?.id === undefined ? undefined : String(payload.agent.id);
    if (id !== undefined) errors.set(id, shortError(payload.error));
    scheduleRefresh(0);
  });

  ctx.on('approval/request', async (req, next) => {
    const id = req?.agent?.id === undefined ? undefined : String(req.agent.id);
    if (id === undefined) return next();
    const reason = req.displayReason?.['zh-CN'] ?? req.displayReason?.['zh'] ?? req.displayReason?.en
      ?? req.reason ?? req.toolName ?? '工具请求';
    const token = addAttention(id, {
      kind: 'approval',
      message: truncateText(`等待批准：${reason}`, 240),
      since: nowIso(),
    });
    scheduleRefresh(0);
    try {
      return await next();
    } finally {
      const entries = pendingFor(id, false);
      entries?.delete(token);
      if (entries && entries.size === 0) pending.delete(id);
      scheduleRefresh(0);
    }
  });

  ctx.on('user-questions/request', async (request, next) => {
    const id = request?.agent?.id === undefined ? undefined : String(request.agent.id);
    if (id === undefined) return next();
    const question = request.questions?.[0];
    const label = question?.intent?.display?.question?.['zh-CN']
      ?? question?.intent?.display?.question?.en
      ?? question?.header
      ?? '等待用户回答';
    const token = addAttention(id, {
      kind: question?.intent?.kind === 'plan-review' ? 'plan_review' : 'question',
      message: truncateText(`等待回答：${label}`, 240),
      since: nowIso(),
    });
    scheduleRefresh(0);
    try {
      return await next();
    } finally {
      const entries = pendingFor(id, false);
      entries?.delete(token);
      if (entries && entries.size === 0) pending.delete(id);
      scheduleRefresh(0);
    }
  });

  // ----- per-session durable events (only interesting ones wake a rebuild) -----
  ctx.on('session/event', (session, event) => {
    if (!event || !WATCH_EVENTS.has(event.type)) return;
    const id = String(session?.id ?? '');
    if (id) {
      if (event.type === 'tool/call') {
        let tools = activeTools.get(id);
        if (!tools) {
          tools = new Map();
          activeTools.set(id, tools);
        }
        const callId = String(event.data?.callId ?? `seq:${event.seq ?? Date.now()}`);
        tools.set(callId, truncateText(event.data?.name ?? 'tool', 80));
        if (requestsWindowsElevation(event.data?.name, event.data?.arguments)) {
          addElevationAttention(id, callId);
        }
      } else if (event.type === 'tool/result') {
        const data = event.data;
        const callId = data?.message?.toolCallId ?? data?.message?.source?.callId ?? data?.callId;
        const tools = activeTools.get(id);
        if (tools) {
          if (callId !== undefined) tools.delete(String(callId));
          else tools.clear();
          if (tools.size === 0) activeTools.delete(id);
        }
        clearElevationAttention(id, callId === undefined ? undefined : String(callId));
      } else if (event.type === 'turn/end') {
        activeTools.delete(id);
        clearElevationAttention(id);
        clearApprovalEventAttention(id);
      }
      if (event.type === 'approval/asked') {
        addApprovalEventAttention(id, event.data);
      } else if (event.type === 'approval/decided') {
        clearApprovalEventAttention(id, event.data?.id === undefined ? undefined : String(event.data.id));
      }
      if (event.type === 'user/message' || event.type === 'turn/start' || event.type === 'assistant/message') {
        errors.delete(id);
      }
    }
    scheduleRefresh(30);
  });

  ctx.effect(() => () => {
    disposed = true;
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
    try { adapter.close(); } catch (error) { logError(error); }
  }, 'agent-status-dock.cleanup');

  // Publish an initial snapshot immediately; later updates are coalesced.
  rebuild();
}
