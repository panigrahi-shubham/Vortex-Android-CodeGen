/**
 * Feature: from a failed run back to the recorded step, and the things to check before saving
 * Layer: Unit
 * Guards: a label that differs from the comment in the generated test, a wrong case for a failed file, popup advice on
 *         ordinary buttons, advice that cannot be followed
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { caseOf } from '../../src/engines/mobilewright/runner.ts';
import { stepLabels } from '../../src/model/output.ts';
import { buildCase } from '../../src/project/project.ts';
// @ts-expect-error browser module without types
import { reviewRecording } from '../../public/recording-tools.js';
import { sampleRecording } from '../support/sample-flow.ts';

test('the labels are the numbered comments of the generated tests', () => {
  const rec = sampleRecording();
  rec.events[1].title = 'Two\nlines */';
  const b = buildCase(rec, { module: 'shop', case: 'role' }, { frameworks: ['mobilewright'], mode: 'both', target: 'pom', size: { width: 1080, height: 2400 } });
  const entries = b.files.filter((f) => f.role === 'entry');
  assert.equal(entries.length, 2);
  for (const f of entries) {
    const comments = [...f.content.matchAll(/^\s+\/\/ (\d+\. .*)$/gm)].map((m) => m[1].replace(/ \(web\)$/, ''));
    assert.deepEqual(comments, stepLabels(rec.events), f.path);
  }
});

test('a failed file leads to its saved case only', () => {
  const root = path.resolve('/tests');
  const files = [path.join(root, 'shop', 'role', 'plain', 'role.test.ts'), path.join(root, 'shop', 'other-role', 'plain', 'role.test.ts'), path.join(root, 'loose.test.ts')];
  assert.equal(caseOf(root, files, 'shop/role/plain/role.test.ts'), 'shop/role');
  assert.equal(caseOf(root, files, 'shop\\other-role\\plain\\role.test.ts'), 'shop/other-role');
  assert.equal(caseOf(root, files, 'loose.test.ts'), null);
  assert.equal(caseOf(root, files, 'elsewhere.test.ts'), null);
});

const tap = (title: string, more = {}) => ({ type: 'tap', title, target: { parts: { by: 'text', value: title } }, ...more });
const codes = (steps: object[]) => reviewRecording(steps).map((i: { code: string }) => i.code);

test('popup advice is for typical popup buttons that can be skipped', () => {
  const found = (...a: Parameters<typeof tap>) => codes([tap(...a)]).includes('POPUP');
  for (const t of ['Accept all', 'Got it', 'No, thanks', 'Not now', 'While using the app', 'Don’t allow', "Don't allow"]) assert.ok(found(t), t);
  for (const t of ['Close', 'Allow', 'Accept order', 'Skip', 'Save', 'Delete all']) assert.ok(!found(t), t);
  assert.ok(found('Zulassen', { target: { parts: { by: 'id', value: 'com.android.permissioncontroller:id/permission_allow_foreground_only_button' } } }), 'any language');
  assert.ok(!found('Got it', { optional: true }));
  assert.ok(!found('Got it', { mode: 'coord' }), 'a point on the screen cannot be skipped');
});

test('a recording without any check is pointed out once it is more than a beginning', () => {
  assert.deepEqual(codes([tap('A'), tap('B')]), []);
  assert.deepEqual(codes([tap('A'), tap('B'), tap('C')]), ['NO_CHECKS']);
  assert.deepEqual(codes([tap('A'), tap('B'), tap('C'), { type: 'assert' }]), []);
  assert.deepEqual(codes([tap('A'), tap('B'), tap('C', { sugg: [{ on: true }] })]), []);
  assert.deepEqual(codes([tap('A'), tap('B'), tap('C', { sugg: [{ on: false }] })]), ['NO_CHECKS']);
});
