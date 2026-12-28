// Crashes and errors of the app since a moment on the phone's clock, with private data hidden.

import type { Adb } from '../devices/device-manager.ts';
import { deviceFacts, parseDeviceLog } from '../reports/device-log.ts';
import { redact } from '../runtime/log-file.ts';
import { mask } from './privacy.ts';

/** Android's own notes about the app, the app's JavaScript, and every error. */
const FILTER = ['AndroidRuntime:E', 'DEBUG:F', 'ActivityManager:I', 'chromium:I', 'ReactNativeJS:W', 'am_crash:I', 'am_anr:I', 'am_proc_start:I', 'am_set_resumed_activity:I', 'wm_set_resumed_activity:I', '*:E'];
const MAX_LINES = 80;

export interface Logs { crashed: boolean; notResponding: boolean; evidence: string[]; errors: string[]; left_out: number; readable: boolean }

const safe = (s: string) => mask(redact(s)).slice(0, 400);

export async function readLogs(adb: Adb, serial: string, app: string, since: number): Promise<Logs> {
  const [out, running] = await Promise.all([
    adb(['-s', serial, 'logcat', '-d', '-b', 'main,system,events,crash', '-v', 'threadtime', '-v', 'epoch', '-t', (since / 1000).toFixed(3), ...FILTER]).catch(() => null),
    adb(['-s', serial, 'shell', 'pidof', app]).catch(() => ''),
  ]);
  if (out === null) return { crashed: false, notResponding: false, evidence: [], errors: [], left_out: 0, readable: false };
  return logsFrom(out, app, since, running.trim().split(/\s+/).map(Number).filter(Boolean));
}

export function logsFrom(out: string, app: string, since: number, running: number[] = []): Logs {
  const lines = parseDeviceLog(out).filter((l) => l.at >= since);
  const facts = deviceFacts(lines, app, since, Infinity);
  // The app gets a new process number after a crash: take every number it had.
  const pids = new Set(running);
  for (const l of lines) {
    if (l.tag === 'am_proc_start') { const [, pid, , name] = l.text.replace(/^\[|\]$/g, '').split(','); if (name === app || name?.startsWith(app + ':')) pids.add(Number(pid)); }
    if (l.tag === 'am_crash') { const [, pid, name] = l.text.replace(/^\[|\]$/g, '').split(','); if (name === app) pids.add(Number(pid)); }
  }
  const errors: string[] = [];
  for (const raw of out.split(/\r?\n/)) {
    const m = /^\s*(\d{9,}\.\d+)\s+(\d+)\s+\d+\s+([WEF])\s+(\S+?)\s*: ?(.*)$/.exec(raw);
    if (!m || Number(m[1]) * 1000 < since || !pids.has(Number(m[2])) || !m[5].trim()) continue;
    const line = safe(`${m[3]} ${m[4]}: ${m[5].trim()}`);
    if (errors.at(-1) !== line) errors.push(line);
  }
  return { crashed: facts.crashed, notResponding: facts.notResponding, evidence: facts.evidence.map(safe), errors: errors.slice(-MAX_LINES), left_out: Math.max(0, errors.length - MAX_LINES), readable: true };
}
