// Atomic disk IPC for Agent Status Dock. No server, no background daemon.
import fs from 'node:fs';
import path from 'node:path';
import {
  assertValidSnapshot,
  providerPath,
  providersDir,
  selectionPath,
  nowIso,
  PROVIDER_ID_RE,
} from './protocol.mjs';

export function ensureHome(home) {
  fs.mkdirSync(providersDir(home), { recursive: true });
  fs.mkdirSync(path.join(home, 'adapters'), { recursive: true });
  return home;
}

/** Write a JSON file through a same-directory temp file and rename. */
export function atomicWriteJson(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
  const tmp = path.join(dir, `.${path.basename(file)}.${suffix}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    throw error;
  }
}

export function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

export function writeSnapshot(home, snapshot) {
  assertValidSnapshot(snapshot);
  ensureHome(home);
  const file = providerPath(home, snapshot.provider.id);
  atomicWriteJson(file, snapshot);
  return file;
}

export function readSnapshot(home, id) {
  if (!PROVIDER_ID_RE.test(id)) throw new Error(`Invalid provider id: ${id}`);
  const value = readJsonFile(providerPath(home, id));
  if (value === undefined) return undefined;
  assertValidSnapshot(value);
  return value;
}

/** Returns [{id, snapshot}] for every valid JSON snapshot; malformed files are reported. */
export function listSnapshots(home) {
  const dir = providersDir(home);
  let names;
  try { names = fs.readdirSync(dir); } catch (error) {
    if (error?.code === 'ENOENT') return { snapshots: [], errors: [] };
    throw error;
  }
  const snapshots = [];
  const errors = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    try {
      const snapshot = readSnapshot(home, id);
      if (snapshot) snapshots.push(snapshot);
    } catch (error) {
      errors.push({ file: path.join(dir, name), error: String(error?.message || error) });
    }
  }
  return { snapshots, errors };
}

export function writeSelection(home, selectedProviderId) {
  if (!PROVIDER_ID_RE.test(selectedProviderId)) throw new Error(`Invalid provider id: ${selectedProviderId}`);
  ensureHome(home);
  atomicWriteJson(selectionPath(home), {
    schemaVersion: 1,
    selectedProviderId,
    updatedAt: nowIso(),
  });
}

export function readSelection(home) {
  const value = readJsonFile(selectionPath(home));
  if (!value || typeof value !== 'object') return undefined;
  const id = value.selectedProviderId;
  return typeof id === 'string' && PROVIDER_ID_RE.test(id) ? id : undefined;
}

/** Write a valid offline snapshot, used when an adapter is installed but not running. */
export function writeOfflineSnapshot(home, provider, liveness = { mode: 'session' }) {
  return writeSnapshot(home, {
    schemaVersion: 1,
    provider,
    state: 'offline',
    liveness,
    heartbeatAt: nowIso(),
    updatedAt: nowIso(),
    attention: null,
    summary: { sessionCount: 0, workingCount: 0, waitingCount: 0 },
    session: null,
  });
}
