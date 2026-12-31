// Looks for faults that a person would see on one screen: overlapping, cut-off, crooked or missing controls, empty
// images and controls under the keyboard. Fixed rules on the controls and the pixels. Each finding says how sure it is.

import { isEditableControl } from '../../public/input-controls.js';
import { matching } from '../model/resolve.ts';
import type { TreeNode } from '../tree.js';
import type { Image } from '../visual/png.ts';
import { withoutIcons, type Box } from './privacy.ts';

export type ProblemKind = 'overlap' | 'cut_off' | 'misaligned' | 'missing' | 'broken_image' | 'under_keyboard';
export interface Problem { kind: ProblemKind; sure: 'yes' | 'maybe'; nodes: TreeNode[]; what: string; box: Box | null }
export interface Expected { by: 'id' | 'label' | 'text'; value: string }
export interface CheckInput { nodes: TreeNode[]; img: Image; keyboard: Box | null; expected?: Expected[]; name: (n: TreeNode) => string }

const SCROLLS = /(?:ScrollView|RecyclerView|ListView|GridView|ViewPager2?|WebView)$/i;
const IMAGE = /(?:ImageView|ImageButton|\.Image)$|^Image$/i;
const BUTTON = /(?:Button|Switch|CheckBox|RadioButton)$/i;
const right = (b: Box) => b.x + b.w, bottom = (b: Box) => b.y + b.h, area = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h);
const common = (a: Box, b: Box): Box => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.max(0, Math.min(right(a), right(b)) - x), h: Math.max(0, Math.min(bottom(a), bottom(b)) - y) }; };

export function checkScreen(c: CheckInput): Problem[] {
  const { nodes, img, name } = c, screen = { x: 0, y: 0, w: img.width, h: img.height };
  /** About one Android dp: phones are 360 to 412 dp wide. */
  const dp = Math.min(img.width, img.height) / 390;
  const shown = nodes.filter((n) => n.visible !== false && n.rect.w > 0 && n.rect.h > 0 && area(common(n.rect, screen)) > 0);
  const parents = (n: TreeNode) => { const out: TreeNode[] = []; for (let p = n.parentId; p !== null; p = nodes[p].parentId) out.push(nodes[p]); return out; };
  const scroller = (n: TreeNode) => parents(n).find((p) => SCROLLS.test(p.type) || p.identifier && /scroll|list/i.test(p.identifier.split('/').pop()!));
  const textLeaf = (n: TreeNode) => !!withoutIcons(n.text).trim() && !n.childIds.some((id) => nodes[id].text === n.text);
  const out: Problem[] = [];
  const add = (kind: ProblemKind, sure: 'yes' | 'maybe', list: TreeNode[], what: string, box: Box | null = list[0]?.rect ?? null) => out.push({ kind, sure, nodes: list, what, box });

  // ---- text on text, or a button on another one
  /** A control that covers most of the screen is the area behind a drawer or a menu ("Close drawer"), not a button on top of others. */
  const backdrop = (n: TreeNode) => BUTTON.test(n.type) && !textLeaf(n) && area(common(n.rect, screen)) > 0.6 * area(screen);
  const rows = shown.filter((n) => BUTTON.test(n.type) && !textLeaf(n) && !backdrop(n) && shown.some((m) => m.id !== n.id && textLeaf(m) && parents(m).includes(n)));
  /** Swipe buttons wait behind their row. The phone still lists them, but a person sees only the row. */
  const behindRow = (n: TreeNode) => rows.some((r) => r !== n && area(r.rect) >= 4 * area(n.rect) && area(common(r.rect, n.rect)) > 0.95 * area(n.rect) && !parents(n).includes(r) && !parents(r).includes(n));
  const solid = shown.filter((n) => !backdrop(n) && !behindRow(n)).filter((n) => textLeaf(n) || BUTTON.test(n.type) || isEditableControl(n));
  /** The pixels there belong to the keyboard, not to the app. */
  const behindKeys = (n: TreeNode) => !!c.keyboard && area(common(n.rect, c.keyboard)) > 0;
  const inked = new Map<number, Box | null>();
  const ink = (n: TreeNode) => { if (!inked.has(n.id)) inked.set(n.id, behindKeys(n) ? null : inkOf(img, common(n.rect, screen))?.box ?? null); return inked.get(n.id)!; };
  for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) {
    const a = solid[i], b = solid[j], both = common(a.rect, b.rect);
    if (both.w < 4 * dp || both.h < 4 * dp || parents(a).includes(b) || parents(b).includes(a)) continue;
    const share = area(both) / Math.min(area(a.rect), area(b.rect));
    if (share < 0.15) continue;
    // Content that scrolls under a fixed bar or a floating button is normal.
    if (scroller(a) !== scroller(b)) continue;
    // Two layers in the same place: usually the one screen is still behind the other.
    if (share > 0.95 && area(a.rect) / area(b.rect) > 0.9 && area(a.rect) / area(b.rect) < 1.1 && a.text === b.text) continue;
    const texts = textLeaf(a) && textLeaf(b);
    // The boxes of texts have empty edges. Only where the letters meet, a person sees it.
    if (texts) { const ia = ink(a), ib = ink(b); if (!ia || !ib || area(common(common(a.rect, b.rect), ia)) < 9 * dp || area(common(common(a.rect, b.rect), ib)) < 9 * dp) continue; }
    add('overlap', texts ? 'yes' : 'maybe', [a, b], `"${name(a)}" and "${name(b)}" lie on top of each other (${Math.round(share * 100)}% of the smaller one).`, both);
  }

  // ---- cut off
  for (const n of shown) {
    const r = n.rect, inScroll = scroller(n);
    if (!(textLeaf(n) || BUTTON.test(n.type) || isEditableControl(n) || IMAGE.test(n.type))) continue;
    const over = Math.max(-r.x, right(r) - screen.w);
    if (over > 3 * dp && !(inScroll && inScroll.rect.w < 1.05 * screen.w && parents(n).some((p) => p.rect.w > 1.05 * screen.w))) { add('cut_off', 'yes', [n], `"${name(n)}" goes ${Math.round(over)} pixels past the ${r.x < 0 ? 'left' : 'right'} edge of the screen.`); continue; }
    if (!textLeaf(n) || behindRow(n)) continue;
    if (/(?:…|\.\.\.)\s*$/.test(n.text)) {
      // Free space behind the dots: they belong to the sentence, as in "Search…".
      const seen = ink(n);
      if (seen && right(seen) < right(r) - 1.5 * r.h) continue;
      add('cut_off', 'maybe', [n], `The text "${name(n)}" ends with dots, so a part of it is missing.`); continue;
    }
    if (isEditableControl(n) || inScroll && (r.y <= inScroll.rect.y + 2 || bottom(r) >= bottom(inScroll.rect) - 2)) continue; // may simply be scrolled halfway
    // A box much narrower than one line of its text cannot show it all.
    const letters = [...withoutIcons(n.text)].length, edge = inScroll && (r.x <= inScroll.rect.x + 2 || right(r) >= Math.min(right(inScroll.rect), screen.w) - 2);
    if (letters >= 4 && r.h < 28 * dp && r.w < 0.6 * lineOf(n.text) * r.h && !edge && right(r) < screen.w - 2) { add('cut_off', 'maybe', [n], `The box of "${name(n)}" is too narrow for its text, so a part of it is not shown.`); continue; }
    // One or two letters sit on a round badge, whose edge looks like a letter. The line for gestures lies over the lowest text.
    if (behindKeys(n) || letters < 3 || bottom(r) > screen.h - 16 * dp) continue;
    // Scrolled under a fixed bar.
    if (inScroll && solid.some((m) => scroller(m) !== inScroll && !parents(inScroll).includes(m) && area(common(m.rect, r)) > 0)) continue;
    const spot = inkOf(img, common(r, screen));
    if (spot && r.h > 8 * dp && (spot.edges.bottom > 0.08 || spot.edges.top > 0.08)) add('cut_off', 'maybe', [n], `The letters of "${name(n)}" touch the ${spot.edges.bottom > 0.08 ? 'bottom' : 'top'} edge of their box, so they look cut off.`);
    else if (spot && !edge && spot.edges.right > 0.12) add('cut_off', 'maybe', [n], `The letters of "${name(n)}" run into the right edge of their box, so the end may be cut off.`);
  }

  // ---- crooked: one of several similar controls stands a little out of line
  for (const p of nodes) {
    const kids = p.childIds.map((id) => nodes[id]).filter((n) => shown.includes(n));
    for (const type of new Set(kids.map((n) => n.type))) {
      const row = kids.filter((n) => n.type === type);
      if (row.length < 3) continue;
      const lines: { edge: string; at: (b: Box) => number; along: (b: Box) => number }[] = [
        { edge: 'left', at: (b) => b.x, along: (b) => b.y }, { edge: 'top', at: (b) => b.y, along: (b) => b.x }];
      for (const { edge, at, along } of lines) {
        if (new Set(row.map((n) => Math.round(along(n.rect)))).size !== row.length) continue; // not one line of controls
        const values = row.map((n) => at(n.rect)).sort((x, y) => x - y), mid = values[Math.floor(values.length / 2)];
        const off = row.filter((n) => Math.abs(at(n.rect) - mid) > 1.5);
        if (off.length !== 1 || row.length - off.length < 2) continue;
        const o = off[0], d = at(o.rect) - mid, others = row.filter((n) => n !== o);
        // A heading between lines of small text is not one of them.
        if (!others.every((n) => Math.abs(n.rect.h - o.rect.h) <= 0.25 * Math.max(n.rect.h, o.rect.h))) continue;
        const size = edge === 'left' ? 'w' : 'h';
        // Centred controls of another size begin elsewhere on purpose.
        const centre = (n: TreeNode) => at(n.rect) + n.rect[size] / 2;
        if (others.every((n) => Math.abs(centre(n) - centre(o)) <= 1.5 * dp)) continue;
        if (Math.abs(d) >= 2 * dp && Math.abs(d) <= 24 * dp) add('misaligned', row.length >= 4 ? 'yes' : 'maybe', [o], `"${name(o)}" stands ${Math.round(Math.abs(d))} pixels too far ${edge === 'left' ? (d > 0 ? 'right' : 'left') : d > 0 ? 'down' : 'up'}, compared with the ${others.length} controls in the same ${edge === 'left' ? 'column' : 'row'}.`);
      }
    }
  }

  // ---- images that show nothing
  for (const n of shown) {
    if (!IMAGE.test(n.type) || n.rect.w < 40 * dp || n.rect.h < 40 * dp || area(n.rect) > 0.9 * area(screen) || behindKeys(n)) continue;
    const seen = common(n.rect, screen);
    if (area(seen) < 0.6 * area(n.rect) || n.childIds.length || shown.some((m) => m !== n && m.text && area(common(m.rect, seen)) > 0)) continue;
    if (flat(img, seen)) add('broken_image', 'maybe', [n], `The image "${name(n)}" shows only one colour. It may not have loaded.`);
  }

  // ---- under the keyboard
  if (c.keyboard) for (const n of shown) {
    if (!(BUTTON.test(n.type) || isEditableControl(n) || textLeaf(n)) || parents(n).some((p) => BUTTON.test(p.type))) continue;
    const hidden = area(common(n.rect, c.keyboard)) / area(n.rect);
    if (hidden < 0.35) continue;
    const field = isEditableControl(n), act = BUTTON.test(n.type);
    if (!field && !act) continue;
    add('under_keyboard', scroller(n) ? 'maybe' : 'yes', [n], `The keyboard covers ${hidden > 0.95 ? '' : 'a part of '}"${name(n)}"${scroller(n) ? '. Check that the page can be scrolled to it while the keyboard is open.' : ', and the page does not scroll there.'}`);
  }

  // ---- expected, but not there
  for (const e of c.expected ?? []) {
    const found = matching(nodes, e.by, e.value);
    if (!found.length) add('missing', 'yes', [], `There is nothing with the ${e.by} "${e.value}" on this screen.`);
    else if (!found.some((n) => shown.includes(n))) add('missing', 'yes', found.slice(0, 1), `"${e.value}" exists, but it is not visible on this part of the screen.`);
  }
  return out;
}

/** How wide one line of the text is, in heights of its box. Rough, and different for each font: use it with a margin. */
const lineOf = (text: string): number => [...withoutIcons(text)].reduce((sum, c) => sum + (/[\s.,:;'’|!iIjlftr·()-]/.test(c) ? 0.2 : /[mwMW@%]/.test(c) ? 0.6 : 0.4), 0);

const px = (img: Image, x: number, y: number) => { const i = (y * img.width + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
const apart = (a: number[], b: number[]) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

/** Where the letters are inside a box, and which share of each edge they touch. Null when there is nothing to see. */
export function inkOf(img: Image, b: Box): { box: Box; edges: { top: number; bottom: number; right: number } } | null {
  const x0 = Math.ceil(b.x), y0 = Math.ceil(b.y), x1 = Math.floor(right(b)), y1 = Math.floor(bottom(b));
  if (x1 - x0 < 6 || y1 - y0 < 6) return null;
  const count = new Map<string, number>();
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const k = px(img, x, y).map((v) => v >> 3).join(); count.set(k, (count.get(k) ?? 0) + 1); }
  const ranked = [...count].sort((p, q) => q[1] - p[1]), total = ranked.reduce((n, [, k]) => n + k, 0);
  if (ranked[0][1] < 0.35 * total) return null; // on a picture or a pattern: letters cannot be told apart
  const back = ranked[0][0].split(',').map((v) => Number(v) * 8 + 4);
  let far = 0;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) far = Math.max(far, apart(px(img, x, y), back));
  if (far < 40) return null;
  const is = (x: number, y: number) => apart(px(img, x, y), back) > 0.6 * far;
  let ax = x1, ay = y1, bx = x0, by = y0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (is(x, y)) { ax = Math.min(ax, x); bx = Math.max(bx, x); ay = Math.min(ay, y); by = Math.max(by, y); }
  const share = (n: number, of: (i: number) => boolean) => { let k = 0; for (let i = 0; i < n; i++) if (of(i)) k++; return k / n; };
  const w = x1 - x0, h = y1 - y0;
  // A border around the whole box is not a letter.
  const lined = (s: number) => (s > 0.8 ? 0 : s);
  return { box: { x: ax, y: ay, w: bx - ax + 1, h: by - ay + 1 }, edges: { top: lined(share(w, (i) => is(x0 + i, y0))), bottom: lined(share(w, (i) => is(x0 + i, y1 - 1))), right: lined(share(h, (i) => is(x1 - 1, y0 + i))) } };
}

function flat(img: Image, b: Box): boolean {
  const x0 = Math.ceil(b.x + 0.12 * b.w), y0 = Math.ceil(b.y + 0.12 * b.h), x1 = Math.floor(right(b) - 0.12 * b.w), y1 = Math.floor(bottom(b) - 0.12 * b.h), first = px(img, x0, y0);
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) if (apart(px(img, x, y), first) > 8) return false;
  return true;
}

/** Where the keyboard is, from `dumpsys window InputMethod` and the "shown" line of `dumpsys input_method`. */
export function keyboardFrom(shownDump: string, windowDump: string, size: { width: number; height: number }): Box | null | 'unknown' {
  if (!/mInputShown=true/.test(shownDump)) return /mInputShown=false/.test(shownDump) ? null : 'unknown';
  const region = /touchable region=SkRegion\(\((-?\d+),(-?\d+),(-?\d+),(-?\d+)\)/i.exec(windowDump) ?? /touchableRegion=SkRegion\(\((-?\d+),(-?\d+),(-?\d+),(-?\d+)\)/i.exec(windowDump);
  const frame = /(?:mFrame|\bframe)=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(windowDump);
  const inset = /mGiven(?:Visible|Content)Insets=\[(-?\d+),(-?\d+)\]/.exec(windowDump);
  const top = region ? Number(region[2]) : frame && inset ? Number(frame[2]) + Number(inset[2]) : NaN;
  if (!Number.isFinite(top) || top < 0.2 * size.height || top >= size.height) return 'unknown';
  return { x: 0, y: top, w: size.width, h: size.height - top };
}

/** A touch there presses a key of the open keyboard, not the control behind it. */
export const onKeyboard = (keyboard: Box | null | 'unknown', p: { x: number; y: number }): boolean => !!keyboard && keyboard !== 'unknown' && p.x >= keyboard.x && p.x < keyboard.x + keyboard.w && p.y >= keyboard.y && p.y < keyboard.y + keyboard.h;

/** Frames around the problems, drawn into the picture. */
export function outline(img: Image, boxes: Box[]): void {
  const t = Math.max(3, Math.round(img.width / 260));
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x) - t), y0 = Math.max(0, Math.floor(b.y) - t), x1 = Math.min(img.width, Math.ceil(right(b)) + t), y1 = Math.min(img.height, Math.ceil(bottom(b)) + t);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (x >= x0 + t && x < x1 - t && y >= y0 + t && y < y1 - t) continue;
      const i = (y * img.width + x) * 4;
      img.data[i] = 230; img.data[i + 1] = 0; img.data[i + 2] = 40; img.data[i + 3] = 255;
    }
  }
}
