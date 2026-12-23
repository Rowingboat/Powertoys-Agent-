import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateSnapshot, providerPath } from '../core/protocol.mjs';
import { patchSettings, HOOK_EVENTS } from '../adapters/claude-code/install.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hook = path.resolve(here, '..', 'adapters', 'claude-code', 'hook.mjs');

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-test-'));
}

function runHook(home, event) {
  const result = spawnSync(process.execPath, [hook], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, AGENT_STATUS_DOCK_HOME: home },
  });
  assert.equal(result.status, 0, `hook failed: ${result.stderr}`);
  assert.equal(result.stdout, '', 'hook must not print a decision or context');
  return result;
}

function readSnapshot(home) {
  const file = providerPath(home, 'claude-code');
  assert.equal(fs.existsSync(file), true, 'claude-code snapshot should exist');
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(validateSnapshot(snap), []);
  return snap;
}

function writeTranscript(dir) {
  const file = path.join(dir, 'session.jsonl');
  const lines = [
    { type: 'user', isSidechain: false, message: { role: 'user', content: 'secret prompt text should not be stored in our state' } },
    {
      type: 'assistant',
      isSidechain: false,
      message: {
        id: 'm1',
        role: 'assistant',
        model: 'claude-test-1',
        usage: {
          input_tokens: 100,
          cache_creation_input_tokens: 10,
          cache_read_input_tokens: 20,
          output_tokens: 5,
          output_tokens_details: { thinking_tokens: 2 },
        },
      },
    },
    { type: 'ai-title', aiTitle: '测试对话' },
  ];
  fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  return file;
}

test('Claude Code hook lifecycle emits the expected state and details', () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-transcript-'));
  const transcript = writeTranscript(dir);
  const base = { session_id: 'session-1', transcript_path: transcript, cwd: 'C:\\work' };

  runHook(home, { ...base, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-test-1' });
  let snap = readSnapshot(home);
  assert.equal(snap.state, 'idle');
  assert.equal(snap.provider.name, 'Claude Code');
  assert.equal(snap.session.title, '测试对话');
  assert.equal(snap.session.model.name, 'claude-test-1');
  assert.equal(snap.session.context.usedTokens, 135);
  assert.equal(snap.session.tokens.totalTokens, 135);
  assert.equal(snap.session.tokens.cacheReadTokens, 20);
  assert.equal(snap.session.tasks, undefined);

  runHook(home, {
    ...base,
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Please do the thing — this prompt should become a short fallback only',
  });
  assert.equal(readSnapshot(home).state, 'working');

  runHook(home, {
    ...base,
    hook_event_name: 'PreToolUse',
    tool_name: 'TodoWrite',
    tool_use_id: 'tool-1',
    tool_input: {
      todos: [
        { content: 'Investigate', status: 'completed', activeForm: 'Investigating' },
        { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' },
        { content: 'Ship it', status: 'pending', activeForm: 'Shipping it' },
      ],
    },
    model: 'claude-test-1',
    context_window: { context_window_size: 200000 },
  });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'working');
  assert.equal(snap.session.context.limitTokens, 200000);
  assert.equal(snap.session.context.percent, 0.1);
  assert.equal(snap.session.tasks.total, 3);
  assert.equal(snap.session.tasks.completed, 1);
  assert.equal(snap.session.tasks.inProgress, 1);
  assert.equal(snap.session.tasks.current, 'Write tests');
  assert.equal(snap.session.activity, '正在执行 TodoWrite');

  runHook(home, {
    ...base,
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf /some/path with secret' },
  });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'needs_user');
  assert.equal(snap.attention.kind, 'permission');
  assert.match(snap.attention.message, /等待权限：Bash/);
  assert.equal(JSON.stringify(snap).includes('/some/path'), false, 'tool input must not be copied into snapshot');

  runHook(home, { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: {}, tool_response: {} });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'working');
  assert.equal(snap.attention, null);

  runHook(home, { ...base, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'idle');
  assert.equal(snap.session.tasks.total, 3, 'task progress stays visible at idle');
  assert.equal(snap.session.activity, undefined);

  runHook(home, { ...base, hook_event_name: 'SessionEnd', reason: 'other' });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'offline');
  assert.equal(snap.session, null);
  assert.equal(snap.attention, null);
});

test('Windows elevation commands become needs_user until the tool returns', () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-transcript-'));
  const transcript = path.join(dir, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const base = { session_id: 'session-elevation', transcript_path: transcript, cwd: 'C:\\work' };
  runHook(home, { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Do an elevated check' });

  const marker = 'ELEVATION_TEST_MARKER_9c6a';
  const command = `powershell.exe -NoProfile -Command "Start-Process -FilePath cmd.exe -Verb RunAs -ArgumentList '/c echo ${marker}'"`;
  runHook(home, {
    ...base,
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'elevated-1',
    tool_input: { command, description: 'Trigger UAC' },
  });
  let snap = readSnapshot(home);
  assert.equal(snap.state, 'needs_user');
  assert.equal(snap.attention.kind, 'permission');
  assert.match(snap.attention.message, /管理员权限.*UAC/);
  assert.equal(JSON.stringify(snap).includes(marker), false, 'elevation command must not be copied into snapshots');

  runHook(home, {
    ...base,
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_use_id: 'elevated-1',
    tool_input: {},
    tool_response: {},
  });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'working');
  assert.equal(snap.attention, null);
  runHook(home, { ...base, hook_event_name: 'Stop' });
  assert.equal(readSnapshot(home).state, 'idle');
});

test('Windows elevation detection covers common commands without flagging ordinary ones', () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-transcript-'));
  const transcript = path.join(dir, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const base = { session_id: 'session-elevation-patterns', transcript_path: transcript };
  runHook(home, { ...base, hook_event_name: 'SessionStart', source: 'startup' });

  const positives = [
    "Start-Process powershell -Verb:'RunAs' -ArgumentList '-NoProfile'",
    'gsudo npm install -g something',
    'runas.exe /user:Administrator cmd.exe',
    'sudo apt-get update',
    "$p.StartInfo.Verb = 'RunAs'; $p.Start()",
  ];
  for (const command of positives) {
    runHook(home, { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
    let snap = readSnapshot(home);
    assert.equal(snap.state, 'needs_user', command);
    assert.equal(snap.attention.kind, 'permission', command);
    runHook(home, { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: {} });
    assert.equal(readSnapshot(home).state, 'working', command);
  }

  for (const command of ['Start-Process notepad.exe', 'echo "sudo is only text here"', 'git status']) {
    runHook(home, { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
    const snap = readSnapshot(home);
    assert.equal(snap.state, 'working', command);
    assert.equal(snap.attention, null, command);
  }
});

test('transcript usage deduplicates message ids and keeps only the latest sample', () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-transcript-'));
  const transcript = path.join(dir, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const base = { session_id: 'session-2', transcript_path: transcript, cwd: 'C:\\work' };
  runHook(home, { ...base, hook_event_name: 'SessionStart', source: 'startup' });

  const assistant = (id, input, output, cacheRead = 0) => JSON.stringify({
    type: 'assistant',
    isSidechain: false,
    message: {
      id,
      role: 'assistant',
      model: 'claude-test-2',
      usage: {
        input_tokens: input,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: cacheRead,
        output_tokens: output,
      },
    },
  });

  fs.appendFileSync(transcript, `${assistant('m1', 100, 5)}\n${assistant('m1', 100, 9)}\n`, 'utf8');
  runHook(home, { ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} });
  let snap = readSnapshot(home);
  assert.equal(snap.session.tokens.totalTokens, 109);
  assert.equal(snap.session.context.usedTokens, 109);

  fs.appendFileSync(transcript, `${assistant('m2', 40, 3, 10)}\n`, 'utf8');
  runHook(home, { ...base, hook_event_name: 'Stop' });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'idle');
  assert.equal(snap.session.tokens.totalTokens, 162);
  assert.equal(snap.session.tokens.cacheReadTokens, 10);
  assert.equal(snap.session.tokens.outputTokens, 12);
  assert.equal(snap.session.context.usedTokens, 53);
});

test('TaskCreated / TaskUpdate / TaskCompleted are tracked as the new task list', () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-transcript-'));
  const transcript = path.join(dir, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const base = { session_id: 'session-3', transcript_path: transcript, cwd: 'C:\\work' };
  runHook(home, { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Do three things' });
  runHook(home, { ...base, hook_event_name: 'TaskCreated', task_id: 't1', task_subject: 'First task' });
  runHook(home, { ...base, hook_event_name: 'TaskCreated', task_id: 't2', task_subject: 'Second task' });
  runHook(home, {
    ...base,
    hook_event_name: 'PreToolUse',
    tool_name: 'TaskUpdate',
    tool_input: { taskId: 't1', status: 'in_progress' },
  });
  let snap = readSnapshot(home);
  assert.equal(snap.session.tasks.total, 2);
  assert.equal(snap.session.tasks.inProgress, 1);
  assert.equal(snap.session.tasks.current, 'First task');

  runHook(home, { ...base, hook_event_name: 'TaskCompleted', task_id: 't1', task_subject: 'First task' });
  runHook(home, { ...base, hook_event_name: 'TaskCompleted', task_id: 't2', task_subject: 'Second task' });
  snap = readSnapshot(home);
  assert.equal(snap.session.tasks.completed, 2);
  assert.equal(snap.session.tasks.total, 2);

  runHook(home, { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'A new request' });
  snap = readSnapshot(home);
  assert.equal(snap.state, 'working');
  assert.equal(snap.session.tasks, undefined, 'a fully completed old list is cleared for a new prompt');
});

test('StopFailure yields error and session mode persists through idle / error', () => {
  const home = tempHome();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-transcript-'));
  const transcript = path.join(dir, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const base = { session_id: 'session-4', transcript_path: transcript };
  runHook(home, { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Work' });
  runHook(home, { ...base, hook_event_name: 'StopFailure', error: 'rate limited' });
  const snap = readSnapshot(home);
  assert.equal(snap.state, 'error');
  assert.equal(snap.attention.kind, 'error');
  assert.match(snap.attention.message, /rate limited/);
  runHook(home, { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Retry' });
  assert.equal(readSnapshot(home).state, 'working');
});

test('Claude Code state never stores the full prompt or tool arguments', () => {
  const home = tempHome();
  const secret = 'TOP_SECRET_VALUE_123';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-status-claude-transcript-'));
  const transcript = path.join(dir, 'session.jsonl');
  fs.writeFileSync(transcript, '');
  const base = { session_id: 'session-5', transcript_path: transcript };
  runHook(home, { ...base, hook_event_name: 'UserPromptSubmit', prompt: `${secret} please do a very long task` });
  runHook(home, { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `echo ${secret}` } });
  runHook(home, { ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: `echo ${secret}` } });

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.json')) files.push(p);
    }
  };
  walk(home);
  assert.ok(files.length >= 2);
  for (const file of files) assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false, file);
});

test('installer merges hooks idempotently and preserves existing hooks', () => {
  const settings = {
    theme: 'dark',
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'echo existing-stop' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo existing-tool' }] }],
    },
  };
  assert.equal(patchSettings(settings, false), true);
  assert.equal(settings.hooks.Stop.length, 2);
  assert.equal(settings.hooks.Stop[0].hooks[0].command, 'echo existing-stop');
  for (const event of HOOK_EVENTS) {
    assert.ok(Array.isArray(settings.hooks[event]), event);
    const ours = settings.hooks[event].flatMap((group) => group.hooks).filter((h) => h.command === process.execPath);
    assert.equal(ours.length, 1, event);
    assert.equal(ours[0].type, 'command');
    assert.equal(ours[0].timeout, 10);
    assert.ok(ours[0].args[0].endsWith('hook.mjs'));
  }
  const once = JSON.stringify(settings);
  assert.equal(patchSettings(settings, false), false, 'second install is a no-op');
  assert.equal(JSON.stringify(settings), once);
  assert.equal(patchSettings(settings, true), true);
  assert.equal(JSON.stringify(settings.hooks), JSON.stringify({
    Stop: [{ hooks: [{ type: 'command', command: 'echo existing-stop' }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo existing-tool' }] }],
  }));
  assert.equal(settings.theme, 'dark');
});
