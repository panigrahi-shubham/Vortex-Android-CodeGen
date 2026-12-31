// Decides with fixed rules whether a test proves anything. No AI judges a test here.
// VERIFIED needs all of these: it passes three times in a row from a clean start, it fails when the main expected value
// is changed on purpose, it checks a real result, and there is a picture of the result from every run.

import type { MwRunResult } from '../engines/mobilewright/runner.ts';
import type { RecordedEvent, UiStep } from '../model/recording.ts';

export type Verdict = 'VERIFIED' | 'FLAKY' | 'WEAK CHECK' | 'POSSIBLE APP BUG' | 'COULD NOT RUN';
export const RUNS = 3;

export type Source = 'story' | 'business rules' | 'person' | 'unconfirmed';
/** Who said that this result is right. A check that was picked in the recorder was chosen by the person. */
export const sourceOf = (e: RecordedEvent): Source => (/^Expected value from (story|business rules|person|unconfirmed)/.exec(e.comment ?? '')?.[1] as Source | undefined) ?? 'person';

/** "real" compares a value or a state. "words" only looks for a text. "weak" only says that something is there. */
export type Grade = 'real' | 'words' | 'weak';
export function gradeOf(e: RecordedEvent): Grade {
  const c = e.check, p = e.target?.parts;
  if (!c) return 'weak';
  // "The text X has the text X" only says that X is there.
  const same = p?.by === 'text' && ['text', 'contains'].includes(c.kind);
  if (['text', 'contains', 'count', 'checked', 'unchecked', 'enabled', 'disabled', 'selected', 'unselected'].includes(c.kind) && !same) return 'real';
  return (c.kind === 'visible' || same) && (p?.by === 'text' || p?.by === 'label') ? 'words' : 'weak';
}

export interface Main { event: RecordedEvent; grade: Grade; source: Source }
/** The check that carries the test: the last one with a confirmed result, and the strongest kind there is. */
export function mainCheck(events: RecordedEvent[]): Main | null {
  const all = events.filter((e) => e.action.type === 'assert' && e.check).map((event) => ({ event, grade: gradeOf(event), source: sourceOf(event) }));
  const sure = all.filter((m) => m.source !== 'unconfirmed');
  for (const list of [sure, all]) for (const grade of ['real', 'words', 'weak'] as const) { const m = list.filter((x) => x.grade === grade).at(-1); if (m) return m; }
  return null;
}

const FLIP: Record<string, string> = { checked: 'unchecked', unchecked: 'checked', enabled: 'disabled', disabled: 'enabled', selected: 'unselected', unselected: 'selected', visible: 'hidden', hidden: 'visible' };
/** The same test with the main expected value made wrong. `seq` counts from 1. */
export function spoil(steps: UiStep[], seq: number): { steps: UiStep[]; from: string; to: string } {
  const st = structuredClone(steps[seq - 1]), args = (st.args ??= {}) as Record<string, unknown>, kind = String(args.assertion), parts = st.target?.parts;
  let from = String(args.expected ?? kind), to: string;
  if (gradeOf({ check: { kind }, target: { parts } } as unknown as RecordedEvent) === 'words') { from = parts!.value!; to = `${from} (changed by Vortex)`; parts!.value = to; if (args.expected !== undefined) args.expected = to; }
  else if (kind === 'count') { args.expected = Number(args.expected) + 1; to = String(args.expected); }
  else if (kind === 'text' || kind === 'contains') { to = `${from} (changed by Vortex)`; args.expected = to; }
  else { to = FLIP[kind]; args.assertion = to; }
  return { steps: steps.map((s, i) => (i === seq - 1 ? st : s)), from, to };
}

const DOES = new Set(['tap', 'longpress', 'doubletap', 'type', 'type_focused', 'press', 'swipe', 'deep_link', 'clear']);
/** The same test without the last thing it does before the check: a text that is there anyway proves nothing. */
export function withoutLastAction(steps: UiStep[], seq: number): { steps: UiStep[]; left_out: number } | null {
  for (let i = seq - 2; i >= 0; i--) if (DOES.has(steps[i].type)) return { steps: steps.filter((_, k) => k !== i), left_out: i + 1 };
  return null;
}

export interface OneRun { run: number; status: string; seconds: number; failed_step: string | null; pictures: number; folder?: string }
export interface VerifyResult {
  verdict: Verdict;
  reasons: string[];
  main: Main | null;
  runs: OneRun[];
  /** What happened with the value that was made wrong. */
  changed: { from: string; to: string; caught: boolean } | null;
  bug: { step: string | null; expected: string | null; actual: string | null; source: Source; evidence: string[]; pictures: string[] } | null;
  fallbacks: string[];
}

export interface VerifyDeps {
  events: RecordedEvent[];
  steps: UiStep[];
  /** Runs the saved test (null) or a changed copy, each time from a clean start. */
  run(steps: UiStep[] | null, what: string): Promise<{ result: MwRunResult; folder: string }>;
  /** False when nobody has ever seen the control that the check looks for. */
  known(e: RecordedEvent): boolean;
}

const unnamed = (message = 'unknown') => (/no text field has focus/.test(message) ? 'no text field was open when it typed. Probably something else lies over the field, such as a bar at the bottom' : message.split('\n')[0].slice(0, 200));
const stepNo = (r: MwRunResult) => Number(/^(\d+)\./.exec(r.failed[0]?.step ?? '')?.[1] ?? 0);
/** Reasons that have nothing to do with the app or the test. */
const OUTSIDE = new Set(['missing-secret', 'webview', 'unsupported-command', 'session-lost', 'server-lost', 'load-error', 'network-fake', 'permission-popup']);
const isCheck = (e: RecordedEvent | undefined) => e?.action.type === 'assert';

export async function verify(d: VerifyDeps): Promise<VerifyResult> {
  const main = mainCheck(d.events), runs: OneRun[] = [], fallbacks = new Set<string>();
  const out = (verdict: Verdict, reasons: string[], more: Partial<VerifyResult> = {}): VerifyResult => ({ verdict, reasons, main, runs, changed: null, bug: null, fallbacks: [...fallbacks], ...more });
  /** A test whose checks prove nothing needs one run only, to see whether it works at all. */
  const poor = !main ? 'It has no check of a result.'
    : main.source === 'unconfirmed' ? 'Its expected value is what the app showed. Nobody confirmed that it is right: take it from the story, the business rules or the person.'
    : main.grade === 'weak' ? `Its best check only says that something is ${main.event.check!.kind}. Check a value: a text, a number, or a state such as checked or disabled.` : null;
  let last: MwRunResult | null = null;
  for (let n = 1; n <= (poor ? 1 : RUNS); n++) {
    const { result: r, folder } = await d.run(null, `run ${n} of ${poor ? 1 : RUNS}`);
    for (const f of r.fallbacks ?? []) fallbacks.add(f);
    runs.push({ run: n, status: r.status, seconds: Math.round(r.durationMs / 100) / 10, failed_step: r.failed[0]?.step ?? null, pictures: r.artifacts.filter((a) => a.type === 'checkpoint').length, folder });
    const before = last;
    last = r;
    if (r.status !== 'passed' && r.status !== 'failed') return out(before?.status === 'passed' && r.status === 'timeout' ? 'FLAKY' : 'COULD NOT RUN', [r.summary]);
    if (r.status === 'passed' && r.tests?.flaky) return out('FLAKY', ['It passed only after the test runner tried it again.']);
    if (r.status === 'passed' && r.tests?.skipped) return out('COULD NOT RUN', ['A part of the test was skipped.']);
    if (before && before.status !== r.status) return out('FLAKY', [`Run ${n - 1} ${before.status} and run ${n} ${r.status}, with the same app and the same steps.${r.failed[0]?.step ?? before.failed[0]?.step ? ` It failed at step ${r.failed[0]?.step ?? before.failed[0]?.step}` : ''}`]);
    if (r.status === 'failed') {
      const f = r.failed[0], at = d.events[stepNo(r) - 1], kind = f?.diagnosis?.kind ?? 'unknown', crash = kind === 'app-crashed' || kind === 'app-not-responding';
      if (OUTSIDE.has(kind)) return out('COULD NOT RUN', [`${f.diagnosis!.title}. ${f.diagnosis!.hint}`]);
      if (!before) continue; // the same failure must come twice
      if (stepNo(before) !== stepNo(r)) return out('FLAKY', [`It failed at different steps: ${before.failed[0]?.step ?? 'unknown'} and ${f?.step ?? 'unknown'}.`]);
      const bug = { step: f?.step ?? null, expected: f?.diagnosis?.expected ?? null, actual: f?.diagnosis?.actual ?? null, source: at && isCheck(at) ? sourceOf(at) : 'story' as Source, evidence: f?.diagnosis?.evidence ?? [], pictures: r.artifacts.filter((a) => a.type === 'screenshot' && a.file).map((a) => `${folder}/${a.file}`) };
      if (crash) return out('POSSIBLE APP BUG', [`${f.diagnosis!.title} at step ${f.step ?? '?'}, twice in a row.`], { bug });
      if (isCheck(at)) {
        if (sourceOf(at) === 'unconfirmed') return out('WEAK CHECK', ['The app now shows something else than while recording, but nobody confirmed which one is right.']);
        if (!d.known(at)) return out('COULD NOT RUN', [`The check at step ${f.step} looks for a control that Vortex has never seen in this app. Check its locator first.`]);
        return out('POSSIBLE APP BUG', [`The app does not show what the ${sourceOf(at)} says, twice in a row, at step ${f.step}.`], { bug: { ...bug, expected: bug.expected ?? (at.check?.expected !== undefined ? String(at.check.expected) : at.check?.kind ?? null), actual: bug.actual ?? 'the control did not appear in this state' } });
      }
      return out('COULD NOT RUN', [`${f?.step ? `It stops at step ${f.step}, before its checks: ${f.diagnosis?.title ?? f.message}` : `It stops before its checks, at a step that the report does not name: ${unnamed(f?.message)}`}. Look at the screen there: the locator is wrong, a step is missing, or the app is broken.`], { bug: null });
    }
  }
  // It fails in the first run only, and a poor test has just one.
  if (last?.status === 'failed') return out('COULD NOT RUN', [`It does not pass (step ${last.failed[0]?.step ?? 'unknown'}), and ${poor!.charAt(0).toLowerCase()}${poor!.slice(1)}`]);
  if (poor) return out('WEAK CHECK', [poor]);
  if (runs.some((r) => !r.pictures)) return out('WEAK CHECK', ['There is no picture of the result as proof. Add a step "picture" next to the main check; generate_test does that by itself.']);

  // ---- it must be able to fail
  const seq = main!.event.seq, wrong = spoil(d.steps, seq);
  const caughtAt = (r: MwRunResult, no: number) => r.status === 'failed' && r.failed.length > 0 && r.failed.length === (r.tests?.total ?? 1) && r.failed.every((f) => f.step?.startsWith(`${no}.`));
  let r = (await d.run(wrong.steps, 'with a wrong expected value')).result;
  if (!caughtAt(r, seq) && r.status !== 'passed') r = (await d.run(wrong.steps, 'with a wrong expected value, again')).result;
  const changed = { from: wrong.from, to: wrong.to, caught: caughtAt(r, seq) };
  if (r.status === 'passed') return out('WEAK CHECK', [`It still passes when "${wrong.from}" is changed to "${wrong.to}", so the check does not work.`], { changed });
  if (!changed.caught) return out(r.status === 'failed' ? 'FLAKY' : 'COULD NOT RUN', [`With the wrong expected value it did not reach the main check: ${r.failed[0]?.step ?? r.summary}.`], { changed });
  if (main!.grade === 'words') {
    const less = withoutLastAction(d.steps, seq);
    if (!less) return out('WEAK CHECK', ['The test does nothing before it looks for the text.'], { changed });
    const alone = (await d.run(less.steps, `without step ${less.left_out}`)).result;
    if (alone.status === 'passed') return out('WEAK CHECK', [`The text is there also without step ${less.left_out}, so it does not prove that this step worked. Check a value that this step changes.`], { changed });
    if (alone.status !== 'failed') return out('COULD NOT RUN', [alone.summary], { changed });
  }
  return out('VERIFIED', [`Passed ${RUNS} times in a row, failed when "${wrong.from}" was changed to "${wrong.to}", checks a real result, and has pictures.`], { changed });
}
