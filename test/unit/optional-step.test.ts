/**
 * Feature: "Skip if not shown" for popups that do not always appear
 * Layer: Unit — node:test
 * Real: recording model, Plain, POM and Classic generators, the sentence shown in the step list
 * Mocked: nothing
 * Guards: changed code for steps that are not marked, a mark that is lost when a recording is reopened,
 *         a mark on a step that has no element to look for
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { stepSentence } from '../../public/step-text.js';
import { generate } from '../../src/codegen.js';
import { generateMobilewrightPlain, generateMobilewrightPom } from '../../src/engines/mobilewright/ts-codegen.ts';
import { fromUiSteps, toUiSteps, type UiStep } from '../../src/model/recording.ts';
import { byId, HOME, load, PKG, webSampleSteps } from '../support/sample-flow.ts';

const SIZE = { width: 1080, height: 2400 };
const META = { id: 'r', name: 'n', module: 'm', appPackage: PKG, serial: null, screen: SIZE, version: 'test' };
const products = () => byId(load('home.json'), 'home_my_products_button').target;
const tap = (extra: Partial<UiStep> = {}): UiStep => ({ type: 'tap', title: 'My Products', target: products(), mode: 'name', x: 285, y: 233, screen: HOME, ...extra });
const both = (steps: UiStep[]) => {
  const rec = fromUiSteps(steps, META), o = { size: SIZE, caseSlug: 'c' };
  const plain = generateMobilewrightPlain(rec, o), pom = generateMobilewrightPom(rec, o);
  assert.deepEqual([plain.issues, pom.issues], [[], []]);
  return [plain.files[0].content, pom.files.find((f) => f.role === 'entry')!.content];
};

test('a step that is not marked is stored and generated exactly as before', () => {
  assert.ok(!('optional' in fromUiSteps([tap()], META).events[0]));
  assert.deepEqual(both([tap({ optional: false })]), both([tap()]));
  assert.ok(!both([tap()]).join().includes('isVisible'));
});

test('a marked tap waits up to 3 s for the element and is skipped without it', () => {
  const [plain, pom] = both([tap({ optional: true })]);
  assert.match(plain, /\/\/ 1\. Tap "My Products", if it is shown\n\s+if \(await screen\.getByTestId\(id\('home_my_products_button'\)\)\.isVisible\(\{ timeout: 3_000 \}\)\) \{\n\s+await screen\.getByTestId\(.*\)\.tap\(\);\n\s+\}/);
  assert.match(pom, /if \(await homePage\.\w+\.isVisible\(\{ timeout: 3_000 \}\)\) \{\n\s+await homePage\.tapMyProducts\w*\(\{ checkFirst: false \}\);\n\s+\}/);
});

test('after a slow screen it waits longer, and the step after a skipped one still has that time', () => {
  const [plain] = both([tap({ settleMs: 5000 }), tap({ optional: true }), tap()]);
  assert.match(plain, /isVisible\(\{ timeout: 15_000 \}\)/);
  assert.match(plain, /\/\/ 3\. .*\n\s+await expect\(.*\)\.toBeVisible\(\{ timeout: 15_000 \}\)/);
});

test('checks accepted for the step run only when the step runs', () => {
  const [plain] = both([tap({ optional: true, sugg: [{ assertion: 'visible', parts: products()!.parts, kind: 'testId', title: 'x', reason: 'r', on: true }] })]);
  assert.match(plain, /\.tap\(\);\n\s+\/\/ then:\n\s+await expect\(.*\)\.toBeVisible\(\);\n\s+\}\n/);
});

test('it works for a web page step and with the "else by position" tap', () => {
  const web = webSampleSteps().map((s) => (s.title === 'Watch' && s.type === 'tap' ? { ...s, optional: true } : s));
  for (const code of both(web)) assert.match(code, /if \(await .*\.isVisible\(\{ timeout: 3_000 \}\)\) \{\n\s+await .*(click|tapWatch)/);
  assert.match(both([tap({ optional: true, mode: 'both' })])[0], /isVisible\(\{ timeout: 3_000 \}\)\) \{\n\s+await tapOrAt/);
});

test('the mark survives saving and reopening, and needs an element to look for', () => {
  const rec = fromUiSteps([tap({ optional: true })], META);
  assert.equal(toUiSteps(rec)[0].optional, true);
  assert.equal(stepSentence(toUiSteps(rec)[0]), 'Tap "My Products" if it is shown');
  assert.equal(stepSentence(tap()), 'Tap "My Products"');
  for (const s of [tap({ optional: true, mode: 'coord' }), { type: 'press', args: { key: 'BACK' }, optional: true, title: '', screen: HOME } as UiStep]) assert.ok(!('optional' in fromUiSteps([s], META).events[0]));
});

test('the Classic file gets the same rule', () => {
  const code = (steps: UiStep[]) => generate(steps, { name: 'n', bundleId: PKG, size: SIZE });
  assert.match(code([tap({ optional: true })]), /if \(await .*\.isVisible\(\{ timeout: 3_000 \}\)\) \{\n\s+await .*\.tap\(\);\n\s+\}/);
  assert.equal(code([tap({ optional: false })]), code([tap()]));
});
