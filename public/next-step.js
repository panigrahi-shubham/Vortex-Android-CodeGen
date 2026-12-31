// Guesses the next step of a recording. Pure: no DOM, no device, no network.
//
// Two sources are combined:
//  - what followed the same steps in the saved tests of this app, and earlier in this test;
//  - what the screen shows: an empty field, the button after a form, a loader, a message, a new title.
// A guess is only made for a control that is on the screen now, and for a check that is true now.
import { isControl } from './logic-tools.js';
import { isEditableControl } from './input-controls.js';

const TOUCH = new Set(['tap', 'longpress', 'doubletap']);
const CHECKS = new Set(['assert', 'wait_visible', 'wait_hidden', 'wait_enabled', 'check_activity']);
const PHONE = new Set(['press', 'hide_keyboard', 'launch_app', 'deep_link', 'swipe']);
const BREAK = '|';                         // branches do not follow each other
const START = '^';
const WEIGHT = [0.35, 0.7, 0.85, 0.95];    // by how many previous steps match
const SHOW = 0.12, MOST = 3;

const lower = (s) => String(s ?? '').trim().toLowerCase();
const tail = (id) => String(id || '').split('/').pop();
const nameOf = (n) => n.text || n.label || tail(n.identifier) || String(n.type).split('.').pop();
const isCheck = (st) => CHECKS.has(st.type);

export function targetKey(parts) {
  if (!parts) return '';
  if (parts.by === 'scoped') return ['scoped', parts.container, lower(parts.anchorText), targetKey(parts.inner)].join('~');
  return `${parts.by}:${parts.by === 'id' ? parts.value : lower(parts.value)}${parts.index === undefined ? '' : '#' + parts.index}`;
}
/** Two steps with the same signature do the same thing to the same control. Typed text is not part of it. */
export function signature(st) {
  const a = st.args || {}, on = targetKey(st.target?.parts) || (st.target ? lower(st.title) : '');
  const how = { assert: `${a.assertion}=${['text', 'contains', 'count'].includes(a.assertion) ? a.expected : ''}`, press: a.key, deep_link: a.url, swipe: a.direction, check_activity: a.activity, network: `${a.answer} ${a.address}` }[st.type] || '';
  return [st.context === 'WEBVIEW' ? 'web' : '', st.type, on, how].join(' ');
}
function tokens(steps, keep = () => true) {
  const out = [{ sig: START }];
  for (const st of steps) {
    if (st.type === 'else' || st.type === 'else_if') out.push({ sig: BREAK });
    else if (!isControl(st) && st.type !== 'sleep' && keep(st)) out.push({ sig: signature(st), st });
  }
  return out;
}

const onScreen = (n) => n && n.visible !== false && n.rect.w > 0 && n.rect.h > 0;
/** The control a saved locator names on this screen, or null when it is missing or not the only one. */
export function findControl(parts, nodes) {
  if (!parts) return null;
  const field = { id: 'identifier', label: 'label', text: 'text', type: 'type' }[parts.by];
  let found;
  if (field) found = nodes.filter((n) => n[field] === parts.value);
  else if (parts.by === 'scoped') {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const inside = (n, box) => { for (let p = n, k = 0; p && k < 100; p = byId.get(p.parentId), k++) if (p.id === box.id) return true; return false; };
    const boxes = nodes.filter((b) => b.identifier === parts.container && nodes.some((n) => n.text === parts.anchorText && inside(n, b)));
    if (boxes.length !== 1) return null;
    if (!parts.inner) return onScreen(boxes[0]) ? boxes[0] : null;
    found = nodes.filter((n) => inside(n, boxes[0]) && n[{ id: 'identifier', label: 'label', text: 'text' }[parts.inner.by]] === parts.inner.value);
  } else return null;
  const n = parts.index === undefined ? (found.length === 1 ? found[0] : null) : found[parts.index];
  return onScreen(n) ? n : null;
}
function holds(args, parts, nodes) {
  const n = findControl(parts, nodes), a = args.assertion;
  if (a === 'hidden') return !n;
  if (a === 'count') return parts.by === 'id' && nodes.filter((x) => x.identifier === parts.value).length === Number(args.expected);
  if (!n) return false;
  const text = n.text || n.label || '';
  return { visible: true, enabled: n.enabled !== false, disabled: n.enabled === false, checked: n.checked === true, unchecked: n.checked === false,
    selected: n.selected === true, unselected: n.selected === false, text: text === args.expected, contains: text.includes(args.expected) }[a] === true;
}

/** Reads saved tests once: flows = [{ name, steps }]. */
export function learn(flows = []) {
  const texts = new Map();
  const model = { texts, flows: flows.map((f) => ({ name: f.name, ref: f.ref, all: tokens(f.steps), actions: tokens(f.steps, (st) => !isCheck(st)) })) };
  for (const f of flows) for (const st of f.steps) {
    if (st.type !== 'type' || st.context === 'WEBVIEW' || !st.target?.parts) continue;
    const key = targetKey(st.target.parts), seen = texts.get(key) || new Map();
    const value = st.secretEnv ? JSON.stringify({ secretEnv: st.secretEnv }) : JSON.stringify({ text: st.args?.text ?? '' });
    seen.set(value, (seen.get(value) || 0) + 1); texts.set(key, seen);
  }
  return model;
}
/** What was typed into this field most often: { text } or { secretEnv }. */
function typedBefore(model, parts) {
  const seen = model.texts.get(targetKey(parts));
  return seen ? JSON.parse([...seen].sort((a, b) => b[1] - a[1])[0][0]) : {};
}

const DANGER = /\b(delete|remove|pay|buy|purchase|order|log ?out|sign ?out|uninstall|reset|transfer|withdraw|discard)\b/i;
const NOT_NEXT = /\b(cancel|back|forgot|skip|clear|close|dismiss|no|deny|help|show|hide|resend|register|sign ?up|create account|google|facebook|apple)\b/i;
const FORWARD = /\b(search|submit|log ?in|sign ?in|continue|next|save|send|done|verify|confirm|apply|add|go|proceed|update|subscribe|find)\b/i;
const words = (n) => [n.text, n.label, tail(n.identifier).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')].join(' ');
const isButton = (n) => /Button/i.test(n.type) || /(^|_)(btn|button|submit)(_|$)/i.test(tail(n.identifier));
const usable = (n) => onScreen(n) && n.enabled !== false && !!n.target?.parts && n.target.kind !== 'coordinate' && !n.target.viaAncestor;
const isEmpty = (n) => !n.text || n.text === n.placeholder;
const middle = (n) => ({ x: Math.round(n.rect.x + n.rect.w / 2), y: Math.round(n.rect.y + n.rect.h / 2) });

/**
 * before: the steps above the place where the next step goes; after: the steps below it.
 * screen: { nodes, activity, appVisible }. Returns at most three guesses, best first:
 * { step, act, node, reason, risky, score }. risky: it may delete, buy or sign out, so one key must not do it.
 * `act` is the phone action, or null when the step is only added to the test.
 * A guess to type without a known text has step.args.text undefined, so the tester is asked for it.
 */
export function predictNext({ before = [], after = [], screen, model = learn() }) {
  const nodes = screen?.nodes || [], out = new Map();
  if (screen?.appVisible === false) return [{ step: { type: 'launch_app', title: 'Launch app', args: {} }, act: { kind: 'launch_app' }, node: null, reason: 'The app is not open', risky: false, score: 0.9 }];
  if (!nodes.length) return [];

  const plain = before.filter((st) => !isControl(st) && st.type !== 'sleep');
  const last = plain.at(-1), following = after.find((st) => !isControl(st));
  // Steps made on this visit to the screen: back to the first one whose control is gone.
  const here = [];
  for (const st of plain.toReversed()) {
    if (!isCheck(st) && (st.context === 'WEBVIEW' || !st.target?.parts ? st.type !== 'hide_keyboard' : !findControl(st.target.parts, nodes))) break;
    here.unshift(st);
  }
  const doneHere = new Set(here.map(signature));
  const sinceAction = plain.slice(plain.findLastIndex((st) => !isCheck(st)) + 1);
  const lastAction = plain.length > sinceAction.length ? plain[plain.length - sinceAction.length - 1] : null;
  const checked = new Set(sinceAction.map(signature));
  for (const s of lastAction?.sugg || []) if (s.on) checked.add(signature({ type: 'assert', title: s.title, target: { parts: s.parts }, args: s }));

  /** Turns a saved step into one for the screen as it is now; null when it cannot be done here. */
  function fit(st) {
    if (st.context === 'WEBVIEW') return null;
    const parts = st.target?.parts, args = structuredClone(st.args || {}), type = st.type;
    if (PHONE.has(type)) {
      const act = { press: { kind: 'key', key: args.key }, deep_link: { kind: 'deep_link', url: args.url }, swipe: args.from && args.to && { kind: 'swipe', x: args.from.x, y: args.from.y, x2: args.to.x, y2: args.to.y, duration: args.duration || 350 } }[type] ?? { kind: type };
      return act && act.kind ? { step: { type, title: st.title, args }, act, node: null } : null;
    }
    if (type === 'check_activity') return args.activity && args.activity === screen.activity ? { step: { type, title: st.title, args }, act: null, node: null } : null;
    if (!parts || st.target.kind === 'coordinate') return null;
    const node = findControl(parts, nodes);
    const saved = { kind: st.target.kind, expr: st.target.expr ?? null, parts, quality: st.target.quality, warnings: st.target.warnings || [], viaAncestor: !!st.target.viaAncestor };
    const target = node && usable(node) ? node.target : saved;
    if (type === 'assert') return holds(args, parts, nodes) ? { step: { type, title: st.title, target, args }, act: null, node } : null;
    if (type === 'wait_hidden') return node ? null : { step: { type, title: st.title, target }, act: null, node: null };
    if (type === 'wait_visible' || type === 'wait_enabled') return node && (type === 'wait_visible' || node.enabled !== false) ? { step: { type, title: st.title, target }, act: null, node } : null;
    if (type === 'scroll_to') return node ? null : { step: { type, title: st.title, target: saved }, act: { kind: 'scroll' }, node: null };
    if (!node || node.enabled === false) return null;
    const at = middle(node);
    if (TOUCH.has(type)) return st.mode === 'coord' ? null : { step: { type, title: st.title, target, ...at, pre: true, mode: 'name' }, act: { kind: type, ...at }, node };
    if ((type === 'type' || type === 'clear') && isEditableControl(node) && usable(node)) {
      if (type === 'clear') return { step: { type, title: st.title, target, ...at, pre: true }, act: { kind: 'clear', ...at, length: (node.text || '').length }, node };
      return { step: { type, title: st.title, target, args: {}, ...typedStep(typedBefore(model, parts)), ...at, pre: true }, act: { kind: 'text' }, node };
    }
    return null;
  }
  const typedStep = (known) => (known.secretEnv ? { args: {}, secretEnv: known.secretEnv } : { args: known.text === undefined ? {} : { text: known.text } });
  function add(st, score, reason) {
    const sig = signature(st);
    if (following && sig === signature(following)) return;                          // already the next step
    if (isCheck(st) ? checked.has(sig) : last && st.type === 'type' && sig === signature(last)) return;
    const old = out.get(sig);
    // Two independent signs for the same step make it more likely; keep the reason of the stronger one.
    if (old) { if (score > old.best) Object.assign(old, { best: score, reason }); old.score = 1 - (1 - old.score) * (1 - score); return; }
    const guess = fit(st);
    if (guess) out.set(sig, { ...guess, reason, score, best: score });
  }

  // ---- what followed the same steps before ----
  const own = { name: 'this test', self: true, all: tokens(before), actions: tokens(before, (st) => !isCheck(st)) };
  const found = new Map();
  for (const view of ['all', 'actions']) {
    const context = own[view].map((t) => t.sig);
    for (let m = Math.min(3, context.length); m >= 1; m--) {
      const wanted = context.slice(-m);
      if (wanted.includes(BREAK)) continue;
      const next = new Map(); let total = 0;
      for (const f of [...model.flows, own]) {
        const seq = f[view], here = new Set();
        for (let i = m; i < seq.length; i++) if (seq[i].st && wanted.every((sig, k) => seq[i - m + k].sig === sig)) here.add(seq[i]);
        if (!here.size) continue;
        const each = 1 / here.size; total += f.self ? 0.7 : 1;
        for (const t of here) { const e = next.get(t.sig) || { st: t.st, weight: 0, tests: new Set() }; e.weight += each * (f.self ? 0.7 : 1); e.tests.add(f); next.set(t.sig, e); }
      }
      for (const [sig, e] of next) {
        const score = WEIGHT[m] * (e.weight / total) * (total / (total + 0.4)) * (view === 'all' ? 1 : 0.95);
        if (score > (found.get(sig)?.score ?? 0)) {
          const saved = [...e.tests].filter((f) => !f.self).length, all = Math.round(total);
          found.set(sig, { st: e.st, score, reason: !saved ? 'You did this earlier in this test' : wanted.length === 1 && wanted[0] === START ? `${saved} of ${Math.max(all, saved)} saved test${all === 1 ? '' : 's'} start${saved === 1 ? 's' : ''} like this` : `Came next in ${saved} of ${Math.max(all, saved)} saved test${all === 1 ? '' : 's'}` });
        }
      }
    }
  }
  // Nothing matched the steps: what other tests do with the controls of this screen.
  const used = new Map();
  for (const f of model.flows) {
    const inTest = new Map();
    for (const { sig, st } of f.all) {
      if (!st?.target?.parts || doneHere.has(sig)) continue;
      // Menus and tabs are on every screen: what was done on this very screen counts more.
      const was = st.screen?.activity, weight = was && screen.activity && was !== screen.activity ? 0.4 : 1;
      if (weight > (inTest.get(sig)?.weight ?? 0)) inTest.set(sig, { st, weight });
    }
    for (const [sig, { st, weight }] of inTest) {
      if (!used.has(sig) && !findControl(st.target.parts, nodes)) continue;
      const e = used.get(sig) || { st, n: 0, tests: 0 }; e.n += weight; if (weight === 1) e.tests++; used.set(sig, e);
    }
  }
  const mostUsed = Math.max(1, ...[...used.values()].map((e) => e.n));
  for (const [sig, e] of used) if (!found.has(sig)) found.set(sig, { st: e.st, score: WEIGHT[0] * (e.n / mostUsed), reason: e.tests ? `Used on this screen in ${e.tests} saved test${e.tests === 1 ? '' : 's'}` : 'Used in your saved tests' });
  for (const { st, score, reason } of found.values()) add(st, score, reason);

  // ---- what the screen shows ----
  const say = (n, type, extra = {}) => ({ type, title: nameOf(n), target: n.target, args: {}, ...extra });
  const didAction = last && !isCheck(last);
  const loader = nodes.find((n) => usable(n) && (/ProgressBar|ProgressIndicator/i.test(n.type) || /loading|shimmer/i.test(tail(n.identifier) + ' ' + n.label)));
  if (loader && didAction) out.set('loader', { step: { type: 'wait_hidden', title: nameOf(loader), target: loader.target }, act: null, node: loader, reason: 'The screen is still loading', score: 0.75, best: 0.75 });

  const ok = nodes.find((n) => usable(n) && isButton(n) && (/(^|_)(button1|permission_allow\w*)$/.test(tail(n.identifier)) || /^(ok|okay|allow|got it|accept|while using the app)$/i.test(n.text)));
  const warning = nodes.filter((n) => /alertTitle|message|dialog/i.test(tail(n.identifier))).some((n) => DANGER.test(n.text));
  if (ok && !warning && !DANGER.test(words(ok))) add(say(ok, 'tap'), 0.7, 'Answers the message on the screen');

  const typed = here.filter((st) => st.type === 'type'), lastTyped = typed.length ? findControl(typed.at(-1).target.parts, nodes) : null;
  const typedNodes = new Set(typed.map((st) => findControl(st.target.parts, nodes)));
  const order = (a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x;
  const fields = nodes.filter((n) => usable(n) && isEditableControl(n) && isEmpty(n) && !typedNodes.has(n)).sort(order);
  const field = (lastTyped && fields.find((n) => order(n, lastTyped) > 0)) || (lastTyped ? null : fields[0]);
  if (field) add(say(field, 'type'), lastTyped ? 0.6 : 0.4, lastTyped ? 'The next empty field' : 'An empty field on this screen');
  if (lastTyped) {
    const pressed = here.slice(here.lastIndexOf(typed.at(-1)) + 1).some((st) => TOUCH.has(st.type) || st.type === 'press');
    const buttons = nodes.filter((n) => usable(n) && isButton(n) && !isEditableControl(n) && n.rect.y + n.rect.h > lastTyped.rect.y && !DANGER.test(words(n)) && !NOT_NEXT.test(words(n)));
    const forward = buttons.filter((n) => FORWARD.test(words(n))).sort(order);
    const button = forward[0] || (buttons.length === 1 ? buttons[0] : null);
    const ready = field ? 0.3 : 0;
    if (!pressed && button) add(say(button, 'tap'), (forward[0] ? 0.62 : 0.42) - ready, 'The button after the field');
    else if (!pressed && !field && /search/i.test(words(lastTyped))) add({ type: 'press', title: 'Enter', args: { key: 'ENTER' } }, 0.45, 'Starts the search');
  }
  if (didAction && last === lastAction) {
    const options = (last.sugg || []).filter((s) => !s.on && s.parts && s.assertion !== 'hidden').map((s) => ({ s, n: findControl(s.parts, nodes) })).filter((x) => x.n);
    const best = options.find((x) => x.s.reason !== 'appeared') || options.find((x) => x.n.text && !isButton(x.n)) || options.find((x) => x.n.text) || options[0];
    if (best) add({ type: 'assert', title: best.s.title, target: { kind: best.s.kind, expr: best.s.expr, parts: best.s.parts }, args: { assertion: best.s.assertion, ...(best.s.expected === undefined ? {} : { expected: best.s.expected }) } }, 0.5, 'Shows that the last step worked');
  }

  return [...out.values()].filter((g) => g.score >= SHOW).sort((a, b) => b.score - a.score).slice(0, MOST)
    .map(({ step, act, node, reason, score }) => ({ step, act, node, reason, risky: !!node && !!act && DANGER.test(step.title + ' ' + words(node)), score: Math.round(score * 100) / 100 }));
}
