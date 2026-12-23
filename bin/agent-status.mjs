#!/usr/bin/env node
// Management / debugging CLI for Agent Status Dock snapshots.
// It is not required at runtime: adapters can simply follow the JSON protocol.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_PROVIDERS,
  effectiveState,
  resolveHome,
  stateLabel,
  validateSnapshot,
  providerPath,
} from '../core/protocol.mjs';
import {
  ensureHome,
  listSnapshots,
  readSelection,
  readSnapshot,
  writeSelection,
  writeOfflineSnapshot,
} from '../core/store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');

function help() {
  console.log(`Agent Status Dock CLI

Usage:
  node bin/agent-status.mjs init
  node bin/agent-status.mjs print [--json]
  node bin/agent-status.mjs validate <file|->
  node bin/agent-status.mjs select <provider-id>
  node bin/agent-status.mjs new-adapter <provider-id> --name "<Display name>" [--out <dir>]

The shared directory defaults to %LOCALAPPDATA%\\AgentStatusDock
and can be overridden with AGENT_STATUS_DOCK_HOME.`);
}

function parseOptions(args) {
  const positional = [];
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--name') options.name = args[++i];
    else if (arg === '--out') options.out = args[++i];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    else positional.push(arg);
  }
  return { positional, options };
}

function commandInit(home) {
  ensureHome(home);
  if (!readSelection(home)) writeSelection(home, 'dsh');
  for (const provider of Object.values(BUILTIN_PROVIDERS)) {
    if (!fs.existsSync(providerPath(home, provider.id))) {
      const liveness = provider.id === 'dsh' ? { mode: 'heartbeat', ttlMs: 8000 } : { mode: 'session' };
      writeOfflineSnapshot(home, { id: provider.id, name: provider.name }, liveness);
    }
  }
  console.log(`Initialized ${home}`);
  console.log(`Selected provider: ${readSelection(home)}`);
}

function commandPrint(home, json) {
  const selected = readSelection(home) ?? 'dsh';
  const { snapshots, errors } = listSnapshots(home);
  const byId = new Map(snapshots.map((snapshot) => [snapshot.provider.id, snapshot]));
  const now = Date.now();
  if (json) {
    console.log(JSON.stringify({ selectedProviderId: selected, snapshots, errors }, null, 2));
    return;
  }
  console.log(`Home: ${home}`);
  console.log(`Dock shows: ${selected}`);
  for (const provider of Object.values(BUILTIN_PROVIDERS)) {
    if (!byId.has(provider.id)) {
      byId.set(provider.id, {
        provider: { id: provider.id, name: provider.name },
        state: 'offline',
        liveness: { mode: 'session' },
        heartbeatAt: new Date(0).toISOString(),
      });
    }
  }
  for (const snapshot of byId.values()) {
    const state = effectiveState(snapshot, now);
    const mark = snapshot.provider.id === selected ? '*' : ' ';
    const title = snapshot.session?.title ? ` · ${snapshot.session.title}` : '';
    console.log(`${mark} ${snapshot.provider.name} [${snapshot.provider.id}]: ${stateLabel(state)} (${state})${title}`);
    if (snapshot.session) {
      const s = snapshot.session;
      if (s.model?.name) console.log(`    model: ${s.model.name}`);
      if (s.context?.usedTokens !== undefined) {
        const pct = s.context.percent !== undefined ? ` (${s.context.percent}%)` : '';
        console.log(`    context: ${s.context.usedTokens}${s.context.limitTokens ? ` / ${s.context.limitTokens}` : ''}${pct}`);
      }
      if (s.tokens) console.log(`    tokens: ${s.tokens.totalTokens ?? '?'} total`);
      if (s.tasks) console.log(`    tasks: ${s.tasks.completed}/${s.tasks.total} · ${s.tasks.current ?? '-'}`);
      if (snapshot.attention?.message) console.log(`    attention: ${snapshot.attention.message}`);
    }
  }
  for (const error of errors) console.log(`! invalid snapshot ${error.file}: ${error.error}`);
}

function commandValidate(file) {
  let raw;
  if (file === '-') raw = fs.readFileSync(0, 'utf8');
  else raw = fs.readFileSync(path.resolve(file), 'utf8');
  let value;
  try { value = JSON.parse(raw); } catch (error) {
    console.error(`Invalid JSON: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  const errors = validateSnapshot(value);
  if (errors.length > 0) {
    console.error(`Invalid Agent Status snapshot (${errors.length} errors):`);
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`Valid Agent Status snapshot v1 for ${value.provider.id} (${value.provider.name}) — ${value.state}`);
  }
}

function commandSelect(home, id) {
  if (!id) throw new Error('select needs a provider id');
  if (!fs.existsSync(providerPath(home, id))) {
    console.warn(`Warning: ${id} has not written an offline/runtime snapshot yet; the Dock will show 未启动 after it is registered.`);
  }
  writeSelection(home, id);
  console.log(`Dock now shows: ${id}`);
}

function commandNewAdapter(home, id, name, out) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('provider id must match ^[a-z0-9][a-z0-9-]{0,63}$');
  if (!name) throw new Error('new-adapter needs --name');
  if (!out) out = path.join(projectRoot, 'adapters', id);
  const dest = path.resolve(out);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) throw new Error(`Output directory is not empty: ${dest}`);
  const template = path.join(projectRoot, 'adapters', '_template');
  fs.cpSync(template, dest, { recursive: true });
  const file = path.join(dest, 'adapter.mjs');
  let text = fs.readFileSync(file, 'utf8');
  text = text.replaceAll('__PROVIDER_ID__', id).replaceAll('__PROVIDER_NAME__', String(name).replaceAll("'", "\\'"));
  fs.writeFileSync(file, text, 'utf8');
  writeOfflineSnapshot(home, { id, name }, { mode: 'heartbeat', ttlMs: 10000 });
  console.log(`Created adapter scaffold: ${dest}`);
  console.log(`Registered "未启动" snapshot in ${home}`);
  console.log('Next: wire your tool events to createAdapter()/upsertSession(), then run `node tests/run-tests.mjs`.');
}

try {
  const { positional, options } = parseOptions(process.argv.slice(2));
  const command = positional[0];
  const home = resolveHome();
  if (!command || command === 'help' || options.help) { help(); process.exit(0); }
  if (command === 'init') commandInit(home);
  else if (command === 'print' || command === 'status') commandPrint(home, options.json);
  else if (command === 'validate') commandValidate(positional[1]);
  else if (command === 'select') commandSelect(home, positional[1]);
  else if (command === 'new-adapter') commandNewAdapter(home, positional[1], options.name, options.out);
  else { help(); process.exitCode = 1; }
} catch (error) {
  console.error(`agent-status: ${error.message}`);
  process.exitCode = 1;
}
