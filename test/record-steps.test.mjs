// The step list of the Record screen: block-safe editing and plain sentences.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockEnd, blockProblems, branches, canMove, insertBlock, insideLoop, moveStep, openBlocks, removeStep, unwrapBlock } from '../public/logic-tools.js';
import { duplicateStep, editStep, reviewRecording } from '../public/recording-tools.js';
import { controlKind, stepSentence, stepText } from '../public/step-text.js';

const target = { parts: { by: 'id', value: 'x' } };
const s = (type) => ({ type, title: '', args: {}, ...(['if', 'else_if', 'repeat_while'].includes(type) ? { target } : {}) });
const list = (text) => text.split(' ').map((t) => ({ ...s(t.split(':')[0]), id: t }));
const ids = (steps) => steps.map((x) => x.id ?? x.type).join(' ');

test('a new block is always closed and the next step goes inside it', () => {
  const base = list('tap:1 tap:2');
  const plain = insertBlock(base, s('if'), { at: 1 });
  assert.equal(ids(plain.steps), 'tap:1 if end tap:2');
  assert.equal(plain.at, 2);
  const both = insertBlock(base, s('if'), { at: 2, otherwise: true });
  assert.equal(ids(both.steps), 'tap:1 tap:2 if else end');
  assert.deepEqual(blockProblems(both.steps), []);
  assert.equal(base.length, 2, 'the given list is not changed');
});
test('wrapping steps continues after the block, or inside Otherwise', () => {
  const base = list('tap:1 tap:2 tap:3');
  const loop = insertBlock(base, s('repeat'), { range: { from: 1, to: 2 } });
  assert.equal(ids(loop.steps), 'repeat tap:1 tap:2 end tap:3');
  assert.equal(loop.at, 4);
  const cond = insertBlock(base, s('if'), { range: { from: 2, to: 3 }, otherwise: true });
  assert.equal(ids(cond.steps), 'tap:1 if tap:2 tap:3 else end');
  assert.equal(cond.steps[cond.at - 1].type, 'else');
});
test('deleting keeps blocks whole and the insertion position valid', () => {
  const nested = list('tap:1 if repeat tap:2 end:r else fail end:i tap:3');
  assert.equal(blockEnd(nested, 1), 7);
  const all = removeStep(nested, 1, 9);
  assert.equal(ids(all.steps), 'tap:1 tap:3'); assert.equal(all.at, 2); assert.equal(all.count, 7);
  assert.equal(removeStep(nested, 1, 4).at, 1, 'a position inside the block moves to where it was');
  const branch = removeStep(nested, 5, 7);
  assert.equal(ids(branch.steps), 'tap:1 if repeat tap:2 end:r end:i tap:3'); assert.equal(branch.at, 5);
  assert.equal(ids(removeStep(list('if else_if tap else fail end'), 1).steps), 'if else fail end');
  assert.equal(ids(removeStep(list('repeat tap'), 0).steps), 'tap', 'an open block from an older draft only loses its first line');
});
test('unwrap keeps the steps, and refuses blocks with other branches', () => {
  const r = unwrapBlock(list('tap:1 repeat tap:2 end tap:3'), 1, 4);
  assert.equal(ids(r.steps), 'tap:1 tap:2 tap:3'); assert.equal(r.at, 2);
  assert.equal(unwrapBlock(list('if tap else fail end'), 0), null);
  assert.equal(unwrapBlock(list('repeat tap'), 0), null);
});
test('moving never breaks a block', () => {
  const steps = list('tap:1 if tap:2 else fail end tap:3');
  assert.equal(ids(moveStep(steps, 0, 1)), 'if tap:1 tap:2 else fail end tap:3', 'a step can go into a block');
  assert.equal(ids(moveStep(steps, 6, -1)), 'tap:1 if tap:2 else fail tap:3 end');
  assert.equal(ids(moveStep(steps, 1, 1)), 'tap:1 tap:3 if tap:2 else fail end', 'an If moves with everything inside');
  assert.equal(ids(moveStep(steps, 1, -1)), 'if tap:2 else fail end tap:1 tap:3');
  assert.equal(ids(moveStep(steps, 3, -1)), 'tap:1 if else tap:2 fail end tap:3');
  assert.equal(canMove(steps, 0, -1), false); assert.equal(canMove(steps, 6, 1), false);
  assert.equal(canMove(list('if else end'), 1, -1), false); assert.equal(canMove(list('if else end'), 1, 1), false);
  assert.equal(ids(moveStep(list('if repeat tap end:r else end'), 4, -1)), 'if else repeat tap end:r end', 'Otherwise jumps over a whole block');
  // every single move of every step of a nested list stays valid
  const nested = list('tap:1 if repeat tap:2 end:r else fail end:i tap:3');
  nested.forEach((st, i) => { if (st.type !== 'end') for (const d of [-1, 1]) assert.deepEqual(blockProblems(moveStep(nested, i, d)), [], `${st.id} ${d}`); });
});
test('open blocks, branches and loops at a position', () => {
  const steps = list('repeat if tap else fail end:i end:r');
  assert.deepEqual(openBlocks(steps, 3), ['repeat', 'if']);
  assert.equal(insideLoop(steps, 3), true); assert.equal(insideLoop(steps, 7), false); assert.equal(insideLoop(list('if tap end'), 1), false);
  assert.deepEqual(branches(steps, 1), { otherwise: 3, end: 5 });
  assert.deepEqual(branches(list('if else_if tap end'), 0), { otherwise: -1, end: 3 });
  assert.deepEqual(branches(list('if tap'), 0), { otherwise: -1, end: -1 });
});
test('duplicating a block copies all of it with new ids; editing leaves the other steps alone', () => {
  const steps = list('repeat tap:1 end tap:2');
  const twice = duplicateStep(steps, 0);
  assert.deepEqual(twice.map((x) => x.type), ['repeat', 'tap', 'end', 'repeat', 'tap', 'end', 'tap']);
  assert.equal(new Set(twice.map((x) => x.id)).size, 7);
  const edited = editStep(steps, 1, { title: 'New' });
  assert.equal(edited[1].title, 'New'); assert.equal(steps[1].title, ''); assert.equal(edited[3], steps[3]);
});
test('steps read as plain sentences and never show a secret', () => {
  assert.equal(stepSentence({ type: 'tap', title: 'Search' }), 'Tap "Search"');
  assert.equal(stepSentence({ type: 'type', title: 'Name', args: { text: 'steel' } }), 'Type into "Name" “steel”');
  assert.equal(stepSentence({ type: 'type', title: 'PIN', args: { text: '1234' }, secretEnv: 'VORTEX_SECRET_PIN' }), 'Type into "PIN" ••••');
  assert.equal(stepSentence({ type: 'if', title: 'Rate us', args: { assertion: 'visible', waitMs: 1500 } }), 'If "Rate us" is visible, waiting up to 1.5 s');
  assert.equal(stepSentence({ type: 'repeat_while', title: 'Next', args: { assertion: 'enabled', until: true, maxLoops: 5 } }), 'Repeat until "Next" is enabled, at most 5 times');
  assert.equal(stepSentence({ type: 'assert', title: 'Total', args: { assertion: 'count', expected: 4 } }), 'Check "Total" count is 4');
  assert.equal(stepSentence({ type: 'press', args: { key: 'BACK' } }), 'Press Back');
  assert.equal(stepText({ type: 'fail', args: { message: 'No' } }).tone, 'fail');
  assert.equal(controlKind('android.widget.AutoCompleteTextView'), 'Text field'); assert.equal(controlKind('android.widget.ImageButton'), 'Button'); assert.equal(controlKind('android.widget.FrameLayout'), 'Area');
});

test('a fake server answer that nothing checks is pointed out', () => {
  const fake = { type: 'network', title: '', args: { answer: 'offline', address: '' } };
  const check = { type: 'assert', title: 'Total', args: { assertion: 'visible' }, target: { kind: 'text', parts: { by: 'text', value: 'Total' } } };
  const found = (steps) => reviewRecording(steps).filter((x) => x.code === 'FAKE_NOT_CHECKED').map((x) => x.step);
  assert.deepEqual(found([check, fake]), [2]);
  assert.deepEqual(found([fake, check]), []);
});
