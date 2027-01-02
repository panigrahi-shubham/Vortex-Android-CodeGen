// The API behind the MCP server (src/mcp): what a connected AI may do with a phone, a recording and a test.
// It runs inside the one Vortex that owns the phone, so the person's window and the AI never fight over it.
// Vortex calls no AI from here. The connected AI asks; Vortex shows evidence, does one action at a time and runs tests.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { assertPackage } from '../device.js';
import { DeviceBusyError, type DeviceLeases } from '../devices/device-lease.ts';
import { defaultAdb, type Adb, type AdbDevice } from '../devices/device-manager.ts';
import type { MobilewrightRunner } from '../engines/mobilewright/runner.ts';
import { describeEvent, GenerationError } from '../model/output.ts';
import { fromUiSteps, type AssertionKind, type Recording, type RecordedEvent, type UiStep } from '../model/recording.ts';
import { atomicWrite, caseDir, listProject, readCaseRecording, readManifest, type CaseRef } from '../project/project.ts';
import { clockOffset } from '../reports/device-log.ts';
import { redact } from '../runtime/log-file.ts';
import type { TreeNode } from '../tree.js';
import type { RecorderContext } from '../vortex/index.ts';
import type { createWebviewInspector } from '../webview-inspector.ts';
import { createConditions, practiceAdb } from './conditions.ts';
import { onKeyboard } from './layout-check.ts';
import { createEvidence } from './evidence.ts';
import { flagsOf, lateJump, opened, strip, watch, type Watched } from './frames.ts';
import { candidates, resolve, SIDES, stepConfidence, type Finder, type Found } from './locators.ts';
import { readLogs } from './logs.ts';
import { hasMask, mask, maskId } from './privacy.ts';
import { riskBeside, riskOfSwipe, riskOfTap, riskySteps, rowOf, touched, type Risk } from './risk.ts';
import { changedAround, findAgain, look, samePlace, toPicture, type Look, type Phone } from './screen.ts';
import { AgentError, Approvals, Sessions, type Session } from './sessions.ts';
import { createMemory, plainId, screenName, screenSeen, TOPICS, type Bug, type Rule, type Topic } from './memory.ts';
import { suggest, testsOf } from './suggest.ts';
import { partsFrom, remember, stepsFrom } from './steps.ts';
import { RUNS, verify, type VerifyResult } from './verify.ts';

export const AGENT_API = 1;
/** Clients stop a tool after about a minute (Codex: 60 s), so a question to the person must return before that. */
const APPROVAL_WAIT_MS = 30_000;
const MAX_JOB_WAIT_MS = 45_000;
const SETTLE_MS = 5000;
/** An action is watched until the screen stands still: this long at most, and longer while the app says that it is loading. */
const WATCH_MS = 6000, LOADING_MS = 12_000, MAX_WATCH_MS = 20_000;
const CHECKS: AssertionKind[] = ['visible', 'hidden', 'enabled', 'disabled', 'text', 'contains', 'checked', 'unchecked', 'count'];
const SOURCES = ['story', 'business_rules', 'person', 'unconfirmed'] as const;

type Body = Record<string, unknown>;
type Json = (res: ServerResponse, code: number, obj: unknown) => void;

export interface AgentDeps {
  mock: boolean;
  stateDir: string;
  /** Address of the Vortex window. */
  url: string;
  leases: DeviceLeases;
  runner: MobilewrightRunner;
  recorder: RecorderContext;
  listDevices(): Promise<AdbDevice[]>;
  phone(serial: string): Promise<Phone>;
  webviews(serial: string): ReturnType<typeof createWebviewInspector>;
  /** Runs one fixed, read-only script in a page of the app (args: "eval", page, script). */
  readWebview(serial: string, args: string[]): Promise<unknown>;
  saveProject(body: Body, ctx: RecorderContext): { ref: CaseRef } & Body;
  startRun(body: Body, ctx: RecorderContext): Promise<{ id: string }>;
  /** Points the recorder window at this phone and app. */
  selectRecorder(serial: string, app: string): Promise<void>;
  /** The recorder's picture is old after the AI used the same phone. */
  phoneUsed(serial: string): void;
  /** The screen that the recorder may act on now; null when it must be read again. */
  recorderScreen(): string | null;
  openWindow(): void;
  log(...a: unknown[]): void;
  adb?: Adb;
}

interface StoredRecording {
  id: string; name: string; module: string; app: string; serial: string; createdAt: string;
  size: { width: number; height: number } | null;
  steps: UiStep[]; assets: unknown[]; scenarios?: Recording['scenarios']; launchValues?: Record<string, string>;
}

interface ActiveRecording { id: string; session: string; client: string; name: string; app: string; serial: string; status: 'recording' | 'stopping'; startedAt: string }

const text = (v: unknown, name: string, max = 200): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new AgentError('BAD_INPUT', `${name} must be a text of 1 to ${max} characters.`, 400);
  return v.trim();
};
const optional = (v: unknown, name: string, max = 200): string | null => (v === undefined || v === null || v === '' ? null : text(v, name, max));
const mayFail = <T>(job: () => T, fallback: T): T => { try { return job(); } catch { return fallback; } };

export function createAgent(d: AgentDeps) {
  const adb = d.adb ?? (d.mock ? practiceAdb() : defaultAdb);
  const dir = path.join(d.stateDir, 'agent');
  const sessions = new Sessions();
  const memory = createMemory(() => d.recorder.outDir());
  const approvals = new Approvals();
  /** Given to the Vortex page only. The AI tools have no way to answer a question that is meant for the person. */
  const windowToken = randomBytes(24).toString('hex');
  let recording: ActiveRecording | null = null;
  let delivered: (() => void)[] = [];
  let latest: string | null = null;
  let windowState = { at: 0, visible: false, steps: 0 };
  let openedAt = 0;
  /** Counts the actions of the AI, so that the window knows when its picture is old. */
  let acted: { serial: string; count: number } = { serial: '', count: 0 };

  // ---- settings that only the person changes, in the Vortex window ----
  const settingsFile = path.join(dir, 'settings.json');
  const settings = (): { showUnreadable: string[] } => {
    const s = mayFail(() => JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as { showUnreadable?: unknown }, {});
    return { showUnreadable: Array.isArray(s.showUnreadable) ? s.showUnreadable.filter((x): x is string => typeof x === 'string') : [] };
  };

  // ---- sessions and phones ----
  function session(body: Body): Session {
    const s = sessions.touch(body.session);
    if (!s) throw new AgentError('NO_SESSION', 'This connection to Vortex has ended.', 401);
    return s;
  }
  function locked(s: Session): { serial: string; app: string } {
    if (!s.serial || !s.app) throw new AgentError('NOT_LOCKED', 'Call lock_device first, with the phone and the app you want to test.');
    return { serial: s.serial, app: s.app };
  }
  /** While the person records, the phone is theirs. */
  function notRecording(serial: string) {
    if (recording?.serial === serial) throw new AgentError('PERSON_RECORDS', 'The person is recording on this phone now. Wait until they say that they are done, then call stop_recording.');
  }
  /** One job at a time on a phone. Waits for a recorder action, but not for a test run. */
  async function withPhone<T>(serial: string, label: string, job: (phone: Phone) => Promise<T>): Promise<T> {
    const phone = await d.phone(serial);
    const until = Date.now() + 10_000;
    for (;;) {
      let release: () => void;
      try { release = d.leases.acquire(serial, { kind: 'agent', id: randomUUID(), label }); }
      catch (e) {
        if (!(e instanceof DeviceBusyError) || e.owner.kind === 'run' || Date.now() > until) throw e;
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }
      try { return await job(phone); } finally { release(); }
    }
  }
  /** Long jobs of the AI besides single test runs: get_job reads them too. */
  interface LongJob { session: string; test: string; phase: string; result: Body | null; error: string | null; done: Promise<void> }
  const longJobs = new Map<string, LongJob>();
  const phoneClock = async (serial: string): Promise<number | null> => {
    if (d.mock) return null;
    const offset = await clockOffset(adb, serial);
    return offset === null ? null : Date.now() + offset;
  };
  const front = async (phone: Phone) => (await phone.activity().catch(() => null))?.split('/')[0] ?? null;

  async function listDevices(s: Session) {
    const list = await d.listDevices();
    return {
      practice_mode: d.mock, vortex_window: d.url,
      devices: list.map((x) => {
        const owner = sessions.owner(x.serial);
        const busy = d.leases.holder(x.serial);
        return { serial: x.serial, model: x.model, ready: x.state === 'device', state: x.state, connection: x.transport,
          locked_by: owner ? (owner === s ? 'you' : owner.client) : null, app: owner === s ? s.app : null,
          busy_with: recording?.serial === x.serial ? 'the person is recording' : busy?.kind === 'run' ? `test run ${mask(busy.label)}` : null };
      }),
      note: d.mock ? 'Practice mode: this is a simulated phone with sample screens. Results say nothing about a real phone.' : null,
    };
  }

  async function lock(s: Session, body: Body) {
    const list = (await d.listDevices()).filter((x) => x.state === 'device');
    const wanted = optional(body.serial, 'serial', 128);
    if (!wanted && list.length !== 1) throw new AgentError(list.length ? 'CHOOSE_DEVICE' : 'NO_DEVICE', list.length ? `Several phones are ready: ${list.map((x) => x.serial).join(', ')}. Give the serial of one.` : 'No phone is ready. Connect it, unlock it and allow USB debugging.');
    const serial = wanted ?? list[0].serial;
    if (!list.some((x) => x.serial === serial)) throw new AgentError('NO_DEVICE', `The phone ${serial} is not ready. Call list_devices to see its state.`);
    let app = optional(body.app, 'app', 200);
    if (app) mayBePackage(app);
    else {
      app = await front(await d.phone(serial));
      if (!app || /launcher|systemui|\.home$/i.test(app)) throw new AgentError('NO_APP', 'No app is open on the phone. Give the package name of the app you want to test, for example com.stockpilot.b2b.');
    }
    const already = s.serial === serial;
    sessions.lock(s, serial, app);
    if (!already) await bringBack(serial); // what another session has left behind
    s.logsSince = await phoneClock(serial);
    return { locked: serial, app, note: 'Only this session can use this phone through Vortex now. Call release_device when you have finished.' };
  }
  function mayBePackage(app: string) {
    try { assertPackage(app); } catch { throw new AgentError('BAD_INPUT', `"${mask(app)}" is not an app package name. Example: com.stockpilot.b2b`, 400); }
  }

  // ---- conditions such as "offline": they end with the session that set them
  const conditions = createConditions({ adb, dir: path.join(dir, 'conditions'), log: d.log });
  const restoring = new Map<string, Promise<unknown>>();
  /** Brings phones back that nobody holds any more, also after a restart of Vortex or when a cable was out. */
  async function bringBack(serial: string) {
    if (restoring.has(serial) || !conditions.active(serial).length) return restoring.get(serial);
    const job = withPhone(serial, 'Bringing the phone back to normal', () => conditions.restore(serial)).catch((e) => d.log('[ai]', `The phone ${serial} is not back to normal yet: ${(e as Error).message}`)).finally(() => restoring.delete(serial));
    restoring.set(serial, job);
    return job;
  }
  async function bringBackAll() {
    const left = conditions.pending().filter((x) => !sessions.owner(x) && recording?.serial !== x);
    if (!left.length) return;
    const ready = new Set((await d.listDevices().catch(() => [])).filter((x) => x.state === 'device').map((x) => x.serial));
    for (const serial of left) if (ready.has(serial) && !sessions.owner(serial)) await bringBack(serial);
  }

  function release(s: Session) {
    const serial = s.serial;
    if (serial && conditions.active(serial).length) setTimeout(() => void bringBackAll(), 0);
    approvals.drop(s.id);
    if (recording?.session === s.id) recording = null;
    sessions.release(s);
    return { released: serial };
  }

  // ---- screen ----
  const take = async (phone: Phone, app: string, picture: boolean, settleMs = SETTLE_MS, more: { tree?: TreeNode[]; full?: boolean } = {}) => {
    const l = await look(phone, { app, picture, settleMs, showUnreadable: settings().showUnreadable, ...more });
    const owner = sessions.owner(phone.serial);
    if (owner && !l.otherApp) {
      remember(owner.ids, l.seen.nodes, app);
      // A map that cannot be written must not stop the work on the phone.
      if (l.nodes.length) try { memory.sawScreen(app, screenSeen(l.nodes, l.masked, l.activity, l.seen.size, conditions.active(phone.serial))); } catch (e) { d.log('[ai]', `The screen map was not written: ${(e as Error).message}`); }
    }
    return l;
  };

  function shown(l: Look, picture: boolean) {
    return {
      screen_id: l.seen.id,
      activity: l.activity ? maskId(l.activity) : null,
      ...(l.otherApp || !l.nodes.length ? {} : { screen_name: screenName(l.nodes, l.masked, l.activity, l.seen.size) }),
      picture: picture ? l.picture : null,
      ...(l.otherApp ? { other_app: l.otherApp, note: `Another app (${l.otherApp}) is in front. Vortex shows only the app under test. Use do_action "back" or "open_app" to return.` } : {}),
      ...(l.over ? { window_in_front: l.over, note: `A window of ${l.over} lies over the app, for example a question of Google to save a password. Vortex does not read or touch it. Close it with do_action "back", then look again.` } : {}),
      elements: l.elements,
      ...(l.more ? { more_elements: l.more } : {}),
      ...(l.hidden ? { hidden_private_areas: l.hidden } : {}),
      ...(l.covered ? { covered_web_areas: l.covered, covered_note: 'A web page in the app gives no readable text (usual in a release build), so Vortex covered it: it cannot know what is private there. The person can allow it for this app in the Vortex window, under "Connected AI".' } : {}),
      ...(l.settled ? {} : { still_changing: true }),
      ...(conditions.active(l.serial).length ? { active_conditions: conditions.active(l.serial) } : {}),
      settle_ms: l.settleMs,
    };
  }

  /** The page inside a WebView, when the app lets it be inspected (usually only debug builds). */
  async function pageOf(serial: string, l: Look) {
    const inspector = d.webviews(serial), pages = await inspector.list();
    return { pages, first: pages.length ? await inspector.inspect(pages[0].id, l.seen.id, l.seen.nodes) : null };
  }
  async function webPage(serial: string, l: Look) {
    if (!l.seen.nodes.some((n) => /WebView$/i.test(n.type))) return null;
    try {
      const { pages, first: page } = await pageOf(serial, l);
      if (!page) return { available: false, why: 'The app does not let its web page be inspected (usual in a release build). Use the elements and the picture.' };
      return {
        available: true, pages: pages.length, url: mask(page.view.url.replace(/[?#].*$/, '')), title: mask(page.view.title),
        elements: page.dom.nodes.slice(0, 200).map((n) => [n.tag, n.sensitive ? '[hidden]' : n.text ? JSON.stringify(mask(n.text)) : '', n.label && n.label !== n.text ? `label=${JSON.stringify(mask(n.label))}` : '', `css=${maskId(n.selector)}`, n.enabled ? '' : 'disabled'].filter(Boolean).join(' ')),
        note: 'For reading. To tap or type, use an element of the screen (e1, e2, ...) or a point in the picture.',
      };
    } catch (e) {
      return { available: false, why: mask(redact((e as Error).message)).slice(0, 300) };
    }
  }

  /** Something that came after the watching of the last action had ended, such as a notice that pushes the page down. */
  function late(s: Session, l: Look, app: string) {
    const was = s.opened;
    s.opened = null;
    const ms = was ? Date.now() - was.at : 0;
    if (!was || ms > 30_000 || l.otherApp || l.over || was.conditions !== conditions.active(l.serial).join()) return [];
    const f = lateJump(was.tree, l.tree, app, l.seen.size.height, ms);
    return f ? [{ ...f, what: mask(f.what) }] : [];
  }

  async function screen(s: Session, body: Body) {
    const { serial, app } = locked(s);
    notRecording(serial);
    const picture = body.picture !== false;
    return withPhone(serial, 'Reading the screen', async (phone) => {
      const l = await take(phone, app, picture), problems = late(s, l, app);
      s.screen = l.seen;
      return { ...(problems.length ? { screen_problems: problems } : {}), ...shown(l, picture), web_page: await webPage(serial, l) };
    });
  }

  const evidence = createEvidence({
    mock: d.mock, dir, adb, conditions, locked, notRecording, withPhone, shown,
    take: (phone, app) => take(phone, app, true, SETTLE_MS, { full: true }),
    page: async (serial, l) => (await pageOf(serial, l)).first,
    webScript: async (serial, l, script) => { const { pages } = await pageOf(serial, l); return pages.length ? d.readWebview(serial, ['eval', pages[0].id, script]) : null; },
    transport: async (serial) => { const t = (await d.listDevices()).find((x) => x.serial === serial)?.transport; return { network: t === 'network', emulator: t === 'emulator' }; },
    phoneUsed: (serial) => d.phoneUsed(serial),
  });

  // ---- actions ----
  /** What happened between the action and the still screen. */
  function story(w: Watched, l: Look, app: string, moves: boolean, starts: boolean, asked: boolean) {
    w.trees.push({ start: w.tookMs, end: w.tookMs, nodes: l.tree }); // read after the last picture, so that picture can be judged too
    const flags = l.otherApp ? [] : flagsOf(w, app, moves, starts).map((f) => ({ ...f, what: mask(f.what) }));
    const pics = !l.otherApp && (asked || flags.length) ? strip(w, app, settings().showUnreadable.includes(app)) : null;
    return {
      screen_problems: flags, stands_still: w.stable, still_after_ms: w.stable ? w.stableAt : null, watched_ms: w.tookMs,
      ...(w.every ? { measured_every_ms: w.every } : {}),
      ...(pics ? { way: { picture: toPicture(pics.img), at_ms: pics.times, ...(pics.blurred ? { blurred: `${pics.blurred} of ${pics.times.length} pictures are blurred: the screen was changing, so Vortex could not know what is private in them.` } : {}) } } : {}),
    };
  }

  /** A locator given by the AI, also { by: "near", side, anchor, type }. */
  function finderFrom(raw: unknown, where: string): Finder {
    const f = (raw ?? {}) as Body;
    if (f.by !== 'near') return partsFrom(raw, where);
    const anchor = partsFrom(f.anchor, `${where}.anchor`);
    if (!SIDES.includes(f.side as typeof SIDES[number]) || anchor.by === 'scoped' || !anchor.value) throw new AgentError('BAD_INPUT', `${where} needs side (${SIDES.join(', ')}), anchor (by id, label or text) and type.`, 400);
    return { by: 'near', side: f.side as typeof SIDES[number], anchor: { by: anchor.by as 'id', value: anchor.value }, type: text(f.type, `${where}.type`, 120) };
  }
  function findersFrom(body: Body): Finder[] {
    if (body.fallbacks !== undefined && (!Array.isArray(body.fallbacks) || body.fallbacks.length > 5)) throw new AgentError('BAD_INPUT', 'fallbacks must be a list of at most 5 locators.', 400);
    return [finderFrom(body.locator, 'locator'), ...((body.fallbacks as unknown[] | undefined) ?? []).map((f, i) => finderFrom(f, `fallbacks[${i}]`))];
  }
  function findNow(now: Look, finders: Finder[]): Found {
    const r = resolve(now.seen.nodes, finders);
    if ('tried' in r) throw new AgentError('NOT_FOUND_ON_SCREEN', `No locator finds exactly one control on this screen. ${mask(r.tried.join('; '))}. Nothing was done. Call get_screen.`);
    return r;
  }

  const clear = (f: Finder) => (f.by === 'near' ? f : f.by === 'scoped' ? { by: 'row', row_id: f.container, row_text: f.anchorText, ...(f.inner ? { inside: f.inner } : {}) } : { by: f.by, value: f.value, ...(f.index !== undefined ? { position: f.index } : {}) });
  /** Every way to find one control, with its confidence. */
  async function locators(s: Session, body: Body) {
    const { serial, app } = locked(s);
    notRecording(serial);
    return withPhone(serial, 'Reading the screen', async (phone) => {
      const old = s.screen, l = await take(phone, app, false);
      if (l.otherApp) throw new AgentError('OTHER_APP', `Another app (${l.otherApp}) is in front.`);
      if (body.element !== undefined && !old) throw new AgentError('LOOK_FIRST', 'Call get_screen first.');
      const found = body.locator !== undefined ? findNow(l, findersFrom(body)) : null;
      const n = found ? found.node : findAgain(old!, text(body.element, 'element', 20), l.seen.nodes);
      s.screen = l.seen;
      const all = candidates(l.seen.nodes, n), open = all.filter((c) => !hasMask(mask(JSON.stringify(c.finder))));
      const list = open.map((c) => ({ locator: clear(c.finder), confidence: c.confidence, why: c.why, works_in_tests: c.in_tests }));
      const inTests = open.filter((c) => c.in_tests);
      return {
        screen_id: l.seen.id, element: `e${n.id + 1}`, name: mask(n.text || n.label || n.identifier.split('/').pop() || n.type.split('.').pop() || ''),
        locators: list, best: inTests[0] ? { locator: clear(inTests[0].finder), confidence: inTests[0].confidence } : null, fallback: inTests[1] ? { locator: clear(inTests[1].finder), confidence: inTests[1].confidence } : null,
        ...(found?.fallback ? { fallback_used: found.fallback.map((x) => ({ wanted: mask(x.wanted), why: x.why, used: mask(x.used) })) } : {}),
        point: { x: Math.round((n.rect.x + n.rect.w / 2) / l.seen.scale), y: Math.round((n.rect.y + n.rect.h / 2) / l.seen.scale), confidence: 10, why: 'only when nothing else works: it breaks on every other phone and layout' },
        ...(all.length > open.length ? { left_out: `${all.length - open.length} locators with private data` } : {}),
        note: 'The order is: test id, label, text, relative position, and a point last. Confidence is a rule of thumb from 0 to 100, not a measurement.',
      };
    });
  }

  interface Expect { text?: string; gone?: string; picture_changes?: true }
  /** What the AI says must be true after the action. */
  function expectFrom(body: Body): Expect | null {
    if (body.expect === undefined) return null;
    const e = (body.expect ?? {}) as Body, t = optional(e.text, 'expect.text', 300), gone = optional(e.gone, 'expect.gone', 300);
    if (!t && !gone && e.picture_changes !== true) throw new AgentError('BAD_INPUT', 'expect needs text (must appear), gone (must disappear) or picture_changes: true.', 400);
    return { ...(t ? { text: t } : {}), ...(gone ? { gone } : {}), ...(e.picture_changes === true ? { picture_changes: true as const } : {}) };
  }
  function isMet(e: Expect, before: Look, after: Look): boolean {
    const has = (words: string) => after.texts.some((x) => x.includes(words));
    const moved = () => before.seen.layout !== after.seen.layout || [0.2, 0.35, 0.5, 0.65, 0.8].some((y) => [0.2, 0.5, 0.8].some((x) => changedAround(before.seen, after.seen, x * before.seen.size.width, y * before.seen.size.height) > 0.03));
    return (!e.text || has(e.text)) && (!e.gone || !has(e.gone)) && (!e.picture_changes || moved());
  }

  interface Plan { what: string; key: string; risk: Risk | null; found?: Found; moves?: boolean; /** Where the finger goes down. */ touch?: { x: number; y: number }; run(phone: Phone): Promise<unknown> }

  function plan(s: Session, body: Body, now: Look, raw: TreeNode[]): Plan {
    const kind = body.action, { app } = locked(s);
    const size = now.seen.size;
    const name = (n: TreeNode) => mask(n.text || n.label || n.placeholder || n.identifier.split('/').pop() || n.type.split('.').pop() || 'control').slice(0, 80);
    const middle = (n: TreeNode) => {
      const x0 = Math.max(0, n.rect.x), x1 = Math.min(size.width, n.rect.x + n.rect.w), y0 = Math.max(0, n.rect.y), y1 = Math.min(size.height, n.rect.y + n.rect.h);
      if (x1 <= x0 || y1 <= y0) throw new AgentError('OFF_SCREEN', 'This element is outside the visible screen. Scroll to it first.');
      return { x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2) };
    };
    const seen = () => {
      if (!s.screen) throw new AgentError('LOOK_FIRST', 'Call get_screen before you act, so that you choose from what is on the screen.');
      if (body.screen_id !== undefined && body.screen_id !== s.screen.id) throw new AgentError('SCREEN_CHANGED', 'That is not the last screen you were given. Call get_screen again.');
      return s.screen;
    };
    const print = (n: TreeNode) => `${n.type}|${n.identifier}|${n.label}|${n.text}`;
    if (kind === 'back') return { what: 'Press Back', key: 'back', risk: null, run: (p) => p.key('BACK') };
    if (kind === 'open_app') return { what: `Open ${app}`, key: 'open', risk: null, run: (p) => p.launchApp(app) };
    if (now.otherApp) throw new AgentError('OTHER_APP', `Another app (${now.otherApp}) is in front. Use "back" or "open_app" to return to the app under test.`);
    if (now.over) throw new AgentError('WINDOW_IN_FRONT', `A window of ${now.over} lies over the app. Nothing was done. Close it with do_action "back", then look again.`);
    if (kind === 'scroll') {
      const dirs = { down: [0, -1], up: [0, 1], right: [-1, 0], left: [1, 0] } as const;
      const direction = String(body.direction ?? 'down') as keyof typeof dirs;
      if (!Object.hasOwn(dirs, direction)) throw new AgentError('BAD_INPUT', 'direction must be down, up, left or right.', 400);
      const at = body.element ? findAgain(seen(), String(body.element), now.seen.nodes) : null;
      const area = at ? at.rect : { x: 0, y: size.height * 0.15, w: size.width, h: size.height * 0.7 };
      const c = at ? middle(at) : { x: Math.round(size.width / 2), y: Math.round(size.height / 2) };
      const [dx, dy] = dirs[direction], far = { x: Math.round(area.w * 0.35), y: Math.round(area.h * 0.35) };
      const clamp = (v: number, max: number) => Math.min(max - 2, Math.max(1, v));
      const from = { x: clamp(c.x - dx * far.x, size.width), y: clamp(c.y - dy * far.y, size.height) }, to = { x: clamp(c.x + dx * far.x, size.width), y: clamp(c.y + dy * far.y, size.height) };
      // The finger moves the other way: scrolling right means swiping left.
      const risk = riskOfSwipe(raw, from.x, from.y, direction === 'right' ? 'left' : direction === 'left' ? 'right' : direction, size.width);
      return { what: `Scroll ${direction}${at ? ` on "${name(at)}"` : ''}`, key: `scroll|${direction}|${from.x},${from.y}`, risk, moves: true, touch: from, run: (p) => p.swipe(from.x, from.y, to.x, to.y, 400) };
    }
    if (kind === 'type') {
      const found = body.locator !== undefined ? findNow(now, findersFrom(body)) : undefined;
      const n = found?.node ?? findAgain(seen(), text(body.element, 'element', 20), now.seen.nodes);
      if (!/(?:EditText|(?:Multi)?AutoCompleteTextView|TextField)$/i.test(n.type)) throw new AgentError('NOT_A_FIELD', `"${name(n)}" is not a text field. Choose an element of type EditText.`, 400);
      let value = body.text;
      if (body.secret_name !== undefined) {
        const env = text(body.secret_name, 'secret_name', 64);
        if (!/^VORTEX_SECRET_[A-Z0-9_]+$/.test(env)) throw new AgentError('BAD_INPUT', 'secret_name must be the name of a VORTEX_SECRET_... variable.', 400);
        value = process.env[env];
        if (!value) throw new AgentError('NO_SECRET', `${env} is not set where Vortex was started. Ask the person to set it. Vortex never shows its value.`);
      }
      if (typeof value !== 'string' || !value.length || value.length > 2000) throw new AgentError('BAD_INPUT', 'Give the text to type (1 to 2000 characters), or secret_name.', 400);
      if (/[^\x20-\x7e]/.test(value)) throw new AgentError('BAD_INPUT', 'Android can only type plain letters, digits and signs this way, without line breaks. Ask the person to type other text.', 400);
      const p0 = middle(n), typed = value;
      return { what: `Type into "${name(n)}"`, key: `type|${print(n)}`, risk: riskBeside(now.seen.nodes, p0.x, p0.y, n), found, touch: p0, run: async (p) => { await p.replaceText(p0.x, p0.y); await p.text(typed); } };
    }
    if (kind === 'tap') {
      let point: { x: number; y: number }, chosen: TreeNode | undefined;
      const found = body.locator !== undefined ? findNow(now, findersFrom(body)) : undefined;
      if (found) { chosen = found.node; point = middle(chosen); }
      else if (body.element !== undefined) { chosen = findAgain(seen(), text(body.element, 'element', 20), now.seen.nodes); point = middle(chosen); }
      else {
        if (![body.x, body.y].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) throw new AgentError('BAD_INPUT', 'Give an element (for example "e12"), a locator, or x and y in the last picture.', 400);
        if (!body.expect) throw new AgentError('BAD_INPUT', 'A tap on a point needs "expect": what must be true after it (text, gone, or picture_changes: true). Only that shows whether it hit the right thing.', 400);
        const old = seen();
        point = { x: Math.round(Number(body.x) * old.scale), y: Math.round(Number(body.y) * old.scale) };
        if (point.x >= size.width || point.y >= size.height) throw new AgentError('BAD_INPUT', 'That point is outside the picture.', 400);
        samePlace(old, now.seen, point.x, point.y);
      }
      const risk = riskOfTap(now.seen.nodes, point.x, point.y, chosen);
      // "Delete" says little: the person must see on which row, and the approval holds for that row only.
      const at = chosen ?? touched(now.seen.nodes, point.x, point.y)[0];
      const row = risk && at ? rowOf(now.seen.nodes, at) : null;
      return { what: (chosen ? `Tap "${name(chosen)}"` : `Tap the point ${body.x}, ${body.y}`) + (row ? `, next to "${mask(row).slice(0, 160)}"` : ''), key: `tap|${chosen ? print(chosen) : ''}|${point.x},${point.y}|${row ?? ''}`, risk, found, touch: point, run: (p) => p.tap(point.x, point.y) };
    }
    throw new AgentError('BAD_INPUT', 'action must be tap, type, scroll, back or open_app.', 400);
  }

  async function act(s: Session, body: Body) {
    const { serial, app } = locked(s);
    const pictures = ['none', 'after', 'way'].includes(String(body.pictures)) ? String(body.pictures) : 'both';
    const longest = body.wait_seconds === undefined ? null : Math.min(MAX_WATCH_MS, Math.max(1000, 1000 * (Number(body.wait_seconds) || 0)));
    const expect = expectFrom(body);
    let approval = typeof body.approval_id === 'string' ? body.approval_id : null;
    const problems: ReturnType<typeof late> = [];
    for (let turn = 0; ; turn++) {
      notRecording(serial);
      const result = await withPhone(serial, 'An action of the connected AI', async (phone) => {
        const before = await take(phone, app, pictures === 'both', 1500);
        problems.push(...late(s, before, app));
        const p = plan(s, body, before, before.seen.nodes);
        const key = `${serial}|${app}|${p.key}`;
        if (p.touch && !d.mock && onKeyboard(await evidence.keyboard(serial, before.seen.size), p.touch)) throw new AgentError('BEHIND_KEYBOARD', 'The open keyboard covers this place, so the finger would press a key and not the app. Nothing was done. Close the keyboard with do_action "back", then try again.');
        if (p.risk && !(approval && approvals.use(approval, key))) return { ask: { ...p, key, risk: p.risk } };
        s.logsSince = await phoneClock(serial) ?? s.logsSince;
        const t0 = Date.now();
        d.phoneUsed(serial);
        acted = { serial, count: acted.count + 1 };
        await p.run(phone);
        const actionMs = Date.now() - t0;
        const done = { action_done: true, action: p.what, ...(p.risk ? { approved_by_person: true } : {}), action_ms: actionMs, ...(p.found?.fallback ? { fallback_used: p.found.fallback.map((x) => ({ wanted: mask(x.wanted), why: x.why, used: mask(x.used) })), fallback_note: 'The first locator did not find the control. Vortex used a fallback. Tell the person, and correct the first locator.' } : {}) };
        let after: Look, seen: Watched;
        try {
          seen = await watch(phone, { before: before.tree, maxMs: longest ?? WATCH_MS, loadingMs: longest ?? LOADING_MS });
          after = await take(phone, app, pictures !== 'none', 2000, { tree: seen.trees.at(-1)?.nodes });
          // The expected result can come a little later than the still screen.
          for (const until = t0 + actionMs + (longest ?? WATCH_MS); expect && !after.over && !isMet(expect, before, after) && Date.now() < until;) { await new Promise((r) => setTimeout(r, 300)); after = await take(phone, app, pictures !== 'none', 1000); }
        } catch (e) {
          s.screen = null;
          return { ...done, ...(problems.length ? { screen_problems: problems } : {}), warning: `The action was done, but the screen could not be read after it (${mask(redact((e as Error).message)).slice(0, 200)}). Do not repeat the action. Call get_screen.` };
        }
        s.screen = after.seen;
        if (!after.otherApp && !after.over && !p.moves && opened(before.tree, after.tree, app)) s.opened = { at: Date.now(), tree: after.tree, conditions: conditions.active(serial).join() };
        const what = story(seen, after, app, !!p.moves, body.action === 'open_app' || before.blank, pictures === 'way');
        what.screen_problems.unshift(...problems);
        const was = new Set(before.texts), is = new Set(after.texts);
        return {
          ...done, ...(expect ? isMet(expect, before, after) ? { expected_seen: true } : { expected_seen: false, warning: 'What you expected did not happen. The tap may have hit something else. Do not repeat it before you have looked.' } : {}), ...what, before: { picture: before.picture }, after: shown(after, pictures !== 'none'),
          appeared: after.texts.filter((t) => !was.has(t)).slice(0, 40), gone: before.texts.filter((t) => !is.has(t)).slice(0, 40),
          nothing_changed: before.seen.layout === after.seen.layout && before.texts.join('\n') === after.texts.join('\n'),
        };
      });
      if (!('ask' in result)) return result;
      const { what, key, risk } = result.ask!;
      const why = optional(body.why, 'why', 300);
      const a = approvals.ask({ session: s.id, client: s.client, kind: risk.kind, what, because: mask(risk.because), why: why && mask(why), app, serial, key });
      if (turn > 2) throw new AgentError('SCREEN_CHANGED', 'The screen keeps changing, so the approval does not fit any more. Nothing was done. Call get_screen again.');
      const state = await answer(a.id);
      if (state === 'allowed') { approval = a.id; continue; }
      return waitingOrRefused(a.id, state, what, risk);
    }
  }

  async function answer(id: string) {
    showWindow();
    return approvals.wait(id, APPROVAL_WAIT_MS);
  }
  function waitingOrRefused(id: string, state: string, what: string, risk: Risk) {
    return state === 'waiting'
      ? { action_done: false, needs_approval: true, approval_id: id, action: what, reason: `${risk.kind}: ${mask(risk.because)}`, note: `Vortex did nothing yet. The person must allow this in the Vortex window (${d.url}). Tell them, then call the same tool again with the same input and this approval_id.` }
      : { action_done: false, refused_by_person: true, action: what, note: 'The person did not allow this. Do not try to reach the same result another way. Ask them how to go on.' };
  }

  // ---- logs ----
  async function logs(s: Session) {
    const { serial, app } = locked(s);
    if (d.mock) return { readable: false, note: 'The practice phone has no log.' };
    if (s.logsSince === null) s.logsSince = await phoneClock(serial);
    if (s.logsSince === null) throw new AgentError('NO_LOG', 'The phone did not give its time, so its log cannot be read.');
    const l = await readLogs(adb, serial, app, s.logsSince - 500);
    if (!l.readable) throw new AgentError('NO_LOG', 'The phone did not give its log. Check the cable and call get_logs again.');
    return { app, since: 'the last do_action, or lock_device when there was none', crashed: l.crashed, not_responding: l.notResponding, what_happened: l.evidence, errors: l.errors, ...(l.left_out ? { older_errors_left_out: l.left_out } : {}) };
  }

  // ---- recording by the person ----
  const recordingFile = (id: string) => {
    if (!/^[a-z0-9-]{8,40}$/.test(id)) throw new AgentError('NO_RECORDING', 'There is no such recording.', 404);
    return path.join(dir, 'recordings', `${id}.json`);
  };
  const windowOpen = () => Date.now() - windowState.at < 5000;

  function showWindow() {
    if ((windowOpen() && windowState.visible) || Date.now() - openedAt < 60_000) return;
    openedAt = Date.now();
    d.openWindow();
  }

  async function startRecording(s: Session, body: Body) {
    const { serial, app } = locked(s);
    if (recording) throw new AgentError('ALREADY_RECORDING', recording.session === s.id ? 'A recording is already running. Call stop_recording when the person has finished.' : 'Another AI session is recording with the person now.');
    d.leases.assertFree(serial);
    const name = optional(body.name, 'name', 100) ?? 'recorded flow';
    await d.selectRecorder(serial, app);
    recording = { id: `rec-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`, session: s.id, client: s.client, name, app, serial, status: 'recording', startedAt: new Date().toISOString() };
    showWindow();
    return { recording_id: recording.id, status: 'recording', window: d.url, note: 'Tell the person: open the Vortex window, do the steps on the phone picture there (touching the phone itself is not recorded), and press "Done" or tell you. Then call stop_recording. Do not use the phone until then.' };
  }

  async function stopRecording(s: Session) {
    if (!recording) {
      if (latest) return recordingOf(latest);
      throw new AgentError('NOT_RECORDING', 'No recording is running.');
    }
    if (recording.session !== s.id) throw new AgentError('NOT_YOURS', 'This recording belongs to another AI session.');
    const id = recording.id;
    if (!windowOpen()) throw new AgentError('NO_WINDOW', `The Vortex window is not open, so its steps cannot be fetched. Ask the person to open ${d.url}, then call stop_recording again.`);
    recording.status = 'stopping';
    await new Promise<void>((resolve) => { const t = setTimeout(resolve, 10_000); delivered.push(() => { clearTimeout(t); resolve(); }); });
    if (recording?.id === id) { recording.status = 'recording'; throw new AgentError('NO_ANSWER', 'The Vortex window did not hand over the steps. It may be in the background: ask the person to open it and press "Done".'); }
    return recordingOf(id);
  }

  /** The page hands over what the person recorded. Secret values were already removed by the page. */
  function receive(body: Body) {
    if (!recording || body.id !== recording.id) throw new AgentError('NOT_RECORDING', 'This recording has already ended.');
    const steps = Array.isArray(body.steps) ? (body.steps as UiStep[]) : [];
    const size = body.size as StoredRecording['size'];
    const rec: StoredRecording = {
      id: recording.id, name: recording.name, module: 'recorded', app: recording.app, serial: recording.serial, createdAt: recording.startedAt,
      size: size && Number(size.width) > 0 && Number(size.height) > 0 ? { width: Number(size.width), height: Number(size.height) } : null,
      steps, assets: Array.isArray(body.assets) ? body.assets : [],
      ...(body.scenarios ? { scenarios: body.scenarios as Recording['scenarios'] } : {}), ...(body.launchValues ? { launchValues: body.launchValues as Record<string, string> } : {}),
    };
    toModel(rec); // refuses steps that cannot be read, before anything is stored
    atomicWrite(recordingFile(rec.id), JSON.stringify(rec));
    latest = rec.id;
    recording = null;
    for (const f of delivered.splice(0)) f();
    return { saved: rec.id, steps: steps.length };
  }

  const load = (id: string): StoredRecording => {
    const file = recordingFile(id);
    if (!fs.existsSync(file)) throw new AgentError('NO_RECORDING', 'There is no such recording.', 404);
    return JSON.parse(fs.readFileSync(file, 'utf8')) as StoredRecording;
  };
  const toModel = (r: StoredRecording) => fromUiSteps(r.steps, { id: r.id, name: r.name, module: r.module, appPackage: r.app, serial: r.serial, screen: r.size, createdAt: r.createdAt, scenarios: r.scenarios, launchValues: r.launchValues, version: 'agent' });

  /** A step as short, clean JSON. */
  function cleanStep(e: RecordedEvent) {
    const parts = e.target?.parts, value = (v: unknown) => (typeof v === 'string' ? mask(v) : v);
    const locator = (p: typeof parts) => (p ? (p.by === 'scoped' ? { by: 'row', row_id: maskId(p.container ?? ''), row_text: value(p.anchorText), ...(p.inner ? { inside: { by: p.inner.by, value: value(p.inner.value) } } : {}) } : { by: p.by, value: p.by === 'id' || p.by === 'css' || p.by === 'xpath' ? maskId(p.value ?? '') : value(p.value), ...(p.index !== undefined ? { position: p.index } : {}) }) : null);
    const secret = /pass|pin|otp|cvv/i.test(`${e.title} ${parts?.value ?? ''}`);
    return {
      step: e.seq, do: mask(describeEvent(e)), action: e.action.type, screen: e.screen.name,
      ...(e.context === 'WEBVIEW' ? { in_web_page: true } : {}),
      ...(e.target ? { element: locator(parts) ?? 'a point on the screen, without a name' } : {}),
      ...(e.target ? { confidence: stepConfidence({ ...e.target, parts: e.target.parts ?? undefined, evidence: undefined }), ...(e.target.alternatives.length ? { fallback: locator(e.target.alternatives[0].parts) } : {}) } : {}),
      ...(e.input ? { types: e.input.secretEnv ? { secret_name: e.input.secretEnv } : secret && !e.input.dataKey ? '[hidden]' : value(e.input.text ?? '') } : {}),
      ...(e.check && e.action.type === 'assert' ? { check: { kind: e.check.kind, ...(e.check.expected !== undefined ? { expected: value(e.check.expected) } : {}), expected_from: e.comment?.startsWith('Expected value from ') ? mask(e.comment) : 'chosen by the person in the recorder' } } : {}),
      ...(e.post.length ? { checks_after: e.post.map((c) => ({ check: mask(c.title) || c.kind, kind: c.kind, ...(c.expected !== undefined ? { expected: value(c.expected) } : {}), element: locator(c.target.parts), expected_from: 'seen in the app while recording: unconfirmed' })) } : {}),
      ...(e.optional ? { only_if_shown: true } : {}),
      ...(e.target?.warnings.length ? { warnings: e.target.warnings.map((w) => mask(w)) } : {}),
    };
  }
  function clean(rec: Recording, extra: Body) {
    const risky = riskySteps(rec.events);
    return { ...extra, name: mask(rec.name), app: rec.app.package, steps: rec.events.map(cleanStep), ...(risky.length ? { steps_that_need_approval: risky.map((r) => ({ step: r.step, reason: `${r.risk.kind}: ${mask(r.risk.because)}` })) } : {}),
      note: 'Values marked "unconfirmed" are what the app showed, not what is right. Take expected results from the story, the business rules or the person.' };
  }
  const recordingOf = (id: string) => clean(toModel(load(id)), { recording_id: id, status: 'finished' });

  function getRecording(body: Body) {
    const test = optional(body.test, 'test', 200);
    if (test) return clean(readCaseRecording(d.recorder.outDir(), refOf(test)).recording, { test });
    const id = optional(body.recording_id, 'recording_id', 60);
    if (recording && (!id || id === recording.id)) return { recording_id: recording.id, status: 'recording', steps_so_far: windowOpen() ? windowState.steps : null, note: 'The person is still recording.' };
    if (id ?? latest) return recordingOf(id ?? latest!);
    const saved = listProject(d.recorder.outDir()).modules.flatMap((m) => m.cases.map((c) => `${c.module}/${c.case}`));
    return { status: 'none', note: 'Nothing was recorded in this Vortex yet. Call start_recording, or read a saved test with "test".', saved_tests: saved.slice(0, 100) };
  }

  function refOf(test: string): CaseRef {
    const [module, name, more] = test.split('/');
    if (!module || !name || more !== undefined) throw new AgentError('BAD_INPUT', 'test must look like module/name.', 400);
    return { module, case: name };
  }

  // ---- tests ----
  function checkStep(raw: unknown, i: number, count: number, app: string): { after: number; step: UiStep } {
    const c = (raw ?? {}) as Body, where = `checks[${i}]`;
    const after = c.after_step === undefined ? count : Number(c.after_step);
    if (!Number.isInteger(after) || after < 0 || after > count) throw new AgentError('BAD_INPUT', `${where}.after_step must be 0 to ${count}.`, 400);
    if (!CHECKS.includes(c.kind as AssertionKind)) throw new AgentError('BAD_INPUT', `${where}.kind must be one of: ${CHECKS.join(', ')}.`, 400);
    const kind = c.kind as AssertionKind, el = (c.element ?? {}) as Body;
    const parts = partsFrom(el, `${where}.element`), value = parts.value ?? parts.inner?.value ?? parts.anchorText!;
    const needs = ['text', 'contains', 'count'].includes(kind);
    if (needs && (c.expected === undefined || c.expected === '')) throw new AgentError('BAD_INPUT', `${where} needs expected.`, 400);
    if (kind === 'count' && (!Number.isInteger(c.expected) || Number(c.expected) < 0)) throw new AgentError('BAD_INPUT', `${where}.expected must be a whole number.`, 400);
    if (!SOURCES.includes(c.expected_from as typeof SOURCES[number])) throw new AgentError('BAD_INPUT', `${where}.expected_from must say where the expected result comes from: ${SOURCES.join(', ')}.`, 400);
    for (const v of [value, String(c.expected ?? '')]) if (hasMask(v)) throw new AgentError('BAD_INPUT', `${where} uses a value that Vortex has hidden. Check something else, or ask the person to add this check in the recorder.`, 400);
    let note = optional(c.note, `${where}.note`, 300)?.replace(/\s+/g, ' ') ?? null;
    if (c.expected_from === 'business_rules') {
      const rule = memory.rules(app).find((x) => x.id === c.rule);
      if (!rule) throw new AgentError('NO_RULE', `${where}: business_rules needs "rule", the id of a rule that the person approved. read_memory shows them, and "remember" asks the person for a new one. When the person told you the result directly, use "person".`, 400);
      note = `[${rule.id}] ${rule.text}${note ? ` (${note})` : ''}`.slice(0, 500);
    }
    return { after, step: {
      type: 'assert', title: value.split('/').pop()!.slice(0, 80), args: { assertion: kind, ...(needs ? { expected: kind === 'count' ? Number(c.expected) : String(c.expected) } : {}) },
      target: { kind: parts.by === 'scoped' ? 'scoped' : parts.index !== undefined ? 'nth' : parts.by === 'id' ? 'testId' : parts.by, parts }, screen: { name: 'App', activity: null },
      comment: `Expected value from ${String(c.expected_from).replace('_', ' ')}${note ? `: ${note}` : ''}`,
    } };
  }

  /** Steps that the AI wrote, kept like a recording. */
  function written(s: Session, body: Body): StoredRecording {
    const { serial, app } = locked(s);
    const size = s.screen?.size ?? null, rec: StoredRecording = {
      id: `ai-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`, name: text(body.name, 'name', 100), module: 'recorded', app, serial, createdAt: new Date().toISOString(), size, steps: stepsFrom(body.steps, { seen: s.ids, size }), assets: [],
    };
    toModel(rec);
    atomicWrite(recordingFile(rec.id), JSON.stringify(rec));
    return rec;
  }
  /** Taps and typing get their second locator, which the test uses only when the first finds nothing, and then reports. */
  function withFallback(st: UiStep): UiStep {
    const t = st.target;
    if (!t?.parts || t.fallback || st.context === 'WEBVIEW' || !['tap', 'longpress', 'doubletap', 'type'].includes(st.type) || st.mode === 'coord') return st;
    const second = t.alternatives?.[0]?.parts;
    if (second) return { ...st, mode: 'name', target: { ...t, fallback: second } };
    return st.mode === 'both' ? { ...st, mode: 'name', target: { ...t, fallback: 'position' } } : st;
  }
  /** Steps that may hit the wrong thing, in words. */
  function weakSteps(events: RecordedEvent[]) {
    return events.flatMap((e, i) => {
      const c = e.target && ['tap', 'longpress', 'doubletap', 'type', 'clear'].includes(e.action.type) ? stepConfidence({ ...e.target, parts: e.target.parts ?? undefined, evidence: undefined }) : null;
      if (c === null || c >= 60 || e.visualTarget) return [];
      const next = events[i + 1], checked = e.post.length > 0 || next?.action.type === 'assert' || next?.action.type === 'wait_visible';
      return [{ step: e.seq, confidence: c, why: c <= 10 ? `It taps a point.${checked ? '' : ' Nothing checks afterwards that it hit the right thing: add a check after this step.'}` : mask(e.target!.warnings[0] ?? 'The locator depends on the order or on changing text.'), ...(e.target!.fallback ? {} : { no_fallback: true }) }];
    });
  }

  function generate(s: Session, body: Body) {
    const r = body.steps !== undefined ? written(s, body) : load(optional(body.recording_id, 'recording_id', 60) ?? latest ?? '');
    if (!r.steps.length) throw new AgentError('EMPTY', 'This recording has no steps.', 400);
    r.steps = r.steps.map(withFallback);
    const name = optional(body.name, 'name', 100) ?? r.name, module = optional(body.module, 'module', 60) ?? r.module;
    const mode = body.style === undefined ? 'plain' : String(body.style);
    if (!['plain', 'pom', 'both'].includes(mode)) throw new AgentError('BAD_INPUT', 'style must be plain, pom or both.', 400);
    const checks = (Array.isArray(body.checks) ? body.checks : []).map((c, i) => checkStep(c, i, r.steps.length, r.app));
    const steps = [...checks.filter((c) => c.after === 0).map((c) => c.step), ...r.steps.flatMap((st, i) => [st, ...checks.filter((c) => c.after === i + 1).map((c) => ({ ...c.step, screen: st.screenAfter ?? st.screen ?? c.step.screen, context: 'NATIVE_APP' as const }))])];
    // A picture of the result is the proof of a passed run.
    const lastCheck = steps.findLastIndex((st) => st.type === 'assert');
    if (lastCheck >= 0 && !steps.slice(lastCheck).some((st) => st.type === 'checkpoint')) steps.splice(lastCheck + 1, 0, { type: 'checkpoint', title: 'result', args: { name: 'result' }, screen: steps[lastCheck].screen });
    let saved: ReturnType<AgentDeps['saveProject']>;
    try {
      saved = d.saveProject({ steps, name, module, mode, pkg: r.app, assets: r.assets, scenarios: r.scenarios, launchValues: r.launchValues, createOnly: body.replace !== true },
        { ...d.recorder, serial: () => r.serial, pkg: () => r.app, size: () => r.size ?? d.recorder.size() });
    } catch (e) {
      if (e instanceof GenerationError) throw Object.assign(new AgentError(e.code, `${e.message} ${(e.issues ?? []).map((i) => mask(JSON.stringify(i))).join(' ')}`.slice(0, 1500), 422));
      throw e;
    }
    const root = path.join(d.recorder.outDir(), saved.ref.module, saved.ref.case);
    const files = (saved as { written?: string[]; files?: { path: string }[] });
    const info = listProject(d.recorder.outDir()).modules.find((m) => m.module === saved.ref.module)?.cases.find((c) => c.case === saved.ref.case);
    const entry = info?.entries.find((e) => e.exists);
    const code = entry ? mayFail(() => fs.readFileSync(path.join(root, entry.path), 'utf8'), '') : '';
    const model = readCaseRecording(d.recorder.outDir(), saved.ref).recording;
    const own = model.events.filter((e) => e.action.type === 'assert'), unconfirmed = own.filter((e) => /^Expected value from unconfirmed/.test(e.comment ?? '')).length + model.events.reduce((n, e) => n + e.post.length, 0);
    return {
      test: `${saved.ref.module}/${saved.ref.case}`, folder: root, main_file: entry ? path.join(root, entry.path) : null,
      written: files.written, conflicts: (saved as Body).conflicts, code: mask(code),
      checks: own.length, unconfirmed_checks: unconfirmed,
      ...(body.steps !== undefined ? { written_by: 'the connected AI, not recorded by a person' } : {}), weak_steps: weakSteps(model.events),
      steps_with_fallback: model.events.filter((e) => e.target?.fallback).map((e) => e.seq),
      ...(own.length ? {} : { warning: 'This test has no check of a result. Ask the person or read the story for what must be true at the end, then add it with "checks".' }),
      note: 'Private values are hidden in this answer only; the file has what was recorded.',
    };
  }

  /** Generated files of a test that differ from what Vortex wrote. */
  function editedFiles(ref: CaseRef): { path: string; sha: string }[] {
    const root = caseDir(d.recorder.outDir(), ref);
    return Object.entries(readManifest(root)?.files ?? {}).flatMap(([file, entry]) => {
      const data = mayFail<Buffer | null>(() => fs.readFileSync(path.join(root, file)), null);
      const sha = data ? createHash('sha256').update(data).digest('hex') : 'missing';
      return entry.role === 'asset' || sha === entry.sha256 ? [] : [{ path: file, sha }];
    });
  }

  async function runTest(s: Session, body: Body) {
    const { serial } = locked(s);
    notRecording(serial);
    const test = text(body.test, 'test', 200), ref = refOf(test);
    const saved = readCaseRecording(d.recorder.outDir(), ref).recording;
    const risky = riskySteps(saved.events);
    // The rules read the recording. A file that was changed since can do something else, so the person decides.
    const edited = editedFiles(ref);
    if (risky.length || edited.length) {
      const key = `run|${serial}|${test}|${saved.updatedAt}|${edited.map((f) => `${f.path}:${f.sha}`).join('|')}`;
      if (!(typeof body.approval_id === 'string' && approvals.use(body.approval_id, key))) {
        const reasons = [...risky.map((r) => `step ${r.step}: ${mask(describeEvent(saved.events[r.step - 1]))}`), ...edited.map((f) => `${f.path} was changed after Vortex wrote it`)];
        const risk: Risk = { kind: risky[0]?.risk.kind ?? 'unknown', because: reasons.slice(0, 10).join('; ') };
        const what = `Run the test ${test}`;
        const a = approvals.ask({ session: s.id, client: s.client, kind: risk.kind, what, because: risk.because, why: null, app: saved.app.package, serial, key });
        const state = await answer(a.id);
        if (state !== 'allowed' || !approvals.use(a.id, key)) return waitingOrRefused(a.id, state === 'allowed' ? 'refused' : state, what, risk);
      }
    }
    const variant = body.style === 'plain' || body.style === 'pom' ? body.style : undefined;
    d.phoneUsed(serial);
    s.screen = null;
    const run = await d.startRun({ scope: 'case', module: ref.module, case: ref.case, variant }, { ...d.recorder, serial: () => serial, pkg: () => saved.app.package });
    s.jobs.add(run.id);
    return job(s, { job_id: run.id, wait_seconds: body.wait_seconds });
  }

  // ---- strict verification ----
  async function verifyTest(s: Session, body: Body) {
    const { serial } = locked(s);
    notRecording(serial);
    const test = text(body.test, 'test', 200), ref = refOf(test), outDir = d.recorder.outDir(), saved = readCaseRecording(outDir, ref), rec = saved.recording;
    if (body.start !== undefined && body.start !== 'clear_data' && body.start !== 'restart') throw new AgentError('BAD_INPUT', 'start must be clear_data or restart.', 400);
    const wipe = body.start !== 'restart';
    if ([...longJobs.values()].some((j) => j.session === s.id && !j.result && !j.error)) throw new AgentError('BUSY', 'A verification is already running in this session. Wait for it with get_job.');
    if (editedFiles(ref).length) return { test, verdict: 'COULD NOT RUN', verified: false, reasons: ['The test file was changed by hand after Vortex wrote it, so Vortex does not know its main expected value. Put the change into the steps and checks, and write it again with generate_test.'] };
    const risky = riskySteps(rec.events), times = RUNS + 2;
    if (risky.length || wipe) {
      const key = `verify|${serial}|${test}|${rec.updatedAt}|${wipe}`;
      if (!(typeof body.approval_id === 'string' && approvals.use(body.approval_id, key))) {
        const because = [...(wipe ? [`before each run it deletes all data of ${rec.app.package} on this phone (sign-in, settings, cart), so that every run starts clean`] : []), ...risky.slice(0, 10).map((r) => `each run does step ${r.step}: ${mask(describeEvent(rec.events[r.step - 1]))}`)].join('; ');
        const risk: Risk = { kind: risky[0]?.risk.kind ?? 'delete', because }, what = `Verify the test ${test}: up to ${times} runs`;
        const a = approvals.ask({ session: s.id, client: s.client, kind: risk.kind, what, because, why: null, app: rec.app.package, serial, key });
        const state = await answer(a.id);
        if (state !== 'allowed' || !approvals.use(a.id, key)) return { ...waitingOrRefused(a.id, state === 'allowed' ? 'refused' : state, what, risk), ...(wipe && state === 'refused' && !risky.length ? { hint: 'The person may prefer start: "restart", which keeps the data of the app. Ask them.' } : {}) };
      }
    }
    const id = `verify-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`, temp = path.join(outDir, '.vortex-verify', id);
    const j: LongJob = { session: s.id, test, phase: 'starting', result: null, error: null, done: Promise.resolve() };
    const variant = body.style === 'plain' || body.style === 'pom' ? body.style : undefined;
    const size = rec.device?.screen ?? null, ctx: RecorderContext = { ...d.recorder, serial: () => serial, pkg: () => rec.app.package, size: () => size ?? d.recorder.size() };
    const run = async (steps: UiStep[] | null, what: string) => {
      if (sessions.owner(serial) !== s) throw new AgentError('STOPPED', 'The phone was released, so the verification stopped.');
      j.phase = what;
      if (wipe && !d.mock) {
        const release = d.leases.acquire(serial, { kind: 'agent', id: randomUUID(), label: 'Preparing a clean start' });
        try {
          const said = await adb(['-s', serial, 'shell', 'pm', 'clear', assertPackage(rec.app.package)]).catch((e) => String((e as Error).message));
          if (!/Success/.test(said)) throw new AgentError('NOT_CLEAN', 'The phone did not let Vortex delete the data of the app, so no run can start clean. Use start: "restart", or allow it in the developer options.');
        } finally { release(); }
      }
      let target = ref, dirOf = ctx;
      if (steps) {
        dirOf = { ...ctx, outDir: () => temp };
        target = d.saveProject({ steps, name: rec.name, module: ref.module, mode: saved.manifest?.mode ?? 'plain', target: saved.manifest?.target ?? undefined, pkg: rec.app.package, assets: saved.assets, scenarios: rec.scenarios, launchValues: rec.app.launchValues, replace: ['*'] }, dirOf).ref;
      }
      d.phoneUsed(serial);
      s.screen = null;
      const started = await d.startRun({ scope: 'case', module: target.module, case: target.case, variant, label: `${test}: ${what}`, ...(steps ? { record: false, reportDir: path.join(caseDir(outDir, ref), 'reports') } : {}) }, dirOf);
      return { result: await d.runner.wait(started.id), folder: d.runner.get(started.id).dir };
    };
    const onMap = new Set(mayFail(() => memory.screens(rec.app.package), []).flatMap((x) => x.items.filter((i) => i.by === 'id').map((i) => i.value)));
    const known = (e: RecordedEvent) => { const p = e.target?.parts; return p?.by !== 'id' || !p.value || s.ids.has(p.value) || onMap.has(plainId(p.value)) || rec.events.some((x) => x !== e && x.target?.parts?.by === 'id' && x.target.parts.value === p.value); };
    j.done = verify({ events: rec.events, steps: saved.steps, run, known })
      .then((r) => {
        j.result = verdictOf(test, r, wipe);
        // Practice runs say nothing about the real app, but the file lies next to the practice tests only.
        if (r.verdict === 'FLAKY' || r.verdict === 'VERIFIED') try { memory.sawTest(rec.app.package, test, r.verdict === 'FLAKY' ? r.reasons.join(' ') : null); } catch (e) { d.log('[ai]', `known_flaky was not written: ${(e as Error).message}`); }
        d.log('[ai]', `${test}: ${r.verdict}`); atomicWrite(path.join(caseDir(outDir, ref), 'reports', `${id}.json`), JSON.stringify({ at: new Date().toISOString(), test, app: rec.app.package, serial, ...j.result }, null, 2)); })
      .catch((e) => { j.error = mask(redact((e as Error).message)).slice(0, 1000); })
      .finally(() => { mayFail(() => fs.rmSync(temp, { recursive: true, force: true }), undefined); mayFail(() => fs.rmdirSync(path.dirname(temp)), undefined); });
    longJobs.set(id, j);
    return job(s, { job_id: id, wait_seconds: body.wait_seconds });
  }
  function verdictOf(test: string, r: VerifyResult, wiped: boolean): Body {
    const safe = (v: string | null) => (v === null ? null : mask(v)), m = r.main?.event;
    return {
      verdict: r.verdict, verified: r.verdict === 'VERIFIED', test, reasons: r.reasons.map((x) => mask(x)),
      clean_start: d.mock ? 'practice phone' : wiped ? 'the data of the app was deleted before every run' : 'the app was closed before every run; its data was kept',
      main_check: m && r.main ? { step: m.seq, what: mask(describeEvent(m)), kind: m.check!.kind, ...(m.check!.expected !== undefined ? { expected: mask(String(m.check!.expected)) } : {}), expected_from: r.main.source } : null,
      runs: r.runs.map((x) => ({ ...x, failed_step: safe(x.failed_step) })),
      changed_value: r.changed && { from: mask(r.changed.from), to: mask(r.changed.to), test_failed_as_it_should: r.changed.caught },
      ...(r.bug ? { possible_bug: { step: safe(r.bug.step), expected: safe(r.bug.expected), expected_from: r.bug.source, app_shows: safe(r.bug.actual), evidence: r.bug.evidence.map((x) => mask(x)), pictures: r.bug.pictures }, bug_note: 'The expected result does not come from the app, so the app may be wrong. When the person confirms the fault, keep it with "remember". Do not change the expected value to make the test pass. Tell the person.' } : {}),
      ...(r.fallbacks.length ? { fallback_used: r.fallbacks.map((x) => mask(x)), fallback_note: 'These steps did not find their control with the first locator. Tell the person, and correct the test.' } : {}),
      ...(d.mock ? { practice_mode: 'Ran on a simulated phone. This says nothing about a real phone.' } : {}),
    };
  }

  // ---- memory: what the person confirmed, and what was seen ----
  function appOf(s: Session, body: Body): string {
    const app = optional(body.app, 'app', 200) ?? s.app;
    if (!app) throw new AgentError('NOT_LOCKED', 'Call lock_device first, or give "app".');
    mayBePackage(app);
    return app;
  }
  function readMemory(s: Session, body: Body) {
    const app = appOf(s, body), about = body.about === undefined ? null : String(body.about) as Topic;
    if (about && !TOPICS.includes(about)) throw new AgentError('BAD_INPUT', `about must be one of: ${TOPICS.join(', ')}.`, 400);
    const cited = new Set(testsOf(d.recorder.outDir(), app).flatMap((t) => t.events.flatMap((e) => (e.comment ?? '').match(/\brule-[0-9a-f]{8}\b/g) ?? [])));
    const want = (t: Topic) => !about || about === t, screens = want('screen_map') ? memory.screens(app) : [];
    const one = optional(body.screen, 'screen', 200);
    const safe = <T>(v: T): T => JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === 'string' ? mask(x) : x)) as T; // the person may have written private data by hand
    return safe({
      app,
      ...(want('business_rules') ? { business_rules: memory.rules(app).map((r) => ({ ...r, has_test: cited.has(r.id) })) } : {}),
      ...(want('past_bugs') ? { past_bugs: memory.bugs(app) } : {}),
      ...(want('known_flaky') ? { known_flaky: memory.flaky(app) } : {}),
      ...(want('screen_map') ? { screen_map: one ? screens.filter((x) => x.name.toLowerCase() === one.toLowerCase()) : screens.map((x) => ({ name: x.name, last_seen: x.last_seen, controls: x.items.length, looked_at_in: x.conditions })) } : {}),
      folder: path.dirname(memory.file(app, 'business_rules')),
      note: 'Only business_rules say what is right. The screen map says what exists. The person can change these files by hand.',
    });
  }
  /** Nothing gets into the rules or the bugs unless the person allows exactly these words. */
  async function changeMemory(s: Session, body: Body, what: string, because: string, app: string, act: () => void, done: Body) {
    const key = `memory|${app}|${what}|${because}`;
    if (!(typeof body.approval_id === 'string' && approvals.use(body.approval_id, key))) {
      const a = approvals.ask({ session: s.id, client: s.client, kind: 'memory', what, because, why: null, app, serial: s.serial ?? 'none', key }), state = await answer(a.id);
      if (state !== 'allowed' || !approvals.use(a.id, key)) return waitingOrRefused(a.id, state === 'allowed' ? 'refused' : state, what, { kind: 'memory', because });
    }
    act();
    return { approved_by_person: true, ...done };
  }
  async function rememberThis(s: Session, body: Body) {
    const app = appOf(s, body), screen = optional(body.screen, 'screen', 100);
    if (body.what === 'business_rule') {
      const rule: Rule = memory.makeRule(text(body.text, 'text', 400), screen);
      if (hasMask(rule.text)) throw new AgentError('PRIVATE', 'This rule holds private data such as a phone number or an email. Write it without that.', 400);
      if (memory.rules(app).some((r) => r.id === rule.id)) return { remembered: rule.id, note: 'This rule was there already.' };
      return changeMemory(s, body, `Remember the business rule: "${rule.text}"`, `tests will take it as right${rule.screen ? `, for the screen "${rule.screen}"` : ''}`, app, () => memory.putRule(app, rule), { remembered: rule.id, note: 'For checks, use expected_from "business_rules" with this id as "rule".' });
    }
    if (body.what === 'past_bug') {
      const id = optional(body.id, 'id', 40);
      if (id) {
        const old = memory.bugs(app).find((b) => b.id === id);
        if (!old) throw new AgentError('NOT_FOUND', `There is no past bug ${id}.`, 404);
        if (body.status !== 'fixed' && body.status !== 'open') throw new AgentError('BAD_INPUT', 'With id, give status: open or fixed.', 400);
        const status = body.status;
        return changeMemory(s, body, `Mark the bug "${old.title}" as ${status}`, 'it changes the list of past bugs', app, () => memory.putBug(app, { ...old, status }), { remembered: id });
      }
      const from = String(body.expected_from);
      if (!['story', 'business_rules', 'person'].includes(from)) throw new AgentError('BAD_INPUT', 'expected_from must be story, business_rules or person. A bug needs an expected result that does not come from the app.', 400);
      const bug: Bug = memory.makeBug({ title: text(body.text, 'text', 200), screen, expected: text(body.expected, 'expected', 300), actual: text(body.actual, 'actual', 300), expected_from: from, test: optional(body.test, 'test', 200) });
      return changeMemory(s, body, `Remember the bug: "${bug.title}"`, `expected "${bug.expected}", the app shows "${bug.actual}"`, app, () => memory.putBug(app, bug), { remembered: bug.id });
    }
    throw new AgentError('BAD_INPUT', 'what must be business_rule or past_bug.', 400);
  }
  async function forgetThis(s: Session, body: Body) {
    const app = appOf(s, body), id = text(body.id, 'id', 40);
    const old = memory.rules(app).find((r) => r.id === id)?.text ?? memory.bugs(app).find((b) => b.id === id)?.title;
    if (!old) throw new AgentError('NOT_FOUND', `There is no rule and no past bug ${id}.`, 404);
    return changeMemory(s, body, `Forget: "${mask(old)}"`, 'it is taken out of the memory of this app', app, () => memory.drop(app, id), { forgotten: id });
  }
  async function suggestCases(s: Session, body: Body) {
    const app = appOf(s, body), named = optional(body.screen, 'screen', 200);
    let name = named;
    if (!name) {
      const { serial } = locked(s);
      notRecording(serial);
      const l = await withPhone(serial, 'Reading the screen', (phone) => take(phone, app, false));
      if (l.otherApp) throw new AgentError('OTHER_APP', `Another app (${l.otherApp}) is in front. Open the app under test, or give "screen".`);
      s.screen = l.seen;
      name = screenName(l.nodes, l.masked, l.activity, l.seen.size);
    }
    const all = memory.screens(app), found = all.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!found) throw new AgentError('NO_SCREEN', `Vortex has not seen a screen "${name}" of this app. ${all.length ? `Known: ${all.slice(0, 40).map((x) => x.name).join(', ')}.` : 'Open it and call get_screen.'}`, 404);
    const tests = testsOf(d.recorder.outDir(), app);
    return {
      screen: found.name, last_seen: found.last_seen, ...suggest({ screen: found, tests, rules: memory.rules(app), bugs: memory.bugs(app), flaky: memory.flaky(app) }), tests_read: tests.length,
      note: 'These are gaps, not cases. Turn them into cases. Take every expected result from the story, the business rules or the person, and ask when there is none. If the app differs, report a POSSIBLE APP BUG. "#" in an id stands for a number. Vortex knows only what was on the screen while an AI looked; scroll to see more.',
    };
  }

  async function job(s: Session, body: Body) {
    const id = text(body.job_id, 'job_id', 80), long = longJobs.get(id);
    if (long?.session === s.id) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([long.done, new Promise((done) => { timer = setTimeout(done, Math.min(MAX_JOB_WAIT_MS, Math.max(0, (body.wait_seconds === undefined ? 25 : Number(body.wait_seconds) || 0) * 1000))); })]).finally(() => clearTimeout(timer));
      if (long.error) return { job_id: id, finished: true, test: long.test, verdict: 'COULD NOT RUN', verified: false, reasons: [long.error] };
      return long.result ? { job_id: id, finished: true, ...long.result } : { job_id: id, finished: false, test: long.test, status: 'running', now: long.phase, note: 'Still running. Call get_job with this job_id.' };
    }
    if (!s.jobs.has(id) || !d.runner.has(id)) throw new AgentError('NO_JOB', 'There is no such job in this session.', 404);
    const wait = Math.min(MAX_JOB_WAIT_MS, Math.max(0, (body.wait_seconds === undefined ? 25 : Number(body.wait_seconds) || 0) * 1000));
    let timer: NodeJS.Timeout | undefined;
    const r = await Promise.race([d.runner.wait(id), new Promise<null>((done) => { timer = setTimeout(() => done(null), wait); })]).finally(() => clearTimeout(timer));
    const state = d.runner.get(id);
    if (!r) return { job_id: id, status: state.status, test: state.label, finished: false, last_output: mask(state.output.slice(-600)), note: 'Still running. Call get_job with this job_id.' };
    const safe = (v: string | null | undefined) => (v ? mask(v) : v ?? null);
    return {
      job_id: id, finished: true, test: state.label, status: r.status, summary: safe(r.summary), tests: r.tests, ...(r.fallbacks?.length ? { fallback_used: r.fallbacks.map((x) => mask(x)), fallback_note: 'These steps did not find their control with the first locator. Tell the person, and correct the test.' } : {}), seconds: Math.round(r.durationMs / 100) / 10,
      ...(r.simulated ? { practice_mode: 'Ran on a simulated phone. This says nothing about a real phone.' } : {}),
      failed: r.failed.map((f) => ({ step: safe(f.step), message: safe(f.message), likely_cause: f.diagnosis ? { title: safe(f.diagnosis.title), hint: safe(f.diagnosis.hint), ...(f.diagnosis.expected !== undefined ? { expected: safe(f.diagnosis.expected), actual: safe(f.diagnosis.actual) } : {}), ...(f.diagnosis.evidence ? { evidence: f.diagnosis.evidence.map((x) => mask(x)) } : {}) } : null })),
      pictures: r.artifacts.length, report_folder: state.dir,
      ...(r.status === 'error' || r.status === 'no-tests' ? { last_output: mask(state.output.slice(-1500)) } : {}),
      note: r.artifacts.length ? 'Pictures of a test run are not shown here, because Vortex cannot check them for private data. The person can open them in the Vortex window under Results.' : null,
    };
  }

  // ---- the person's window ----
  function windowView() {
    return {
      sessions: sessions.list().map((s) => ({ id: s.id, client: s.client, serial: s.serial, app: s.app })),
      approvals: approvals.waiting().map(({ id, client, kind, what, because, why, app, serial }) => ({ id, client, kind, what, because, why, app, serial })),
      recording: recording && { id: recording.id, client: recording.client, name: recording.name, app: recording.app, serial: recording.serial, status: recording.status },
      showUnreadable: settings().showUnreadable,
      conditions: conditions.pending().map((serial) => ({ serial, active: conditions.active(serial) })),
      acted: acted.serial === d.recorder.serial() ? acted.count : 0,
      screen: d.recorderScreen(),
    };
  }
  async function fromWindow(op: string, req: IncomingMessage, body: Body): Promise<unknown> {
    if (req.headers['x-vortex-window'] !== windowToken) throw new AgentError('NOT_THE_WINDOW', 'Only the Vortex window can do this. Reload it if it was open before Vortex restarted.', 403);
    if (op === 'poll') {
      windowState = { at: Date.now(), visible: body.visible === true, steps: Number(body.steps) || 0 };
      return windowView();
    }
    if (op === 'decide') { const a = approvals.decide(String(body.id), body.allow === true); d.log('[ai]', `${a.state === 'allowed' ? 'allowed' : 'not allowed'}: ${a.what}`); return windowView(); }
    if (op === 'recorded') return { ...receive(body), ...windowView() };
    if (op === 'cancel-recording') { recording = null; for (const f of delivered.splice(0)) f(); return windowView(); }
    if (op === 'release') { const s = sessions.list().find((x) => x.id === body.id); if (s) release(s); return windowView(); }
    if (op === 'normal') {
      const serial = String(body.serial);
      const r = await withPhone(serial, 'Bringing the phone back to normal', () => conditions.restore(serial));
      if (r.failed.length) throw new AgentError('NOT_BACK', r.needsPerson ?? r.failed.map((f) => f.why).join(' '));
      return windowView();
    }
    if (op === 'show-unreadable') {
      const app = assertPackage(String(body.app)), now = new Set(settings().showUnreadable);
      if (body.show === true) now.add(app); else now.delete(app);
      atomicWrite(settingsFile, JSON.stringify({ showUnreadable: [...now] }, null, 2));
      return windowView();
    }
    throw new AgentError('NOT_FOUND', 'not found', 404);
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL, json: Json, readBody: (req: IncomingMessage) => Promise<Body>): Promise<boolean> {
    if (!url.pathname.startsWith('/api/agent/')) return false;
    try {
      const op = url.pathname.slice('/api/agent/'.length);
      if (req.method === 'GET' && op === 'about') { json(res, 200, { vortex: true, api: AGENT_API, mock: d.mock, url: d.url }); return true; }
      if (req.method !== 'POST') { json(res, 404, { error: 'not found' }); return true; }
      const body = await readBody(req);
      if (op.startsWith('window/')) { json(res, 200, await fromWindow(op.slice(7), req, body)); return true; }
      if (op === 'hello') { const s = sessions.open(String(body.client ?? '')); json(res, 200, { session: s.id, api: AGENT_API }); return true; }
      const s = session(body);
      const ops: Record<string, () => unknown> = {
        ping: () => ({}),
        bye: () => { release(s); sessions.close(s.id); return {}; },
        devices: () => listDevices(s), lock: () => lock(s, body), release: () => release(s),
        screen: () => screen(s, body), action: () => act(s, body), logs: () => logs(s),
        check: () => evidence.check(s, body), compare: () => evidence.compareScreens(s, body), condition: () => evidence.setCondition(s, body),
        'recording/start': () => startRecording(s, body), 'recording/stop': () => stopRecording(s), recording: () => getRecording(body),
        generate: () => generate(s, body), locators: () => locators(s, body), run: () => runTest(s, body), verify: () => verifyTest(s, body), job: () => job(s, body),
        memory: () => readMemory(s, body), remember: () => rememberThis(s, body), forget: () => forgetThis(s, body), suggest: () => suggestCases(s, body),
      };
      if (!Object.hasOwn(ops, op)) throw new AgentError('NOT_FOUND', 'not found', 404);
      json(res, 200, await ops[op]());
    } catch (e) {
      const err = e as Error & { code?: string; httpStatus?: number };
      json(res, err.httpStatus ?? 500, { error: mask(redact(err.message)).slice(0, 2000), code: err.code ?? 'FAILED' });
    }
    return true;
  }

  // A client that vanished must not leave its recording or its questions behind.
  const tidy = setInterval(() => {
    const live = new Set(sessions.list().map((s) => s.id));
    if (recording && !live.has(recording.session) && !windowOpen()) recording = null;
    for (const a of approvals.waiting()) if (!live.has(a.session)) approvals.drop(a.session);
    void bringBackAll();
  }, 10_000);
  const first = setTimeout(() => void bringBackAll(), 1500); // left over from before a restart
  first.unref();
  tidy.unref();

  return {
    handle, windowToken,
    /** Nobody is connected and nobody looks: a Vortex that an AI client started may end. */
    idle: () => !sessions.list().length && Date.now() - windowState.at > 120_000 && !d.runner.active().length && !recording,
    /** Before Vortex stops: no phone stays offline or locked. */
    async close() {
      clearInterval(tidy); clearTimeout(first);
      for (const serial of conditions.pending()) await Promise.race([conditions.restore(serial).catch(() => {}), new Promise((r) => setTimeout(r, 15_000).unref())]);
    },
  };
}

export type Agent = ReturnType<typeof createAgent>;
