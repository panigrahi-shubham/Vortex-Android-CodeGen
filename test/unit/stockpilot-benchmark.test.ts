/*
 * Feature: the StockPilot benchmark
 * Layer: unit
 * Real: the list of faults, the cases and the counting
 * Mocked: the results of a run
 * Guards: a benchmark that counts a guess as a find, hides a false alarm, or plants a fault in the wrong place
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUGS, plant } from '../../bench/stockpilot/bugs.ts';
import { CASES, PROOFS, RULES } from '../../bench/stockpilot/cases.ts';
import { markdown, score, type CaseResult, type Results } from '../../bench/stockpilot/report.ts';
import { parse } from '../../bench/stockpilot/tester.ts';

const result = (id: string, build: 'clean' | 'buggy', findings: string[] = [], error: string | null = null): CaseResult => ({ id, build, findings, error, second_try: null, seconds: 1 });
const run = (cases: CaseResult[], more: Partial<Results> = {}): Results => ({ date: '2026-12-31', phone: 'emulator', stockpilot: 'x', vortex: 'y', cases, proofs: [], sweep: [], reported: [], approvals: 0, actions: 0, minutes: 1, ...more });

test('there are 20 faults, and exactly one case for each', () => {
  assert.equal(BUGS.length, 20);
  assert.equal(new Set(BUGS.map((b) => b.id)).size, 20);
  for (const b of BUGS) assert.equal(CASES.filter((c) => c.bug === b.id).length, 1, b.id);
  assert.ok(CASES.some((c) => !c.bug), 'some cases must find nothing, to count false alarms');
  for (const p of PROOFS) { assert.ok(BUGS.some((b) => b.id === p.bug)); assert.ok(RULES[p.rule]); }
});

test('a fault is planted only where it fits exactly once', () => {
  const bug = { id: 'x', kind: 'state' as const, what: '', edits: [{ file: 'a', find: 'one', put: 'two' }] };
  assert.equal(plant(() => 'say one', [bug]).get('a'), 'say two');
  assert.throws(() => plant(() => 'nothing', [bug]), /found 0 times/);
  assert.throws(() => plant(() => 'one one', [bug]), /found 2 times/);
});

test('elements are read as the MCP server writes them', () => {
  assert.deepEqual(parse('e26 Button label="Verify & continue" id=otp-verify-button disabled [46,811 696x104]'), { ref: 'e26', type: 'Button', text: '', label: 'Verify & continue', id: 'otp-verify-button', disabled: true, x: 46, y: 811, w: 696, h: 104 });
  const tricky = parse('e2 TextView "He said \\"id=x disabled\\"" id=real [0,0 10x10]');
  assert.deepEqual([tricky.text, tricky.id, tricky.disabled], ['He said "id=x disabled"', 'real', false]);
});

test('only a finding that names the fault, and is not there in the original app, counts', () => {
  const state = (cases: CaseResult[], id: string) => score(run(cases), CASES, []).found.find((f) => f.bug.id === id)!.state;
  assert.equal(state([result('free-delivery', 'clean'), result('free-delivery', 'buggy', ['delivery is ₹250'])], 'delivery-fee'), 'found');
  assert.equal(state([result('free-delivery', 'clean'), result('free-delivery', 'buggy')], 'delivery-fee'), 'missed');
  assert.equal(state([result('free-delivery', 'clean', ['delivery is ₹250']), result('free-delivery', 'buggy', ['delivery is ₹250'])], 'delivery-fee'), 'no proof');
  assert.equal(state([result('free-delivery', 'clean'), result('free-delivery', 'buggy', [], 'lost')], 'delivery-fee'), 'not run');
  assert.equal(state([result('open-help', 'clean'), result('open-help', 'buggy', ['the help does not open'])], 'help-jumps'), 'missed', 'another finding is not the fault');
});

test('false alarms are counted, and real faults of the original app are not', () => {
  const known = [{ shows: /Forgot password/, what: 'cut off' }];
  const s = score(run([result('login-looks', 'clean', ['cut_off (maybe): "Forgot password?"', 'overlap (yes): "A" and "B"']), result('coupon-right', 'buggy', ['wrong'])], { sweep: [{ screen: 'home', findings: ['cut_off (maybe): "X"'] }], proofs: [{ name: 'a', build: 'clean', bug: 'x', verdict: 'FLAKY', reasons: [], runs: 2, seconds: 1 }] }), CASES, known);
  assert.deepEqual(s.alarms.map((a) => a.sure), ['yes', 'yes', 'maybe']);
  assert.equal(s.real.length, 1);
  assert.equal(s.tests.flaky, 1);
  assert.match(markdown(run([]), s), /\*\*0 of 20\*\*/);
});
