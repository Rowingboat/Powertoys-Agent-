#!/usr/bin/env node
// Adds (or removes) the Agent Status Dock observer hooks in Claude Code settings.
// Existing hooks are preserved. No hook here makes a decision for Claude.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHome, providerPath } from '../../core/protocol.mjs';
import { writeOfflineSnapshot } from '../../core/store.mjs';

export const HOOK_EVENTS = Object.freeze([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
  'Notification',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SessionEnd',
  'TaskCreated',
  'TaskCompleted',
  'PreCompact',
  'PostCompact',
]);

const hookPath = fileURLToPath(new URL('./hook.mjs', import.meta.url));
const normalizedHookPath = path.resolve(hookPath).toLowerCase();

function usage() {
  console.log([
    'Usage: node install.mjs [--settings <path>] [--uninstall] [--dry-run]',
    '',
    'With no arguments, updates the current user\'s ~/.claude/settings.json.',
  ].join('\n'));
}

function parseArgs(argv) {
  const options = {
    settings: path.join(os.homedir(), '.claude', 'settings.json'),
    uninstall: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--uninstall') options.uninstall = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--settings') {
      if (!argv[i + 1]) throw new Error('--settings needs a path');
      options.settings = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function ourHandler() {
  return {
    type: 'command',
    command: process.execPath,
    args: [hookPath],
    timeout: 10,
  };
}

function isOurHandler(handler) {
  if (!handler || typeof handler !== 'object') return false;
  if (Array.isArray(handler.args)) {
    for (const arg of handler.args) {
      if (typeof arg === 'string' && path.resolve(arg.replaceAll('${CLAUDE_PLUGIN_ROOT}', '')).toLowerCase() === normalizedHookPath) return true;
    }
  }
  if (typeof handler.command === 'string' && handler.command.toLowerCase().includes(normalizedHookPath)) return true;
  return false;
}

function removeOurs(settings) {
  if (!settings.hooks || typeof settings.hooks !== 'object') return;
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    const cleaned = [];
    for (const group of groups) {
      if (!group || typeof group !== 'object' || !Array.isArray(group.hooks)) {
        cleaned.push(group);
        continue;
      }
      const kept = group.hooks.filter((handler) => !isOurHandler(handler));
      if (kept.length > 0) cleaned.push({ ...group, hooks: kept });
    }
    if (cleaned.length > 0) settings.hooks[event] = cleaned;
    else delete settings.hooks[event];
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
}

function addOurs(settings) {
  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) settings.hooks = {};
  const handler = ourHandler();
  for (const event of HOOK_EVENTS) {
    if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = [];
    settings.hooks[event].push({ hooks: [structuredClone(handler)] });
  }
}

function readSettings(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('settings.json must contain a JSON object');
    }
    return parsed;
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw new Error(`Cannot read ${file}: ${error.message}`);
  }
}

export function patchSettings(settings, uninstall = false) {
  const before = JSON.stringify(settings);
  removeOurs(settings);
  if (!uninstall) addOurs(settings);
  return before !== JSON.stringify(settings);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { usage(); return; }
  const file = options.settings;
  const settings = readSettings(file);
  const home = resolveHome();

  const changed = patchSettings(settings, options.uninstall);
  console.log(`${options.uninstall ? 'Remove' : 'Install'} Agent Status Dock Claude Code hooks`);
  console.log(`  settings : ${file}`);
  console.log(`  hook     : ${hookPath}`);
  console.log(`  node     : ${process.execPath}`);
  console.log(`  events   : ${options.uninstall ? '-' : HOOK_EVENTS.length}`);
  console.log(`  changed  : ${changed}`);
  if (!options.dryRun) {
    if (changed) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (fs.existsSync(file)) {
        const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
        const backup = `${file}.agent-status-dock-${stamp}.bak`;
        fs.copyFileSync(file, backup);
        console.log(`  backup   : ${backup}`);
      }
      const tmp = `${file}.agent-status-dock.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    }
    if (!options.uninstall) {
      const snapshot = providerPath(home, 'claude-code');
      if (!fs.existsSync(snapshot)) {
        writeOfflineSnapshot(home, { id: 'claude-code', name: 'Claude Code' }, { mode: 'session' });
        console.log('  status   : initial "not started" snapshot created');
      }
    }
  }
  if (changed) {
    console.log('Done. Restart Claude Code sessions (or open a new one) so the new hooks are loaded.');
  } else {
    console.log('No changes needed.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`install failed: ${error.message}`);
    process.exitCode = 1;
  }
}
