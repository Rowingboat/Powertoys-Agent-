#!/usr/bin/env node
// Adds the Agent Status Dock band to the Command Palette Dock settings.
// Normally you add it with Dock edit mode. This helper is for scripted installs
// and for Dock configurations where edit mode is hard to reach; close Command
// Palette first so it cannot overwrite the file when it exits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BAND = Object.freeze({
  ProviderId: 'com.agentstatusdock.extension',
  CommandId: 'com.agentstatusdock.band',
  ShowTitles: true,
  ShowSubtitles: false,
});

export function defaultSettingsPath(env = process.env) {
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Packages', 'Microsoft.CommandPalette_8wekyb3d8bbwe', 'LocalState', 'settings.json');
}

function sameBand(item) {
  return item && item.ProviderId === BAND.ProviderId && item.CommandId === BAND.CommandId;
}

function addToBandList(list) {
  if (!Array.isArray(list)) return { list, added: false };
  if (list.some(sameBand)) return { list, added: false };
  return { list: [...list, { ...BAND }], added: true };
}

/**
 * Mutates a parsed Command Palette settings object. Returns a report of what
 * was changed. Adds to the global defaults plus the explicit layout of each
 * enabled+customized display (a customized display does not inherit defaults).
 */
export function addBandToSettings(settings) {
  const dock = settings?.DockSettings;
  if (!dock || typeof dock !== 'object') throw new Error('Settings has no DockSettings object');
  const report = { global: false, monitors: [] };
  dock.EndBands ??= [];
  const globalResult = addToBandList(dock.EndBands);
  dock.EndBands = globalResult.list;
  report.global = globalResult.added;
  if (Array.isArray(dock.MonitorConfigs)) {
    for (const monitor of dock.MonitorConfigs) {
      if (!monitor || monitor.Enabled !== true) continue;
      if (!monitor.IsCustomized) continue;
      if (!Array.isArray(monitor.EndBands)) monitor.EndBands = [];
      if (monitor.EndBands.some(sameBand)) continue;
      monitor.EndBands.push({ ...BAND });
      report.monitors.push(monitor.DisplayNameOverride || monitor.MonitorHardwareId || monitor.MonitorDeviceId || '(unknown monitor)');
    }
  }
  return report;
}

export function writePatchedSettings(file, options = {}) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const settings = JSON.parse(raw);
  const report = addBandToSettings(settings);
  const changed = report.global || report.monitors.length > 0;
  if (changed && !options.dryRun) {
    if (!options.noBackup) {
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
      const backup = `${file}.agent-status-dock-${stamp}.bak`;
      fs.copyFileSync(file, backup);
      report.backup = backup;
    }
    const tmp = `${file}.agent-status-dock.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  }
  report.changed = changed;
  return report;
}

function main() {
  const args = process.argv.slice(2);
  let file = defaultSettingsPath();
  let dryRun = false;
  let noBackup = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--settings') file = path.resolve(args[++i]);
    else if (args[i] === '--dry-run') dryRun = true;
    else if (args[i] === '--no-backup') noBackup = true;
    else throw new Error(`Unknown option: ${args[i]}`);
  }
  const report = writePatchedSettings(file, { dryRun, noBackup });
  console.log(JSON.stringify({ file, ...report }, null, 2));
  if (!report.changed) console.log('Agent Status Dock band is already in the Dock settings.');
  else if (!dryRun) console.log('Restart Command Palette so it reads the updated Dock layout.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  try { main(); } catch (error) { console.error(`add-dock-band failed: ${error.message}`); process.exitCode = 1; }
}
