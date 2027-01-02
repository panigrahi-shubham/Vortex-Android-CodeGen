/*
 * Feature: smart locators for the connected AI: order, confidence, fallback, and steps that the AI writes
 * Layer: unit
 * Real: src/agent/locators.ts, src/agent/steps.ts, the recording model and the MobileWright generator
 * Mocked: control lists
 * Guards: a fallback that is used without a word, a locator that looks sure and is not, and a hallucinated control
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidates, resolve, stepConfidence, type Finder } from '../../src/agent/locators.ts';
import { riskySteps } from '../../src/agent/risk.ts';
import { remember, stepsFrom, type SeenIds } from '../../src/agent/steps.ts';
import { generateMobilewrightPlain, generateMobilewrightPom } from '../../src/engines/mobilewright/ts-codegen.ts';
import { fromUiSteps, toUiSteps, type UiStep } from '../../src/model/recording.ts';
import { annotate } from '../../src/locators.js';
import { parseTree, type TreeNode } from '../../src/tree.js';

type Raw = { type?: string; text?: string; id?: string; label?: string; at: [number, number, number, number]; kids?: Raw[] };
const tree = (kids: Raw[]): TreeNode[] => {
  const conv = (r: Raw): object => ({ type: `android.widget.${r.type ?? 'TextView'}`, text: r.text ?? '', label: r.label ?? '', identifier: r.id ?? '', rect: { x: r.at[0], y: r.at[1], width: r.at[2], height: r.at[3] }, children: (r.kids ?? []).map(conv) });
  return parseTree(JSON.stringify({ data: { elements: [conv({ type: 'FrameLayout', at: [0, 0, 1000, 2000], kids })] } }));
};
const by = (nodes: TreeNode[], f: (n: TreeNode) => boolean) => nodes.find(f)!;
const order = (nodes: TreeNode[], n: TreeNode) => candidates(nodes, n).map((c) => `${c.finder.by} ${c.confidence}`);

test('the order is id, label, text, relative position, and position in a list last', () => {
  const nodes = tree([{ type: 'Button', id: 'save', label: 'Save changes', text: 'Save', at: [0, 0, 100, 50] }]);
  assert.deepEqual(order(nodes, by(nodes, (n) => n.identifier === 'save')), ['id 95', 'label 85', 'text 75', 'type 25']);
  const rows = tree(['Steel rod', 'Copper wire'].map((t, i): Raw => ({ type: 'ViewGroup', id: 'row', at: [0, 100 + i * 200, 1000, 180], kids: [{ text: t, at: [20, 110 + i * 200, 300, 40] }, { type: 'Button', text: 'Add', id: 'add', at: [700, 110 + i * 200, 200, 60] }] })));
  const add = rows.filter((n) => n.text === 'Add')[1], all = candidates(rows, add);
  assert.deepEqual(all.map((c) => c.finder.by), ['scoped', 'near', 'id']);
  assert.match(all[0].why, /row with the text "Copper wire"/);
  for (const c of all) assert.deepEqual((resolve(rows, [c.finder]) as { node: TreeNode }).node.id, add.id, c.why);
});

test('ids with data in them and changing texts get less confidence', () => {
  const nodes = tree([{ id: 'order-10234', text: '3 items', at: [0, 0, 100, 50] }]);
  const all = candidates(nodes, nodes[1]);
  assert.deepEqual(all.slice(0, 2).map((c) => [c.finder.by, c.confidence]), [['id', 70], ['text', 40]]);
  const field = tree([{ type: 'EditText', text: 'secret note', at: [0, 100, 500, 50] }, { text: 'Remarks', at: [0, 40, 200, 40] }]);
  const of = candidates(field, field[1]);
  assert.ok(!JSON.stringify(of).includes('secret note'), 'what someone typed is not a locator');
  assert.deepEqual(of[0].finder, { by: 'near', side: 'below', anchor: { by: 'text', value: 'Remarks' }, type: 'android.widget.EditText' });
});

test('a fallback is always reported, and two matches are never a match', () => {
  const nodes = tree([{ text: 'Save', id: 'save-new', at: [0, 0, 100, 50] }, { text: 'Edit', at: [0, 100, 100, 50] }, { text: 'Edit', at: [0, 200, 100, 50] }]);
  const wanted: Finder[] = [{ by: 'id', value: 'save' }, { by: 'text', value: 'Edit' }, { by: 'text', value: 'Save' }];
  const r = resolve(nodes, wanted);
  assert.ok('node' in r && r.node.text === 'Save');
  assert.deepEqual(r.fallback, [{ wanted: 'id "save"', why: 'nothing matches', used: 'text "Save"' }, { wanted: 'text "Edit"', why: '2 controls match', used: 'text "Save"' }]);
  assert.equal((resolve(nodes, [{ by: 'text', value: 'Save' }]) as { fallback: unknown }).fallback, null);
  assert.deepEqual(resolve(nodes, wanted.slice(0, 2)), { tried: ['id "save": nothing matches', 'text "Edit": 2 controls match'] });
});

const meta = { id: 'r', name: 'n', module: 'm', appPackage: 'com.app', serial: null, screen: { width: 1000, height: 2000 }, version: 't' };
const step = (more: object = {}): UiStep => ({ type: 'tap', title: 'Save', x: 5, y: 6, pre: true, mode: 'name', args: {}, target: { kind: 'testId', parts: { by: 'id', value: 'save' }, quality: 100, ...more } } as UiStep);

test('the recorder keeps other unique locators, and tests stay the same without the MCP server', () => {
  const nodes = tree([{ type: 'Button', id: 'save', text: 'Save', at: [0, 0, 100, 50] }]);
  annotate(nodes, 'com.app');
  const target = nodes[1].target as NonNullable<UiStep['target']>;
  assert.deepEqual(target.alternatives, [{ kind: 'text', parts: { by: 'text', value: 'Save' } }]);
  const size = meta.screen, code = (s: UiStep) => generateMobilewrightPlain(fromUiSteps([s], meta), { caseSlug: 'c', size }).files[0].content;
  assert.equal(code(step({ alternatives: target.alternatives })), code(step()));
  const again = toUiSteps(fromUiSteps([step({ alternatives: target.alternatives })], meta))[0];
  assert.deepEqual(again.target!.alternatives, target.alternatives);
});

test('a generated fallback asks first, is used only when nothing matches, and says so', () => {
  const rec = fromUiSteps([step({ fallback: { by: 'text', value: 'Save' } }), { ...step({ fallback: 'position' }) }, { ...step({ fallback: { by: 'label', value: 'Name' } }), type: 'type', args: { text: 'Ann' } }], meta);
  for (const g of [generateMobilewrightPlain, generateMobilewrightPom]) {
    const { files, issues } = g(rec, { caseSlug: 'c', size: meta.screen });
    assert.deepEqual(issues, []);
    const spec = files.find((f) => f.role === 'entry')!.content;
    assert.match(spec, /await vortexFallback\([^\n]+, screen\.getByText\('Save'\), 1, 'id "save" was not found; used text "Save"', 5000\)/);
    assert.match(spec, /used the recorded position'[\s\S]*await assertCoordinateScreen\(screen\);\n\s+await screen\.tap\(5, 6\);/);
    assert.match(spec, /screen\.getByLabel\('Name'\)\.fill\(/);
    assert.match(spec, /annotations\.push\(\{ type: 'vortex-fallback'/);
  }
});

test('confidence of recorded steps', () => {
  assert.equal(stepConfidence(step().target), 95);
  assert.equal(stepConfidence({ kind: 'coordinate' }), 10);
  assert.equal(stepConfidence({ kind: 'nth', quality: 40, parts: { by: 'id', value: 'row', index: 2 } }), 40);
});

test('steps written by the AI: only controls that Vortex has seen, with the same risk rules', () => {
  const seen: SeenIds = new Map();
  remember(seen, tree([{ type: 'ViewGroup', id: 'b1', at: [0, 0, 100, 50], kids: [{ text: 'Pay now', at: [0, 0, 50, 20] }] }, { id: 'title', text: 'Cart', at: [0, 100, 100, 50] }]), 'com.app');
  const o = { seen, size: { width: 1000, height: 2000 } };
  const made = stepsFrom([{ do: 'type', element: { by: 'id', value: 'email' }, text: 'a@b.c' }, { do: 'tap', element: { by: 'id', value: 'b1' } }, { do: 'scroll', direction: 'down' }, { do: 'tap', element: { by: 'row', row_id: 'title', row_text: 'Cart' } }, { do: 'back' }], o);
  assert.deepEqual(made.map((s) => s.type), ['type', 'tap', 'swipe', 'tap', 'press']);
  const rec = fromUiSteps(made, meta);
  assert.deepEqual(riskySteps(rec.events).map((r) => [r.step, r.risk.kind]), [[2, 'pay']], 'the words on the button count, not its id');
  assert.deepEqual(generateMobilewrightPlain(rec, { caseSlug: 'c', size: o.size }).issues, []);
  const refused = (s: object, why: RegExp) => assert.throws(() => stepsFrom([s], o), why);
  refused({ do: 'tap', element: { by: 'id', value: 'invented' } }, /has not seen a control with the id "invented"/);
  refused({ do: 'tap', element: { by: 'text', value: 'Call [phone]' } }, /hidden/);
  refused({ do: 'tap', element: { by: 'text', value: 'x' }, fallback: { by: 'id', value: 'invented' } }, /invented/);
  refused({ do: 'open_link', url: "x://a'; reboot" }, /plain link/);
  refused({ do: 'shell' }, /must be one of/);
  refused({ do: 'scroll', direction: 'left' }, /down or up/);
  const link = fromUiSteps(stepsFrom([{ do: 'open_link', url: 'tel:100' }], o), meta);
  assert.equal(riskySteps(link.events)[0].risk.kind, 'call');
  const sly = fromUiSteps(stepsFrom([{ do: 'tap', element: { by: 'text', value: 'Next' }, fallback: { by: 'text', value: 'Delete account' } }], o), meta);
  assert.equal(riskySteps(sly.events)[0].risk.kind, 'delete', 'the fallback counts too');
});
