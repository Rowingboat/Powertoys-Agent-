# Agent Status Dock protocol v1

The integration contract is deliberately **files, not an in-process API**:

```
%LOCALAPPDATA%\AgentStatusDock\
  providers\<provider-id>.json   # written by an adapter; full JSON snapshot
  selection.json                  # written by the UI / management CLI
  adapters\<provider-id>\         # adapter-private state (optional)
```

`%LOCALAPPDATA%` resolves from the `LOCALAPPDATA` environment variable. For tests,
set `AGENT_STATUS_DOCK_HOME` to another directory; every component (PowerToys
extension, CLI, DSH adapter, Claude Code hook) honors it.
Adapters must write atomically (write a temp file in the same folder, then rename
it over the destination). The provided Node SDK does this for you.

The formal JSON Schema is [`../protocol/agent-status.schema.json`](../protocol/agent-status.schema.json).
`core/protocol.mjs` contains the same validation and is what the tests and CLI use.

## Snapshot

Required top-level fields: `schemaVersion` (must be `1`), `provider`, `state`,
`liveness`, `heartbeatAt`, `attention`, `session`.

| field | type | meaning |
|---|---|---|
| `provider.id` | string, `^[a-z0-9][a-z0-9-]{0,63}$` | stable id and filename. Built-ins: `dsh`, `claude-code` |
| `provider.name` | string, ≤ 80 chars | display name in the Dock and picker |
| `state` | `offline` / `idle` / `working` / `needs_user` / `error` | overall state for this provider |
| `liveness` | `{mode:"heartbeat", ttlMs}` or `{mode:"session"}` | see below |
| `heartbeatAt` | ISO 8601 | last write; refreshed periodically for heartbeat mode |
| `updatedAt` | ISO 8601, optional | last content change |
| `attention` | `null` or `{kind, message?, since?}` | required when `state` is `needs_user`. Kinds: `approval`, `permission`, `question`, `plan_review`, `error`, `other` |
| `summary` | `{sessionCount?, workingCount?, waitingCount?}` | optional counts |
| `session` | object or `null` | main session whose details are shown; `null` when none / offline |

`session` fields: `id`, `title`, `state` are required (`state` cannot be `offline`).
Optional:

| field | type |
|---|---|
| `model` | `{name, provider?}` |
| `context` | `{usedTokens?, limitTokens?, percent?, estimated?}` |
| `tokens` | non-negative numbers: `totalTokens`, `uncachedInputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `outputTokens`, `reasoningTokens` |
| `tasks` | `{completed?, total?, inProgress?, current?, items:[{title,status}]}`; `status` is `pending`/`in_progress`/`completed` |
| `activity` | short current-operation label |

Unknown extra fields are ignored by v1 readers, so additive changes are safe.
Keep user-facing strings short (titles ≤ 300 chars) and never put credentials,
full prompts, tool input/output or file contents into the shared snapshot.

## State rules the UI applies

1. No snapshot file: built-in providers show **未启动**; unknown providers simply do
   not exist until they write one. To be listed before first use, an installed
   adapter writes one valid `offline` snapshot.
2. `liveness.mode == "heartbeat"`: if `now > heartbeatAt + ttlMs + 2000ms`, the
   effective state becomes `offline` and details are not treated as live. The
   adapter must refresh `heartbeatAt` at least every TTL/2.
3. `liveness.mode == "session"`: the snapshot's state is trusted. The adapter must
   write `offline` (or remove the last session) when the tool exits.
4. `state == "needs_user"` must carry `attention` with a valid kind. The Dock title
   becomes `<name> · 需要操作` and the subtitle shows `attention.message`.
5. Multiple sessions: compute the overall state with priority
   `needs_user > error > working > idle`, and choose the most relevant session
   (one with attention, otherwise a working session, otherwise a recent main
   session). Subagents should not displace the main conversation.
6. The Dock shows **only** the provider selected in `selection.json`, defaulting
   to `dsh`. Switching is a UI action on the detail page; it writes:

```json
{ "schemaVersion": 1, "selectedProviderId": "claude-code", "updatedAt": "2026-12-23T13:00:00.000Z" }
```

## Worked example

```json
{
  "schemaVersion": 1,
  "provider": { "id": "my-tool", "name": "My Tool" },
  "state": "working",
  "liveness": { "mode": "heartbeat", "ttlMs": 10000 },
  "heartbeatAt": "2026-12-23T13:00:00.000Z",
  "updatedAt": "2026-12-23T12:59:58.000Z",
  "attention": null,
  "summary": { "sessionCount": 1, "workingCount": 1, "waitingCount": 0 },
  "session": {
    "id": "conversation-42",
    "title": "Refactor the login flow",
    "state": "working",
    "model": { "name": "model-name", "provider": "model-provider" },
    "context": { "usedTokens": 36000, "limitTokens": 200000, "percent": 18, "estimated": true },
    "tokens": {
      "totalTokens": 86000,
      "uncachedInputTokens": 30000,
      "cacheReadTokens": 50000,
      "cacheWriteTokens": 1000,
      "outputTokens": 5000
    },
    "tasks": {
      "completed": 2,
      "total": 4,
      "inProgress": 1,
      "current": "Update the tests",
      "items": [
        { "title": "Reproduce the bug", "status": "completed" },
        { "title": "Fix the handler", "status": "completed" },
        { "title": "Update the tests", "status": "in_progress" },
        { "title": "Run the full suite", "status": "pending" }
      ]
    },
    "activity": "正在执行 edit_file"
  }
}
```

## Offline and error states

`offline` = the agent tool is not started (or a heartbeat expired).
`idle` = running with no active task. `working` = actively processing.
`needs_user` = blocked until the user approves/answers/confirms.
`error` is an optional fifth state for a failed turn/request; the Dock shows
`出错` and any `attention.message`.
