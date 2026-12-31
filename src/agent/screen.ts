// One look at the phone for the connected AI: controls, picture and activity, with private data hidden in all of them.

import { randomUUID } from 'node:crypto';
import { isEditableControl } from '../../public/input-controls.js';
import { annotate } from '../locators.js';
import type { LocatorParts } from '../model/recording.ts';
import { resolveParts } from '../model/resolve.ts';
import { detectPackage, screenNodes, type TreeNode } from '../tree.js';
import { emptiness, shrink } from './frames.ts';
import { decodePng, encodePng, gray, resize, type Image } from '../visual/png.ts';
import { maskId, maskNodes, paintOver, privateBoxes, unreadableAreas, withoutIcons, type Box, type MaskedNode } from './privacy.ts';
import { AgentError, type SeenScreen } from './sessions.ts';

/** The parts of the phone (src/device.js) that the AI tools use. */
export interface Phone {
  serial: string;
  source: string;
  tree(): Promise<TreeNode[]>;
  screenshot(): Promise<Buffer>;
  activity(): Promise<string | null>;
  tap(x: number, y: number): Promise<unknown>;
  swipe(x1: number, y1: number, x2: number, y2: number, ms?: number): Promise<unknown>;
  replaceText(x: number, y: number): Promise<unknown>;
  text(s: string): Promise<unknown>;
  key(k: string): Promise<unknown>;
  launchApp(pkg: string): Promise<unknown>;
}

export interface Look {
  serial: string;
  /** Everything on the screen, also from other apps. Never leaves this process. */
  tree: TreeNode[];
  /** Nothing is drawn, whatever the controls say. */
  blank: boolean;
  seen: SeenScreen;
  activity: string | null;
  /** Null when Vortex may not show it. */
  picture: { data: string; width: number; height: number } | null;
  elements: string[];
  more: number;
  /** Text that can be read on the screen, for "what changed". */
  texts: string[];
  hidden: number;
  covered: number;
  settled: boolean;
  settleMs: number;
  /** Package in front when it is not the app under test. */
  otherApp: string | null;
  /** Package of a window that lies over the app, such as Google's question to save a password. */
  over: string | null;
  /** For checks inside this process. `full` (only with the option "full") is not masked and never leaves it; `safe` is. */
  full: Image;
  safe: Image | null;
  nodes: TreeNode[];
  masked: MaskedNode[];
}

const LONG_EDGE = 1400;
const MAX_ELEMENTS = 250;
/** Permission questions and Android's own choosers belong to the flow of the app. */
const PART_OF_FLOW = /^(?:android|com\.(?:google\.)?android\.(?:permissioncontroller|packageinstaller|intentresolver))$/;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const content = (nodes: TreeNode[]) => nodes.map((n) => `${n.identifier}|${n.text}|${n.label}|${n.rect.x},${n.rect.y},${n.rect.w},${n.rect.h}|${n.selected}|${n.checked}|${n.enabled}`).join('\n');
/** The same without texts: a countdown or a clock must not keep a finished screen waiting. */
const layout = (nodes: TreeNode[]) => nodes.map((n) => `${n.type}|${n.identifier}|${n.rect.x},${n.rect.y},${n.rect.h}`).join('\n');

export interface LookOptions {
  app: string;
  /** Wait at most this long for the screen to stop changing. */
  settleMs: number;
  /** Apps whose unreadable web areas the person allowed to be shown. */
  showUnreadable: readonly string[];
  picture: boolean;
  /** Controls that were read just now, before this look began. */
  tree?: TreeNode[];
  /** Also keep the picture as it was, for checks of the pixels. */
  full?: boolean;
}

/** A picture for the AI: small enough to send. */
export function toPicture(img: Image): { data: string; width: number; height: number } {
  const scale = Math.max(1, Math.max(img.width, img.height) / LONG_EDGE);
  const small = scale > 1 ? resize(img, Math.round(img.width / scale), Math.round(img.height / scale)) : img;
  return { data: encodePng(small).toString('base64'), width: small.width, height: small.height };
}

export async function look(phone: Phone, o: LookOptions): Promise<Look> {
  const t0 = Date.now();
  // Controls are read before and after the picture. Only when both agree does the picture show what was read,
  // so private text that appears in between cannot slip through.
  let before = o.tree ?? await phone.tree();
  let shot: Buffer | null = null;
  let after = before;
  let settled = false;
  for (;;) {
    shot = await phone.screenshot();
    after = await phone.tree();
    settled = layout(before) === layout(after);
    if (settled || Date.now() - t0 >= o.settleMs) break;
    before = after;
    await sleep(150);
  }
  const settleMs = Date.now() - t0;
  const activity = await phone.activity().catch(() => null);
  const front = activity?.split('/')[0] ?? null;
  const otherApp = front && front !== o.app && !PART_OF_FLOW.test(front) ? front : null;

  const nodes = otherApp ? [] : screenNodes(after, o.app, front && front !== o.app ? [front] : []);
  annotate(nodes, o.app);
  const masked = maskNodes(nodes);
  const all = maskNodes(after);
  let hidden = 0, covered = 0;
  let picture: Look['picture'] = null;
  const img = decodePng(shot);
  const full = o.full ? { ...img, data: Uint8Array.from(img.data) } : img;
  const size = { width: img.width, height: img.height };
  const small = shrink(img, 240), blank = emptiness(small) !== null, grey = { data: gray(small), width: small.width, height: small.height };
  const scale = Math.max(1, Math.max(img.width, img.height) / LONG_EDGE);
  if (o.picture && !otherApp) {
    const boxes: Box[] = privateBoxes(after, all);
    if (content(before) !== content(after)) boxes.push(...privateBoxes(before));
    const unreadable = o.showUnreadable.includes(o.app) ? [] : unreadableAreas(after);
    hidden = boxes.length;
    covered = unreadable.length;
    paintOver(img, [...boxes, ...unreadable]);
    picture = toPicture(img);
  }

  const refs: SeenScreen['refs'] = new Map();
  const elements: string[] = [];
  let more = 0;
  for (const n of nodes) {
    if (n.visible === false || n.rect.w <= 0 || n.rect.h <= 0 || n.rect.x >= size.width || n.rect.y >= size.height || n.rect.x + n.rect.w <= 0 || n.rect.y + n.rect.h <= 0) continue;
    if (!n.text && !n.label && !n.placeholder && !n.identifier && !isEditableControl(n)) continue;
    if (elements.length >= MAX_ELEMENTS) { more++; continue; }
    const ref = `e${n.id + 1}`, m = masked[n.id];
    const target = n.target as { parts?: LocatorParts; nodeId?: number; viaAncestor?: boolean } | undefined;
    refs.set(ref, { node: n, parts: target?.parts && !target.viaAncestor ? target.parts : null });
    const px = (v: number) => Math.round(v / scale);
    elements.push([
      ref, n.type.split('.').pop() || 'View',
      m.text ? JSON.stringify(m.text.slice(0, 300)) : withoutIcons(n.text) === n.text ? '' : 'icon',
      m.label && m.label !== m.text ? `label=${JSON.stringify(m.label.slice(0, 200))}` : '',
      m.placeholder && m.placeholder !== m.text ? `hint=${JSON.stringify(m.placeholder.slice(0, 120))}` : '',
      n.identifier ? `id=${maskId(n.identifier.startsWith(`${o.app}:id/`) ? n.identifier.slice(o.app.length + 4) : n.identifier)}` : '',
      n.enabled ? '' : 'disabled', n.checked === true ? 'checked' : n.checked === false ? 'unchecked' : '', n.selected ? 'selected' : '',
      `[${px(n.rect.x)},${px(n.rect.y)} ${px(n.rect.w)}x${px(n.rect.h)}]`,
    ].filter(Boolean).join(' '));
  }
  return {
    seen: { id: randomUUID().slice(0, 8), scale, size, layout: layout(nodes), nodes, refs, grey },
    serial: phone.serial, tree: after, blank,
    full, safe: picture ? img : null, nodes, masked,
    activity, picture, elements, more, hidden, covered, settled, settleMs, otherApp, over: otherApp || nodes.length ? null : coveringWindow(after),
    texts: [...new Set(masked.map((m) => (m.text || m.label).trim()).filter(Boolean))],
  };
}

/** The app is in front, but none of its controls can be read: which other window is there? */
export function coveringWindow(raw: TreeNode[]): string | null {
  const found = detectPackage(raw.filter((n) => !/inputmethod|keyboard/i.test(n.identifier)));
  return found && /^[\w.]{3,100}$/.test(found) ? found : null;
}

const CHANGED = 'The screen has changed since you last looked. Call get_screen again and choose from the new screen.';

/** The same control on the screen as it is now. Never a guess: when it is not certain, the AI must look again. */
export function findAgain(seen: SeenScreen, ref: string, now: TreeNode[]): TreeNode {
  const old = seen.refs.get(ref);
  if (!old) throw new AgentError('NO_ELEMENT', `There is no element "${ref}" on the last screen. Use an element from the last get_screen or do_action result.`, 400);
  const same = (n: TreeNode) => n.type === old.node.type && n.identifier === old.node.identifier && n.label === old.node.label && (isEditableControl(n) || n.text === old.node.text);
  const place = (n: TreeNode) => Math.abs(n.rect.x - old.node.rect.x) < 3 && Math.abs(n.rect.y - old.node.rect.y) < 3 && Math.abs(n.rect.w - old.node.rect.w) < 3 && Math.abs(n.rect.h - old.node.rect.h) < 3;
  const here = now.filter((n) => same(n) && place(n));
  if (here.length === 1) return here[0];
  if (here.length > 1) return here.find((n) => n.depth === old.node.depth) ?? here[0]; // the same place: any of them is hit
  // It moved. That is fine only when there is exactly one such control, on this screen and on the last one.
  const moved = old.parts ? resolveParts(now, old.parts).filter(same) : [];
  if (moved.length === 1 && old.parts?.index === undefined && seen.nodes.filter(same).length === 1) return moved[0];
  throw new AgentError('SCREEN_CHANGED', CHANGED);
}

/** How much of the picture around a point is different now: 0 to 1. */
export function changedAround(a: SeenScreen, b: SeenScreen, x: number, y: number): number {
  const w = a.grey.width, h = a.grey.height, f = a.size.width / w, cx = x / f, cy = y / f, r = w * 0.12;
  let n = 0, all = 0;
  for (let py = Math.max(0, Math.round(cy - r)); py < Math.min(h, cy + r); py++) for (let px = Math.max(0, Math.round(cx - r)); px < Math.min(w, cx + r); px++) {
    all++;
    if (Math.abs(a.grey.data[py * w + px] - b.grey.data[py * w + px]) > 24) n++;
  }
  return all ? n / all : 1;
}

/** A bare point is only safe on the very same screen: the same size, the same controls and the same picture there. */
export function samePlace(seen: SeenScreen, current: SeenScreen, x: number, y: number): void {
  const now = current.nodes;
  if (seen.size.width !== current.size.width || seen.size.height !== current.size.height) throw new AgentError('SCREEN_CHANGED', `The size of the screen changed from ${seen.size.width}x${seen.size.height} to ${current.size.width}x${current.size.height} (turned, or another resolution). Nothing was tapped. Call get_screen again.`);
  const at = (nodes: TreeNode[]) => nodes.filter((n) => x >= n.rect.x && x < n.rect.x + n.rect.w && y >= n.rect.y && y < n.rect.y + n.rect.h).map((n) => `${n.type}|${n.identifier}|${n.label}|${n.rect.x},${n.rect.y},${n.rect.w},${n.rect.h}`).join('\n');
  if (seen.layout !== layout(now) || at(seen.nodes) !== at(now)) throw new AgentError('SCREEN_CHANGED', CHANGED);
  if (changedAround(seen, current, x, y) > 0.15) throw new AgentError('SCREEN_CHANGED', 'The picture around this point looks different now. Nothing was tapped. Call get_screen again and choose from the new picture.');
}
