// Types shared by every generator that reads the recording model.

import type { RecordedEvent } from './recording.ts';
import { addressText, answerText } from '../../public/network-tools.js';

// The retired name remains readable in old manifests; only MobileWright is generated or run.
export type Framework = 'mobilewright' | 'appium';
export type Variant = 'plain' | 'pom';

export interface GeneratedFile {
  /** Path relative to the case folder, always with forward slashes. */
  path: string;
  content: string;
  framework: Framework;
  variant: Variant;
  /** 'entry' = the runnable test file; 'support' = pages, fixtures, data, config. */
  role: 'entry' | 'support';
}

export interface GenerationIssue {
  framework: Framework;
  variant: Variant;
  step: number;
  message: string;
}

export class GenerationError extends Error {
  code = 'VALIDATION';
  httpStatus = 422;
  issues: GenerationIssue[];
  constructor(issues: GenerationIssue[]) {
    super(`${issues.length} problem(s) prevent code generation: ` + issues.map((i) => `${i.framework} ${i.variant}, step ${i.step}: ${i.message}`).join('; '));
    this.issues = issues;
  }
}

/** The comment above each step in a generated test starts with this text. */
export const stepLabels = (events: RecordedEvent[]): string[] => events.map((e) => `${e.seq}. ${describeEvent(e).replace(/\r?\n/g, ' ').replace(/\*\//g, '* /')}`);

export function describeEvent(e: RecordedEvent): string {
  if (e.optional) return `${describeEvent({ ...e, optional: false })}, if it is shown`;
  const t = e.title ? ` "${e.title}"` : '';
  const a = e.action;
  switch (a.type) {
    case 'tap': return `Tap${t}`;
    case 'longpress': return `Long-press${t}`;
    case 'doubletap': return `Double-tap${t}`;
    case 'swipe': return `Swipe ${a.direction ?? ''}`.trim();
    case 'scroll_to': return `Scroll to${t}`;
    case 'type': return `Type into${t}${e.input?.secretEnv ? ' (sensitive)' : ''}`;
    case 'type_focused': return `Type into the focused field${e.input?.secretEnv ? ' (sensitive)' : ''}`;
    case 'adb_command': return `ADB command${t}`;
    case 'press': return `Press ${a.key ?? ''}`.trim();
    case 'wait_visible': return `Wait for${t} to appear`;
    case 'wait_hidden': return `Wait for${t} to disappear`;
    case 'sleep': return `Wait ${a.ms ?? ''} ms`;
    case 'assert': return `Check${t} (${e.check?.kind ?? ''})`;
    case 'clear': return `Clear${t}`;
    case 'hide_keyboard': return 'Hide the keyboard';
    case 'launch_app': return 'Launch the app';
    case 'close_app': return 'Close the app';
    case 'deep_link': return `Open ${a.url ?? 'deep link'}`;
    case 'wait_enabled': return `Wait until${t} is enabled`;
    case 'check_activity': return `Check the screen is ${a.activity ?? ''}`.trim();
    case 'checkpoint': return `Screenshot checkpoint "${a.name ?? 'checkpoint'}"`;
    case 'network': return `Fake the server for ${addressText(a.network)}: ${answerText(a.network)}`;
    case 'network_reset': return 'Back to the real server';
    case 'if': return `If${t} ${describeCondition(e)}`;
    case 'else_if': return `Else if${t} ${describeCondition(e)}`;
    case 'else': return 'Else';
    case 'end': return 'End';
    case 'repeat': return `Repeat ${a.times ?? 2} times`;
    case 'repeat_while': return `Repeat ${a.until ? 'until' : 'while'}${t} ${describeCondition(e)} (at most ${a.maxLoops ?? 20} times)`;
    case 'break': return 'Exit loop';
    case 'fail': return `Fail: ${a.message ?? ''}`.trim();
    default: return a.type;
  }
}

/** "is visible", "has text \"Paid\"", "count is 3" ... */
export function describeCondition(e: RecordedEvent): string {
  const x = e.check?.expected;
  switch (e.check?.kind) {
    case 'visible': return 'is visible';
    case 'hidden': return 'is not visible';
    case 'enabled': return 'is enabled';
    case 'disabled': return 'is disabled';
    case 'text': return `has text "${x ?? ''}"`;
    case 'contains': return `contains "${x ?? ''}"`;
    case 'checked': return 'is checked';
    case 'unchecked': return 'is not checked';
    case 'selected': return 'is selected';
    case 'unselected': return 'is not selected';
    case 'count': return `count is ${x ?? ''}`;
    default: return '';
  }
}

/** Swipe geometry from the recorded start/end points: dominant direction, distance along that axis. */
export function swipeGeometry(e: RecordedEvent): { direction: 'up' | 'down' | 'left' | 'right'; distance: number; startX: number; startY: number; durationMs?: number } | null {
  const { from, to, durationMs } = e.action;
  if (!from || !to || ![from.x, from.y, to.x, to.y].every(Number.isFinite)) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const direction = vertical ? (dy < 0 ? 'up' : 'down') : dx < 0 ? 'left' : 'right';
  return { direction, distance: Math.round(Math.abs(vertical ? dy : dx)), startX: Math.round(from.x), startY: Math.round(from.y), ...(durationMs ? { durationMs: Math.round(durationMs) } : {}) };
}

/** True when the event acts on a recorded position rather than through a locator. */
export function isCoordinateEvent(e: RecordedEvent): boolean {
  const coordTarget = !e.target || e.target.kind === 'coordinate';
  if (coordTarget) return true;
  return e.action.type === 'tap' && e.tapStyle === 'coord';
}
