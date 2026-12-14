import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { makeContext, annotate } from '../../src/locators.js';
import { decodePng } from '../../src/visual/png.ts';
import { screenChange, screenSignature, signatureChange } from '../../src/visual/match.ts';

let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

function randomTree(n: number) {
  const words = ['Add', 'add to cart', 'Cart', 'Item 1', 'Item 12', 'ok', 'OK', 'é ü', 'a', 'ab', '₹10.00', ''];
  const nodes: any[] = [];
  for (let i = 0; i < n; i++) {
    const parentId = i === 0 ? null : Math.floor(rnd() * i);
    nodes.push({ id: i, parentId, depth: 0, childIds: [], ref: '', type: 'android.view.View',
      text: rnd() < 0.6 ? words[Math.floor(rnd() * words.length)] : '',
      label: rnd() < 0.4 ? words[Math.floor(rnd() * words.length)] : '',
      identifier: rnd() < 0.5 ? 'com.app:id/' + ['row', 'title', 'btn'][Math.floor(rnd() * 3)] : '', placeholder: '',
      rect: { x: 0, y: i, w: 50, h: 20 }, selected: false, checked: null, enabled: true });
    if (parentId !== null) nodes[parentId].childIds.push(i);
  }
  return nodes;
}

test('substring index returns exactly what a full scan returns, in node order', () => {
  const nodes = randomTree(400);
  const ctx = makeContext(nodes, 'com.app');
  const naive = (k: string) => {
    const q = k.trim().toLowerCase();
    return q ? nodes.filter((n) => n.text.trim().toLowerCase().includes(q) || n.label.trim().toLowerCase().includes(q)).map((n) => n.id) : [];
  };
  for (const q of ['add', 'Add to', 'item 1', 'ITEM 12', 'ok', 'é', 'ü', 'a', 'ab', 'abc', 'cart', '₹10', 'zzz', '', '  ', 'item 123456']) {
    assert.deepEqual(ctx.matches(q), naive(q), `query "${q}"`);
  }
});

// A RecyclerView-like screen: one root, many repeated rows with a title, a price and an icon.
function listScreen(rows: number) {
  const nodes: any[] = [];
  const add = (parentId: number | null, type: string, identifier: string, text: string, label: string) => {
    const id = nodes.length;
    nodes.push({ id, parentId, depth: 0, childIds: [], ref: '', type, text, label, identifier, placeholder: '',
      rect: { x: 0, y: id * 10, w: 1000, h: 90 }, selected: false, checked: null, enabled: true });
    if (parentId !== null) nodes[parentId].childIds.push(id);
    return id;
  };
  const root = add(null, 'android.view.ViewGroup', 'com.app:id/root', '', '');
  const name = (r: number) => { let o = ''; do { o = String.fromCharCode(97 + (r % 26)) + o; r = Math.floor(r / 26); } while (r); return o; };
  for (let r = 0; r < rows; r++) {
    const row = add(root, 'android.view.ViewGroup', 'com.app:id/row', '', '');
    add(row, 'android.widget.TextView', 'com.app:id/title', `Product ${name(r)} title`, '');
    add(row, 'android.widget.TextView', 'com.app:id/price', `Price ${name(r)} rupees`, '');
    add(row, 'android.widget.ImageView', 'com.app:id/icon', '', `Icon ${name(r)}`);
  }
  return nodes;
}

test('annotating a 6000-node list screen stays far from quadratic cost', () => {
  const nodes = listScreen(1500);
  const t = performance.now();
  annotate(nodes, 'com.app');
  const ms = performance.now() - t;
  assert.ok(ms < 1000, `annotate of ${nodes.length} nodes took ${ms.toFixed(0)} ms (was ~1500 ms before indexing, ~70 ms after)`);
  // rows are repeated, so a row title is located through its unique text, not by position
  assert.equal(nodes[2].target.expr, "screen.getByText('Product a title')");
});

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const chunk = (type: string, body: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, Buffer.from(type), body, Buffer.alloc(4)]); // CRC is not checked by the reader
};
const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

test('PNG decoder reverses all five scanline filters for RGB and RGBA', () => {
  for (const [color, ch] of [[2, 3], [6, 4]] as const) {
    const w = 23, h = 11, stride = w * ch;
    const img = Uint8Array.from({ length: h * stride }, () => Math.floor(rnd() * 256));
    const raw = Buffer.alloc(h * (stride + 1));
    for (let y = 0; y < h; y++) {
      const f = y % 5; // every filter, including the first row
      raw[y * (stride + 1)] = f;
      for (let x = 0; x < stride; x++) {
        const a = x >= ch ? img[y * stride + x - ch] : 0, b = y ? img[(y - 1) * stride + x] : 0, c = x >= ch && y ? img[(y - 1) * stride + x - ch] : 0;
        const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][f];
        raw[y * (stride + 1) + 1 + x] = (img[y * stride + x] - pred) & 255;
      }
    }
    const hdr = Buffer.alloc(13);
    hdr.writeUInt32BE(w, 0); hdr.writeUInt32BE(h, 4); hdr[8] = 8; hdr[9] = color;
    const png = Buffer.concat([SIG, chunk('IHDR', hdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    const out = decodePng(png);
    assert.equal(out.data.length, w * h * 4);
    for (let i = 0; i < w * h; i++) {
      for (let k = 0; k < 3; k++) assert.equal(out.data[i * 4 + k], img[i * ch + k], `colour type ${color}, pixel ${i}`);
      assert.equal(out.data[i * 4 + 3], ch === 4 ? img[i * 4 + 3] : 255);
    }
  }
});

test('comparing cached signatures gives the same answer as comparing images', () => {
  const mk = (fill: (i: number) => number) => ({ width: 64, height: 64, data: Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => (i % 4 === 3 ? 255 : fill(i >> 2))) });
  const a = mk(() => 10), b = mk((p) => (p % 64 < 32 ? 10 : 200));
  assert.equal(signatureChange(screenSignature(a), screenSignature(b)), screenChange(a, b));
  assert.equal(signatureChange(screenSignature(a), screenSignature(a)), 0);
});
