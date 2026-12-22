/**
 * Feature: control-flow steps (If / Else if / Else / End, Repeat, Repeat while/until, Exit loop, Fail)
 * Layer: Unit — node:test
 * Real: recording model conversion and validation, Plain and POM generators
 * Mocked: nothing
 * Guards: unbalanced blocks accepted or reported with unclear messages, unlimited loops, conditions without an element,
 *         control settings lost when a recording is reopened, generated blocks that do not nest
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateMobilewrightPlain, generateMobilewrightPom } from '../../src/engines/mobilewright/ts-codegen.ts';
import { fromUiSteps, migrateRecording, toUiSteps, type UiStep } from '../../src/model/recording.ts';
import { byId, controlSampleRecording, HOME, load, PKG } from '../support/sample-flow.ts';

const META = { id: 'r', name: 'n', module: 'm', appPackage: PKG, serial: null, screen: { width: 1080, height: 2400 }, version: 'test' };
const search = () => byId(load('home.json'), 'home_search_input').target;
const cond = (type: string, args: Record<string, unknown> = { assertion: 'visible' }): UiStep => ({ type, title: 'Search', target: search(), args, screen: HOME });
const bare = (type: string, args: Record<string, unknown> = {}): UiStep => ({ type, title: '', args, screen: HOME });
const tap = (): UiStep => ({ type: 'tap', title: 'Search', target: search(), mode: 'name', screen: HOME });
const rejects = (steps: UiStep[], message: RegExp) => assert.throws(() => fromUiSteps(steps, META), message);

test('unbalanced or misplaced blocks are refused with the step number and what to do', () => {
  rejects([bare('else'), bare('end')], /Step 1: Else must come after an If/);
  rejects([bare('end')], /Step 1: this End has no If or Repeat to close/);
  rejects([cond('if'), tap()], /Step 1: this If has no End/);
  rejects([bare('repeat', { times: 2 }), tap()], /Step 1: this Repeat has no End/);
  rejects([cond('if'), bare('break'), bare('end')], /Step 2: Exit loop only works inside a Repeat block/);
  rejects([cond('if'), bare('else'), cond('else_if'), bare('end')], /Step 3: Else if cannot follow the Else of the If at step 1/);
  rejects([cond('if'), bare('else'), bare('else'), bare('end')], /Step 3: Else cannot follow the Else/);
  rejects([bare('repeat', { times: 2 }), bare('else'), bare('end')], /Step 2: Else must come after an If/);
});

test('conditions need an element and a supported check; loop and fail settings are bounded', () => {
  rejects([{ ...bare('if'), args: { assertion: 'visible' } }, bare('end')], /Step 1: If needs an element to check/);
  rejects([cond('if', { assertion: 'glows' }), bare('end')], /Step 1: choose what If checks/);
  rejects([cond('if', { assertion: 'count', expected: 'many' }), bare('end')], /count condition needs a whole number/);
  rejects([cond('if', { assertion: 'text' }), bare('end')], /text condition needs the expected text/);
  rejects([{ ...cond('if'), context: 'WEBVIEW' }, bare('end')], /conditions work on app controls/);
  rejects([bare('repeat', { times: 0 }), bare('end')], /Repeat count must be a whole number from 1 to 500/);
  rejects([bare('repeat', { times: 501 }), bare('end')], /from 1 to 500/);
  rejects([cond('repeat_while', { assertion: 'visible', maxLoops: 1000 }), bare('end')], /Maximum passes must be a whole number from 1 to 500/);
  rejects([cond('if', { assertion: 'visible', waitMs: -1 }), bare('end')], /Condition wait \(ms\) must be a whole number from 0 to 60000/);
  rejects([bare('fail', { message: '  ' })], /Fail step needs a message/);
});

test('defaults: Repeat twice, at most 20 While passes, 1 s condition wait', () => {
  const rec = fromUiSteps([bare('repeat'), bare('end'), cond('repeat_while'), bare('end'), cond('if'), bare('end')], META);
  assert.equal(rec.events[0].action.times, 2);
  assert.deepEqual([rec.events[2].action.maxLoops, rec.events[2].action.until, rec.events[2].action.waitMs], [20, false, 1000]);
  assert.equal(rec.events[4].action.waitMs, 1000);
});

test('a saved control flow reopens with every setting and validates again from disk', () => {
  const rec = controlSampleRecording();
  const again = fromUiSteps(toUiSteps(rec), META);
  assert.deepEqual(again.events.map((e) => [e.action.type, e.action.times, e.action.maxLoops, e.action.until, e.action.waitMs, e.action.message, e.check]),
    rec.events.map((e) => [e.action.type, e.action.times, e.action.maxLoops, e.action.until, e.action.waitMs, e.action.message, e.check]));
  const fromDisk = JSON.parse(JSON.stringify(rec));
  assert.doesNotThrow(() => migrateRecording(fromDisk));
  fromDisk.events.pop(); fromDisk.events.splice(-1, 1); // drop the last End: the file is now unbalanced
  assert.throws(() => migrateRecording(fromDisk), /has no End/);
});

test('Plain and POM nest the blocks, keep step comments benchmark-safe and use one condition helper', () => {
  const rec = controlSampleRecording();
  const plain = generateMobilewrightPlain(rec, { size: META.screen, caseSlug: 'c' });
  const pom = generateMobilewrightPom(rec, { size: META.screen, caseSlug: 'c' });
  assert.deepEqual(plain.issues, []);
  assert.deepEqual(pom.issues, []);
  const code = plain.files[0].content;
  const spec = pom.files.find((f) => f.role === 'entry')!.content;
  for (const c of [code, spec]) {
    assert.equal((c.match(/async function vortexCondition/g) ?? []).length, 1);
    assert.equal((c.match(/\{/g) ?? []).length, (c.match(/\}/g) ?? []).length, 'balanced braces');
    // Else / Else if comments sit inside their branch, never between "}" and "else"
    assert.match(c, /\} else if \(await vortexCondition\(.*\)\) \{\n\s+\/\/ 5\. Else if "Search" is visible/);
    assert.match(c, /\} else \{\n\s+\/\/ 7\. Else\n\s+\/\/ 8\. Fail: Home screen did not open\n\s+throw new Error\('Step 8: Home screen did not open'\);/);
    assert.match(c, /for \(let pass1 = 1; pass1 <= 2; pass1\+\+\) \{/);
    assert.match(c, /for \(let pass1 = 0; ; pass1\+\+\) \{\n\s+if \(!\(await vortexCondition\(.*, 0\)\)\) break;\n\s+if \(pass1 === 3\) throw new Error/);
    assert.match(c, /\n\s{8}\/\/ 17\. Exit loop\n\s{8}break;/, 'Exit loop is nested inside the If inside the loop');
  }
  assert.match(code, /getText\(\)\)\.includes\('SELLER'\), 500\)/);
  assert.match(spec, /homePage\.role\.getText\(\)\)\.includes\('SELLER'\)/);
});

test('every condition kind compiles to a non-throwing check', () => {
  const kinds: [string, unknown, RegExp][] = [
    ['visible', undefined, /\(\) => screen\.getByTestId\(id\('home_search_input'\)\)\.isVisible\(\)/],
    ['hidden', undefined, /async \(\) => !\(await .*\.isVisible\(\)\)/],
    ['enabled', undefined, /isVisible\(\)\) && \(await .*\.isEnabled\(\)\)/],
    ['disabled', undefined, /isVisible\(\)\) && !\(await .*\.isEnabled\(\)\)/],
    ['checked', undefined, /isChecked\(\)\)/],
    ['unselected', undefined, /&& !\(await .*\.isSelected\(\)\)/],
    ['text', 'Steel', /getText\(\)\) === 'Steel'/],
    ['contains', 'it\'s', /getText\(\)\)\.includes\('it\\'s'\)/],
    ['count', 3, /\(await .*\.count\(\)\) === 3/],
  ];
  for (const [assertion, expected, re] of kinds) {
    const rec = fromUiSteps([cond('if', { assertion, expected, waitMs: 0 }), tap(), bare('end')], META);
    const code = generateMobilewrightPlain(rec, { size: META.screen, caseSlug: 'k' }).files[0].content;
    assert.match(code, re, assertion);
  }
});
