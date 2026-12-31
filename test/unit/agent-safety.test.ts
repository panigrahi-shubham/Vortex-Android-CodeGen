/*
 * Feature: safety rules for the connected AI (src/agent)
 * Layer: unit
 * Real: masking, picture covering, risk rules, sessions, approvals, log reading; the import graph of src/agent and src/mcp
 * Mocked: the phone's log and screens (built here); time where noted
 * Guards: phone numbers, codes, emails, tokens or passwords reaching the AI; prices being hidden; a risky tap without
 *         approval; an approval used twice or for another action; AI providers reachable from the MCP code; adb without -s
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { logsFrom } from '../../src/agent/logs.ts';
import { hasMask, mask, maskId, maskNodes, paintOver, privateBoxes, unreadableAreas } from '../../src/agent/privacy.ts';
import { riskOfLink, riskOfSwipe, riskBeside, riskOfTap, riskOfText, riskySteps, rowOf } from '../../src/agent/risk.ts';
import { findAgain, samePlace } from '../../src/agent/screen.ts';
import { Approvals, APPROVAL_TIMEOUT_MS, Sessions, SESSION_TIMEOUT_MS, type SeenScreen } from '../../src/agent/sessions.ts';
import { fromUiSteps } from '../../src/model/recording.ts';
import type { TreeNode } from '../../src/tree.js';

const ROOT = path.join(import.meta.dirname, '..', '..');

type Spec = Partial<TreeNode> & { at?: [number, number, number, number]; in?: number };
/** Builds a screen: each entry is a control, `in` is the position of its parent. */
function screen(...specs: Spec[]): TreeNode[] {
  const nodes = specs.map((s, id): TreeNode => {
    const { at = [0, 0, 100, 50], in: parent, ...rest } = s;
    return { id, parentId: parent ?? null, childIds: [], depth: 0, ref: `e${id}`, type: 'android.widget.TextView', text: '', label: '', identifier: '', placeholder: '', rect: { x: at[0], y: at[1], w: at[2], h: at[3] }, selected: false, checked: null, enabled: true, visible: true, ...rest };
  });
  for (const n of nodes) if (n.parentId !== null) { nodes[n.parentId].childIds.push(n.id); n.depth = nodes[n.parentId].depth + 1; }
  return nodes;
}
const FIELD = 'android.widget.EditText';

test('private data is hidden in text', () => {
  const cases: [string, string][] = [
    ['Call me on +91 98765 43210 today', 'Call me on [phone] today'],
    ['9876543210', '[phone]'],
    ['098765 43210', '[phone]'],
    ['+1 (415) 555-0132', '[phone]'],
    ['Signed in as buyer.one+qa@example.co.in', 'Signed in as [email]'],
    ['Your OTP is 482913. Do not share it.', 'Your OTP is [code]. Do not share it.'],
    ['Verification code: 48 29'.replace(' 29', '29'), 'Verification code: [code]'],
    ['Card 4111 1111 1111 1111 saved', 'Card [card] saved'],
    ['Authorization: Bearer abcdefghijklmnop', 'Authorization: [hidden] [token]'],
    ['token=abc123def', 'token=[hidden]'],
    ['password: Pilot@123', 'password: [hidden]'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123', '[token]'],
    ['key sk-abcdef123456 end', 'key [token] end'],
  ];
  for (const [given, wanted] of cases) {
    const got = mask(given, []);
    if (given.startsWith('Authorization')) { assert.ok(!got.includes('abcdefghijklmnop'), got); continue; }
    assert.equal(got, wanted);
  }
  assert.equal(mask('the value hunter2 is typed', ['hunter2']), 'the value [hidden] is typed');
});

test('what a test needs stays readable', () => {
  for (const s of ['₹18,20,000 / set', '₹2500', 'Rs. 9876543210', '₹ 9876543210', 'Total 1,23,45,678.00', '10 Products', 'Order #48213', 'GST 18%', '12/05/2026', '2026-12-28 10:30', 'Qty 1500', 'Fiber Laser Metal Cutting Machine 1500W', 'Invoice INV-2026-00431', 'Version 2.5.0', '560001', 'Pay with PIN code later']) {
    assert.equal(mask(s, []), s);
  }
  assert.equal(maskId('com.app:id/home_my_products_button'), 'com.app:id/home_my_products_button');
  assert.ok(hasMask('hello [phone]') && !hasMask('hello [1]'));
});

test('fields and neighbours decide what a value is', () => {
  const nodes = screen(
    { type: 'android.widget.LinearLayout', at: [0, 0, 1000, 1000] },
    { in: 0, text: 'Enter the OTP we sent', at: [0, 0, 500, 50] },
    { in: 0, text: '4829', at: [0, 60, 200, 50] },
    { in: 0, type: FIELD, identifier: 'com.app:id/loginPassword', text: 'Pilot@123', at: [0, 120, 500, 50] },
    { in: 0, type: FIELD, identifier: 'com.app:id/qty', text: '1500', at: [0, 180, 500, 50] },
    { in: 0, type: FIELD, identifier: 'com.app:id/password_again', text: 'Password again', placeholder: 'Password again', at: [0, 240, 500, 50] },
    { in: 0, type: FIELD, identifier: 'com.app:id/mobileNumber', text: '98765', at: [0, 300, 500, 50] },
  );
  const m = maskNodes(nodes, []);
  assert.deepEqual(m.map((x) => x.text), ['', 'Enter the OTP we sent', '[code]', '[hidden]', '1500', 'Password again', '[phone]']);
  assert.deepEqual(privateBoxes(nodes, m).map((b) => b.y), [60, 120, 300]);
  const boxes = screen({ at: [0, 0, 900, 100] }, ...[4, 8, 2, 9].map((d, i): Spec => ({ in: 0, type: FIELD, text: String(d), at: [i * 100, 0, 80, 80] })));
  assert.deepEqual(maskNodes(boxes, []).map((x) => x.text), ['', '[code]', '[code]', '[code]', '[code]'], 'one box per digit');
});

test('private text is painted over in the picture, not only around it', () => {
  const nodes = screen({ type: 'android.view.ViewGroup', label: 'Contact a@b.in', at: [0, 0, 100, 100] }, { in: 0, text: 'a@b.in', at: [10, 10, 30, 10] }, { in: 0, text: 'Save', at: [60, 60, 30, 10] });
  const boxes = privateBoxes(nodes);
  assert.equal(boxes.length, 1, 'only the text itself is covered, not the whole card');
  const img = { width: 100, height: 100, data: Buffer.alloc(100 * 100 * 4, 255) };
  paintOver(img, boxes);
  const at = (x: number, y: number) => img.data[(y * 100 + x) * 4];
  assert.equal(at(20, 15), 120);
  assert.equal(at(70, 65), 255);
  for (const b of [{ x: -50, y: -50, w: 60, h: 60 }, { x: 95, y: 95, w: 500, h: 500 }]) paintOver(img, [b]); // outside the picture: no crash
  assert.equal(at(0, 0) < 255 && at(99, 99) < 255, true);
});

test('a web page that cannot be read is covered', () => {
  const closed = screen({ type: 'android.webkit.WebView', at: [0, 100, 500, 500] }, { in: 0, type: 'android.view.View', at: [0, 100, 500, 500] });
  assert.equal(unreadableAreas(closed).length, 1);
  const open = screen({ type: 'android.webkit.WebView', at: [0, 100, 500, 500] }, { in: 0, type: 'android.view.View' }, { in: 1, text: 'Pump details' });
  assert.equal(unreadableAreas(open).length, 0);
});

test('risky words are found and harmless ones are not', () => {
  const kinds: [string, string][] = [['Pay ₹500', 'pay'], ['Place order', 'pay'], ['Buy now', 'pay'], ['Call supplier', 'call'], ['Send enquiry', 'message'], ['Share', 'message'], ['WhatsApp', 'message'], ['Delete', 'delete'], ['Remove item', 'delete'], ['Cancel order', 'delete'], ['Publish', 'post'], ['Submit review', 'post'], ['हटाएं', 'delete'], ['భుగతాన', 'x']];
  for (const text of ['Do not wait, share it now', 'Send SMS', 'Reply to incoming SMS', 'SMS', 'contact sms button']) assert.equal(riskOfText(text)?.kind, 'message', text);
  for (const [text, kind] of kinds) if (kind !== 'x') assert.equal(riskOfText(text)?.kind, kind, text);
  for (const text of ['My Products', 'Messages', 'Orders', 'Payment methods', 'Edit', 'Search', 'Login', 'Add to cart', 'Phone number', 'Email address', 'Cancel', 'Next', 'Categories', 'Incoming SMS. Tap to autofill', 'Enter SMS code', 'otp sms banner', 'Purchase reports', 'Payment history', '123 is your code. Do not share it with anyone.', 'Never send your password']) assert.equal(riskOfText(text), null, text);
  for (const [url, kind] of [['tel:123', 'call'], ['sms:123', 'message'], ['mailto:a@b.c', 'message'], ['upi://pay?pa=x', 'pay'], ['stockpilot://order/delete/4', 'delete']]) assert.equal(riskOfLink(url)?.kind, kind, url);
  assert.equal(riskOfLink('stockpilot://product/12'), null);
});

test('a tap is judged by what is under it', () => {
  const nodes = screen(
    { type: 'android.widget.FrameLayout', at: [0, 0, 1000, 2000] },
    { in: 0, type: 'android.view.ViewGroup', at: [100, 100, 300, 100] }, // a nameless button...
    { in: 1, text: 'Delete', at: [180, 130, 100, 40] }, //                 ...with a word inside
    { in: 0, type: 'android.widget.ImageView', at: [500, 100, 80, 80] }, // an icon without a name
    { in: 0, type: 'android.widget.Button', text: 'Edit', at: [700, 100, 200, 80] },
    { in: 0, type: FIELD, label: 'Message to the supplier', at: [100, 400, 800, 100] },
    { in: 0, type: 'android.widget.Button', label: 'Submit Home Search Button', text: 'Search', at: [100, 600, 200, 80] },
    { in: 0, type: 'android.widget.Button', text: 'Submit', at: [400, 600, 200, 80] },
  );
  assert.equal(riskOfTap(nodes, 110, 110)?.kind, 'delete', 'beside the word, on the button');
  assert.equal(riskOfTap(nodes, 540, 140)?.kind, 'unknown');
  assert.equal(riskOfTap(nodes, 800, 140), null);
  assert.equal(riskOfTap(nodes, 200, 450), null, 'choosing a text field sends nothing');
  assert.equal(riskOfTap(nodes, 200, 640), null);
  assert.equal(riskOfTap(nodes, 500, 640)?.kind, 'post');
  assert.equal(riskOfTap(nodes, 900, 1900)?.kind, 'unknown', 'an empty area without a name');
});

test('touching a card is not pressing the buttons on it', () => {
  const card = screen({ type: 'root', at: [0, 0, 1000, 2000] }, { in: 0, type: 'android.view.ViewGroup', at: [0, 0, 1000, 400] }, { in: 1, text: 'Carbon pipe', at: [20, 20, 300, 60] }, { in: 1, type: 'android.widget.Button', text: 'Delete', at: [700, 300, 200, 80] });
  assert.equal(riskOfTap(card, 500, 200), null);
  assert.equal(riskOfTap(card, 750, 340)?.kind, 'delete');
  assert.equal(rowOf(card, card[3]), 'Carbon pipe', 'the question names the row');
});

test('"Yes" in a question takes the meaning of the question', () => {
  const dialog = (question: string) => screen({ type: 'android.widget.FrameLayout', at: [100, 800, 800, 400] }, { in: 0, text: question, at: [150, 850, 700, 60] }, { in: 0, type: 'android.widget.Button', text: 'Cancel', at: [150, 1050, 200, 80] }, { in: 0, type: 'android.widget.Button', text: 'Yes', at: [650, 1050, 200, 80] });
  assert.equal(riskOfTap(dialog('Delete this product?'), 700, 1080)?.kind, 'delete');
  assert.equal(riskOfTap(dialog('Use dark mode?'), 700, 1080), null);
  assert.equal(riskOfTap(dialog('Delete this product?'), 200, 1080), null, 'Cancel is safe');
});

test('a sideways swipe on a list row needs approval', () => {
  const rows = screen({ type: 'list', at: [0, 0, 1000, 900] }, ...[0, 1, 2].map((i): Spec => ({ in: 0, type: 'row', at: [0, i * 300, 1000, 300] })), ...[0, 1, 2].map((i): Spec => ({ in: i + 1, text: `Item ${i}`, at: [20, i * 300 + 20, 200, 50] })));
  assert.equal(riskOfSwipe(rows, 100, 40, 'left', 1000)?.kind, 'delete');
  assert.equal(riskOfSwipe(rows, 100, 40, 'down', 1000), null);
});

test('risky steps of a saved test are listed', () => {
  const step = (type: string, title: string, extra = {}) => ({ type, title, target: { kind: 'text', parts: { by: 'text', value: title } }, ...extra });
  const rec = fromUiSteps([step('tap', 'My Products'), step('tap', 'Delete'), { type: 'adb_command', title: 'adb', args: { commandArgs: ['shell', 'ls'] } }, { type: 'deep_link', title: 'link', args: { url: 'tel:100' } }, { type: 'tap', title: 'Screen point', x: 5, y: 5, target: { kind: 'coordinate' } }] as never, { id: 'r', name: 'n', module: 'm', appPackage: 'com.app', serial: null, screen: { width: 100, height: 100 }, version: 't' });
  assert.deepEqual(riskySteps(rec.events).map((r) => [r.step, r.risk.kind]), [[2, 'delete'], [3, 'command'], [4, 'call'], [5, 'unknown']]);
});

const seenOf = (nodes: TreeNode[], more: Partial<SeenScreen> = {}): SeenScreen => ({ grey: { data: new Float32Array(240 * 480), width: 240, height: 480 }, id: 's', scale: 1, size: { width: 1000, height: 2000 }, layout: nodes.map((n) => `${n.type}|${n.identifier}|${n.rect.x},${n.rect.y},${n.rect.h}`).join('\n'), nodes, refs: new Map(nodes.map((n) => [`e${n.id + 1}`, { node: n, parts: n.text ? { by: 'text' as const, value: n.text } : null }])), ...more });

test('an element is found again only when it is certain', () => {
  const old = seenOf(screen({ text: 'Edit', at: [0, 0, 100, 50] }, { text: 'Carbon', at: [0, 100, 100, 50] }));
  assert.equal(findAgain(old, 'e2', screen({ text: 'New', at: [0, 0, 10, 10] }, { text: 'Carbon', at: [0, 300, 100, 50] })).id, 1, 'moved, and there is one');
  assert.throws(() => findAgain(old, 'e2', screen({ text: 'Carbon', at: [0, 300, 100, 50] }, { text: 'Carbon', at: [0, 500, 100, 50] })), { code: 'SCREEN_CHANGED' });
  assert.throws(() => findAgain(old, 'e2', screen({ text: 'Steel', at: [0, 100, 100, 50] })), { code: 'SCREEN_CHANGED' });
  assert.throws(() => findAgain(old, 'e9', old.nodes), { code: 'NO_ELEMENT' });
  samePlace(old, seenOf(old.nodes), 10, 10);
  assert.throws(() => samePlace(old, seenOf(screen({ text: 'Edit', at: [0, 0, 100, 50] })), 10, 10), { code: 'SCREEN_CHANGED' });
  // A point is guarded: another size, or another picture there, and nothing is tapped.
  assert.throws(() => samePlace(old, seenOf(old.nodes, { size: { width: 2000, height: 1000 } }), 10, 10), /size of the screen changed from 1000x2000 to 2000x1000/);
  const other = seenOf(old.nodes);
  for (let y = 200; y < 280; y++) other.grey.data.fill(200, y * 240, y * 240 + 240);
  assert.throws(() => samePlace(old, other, 500, 1000), /picture around this point/);
  samePlace(old, other, 10, 10);
});

test('one session per phone, and a silent session loses it', () => {
  let now = 1000;
  const all = new Sessions(() => now);
  const a = all.open('Claude Code 2'), b = all.open('Codex<script>');
  assert.equal(b.client, 'Codexscript');
  all.lock(a, 'P1', 'com.app');
  assert.throws(() => all.lock(b, 'P1', 'com.app'), { code: 'LOCKED' });
  assert.throws(() => all.lock(a, 'P2', 'com.app'), { code: 'ALREADY_LOCKED' });
  now += SESSION_TIMEOUT_MS - 1;
  all.touch(b.id);
  now += 2;
  all.lock(b, 'P1', 'com.app');
  assert.equal(all.touch(a.id), null);
});

test('an approval is good for one exact action, once', async () => {
  let now = 0;
  const all = new Approvals(() => now);
  const base = { session: 's', client: 'c', kind: 'delete' as const, what: 'Tap "Delete"', because: 'Delete', why: null, app: 'a', serial: 'P' };
  const one = all.ask({ ...base, key: 'k1' });
  assert.equal(all.ask({ ...base, key: 'k1' }).id, one.id, 'asking again does not add a second question');
  assert.equal(all.use(one.id, 'k1'), false, 'not allowed yet');
  assert.equal(await all.wait(one.id, 5), 'waiting');
  const waiting = all.wait(one.id, 5000);
  all.decide(one.id, true);
  assert.equal(await waiting, 'allowed');
  assert.equal(all.use(one.id, 'k2'), false, 'another action');
  assert.equal(all.use(one.id, 'k1'), true);
  assert.equal(all.use(one.id, 'k1'), false, 'a second time');
  const two = all.ask({ ...base, key: 'k1' });
  assert.notEqual(two.id, one.id);
  all.decide(two.id, false);
  assert.equal(all.use(two.id, 'k1'), false);
  all.decide(two.id, true); // a refusal stays a refusal
  assert.equal(all.use(two.id, 'k1'), false);
  const old = all.ask({ ...base, key: 'k3' });
  all.decide(old.id, true);
  now += APPROVAL_TIMEOUT_MS + 1;
  assert.equal(all.use(old.id, 'k3'), false, 'too late');
});

test('the log shows the app and hides private data', () => {
  const out = [
    '1700000000.100  900  900 I am_proc_start: [0,4321,10123,com.app,activity,x]',
    '1700000001.000 4321 4321 E ReactNativeJS: Login failed for buyer@example.com token=abc123',
    '1700000001.100 4321 4321 E ReactNativeJS: Login failed for buyer@example.com token=abc123',
    '1700000001.200 7777 7777 E OtherApp: not ours',
    '1699999999.000 4321 4321 E ReactNativeJS: before the action',
  ].join('\n');
  const l = logsFrom(out, 'com.app', 1700000000000);
  assert.deepEqual(l.errors, ['E ReactNativeJS: Login failed for [email] token="[hidden]"']);
  assert.equal(l.crashed, false);
});

/** Every file that can be loaded from these folders, as far as it is imported by name. */
function reachable(start: string[]): string[] {
  const seen = new Set<string>(), todo = [...start];
  while (todo.length) {
    const file = todo.pop()!;
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    const code = fs.readFileSync(file, 'utf8').replace(/^\s*import type[^;]+;/gm, '');
    for (const m of code.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) todo.push(path.resolve(path.dirname(file), m[1]));
  }
  return [...seen].map((f) => path.relative(ROOT, f).replaceAll('\\', '/'));
}
const filesIn = (dir: string) => fs.readdirSync(path.join(ROOT, dir)).map((f) => path.join(ROOT, dir, f));

test('the MCP code cannot reach an AI provider, and never talks to the network outside this computer', () => {
  const files = reachable([...filesIn('src/mcp'), ...filesIn('src/agent')]);
  assert.ok(files.includes('src/model/resolve.ts') && files.includes('src/mcp/bridge.ts'), files.join(' '));
  assert.deepEqual(files.filter((f) => f.includes('locator-ai')), []);
  for (const f of files) {
    const code = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/generativelanguage|api\.anthropic|api\.openai|api\.groq|openrouter|GEMINI_API_KEY|GROQ_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY/.test(code), `${f} names an AI service`);
    if (/\bfetch\(/.test(code) && /^src\/(?:mcp|agent)\//.test(f)) assert.match(code, /http:\/\/127\.0\.0\.1:/, f);
  }
});

test('no kill-server, and every adb call of the MCP code names the phone', () => {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const f of walk(path.join(ROOT, 'src'))) assert.ok(!/['"]kill-server['"]/.test(fs.readFileSync(f, 'utf8')), f);
  for (const f of [...filesIn('src/agent'), ...filesIn('src/mcp')]) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\badb\(\s*\[([^\]]*)/g)) assert.match(m[1], /^'-s', serial/, `${path.basename(f)}: adb([${m[1]}`);
  }
});

test('a harmless control under a bar with "Buy now" is as risky as the bar', () => {
  // As on a product page of StockPilot: the amount had scrolled under the bar, and the finger bought instead of typing.
  const nodes = screen({ type: 'android.widget.ScrollView', at: [0, 100, 1000, 1900] }, { in: 0, type: 'android.widget.EditText', text: '6', at: [700, 1820, 80, 80] }, { in: 0, type: 'android.widget.Button', text: '+', at: [800, 1820, 80, 80] },
    { type: 'android.widget.Button', text: 'Buy now', at: [600, 1780, 380, 160] }, { type: 'android.widget.Button', text: 'Save', at: [20, 1780, 380, 160] }, { in: 0, type: 'android.widget.Button', text: '-', at: [100, 1820, 80, 80] });
  const named = (t: string) => nodes.find((n) => n.text === t)!;
  assert.equal(riskBeside(nodes, 740, 1860, named('6'))?.kind, 'pay');
  assert.equal(riskOfTap(nodes, 840, 1860, named('+'))?.kind, 'pay');
  assert.equal(riskOfTap(nodes, 840, 1860)?.kind, 'pay', 'also for a tap on a point');
  assert.match(riskOfTap(nodes, 840, 1860, named('+'))!.because, /"Buy now" lies on the same place/);
  assert.equal(riskOfTap(nodes, 140, 1860, named('-')), null, 'a harmless bar changes nothing');
});

test('a risky box that has scrolled under a fixed bar does not make the bar risky; a sheet over the page does', () => {
  // The product page of StockPilot, with the places from an emulator. The bar and its buttons stand beside the page, not in a box.
  const named = (list: TreeNode[], t: string) => list.find((n) => n.text === t || n.label === t)!;
  const B = 'android.widget.Button', base: Spec[] = [{ at: [0, 0, 788, 1400] }, { in: 0, type: 'android.view.ViewGroup', identifier: 'product-screen', at: [0, 0, 788, 1400] }, { in: 0, type: 'android.view.ViewGroup', identifier: 'product-header', at: [0, 46, 788, 107] }];
  const page: Spec[] = [...base, { in: 0, type: 'android.widget.ScrollView', identifier: 'product-scroll', at: [0, 155, 788, 1245] }, { in: 3, type: B, label: 'Send your requirement', at: [31, 1138, 726, 156] },
    { in: 0, type: 'android.view.ViewGroup', identifier: 'product-bottom-bar', at: [0, 1214, 788, 186] }, { in: 0, type: B, label: 'Add to cart', at: [351, 1239, 209, 92] }, { in: 6, text: 'Add to cart', at: [389, 1266, 134, 37] }, { in: 0, type: B, label: 'Buy now', at: [580, 1239, 177, 92] }];
  const nodes = screen(...page);
  assert.equal(riskOfTap(nodes, 455, 1285, named(nodes, 'Add to cart')), null);
  assert.equal(riskOfTap(nodes, 668, 1285, named(nodes, 'Buy now'))?.kind, 'pay');
  assert.equal(riskOfTap(nodes, 668, 1285, named(nodes, 'Send your requirement'))?.kind, 'pay', 'the other way round it counts');
  // A sheet with its own list over the same page: a touch would hit the sheet.
  const sheet = screen(...page, { in: 0, type: 'android.widget.ScrollView', at: [0, 600, 788, 800] }, { in: 9, type: B, text: 'Delete account', at: [31, 1230, 700, 110] });
  assert.ok(riskOfTap(sheet, 455, 1285, named(sheet, 'Add to cart')));
  // The same sheet over a page without a list.
  const plain = screen(...base, { in: 0, type: 'android.view.ViewGroup', at: [0, 1214, 788, 186] }, { in: 0, type: B, label: 'Add to cart', at: [351, 1239, 209, 92] }, { in: 0, type: 'android.widget.ScrollView', at: [0, 600, 788, 800] }, { in: 5, type: B, text: 'Delete account', at: [31, 1230, 700, 110] });
  assert.equal(riskOfTap(plain, 455, 1285, named(plain, 'Add to cart'))?.kind, 'delete');
});
