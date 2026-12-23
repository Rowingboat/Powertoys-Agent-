// Minimal starting point for a new Agent Status Dock adapter.
// Replace the two __PLACEHOLDER__ values with `node bin/agent-status.mjs new-adapter`
// or by hand, then wire the real event source of your tool to this object.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StatusAdapter } from '../../core/adapter-sdk.mjs';
import { resolveHome } from '../../core/protocol.mjs';

export function createAdapter(options = {}) {
  return new StatusAdapter({
    id: '__PROVIDER_ID__',
    name: '__PROVIDER_NAME__',
    home: options.home ?? resolveHome(),
    liveness: { mode: 'heartbeat', ttlMs: 10000 },
    onError: options.onError,
  });
}

// Demo of the full data shape. Run this file once to register the adapter as
// "未启动"? No: it writes a demo working session instead, so replace this block
// with your real integration. See docs/EXTENDING.md.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const adapter = createAdapter();
  adapter.upsertSession('conversation-1', {
    title: 'Example conversation',
    state: 'working',
    model: { name: 'model-name', provider: 'model-provider' },
    context: { usedTokens: 12000, limitTokens: 128000, percent: 9.4, estimated: true },
    tokens: {
      totalTokens: 15000,
      uncachedInputTokens: 10000,
      cacheReadTokens: 4000,
      cacheWriteTokens: 0,
      outputTokens: 1000,
    },
    tasks: {
      completed: 1,
      total: 2,
      inProgress: 1,
      current: 'Second step',
      items: [
        { title: 'First step', status: 'completed' },
        { title: 'Second step', status: 'in_progress' },
      ],
    },
    activity: 'running a tool',
  });
  adapter.flush();
  console.log('Demo snapshot written. Press Ctrl+C or call adapter.close() to publish offline.');
  setInterval(() => adapter.heartbeat(), 3000);
  process.on('SIGINT', () => { adapter.close(); process.exit(0); });
}
