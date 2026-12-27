// Reads what the phone itself logged while a test ran: app crashes, "not responding", and which app was in front.
// Every fact comes from a line Android wrote. When the log or the clock cannot be read, there is no answer, never a guess.

import type { Adb } from '../devices/device-manager.ts';

export interface LogLine { at: number; pid: number; tag: string; text: string }

export interface DeviceFacts {
  crashed: boolean;
  notResponding: boolean;
  /** The app in front when the step failed, only when it was not the app under test. */
  front: { pkg: string; kind: 'permission' | 'home' | 'other' } | null;
  /** The lines behind these facts, shortened, for the report. */
  evidence: string[];
}

/** Only these lines leave the phone. */
const FILTER = ['AndroidRuntime:E', 'DEBUG:F', 'ActivityManager:I', 'chromium:I', 'am_crash:I', 'am_anr:I', 'am_proc_start:I', 'am_set_resumed_activity:I', 'wm_set_resumed_activity:I', '*:S'];

/** Phone clock minus computer clock in milliseconds; null when the phone does not say. */
export async function clockOffset(adb: Adb, serial: string): Promise<number | null> {
  const before = Date.now();
  const m = /^\s*(\d{9,}(?:\.\d+)?)/.exec(await adb(['-s', serial, 'shell', 'date', '+%s.%N']).catch(() => ''));
  return m ? Number(m[1]) * 1000 - (before + Date.now()) / 2 : null;
}

/** The log since `since` (phone clock, milliseconds); null when it cannot be read. */
export async function readDeviceLog(adb: Adb, serial: string, since: number): Promise<LogLine[] | null> {
  try {
    return parseDeviceLog(await adb(['-s', serial, 'logcat', '-d', '-b', 'main,system,events,crash', '-v', 'threadtime', '-v', 'epoch', '-t', (since / 1000).toFixed(3), ...FILTER]));
  } catch {
    return null;
  }
}

export function parseDeviceLog(out: string): LogLine[] {
  const lines: LogLine[] = [];
  for (const raw of out.split(/\r?\n/)) {
    const m = /^\s*(\d{9,}\.\d+)\s+(\d+)\s+\d+\s+[VDIWEFA]\s+(\S+?)\s*: ?(.*)$/.exec(raw);
    if (m) lines.push({ at: Number(m[1]) * 1000, pid: Number(m[2]), tag: m[3], text: m[4] });
  }
  return lines.sort((a, b) => a.at - b.at); // stable: lines of one moment keep their order
}

/** Values of an event-log line such as `[0,1234,com.x,...]`. A last text value may itself contain commas. */
const event = (text: string) => text.replace(/^\[|\]$/g, '').split(',');
const short = (s: string) => (s.length > 300 ? s.slice(0, 300) + '...' : s);

/** What happened to `pkg` between two moments (phone clock) that enclose one test. */
export function deviceFacts(all: LogLine[], pkg: string, from: number, to: number): DeviceFacts {
  const own = (process: string | undefined) => process === pkg;
  const resumed = (l: LogLine) => (/^(?:am|wm)_set_resumed_activity$/.test(l.tag) ? /^([\w.]+)\//.exec(event(l.text)[1] ?? '')?.[1] ?? null : null);
  const crashOf = (l: LogLine) => (l.tag === 'am_crash' ? event(l.text)[2] : l.tag === 'AndroidRuntime' ? /^Process: ([\w.:]+), PID:/.exec(l.text)?.[1] : l.tag === 'DEBUG' ? />>> ([\w.:]+) <<</.exec(l.text)?.[1] : undefined);
  const frozen = (l: LogLine) => (l.tag === 'am_anr' ? own(event(l.text)[2]) : l.tag === 'ActivityManager' && own(/^ANR in ([\w.:]+)/.exec(l.text)?.[1]));
  const started = (l: LogLine) => l.tag === 'am_proc_start' && own(event(l.text)[3]);

  // Tests close the app at the start and at the end. The failure belongs to the last stretch in which the app was used.
  let part: LogLine[] = [];
  let current: LogLine[] = [];
  let used = false;
  const close = () => { if (used) part = current; current = []; used = false; };
  for (const l of all) {
    if (l.at < from || l.at > to) continue;
    if (l.tag === 'ActivityManager' && own(/^Force stopping ([\w.]+)/.exec(l.text)?.[1])) { close(); continue; }
    current.push(l);
    used ||= own(resumed(l) ?? undefined) || own(crashOf(l)) || frozen(l) || started(l);
  }
  close();

  const evidence: string[] = [];
  const crash = part.filter((l) => own(crashOf(l)));
  if (crash.length) {
    const java = part.find((l) => l.tag === 'AndroidRuntime' && own(crashOf(l)));
    const native = part.find((l) => l.tag === 'DEBUG' && own(crashOf(l)));
    if (java) {
      const trace = part.filter((l) => l.tag === 'AndroidRuntime' && l.pid === java.pid).map((l) => l.text.trim());
      const errors = trace.map((t, i) => ({ t, i })).filter(({ t }) => /^(?:Caused by: )?[a-z][\w$]*(?:\.[\w$]+)+(?:: |$)/.test(t));
      const root = errors.at(-1);
      if (root) {
        evidence.push(root.t.replace(/^Caused by: /, ''));
        const frames = trace.slice(root.i + 1).filter((t) => t.startsWith('at '));
        const frame = frames.find((t) => t.startsWith(`at ${pkg}.`)) ?? frames[0];
        if (frame) evidence.push(frame);
      }
    } else if (native) {
      evidence.push(...part.filter((l) => l.tag === 'DEBUG' && l.pid === native.pid && /^(?:signal \d|Abort message)/.test(l.text)).slice(0, 2).map((l) => l.text));
    }
    const am = crash.find((l) => l.tag === 'am_crash');
    if (!evidence.length && am) evidence.push(event(am.text).slice(4, 6).filter(Boolean).join(': '));
    if (!evidence.length) evidence.push(crash[0].text.trim());
  }
  const anr = part.filter(frozen);
  if (anr.length) {
    const reason = part.find((l) => l.tag === 'ActivityManager' && l.at >= anr[0].at && /^Reason: /.test(l.text))?.text ?? (anr[0].tag === 'am_anr' ? 'Reason: ' + event(anr[0].text).slice(4).join(',') : anr[0].text);
    evidence.push(reason);
  }

  // A page inside the app (WebView) writes its script errors under the app's own process.
  const pids = new Set(part.filter(started).map((l) => Number(event(l.text)[1])));
  const page = part.filter((l) => l.tag === 'chromium' && pids.has(l.pid)).map((l) => /^\[INFO:CONSOLE[^\]]*\] "(Uncaught .*)", source: (\S*)/.exec(l.text)).filter((m) => m !== null);
  evidence.push(...[...new Set(page.map((m) => `Script error in the app's page: ${m[1]}${m[2] ? ` (${m[2].replace(/[?#].*$/, '')})` : ''}`))].slice(-3));
  const background = new Set(part.map(crashOf).filter((p): p is string => !!p?.startsWith(pkg + ':')));
  for (const p of background) evidence.push(`A background part of the app also crashed (${p})`);

  const last = part.map(resumed).filter((p) => p !== null).at(-1) ?? pkg;
  const component = part.filter((l) => resumed(l)).at(-1)?.text ?? '';
  // without the app itself in this stretch, "another app was in front" would be a guess
  const front = last === pkg || !part.some((l) => own(resumed(l) ?? undefined)) ? null
    : { pkg: last, kind: /GrantPermissions|permissioncontroller/i.test(component) ? 'permission' as const : /launcher|\.home\b/i.test(component) ? 'home' as const : 'other' as const };
  return { crashed: crash.length > 0, notResponding: anr.length > 0, front, evidence: evidence.map(short) };
}
