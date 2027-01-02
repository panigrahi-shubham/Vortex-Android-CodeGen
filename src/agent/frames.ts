// Watches the phone after an action until the picture stands still, and says what was wrong on the way:
// a blank or black screen, loading that does not end, and content that jumps. Fixed rules, no AI.

import { screenNodes, type TreeNode } from '../tree.js';
import { decodePng, gray, type Image } from '../visual/png.ts';
import { maskNodes, paintOver, privateBoxes, unreadableAreas, type Box } from './privacy.ts';

export interface Source { screenshot(): Promise<Buffer>; tree(): Promise<TreeNode[]> }
/** Times are milliseconds since the action. The phone made the picture somewhere between start and end. */
export interface Frame { start: number; end: number; img: Image; grey: Float32Array; full: { width: number; height: number } }
export interface TreeAt { start: number; end: number; nodes: TreeNode[] }
export interface Watched { frames: Frame[]; trees: TreeAt[]; stable: boolean; stableAt: number; tookMs: number; every: number }

export type FlagName = 'BLANK_SCREEN' | 'BLACK_SCREEN' | 'PICTURE_BLOCKED' | 'STILL_LOADING' | 'NEVER_STANDS_STILL' | 'CONTENT_JUMPED';
export interface Flag { flag: FlagName; what: string; from_ms: number; to_ms: number; at_the_end: boolean }

/** Width of the small copies that are compared. */
const SMALL = 240;
const MAX_FRAMES = 60;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Average of every block, so that thin text still counts. */
export function shrink(img: Image, width: number): Image {
  if (img.width <= width) return img;
  const f = img.width / width, height = Math.max(1, Math.round(img.height / f)), data = new Uint8Array(width * height * 4);
  const step = Math.max(1, Math.floor(f / 4));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    const x1 = Math.min(img.width, Math.floor((x + 1) * f)), y1 = Math.min(img.height, Math.floor((y + 1) * f));
    for (let sy = Math.floor(y * f); sy < y1; sy += step) for (let sx = Math.floor(x * f); sx < x1; sx += step) {
      const i = (sy * img.width + sx) * 4;
      r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
    }
    const o = (y * width + x) * 4;
    data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = 255;
  }
  return { width, height, data };
}

/** The part between the status bar and the navigation bar. */
const body = (h: number) => ({ top: Math.round(h * 0.05), bottom: Math.round(h * 0.94) });

/** Which part of the picture differs: share of the pixels, and the box around them. */
export function motion(a: Frame, b: Frame): { share: number; box: Box | null } {
  const w = a.img.width, h = a.img.height;
  if (w !== b.img.width || h !== b.img.height) return { share: 1, box: { x: 0, y: 0, w: 1, h: 1 } };
  const { top, bottom } = body(h);
  let n = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = top; y < bottom; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (Math.abs(a.grey[i] - b.grey[i]) <= 10) continue;
    n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { share: n / (w * (bottom - top)), box: n ? { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h } : null };
}
/** A blinking text cursor is less than this; a small loading wheel is more. */
const SAME = 0.0008;

/** One colour where the content should be. */
export function emptiness(img: Image): 'black' | 'blank' | null {
  const top = Math.round(img.height * 0.14), bottom = Math.round(img.height * 0.9), counts = new Map<number, number>();
  const total = img.width * (bottom - top);
  for (let i = top * img.width * 4; i < bottom * img.width * 4; i += 4) {
    const key = (img.data[i] >> 3 << 10) | (img.data[i + 1] >> 3 << 5) | img.data[i + 2] >> 3;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const [color, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  // Close shades count as one colour: a soft gradient is still an empty screen.
  const near = [...counts].reduce((sum, [c, m]) => sum + (c !== color && [10, 5, 0].every((s) => Math.abs((c >> s & 31) - (color >> s & 31)) <= 1) ? m : 0), n);
  if (near / total < 0.998) return null;
  return [10, 5, 0].every((s) => (color >> s & 31) <= 1) ? 'black' : 'blank';
}

/** Soft grey boxes that stand in for content while it loads: nearly one colour, but not quite. */
function placeholder(img: Image): boolean {
  const top = Math.round(img.height * 0.14), bottom = Math.round(img.height * 0.9), counts = new Map<number, number>();
  for (let i = top * img.width * 4; i < bottom * img.width * 4; i += 4) { const key = img.data[i] << 16 | img.data[i + 1] << 8 | img.data[i + 2]; counts.set(key, (counts.get(key) ?? 0) + 1); }
  return Math.max(...counts.values()) < 0.9 * img.width * (bottom - top);
}

const LOADING_TYPE = /(?:ProgressBar|ActivityIndicator|ProgressIndicator)$/i;
const LOADING_TEXT = /^\s*(?:loading|please wait|fetching|processing|refreshing|just a moment)\b/i;
const shownNodes = (nodes: TreeNode[]) => nodes.filter((n) => n.visible !== false && n.rect.w > 0 && n.rect.h > 0);
/** A loading wheel or a text such as "Please wait". A long bar can also show how full something is: it counts only while it moves. */
export const loadingSigns = (nodes: TreeNode[]) => shownNodes(nodes).filter((n) => LOADING_TEXT.test(n.text || n.label) || LOADING_TYPE.test(n.type) && n.rect.w < 3 * n.rect.h);
const loadingBars = (nodes: TreeNode[]) => shownNodes(nodes).filter((n) => LOADING_TYPE.test(n.type) && n.rect.w >= 3 * n.rect.h);
const layout = (nodes: TreeNode[]) => nodes.map((n) => `${n.type}|${n.identifier}|${n.rect.x},${n.rect.y},${n.rect.h}`).join('\n');

export interface WatchOptions {
  /** Controls as they were before the action. */
  before?: TreeNode[];
  /** Give up after this time. While something says "loading", up to `loadingMs`. */
  maxMs: number; loadingMs: number;
  /** The picture must stand still for this long. */
  quietMs?: number;
  now?: () => number;
}

/** Takes pictures and reads the controls side by side until both stand still. Starts right after the action. */
export async function watch(phone: Source, o: WatchOptions): Promise<Watched> {
  const now = o.now ?? Date.now, t0 = now(), at = () => now() - t0, quiet = o.quietMs ?? 450;
  const frames: Frame[] = [], trees: TreeAt[] = o.before ? [{ start: -1, end: 0, nodes: o.before }] : [];
  let done = false, unpainted = false, failed: unknown = null;
  const still = () => {
    unpainted = false;
    const f = frames.at(-1), t = trees.at(-1), p = trees.at(-2);
    if (!f || !t || !p || t.start < 0 || p.start < 0 || layout(t.nodes) !== layout(p.nodes)) return false;
    let from = f;
    for (let i = frames.length - 2; i >= 0 && motion(frames[i], f).share <= SAME; i--) from = frames[i];
    if (from === f || f.end - from.start < quiet || loadingSigns(t.nodes).length) return false;
    // Nothing is drawn yet, although the controls are there: a slow phone needs more time.
    unpainted = t.nodes.some((n) => n.text && n.rect.y > 0.14 * f.full.height && n.rect.y < 0.9 * f.full.height) && emptiness(f.img) === 'blank';
    return !unpainted;
  };
  const limit = () => (trees.length && loadingSigns(trees.at(-1)!.nodes).length ? Math.max(o.maxMs, o.loadingMs) : o.maxMs);
  const over = () => done || failed !== null || at() >= limit();
  const pictures = async () => {
    while (!over()) {
      const start = at(), png = await phone.screenshot(), end = at(), full = decodePng(png), img = shrink(full, SMALL);
      frames.push({ start, end, img, grey: gray(img), full: { width: full.width, height: full.height } });
      // Keep the first one, and thin out the middle of a long wait.
      if (frames.length > MAX_FRAMES) frames.splice(MAX_FRAMES / 2, 1);
      done ||= still();
      await sleep(Math.max(0, 120 - (at() - start)));
    }
  };
  const controls = async () => {
    while (!over()) {
      const start = at(), nodes = await phone.tree();
      trees.push({ start, end: at(), nodes });
      done ||= still();
      await sleep(120);
    }
  };
  const guard = (job: Promise<void>) => job.catch((e) => { failed ??= e; });
  await Promise.all([guard(pictures()), guard(controls())]);
  if (failed !== null) throw failed;
  done ||= unpainted;
  let settled = frames.length - 1;
  while (settled > 0 && motion(frames[settled - 1], frames.at(-1)!).share <= SAME) settled--;
  return { frames, trees, stable: done, stableAt: done ? frames[settled]?.end ?? 0 : at(), tookMs: at(), every: frames.length > 1 ? Math.round((frames.at(-1)!.start - frames[0].start) / (frames.length - 1)) : 0 };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** `moves`: the action itself moves the content (a scroll), so moving is not a fault. `starts`: the action starts the app,
 * and Android shows an empty window until the app draws its first screen. Also when the screen was still empty before the action. */
export function flagsOf(w: Watched, app: string, moves = false, starts = false): Flag[] {
  const flags: Flag[] = [], last = w.frames.at(-1), lastTree = w.trees.at(-1);
  if (!last || !lastTree) return flags;
  const mine = (t: TreeAt) => screenNodes(t.nodes, app);
  const finalNodes = mine(lastTree);

  // ---- blank and black: each stretch of empty pictures
  const empty = w.frames.map((f) => emptiness(f.img));
  for (let i = 0; i < empty.length; i++) {
    const kind = empty[i];
    if (!kind) continue;
    let j = i;
    while (j + 1 < empty.length && empty[j + 1] === kind) j++;
    const atEnd = j === empty.length - 1, from = w.frames[i].start, to = w.frames[j].end;
    if (!atEnd && to - from < 2000 && (starts || kind === 'blank' && w.frames.slice(i, j + 1).every((f) => placeholder(f.img)))) { i = j; continue; }
    const named = finalNodes.filter((n) => n.text && n.rect.h > 0).length;
    if (kind === 'black' && atEnd && named >= 2) flags.push({ flag: 'PICTURE_BLOCKED', what: 'The picture is black, but the controls have text. The app probably forbids screenshots of this screen, so Vortex cannot judge how it looks.', from_ms: from, to_ms: to, at_the_end: true });
    else {
      const what = kind === 'black' ? 'a black' : 'an empty';
      flags.push({ flag: kind === 'black' ? 'BLACK_SCREEN' : 'BLANK_SCREEN', from_ms: from, to_ms: to, at_the_end: atEnd,
        what: atEnd ? `The app ends on ${what} screen (seen for ${seconds(to - from)}).${named ? ` It has ${named} controls with text that cannot be seen.` : ''}` : j === i ? `The app showed ${what} screen for a moment (in one picture, at ${seconds(from)}).` : `The app showed ${what} screen for about ${seconds(to - from)}.` });
    }
    i = j;
  }

  // ---- does it end?
  if (!w.stable) {
    const prev = w.frames.at(-2), m = prev ? motion(prev, last) : null;
    const tail = w.frames.filter((f) => f.end > w.tookMs - 1500);
    const moving = tail.length > 1 && tail.slice(1).some((f, i) => motion(tail[i], f).share > SAME);
    const signs = [...loadingSigns(finalNodes), ...(moving ? loadingBars(finalNodes) : [])];
    if (signs.length) {
      const name = signs.map((n) => n.text || n.label).find(Boolean);
      const first = w.trees.find((t) => t.start >= 0 && loadingSigns(mine(t)).length);
      flags.push({ flag: 'STILL_LOADING', what: `Still loading after ${seconds(w.tookMs)}${name ? ` ("${name.slice(0, 60)}")` : ''}.`, from_ms: first?.start ?? 0, to_ms: w.tookMs, at_the_end: true });
    } else if (moving) flags.push({ flag: 'NEVER_STANDS_STILL', what: `The picture still changes after ${seconds(w.tookMs)}${m?.box ? `, in the area ${where(m.box)}` : ''}. This can be an animation, a video, or loading that does not end.`, from_ms: 0, to_ms: w.tookMs, at_the_end: true });
  }

  // ---- jumps: content that was already there is pushed up or down, without a touch
  if (!moves) {
    const seen = w.trees.filter((t) => t.start >= 0).map((t) => ({ t, by: unique(mine(t)) }));
    const start = w.trees.find((t) => t.start < 0), old = start ? unique(mine(start)) : null;
    const h = last.full.height;
    for (let i = 1; i < seen.length; i++) {
      const a = seen[i - 1], b = seen[i];
      if (b.t.start < 600) continue; // this early it is the action itself, such as a list that opens
      // Still the screen that was touched: the change is its answer, such as a message under the button.
      if (old && [...a.by.keys()].filter((k) => old.has(k)).length >= 0.6 * a.by.size) continue;
      const jump = jumpBetween(a.by, b.by, h);
      if (jump) flags.push({ flag: 'CONTENT_JUMPED', what: `${jump} after the screen was already shown. Someone could tap the wrong thing.`, from_ms: a.t.start, to_ms: b.t.end, at_the_end: false });
    }
  }
  return flags;
}

/** Says how far controls moved up or down while others stayed. Null when nothing did, or when it is another screen. */
function jumpBetween(a: Map<string, TreeNode>, b: Map<string, TreeNode>, h: number): string | null {
  let shared = 0, stayed = 0;
  const moved: { name: string; dy: number }[] = [];
  for (const [key, n] of a) {
    const m = b.get(key);
    if (!m) continue;
    shared++;
    const dx = Math.abs(m.rect.x - n.rect.x), dy = m.rect.y - n.rect.y;
    if (dx <= 3 && Math.abs(dy) <= 3) stayed++;
    else if (dx <= 3 && Math.abs(dy) >= 0.02 * h && Math.abs(m.rect.w - n.rect.w) <= 3) moved.push({ name: n.text || n.label || n.identifier.split('/').pop() || 'a control', dy });
  }
  if (!moved.length || !stayed || shared < 0.5 * a.size) return null;
  const big = moved.sort((x, y) => Math.abs(y.dy) - Math.abs(x.dy))[0];
  return `"${big.name.slice(0, 60)}"${moved.length > 1 ? ` and ${moved.length - 1} more` : ''} jumped ${big.dy > 0 ? 'down' : 'up'} by ${Math.round(100 * Math.abs(big.dy) / h)}% of the screen`;
}

/** True when the action opened another screen: most controls are new. */
export function opened(before: TreeNode[], after: TreeNode[], app: string): boolean {
  const old = unique(screenNodes(before, app)), is = unique(screenNodes(after, app));
  return is.size > 0 && [...is.keys()].filter((k) => old.has(k)).length < 0.6 * is.size;
}

/** A screen that had just opened and stood still, compared with the next look at it, without an action in between.
 * Something that comes late, such as a notice, is found this way after the watching has ended. */
export function lateJump(then: TreeNode[], now: TreeNode[], app: string, height: number, ms: number): Flag | null {
  const what = jumpBetween(unique(screenNodes(then, app)), unique(screenNodes(now, app)), height);
  return what === null ? null : { flag: 'CONTENT_JUMPED', what: `${what} in the ${seconds(ms)} since the last look, after the screen already stood still. Someone could tap the wrong thing. If somebody scrolled on the phone, ignore this.`, from_ms: -ms, to_ms: 0, at_the_end: false };
}

function unique(nodes: TreeNode[]): Map<string, TreeNode> {
  const out = new Map<string, TreeNode>(), twice = new Set<string>();
  for (const n of nodes) {
    if (n.visible === false || n.rect.w <= 0 || n.rect.h <= 0 || !(n.text || n.label || n.identifier)) continue;
    const key = `${n.type}|${n.identifier}|${n.label}|${n.text}`;
    if (out.has(key)) twice.add(key); else out.set(key, n);
  }
  for (const k of twice) out.delete(k);
  return out;
}

function where(b: Box): string {
  const v = b.y + b.h / 2, x = b.x + b.w / 2;
  if (b.w * b.h > 0.5) return 'most of the screen';
  return `${v < 0.33 ? 'top' : v > 0.66 ? 'bottom' : 'middle'}${b.w > 0.6 ? '' : x < 0.33 ? ' left' : x > 0.66 ? ' right' : ''}`;
}

/** Up to six pictures of the way to the final screen, next to each other. A picture is only readable when the controls
 * before and after it were the same, so that Vortex knew what to hide. All others become large blocks of colour. */
export function strip(w: Watched, app: string, showUnreadable: boolean): { img: Image; times: number[]; blurred: number } | null {
  const picks: Frame[] = [];
  for (const f of w.frames) if (!picks.length || motion(picks.at(-1)!, f).share > 0.01) picks.push(f);
  const last = w.frames.at(-1);
  if (last && picks.at(-1) !== last) picks.push(last);
  while (picks.length > 6) picks.splice(1 + picks.slice(1, -1).map((f, i) => ({ i, gap: picks[i + 2].start - picks[i].start })).sort((a, b) => a.gap - b.gap)[0].i, 1);
  if (!picks.length || picks.some((f) => f.img.height !== picks[0].img.height)) return null;
  const gap = 6, fw = picks[0].img.width, h = picks[0].img.height, img: Image = { width: picks.length * (fw + gap) - gap, height: h, data: new Uint8Array((picks.length * (fw + gap) - gap) * h * 4).fill(255) };
  let blurred = 0;
  picks.forEach((f, k) => {
    const from = w.trees.findLastIndex((t) => t.end <= f.start), to = w.trees.findIndex((t) => t.start >= f.end);
    const around = from >= 0 && to >= 0 ? w.trees.slice(from, to + 1) : [];
    const known = around.length > 0 && around.every((t) => same(t.nodes, around[0].nodes)) && screenNodes(around[0].nodes, app).length > 0;
    const pic = { ...f.img, data: Uint8Array.from(f.img.data) };
    const s = f.img.width / f.full.width, small = (b: Box) => ({ x: b.x * s, y: b.y * s, w: b.w * s, h: b.h * s });
    if (known) paintOver(pic, [...privateBoxes(around[0].nodes, maskNodes(around[0].nodes)), ...(showUnreadable ? [] : unreadableAreas(around[0].nodes))].map(small), 2);
    else { mosaic(pic, Math.round(fw / 12)); blurred++; }
    for (let y = 0; y < h; y++) img.data.set(pic.data.subarray(y * fw * 4, (y + 1) * fw * 4), (y * img.width + k * (fw + gap)) * 4);
  });
  return { img, times: picks.map((f) => f.start), blurred };
}
const same = (a: TreeNode[], b: TreeNode[]) => a === b || a.length === b.length && a.every((n, i) => n.text === b[i].text && n.label === b[i].label && n.identifier === b[i].identifier && n.rect.x === b[i].rect.x && n.rect.y === b[i].rect.y && n.rect.w === b[i].rect.w && n.rect.h === b[i].rect.h);

function mosaic(img: Image, block: number): void {
  for (let by = 0; by < img.height; by += block) for (let bx = 0; bx < img.width; bx += block) {
    const sum = [0, 0, 0]; let n = 0;
    const each = (f: (i: number) => void) => { for (let y = by; y < Math.min(img.height, by + block); y++) for (let x = bx; x < Math.min(img.width, bx + block); x++) f((y * img.width + x) * 4); };
    each((i) => { for (let c = 0; c < 3; c++) sum[c] += img.data[i + c]; n++; });
    each((i) => { for (let c = 0; c < 3; c++) img.data[i + c] = sum[c] / n; });
  }
}
