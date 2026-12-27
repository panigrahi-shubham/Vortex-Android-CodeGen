// Control-flow steps in the recorder UI: If / Else if / Else / End, Repeat, Repeat while/until, Exit loop, Fail.
// Pure functions only (no DOM, no device): the page and the unit tests share them.
// Steps stay a flat list, like Selenium IDE; blocks are opened by If / Repeat steps and closed by End.

export const CONTROL = new Set(['if', 'else_if', 'else', 'end', 'repeat', 'repeat_while', 'break', 'fail']);
export const OPENS = new Set(['if', 'repeat', 'repeat_while']);
export const CONDITIONAL = new Set(['if', 'else_if', 'repeat_while']);
export const isControl = (st) => CONTROL.has(st?.type);

const CONDITION_TEXT = {
  visible: () => 'is visible', hidden: () => 'is not visible', enabled: () => 'is enabled', disabled: () => 'is disabled',
  text: (x) => `has text "${x ?? ''}"`, contains: (x) => `contains "${x ?? ''}"`, checked: () => 'is checked', unchecked: () => 'is not checked',
  selected: () => 'is selected', unselected: () => 'is not selected', count: (x) => `count is ${x ?? ''}`,
};
export const conditionText = (args = {}) => (CONDITION_TEXT[args.assertion] || (() => ''))(args.expected);

/** Indent level of every step: block contents one level in; Else / Else if / End line up with their If. */
export function blockDepths(steps) {
  let depth = 0;
  return steps.map((st) => {
    if (['else', 'else_if', 'end'].includes(st.type)) {
      const own = Math.max(0, depth - 1);
      if (st.type === 'end') depth = own;
      return own;
    }
    const own = depth;
    if (OPENS.has(st.type)) depth++;
    return own;
  });
}

/** Structure problems, in the words the recorder shows (the server refuses the same recordings when saving). */
export function blockProblems(steps) {
  const issues = [];
  const open = [];
  steps.forEach((st, i) => {
    const n = i + 1;
    const top = open[open.length - 1];
    if (CONDITIONAL.has(st.type) && !st.target?.parts) issues.push({ step: n, code: 'CONDITION_TARGET', message: 'This condition has no control. Delete it and add it again with a control selected.' });
    if (OPENS.has(st.type)) open.push({ type: st.type === 'if' ? 'if' : 'loop', step: n, sawElse: false });
    else if (st.type === 'else' || st.type === 'else_if') {
      if (!top || top.type !== 'if') issues.push({ step: n, code: 'ELSE_WITHOUT_IF', message: `${st.type === 'else' ? 'Else' : 'Else if'} must come after an If and before its End.` });
      else if (top.sawElse) issues.push({ step: n, code: 'AFTER_ELSE', message: `Nothing can follow the Else of the If at step ${top.step} except its End.` });
      else if (st.type === 'else') top.sawElse = true;
    } else if (st.type === 'end') {
      if (!top) issues.push({ step: n, code: 'END_WITHOUT_BLOCK', message: 'This End has no If or Repeat to close.' });
      else open.pop();
    } else if (st.type === 'break' && !open.some((b) => b.type === 'loop')) {
      issues.push({ step: n, code: 'BREAK_OUTSIDE_LOOP', message: 'Exit loop only works inside a Repeat block.' });
    }
  });
  for (const b of open) issues.push({ step: b.step, code: 'OPEN_BLOCK', message: `This ${b.type === 'if' ? 'If' : 'Repeat'} has no End yet. Open its options and choose Close the block.` });
  return issues;
}

/**
 * Parses "3-5" or "4" (1-based, inclusive). Empty text means "no steps inside yet" (null).
 * Throws a message the tester can act on when the range is outside the list or cuts through a block.
 */
export function parseRange(text, steps) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const m = /^(\d+)\s*(?:-|to|–)\s*(\d+)$|^(\d+)$/.exec(s);
  if (!m) throw Error('Write the steps as a range such as 3-5, or a single step number.');
  const from = Number(m[1] ?? m[3]), to = Number(m[2] ?? m[3]);
  if (from < 1 || to > steps.length || from > to) throw Error(`Choose steps between 1 and ${steps.length}, first number first.`);
  let depth = 0;
  for (const st of steps.slice(from - 1, to)) {
    if (st.type === 'end') depth--;
    if ((st.type === 'else' || st.type === 'else_if') && depth === 0) depth = -1;
    if (depth < 0) break;
    if (OPENS.has(st.type)) depth++;
  }
  if (depth !== 0) throw Error(`Steps ${from}-${to} cut through an If or Repeat block. Include the whole block, from its If/Repeat to its End.`);
  return { from, to };
}

const BRANCH = new Set(['else', 'else_if']);

/** Index of the End that closes the If / Repeat at `i`, or -1 when the block is still open. */
export function blockEnd(steps, i) {
  let depth = 0;
  for (let j = i; j < steps.length; j++) {
    if (OPENS.has(steps[j].type)) depth++;
    else if (steps[j].type === 'end' && --depth === 0) return j;
  }
  return -1;
}
/** Index of the If / Repeat that the End at `i` closes, or -1 for an End without a block. */
export function blockStart(steps, i) {
  let depth = 0;
  for (let j = i; j >= 0; j--) {
    if (steps[j].type === 'end') depth++;
    else if (OPENS.has(steps[j].type) && --depth === 0) return j;
  }
  return -1;
}
/** The first Otherwise / Otherwise if / End after `i` that belongs to the same block as the steps right after `i`. */
function branchEnd(steps, i) {
  let depth = 0;
  for (let j = i + 1; j < steps.length; j++) {
    const { type } = steps[j];
    if (depth === 0 && (type === 'end' || BRANCH.has(type))) return j;
    if (OPENS.has(type)) depth++; else if (type === 'end') depth--;
  }
  return steps.length;
}
/** The blocks that are open just before position `at`, outermost first. */
export function openBlocks(steps, at) {
  const open = [];
  for (const st of steps.slice(0, at)) { if (OPENS.has(st.type)) open.push(st.type); else if (st.type === 'end') open.pop(); }
  return open;
}
export const insideLoop = (steps, at) => openBlocks(steps, at).some((type) => type !== 'if');

/** Where the branches of the If at `i` end: { otherwise: index of its Otherwise or -1, end: index of its End or -1 }. */
export function branches(steps, i) {
  let j = i;
  for (;;) {
    j = branchEnd(steps, j);
    if (j >= steps.length) return { otherwise: -1, end: -1 };
    if (steps[j].type === 'end') return { otherwise: -1, end: j };
    if (steps[j].type === 'else') return { otherwise: j, end: blockEnd(steps, i) };
  }
}

/**
 * Adds a block that is always closed. Without a range it goes in at `at`, empty; with a range it wraps those steps.
 * `otherwise` adds an Otherwise branch. Returns the new list and where the next step should go.
 */
export function insertBlock(steps, start, { at = steps.length, range = null, otherwise = false, screen } = {}) {
  const extra = screen ? { screen } : {};
  const tail = [...(otherwise ? [{ type: 'else', title: '', args: {}, ...extra }] : []), { type: 'end', title: '', args: {}, ...extra }];
  const next = [...steps];
  if (!range) { next.splice(at, 0, start, ...tail); return { steps: next, at: at + 1 }; }
  next.splice(range.to, 0, ...tail);
  next.splice(range.from - 1, 0, start);
  return { steps: next, at: range.to + 2 }; // inside Otherwise when there is one, else after End
}

/**
 * Deletes a step so that the blocks stay whole: an If / Repeat goes with everything inside it, an Otherwise with its own branch.
 * Returns the new list and the insertion position that matches `at`.
 */
export function removeStep(steps, i, at = steps.length) {
  let count = 1;
  if (OPENS.has(steps[i].type)) { const end = blockEnd(steps, i); if (end >= 0) count = end - i + 1; }
  else if (BRANCH.has(steps[i].type)) count = branchEnd(steps, i) - i;
  const next = [...steps];
  next.splice(i, count);
  return { steps: next, count, at: at <= i ? at : Math.max(i, at - count) };
}

/** Takes the If / Repeat and its End away and keeps the steps inside. null when it has other branches or no End. */
export function unwrapBlock(steps, i, at = steps.length) {
  const end = blockEnd(steps, i);
  if (end < 0 || branchEnd(steps, i) !== end) return null;
  return { steps: steps.filter((_, j) => j !== i && j !== end), at: at - (at > i ? 1 : 0) - (at > end ? 1 : 0) };
}

/** Moves a step one place up (-1) or down (1). An If / Repeat moves with its whole block; an Otherwise stays inside its If. */
export function moveStep(steps, i, offset) {
  const next = [...steps], st = steps[i];
  if (!st) return next;
  const end = OPENS.has(st.type) ? blockEnd(steps, i) : i, last = end < 0 ? i : end;
  let from = offset < 0 ? i - 1 : last + 1, to = from; // the neighbour that changes places with this step
  if (!steps[from]) return next;
  if (BRANCH.has(st.type)) {
    const beside = steps[from].type;
    if (BRANCH.has(beside)) return next;
    if (offset < 0) { if (OPENS.has(beside)) return next; if (beside === 'end') from = blockStart(steps, from); }
    else { if (beside === 'end') return next; if (OPENS.has(beside)) to = blockEnd(steps, to); }
    if (from < 0 || to < 0) return next;
  }
  const beside = next.splice(from, to - from + 1);
  next.splice(offset < 0 ? from + (last - i + 1) : i, 0, ...beside);
  return next;
}
export const canMove = (steps, i, offset) => moveStep(steps, i, offset).some((st, j) => st !== steps[j]);

/** Condition choices for a selected control, the same checks the Assert menu offers. */
export function conditionChoices(node, countOfId = 0) {
  const out = [['is visible', { assertion: 'visible' }], ['is not visible', { assertion: 'hidden' }], ['is enabled', { assertion: 'enabled' }], ['is disabled', { assertion: 'disabled' }]];
  const cur = node.text || node.label;
  if (cur) out.push([`has text "${cur.slice(0, 28)}"`, { assertion: 'text', expected: cur }]);
  out.push(['contains text...', { assertion: 'contains', ask: 'The text should contain' }]);
  if (node.checked !== null && node.checked !== undefined) out.push(['is checked', { assertion: 'checked' }], ['is not checked', { assertion: 'unchecked' }]);
  if (node.identifier && countOfId) out.push([`count is ${countOfId} (all with this id)`, { assertion: 'count', expected: countOfId, byId: true }]);
  return out;
}

/** Validates the control fields of the step editor; returns the args patch. */
export function controlPatch(st, p) {
  const out = {};
  const whole = (v, min, max, what) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw Error(`${what} must be a whole number from ${min} to ${max}.`);
    return n;
  };
  if (p.times !== undefined) { if (st.type !== 'repeat') throw Error('Only Repeat steps have a count.'); out.times = whole(p.times, 1, 500, 'Repeat count'); }
  if (p.maxLoops !== undefined) { if (st.type !== 'repeat_while') throw Error('Only Repeat while/until steps have a pass limit.'); out.maxLoops = whole(p.maxLoops, 1, 500, 'Maximum passes'); }
  if (p.until !== undefined) { if (st.type !== 'repeat_while') throw Error('Only Repeat while/until steps can switch mode.'); out.until = !!p.until; }
  if (p.waitMs !== undefined) { if (!CONDITIONAL.has(st.type)) throw Error('Only conditions have a wait.'); out.waitMs = whole(p.waitMs, 0, 60000, 'Condition wait (ms)'); }
  if (p.message !== undefined) {
    if (st.type !== 'fail') throw Error('Only Fail steps have a message.');
    const message = String(p.message).trim();
    if (!message || message.length > 500) throw Error('A Fail step needs a message of up to 500 characters.');
    out.message = message;
  }
  return out;
}
