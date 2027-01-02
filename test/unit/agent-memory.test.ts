/*
 * Feature: memory of the connected AI (rules, past bugs, flaky tests, screen map) and suggest_cases
 * Layer: unit
 * Real: src/agent/memory.ts, src/agent/suggest.ts, the files on disk, the saved recordings
 * Mocked: control lists
 * Guards: private data in the files, a file edited by hand that is lost, an app value that is kept as if it were right,
 *         a tested control that is called untested, and a rule or bug that is not found again
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createMemory, screenName, screenSeen } from '../../src/agent/memory.ts';
import { maskNodes } from '../../src/agent/privacy.ts';
import { suggest, type SavedTest } from '../../src/agent/suggest.ts';
import { fromUiSteps, type UiStep } from '../../src/model/recording.ts';
import { parseTree, type TreeNode } from '../../src/tree.js';

const APP = 'com.demo.shop', SIZE = { width: 1000, height: 2000 };
type Raw = { type?: string; text?: string; id?: string; label?: string; enabled?: boolean; checked?: boolean; at?: [number, number, number, number]; kids?: Raw[] };
const tree = (kids: Raw[], root = 'cart-screen'): TreeNode[] => {
  const conv = (r: Raw, i: number): object => ({ type: `android.widget.${r.type ?? 'TextView'}`, text: r.text ?? '', label: r.label ?? '', identifier: r.id ?? '', ...(r.enabled === false ? { enabled: false } : {}), ...(r.checked !== undefined ? { checked: r.checked } : {}), rect: { x: (r.at ?? [20, 0, 0, 0])[0], y: r.at?.[1] ?? 100 + i * 60, width: r.at?.[2] ?? 300, height: r.at?.[3] ?? 50 }, children: (r.kids ?? []).map(conv) });
  return parseTree(JSON.stringify({ data: { elements: [conv({ type: 'FrameLayout', id: root, at: [0, 0, 1000, 2000], kids }, 0)] } }));
};
const seen = (nodes: TreeNode[], conditions: string[] = []) => screenSeen(nodes, maskNodes(nodes), `${APP}/.MainActivity`, SIZE, conditions);
const memory = () => { const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-memory-')); return { out, m: createMemory(() => out) }; };

const cart = tree([
  { text: 'Cart', id: 'cart-title' },
  { type: 'EditText', id: 'cart-coupon-input', label: 'Coupon code', text: 'B2B10' },
  { type: 'Button', id: 'cart-coupon-apply-button', label: 'Apply', kids: [{ text: 'Apply', id: 'cart-coupon-apply-label' }] },
  { type: 'EditText', id: 'cart-item-qty-12', label: 'Quantity', text: '5' }, { type: 'EditText', id: 'cart-item-qty-99', label: 'Quantity', text: '7' },
  { text: '₹12,500', id: 'cart-total' }, { text: 'Call 9876543210', id: 'cart-help' },
  { type: 'Switch', id: 'cart-gst-switch', label: 'GST invoice', checked: true },
  { type: 'Button', label: 'Call 9876543210' },
]);

test('the screen map keeps what exists, not what the app shows, and nothing private', () => {
  const s = seen(cart, ['offline']);
  assert.equal(s.name, 'cart');
  assert.deepEqual(s.items.map((i) => [i.kind, i.value, i.name, !!i.many]), [
    ['text', 'cart-title', 'cart title', false], ['field', 'cart-coupon-input', 'Coupon code', false], ['button', 'cart-coupon-apply-button', 'Apply', false],
    ['field', 'cart-item-qty-#', 'Quantity', true], ['text', 'cart-total', 'cart total', false], ['text', 'cart-help', 'cart help', false], ['switch', 'cart-gst-switch', 'GST invoice', false]]);
  assert.doesNotMatch(JSON.stringify(s), /12,500|98765|B2B10/);
  const native = tree([{ text: 'My orders', id: 'com.demo.shop:id/toolbar_title' }], 'com.demo.shop:id/container');
  assert.equal(screenName(native, maskNodes(native), `${APP}/.OrdersActivity`, SIZE), 'Orders: My orders');
});

test('the map grows, and is written only when there is something new', () => {
  const { m } = memory();
  m.sawScreen(APP, seen(cart));
  const file = m.file(APP, 'screen_map'), time = fs.statSync(file).mtimeMs, text = fs.readFileSync(file, 'utf8');
  m.sawScreen(APP, seen(cart));
  assert.equal(fs.statSync(file).mtimeMs, time);
  m.sawScreen(APP, seen(tree([{ type: 'Switch', id: 'cart-gst-switch', label: 'GST invoice', checked: false }, { type: 'Button', id: 'cart-checkout-button', enabled: false }]), ['dark_mode']));
  const s = m.screens(APP)[0];
  assert.equal(s.items.length, 8);
  assert.deepEqual(s.items.find((i) => i.value === 'cart-gst-switch')!.states, ['enabled', 'off', 'on']);
  assert.deepEqual(s.conditions, ['dark_mode']);
  assert.notEqual(fs.readFileSync(file, 'utf8'), text);
});

test('a person can write the rules by hand, and a slip does not cost them the file', () => {
  const { m } = memory();
  m.putRule(APP, m.makeRule('Free delivery from  ₹10,000', 'cart'));
  const file = m.file(APP, 'business_rules'), data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.rules.push({ text: 'The smallest order is ₹2,000' }, 'nonsense', { text: '' });
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(data));
  const all = m.rules(APP);
  assert.deepEqual(all.map((r) => r.text), ['Free delivery from ₹10,000', 'The smallest order is ₹2,000']);
  assert.match(all[1].id, /^rule-[0-9a-f]{8}$/);
  m.drop(APP, all[0].id);
  assert.deepEqual(m.rules(APP).map((r) => r.id), [all[1].id]);
  fs.writeFileSync(file, '{ "rules": [ oops');
  assert.throws(() => m.rules(APP), /not valid JSON/);
  assert.throws(() => m.putRule(APP, m.makeRule('Another', null)), /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "rules": [ oops');
  assert.throws(() => m.rules('../../etc'), /package/i);
});

test('a flaky test is remembered, and so is that it became stable', () => {
  const { m } = memory();
  m.sawTest(APP, 'cart/total', null);
  assert.deepEqual(m.flaky(APP), []);
  m.sawTest(APP, 'cart/total', 'Run 2 failed. Call 9876543210.');
  m.sawTest(APP, 'cart/total', 'Run 1 failed.');
  assert.deepEqual([m.flaky(APP)[0].times, m.flaky(APP)[0].stable_since], [2, null]);
  m.sawTest(APP, 'cart/total', null);
  assert.ok(m.flaky(APP)[0].stable_since);
});

const step = (type: string, value: string, args: object = {}, comment?: string): UiStep => ({ type, title: value, args, target: { kind: 'testId', parts: { by: 'id', value } }, screen: { name: 'App', activity: null }, ...(comment ? { comment } : {}) }) as UiStep;
const saved = (name: string, steps: UiStep[]): SavedTest => ({ test: `cart/${name}`, rows: [], events: fromUiSteps(steps, { name, module: 'cart', pkg: APP } as unknown as Parameters<typeof fromUiSteps>[1]).events });

test('suggest_cases names the gaps, the rules and the bugs that are alike', () => {
  const { m } = memory(), rule = m.makeRule('A coupon needs an order of ₹5,000', 'cart'), other = m.makeRule('Reports open on Monday', 'reports');
  const bug = (title: string, screen: string | null) => m.makeBug({ title, screen, expected: 'x', actual: 'y', expected_from: 'person', test: null });
  const input = {
    screen: seen(cart), rules: [rule, other], bugs: [bug('Quantity 0 is accepted for a coupon order', 'product'), bug('Photo is upside down', 'profile'), bug('Page is slow', 'cart')],
    flaky: [{ test: 'cart/coupon', times: 1, first: '', last: '', why: 'x', stable_since: null }, { test: 'other/one', times: 1, first: '', last: '', why: 'x', stable_since: null }],
    tests: [saved('coupon', [step('type', 'cart-coupon-input', { text: '' + 'x'.repeat(250) }), step('tap', 'cart-coupon-apply-button'), step('type', 'cart-item-qty-5', { text: '0' }), step('assert', 'cart-total', { assertion: 'text', expected: '₹1' }, `Expected value from business rules: [${rule.id}] ${rule.text}`)])],
  };
  const r = suggest(input);
  assert.deepEqual(r.untested_elements.map((e) => e.value), ['cart-title', 'cart-help', 'cart-gst-switch']);
  const field = (v: string) => r.untested_inputs.find((i) => i.value === v)!.not_tested;
  assert.ok(field('cart-coupon-input').includes('empty') && field('cart-coupon-input').includes('an unknown code') && !field('cart-coupon-input').includes('very long (300 letters)'));
  assert.ok(field('cart-item-qty-#').includes('a negative number') && !field('cart-item-qty-#').includes('0'));
  assert.ok(r.untested_states.some((s) => s.state === 'offline') && r.untested_states.some((s) => s.state === '"GST invoice" off'));
  assert.deepEqual(r.similar_past_bugs.map((b) => b.title), ['Page is slow', 'Quantity 0 is accepted for a coupon order']);
  assert.deepEqual(r.business_rules.map((x) => [x.id, x.has_test]), [[rule.id, true]]);
  assert.deepEqual(r.known_flaky.map((f) => f.test), ['cart/coupon']);
  const seenOffline = suggest({ ...input, screen: seen(cart, ['offline']), tests: [] });
  assert.ok(!seenOffline.untested_states.some((s) => s.state === 'offline'));
  assert.equal(seenOffline.untested_elements.length, 7);
});
