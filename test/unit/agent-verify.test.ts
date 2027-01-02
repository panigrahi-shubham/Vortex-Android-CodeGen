/*
 * Feature: verify_test, the strict proof that a test is worth something
 * Layer: unit
 * Real: src/agent/verify.ts and the recording model
 * Mocked: the test runs. The fake phone answers what a real run would answer for each kind of test
 * Guards: a test that is called good although it is flaky, checks nothing, or hides a bug of the app
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeOf, mainCheck, spoil, verify, withoutLastAction, type VerifyResult } from '../../src/agent/verify.ts';
import type { MwRunResult } from '../../src/engines/mobilewright/runner.ts';
import { fromUiSteps, type UiStep } from '../../src/model/recording.ts';

const meta = { id: 'r', name: 'n', module: 'm', appPackage: 'com.app', serial: null, screen: { width: 100, height: 200 }, version: 't' };
const tap: UiStep = { type: 'tap', title: 'Save', target: { kind: 'testId', parts: { by: 'id', value: 'save' } } } as UiStep;
const check = (assertion: string, expected?: unknown, by = 'id', value = 'total', from = 'story'): UiStep => ({ type: 'assert', title: value, args: { assertion, ...(expected !== undefined ? { expected } : {}) }, target: { kind: by === 'id' ? 'testId' : by, parts: { by, value } }, comment: `Expected value from ${from}` } as UiStep);

type Say = { status?: string; step?: string; kind?: string; expected?: string; actual?: string; pictures?: number; flaky?: number; fallbacks?: string[] };
const result = (s: Say): MwRunResult => ({
  status: s.status ?? 'passed', category: null, summary: s.status ?? 'passed', exitCode: 0, signal: null, durationMs: 1000, startedAt: '', endedAt: '', cleanup: [], simulated: true,
  tests: { total: 1, passed: s.status === 'failed' ? 0 : 1, failed: s.status === 'failed' ? 1 : 0, skipped: 0, flaky: s.flaky ?? 0 }, fallbacks: s.fallbacks,
  failed: s.status === 'failed' ? [{ test: 't', message: 'x', step: s.step ?? null, details: '', diagnosis: { kind: s.kind ?? 'assertion-mismatch', title: 'T', hint: 'H', expected: s.expected, actual: s.actual } }] : [],
  artifacts: Array.from({ length: s.pictures ?? 1 }, () => ({ type: s.status === 'failed' ? 'screenshot' : 'checkpoint', file: 'a.png' })),
} as MwRunResult);

/** `same` are the answers of the saved test; `other` those of the changed copies, by the text of the request. */
async function of(steps: UiStep[], same: Say[], other: (what: string, steps: UiStep[]) => Say = () => ({ status: 'failed', step: '2. check' }), known = true): Promise<VerifyResult & { asked: string[] }> {
  const asked: string[] = [];
  let i = 0;
  const r = await verify({ events: fromUiSteps(steps, meta).events, steps, known: () => known, run: async (changed, what) => { asked.push(what); return { folder: '/run', result: result(changed ? other(what, changed) : same[Math.min(i++, same.length - 1)]) }; } });
  return { ...r, asked };
}
const good = [tap, check('text', '₹250')];

test('verified: three passes, the wrong value is caught, a real check, and pictures', async () => {
  const r = await of(good, [{}], (_w, steps) => { assert.equal(steps[1].args!.expected, '₹250 (changed by Vortex)'); return { status: 'failed', step: '2. check' }; });
  assert.equal(r.verdict, 'VERIFIED');
  assert.deepEqual(r.asked, ['run 1 of 3', 'run 2 of 3', 'run 3 of 3', 'with a wrong expected value']);
  assert.equal(good[1].args!.expected, '₹250', 'the saved steps are not touched');
});

test('flaky: one failure in three, another step, a retry, or a changed copy that stops elsewhere', async () => {
  assert.equal((await of(good, [{}, {}, { status: 'failed', step: '1. tap' }])).verdict, 'FLAKY');
  assert.equal((await of(good, [{ status: 'failed', step: '2. check' }, {}])).verdict, 'FLAKY');
  assert.equal((await of(good, [{ status: 'failed', step: '1. tap' }, { status: 'failed', step: '2. check' }])).verdict, 'FLAKY');
  assert.equal((await of(good, [{ flaky: 1 }])).verdict, 'FLAKY');
  const r = await of(good, [{}], () => ({ status: 'failed', step: '1. tap' }));
  assert.equal(r.verdict, 'FLAKY');
  assert.equal(r.asked.length, 5, 'the changed copy gets a second chance');
});

test('weak check: nothing checked, only "visible", an unconfirmed value, no picture, or a check that cannot fail', async () => {
  assert.equal((await of([tap], [{}])).verdict, 'WEAK CHECK');
  const visible = await of([tap, check('visible')], [{}]);
  assert.equal(visible.verdict, 'WEAK CHECK');
  assert.equal(visible.asked.length, 1, 'no time is wasted on it');
  const copied = await of([tap, check('text', '₹250', 'id', 'total', 'unconfirmed')], [{}]);
  assert.match(copied.reasons[0], /what the app showed/);
  assert.match((await of(good, [{ pictures: 0 }])).reasons[0], /no picture/);
  assert.match((await of(good, [{}], () => ({}))).reasons[0], /still passes/);
});

test('a text that is there anyway proves nothing', async () => {
  const words = [tap, check('visible', undefined, 'text', 'Saved')];
  assert.equal((await of(words, [{}], (what) => (what.startsWith('without') ? {} : { status: 'failed', step: '2. check' }))).verdict, 'WEAK CHECK');
  const r = await of(words, [{}], (what, steps) => (what.startsWith('without') ? (assert.equal(steps.length, 1), { status: 'failed', step: '1. check' }) : { status: 'failed', step: '2. check' }));
  assert.equal(r.verdict, 'VERIFIED');
  assert.equal(withoutLastAction([check('text', 'a')], 1), null);
});

test('possible app bug: a confirmed result is missing twice, or the app crashes; never for an unconfirmed one', async () => {
  const no: Say = { status: 'failed', step: '2. check', expected: '₹250', actual: '₹999' };
  const bug = await of(good, [no]);
  assert.equal(bug.verdict, 'POSSIBLE APP BUG');
  assert.deepEqual([bug.bug!.expected, bug.bug!.actual, bug.bug!.source, bug.asked.length], ['₹250', '₹999', 'story', 2]);
  assert.equal((await of(good, [{ status: 'failed', step: '1. tap', kind: 'app-crashed' }])).verdict, 'POSSIBLE APP BUG');
  assert.equal((await of(good, [no], undefined, false)).verdict, 'COULD NOT RUN', 'nobody has ever seen this control');
  const two = [tap, check('text', 'x', 'id', 'title', 'unconfirmed'), check('text', '₹250')];
  assert.equal((await of(two, [no])).verdict, 'WEAK CHECK');
});

test('could not run: the way to the check is broken, or the phone or the setup is', async () => {
  assert.equal((await of(good, [{ status: 'failed', step: '1. tap', kind: 'element-not-found' }])).verdict, 'COULD NOT RUN');
  const lost = await of(good, [{ status: 'failed', step: '1. tap', kind: 'session-lost' }]);
  assert.deepEqual([lost.verdict, lost.asked.length], ['COULD NOT RUN', 1]);
  assert.equal((await of(good, [{ status: 'error' }])).verdict, 'COULD NOT RUN');
  assert.equal((await of(good, [{}, { status: 'timeout' }])).verdict, 'FLAKY');
});

test('the main check is the last strong and confirmed one, and every kind can be made wrong', () => {
  const events = fromUiSteps([check('text', 'a'), check('count', 3), check('visible'), check('text', 'b', 'id', 'x', 'unconfirmed')], meta).events;
  assert.equal(mainCheck(events)!.event.seq, 2);
  assert.deepEqual([['text', 'a'], ['count', 3], ['checked'], ['hidden'], ['visible']].map(([k, v]) => gradeOf(fromUiSteps([check(k as string, v)], meta).events[0])), ['real', 'real', 'real', 'weak', 'weak']);
  assert.equal(gradeOf(fromUiSteps([check('text', 'Paid', 'text', 'Paid')], meta).events[0]), 'words', 'the text "Paid" has the text "Paid"');
  assert.equal(spoil([check('count', 3)], 1).to, '4');
  assert.equal(spoil([check('disabled')], 1).to, 'enabled');
});
