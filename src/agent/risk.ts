// Decides, with fixed rules, whether an action could pay, call, message, delete or post. Such an action needs the
// person's approval each time. When a control has no name at all, nobody can tell what it does, so that needs approval too.
// This is a safety net and not a proof: an app can hide a payment behind a button called "Next".

import { isEditableControl } from '../../public/input-controls.js';
import type { RecordedEvent } from '../model/recording.ts';
import type { TreeNode } from '../tree.js';
import { idWords, withoutIcons } from './privacy.ts';

export type RiskKind = 'pay' | 'call' | 'message' | 'delete' | 'post' | 'unknown' | 'command' | 'memory';
export interface Risk { kind: RiskKind; because: string }

const WORDS: [RiskKind, RegExp][] = [
  ['pay', /\b(?:pay|payment|buy|purchase|place (?:the |an |my )?order|order now|confirm (?:the |my )?(?:order|payment|booking)|(?:upi|payment|order|booking) (?:confirm|submit|place)|book now|subscribe|recharge|top ?up|donate|transfer|withdraw|send money|check ?out and pay|place order|swipe to pay|slide to pay)\b|भुगतान|पे करें|खरीदें|ऑर्डर करें|చెల్లించ|కొనండి|కొనుగోలు/i],
  ['call', /\b(?:call|dial|phone|video call|voice call)\b|कॉल|కాల్/i],
  ['message', /\b(?:send|reply|sms|whats ?app|share|invite|message|email|e-mail|enquire|enquiry|inquiry|get best price|request (?:a )?quote|forward)\b|संदेश|भेजें|साझा|సందేశ|పంపు|పంపండి/i],
  ['delete', /\b(?:delete|remove|erase|clear all|clear data|discard|deactivate|archive|unsubscribe|close account|cancel (?:the |my )?(?:order|booking|subscription)|reset(?: app)?(?: data)?|trash|wipe|uninstall|reject)\b|हटाएं|हटाएँ|मिटाएं|मिटाएँ|తొలగించ/i],
  ['post', /\b(?:post|publish|tweet|upload|comment|approve|(?:submit|write|send|add) (?:a |your )?(?:review|feedback|rating|comment))\b|पोस्ट|प्रकाशित|పోస్ట్/i],
];
/** Counts only as the visible name: hidden descriptions such as "Submit search button" are common on harmless controls. */
const SUBMIT = /^\s*(?:submit|सबमिट करें|జమ చేయండి)\s*$/i;
/** Says nothing by itself; the dialog around it does. */
const YES = /^\s*(?:yes|ok|okay|confirm|continue|proceed|agree|accept|allow|done|yes,.*|हाँ|हां|ठीक है|అవును|సరే)\s*[.!]?\s*$/i;

/** Words that only name a place, a setting or something that arrived, which are safe to open. */
const PLACES = /\b(?:messages|calls|payments|payment methods?|orders|(?:purchase|payment|order) (?:reports?|history|summary|summaries)|comments|(?:incoming|received|otp) (?:sms|messages?)|(?:sms|e-?mail) (?:code|otp|banner|autofill)|shared|recent calls|call history|phone number|email address|e-mail address|post office|post code|postcode)\b/gi;

/** "Do not share this code" warns; it is not a button that shares. Only the word right after "not" is left out. */
const WARNS = /\b(?:do not|don[’']t|never)\s+\w+/gi;

export function riskOfText(text: string): Risk | null {
  const plain = text.replace(PLACES, ' ').replace(WARNS, ' ');
  for (const [kind, words] of WORDS) {
    const m = words.exec(plain);
    if (m) return { kind, because: m[0].trim() };
  }
  return null;
}

const area = (n: TreeNode) => Math.max(0, n.rect.w) * Math.max(0, n.rect.h);

/** Text of a control and everything inside it. */
function textsIn(nodes: TreeNode[], n: TreeNode): string[] {
  return [n.text, n.label, ...n.childIds.flatMap((id) => textsIn(nodes, nodes[id]))].filter(Boolean);
}

/** The same, without the other buttons on a card: touching the card does not press them. */
function textsOn(nodes: TreeNode[], n: TreeNode, x: number, y: number): string[] {
  const other = (c: TreeNode) => /(?:Button|Switch|CheckBox)$/i.test(c.type) && !(x >= c.rect.x && x < c.rect.x + c.rect.w && y >= c.rect.y && y < c.rect.y + c.rect.h);
  return [n.text, n.label, ...n.childIds.filter((id) => !other(nodes[id])).flatMap((id) => textsOn(nodes, nodes[id], x, y))].filter(Boolean);
}

/** The controls that a touch at this point reaches: the topmost one and its close parents. */
export function touched(nodes: TreeNode[], x: number, y: number): TreeNode[] {
  const holds = (n: TreeNode) => n.visible !== false && area(n) > 0 && x >= n.rect.x && x < n.rect.x + n.rect.w && y >= n.rect.y && y < n.rect.y + n.rect.h;
  const top = nodes.filter(holds).sort((a, b) => area(a) - area(b) || b.depth - a.depth || b.id - a.id)[0];
  if (!top) return [];
  const chain = [top];
  for (let cur = top; cur.parentId !== null && chain.length < 5;) {
    const parent = nodes[cur.parentId];
    if (area(parent) > Math.max(6 * area(top), 1)) break;
    chain.push(parent);
    cur = parent;
  }
  return chain;
}

const SCROLLS = /(?:ScrollView|RecyclerView|ListView|GridView)$/i;
/** True when `n` has scrolled under a fixed bar that holds the target. The tree of a phone is flat: a bar, its buttons and the
 * page often stand side by side. So the places decide: one page that starts near the top, and a low bar on its edge, outside
 * of it. With a second list on that place it can be a sheet over the bar, and then nothing is certain. */
function underTheBar(nodes: TreeNode[], target: TreeNode, n: TreeNode): boolean {
  const above = (x: TreeNode) => { const out: TreeNode[] = []; for (let p = x.parentId; p !== null; p = nodes[p].parentId) out.push(nodes[p]); return out; };
  const lists = (x: TreeNode) => above(x).filter((p) => SCROLLS.test(p.type) && !/Horizontal/i.test(p.type));
  const page = lists(n).at(-1), end = (x: TreeNode) => x.rect.y + x.rect.h;
  if (!page || above(target).includes(page) || lists(target).length) return false;
  const holds = (x: TreeNode, y: TreeNode) => x.rect.x <= y.rect.x && x.rect.y <= y.rect.y && x.rect.x + x.rect.w >= y.rect.x + y.rect.w && end(x) >= end(y);
  const screen = Math.max(...nodes.map(end));
  if (page.rect.y > 0.25 * screen) return false;
  const bar = nodes.find((x) => x !== target && x.visible !== false && holds(x, target) && !SCROLLS.test(x.type) && !above(x).includes(page) && !above(page).includes(x)
    && x.rect.h <= 0.35 * page.rect.h && x.rect.w >= 0.9 * page.rect.w && x.rect.y >= page.rect.y && (Math.abs(end(x) - end(page)) <= 2 || Math.abs(x.rect.y - page.rect.y) <= 2));
  if (!bar) return false;
  return !nodes.some((x) => x !== page && SCROLLS.test(x.type) && !above(x).includes(page) && !above(page).includes(x) && end(x) > bar.rect.y && x.rect.y < end(bar));
}

/** Another button on the same place, such as "Buy now" in a bar that lies over the page. Mostly Android does not say which
 * one is on top, so a risky one counts, unless it clearly lies under a fixed bar. */
export function riskBeside(nodes: TreeNode[], x: number, y: number, target: TreeNode | undefined): Risk | null {
  if (!target) return null;
  const above = (n: TreeNode) => { const out = new Set<number>(); for (let p = n.parentId; p !== null; p = nodes[p].parentId) out.add(p); return out; };
  const mine = above(target), screen = Math.max(...nodes.map(area));
  for (const n of nodes) {
    if (n.id === target.id || !/Button$/i.test(n.type) || n.visible === false || area(n) > 0.6 * screen) continue;
    if (!(x >= n.rect.x && x < n.rect.x + n.rect.w && y >= n.rect.y && y < n.rect.y + n.rect.h) || mine.has(n.id) || above(n).has(target.id) || underTheBar(nodes, target, n)) continue;
    for (const s of [...textsIn(nodes, n), idWords(n.identifier)]) {
      const r = s ? riskOfText(s) : null;
      if (r) return { kind: r.kind, because: `"${(n.text || n.label || textsIn(nodes, n)[0] || s).slice(0, 60)}" lies on the same place` };
    }
  }
  return null;
}

/** What a tap at a point could do. `chosen` is the control the AI named, when it named one. */
export function riskOfTap(nodes: TreeNode[], x: number, y: number, chosen?: TreeNode): Risk | null {
  const chain = touched(nodes, x, y), beside = riskBeside(nodes, x, y, chosen ?? chain[0]);
  if (beside) return beside;
  const list = [...(chosen ? [chosen] : []), ...chain.filter((n) => n !== chosen)];
  if (!list.length) return { kind: 'unknown', because: 'nothing on this point has a name' };
  if (isEditableControl(list[0])) return null; // choosing a text field does nothing yet
  // A named child fills a nameless button: its name counts, also when the touch lands beside it.
  const names = list.flatMap((n) => [n.text, n.label, idWords(n.identifier)]).filter(Boolean);
  // Of a large area only its own name counts: the words far away on it do not say what a touch here does.
  const screen = Math.max(...nodes.map(area));
  const within = list.filter((n) => area(n) <= screen / 4).flatMap((n) => textsOn(nodes, n, x, y));
  const visible = list[0].text || list[0].label || within[0] || '';
  for (const s of [...names, ...within]) { const r = riskOfText(s); if (r) return r; }
  if (SUBMIT.test(visible)) return { kind: 'post', because: visible.trim() };
  if (YES.test(visible)) {
    const question = around(nodes, chain[0] ?? list[0], visible);
    const r = question ? riskOfText(question) : null;
    if (r) return { kind: r.kind, because: `${visible.trim()} (the box around it says "${r.because}")` };
  }
  if (![...names, ...within].length) return { kind: 'unknown', because: 'this control has no name, so nobody can tell what it does' };
  return null;
}

/** Visible words of the smallest box around a control, such as the row it is in: tells one "Delete" from another. */
export function rowOf(nodes: TreeNode[], n: TreeNode): string | null {
  const words = (m: TreeNode): string[] => [...(m === n ? [] : [withoutIcons(m.text)]), ...(m === n ? [] : m.childIds.flatMap((id) => words(nodes[id])))].filter(Boolean);
  for (let cur = n; cur.parentId !== null;) {
    cur = nodes[cur.parentId];
    const found = words(cur);
    if (found.length) return found.join(' · ');
  }
  return null;
}

/** Text of the smallest box around a control that says more than the control itself, such as a question. */
function around(nodes: TreeNode[], n: TreeNode, own: string): string | null {
  for (let cur = n; cur.parentId !== null;) {
    cur = nodes[cur.parentId];
    const other = textsIn(nodes, cur).filter((t) => t.trim() !== own.trim() && !/^(?:cancel|no|back|close)$/i.test(t.trim()));
    if (other.length) return other.length <= 12 ? other.join(' · ') : null;
  }
  return null;
}

/** A sideways swipe on a list row often deletes or archives it. */
export function riskOfSwipe(nodes: TreeNode[], x: number, y: number, direction: string, screenWidth: number): Risk | null {
  if (direction !== 'left' && direction !== 'right') return null;
  for (let n: TreeNode | undefined = touched(nodes, x, y)[0]; n; n = n.parentId === null ? undefined : nodes[n.parentId]) {
    if (n.parentId === null || n.rect.w < 0.6 * screenWidth) continue;
    const rows = nodes[n.parentId].childIds.map((id) => nodes[id]).filter((s) => Math.abs(s.rect.w - n!.rect.w) < 8 && Math.abs(s.rect.h - n!.rect.h) < 0.4 * n!.rect.h && s.type === n!.type);
    if (rows.length >= 2 && new Set(rows.map((r) => r.rect.y)).size === rows.length) return { kind: 'delete', because: 'a sideways swipe on a list row can delete or archive it' };
  }
  return null;
}

const fallbackNames = (e: RecordedEvent) => { const f = e.target?.fallback; return !f || f === 'position' ? [] : [f.by === 'id' ? idWords(f.value ?? '') : f.value ?? '', f.inner?.value ?? '']; };

/** Recorded steps that need approval before a test may repeat them. */
export function riskySteps(events: RecordedEvent[]): { step: number; risk: Risk }[] {
  return events.flatMap((e) => {
    const step = e.seq, type = e.action.type;
    if (type === 'adb_command') return [{ step, risk: { kind: 'command' as const, because: 'it runs an ADB command' } }];
    if (type === 'deep_link') { const r = riskOfLink(e.action.url ?? ''); return r ? [{ step, risk: r }] : []; }
    if (!['tap', 'longpress', 'doubletap'].includes(type)) return [];
    const ev = e.target?.evidence, parts = e.target?.parts;
    const names = [e.title, ev?.text, ev?.label, ev ? idWords(ev.identifier) : '', parts?.by === 'id' ? idWords(parts.value ?? '') : parts?.value, parts?.inner?.value, ...fallbackNames(e), parts?.anchorText ? '' : null].filter((s): s is string => !!s);
    const risk = names.map(riskOfText).find((r) => r) ?? (SUBMIT.test(ev?.text || e.title) ? { kind: 'post' as const, because: 'Submit' } : null);
    if (risk) return [{ step, risk }];
    return e.target?.kind === 'coordinate' && !ev?.text && !ev?.label && !ev?.identifier ? [{ step, risk: { kind: 'unknown' as const, because: 'it taps a point without a name' } }] : [];
  });
}

export function riskOfLink(url: string): Risk | null {
  if (/^(?:tel|callto|sip):/i.test(url)) return { kind: 'call', because: 'the link starts a call' };
  if (/^(?:sms|smsto|mms|mailto|whatsapp|tg):/i.test(url)) return { kind: 'message', because: 'the link starts a message' };
  if (/^(?:upi|paytm|phonepe|gpay|tez):/i.test(url)) return { kind: 'pay', because: 'the link starts a payment' };
  return riskOfText(url.replace(/[^A-Za-z0-9]+/g, ' '));
}
