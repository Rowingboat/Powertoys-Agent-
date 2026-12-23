# Agent Status Dock — DSH adapter

This host-only DSH bundle publishes one `schemaVersion: 1` snapshot per running DSH host to:

`%LOCALAPPDATA%\AgentStatusDock\providers\dsh.json`

The PowerToys Command Palette Dock extension reads that file. The adapter writes a heartbeat every two seconds and a final `offline` snapshot when the plugin is unloaded.

## What it publishes

- aggregate state: `idle`, `working`, `needs_user`, or `error`
- current session name, model, context usage, cumulative token usage
- the latest `todo_write` task list and its progress
- pending approval / user-question prompts (while they are actually pending)
- lightweight activity text for the current tool call

## Privacy

Only counts, identifiers, titles, task names and a short activity label are written. Conversation messages, tool arguments, tool outputs and credentials are not copied into the snapshot. Everything stays in the current user's local AppData directory.

## Requirements

- DSH 0.3.0-rc.4 or a compatible version exposing `agents`, `sessionProjections`, `title`, `todos`, `tokenUsage`, `contextPressure`, `modelSelection` and the documented lifecycle events.
- The Agent Status Dock PowerToys extension for display.

If a future DSH version removes an optional projection, the adapter continues to publish the fields that are still available.
