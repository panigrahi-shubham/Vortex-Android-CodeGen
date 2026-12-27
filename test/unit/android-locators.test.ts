/**
 * Feature: "Suggest better locator" on Android's own description of the screen
 * Layer: Unit — node:test
 * Real: the sample screens, the recorder's rules, finding the recorded control, testing and ranking suggestions
 * Mocked: the phone (sample screens) and the AI providers
 * Guards: an AI call when a rule is good enough, a locator for another control, a guess when the screen has changed,
 *         typed text that is sent or used, an invented locator when nothing is unique
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { suggestForStep, type AndroidOptions } from '../../src/locator-ai/android.ts';
import type { LocatorProvider, SuggestContext } from '../../src/locator-ai/types.ts';
import { annotate } from '../../src/locators.js';
import type { UiStep } from '../../src/model/recording.ts';
import { appNodes, parseTree, type TreeNode } from '../../src/tree.js';
import { HOME, PKG, PRODUCTS, SAMPLES } from '../support/sample-flow.ts';

type Plain = { type?: string; id?: string; label?: string; text?: string; at?: number[]; children?: Plain[] };
const draw = (list: Plain[]): object[] => list.map((n) => ({ type: 'android.view.' + (n.type ?? 'View'), identifier: n.id ?? '', label: n.label ?? '', text: n.text ?? '',
  rect: { x: n.at?.[0] ?? 0, y: n.at?.[1] ?? 0, width: n.at?.[2] ?? 100, height: n.at?.[3] ?? 50 }, children: draw(n.children ?? []) }));
/** A screen with these controls inside one app window. */
const screen = (...controls: Plain[]): TreeNode[] => read(JSON.stringify({ elements: [{ type: 'android.widget.FrameLayout', identifier: `${PKG}:id/root`, rect: { x: 0, y: 0, width: 1080, height: 2400 }, children: draw(controls) }] }));
const read = (json: string | Buffer) => { const nodes = appNodes(parseTree(json), PKG); annotate(nodes, PKG); return nodes; };
const sample = (name: string) => read(fs.readFileSync(path.join(SAMPLES, name)));

const sent: SuggestContext[] = [];
const ai = (...locators: [string, string][]): LocatorProvider => ({ name: 'Fake AI', isAvailable: async () => ({ ok: true }), async suggest(c) { sent.push(c); return JSON.stringify({ locators: locators.map(([strategy, value]) => ({ strategy, value, reason: 'It is short.' })) }); } });
const tapOn = (n: TreeNode, over: Partial<UiStep> = {}): UiStep => ({ type: 'tap', title: n.text || n.label || n.identifier.split('/').pop() || n.type.split('.').pop(), target: n.target as UiStep['target'], x: n.rect.x + n.rect.w / 2, y: n.rect.y + n.rect.h / 2, mode: 'name', screen: HOME, ...over });
const suggest = (nodes: TreeNode[] | (() => TreeNode[]), step: UiStep, providers: LocatorProvider[] | null = null, over: Partial<AndroidOptions> = {}) => suggestForStep({
  step, pkg: PKG, exclusive: (job) => job(), readScreen: async () => ({ nodes: typeof nodes === 'function' ? nodes() : nodes, activity: HOME.activity }),
  webviews: { list: async () => [], evaluate: async () => { throw new Error('no page'); } }, providers, secrets: [], ...over,
});
const none = () => { throw new Error('the AI must not be asked'); };
const never: LocatorProvider = { name: 'Never', isAvailable: none, suggest: none };

test('a good rule needs no AI: the ID first, then the other unique locators', async () => {
  const home = sample('home.json'), button = home.find((n) => n.identifier.endsWith('home_my_products_button'))!;
  const r = await suggest(home, tapOn(button), [never]);
  assert.equal(r.locators[0].code, "screen.getByTestId(id('home_my_products_button'))");
  assert.deepEqual([r.warning, r.source, r.locators[0].target.parts], [null, 'rules', { by: 'id', value: `${PKG}:id/home_my_products_button` }]);
});

test('a button in a list row is found by the text of its row, without AI', async () => {
  const products = sample('products.json'), edit = products.filter((n) => n.identifier.endsWith('myproduct_edit_button'))[1];
  const r = await suggest(products, { ...tapOn(edit), screen: PRODUCTS }, [never], { readScreen: async () => ({ nodes: products, activity: PRODUCTS.activity }) });
  assert.equal(r.locators[0].target.parts!.by, 'scoped');
  assert.equal(r.warning, null);
});

const total = screen({ label: 'Pay ₹ 4,500 now', at: [0, 100] }, { type: 'EditText', text: 'my typed address', at: [0, 200] }, { text: 'Call 98765 43210', at: [0, 300] }, { text: 'Pay', at: [0, 400] });
test('AI is asked only when the rules have nothing steady; every answer is tested on the screen', async () => {
  sent.length = 0;
  const pay = total.find((n) => n.label)!;
  const r = await suggest(total, tapOn(pay), [ai(['text', 'Pay'], ['testId', 'pay_now'], ['label', 'Pay ₹ 4,500 now'], ['role', 'button'])]);
  assert.match(r.notes[0], /not allowed/, 'one strategy that is not allowed refuses the whole answer');
  const again = await suggest(total, tapOn(pay), [ai(['text', 'Pay'], ['testId', 'pay_now'], ['label', 'Pay ₹ 4,500 now'])], { secrets: ['typed address'] });
  assert.deepEqual(again.notes.map((n) => n.replace(/^.*, it /, '')), ['matches a different control.', 'matches nothing on the screen.']);
  assert.deepEqual(again.locators.map((l) => l.code), ["screen.getByLabel('Pay ₹ 4,500 now')"]);
  assert.match(again.warning!, /may break/);
  const data = JSON.stringify(sent.at(-1));
  assert.match(data, /Call \[phone\]/);
  assert.doesNotMatch(data, /address|98765/, 'nothing that was typed, and no phone number');
});

test('two matching controls are refused', async () => {
  const twins = screen({ label: '3 items', at: [0, 100], id: `${PKG}:id/chip` }, { label: '4 items', at: [0, 200], id: `${PKG}:id/chip` });
  const r = await suggest(twins, tapOn(twins.find((n) => n.label === '4 items')!), [ai(['testId', 'chip'])]);
  assert.match(r.notes[0], /matches 2 controls/);
});

test('when nothing is unique it says so, asks no AI and invents nothing', async () => {
  const icons = screen({ type: 'ImageView', at: [0, 100] }, { type: 'ImageView', at: [200, 100] });
  const r = await suggest(icons, tapOn(icons[1], { target: { kind: 'coordinate' }, mode: 'coord' }), [never]);
  assert.deepEqual(r.locators, []);
  assert.match(r.warning!, /Android gives no ID, description or text for this control.*ask the developers/i);
  const web = screen({ type: 'WebView', at: [0, 0, 1080, 2000], children: [{ at: [10, 10] }] });
  assert.match((await suggest(web, tapOn(web.at(-1)!, { target: { kind: 'coordinate' }, mode: 'coord' }), [never])).warning!, /debug build/);
});

test('it never guesses which control was recorded', async () => {
  const rows = screen({ text: 'Edit', at: [0, 100] }, { text: 'Edit', at: [0, 200] });
  const second = tapOn(rows[2]);
  assert.equal(second.target!.parts!.index, 1);
  assert.match((await suggest(rows, second)).warning!, /true for only this one/);
  const scrolled = screen({ text: 'Edit', at: [0, 40] }, { text: 'Edit', at: [0, 140] });
  await assert.rejects(async () => suggest(scrolled, second), /cannot tell for certain which control/);
  await assert.rejects(async () => suggest(screen({ text: 'Other' }), second), /not on the screen now/);
  await assert.rejects(async () => suggest(rows, { ...second, title: 'Screen point (3, 4)', target: { kind: 'coordinate' } }), /only knows a point/);
  await assert.rejects(async () => suggest(rows, { ...second, screen: PRODUCTS }), /recorded on the My Products screen/);
});

test('a suggestion is tested on the screen as it is after the answer', async () => {
  let looks = 0;
  const pay = total.find((n) => n.label)!;
  const r = await suggest(() => (looks++ ? screen({ text: 'Thank you' }) : total), tapOn(pay), [ai(['label', 'Pay ₹ 4,500 now'])]);
  assert.match(r.notes[0], /could not be tested, because the screen has changed/);
});

test('an ID that a web framework made up is not called good', async () => {
  const page = screen({ id: 'react-select-2-input', at: [0, 100] });
  const r = await suggest(page, tapOn(page[1]), null);
  assert.equal(r.locators[0].score, 70);
  assert.match(r.warning!, /AI help is off/);
});
