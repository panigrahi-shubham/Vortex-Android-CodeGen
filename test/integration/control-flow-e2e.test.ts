/**
 * Feature: control-flow steps (If / Else if / Else, Repeat N times, Repeat while/until, Exit loop, Fail)
 * Layer: Integration — node:test, the real MobileWright runner with the simulated sample device
 * Real: recording model, Plain and POM generators, project save, MobileWright 1.x runner and report parsing
 * Mocked: the phone (test/fixtures/fake-mobilewright-driver.mjs serves the TradeHub sample screens)
 * Guards: generated control flow that does not compile or run, branches taken wrongly, loops that never end,
 *         Fail steps that do not fail the test or report the wrong step
 * Run: VORTEX_MOBILEWRIGHT_DIR=/path/to/project-with-@mobilewright/test npm run test:integration
 * Needs: a folder whose node_modules has @mobilewright/test (skipped otherwise, NOT passed)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DeviceLeases } from '../../src/devices/device-lease.ts';
import { detectMobilewright, MobilewrightRunner } from '../../src/engines/mobilewright/runner.ts';
import { fromUiSteps, type Recording } from '../../src/model/recording.ts';
import { buildCase, saveCase } from '../../src/project/project.ts';
import { byId, controlSampleRecording, HOME, load, PKG, SAMPLES } from '../support/sample-flow.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT = process.env.VORTEX_MOBILEWRIGHT_DIR ? path.resolve(process.env.VORTEX_MOBILEWRIGHT_DIR) : '';
const env = PROJECT ? detectMobilewright(PROJECT) : null;
const skip = env?.ok ? false : `VORTEX_MOBILEWRIGHT_DIR does not point to a folder with @mobilewright/test installed (${env ? env.problems.join(' ') : 'not set'}): skipped, NOT passed`;
const SIZE = { width: 1080, height: 2400 };

let out: string;
let runner: MobilewrightRunner;
let driverLog: string;

before(() => {
  if (skip) return;
  out = fs.mkdtempSync(path.join(PROJECT, '.vortex-it-'));
  driverLog = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-mw-log-')), 'driver.jsonl');
  process.env.VORTEX_FAKE_SAMPLES = SAMPLES;
  process.env.VORTEX_FAKE_DRIVER_LOG = driverLog;
  runner = new MobilewrightRunner({ leases: new DeviceLeases(), runsDir: path.join(out, '.runs'), testDriverModule: path.join(ROOT, 'test', 'fixtures', 'fake-mobilewright-driver.mjs') });
});

after(() => {
  if (out) fs.rmSync(out, { recursive: true, force: true });
});

function save(rec: Recording, caseSlug: string) {
  const ref = { module: 'logic', case: caseSlug };
  const b = buildCase(rec, ref, { frameworks: ['mobilewright'], mode: 'both', target: 'pom', size: SIZE });
  assert.deepEqual(b.issues, []);
  saveCase(out, ref, { recording: rec, files: b.files, assets: [], mode: 'both', target: 'pom', frameworks: ['mobilewright'], generator: 'it' });
  return Object.fromEntries(b.files.filter((f) => f.role === 'entry').map((f) => [f.variant, path.join('logic', caseSlug, f.path)]));
}

async function run(file: string) {
  fs.writeFileSync(driverLog, '');
  const { id } = await runner.start({ testsDir: out, files: [file], serial: 'mock-device', timeoutMs: 120_000 });
  const result = await runner.wait(id);
  const ops = fs.readFileSync(driverLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { op: string; id?: string; button?: string });
  return { result, ops, output: runner.get(id).output };
}

// Given the seller role, When run, Then the If branch runs, the Repeat runs, and the While loop runs once and leaves through Exit loop.
test('If / Repeat / Repeat while / Exit loop run the intended branches in Plain and POM', { skip }, async () => {
  const e = save(controlSampleRecording(), 'branches');
  for (const f of [e.plain, e.pom]) {
    const { result, ops, output } = await run(f);
    assert.equal(result.status, 'passed', `${f}: ${result.summary}\n${output.slice(-2500)}`);
    const taps = ops.filter((o) => o.op === 'tap' && o.id?.endsWith('home_my_products_button')).length;
    assert.equal(taps, 2, `${f}: My Products is tapped once in the If branch and once in the single loop pass`);
    assert.equal(ops.filter((o) => o.op === 'pressButton' && o.button === 'BACK').length, 2, f);
  }
});

// Given a role that does not match, When run, Then the Else if branch's Fail step fails the test at that step with its message.
test('a Fail step in the Else if branch fails the run at that step with its message', { skip }, async () => {
  const e = save(controlSampleRecording({ roleCheck: 'BUYER' }), 'buyer');
  for (const f of [e.plain, e.pom]) {
    const { result, ops } = await run(f);
    assert.equal(result.status, 'failed', result.summary);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0].step, '6. Fail: Home opened without the seller role', f);
    assert.match(result.failed[0].message, /Home opened without the seller role/);
    assert.ok(!ops.some((o) => o.op === 'tap'), 'the If branch did not run');
  }
});

// Given a While loop whose condition never ends, When run, Then it stops at its pass limit with a clear failure.
test('a While loop that never ends stops at its pass limit and fails clearly', { skip }, async () => {
  const home = load('home.json');
  const search = byId(home, 'home_search_input').target;
  const rec = fromUiSteps([
    { type: 'repeat_while', title: 'Search', target: search, args: { assertion: 'visible', until: false, maxLoops: 2, waitMs: 0 }, screen: HOME },
    { type: 'assert', title: 'Search', target: search, args: { assertion: 'visible' }, screen: HOME },
    { type: 'end', title: '', args: {}, screen: HOME },
  ], { id: 'rec-loop', name: 'endless', module: 'logic', appPackage: PKG, serial: 'mock-device', screen: SIZE, version: 'test' });
  const e = save(rec, 'endless');
  const { result } = await run(e.plain);
  assert.equal(result.status, 'failed', result.summary);
  assert.match(result.failed[0].message, /Step 1: stopped after 2 passes because "Search" is visible stayed true/);
});

// Given a popup button that may be missing, When run, Then the step runs with it, is skipped without it, and an unmarked step still fails.
test('"Skip if not shown" runs the step when the element is there and skips it when it is not', { skip }, async () => {
  const button = byId(load('home.json'), 'home_my_products_button').target!;
  const missing = { ...button, parts: { by: 'id' as const, value: `${PKG}:id/rate_us_later_button` } };
  const rec = (optional: boolean) => fromUiSteps([
    { type: 'tap', title: 'Later', target: missing, mode: 'name', optional, screen: HOME },
    { type: 'tap', title: 'My Products', target: button, mode: 'name', optional: true, screen: HOME },
    { type: 'press', title: 'Back', args: { key: 'BACK' }, screen: HOME },
  ], { id: 'rec-optional', name: 'popup', module: 'logic', appPackage: PKG, serial: 'mock-device', screen: SIZE, version: 'test' });
  const e = save(rec(true), 'popup');
  for (const f of [e.plain, e.pom]) {
    const { result, ops, output } = await run(f);
    assert.equal(result.status, 'passed', `${f}: ${result.summary}\n${output.slice(-2500)}`);
    assert.deepEqual(ops.filter((o) => o.op === 'tap').map((o) => o.id?.split('/').pop()), ['home_my_products_button'], f);
  }
  const { result } = await run(save(rec(false), 'popup-needed').plain);
  assert.equal(result.status, 'failed', 'a normal step still fails when its element is missing');
});
