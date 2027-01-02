// How to find a control again: every way, best first, with a confidence score, and what may replace it.
// Order: test id, accessibility label, visible text, relative position (its row, or a control next to it), and a point
// last. Fixed rules, no AI. A replacement is never used without saying so.

import { isEditableControl } from '../../public/input-controls.js';
import { isDynamic } from '../locators.js';
import type { LocatorParts, UiStep } from '../model/recording.ts';
import { matching, resolveParts } from '../model/resolve.ts';
import type { TreeNode } from '../tree.js';

export const SIDES = ['right_of', 'left_of', 'below', 'above'] as const;
export type Side = typeof SIDES[number];
/** A control of one type next to a control that is easy to find. Only for actions now: MobileWright has no such locator. */
export interface Near { by: 'near'; side: Side; anchor: { by: 'id' | 'label' | 'text'; value: string }; type: string }
export type Finder = LocatorParts | Near;

export interface Candidate {
  finder: Finder;
  /** 0 to 100: how likely it finds the same control after small changes of the app. */
  confidence: number;
  why: string;
  in_tests: boolean;
}

/** An id with a number or a long code in it often belongs to one row of data, not to the control. */
const DATA_ID = /\d{3,}|[0-9a-f]{8,}/i;
const shown = (n: TreeNode) => n.visible !== false && n.rect.w > 0 && n.rect.h > 0;
const only = (nodes: TreeNode[], by: 'id' | 'label' | 'text', value: string, n: TreeNode) => { const m = matching(nodes, by, value); return m.length === 1 && m[0].id === n.id; };
const isPointless = (s: string) => !s.trim() || s.length > 200;

function simple(nodes: TreeNode[], n: TreeNode): Candidate[] {
  const out: Candidate[] = [];
  if (n.identifier && only(nodes, 'id', n.identifier, n)) {
    const data = DATA_ID.test(n.identifier.split('/').pop()!);
    out.push({ finder: { by: 'id', value: n.identifier }, confidence: data ? 70 : 95, in_tests: true, why: data ? 'the only one with this test id, but the id holds a number that may belong to the data' : 'the only one with this test id' });
  }
  for (const [by, value, good] of [['label', n.label, 85], ['text', n.text, 75]] as const) {
    // The text of a field is what someone typed.
    if (isPointless(value) || (by === 'text' && isEditableControl(n)) || !only(nodes, by, value, n)) continue;
    const moves = isDynamic(value);
    out.push({ finder: { by, value }, confidence: moves ? 40 : good, in_tests: true, why: moves ? `the only one with this ${by}, but it looks like a count, a time or a price, which changes` : `the only one with this ${by}${by === 'text' ? '; texts change more often than ids' : ''}` });
  }
  return out;
}

const parentsOf = (nodes: TreeNode[], n: TreeNode) => { const out: TreeNode[] = []; for (let p = n.parentId; p !== null && out.length < 12; p = nodes[p].parentId) out.push(nodes[p]); return out; };
const insideOf = (nodes: TreeNode[], n: TreeNode): TreeNode[] => n.childIds.flatMap((id) => [nodes[id], ...insideOf(nodes, nodes[id])]);

/** Its row: a repeated container, and a text in it that no other row has. */
function rowOf(nodes: TreeNode[], n: TreeNode): Candidate | null {
  for (const row of [n, ...parentsOf(nodes, n)]) {
    if (!row.identifier || matching(nodes, 'id', row.identifier).length < 2) continue;
    const inside = insideOf(nodes, row);
    const anchor = inside.find((x) => x.id !== n.id && !isPointless(x.text) && !isDynamic(x.text) && matching(nodes, 'text', x.text).length === 1);
    if (!anchor) continue;
    const base: LocatorParts = { by: 'scoped', container: row.identifier, anchorText: anchor.text, inner: null };
    if (row.id === n.id) return { finder: base, confidence: 60, in_tests: true, why: `the row with the text "${anchor.text}"` };
    for (const [by, value] of [['id', n.identifier], ['label', n.label], ['text', n.text]] as const) {
      if (!value || matching(inside, by, value).length !== 1) continue;
      return { finder: { ...base, inner: { by, value } }, confidence: 60, in_tests: true, why: `in the row with the text "${anchor.text}"` };
    }
  }
  return null;
}

/** Controls of the type on one side of the anchor, nearest first. */
function beside(nodes: TreeNode[], anchor: TreeNode, side: Side, type: string): TreeNode[] {
  const a = anchor.rect;
  const flat = side === 'right_of' || side === 'left_of';
  return nodes.filter((n) => {
    if (n.id === anchor.id || !shown(n) || n.type.toLowerCase() !== type.toLowerCase()) return false;
    const r = n.rect, over = flat ? Math.min(a.y + a.h, r.y + r.h) - Math.max(a.y, r.y) : Math.min(a.x + a.w, r.x + r.w) - Math.max(a.x, r.x);
    if (over <= 0.3 * Math.min(flat ? a.h : a.w, flat ? r.h : r.w)) return false;
    return { right_of: r.x >= a.x + a.w - 2, left_of: r.x + r.w <= a.x + 2, below: r.y >= a.y + a.h - 2, above: r.y + r.h <= a.y + 2 }[side];
  }).sort((x, y) => gap(anchor, x) - gap(anchor, y));
}
const gap = (a: TreeNode, b: TreeNode) => Math.max(0, a.rect.x - b.rect.x - b.rect.w, b.rect.x - a.rect.x - a.rect.w) + Math.max(0, a.rect.y - b.rect.y - b.rect.h, b.rect.y - a.rect.y - a.rect.h);

function nearOf(nodes: TreeNode[], n: TreeNode): Candidate | null {
  const limit = Math.max(0.4 * Math.max(...nodes.map((x) => x.rect.x + x.rect.w)), n.rect.h * 4);
  const around = nodes.filter((x) => x.id !== n.id && shown(x) && !parentsOf(nodes, n).some((p) => p.id === x.id) && gap(x, n) < limit).sort((x, y) => gap(x, n) - gap(y, n)).slice(0, 12);
  for (const a of around) {
    const best = simple(nodes, a)[0];
    if (!best || best.confidence < 75) continue;
    for (const side of SIDES) {
      if (beside(nodes, a, side, n.type)[0]?.id !== n.id) continue;
      const p = best.finder as { by: 'id' | 'label' | 'text'; value: string };
      return { finder: { by: 'near', side, anchor: { by: p.by, value: p.value }, type: n.type }, confidence: 45, in_tests: false, why: `the first ${n.type.split('.').pop()} ${side.replace('_', ' ')} "${p.value.split('/').pop()}"` };
    }
  }
  return null;
}

/** Every way to find this control on this screen, in the order in which they should be used. */
export function candidates(nodes: TreeNode[], n: TreeNode): Candidate[] {
  const own = simple(nodes, n), good = own.filter((c) => c.confidence >= 60), weak = own.filter((c) => c.confidence < 60);
  const row = rowOf(nodes, n), near = nearOf(nodes, n), out = [...good, ...(row ? [row] : []), ...(near ? [near] : []), ...weak];
  for (const [by, value] of [['id', n.identifier], ['label', n.label], ['text', isEditableControl(n) ? '' : n.text], ['type', n.type]] as const) {
    if (!value || isPointless(value)) continue;
    const same = matching(nodes, by, value), index = same.findIndex((x) => x.id === n.id);
    if (index < 0 || (same.length === 1 && by !== 'type')) continue;
    out.push({ finder: { by, value, index }, confidence: by === 'type' ? 25 : 35, in_tests: true, why: `number ${index + 1} of ${same.length} with the same ${by === 'type' ? 'type' : by}: wrong when the order changes` });
    break;
  }
  return out;
}

/** The controls that a finder means on this screen. */
export function find(nodes: TreeNode[], f: Finder): TreeNode[] {
  if (f.by === 'near') {
    const anchors = matching(nodes, f.anchor.by, f.anchor.value).filter(shown);
    return anchors.length === 1 ? beside(nodes, anchors[0], f.side, f.type).slice(0, 1) : [];
  }
  const all = resolveParts(nodes, f);
  return f.index === undefined ? all : all.slice(f.index, f.index + 1);
}

export function describe(f: Finder): string {
  const short = (v = '') => v.split(':id/').pop()!;
  if (f.by === 'near') return `the ${f.type.split('.').pop()} ${f.side.replace('_', ' ')} ${f.anchor.by} "${short(f.anchor.value)}"`;
  if (f.by === 'scoped') return `${f.inner ? `${f.inner.by} "${short(f.inner.value)}" in ` : ''}the row "${f.anchorText}"`;
  return `${f.by} "${short(f.value)}"${f.index !== undefined ? ` (number ${f.index + 1})` : ''}`;
}

export interface Found { node: TreeNode; used: Finder; fallback: { wanted: string; why: string; used: string }[] | null }
/** The first finder that means exactly one visible control. Every finder that was passed over is reported. */
export function resolve(nodes: TreeNode[], finders: Finder[]): Found | { tried: string[] } {
  const passed: { wanted: string; why: string }[] = [];
  for (const f of finders) {
    const hits = find(nodes, f).filter(shown);
    if (hits.length === 1) return { node: hits[0], used: f, fallback: passed.length ? passed.map((p) => ({ ...p, used: describe(f) })) : null };
    passed.push({ wanted: describe(f), why: hits.length ? `${hits.length} controls match` : 'nothing matches' });
  }
  return { tried: passed.map((p) => `${p.wanted}: ${p.why}`) };
}

/** How sure a recorded step finds its control again, judged from the recording alone. */
export function stepConfidence(target: UiStep['target'] | undefined): number | null {
  if (!target) return null;
  if (target.kind === 'coordinate' || !target.parts) return 10;
  const q = target.quality;
  return target.parts.by === 'id' && target.parts.index === undefined ? (DATA_ID.test((target.parts.value ?? '').split('/').pop()!) ? 70 : 95) : q && q > 0 ? Math.min(q, 90) : 50;
}
