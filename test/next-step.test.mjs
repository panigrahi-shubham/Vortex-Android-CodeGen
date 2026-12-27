/**
 * Feature: guessing the next step while recording
 * Layer: Unit — pure functions, no phone and no browser
 * Real: public/next-step.js
 * Guards: guesses for controls that are not on the screen, checks that are false now, secrets shown as text,
 *         guesses that press Delete or Pay, steps offered twice, learned order ignored
 * Run: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findControl, learn, predictNext, signature } from '../public/next-step.js';
import { stepSentence } from '../public/step-text.js';

let serial = 0;
const id = (value) => ({ kind: 'testId', expr: `screen.getByTestId('${value}')`, parts: { by: 'id', value }, quality: 100, warnings: [] });
const node = (name, type, o = {}) => ({ id: serial++, parentId: null, type: 'android.widget.' + type, identifier: name, text: '', label: '', placeholder: '', enabled: true, visible: true, checked: null, selected: false,
  rect: { x: 0, y: (o.row ?? 0) * 100, w: 400, h: 80 }, target: id(name), ...o });
const user = (o) => node('user', 'EditText', { label: 'Email', row: 1, ...o }), pass = (o) => node('pass', 'EditText', { label: 'Password', row: 2, ...o });
const login = (o) => node('login', 'Button', { text: 'Log in', row: 3, ...o });
const at = (n) => ({ x: n.rect.x + 200, y: n.rect.y + 40 });
const type = (n, text) => ({ type: 'type', title: n.label, target: id(n.identifier), args: { text }, ...at(n) });
const tap = (name) => ({ type: 'tap', title: name, target: id(name), args: {}, x: 1, y: 1, mode: 'name' });
const check = (name, assertion = 'visible', expected) => ({ type: 'assert', title: name, target: id(name), args: { assertion, ...(expected === undefined ? {} : { expected }) } });
const guess = (before, nodes, flows = [], after = []) => predictNext({ before, after, screen: { nodes, activity: 'a/.B' }, model: learn(flows) });
const said = (list) => list.map((g) => stepSentence(g.step));

test('a form is followed field by field, then its button, without any saved test', () => {
  const u = user(), p = pass(), nodes = [node('title', 'TextView', { text: 'Welcome' }), login(), p, u, node('forgot', 'Button', { text: 'Forgot password', row: 4 })];
  assert.equal(guess([], nodes)[0].step.target.parts.value, 'user');
  const next = guess([type(u, 'a@b.c')], nodes)[0];
  assert.equal(next.step.target.parts.value, 'pass'); assert.equal(next.reason, 'The next empty field');
  assert.equal(next.step.args.text, undefined, 'the tester is asked for the text');
  const last = guess([type(u, 'a@b.c'), type(p, 'x')], nodes);
  assert.deepEqual(said(last), ['Tap "Log in"']);
  assert.deepEqual(last[0].act, { kind: 'tap', x: 200, y: 340 });
  assert.deepEqual(guess([type(u, 'a'), type(p, 'x'), tap('login')], nodes).filter((g) => g.step.type === 'tap'), [], 'the button is not offered again after it was tapped');
});

test('saved tests decide what comes next, and more matching steps count more', () => {
  const nodes = ['a', 'b', 'c', 'd'].map((x, row) => node(x, 'Button', { text: x.toUpperCase(), row }));
  const flows = [['a', 'b', 'c'], ['a', 'b', 'c'], ['d', 'b', 'd']].map((f, i) => ({ name: 't' + i, steps: f.map(tap) }));
  assert.equal(guess([tap('a'), tap('b')], nodes, flows)[0].step.target.parts.value, 'c');
  assert.equal(guess([tap('d'), tap('b')], nodes, flows)[0].step.target.parts.value, 'd');
  assert.match(guess([tap('a'), tap('b')], nodes, flows)[0].reason, /^Came next in 2 of [23] saved tests$/);
  assert.equal(guess([], nodes, flows)[0].reason, '2 of 3 saved tests start like this');
  // a check in between does not break the pattern
  assert.equal(guess([tap('a'), check('a'), tap('b')], nodes, flows)[0].step.target.parts.value, 'c');
  // the step that already follows is not offered
  assert.ok(!said(guess([tap('a'), tap('b')], nodes, flows, [tap('c')])).includes('Tap "c"'));
});

test('only controls that are here, enabled and unique are offered, and only checks that are true now', () => {
  const flows = [{ name: 't', steps: [tap('a'), tap('gone')] }, { name: 'u', steps: [tap('a'), check('a', 'text', 'Old')] }, { name: 'v', steps: [tap('a'), check('a', 'text', 'Now')] }, { name: 'w', steps: [tap('a'), tap('off')] }];
  const nodes = [node('a', 'TextView', { text: 'Now' }), node('off', 'Button', { text: 'Off', enabled: false, row: 1 })];
  assert.deepEqual(said(guess([tap('a')], nodes, flows)), ['Check "a" has text “Now”']);
  assert.deepEqual(guess([tap('a'), check('a', 'text', 'Now')], nodes, flows), [], 'a check is not offered twice');
  const twin = [node('x', 'Button'), node('x', 'Button', { row: 1 })];
  assert.equal(findControl({ by: 'id', value: 'x' }, twin), null);
  assert.equal(findControl({ by: 'id', value: 'x', index: 1 }, twin), twin[1]);
});

test('typed text is remembered; a secret is only a reference and is asked for again', () => {
  const u = user(), p = pass(), secret = { ...type(p), args: {}, secretEnv: 'VORTEX_SECRET_PASSWORD' };
  const flows = [{ name: 't', steps: [type(u, 'seller@example.test'), secret] }];
  assert.equal(guess([], [u, p], flows)[0].step.args.text, 'seller@example.test');
  const next = guess([type(u, 'seller@example.test')], [u, p], flows)[0];
  assert.equal(next.step.secretEnv, 'VORTEX_SECRET_PASSWORD'); assert.equal(next.step.args.text, undefined);
});

test('branches of an If are not read as following each other', () => {
  const nodes = ['a', 'b'].map((x, row) => node(x, 'Button', { text: x, row }));
  const steps = [{ ...check('a'), type: 'if' }, tap('a'), { type: 'else', args: {} }, tap('b'), { type: 'end', args: {} }];
  assert.ok(guess([tap('a')], nodes, [{ name: 't', steps }]).every((g) => !/^Came next/.test(g.reason)));
});

test('the screen alone never suggests a risky button', () => {
  const u = user();
  for (const text of ['Delete account', 'Pay now', 'Place order', 'Log out']) assert.ok(guess([type(u, 'x')], [u, node('go', 'Button', { text, row: 2 })]).every((g) => g.step.type !== 'tap'), text);
  assert.deepEqual(guess([tap('z')], [node('message', 'TextView', { text: 'Delete this product?' }), node('android:id/button1', 'Button', { text: 'OK', row: 2 })]), []);
  // a saved test may contain one: it is offered, but marked so that a single key does not do it
  const del = node('del', 'Button', { text: 'Delete', row: 2 });
  const learned = guess([tap('a')], [node('a', 'Button', { text: 'A' }), del], [{ name: 't', steps: [tap('a'), tap('del')] }])[0];
  assert.equal(learned.step.title, 'del'); assert.equal(learned.risky, true);
  assert.equal(guess([], [u])[0].risky, false);
  assert.equal(guess([tap('z')], [node('com.android.permissioncontroller:id/permission_allow_button', 'Button', { text: 'Allow' })])[0].reason, 'Answers the message on the screen');
});

test('after a tap: wait for a loader, or check what appeared', () => {
  const moved = { ...tap('gone'), sugg: [{ assertion: 'visible', parts: { by: 'id', value: 'bar' }, kind: 'testId', title: 'bar', reason: 'appeared' }, { assertion: 'visible', parts: { by: 'id', value: 'title' }, kind: 'testId', title: 'Orders', reason: 'appeared' }] };
  const nodes = [node('bar', 'FrameLayout'), node('title', 'TextView', { text: 'Orders', row: 1 })];
  assert.deepEqual(said(guess([moved], nodes)), ['Check "Orders" is visible']);
  assert.equal(guess([moved, check('title')], nodes).length, 0);
  assert.equal(guess([moved], [...nodes, node('spin', 'ProgressBar', { row: 2 })])[0].step.type, 'wait_hidden');
  assert.equal(predictNext({ screen: { nodes, appVisible: false } })[0].step.type, 'launch_app');
  assert.deepEqual(predictNext({ screen: { nodes: [] } }), []);
});

test('a signature ignores typed text but not the control or the check', () => {
  const u = user();
  assert.equal(signature(type(u, 'a')), signature(type(u, 'b')));
  assert.notEqual(signature(check('a')), signature(check('a', 'enabled')));
});
