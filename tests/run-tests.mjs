// Run all Node tests in one process (works in restricted shells where the
// built-in node --test child-process isolation is unavailable).
await import('./core.test.mjs');
await import('./claude-hook.test.mjs');
await import('./dsh-adapter.test.mjs');
