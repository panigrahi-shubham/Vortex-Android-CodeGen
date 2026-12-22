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

/** One-line header for a control step card. */
export function logicSummary(st) {
  const a = st.args || {};
  const who = st.title ? `"${st.title}" ` : '';
  const wait = a.waitMs ? ` (waits up to ${a.waitMs / 1000} s)` : '';
  switch (st.type) {
    case 'if': return `IF ${who}${conditionText(a)}${wait}`;
    case 'else_if': return `ELSE IF ${who}${conditionText(a)}${wait}`;
    case 'else': return 'ELSE';
    case 'end': return 'END';
    case 'repeat': return `REPEAT ${a.times ?? 2} times`;
    case 'repeat_while': return `REPEAT ${a.until ? 'UNTIL' : 'WHILE'} ${who}${conditionText(a)} (at most ${a.maxLoops ?? 20} passes)`;
    case 'break': return 'EXIT LOOP';
    case 'fail': return `FAIL: ${a.message || ''}`;
    default: return st.type;
  }
}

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
  for (const b of open) issues.push({ step: b.step, code: 'OPEN_BLOCK', message: `This ${b.type === 'if' ? 'If' : 'Repeat'} has no End yet. Record the steps it contains, then add End.` });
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

/** Adds a block. With a range, `start` goes before the first step and End after the last; without, both go at the end. */
export function insertBlock(steps, start, range, screen) {
  const next = structuredClone(steps);
  const end = { type: 'end', title: '', args: {}, ...(screen ? { screen } : {}) };
  if (!range) { next.push(start, end); return next; }
  next.splice(range.to, 0, end);
  next.splice(range.from - 1, 0, start);
  return next;
}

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
