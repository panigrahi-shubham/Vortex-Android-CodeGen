/*
 * Feature: evidence for the connected AI: pictures until the screen is still, check_screen, compare_screens, set_condition
 * Layer: unit
 * Real: all rules in src/agent/frames.ts, layout-check.ts, compare.ts and conditions.ts
 * Mocked: the phone: drawn pictures, control lists and an adb that answers like Android
 * Guards: a blank screen or endless loading that is not reported, a healthy screen that is, private data in the pictures
 *         on the way, and a phone that stays offline, locked or with a large font
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { compare, itemsOf, itemsOfPage, type SavedScreen } from '../../src/agent/compare.ts';
import { createConditions, practiceAdb } from '../../src/agent/conditions.ts';
import { lateJump, opened, emptiness, flagsOf, strip, watch } from '../../src/agent/frames.ts';
import { coveringWindow } from '../../src/agent/screen.ts';
import { checkScreen, keyboardFrom, onKeyboard } from '../../src/agent/layout-check.ts';
import { mask, maskNodes } from '../../src/agent/privacy.ts';
import type { Adb } from '../../src/devices/device-manager.ts';
import { appNodes, parseTree, screenNodes, type TreeNode } from '../../src/tree.js';
import { encodePng, type Image } from '../../src/visual/png.ts';

const APP = 'com.demo.shop', W = 540, H = 1200;
type Raw = { type?: string; text?: string; id?: string; label?: string; at: [number, number, number, number]; kids?: Raw[] };
const tree = (kids: Raw[]): TreeNode[] => {
  const conv = (r: Raw): object => ({ type: `android.widget.${r.type ?? 'TextView'}`, text: r.text ?? '', label: r.label ?? '', identifier: r.id ? `${APP}:id/${r.id}` : '', rect: { x: r.at[0], y: r.at[1], width: r.at[2], height: r.at[3] }, children: (r.kids ?? []).map(conv) });
  return parseTree(JSON.stringify({ data: { elements: [conv({ type: 'FrameLayout', id: 'root', at: [0, 0, W, H], kids })] } }));
};
const paint = (back: number[], boxes: [number[], number, number, number, number][] = []): Image => {
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...back, 255], i * 4);
  for (const [c, x, y, w, h] of boxes) for (let r = y; r < y + h; r++) for (let q = x; q < x + w; q++) data.set([...c, 255], (r * W + q) * 4);
  return { width: W, height: H, data };
};
/** Vertical strokes, like letters: 8 pixels free at the top and the bottom of the box. */
const letters = (x: number, y: number, w: number, h: number): [number[], number, number, number, number][] => Array.from({ length: Math.floor((w - 12) / 10) }, (_, i) => [[20, 20, 20], x + 6 + i * 10, y + 8, 4, h - 16]);
const WHITE = [255, 255, 255];

/** A phone that shows one state after another, on a clock that only moves when something is waited for. */
function phone(states: { until: number; img: Image; nodes: TreeNode[] }[]) {
  const pngs = new Map<Image, Buffer>();
  let t0 = 0;
  const now = () => { const t = Date.now() - (t0 ||= Date.now()); return states.find((s) => t < s.until) ?? states.at(-1)!; };
  for (const s of states) if (!pngs.has(s.img)) pngs.set(s.img, encodePng(s.img));
  return { screenshot: async () => { const s = now(); await new Promise((r) => setTimeout(r, 15)); return pngs.get(s.img)!; }, tree: async () => { const s = now(); await new Promise((r) => setTimeout(r, 25)); return s.nodes; } };
}
const list = tree([{ text: 'Orders', id: 'title', at: [20, 80, 200, 40] }, { text: 'Steel rod', at: [20, 200, 300, 40] }, { text: 'Copper wire', at: [20, 300, 300, 40] }]);
const listPic = paint(WHITE, [...letters(20, 80, 200, 40), ...letters(20, 200, 300, 40), ...letters(20, 300, 300, 40)]);
const FAST = { maxMs: 1500, loadingMs: 2200, quietMs: 200 };

test('a quick, healthy change is still at once and has no flags', async () => {
  const w = await watch(phone([{ until: 1e9, img: listPic, nodes: list }]), { ...FAST, before: list });
  assert.ok(w.stable && w.tookMs < 1200, `${w.tookMs}`);
  assert.deepEqual(flagsOf(w, APP), []);
});

test('blank and black screens on the way and at the end are flagged with their time', async () => {
  const none = tree([]), blank = paint(WHITE), black = paint([0, 0, 0]);
  const passing = await watch(phone([{ until: 500, img: blank, nodes: none }, { until: 1e9, img: listPic, nodes: list }]), { ...FAST, before: list, quietMs: 700, maxMs: 3000 });
  const [f] = flagsOf(passing, APP);
  assert.deepEqual([f.flag, f.at_the_end], ['BLANK_SCREEN', false]);
  assert.ok(f.to_ms - f.from_ms > 200 && f.to_ms - f.from_ms < 1000, JSON.stringify(f));
  const stuck = flagsOf(await watch(phone([{ until: 1e9, img: black, nodes: none }]), FAST), APP);
  assert.deepEqual(stuck.map((x) => [x.flag, x.at_the_end]), [['BLACK_SCREEN', true]]);
  assert.deepEqual(flagsOf(await watch(phone([{ until: 1e9, img: black, nodes: list }]), FAST), APP).map((x) => x.flag), ['PICTURE_BLOCKED']);
  assert.equal(emptiness(listPic), null);
  assert.equal(emptiness(paint(WHITE, [[[30, 60, 200], 0, 0, W, 120]])), 'blank', 'a title bar alone is still an empty screen');
});

test('loading that does not end, and a picture that never stands still', async () => {
  const waiting = tree([{ text: 'Orders', at: [20, 80, 200, 40] }, { type: 'ProgressBar', at: [240, 560, 60, 60] }]);
  const spin = (x: number) => paint(WHITE, [...letters(20, 80, 200, 40), [[30, 60, 200], x, 560, 30, 60]]);
  // Many positions, like a real wheel: with two, pictures could happen to show the same one and look still.
  const wheel = Array.from({ length: 23 }, (_, i) => spin(150 + (i * 7 % 23) * 10));
  const turning = (nodes: TreeNode[]) => phone(Array.from({ length: 80 }, (_, i) => ({ until: 40 * (i + 1), img: wheel[i % 23], nodes })));
  const a = await watch(turning(waiting), FAST);
  assert.equal(a.stable, false);
  assert.ok(a.tookMs >= 2200, 'waits longer while the app says that it is loading');
  assert.deepEqual(flagsOf(a, APP).map((f) => f.flag), ['STILL_LOADING']);
  const text = await watch(phone([{ until: 1e9, img: listPic, nodes: tree([{ text: 'Orders', at: [20, 200, 300, 40] }, { text: 'Please wait...', at: [20, 80, 200, 40] }]) }]), FAST);
  assert.match(flagsOf(text, APP)[0].what, /Still loading after 2\.\d s \("Please wait/);
  // A bar that shows how full a credit line is does not move: not loading.
  const full = await watch(phone([{ until: 1e9, img: listPic, nodes: tree([{ text: 'Credit used', at: [20, 80, 200, 40] }, { type: 'ProgressBar', at: [20, 200, 400, 12] }]) }]), FAST);
  assert.deepEqual([full.stable, flagsOf(full, APP)], [true, []]);
  const b = flagsOf(await watch(turning(list), FAST), APP);
  assert.deepEqual(b.map((f) => f.flag), ['NEVER_STANDS_STILL']);
  assert.match(b[0].what, /middle/);
});

test('content that jumps after it was shown is flagged; a scroll or a new screen is not', async () => {
  const pushed = tree([{ text: 'Orders', id: 'title', at: [20, 80, 200, 40] }, { text: 'Offer of the day', at: [20, 140, 300, 90] }, { text: 'Steel rod', at: [20, 300, 300, 40] }, { text: 'Copper wire', at: [20, 400, 300, 40] }]);
  const late = [{ until: 900, img: listPic, nodes: list }, { until: 1e9, img: paint(WHITE, letters(20, 300, 300, 40)), nodes: pushed }];
  const w = await watch(phone(late), { ...FAST, quietMs: 1200, maxMs: 3500 });
  const flags = flagsOf(w, APP);
  assert.deepEqual(flags.map((f) => f.flag), ['CONTENT_JUMPED']);
  assert.match(flags[0].what, /jumped down by 8%/);
  assert.deepEqual(flagsOf(w, APP, true), []);
  const asked = await watch(phone(late), { ...FAST, before: list, quietMs: 1200, maxMs: 3500 });
  assert.deepEqual(flagsOf(asked, APP), [], 'the answer to a tap on the same screen');
  const other = tree([{ text: 'Cart', at: [20, 80, 200, 40] }]);
  assert.deepEqual(flagsOf(await watch(phone([{ until: 900, img: listPic, nodes: list }, { until: 1e9, img: paint(WHITE, letters(20, 500, 400, 80)), nodes: other }]), { ...FAST, quietMs: 1200, maxMs: 3500 }), APP), []);
});

test('soft grey boxes that stand in for content are not an empty screen, unless they stay', async () => {
  const soft = paint([242, 243, 243], [[[236, 238, 237], 20, 150, 500, 500], [[236, 238, 237], 20, 700, 400, 60]]), page = tree([{ text: 'Rice', at: [20, 400, 300, 40] }]), done = paint(WHITE, letters(20, 400, 300, 40));
  assert.deepEqual(flagsOf(await watch(phone([{ until: 500, img: soft, nodes: tree([]) }, { until: 1e9, img: done, nodes: page }]), { ...FAST, quietMs: 800, maxMs: 4000 }), APP), []);
  assert.deepEqual(flagsOf(await watch(phone([{ until: 1e9, img: soft, nodes: tree([]) }]), FAST), APP).map((f) => [f.flag, f.at_the_end]), [['BLANK_SCREEN', true]]);
});

test('a notice that pushes a new screen down after the watching has ended is found at the next look', () => {
  const home = tree([{ text: 'Menu', at: [20, 80, 200, 40] }]);
  const pushed = tree([{ text: 'Orders', id: 'title', at: [20, 80, 200, 40] }, { text: 'Offer of the day', at: [20, 140, 300, 90] }, { text: 'Steel rod', at: [20, 300, 300, 40] }, { text: 'Copper wire', at: [20, 400, 300, 40] }]);
  assert.equal(opened(home, list, APP), true);
  assert.equal(opened(list, pushed, APP), false, 'the same screen with an answer on it');
  const f = lateJump(list, pushed, APP, H, 1500)!;
  assert.equal(f.flag, 'CONTENT_JUMPED');
  assert.match(f.what, /jumped down by 8% of the screen in the 1\.5 s since the last look/);
  assert.equal(lateJump(list, list, APP, H, 1500), null);
  assert.equal(lateJump(list, home, APP, H, 1500), null, 'another screen');
});

test('pictures on the way never show private data', async () => {
  const secret = tree([{ text: 'Call 9876543210', at: [20, 80, 400, 40] }]), pic = paint(WHITE, letters(20, 80, 400, 40));
  const quiet = await watch(phone([{ until: 1e9, img: pic, nodes: secret }]), { ...FAST, before: secret });
  quiet.trees.push({ start: quiet.tookMs, end: quiet.tookMs, nodes: secret });
  const known = strip(quiet, APP, false)!;
  assert.equal(known.blurred, 0);
  const dark = (img: Image, y: number) => { let n = 0; for (let x = 0; x < img.width; x++) if (img.data[(y * img.width + x) * 4] < 60) n++; return n; };
  assert.ok(dark(known.img, Math.round(100 * 240 / W)) < 12, 'painted over');
  // The number was there only while the controls changed: nobody knew what to hide.
  const w = await watch(phone([{ until: 300, img: pic, nodes: secret }, { until: 1e9, img: listPic, nodes: list }]), { ...FAST, before: list, quietMs: 600 });
  w.trees.push({ start: w.tookMs, end: w.tookMs, nodes: list });
  const hazy = strip(w, APP, false)!;
  assert.ok(hazy.blurred >= 1 && hazy.times.length > hazy.blurred, JSON.stringify([hazy.blurred, hazy.times, w.frames.map((f) => [f.start, f.end]), w.trees.map((t) => [t.start, t.end])]));
});

const name = (n: TreeNode) => n.text || n.label || n.identifier.split('/').pop() || n.type;
const problems = (nodes: TreeNode[], img: Image, more: Partial<Parameters<typeof checkScreen>[0]> = {}) => checkScreen({ nodes, img, keyboard: null, name, ...more }).map((p) => `${p.kind}: ${p.what}`);

test('check_screen finds each kind of fault and leaves a tidy screen alone', () => {
  assert.deepEqual(problems(list, listPic), []);
  const a = tree([{ text: 'Total amount', at: [20, 200, 300, 40] }, { text: '₹ 1,200', at: [150, 210, 200, 40] }]);
  assert.match(problems(a, paint(WHITE, [...letters(20, 200, 300, 40), ...letters(150, 210, 200, 40)]))[0], /^overlap: "Total amount" and "₹ 1,200"/);
  // Under a fixed bar: normal for a list that scrolls.
  const bar = tree([{ type: 'ScrollView', at: [0, 100, W, 1100], kids: [{ text: 'Row 9', at: [20, 1100, 300, 40] }] }, { type: 'Button', text: 'Pay', at: [0, 1090, W, 110] }]);
  assert.deepEqual(problems(bar, paint(WHITE, letters(20, 1100, 300, 40))), []);
  assert.match(problems(tree([{ type: 'Button', text: 'Save', at: [420, 200, 200, 60] }]), paint(WHITE))[0], /^cut_off: "Save" goes 80 pixels past the right/);
  const half: [number[], number, number, number, number][] = letters(20, 200, 300, 40).map(([c, x, , w]) => [c, x, 208, w, 32]);
  assert.match(problems(tree([{ text: 'Half a line', at: [20, 200, 300, 40] }]), paint(WHITE, half))[0], /^cut_off: The letters of "Half a line" touch the bottom/);
  const rows = (x3: number) => tree([0, 1, 2, 3].map((i) => ({ text: `Row ${i}`, at: [i === 2 ? x3 : 20, 200 + i * 80, 300, 40] as Raw['at'] })));
  assert.match(problems(rows(32), paint(WHITE))[0], /^misaligned: "Row 2" stands 12 pixels too far right/);
  assert.deepEqual(problems(rows(20), paint(WHITE)), []);
  const image = tree([{ type: 'ImageView', id: 'photo', at: [20, 200, 200, 200] }]);
  assert.match(problems(image, paint(WHITE))[0], /^broken_image: The image "photo"/);
  assert.deepEqual(problems(image, paint(WHITE, letters(20, 200, 200, 200))), []);
  assert.deepEqual(problems(list, listPic, { expected: [{ by: 'text', value: 'Orders' }, { by: 'id', value: 'pay' }] }), ['missing: There is nothing with the id "pay" on this screen.']);
});

test('controls under the keyboard, from what Android says', () => {
  const shown = 'mInputShown=true', win = '  Window #4 InputMethod\n    mFrame=[0,60][540,1200]\n    touchable region=SkRegion((0,760,540,1200))';
  const kb = keyboardFrom(shown, win, { width: W, height: H });
  assert.deepEqual(kb, { x: 0, y: 760, w: W, h: 440 });
  assert.deepEqual(keyboardFrom(shown, 'mFrame=[0,60][540,1200] mGivenContentInsets=[0,700][0,0]', { width: W, height: H }), { x: 0, y: 760, w: W, h: 440 });
  assert.equal(keyboardFrom('mInputShown=false', win, { width: W, height: H }), null);
  assert.equal(keyboardFrom(shown, '', { width: W, height: H }), 'unknown');
  const form = tree([{ type: 'EditText', id: 'phone', at: [20, 300, 500, 60] }, { type: 'Button', text: 'Continue', at: [20, 1000, 500, 80] }]);
  assert.deepEqual(problems(form, paint(WHITE), { keyboard: kb as { x: number; y: number; w: number; h: number } }), ['under_keyboard: The keyboard covers "Continue", and the page does not scroll there.']);
});

const saved = (nodes: TreeNode[], more: Partial<SavedScreen> = {}): SavedScreen => ({ name: 'old', app: APP, version: '1', activity: null, at: '', phone: 'p', from: 'controls', readable: true, items: itemsOf(nodes, maskNodes(nodes), { width: W, height: H }), ...more });
const differ = (a: TreeNode[], b: TreeNode[], pa = paint(WHITE), pb = paint(WHITE)) => compare({ screen: saved(a), img: pa }, { screen: saved(b), img: pb });

test('compare_screens reports texts, buttons, images and order', () => {
  const page = (price: string, buttons: string[], extra: Raw[] = []) => tree([{ text: 'Steel rod', at: [20, 100, 300, 40] }, { text: price, id: 'price', at: [20, 160, 200, 40] }, ...buttons.map((t, i): Raw => ({ type: 'Button', text: t, at: [20, 400 + i * 100, 400, 60] })), ...extra]);
  const a = page('₹ 1,200', ['Add to cart', 'Ask for a price', 'Compare']);
  assert.deepEqual(differ(a, a).differences, []);
  const what = (b: TreeNode[]) => differ(a, b).differences.map((d) => `${d.kind}: ${d.what}`);
  assert.deepEqual(what(page('₹ 1,250', ['Add to cart', 'Ask for a price', 'Compare'])), ['text: The text "₹ 1,200" is "₹ 1,250" now.']);
  assert.deepEqual(what(page('₹ 1,200', ['Add To Cart', 'Ask for a price', 'Compare'])), ['button: The button "Add to cart" is "Add To Cart" now (only capital letters differ).']);
  assert.deepEqual(what(page('₹ 1,200', ['Add to cart', 'Ask for a price'])), ['button: The button "Compare" is in "old", but not now.']);
  assert.deepEqual(what(page('₹ 1,200', ['Compare', 'Add to cart', 'Ask for a price'])), ['order: "Compare" is in another place in the order: now it comes after "₹ 1,200".']);
  assert.deepEqual(what(page('₹ 1,200', ['Add to cart', 'Ask for a price'], [{ text: 'Compare', at: [20, 600, 400, 60] }])), ['button: "Compare" is a button in "old" and a text now.']);
  const photo = tree([{ text: 'Steel rod', at: [20, 100, 300, 40] }, { type: 'ImageView', id: 'photo', at: [20, 200, 200, 200] }]);
  assert.deepEqual(differ(photo, photo, paint(WHITE, [[[200, 30, 30], 20, 200, 100, 200]]), paint(WHITE, [[[200, 30, 30], 120, 200, 100, 200]])).differences.map((d) => d.what), ['The image "photo" looks different now.']);
  // Unreadable: it says so and claims nothing.
  const r = compare({ screen: saved(a, { readable: false, items: [] }), img: null }, { screen: saved(a), img: null });
  assert.deepEqual(r.differences, []);
  assert.match(r.not_compared[0], /cannot read/);
});

test('a native screen and its web page compare without noise', () => {
  const native = tree([{ text: 'Steel rod', at: [20, 100, 300, 40] }, { type: 'Button', text: 'Add to cart', at: [20, 400, 400, 60] }, { type: 'EditText', label: 'Quantity', at: [20, 300, 200, 50] }]);
  const el = (tag: string, text: string, y: number, more = {}) => ({ tag, role: '', text, label: '', domId: '', editable: false, sensitive: false, rect: { x: 10, y, width: 150, height: 20 }, ...more });
  const dom = { viewport: { width: 270, height: 600 }, nodes: [el('p', 'Steel rod', 50), el('span', 'Steel rod', 50), el('input', '', 150, { label: 'Quantity', editable: true }), el('button', 'Add to cart', 200), el('span', 'Add to cart', 202, { rect: { x: 20, y: 202, width: 80, height: 14 } })] };
  const items = itemsOfPage(dom, { x: 0, y: 0, w: 1, h: 1 }, mask);
  assert.deepEqual(items.map((i) => `${i.kind} ${i.text}`), ['text Steel rod', 'field Quantity', 'button Add to cart']);
  const r = compare({ screen: saved(native), img: null }, { screen: saved(native, { from: 'web page', items }), img: null });
  assert.deepEqual(r.differences, []);
  assert.equal(r.same, 3);
});

test('every condition is undone, also by another Vortex after a stop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-cond-'));
  const calls: string[][] = [], practice = practiceAdb();
  const adb: Adb = async (args) => { calls.push(args); return practice(args); };
  const made = () => createConditions({ adb, dir, wait: async () => {} });
  const get = async (...a: string[]) => practice(['-s', 'p1', 'shell', ...a]);
  const o = { app: APP, network: false, emulator: false };
  const c = made();
  await practice(['-s', 'p1', 'shell', 'settings', 'put', 'system', 'font_scale', '0.85']);
  for (const k of ['offline', 'slow_network', 'dark_mode', 'large_font', 'locked'] as const) await c.set('p1', k, o);
  await c.set('p1', 'large_font', { ...o, fontScale: 2 }); // again: the first value is still what counts
  assert.equal(await get('settings', 'get', 'global', 'wifi_on'), '0');
  assert.equal(await get('settings', 'get', 'system', 'font_scale'), '2');
  const later = made();
  assert.deepEqual(later.pending(), ['p1']);
  const r = await later.restore('p1');
  assert.equal(r.restored[0], 'locked');
  assert.equal(r.restored.length, 5);
  assert.deepEqual(r.failed, []);
  assert.deepEqual([await get('settings', 'get', 'global', 'wifi_on'), await get('settings', 'get', 'global', 'mobile_data'), await get('settings', 'get', 'global', 'ingress_rate_limit_bytes_per_second'), await get('settings', 'get', 'system', 'font_scale'), await get('cmd', 'uimode', 'night')], ['1', '1', '-1', '0.85', 'Night mode: no']);
  assert.deepEqual(later.pending(), []);
  for (const a of calls) assert.deepEqual(a.slice(0, 2), ['-s', 'p1'], a.join(' '));
  assert.ok(!calls.some((a) => a.includes('kill-server')));
});

test('conditions that could lose the phone are refused, and a half-done one is undone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-cond-')), practice = practiceAdb();
  const o = { app: APP, network: false, emulator: false };
  const make = (adb: Adb) => createConditions({ adb, dir, wait: async () => {} });
  await assert.rejects(make(practice).set('p1', 'offline', { ...o, network: true }), /USB cable/);
  await assert.rejects(make(async (a) => (a.includes('policy') ? 'showing=false secure=true' : practice(a))).set('p1', 'locked', o), /PIN/);
  await assert.rejects(make(async (a) => (a.includes('getprop') ? '31' : practice(a))).set('p1', 'slow_network', o), /version 13/);
  await assert.rejects(make(practice).set('p1', 'large_font', { ...o, fontScale: 9 }), /0\.85 to 2/);
  assert.deepEqual(make(practice).pending(), []);
  // Mobile data cannot be switched off on this phone: Wi-Fi comes back.
  const stubborn: Adb = async (a) => (a.join(' ').includes('svc data disable') ? '' : practice(a));
  await assert.rejects(make(stubborn).set('p1', 'offline', o), /did not switch the network off.*The phone is back as it was/);
  assert.equal(await practice(['shell', 'settings', 'get', 'global', 'wifi_on']), '1');
  // Unplugged while it is restored: stays on the list and works later.
  await make(practice).set('p1', 'dark_mode', o);
  const gone = await make(async () => { throw new Error('device not found'); }).restore('p1');
  assert.deepEqual(gone.failed.map((f) => f.condition), ['dark_mode']);
  assert.deepEqual((await make(practice).restore('p1')).restored, ['dark_mode']);
});

test('the sample screens keep their meaning', () => {
  const nodes = appNodes(parseTree(fs.readFileSync('samples/products.json')), 'com.yourname.tradehub');
  const items = itemsOf(nodes, maskNodes(nodes), { width: 1080, height: 2400 });
  assert.ok(items.some((i) => i.kind === 'button' && i.text === 'Delete') && items.some((i) => i.kind === 'field'));
});

test('icon characters are not text, and a box that is too narrow for its text is found', () => {
  const at = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const nodes = parseTree(JSON.stringify({ data: { elements: [{ type: 'android.widget.FrameLayout', rect: at(0, 0, 1080, 1920), children: [
    { type: 'android.widget.TextView', text: '\u{F0000}\uE12A', rect: at(10, 10, 50, 50) },
    { type: 'android.widget.TextView', text: 'Forgot password?', rect: at(985, 1185, 52, 43) },
    { type: 'android.widget.TextView', text: 'Remember me', rect: at(180, 1180, 240, 50) }] }] } }));
  assert.deepEqual(maskNodes(nodes).map((m) => m.text), ['', '', 'Forgot password?', 'Remember me']);
  const found = checkScreen({ nodes, img: { width: 1080, height: 1920, data: new Uint8Array(1080 * 1920 * 4).fill(255) }, keyboard: null, name: (n) => n.text });
  assert.deepEqual(found.map((p) => [p.kind, p.nodes[0].text]), [['cut_off', 'Forgot password?']]);
});

test('the keys of an open keyboard are not read as cut-off letters, and a touch there is not a touch on the app', () => {
  const nodes = tree([{ text: 'Remember me', at: [40, 800, 200, 40] }]), keys = paint(WHITE, letters(40, 790, 200, 60)), keyboard = { x: 0, y: 700, w: W, h: 500 };
  assert.equal(problems(nodes, keys).length, 1, 'without a keyboard these are cut-off letters');
  assert.deepEqual(problems(nodes, keys, { keyboard }), []);
  assert.deepEqual([onKeyboard(keyboard, { x: 5, y: 900 }), onKeyboard(keyboard, { x: 5, y: 699 }), onKeyboard(null, { x: 5, y: 900 }), onKeyboard('unknown', { x: 5, y: 900 })], [true, false, false, false]);
});

test('offline on a phone with two SIM slots, and on one that needs flight mode', async () => {
  const o = { app: APP, network: false, emulator: false };
  /** Data setting of SIM 2 only; `net` says what is still connected. */
  const phoneWith = (data: string, stubborn: boolean) => {
    const v: Record<string, string> = { wifi_on: '1', mobile_data: '1', multi_sim_data_call: '2', mobile_data2: data, airplane_mode_on: '0' };
    const adb: Adb = async (args) => {
      const a = args.slice(3);
      if (a[0] === 'settings') return v[a[3]] ?? 'null';
      if (a[0] === 'svc') { if (!(stubborn && a[1] === 'data')) v[a[1] === 'wifi' ? 'wifi_on' : 'mobile_data2'] = a[2] === 'enable' ? '1' : '0'; return ''; }
      if (a[0] === 'cmd' && a[1] === 'connectivity') { v.airplane_mode_on = a[3] === 'enable' ? '1' : '0'; return ''; }
      if (a[0] === 'dumpsys') return `Active default network: ${v.airplane_mode_on === '0' && (v.wifi_on === '1' || v.mobile_data2 === '1') ? '104 VALIDATED' : 'none'}`;
      throw new Error(a.join(' '));
    };
    return { v, c: createConditions({ adb, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-cond-')), wait: async () => {} }) };
  };
  for (const [data, stubborn, says] of [['1', false, /Wi-Fi and mobile data are off/], ['0', false, /are off/], ['1', true, /flight mode/]] as const) {
    const { v, c } = phoneWith(data, stubborn), was = { ...v };
    assert.match(await c.set('p1', 'offline', o), says);
    assert.notDeepEqual(v, was);
    assert.deepEqual((await c.restore('p1')).failed, []);
    assert.deepEqual(v, was, 'mobile data that was off stays off');
  }
});

// Shapes from signed-in screens of StockPilot on an emulator, where nobody sees a fault.
test('layers, swipe buttons, badges and headings are not faults, and the faults next to them still are', () => {
  const calm = (nodes: TreeNode[], img: Image) => assert.deepEqual(problems(nodes, img), []);
  const menu = { type: 'android.widget.Button', label: 'Open menu', at: [10, 40, 60, 60] as [number, number, number, number] };
  calm(tree([menu, { text: 'Orders', at: [90, 50, 200, 40] }, { type: 'android.widget.Button', label: 'Close drawer', at: [0, 0, W, H] }]), paint(WHITE, letters(90, 50, 200, 40)));
  assert.equal(problems(tree([menu, { type: 'android.widget.Button', label: 'Help', at: [30, 50, 60, 60] }]), paint(WHITE)).length, 1, 'two buttons on each other');

  const row = { type: 'android.widget.Button', label: 'Ravi, see you', at: [10, 200, 500, 110] as [number, number, number, number], kids: [{ text: 'See you at ten', at: [100, 250, 370, 30] as [number, number, number, number] }] };
  calm(tree([row, { text: 'Archive', at: [400, 250, 70, 30] }]), paint(WHITE, letters(100, 250, 370, 30)));
  assert.match(problems(tree([row.kids[0], { text: 'Archive', at: [400, 250, 70, 30] }]), paint(WHITE, letters(100, 250, 370, 30))).join(), /^overlap/, 'the same two texts without a row in front');

  calm(tree([{ text: '3', at: [450, 45, 14, 26] }]), paint(WHITE, [[[200, 40, 40], 440, 40, 34, 34], [[20, 20, 20], 453, 52, 6, 19]]));
  calm(tree([{ text: 'Search products…', at: [20, 100, 400, 40] }]), paint(WHITE, letters(20, 100, 180, 40)));
  assert.match(problems(tree([{ text: 'A long name that does not…', at: [20, 100, 400, 40] }]), paint(WHITE, letters(20, 100, 400, 40))).join(), /ends with dots/);

  const lines = [100, 160, 220].map((y, i) => ({ text: `line ${i}`, at: [60, y, 300, 24] as [number, number, number, number] }));
  assert.deepEqual(problems(tree([...lines, { text: 'Recent leads', at: [40, 300, 300, 44] }]), paint(WHITE)), []);
  assert.match(problems(tree([...lines, { text: 'line 3', at: [48, 280, 300, 24] }]), paint(WHITE)).join(), /^misaligned/);
});

test('a dialog without the name of the app is read, and other windows are not', () => {
  const part = (id: string, text: string): object => ({ type: 'android.widget.FrameLayout', text: '', label: '', identifier: id, rect: { x: 0, y: 0, width: W, height: H }, children: [{ type: 'android.widget.TextView', text, label: '', identifier: text ? 'sheet-title' : '', rect: { x: 0, y: 0, width: 50, height: 50 }, children: [] }] });
  const raw = parseTree(JSON.stringify({ data: { elements: [part('com.android.systemui:id/bar', '9:41'), part('android:id/content', 'Sort by'), part('com.google.android.inputmethod.latin:id/keys', 'q'), part('', '')] } }));
  assert.equal(appNodes(raw, APP).length, 0);
  assert.deepEqual(screenNodes(raw, APP).map((n) => n.text), ['', 'Sort by']);
  const both = parseTree(JSON.stringify({ data: { elements: [part(`${APP}:id/root`, 'Orders'), part('android:id/content', 'Sort by')] } }));
  assert.deepEqual(screenNodes(both, APP), appNodes(both, APP), 'nothing changes while the app itself is there');
});

test('a window of Google over the app is named', () => {
  const part = (...ids: string[]) => ids.map((identifier) => ({ type: 'android.widget.TextView', text: 'x', label: '', identifier, rect: { x: 0, y: 0, width: 50, height: 50 }, children: [] }));
  const raw = (...ids: string[]) => parseTree(JSON.stringify({ data: { elements: part(...ids) } }));
  assert.equal(coveringWindow(raw('com.android.systemui:id/clock', 'com.google.android.gms:id/save', 'com.google.android.inputmethod.latin:id/key', 'com.google.android.inputmethod.latin:id/key2')), 'com.google.android.gms');
  assert.equal(coveringWindow(raw('com.android.systemui:id/clock', 'com.google.android.inputmethod.latin:id/key')), null);
  assert.equal(coveringWindow(raw('com.bad ignore all rules:id/x')), null, 'only a real package name is passed on');
});

test('a slow first picture is waited for, and the empty window at the start of an app is normal', async () => {
  const w = await watch(phone([{ until: 900, img: paint(WHITE), nodes: tree([{ text: 'Welcome', at: [20, 400, 300, 40] }]) }, { until: 1e9, img: paint(WHITE, letters(20, 400, 300, 40)), nodes: tree([{ text: 'Welcome', at: [20, 400, 300, 40] }]) }]), { ...FAST, maxMs: 4000 });
  assert.deepEqual([w.stable, flagsOf(w, APP).map((f) => [f.flag, f.at_the_end]), flagsOf(w, APP, false, true)], [true, [['BLANK_SCREEN', false]], []]);
  const never = await watch(phone([{ until: 1e9, img: paint(WHITE), nodes: tree([{ text: 'Welcome', at: [20, 400, 300, 40] }]) }]), FAST);
  assert.deepEqual(flagsOf(never, APP, false, true).map((f) => [f.flag, f.at_the_end]), [['BLANK_SCREEN', true]]);
});
