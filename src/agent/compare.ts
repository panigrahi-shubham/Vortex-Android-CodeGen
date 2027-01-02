// Compares one screen in two versions: native and WebView, or an old and a new build. Fixed rules, no AI.
// Only texts with private data already hidden are kept, so a saved screen can stay on the disk.

import { isEditableControl } from '../../public/input-controls.js';
import type { TreeNode } from '../tree.js';
import { crop, gray, resizeGray, type Image } from '../visual/png.ts';
import type { MaskedNode } from './privacy.ts';

export type ItemKind = 'text' | 'button' | 'field' | 'image';
/** `box` is in shares of the screen, so that two phones can be compared. */
export interface Item { kind: ItemKind; text: string; id: string; box: { x: number; y: number; w: number; h: number } }
export interface SavedScreen { name: string; app: string; version: string | null; activity: string | null; at: string; phone: string; from: 'controls' | 'web page'; readable: boolean; items: Item[] }
export interface Difference { kind: 'text' | 'button' | 'field' | 'image' | 'order'; what: string }

const BUTTON = /(?:Button|Switch|CheckBox|RadioButton)$/i, IMAGE = /(?:ImageView|\.Image)$|^Image$/i;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Top to bottom, and left to right inside a row. */
export function inReadingOrder<T extends { box: Item['box'] }>(items: T[]): T[] {
  const rows: T[][] = [];
  for (const it of [...items].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)) {
    const row = rows.at(-1), mid = it.box.y + it.box.h / 2;
    if (row && mid < row[0].box.y + row[0].box.h && Math.abs(mid - (row[0].box.y + row[0].box.h / 2)) < 0.02) row.push(it); else rows.push([it]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.box.x - b.box.x));
}

export function itemsOf(nodes: TreeNode[], masked: MaskedNode[], size: { width: number; height: number }): Item[] {
  const items: Item[] = [];
  const button = (n: TreeNode): boolean => BUTTON.test(n.type) || n.parentId !== null && button(nodes[n.parentId]);
  for (const n of nodes) {
    if (n.visible === false || n.rect.w <= 0 || n.rect.h <= 0 || n.rect.x >= size.width || n.rect.y >= size.height || n.rect.x + n.rect.w <= 0 || n.rect.y + n.rect.h <= 0) continue;
    const m = masked[n.id], id = n.identifier.split('/').pop() ?? '';
    const field = isEditableControl(n), image = IMAGE.test(n.type);
    let text = clean(m.text || (field ? m.placeholder || m.label : ''));
    if (!text && (image || BUTTON.test(n.type))) {
      const inside = (x: TreeNode): boolean => x.childIds.some((c) => !!nodes[c].text || inside(nodes[c]));
      if (inside(n)) continue; // its text is an item of its own
      text = clean(m.label);
    } else if (!text) continue;
    if (!text && !image) continue;
    items.push({ kind: field ? 'field' : image ? 'image' : button(n) ? 'button' : 'text', text, id, box: { x: n.rect.x / size.width, y: n.rect.y / size.height, w: n.rect.w / size.width, h: n.rect.h / size.height } });
  }
  return inReadingOrder(items);
}

/** The same from the page inside a WebView. `at` is where the WebView is on the screen, in shares. */
export function itemsOfPage(dom: { nodes: { tag: string; role: string; text: string; label: string; domId: string; editable: boolean; sensitive: boolean; rect: { x: number; y: number; width: number; height: number } }[]; viewport: { width: number; height: number } }, at: Item['box'], hide: (s: string) => string): Item[] {
  const items = dom.nodes.flatMap((n) => {
    const text = n.sensitive ? '' : clean(hide(n.editable ? n.label : n.text || n.label));
    if (!text) return [];
    const kind: ItemKind = n.editable ? 'field' : n.tag === 'button' || n.tag === 'a' || /^(?:button|link|switch|checkbox)$/.test(n.role) ? 'button' : 'text';
    return [{ kind, text, id: n.domId, box: { x: at.x + at.w * n.rect.x / dom.viewport.width, y: at.y + at.h * n.rect.y / dom.viewport.height, w: at.w * n.rect.width / dom.viewport.width, h: at.h * n.rect.height / dom.viewport.height } }];
  });
  // <p><span>Text</span></p> gives the same text twice: keep the smallest box, and "button" over "text".
  const inside = (a: Item['box'], b: Item['box']) => a.x >= b.x - 0.002 && a.y >= b.y - 0.002 && a.x + a.w <= b.x + b.w + 0.002 && a.y + a.h <= b.y + b.h + 0.002;
  const keep = items.filter((a, i) => !items.some((b, j) => i !== j && b.text === a.text && (b.kind === 'button' && a.kind === 'text' ? inside(a.box, b.box) : b.kind === a.kind && inside(b.box, a.box) && (j > i || !inside(a.box, b.box)))));
  return inReadingOrder(keep);
}

const quote = (s: string) => `"${s.slice(0, 120)}"`;
const word = { text: 'text', button: 'button', field: 'field', image: 'image' } as const;

function closeness(a: string, b: string): number {
  const x = a.toLowerCase().slice(0, 200), y = b.toLowerCase().slice(0, 200);
  if (x === y) return 1;
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[y.length] / Math.max(x.length, y.length, 1);
}

/** Share of a 16x16 copy that differs clearly. */
function unlike(a: Image, b: Image): number {
  const [x, y] = [a, b].map((i) => resizeGray(gray(i), i.width, i.height, 16, 16));
  return x.reduce((n, v, i) => n + (Math.abs(v - y[i]) > 24 ? 1 : 0), 0) / x.length;
}

export interface Side { screen: SavedScreen; img: Image | null }

/** `a` is the saved screen, `b` the one on the phone now. */
export function compare(a: Side, b: Side): { differences: Difference[]; same: number; not_compared: string[] } {
  const out: Difference[] = [], notes: string[] = [], [na, nb] = [`"${a.screen.name}"`, 'now'];
  const readable = a.screen.readable && b.screen.readable;
  if (!readable) notes.push(`Texts, buttons and order: ${!a.screen.readable ? `the saved screen ${na}` : 'the screen on the phone'} shows a web page that Vortex cannot read (usual in a release build). Compare the two pictures yourself.`);
  let same = 0;
  if (readable) {
    const left = a.screen.items.filter((i) => i.kind !== 'image'), right = b.screen.items.filter((i) => i.kind !== 'image');
    const pairs: [Item, Item][] = [], ua = new Set(left), ub = new Set(right);
    const pair = (x: Item, y: Item) => { pairs.push([x, y]); ua.delete(x); ub.delete(y); };
    const far = (x: Item, y: Item) => Math.abs(x.box.y - y.box.y) + Math.abs(x.box.x - y.box.x);
    for (const exactKind of [true, false]) for (const x of left) {
      if (!ua.has(x)) continue;
      const y = [...ub].filter((r) => r.text === x.text && (!exactKind || r.kind === x.kind)).sort((p, q) => far(x, p) - far(x, q))[0];
      if (y) pair(x, y);
    }
    // The rest: the same ID, or nearly the same text in nearly the same place, is one control that changed.
    for (const x of [...ua]) {
      const best = [...ub].map((y) => ({ y, score: (x.id && x.id === y.id ? 1 : 0) + closeness(x.text, y.text) + (far(x, y) < 0.04 ? 0.35 : 0) - Math.min(0.5, far(x, y)) })).sort((p, q) => q.score - p.score)[0];
      if (best && best.score >= 0.75) pair(x, best.y);
    }
    for (const [x, y] of pairs) {
      if (x.text !== y.text) {
        const letters = x.text.toLowerCase() === y.text.toLowerCase();
        out.push({ kind: x.kind === 'image' ? 'text' : x.kind, what: `The ${word[x.kind]} ${quote(x.text)} is ${quote(y.text)} ${nb}${letters ? ' (only capital letters differ)' : ''}.` });
      } else if (x.kind !== y.kind) out.push({ kind: x.kind === 'button' || y.kind === 'button' ? 'button' : 'field', what: `${quote(x.text)} is a ${word[x.kind]} in ${na} and a ${word[y.kind]} ${nb}.` });
      else same++;
    }
    for (const x of ua) out.push({ kind: x.kind === 'image' ? 'text' : x.kind, what: `The ${word[x.kind]} ${quote(x.text)} is in ${na}, but not ${nb}.` });
    for (const y of ub) out.push({ kind: y.kind === 'image' ? 'text' : y.kind, what: `The ${word[y.kind]} ${quote(y.text)} is there ${nb}, but not in ${na}.` });

    // ---- order: everything outside the longest run that both have in the same order
    const seq = pairs.map(([x, y]) => ({ x, i: left.indexOf(x), j: right.indexOf(y) })).sort((p, q) => p.i - q.i);
    const best: number[] = [], prev: number[] = [];
    seq.forEach((s, k) => { best[k] = 1; prev[k] = -1; for (let m = 0; m < k; m++) if (seq[m].j < s.j && best[m] + 1 > best[k]) { best[k] = best[m] + 1; prev[k] = m; } });
    const kept = new Set<number>();
    for (let k = best.indexOf(Math.max(0, ...best)); k >= 0; k = prev[k]) kept.add(k);
    seq.forEach((s, k) => { if (!kept.has(k)) { const before = right[s.j - 1]; out.push({ kind: 'order', what: `${quote(s.x.text)} is in another place in the order: ${nb} it comes ${before ? `after ${quote(before.text)}` : 'first'}.` }); } });
    if ([...left, ...right].some((i) => /\[(?:email|token|phone|card|code|hidden)\]/.test(i.text))) notes.push('Private values are hidden, so Vortex cannot say whether they are the same.');
  }

  // ---- images
  const ia = a.screen.items.filter((i) => i.kind === 'image'), ib = b.screen.items.filter((i) => i.kind === 'image');
  if (a.screen.from !== b.screen.from) notes.push('Images: one side is a web page, which does not list its images the same way. Compare the two pictures yourself.');
  else {
    if (ia.length !== ib.length) out.push({ kind: 'image', what: `There are ${ib.length} images ${nb} and ${ia.length} in ${na}.` });
    const free = new Set(ib);
    for (const x of ia) {
      const y = [...free].find((c) => (x.text && c.text === x.text || x.id && c.id === x.id || !x.text && !x.id && !c.id) && Math.abs(c.box.y - x.box.y) < 0.15) ;
      if (!y) { if (ia.length === ib.length) out.push({ kind: 'image', what: `The image ${quote(x.text || x.id || 'without a name')} is not in the same place ${nb}.` }); continue; }
      free.delete(y);
      const part = (s: Side, i: Item) => s.img && crop(s.img, i.box.x * s.img.width, i.box.y * s.img.height, i.box.w * s.img.width, i.box.h * s.img.height);
      const pa = part(a, x), pb = part(b, y);
      if (!pa || !pb || Math.min(pa.width, pa.height, pb.width, pb.height) < 12) continue;
      if (unlike(pa, pb) > 0.12) out.push({ kind: 'image', what: `The image ${quote(x.text || x.id || 'without a name')} looks different ${nb}.` });
      else same++;
    }
  }
  return { differences: out, same, not_compared: notes };
}
