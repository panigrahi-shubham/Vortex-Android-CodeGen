// The tools that judge a screen: check_screen, compare_screens and set_condition. They look and measure; the connected
// AI and the person decide what it means.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Adb } from '../devices/device-manager.ts';
import { slug } from '../model/recording.ts';
import { atomicWrite } from '../project/project.ts';
import type { TreeNode } from '../tree.js';
import { decodePng, encodePng, resize, type Image } from '../visual/png.ts';
import { compare, itemsOf, itemsOfPage, type SavedScreen } from './compare.ts';
import { CONDITIONS, type Condition, type Conditions } from './conditions.ts';
import { checkScreen, keyboardFrom, outline, type Expected } from './layout-check.ts';
import { mask, maskId } from './privacy.ts';
import { toPicture, type Look, type Phone } from './screen.ts';
import { AgentError, type Session } from './sessions.ts';

type Body = Record<string, unknown>;
interface Page { view: { url: string; title: string }; dom: Parameters<typeof itemsOfPage>[0] }

export interface EvidenceDeps {
  mock: boolean;
  dir: string;
  adb: Adb;
  conditions: Conditions;
  locked(s: Session): { serial: string; app: string };
  notRecording(serial: string): void;
  withPhone<T>(serial: string, label: string, job: (phone: Phone) => Promise<T>): Promise<T>;
  /** A look with the unmasked picture kept for the pixel checks. */
  take(phone: Phone, app: string): Promise<Look>;
  shown(l: Look, picture: boolean): Body;
  page(serial: string, l: Look): Promise<Page | null>;
  /** Runs a fixed, read-only script in the page of the WebView. */
  webScript(serial: string, l: Look, script: string): Promise<unknown>;
  transport(serial: string): Promise<{ network: boolean; emulator: boolean }>;
  phoneUsed(serial: string): void;
}

/** Images of the page that did not load. Runs inside the WebView, reads only. */
const BROKEN_IMAGES = `(() => Array.from(document.images).filter((i) => i.complete && !i.naturalWidth && (i.currentSrc || i.getAttribute('src')) && i.getBoundingClientRect().width > 0).slice(0, 30).map((i) => ({ alt: (i.alt || '').slice(0, 100), file: (i.currentSrc || i.getAttribute('src') || '').split(/[?#]/)[0].split('/').pop().slice(0, 100) })))()`;
const PRACTICE = 'The practice screens are simple drawings, so Vortex finds faults in them that a real app does not have.';

export function createEvidence(d: EvidenceDeps) {
  const mine = (l: Look) => {
    if (l.otherApp) throw new AgentError('OTHER_APP', `Another app (${l.otherApp}) is in front. Open the app under test first.`);
    return l;
  };
  const nameOf = (l: Look) => (n: TreeNode) => {
    const m = l.masked[n.id], inner = (x: TreeNode): string => l.masked[x.id].text || x.childIds.map((id) => inner(l.nodes[id])).find(Boolean) || '';
    return (m.text || m.label || m.placeholder || inner(n) || maskId(n.identifier.split('/').pop() ?? '') || n.type.split('.').pop() || 'control').slice(0, 80);
  };
  const unreadable = (l: Look) => l.nodes.some((n) => /WebView$/i.test(n.type) && n.rect.h > 0.3 * l.full.height && !hasText(l.nodes, n));
  const hasText = (nodes: TreeNode[], n: TreeNode): boolean => n.childIds.some((id) => !!(nodes[id].text || nodes[id].label) || hasText(nodes, nodes[id]));

  async function keyboard(serial: string, size: { width: number; height: number }) {
    const [a, b] = await Promise.all([d.adb(['-s', serial, 'shell', 'dumpsys', 'input_method']), d.adb(['-s', serial, 'shell', 'dumpsys', 'window', 'InputMethod'])]).catch(() => ['', '']);
    return keyboardFrom(a, b, size);
  }

  async function check(s: Session, body: Body) {
    const { serial, app } = d.locked(s);
    d.notRecording(serial);
    const expected = (Array.isArray(body.expected) ? body.expected : []).map((e: Body, i): Expected => {
      if (!e || !['id', 'label', 'text'].includes(String(e.by)) || typeof e.value !== 'string' || !e.value) throw new AgentError('BAD_INPUT', `expected[${i}] needs by (id, label or text) and value.`, 400);
      return { by: e.by as Expected['by'], value: e.value };
    });
    return d.withPhone(serial, 'Checking the screen', async (phone) => {
      const l = mine(await d.take(phone, app));
      s.screen = l.seen;
      const kb = await keyboard(serial, l.full);
      const found = checkScreen({ nodes: l.nodes, img: l.full, keyboard: kb === 'unknown' ? null : kb, expected, name: nameOf(l) });
      const ref = (n: TreeNode) => (l.seen.refs.has(`e${n.id + 1}`) ? `e${n.id + 1}` : null);
      const problems: Body[] = found.map((p) => ({ problem: p.kind, sure: p.sure, what: p.what, ...(p.nodes.length ? { elements: p.nodes.map(ref).filter(Boolean) } : {}) }));
      const web = l.nodes.some((n) => /WebView$/i.test(n.type));
      if (web) {
        const broken = await d.webScript(serial, l, BROKEN_IMAGES).catch(() => null);
        if (Array.isArray(broken)) for (const b of broken as { alt?: string; file?: string }[]) problems.push({ problem: 'broken_image', sure: 'yes', what: `The image "${mask(String(b.alt || b.file || 'without a name'))}" in the web page did not load.` });
      }
      const notes = [
        unreadable(l) ? 'A web page in the app gives no readable elements (usual in a release build). It was not checked. Look at the picture.' : '',
        kb === 'unknown' ? 'Vortex could not tell where the keyboard is, so it did not check what is under it.' : '',
        expected.length ? '' : 'Give "expected" to find missing elements: Vortex cannot know what should be here.',
        d.mock ? PRACTICE : '',
        'These are rules about places and pixels, not about right and wrong content. "maybe" needs a look at the picture.',
      ].filter(Boolean);
      const pic = l.safe && !body.no_picture ? { ...l.safe, data: Uint8Array.from(l.safe.data) } : null;
      if (pic) outline(pic, found.flatMap((p) => (p.box ? [p.box] : [])));
      return { screen_id: l.seen.id, activity: l.activity && maskId(l.activity), keyboard: kb === 'unknown' ? 'unknown' : kb ? 'open' : 'closed', problems, problem_count: problems.length, picture: pic && toPicture(pic), checked: ['overlap', 'cut_off', 'misaligned', 'broken_image', 'under_keyboard', ...(expected.length ? ['missing'] : [])], note: notes.join(' ') };
    });
  }

  // ---- compare
  const screensDir = (app: string) => path.join(d.dir, 'screens', app.replace(/[^\w.]/g, '_'));
  const savedNames = (app: string) => { try { return fs.readdirSync(screensDir(app)).filter((f) => f.endsWith('.json')).map((f) => (JSON.parse(fs.readFileSync(path.join(screensDir(app), f), 'utf8')) as SavedScreen).name); } catch { return []; } };

  async function snapshot(phone: Phone, serial: string, app: string, name: string): Promise<{ saved: SavedScreen; look: Look; img: Image | null }> {
    const l = mine(await d.take(phone, app));
    const version = d.mock ? null : /versionName=(\S+)/.exec(await d.adb(['-s', serial, 'shell', 'dumpsys', 'package', app]).catch(() => ''))?.[1] ?? null;
    const web = l.nodes.find((n) => /WebView$/i.test(n.type) && n.rect.h > 0.3 * l.full.height);
    let items = itemsOf(l.nodes, l.masked, l.full), from: SavedScreen['from'] = 'controls', readable = !unreadable(l);
    if (web && !readable) {
      const page = await d.page(serial, l).catch(() => null);
      if (page) {
        const { width, height } = l.full;
        items = [...items, ...itemsOfPage(page.dom, { x: web.rect.x / width, y: web.rect.y / height, w: web.rect.w / width, h: web.rect.h / height }, mask)];
        from = 'web page'; readable = true;
      }
    }
    const scale = 720 / l.full.width;
    const img = l.safe && (scale < 1 ? resize(l.safe, 720, Math.round(l.safe.height * scale)) : l.safe);
    return { look: l, img, saved: { name, app, version, activity: l.activity && maskId(l.activity), at: new Date().toISOString(), phone: serial, from, readable, items } };
  }

  async function compareScreens(s: Session, body: Body) {
    const { serial, app } = d.locked(s);
    const save = typeof body.save_as === 'string' ? body.save_as.trim() : '', wanted = typeof body.with === 'string' ? body.with.trim() : '';
    if (!save === !wanted || (save || wanted).length > 80) throw new AgentError('BAD_INPUT', 'Give either save_as (keep the screen that is open now) or with (compare the open screen with a kept one).', 400);
    d.notRecording(serial);
    const other = typeof body.with_app === 'string' && body.with_app ? body.with_app : app;
    const file = (a: string, n: string) => path.join(screensDir(a), `${slug(n, 'screen').slice(0, 40)}-${createHash('sha1').update(n).digest('hex').slice(0, 6)}`);
    if (wanted && !fs.existsSync(`${file(other, wanted)}.json`)) throw new AgentError('NO_SCREEN', `No screen is kept under the name "${wanted}". ${savedNames(other).length ? `Kept: ${savedNames(other).join(', ')}.` : 'Open the first version and call this with save_as.'}`, 404);
    return d.withPhone(serial, 'Comparing screens', async (phone) => {
      const now = await snapshot(phone, serial, app, save || 'now');
      s.screen = now.look.seen;
      if (save) {
        if (!now.img) throw new AgentError('NO_PICTURE', 'Vortex could not take a picture of this screen.');
        atomicWrite(`${file(app, save)}.json`, JSON.stringify(now.saved, null, 1));
        atomicWrite(`${file(app, save)}.png`, encodePng(now.img));
        return { kept: save, app_version: now.saved.version, items: now.saved.items.length, readable: now.saved.readable, note: 'Now open the other version of this screen and call compare_screens with "with". For an old and a new build: ask the person to install the other build in between. Private data is hidden in what is kept.' };
      }
      const saved = JSON.parse(fs.readFileSync(`${file(other, wanted)}.json`, 'utf8')) as SavedScreen, old = decodePng(fs.readFileSync(`${file(other, wanted)}.png`));
      const r = compare({ screen: saved, img: old }, { screen: now.saved, img: now.img });
      const label = (x: SavedScreen) => ({ name: x.name, app_version: x.version, taken: x.at.slice(0, 16).replace('T', ' '), read_from: x.from });
      return {
        compared: [label(saved), label(now.saved)], differences: r.differences, difference_count: r.differences.length, same_items: r.same,
        side_by_side: now.img && { picture: toPicture(beside(old, now.img)) },
        ...(r.not_compared.length ? { not_compared: r.not_compared } : {}),
        note: `Left: "${saved.name}". Right: now. A difference is not always a fault: the story, the business rules or the person say what is right.${saved.phone !== serial ? ' The two pictures come from different phones.' : ''}${saved.activity === now.saved.activity ? '' : ' The two pictures come from different activities: check that this is the same screen.'}`,
      };
    });
  }

  // ---- conditions
  async function setCondition(s: Session, body: Body) {
    const { serial, app } = d.locked(s);
    d.notRecording(serial);
    const name = String(body.condition);
    if (name !== 'normal' && !CONDITIONS.includes(name as Condition)) throw new AgentError('BAD_INPUT', `condition must be normal, ${CONDITIONS.join(', ')}.`, 400);
    return d.withPhone(serial, name === 'normal' ? 'Bringing the phone back to normal' : `Setting the condition ${name.replace('_', ' ')}`, async (phone) => {
      let effect: string;
      d.phoneUsed(serial);
      if (name === 'normal') {
        const r = await d.conditions.restore(serial);
        effect = r.restored.length ? `Ended: ${r.restored.join(', ')}. The phone is as it was.` : 'There was nothing to end.';
        if (r.failed.length) return { condition: 'normal', still_active: d.conditions.active(serial), failed: r.failed.map((f) => `${f.condition}: ${f.why}`), needs_person: r.needsPerson, note: 'Vortex keeps trying to bring the phone back.' };
      } else {
        const { network, emulator } = await d.transport(serial);
        effect = await d.conditions.set(serial, name as Condition, { app, network, emulator, personCanUnlock: body.person_can_unlock === true, ...(body.font_scale !== undefined ? { fontScale: Number(body.font_scale) } : {}) });
      }
      const active = d.conditions.active(serial), away = active.some((c) => ['background', 'app_closed', 'locked'].includes(c));
      const base = { condition: name, effect, active, note: `${d.mock ? 'The practice phone does not change its screen. ' : ''}${active.length ? 'Vortex ends all conditions when you call this with "normal", release the phone or stop.' : ''}`.trim() || null };
      s.screen = null;
      if (away) return base;
      await new Promise((r) => setTimeout(r, d.mock ? 50 : 1200));
      const l = await d.take(phone, app);
      s.screen = l.seen;
      return { ...base, after: d.shown(l, body.picture !== false) };
    });
  }

  return { check, compareScreens, setCondition, savedNames, keyboard };
}

/** Two pictures next to each other, as high as the higher one. */
function beside(a: Image, b: Image): Image {
  const gap = 16, h = Math.max(a.height, b.height), w = a.width + gap + b.width, data = new Uint8Array(w * h * 4).fill(255);
  for (const [img, x] of [[a, 0], [b, a.width + gap]] as const) for (let y = 0; y < img.height; y++) data.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), (y * w + x) * 4);
  return { width: w, height: h, data };
}
