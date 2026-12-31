// MobileWright TypeScript generation from the shared recording model: Plain (one standalone spec) and
// POM (pages, fixtures, data and a spec that reads like the recorded flow).
//
// Written against @mobilewright/test 1.6.0 and checked against its type definitions and runner:
//  - getByText / getByLabel match EXACTLY by default, so `.nth(i)` uses the position among exact matches;
//  - checks use the retrying matchers (toBeHidden, toBeDisabled, toHaveText, toContainText, toBeChecked,
//    toBeSelected, toHaveCount, and `.not`), never one-shot reads;
//  - coordinate long-press / double-tap use screen.longPress / screen.doubleTap;
//  - hardware keys are limited to MobileWright's HardwareButton values.
// Anything that cannot be expressed is a validation issue; nothing is written as a placeholder.
//
// The legacy single-file format (src/codegen.js) is unchanged and still available.

import { readFileSync } from 'node:fs';
import { afterScreen, camel, dataKey, PageRegistry, pascal, type MethodKind, type PagePlan, type PageLocator } from '../../model/pages.ts';
import { describeCondition, describeEvent, isCoordinateEvent, swipeGeometry, type GeneratedFile, type GenerationIssue } from '../../model/output.ts';
import { DEFAULT_CONDITION_WAIT_MS, DEFAULT_LOOP_LIMIT, isControl, validateBlocks, validateScenarios } from '../../model/recording.ts';
import type { AssertionKind, LocatorParts, NetworkRule, RecordedEvent, Recording, WebViewRef } from '../../model/recording.ts';
import { contentTypeOf } from '../../../public/network-tools.js';
import { validateAdbArgs, adbTransportArgs, adbTimeout } from '../../../public/adb-tools.js';

export const MW_FORMAT = 'vortex-mobilewright v2';
export const MW_VERIFIED_WITH = '@mobilewright/test 1.6.0';

export const HARDWARE_BUTTONS = ['HOME', 'BACK', 'POWER', 'VOLUME_UP', 'VOLUME_DOWN', 'ENTER', 'DPAD_UP', 'DPAD_DOWN', 'DPAD_LEFT', 'DPAD_RIGHT', 'DPAD_CENTER', 'APP_SWITCH', 'LOCK'];
const KEY_ALIASES: Record<string, string> = { RECENT: 'APP_SWITCH', RECENTS: 'APP_SWITCH' };

export const ts = (s: string) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n').replace(/[\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16)) + "'";
const oneLine = (s: string) => s.replace(/\r?\n/g, ' ').replace(/\*\//g, '* /');

/** MobileWright locator expression on `root` ('screen' or 'this.screen'). */
export function mwLocator(parts: LocatorParts | null | undefined, pkg: string, root: string): { code: string } | { error: string } {
  if (!parts) return { error: 'this step has no locator details (recorded by an older version). Delete it and record it again.' };
  if (parts.by === 'css' || parts.by === 'xpath') {
    if (!parts.value) return { error: 'empty WebView selector' };
    if (parts.frames?.length) return { error: `the element is inside an iframe (${parts.frames.join(' > ')}); Vortex exports currently support top-level WebView locators only. Pick an exposed native control or record an explicit coordinate action.` };
    const sel = ts(parts.by === 'xpath' ? `xpath=${parts.value}` : parts.value);
    // MobileWright declares page.locator() as Playwright's Locator, but expect() is typed for MobileWebViewLocator,
    // which is what page.locator() returns at run time; the cast keeps TypeScript in line with the runtime.
    return { code: root === 'web' ? `webLocator(web, ${sel})` : `${root}.locator(${sel}) as unknown as MobileWebViewLocator` };
  }
  const idE = (v: string) => (v.startsWith(pkg + ':id/') ? `id(${ts(v.slice(pkg.length + 4))})` : ts(v));
  const simple = (by: string, v: string, base: string) => (by === 'id' ? `${base}.getByTestId(${idE(v)})` : by === 'type' ? `${base}.getByType(${ts(v)})` : by === 'label' ? `${base}.getByLabel(${ts(v)})` : `${base}.getByText(${ts(v)})`);
  if (parts.by === 'scoped') {
    if (!parts.container || !parts.anchorText) return { error: 'incomplete list-row locator' };
    let code = `${root}.getByTestId(${idE(parts.container)}).filter({ has: ${root}.getByText(${ts(parts.anchorText)}) })`;
    if (parts.inner) code = simple(parts.inner.by, parts.inner.value, code);
    return { code };
  }
  const v = parts.value ?? '';
  if (!v) return { error: 'empty locator value' };
  let code = simple(parts.by, v, root);
  if (parts.index !== undefined) {
    if (!Number.isInteger(parts.index) || parts.index < 0) return { error: 'the element position could not be determined exactly; pick a more specific element' };
    code += `.nth(${parts.index})`;
  }
  return { code };
}

/** Screens that took longer than this while recording get more than MobileWright's default 5 s wait. */
const SLOW_SETTLE_MS = 3000;
/** After a slow answer the app still has to draw it. */
const SLOW_ANSWER_EXTRA_MS = 10_000;
/** How long a step marked "Skip if not shown" waits for its element. */
const OPTIONAL_WAIT_MS = 3000;

/**
 * Upper limit for waits that follow a slow screen: three times the recorded time, from 10 to 30 s; 0 = runner default.
 * Waits end as soon as the condition holds, so a generous limit costs time only when the step fails.
 */
export function slowWait(settleMs: number | null | undefined): number {
  if (!settleMs || settleMs <= SLOW_SETTLE_MS) return 0;
  return Math.min(30_000, Math.max(10_000, Math.ceil((settleMs * 3) / 1000) * 1000));
}

/** `{ timeout: 18_000 }` (after `lead`), or nothing when the runner default applies. */
const timeoutArg = (ms: number, lead = '') => (ms ? `${lead}{ timeout: ${ms / 1000}_000 }` : '');

function matcher(kind: AssertionKind, expected: string | number | undefined, L: string, parameter?: string, wait = 0): { line: string } | { error: string } {
  const exp = expected ?? '';
  const only = timeoutArg(wait);
  const after = timeoutArg(wait, ', ');
  switch (kind) {
    case 'visible': return { line: `await expect(${L}).toBeVisible(${only});` };
    case 'hidden': return { line: `await expect(${L}).toBeHidden(${only});` };
    case 'enabled': return { line: `await expect(${L}).toBeEnabled(${only});` };
    case 'disabled': return { line: `await expect(${L}).toBeDisabled(${only});` };
    case 'text': return { line: `await expect(${L}).toHaveText(${parameter ?? ts(String(exp))}${after});` };
    case 'contains': return { line: `await expect(${L}).toContainText(${parameter ?? ts(String(exp))}${after});` };
    case 'checked': return { line: `await expect(${L}).toBeChecked(${only});` };
    case 'unchecked': return { line: `await expect(${L}).not.toBeChecked(${only});` };
    case 'selected': return { line: `await expect(${L}).toBeSelected(${only});` };
    case 'unselected': return { line: `await expect(${L}).not.toBeSelected(${only});` };
    case 'count': {
      if (parameter) return { line: `await expect(${L}).toHaveCount(${parameter}${after});` };
      const c = Number(exp);
      if (!Number.isInteger(c) || c < 0) return { error: `count check needs a whole number, got "${String(exp)}"` };
      return { line: `await expect(${L}).toHaveCount(${c}${after});` };
    }
    default: return { error: `the "${String(kind)}" check is not supported` };
  }
}

// ---- event emitter shared by Plain and POM -----------------------------------------------------

/** `screen.getByWebView(...)` for the WebView a step was recorded in. */
export function webViewExpr(w: WebViewRef | null, pkg: string, root = 'screen'): string {
  if (w?.testId) return `${root}.getByWebView({ testId: ${w.testId.startsWith(pkg + ':id/') ? `id(${ts(w.testId.slice(pkg.length + 4))})` : ts(w.testId)} })`;
  if (w && w.count > 1) return `${root}.getByWebView().nth(${w.index})`;
  return `${root}.getByWebView()`;
}

interface Style {
  /** Locator expression for WebView checks. */
  webLoc(screen: string, parts: LocatorParts | null | undefined, title: string): { code: string } | { error: string };
  /** Statement for a WebView action. */
  webAct(kind: 'tap' | 'fill' | 'scroll_to', screen: string, parts: LocatorParts, title: string, o: { checkFirst: boolean; value: string | null; mask?: boolean; wait?: number }): string;
  /** Lines at the start of a WebView block (after `const web = ...`). */
  webOpen(blockLines: string[]): string[];
  /** Locator expression for checks. */
  loc(screen: string, parts: LocatorParts | null | undefined, title: string): { code: string } | { error: string };
  /** Statement for a locator-based action. */
  act(kind: MethodKind, screen: string, parts: LocatorParts, title: string, o: { checkFirst: boolean; fallback: { x: number; y: number } | null; value: string | null; mask?: boolean; wait?: number }): string;
  /** Expression for the typed value of an event. */
  value(e: RecordedEvent, screen: string, parts: LocatorParts, title: string): string;
}

/** Without launch values the line and the file stay as they were. */
const launchLine = (rec: Recording) => (rec.app.launchValues ? 'await device.launchApp(bundleId, { args: launchValues });' : 'await device.launchApp(bundleId);');
const launchConst = (rec: Recording) => (rec.app.launchValues
  ? ['// The app gets these each time the test starts it (string extras of its start intent).', 'const launchValues = {', ...Object.entries(rec.app.launchValues).map(([name, value]) => `  ${ts(name)}: ${ts(value)},`), '};']
  : []);

interface Ctx {
  pkg: string;
  /** The line that starts the app. */
  launch: string;
  size: { width: number; height: number } | null;
  issues: GenerationIssue[];
  variant: 'plain' | 'pom';
  uses: Set<'tapOrAt' | 'secret' | 'sleep' | 'webLocator' | 'coordinateGuard' | 'adbCommand' | 'visualTap' | 'condition' | 'fallback'>;
  /** Wait limit (ms) carried over from a slow screen until the next element action; 0 = runner default. */
  wait: number;
  /** The least wait limit (ms) while a "slow answer" step is active: the screen cannot be ready before the answer is. */
  slowNetwork: number;
  /** The spec uses `id(...)` outside page objects (WebView selection by resource-id). */
  usesId?: boolean;
}

/** Actions that wait for their element before acting, so a slow screen is behind them once they ran. */
const ELEMENT_ACTIONS = new Set(['tap', 'longpress', 'doubletap', 'type', 'clear']);

/**
 * The wait limit for the next step. Checks, key presses and swipes do not prove that the whole screen is ready (a native
 * bar can appear long before a WebView next to it), so the limit stays until an element action has run.
 */
function nextWait(e: RecordedEvent, wait: number): number {
  const own = slowWait(e.observations.settleMs);
  const waited = ELEMENT_ACTIONS.has(e.action.type) && !e.visualTarget && !isCoordinateEvent(e)
    && !(e.action.type === 'tap' && e.tapStyle === 'both'); // a tap with a fallback position does not wait
  return waited ? own : Math.max(wait, own);
}

function webEventLines(e: RecordedEvent, ctx: Ctx, S: Style): string[] {
  const n = e.seq;
  const out = [`// ${n}. ${oneLine(describeEvent(e))} (web)`];
  const issue = (message: string) => ctx.issues.push({ framework: 'mobilewright', variant: ctx.variant, step: n, message });
  const scr = e.screen.name;
  const parts = e.target?.parts ?? null;
  const L = S.webLoc(scr, parts, e.title);
  if ('error' in L) {
    issue(L.error);
    return out;
  }
  const a = e.action;
  switch (a.type) {
    case 'tap':
      out.push(S.webAct('tap', scr, parts!, e.title, { checkFirst: e.preCheck, value: null, wait: ctx.wait }));
      break;
    case 'type':
      if (e.input?.secretEnv) ctx.uses.add('secret');
      out.push(S.webAct('fill', scr, parts!, e.title, { checkFirst: e.preCheck, value: scenarioValue(e) ?? S.value(e, scr, parts!, e.title), mask: Boolean(e.input?.secretEnv), wait: ctx.wait }));
      break;
    case 'scroll_to':
      out.push(S.webAct('scroll_to', scr, parts!, e.title, { checkFirst: false, value: null }));
      break;
    case 'clear':
      out.push(`await ${L.code}.fill('');`);
      break;
    case 'wait_enabled':
      out.push(`await expect(${L.code}).toBeEnabled(${timeoutArg(ctx.wait)});`);
      break;
    case 'wait_visible':
    case 'wait_hidden':
      out.push(`await expect(${L.code}).${a.type === 'wait_visible' ? 'toBeVisible' : 'toBeHidden'}(${timeoutArg(ctx.wait)});`);
      break;
    case 'assert': {
      if (!e.check) break;
      if (e.check.kind === 'selected' || e.check.kind === 'unselected') {
        issue('MobileWright WebView locators have no selected check; use checked/unchecked or a text check');
        break;
      }
      const m = matcher(e.check.kind, e.check.expected, L.code, scenarioValue(e), ctx.wait);
      if ('error' in m) issue(m.error);
      else out.push(m.line);
      break;
    }
    default:
      issue(`"${a.type}" is not available for WebView elements: record it on the native screen instead`);
  }
  for (const pa of e.post) {
    const pl = S.webLoc(scr, pa.target.parts, pa.title);
    const m = 'error' in pl ? pl : matcher(pa.kind, pa.expected, pl.code, undefined, Math.max(slowWait(e.observations.settleMs), ctx.slowNetwork));
    if ('error' in m) issue(`suggested check on "${pa.title || 'element'}": ${m.error}`);
    else out.push(m.line);
  }
  return out;
}

/** Statements that decide what the app gets back (device.route). The newest matching route answers first. */
function networkLines(rule: NetworkRule): string[] {
  const requests = rule.address ? `(url) => url.href.includes(${ts(rule.address)})` : `'**/*'`;
  const end = rule.once ? ', { times: 1 });' : ');';
  const one = (answer: string) => [`await device.route(${requests}, (route) => ${answer}${end}`];
  switch (rule.answer) {
    case 'offline': return one(`route.abort('internetdisconnected')`);
    case 'error': return one(`route.fulfill({ status: ${rule.status ?? 500} })`);
    case 'reply': return one(`route.fulfill({ status: ${rule.status ?? 200}, contentType: ${ts(contentTypeOf(rule.body ?? ''))}, body: ${ts(rule.body ?? '')} })`);
    case 'slow': return [`await device.route(${requests}, async (route) => {`, `  await new Promise((resolve) => setTimeout(resolve, ${rule.seconds ?? 5}_000));`, '  await route.fallback();', `}${end}`];
  }
}

function eventLines(e: RecordedEvent, ctx: Ctx, S: Style): string[] {
  const lines = stepLines(e, ctx, S);
  if (e.action.type === 'network' && e.action.network?.answer === 'slow') ctx.slowNetwork = Math.max(ctx.slowNetwork, (e.action.network.seconds ?? 5) * 1000 + SLOW_ANSWER_EXTRA_MS);
  if (e.action.type === 'network_reset') ctx.slowNetwork = 0;
  ctx.wait = Math.max(ctx.wait, ctx.slowNetwork);
  return lines;
}

function stepLines(e: RecordedEvent, ctx: Ctx, S: Style): string[] {
  const emit = (x: RecordedEvent) => (x.context === 'WEBVIEW' ? webEventLines(x, ctx, S) : nativeEventLines(x, ctx, S));
  const L = e.optional && (e.context === 'WEBVIEW' ? S.webLoc : S.loc)(e.screen.name, e.target?.parts, e.title);
  if (!L || 'error' in L) {
    const lines = emit(e); // reports a locator error itself
    ctx.wait = nextWait(e, ctx.wait);
    return lines;
  }
  // "Skip if not shown": the test just looked for the element, so it is not checked a second time
  const wait = Math.max(OPTIONAL_WAIT_MS, ctx.wait);
  const [note, ...rest] = emit({ ...e, preCheck: false }).flatMap((l) => l.split('\n'));
  ctx.wait = Math.max(ctx.wait, slowWait(e.observations.settleMs)); // a skipped step waited for nothing
  return [note, `if (await ${L.code}.isVisible({ timeout: ${wait / 1000}_000 })) {`, ...rest.map((l) => (l ? '  ' + l : l)), '}'];
}

function nativeEventLines(e: RecordedEvent, ctx: Ctx, S: Style): string[] {
  const n = e.seq;
  const out = [`// ${n}. ${oneLine(describeEvent(e))}`];
  const issue = (message: string) => ctx.issues.push({ framework: 'mobilewright', variant: ctx.variant, step: n, message });
  const T = e.target;
  const coordTarget = !T || T.kind === 'coordinate';
  const scr = e.screen.name;
  const parts = coordTarget ? null : T!.parts;
  const L = coordTarget ? null : S.loc(scr, parts, e.title);
  const need = (): string | null => {
    if (L && 'code' in L) return L.code;
    issue(L && 'error' in L ? L.error : 'this step needs an element locator, but the element has none');
    return null;
  };
  const p = e.position;
  const ratio = (x: number, y: number) => (ctx.size ? ` (${(x / ctx.size.width).toFixed(3)}, ${(y / ctx.size.height).toFixed(3)}) of ${ctx.size.width}x${ctx.size.height}` : '');
  const a = e.action;
  /** With a fallback (tests written through the MCP server): the second way is used only when the first finds nothing, and reported. */
  const orElse = (usual: string, action: string): string[] => {
    const second = T?.fallback, first = L && 'code' in L ? L.code : null;
    if (!second || !first) return [usual];
    const other = second === 'position' ? null : mwLocator(second, ctx.pkg, 'screen');
    if ((other && 'error' in other) || (!other && !p)) return [usual];
    ctx.uses.add('fallback');
    if (other && /\bid\(/.test(other.code)) ctx.usesId = true;
    if (!other) ctx.uses.add('coordinateGuard');
    const names = `${plainName(parts!)} was not found; used ${second === 'position' ? 'the recorded position' : plainName(second as LocatorParts)}`;
    return [
      `if (await vortexFallback(${first}, ${other ? other.code : 'null'}, ${n}, ${ts(names)}, ${Math.max(5000, ctx.wait)})) {`,
      ...(other ? [`  await ${other.code}.${action};`] : ['  await assertCoordinateScreen(screen);', `  await screen.${action.replace('()', '')}(${p!.x}, ${p!.y});`]),
      '} else {', ...usual.split('\n').map((l) => '  ' + l), '}',
    ];
  };

  switch (a.type) {
    case 'tap':
    case 'longpress':
    case 'doubletap': {
      if (e.visualTarget) {
        if (a.type !== 'tap' || !/^assets\/templates\/[A-Za-z0-9_-]{1,80}\.png$/.test(e.templateRef || '')) {
          issue('invalid visual tap or missing crop');
          break;
        }
        ctx.uses.add('visualTap');
        const prefix = ctx.variant === 'plain' ? '../../' : '../../../';
        out.push(`await tapVisualTarget(screen, readFileSync(resolve(dirname(test.info().file), ${ts(prefix + e.templateRef)})), ${JSON.stringify(e.visualTarget)});`);
        break;
      }
      if (!coordTarget && !(L && 'code' in L)) {
        need();
        break;
      }
      const coord = isCoordinateEvent(e);
      if (coord) {
        if (!p) {
          issue('no recorded position for this step');
          break;
        }
        ctx.uses.add('coordinateGuard');
        out.push('await assertCoordinateScreen(screen);');
        const fn = { tap: 'tap', longpress: 'longPress', doubletap: 'doubleTap' }[a.type];
        const why = coordTarget ? `unlabeled element at${ratio(p.x, p.y) || ' the recorded position'}` : `coordinate style chosen${ratio(p.x, p.y)}`;
        out.push(`await screen.${fn}(${p.x}, ${p.y}); // ${why}${e.templateRef ? `; template image: ${e.templateRef}` : ''}`);
        break;
      }
      const kind = a.type as MethodKind;
      const both = a.type === 'tap' && e.tapStyle === 'both';
      if (both && !p) {
        issue('name-with-fallback tap needs the recorded position; switch the step to "Name only"');
        break;
      }
      if (T!.warnings.length) out.push(`// note: ${oneLine(T!.warnings[0])}`);
      if (both) {ctx.uses.add('tapOrAt');ctx.uses.add('coordinateGuard');}
      out.push(...orElse(S.act(kind, scr, parts!, e.title, { checkFirst: e.preCheck, fallback: both ? p : null, value: null, wait: ctx.wait }), { tap: 'tap()', longpress: 'longPress()', doubletap: 'doubleTap()' }[a.type]));
      break;
    }
    case 'type': {
      if (coordTarget) {
        issue('MobileWright can only fill an input element, and none was found where you clicked. Record the Type step on the input field itself.');
        break;
      }
      if (!need()) break;
      if (e.input?.secretEnv) ctx.uses.add('secret');
      if (T!.warnings.length) out.push(`// note: ${oneLine(T!.warnings[0])}`);
      const value = scenarioValue(e) ?? S.value(e, scr, parts!, e.title);
      out.push(...orElse(S.act('fill', scr, parts!, e.title, { checkFirst: e.preCheck, fallback: null, value, mask: Boolean(e.input?.secretEnv), wait: ctx.wait }), `fill(${value}${e.input?.secretEnv ? ', { mask: true }' : ''})`));
      break;
    }
    case 'adb_command': {
      let args:string[];
      let timeout:number;
      try{args=validateAdbArgs(a.commandArgs);timeout=adbTimeout(a.timeoutMs);}catch{issue('invalid ADB command arguments or timeout');break;}
      if(e.input?.secretEnv&&(!Number.isInteger(a.secretIndex)||a.secretIndex!<0||a.secretIndex!>=args.length)){issue('invalid sensitive ADB argument index');break;}
      ctx.uses.add('adbCommand');
      if(e.input?.secretEnv)ctx.uses.add('secret');
      const secretArgs=(e.input?.secretEnv?`, ${a.secretIndex}, ${S.value(e,scr,{by:'type',value:'adb command'},e.title)}`:timeout!==15000?', undefined, undefined':'')+(timeout!==15000?`, ${timeout}`:'');
      out.push(`await adbCommand(${JSON.stringify(args)}${secretArgs});`);
      break;
    }
    case 'type_focused': {
      if (e.input?.secretEnv) ctx.uses.add('secret');
      out.push('// Appends to the focused field. Focus the intended input before this step.');
      out.push(`await device.driver.typeText(${scenarioValue(e) ?? S.value(e, scr, {by:'type',value:'focused input'}, e.title)});`);
      break;
    }
    case 'swipe': {
      const g = swipeGeometry(e);
      if (g) {
        out.push(`await screen.swipe(${ts(g.direction)}, { distance: ${g.distance}, startX: ${g.startX}, startY: ${g.startY}${g.durationMs ? `, duration: ${g.durationMs}` : ''} });`);
      } else if (a.direction && Number.isFinite(a.distance)) {
        out.push(`await screen.swipe(${ts(a.direction)}, { distance: ${a.distance} }); // recorded before start points were stored: starts at the screen centre`);
      } else issue('the swipe has no recorded direction or distance');
      break;
    }
    case 'scroll_to':
      if (coordTarget) {
        issue('there is nothing to scroll to because the element has no locator. Record a Swipe instead.');
        break;
      }
      if (!need()) break;
      out.push(S.act('scroll_to', scr, parts!, e.title, { checkFirst: false, fallback: null, value: null }));
      break;
    case 'press': {
      const raw = String(a.key ?? '').toUpperCase();
      const key = KEY_ALIASES[raw] ?? raw;
      if (!HARDWARE_BUTTONS.includes(key)) {
        issue(`the "${raw}" key is not a MobileWright hardware button (${HARDWARE_BUTTONS.join(', ')})`);
        break;
      }
      out.push(`await screen.pressButton(${ts(key)});`);
      break;
    }
    case 'wait_visible':
    case 'wait_hidden': {
      const c = need();
      if (c) out.push(`await expect(${c}).${a.type === 'wait_visible' ? 'toBeVisible' : 'toBeHidden'}(${timeoutArg(ctx.wait)});`);
      break;
    }
    case 'clear': {
      const c = need();
      if (c) out.push(...(e.preCheck ? [`await expect(${c}).toBeVisible(${timeoutArg(ctx.wait)});`] : []), `await ${c}.clear(${e.preCheck ? '' : timeoutArg(ctx.wait)});`);
      break;
    }
    case 'wait_enabled': {
      const c = need();
      if (c) out.push(`await expect(${c}).toBeEnabled(${timeoutArg(ctx.wait)});`);
      break;
    }
    case 'hide_keyboard':
      issue('Vortex does not yet export a dedicated hide-keyboard action. Record "Back" instead if that closes the keyboard in your app.');
      break;
    case 'launch_app':
      out.push(ctx.launch, 'appClosed = false;');
      break;
    case 'close_app':
      out.push('await device.terminateApp(bundleId);', 'appClosed = true;');
      break;
    case 'deep_link':
      if (!a.url) issue('the deep link has no URL');
      else out.push(`await device.openUrl(${ts(a.url)});`);
      break;
    case 'network':
      if (!a.network) issue('the fake server answer has no settings; open the step and choose them again');
      else out.push(...networkLines(a.network));
      break;
    case 'network_reset':
      out.push('await device.unrouteAll();');
      break;
    case 'check_activity':
      issue('Vortex does not yet export native activity assertions. Check an element that only this screen shows.');
      break;
    case 'checkpoint': {
      const name = checkpointName(a.name);
      out.push(`await test.info().attach(${ts(`checkpoint-${name}`)}, { body: await screen.screenshot(), contentType: 'image/png' });`);
      break;
    }
    case 'sleep': {
      const ms = Number(a.ms) || 1000;
      out.push(`await new Promise((resolve) => setTimeout(resolve, ${ms})); // fixed wait recorded on purpose; a wait-for step is more reliable`);
      break;
    }
    case 'assert': {
      const c = need();
      if (!c || !e.check) {
        if (c) issue('the check has no kind');
        break;
      }
      const m = matcher(e.check.kind, e.check.expected, c, scenarioValue(e), ctx.wait);
      if ('error' in m) issue(m.error);
      else out.push(m.line);
      break;
    }
  }

  if (e.post.length) {
    out.push('// then:');
    for (const pa of e.post) {
      const pl = S.loc(afterScreen(e), pa.target.parts, pa.title);
      if ('error' in pl) {
        issue(`suggested check on "${pa.title || 'element'}": ${pl.error}`);
        continue;
      }
      const m = matcher(pa.kind, pa.expected, pl.code, undefined, Math.max(slowWait(e.observations.settleMs), ctx.slowNetwork));
      if ('error' in m) issue(`suggested check on "${pa.title || 'element'}": ${m.error}`);
      else out.push(m.line);
    }
  }
  if ((e.observations.settleMs ?? 0) > 3000) out.push(`// the screen took about ${((e.observations.settleMs ?? 0) / 1000).toFixed(1)} s to settle after this step`);
  return out;
}

const webKey = (e: RecordedEvent) => (e.context === 'WEBVIEW' ? JSON.stringify([e.webview?.testId ?? null, e.webview?.index ?? 0, e.webview?.url ?? null]) : null);

// ---- control flow ---------------------------------------------------------------------------

/** A condition is true when its check passes within `waitMs`; a missing element counts as false, never as a failure. */
const CONDITION_HELPER = [
  '// Control flow: true when the check passes within waitMs. A missing element counts as false.',
  'async function vortexCondition(check: () => Promise<boolean>, waitMs: number): Promise<boolean> {',
  '  const end = Date.now() + waitMs;',
  '  for (;;) {',
  '    try {',
  '      if (await check()) return true;',
  '    } catch {',
  '      // the element is not on screen (yet)',
  '    }',
  '    if (Date.now() >= end) return false;',
  '    await new Promise((resolve) => setTimeout(resolve, 250));',
  '  }',
  '}',
];

/** `vortexCondition(...)` call for a condition step, or `false` (with an issue) when it cannot be generated. */
function conditionExpr(e: RecordedEvent, ctx: Ctx, S: Style): string {
  const issue = (message: string) => ctx.issues.push({ framework: 'mobilewright', variant: ctx.variant, step: e.seq, message });
  const L = S.loc(e.screen.name, e.target?.parts ?? null, e.title);
  if (!('code' in L)) {
    issue(`condition: ${'error' in L ? L.error : 'this condition needs an element locator'}`);
    return 'false';
  }
  const l = L.code;
  const x = e.check?.expected;
  const visible = `(await ${l}.isVisible())`;
  let check: string;
  switch (e.check?.kind) {
    case 'visible': check = `${l}.isVisible()`; break;
    case 'hidden': check = `!${visible}`; break;
    case 'enabled': check = `${visible} && (await ${l}.isEnabled())`; break;
    case 'disabled': check = `${visible} && !(await ${l}.isEnabled())`; break;
    case 'checked': check = `${visible} && (await ${l}.isChecked())`; break;
    case 'unchecked': check = `${visible} && !(await ${l}.isChecked())`; break;
    case 'selected': check = `${visible} && (await ${l}.isSelected())`; break;
    case 'unselected': check = `${visible} && !(await ${l}.isSelected())`; break;
    case 'text': check = `${visible} && (await ${l}.getText()) === ${ts(String(x ?? ''))}`; break;
    case 'contains': check = `${visible} && (await ${l}.getText()).includes(${ts(String(x ?? ''))})`; break;
    case 'count': check = `(await ${l}.count()) === ${Number(x)}`; break;
    default:
      issue('condition: choose what to check');
      return 'false';
  }
  ctx.uses.add('condition');
  const wait = e.action.waitMs ?? DEFAULT_CONDITION_WAIT_MS;
  const fn = check.startsWith(`${l}.`) ? `() => ${check}` : `async () => ${check}`;
  return `await vortexCondition(${fn}, ${wait})`;
}

/** Statements for one control step. `open` lines raise the indent after them; `close` lines lower it before them. */
function controlLines(e: RecordedEvent, ctx: Ctx, S: Style, loopDepth: number): { close: boolean; lines: string[]; open: boolean; inner?: string[] } {
  const n = e.seq;
  const note = `// ${n}. ${oneLine(describeEvent(e))}`;
  const a = e.action;
  const pass = `pass${loopDepth + 1}`;
  switch (a.type) {
    case 'if':
      return { close: false, lines: [note, `if (${conditionExpr(e, ctx, S)}) {`], open: true };
    // Step comments of Else / Else if go inside the new branch: benchmark copies insert a timing mark before each step comment.
    case 'else_if':
      return { close: true, lines: [`} else if (${conditionExpr(e, ctx, S)}) {`], open: true, inner: [note] };
    case 'else':
      return { close: true, lines: ['} else {'], open: true, inner: [note] };
    case 'end':
      return { close: true, lines: ['}'], open: false };
    case 'repeat':
      return { close: false, lines: [note, `for (let ${pass} = 1; ${pass} <= ${a.times ?? 2}; ${pass}++) {`], open: true };
    case 'repeat_while': {
      const max = a.maxLoops ?? DEFAULT_LOOP_LIMIT;
      const cond = conditionExpr(e, ctx, S);
      const stop = a.until ? `if (${cond}) break;` : `if (!(${cond})) break;`;
      const what = `${e.title ? `"${oneLine(e.title)}" ` : ''}${describeCondition(e)}`;
      const msg = `Step ${n}: stopped after ${max} passes because ${what} ${a.until ? 'never became true' : 'stayed true'}.`;
      return { close: false, lines: [note, `for (let ${pass} = 0; ; ${pass}++) {`], open: true,
        inner: [stop, `if (${pass} === ${max}) throw new Error(${ts(msg)});`] };
    }
    case 'break':
      return { close: false, lines: [note, 'break;'], open: false };
    case 'fail':
      return { close: false, lines: [note, `throw new Error(${ts(`Step ${n}: ${a.message ?? 'failed'}`)});`], open: false };
    default:
      return { close: false, lines: [], open: false };
  }
}

function body(rec: Recording, ctx: Ctx, S: Style): string[] {
  validateBlocks(rec.events);
  const lines: string[] = [];
  let depth = 0;
  const loops: boolean[] = []; // per open block: true for a loop
  const pad = () => '  '.repeat(depth);
  const push = (l: string) => lines.push(l ? pad() + l : '');
  const evs = rec.events;
  for (let k = 0; k < evs.length; ) {
    if (isControl(evs[k].action.type)) {
      const c = controlLines(evs[k], ctx, S, loops.filter(Boolean).length);
      if (c.close) { depth--; loops.pop(); }
      c.lines.forEach(push);
      if (c.open) { depth++; loops.push(evs[k].action.type === 'repeat' || evs[k].action.type === 'repeat_while'); }
      (c.inner ?? []).forEach(push);
      k++;
      continue;
    }
    const key = webKey(evs[k]);
    if (!key) {
      for (const l of eventLines(evs[k], ctx, S).flatMap((x) => x.split('\n'))) {
        if (lines[lines.length - 1] === pad() + l && l.startsWith('await expect(')) continue; // identical consecutive checks only
        push(l);
      }
      k++;
      continue;
    }
    // a run of steps in the same WebView: one page attach, in its own block
    const first = evs[k];
    const block: string[] = [];
    while (k < evs.length && !isControl(evs[k].action.type) && webKey(evs[k]) === key) {
      for (const l of eventLines(evs[k], ctx, S).flatMap((x) => x.split('\n'))) {
        if (block[block.length - 1] === l && !l.startsWith('//')) continue;
        block.push(l);
      }
      k++;
    }
    if (/\bid\(/.test(webViewExpr(first.webview, ctx.pkg))) ctx.usesId = true;
    const w = first.webview;
    const identityGuard: string[] = [];
    if (w?.url) {
      try {
        const expected = new URL(w.url);
        identityGuard.push('const inspectedPageUrl = new URL(web.url());',
          `if (inspectedPageUrl.protocol !== ${ts(expected.protocol)} || inspectedPageUrl.origin !== ${ts(expected.origin)} || inspectedPageUrl.pathname !== ${ts(expected.pathname)}) throw new Error('WebView page differs from the recorded page. Inspect and record the intended context again.');`);
      } catch { ctx.issues.push({ framework: 'mobilewright', variant: ctx.variant, step: first.seq, message: 'Recorded WebView URL is invalid. Inspect the page again.' }); }
    }
    [`// WebView${w?.title ? `: ${oneLine(w.title)}` : ''}${w?.url ? ` (${oneLine(w.url)})` : ''}`, '{', `  const web = await ${webViewExpr(w, ctx.pkg)}.page();`, ...identityGuard.map(l => '  ' + l), ...S.webOpen(block).map((l) => '  ' + l), ...block.map((l) => (l ? '  ' + l : '')), '}'].forEach(push);
  }
  return lines;
}

const plainName = (p: LocatorParts) => `${p.by} "${String(p.value ?? p.anchorText ?? '').split(':id/').pop()}"`;
const FALLBACK_HELPER = [
  '// The second way to find a control. It is used only when the first way finds nothing, and never silently:',
  '// the result of the test names the step.',
  'async function vortexFallback(first: Locator, second: Locator | null, step: number, what: string, waitMs: number): Promise<boolean> {',
  '  if (await first.isVisible({ timeout: waitMs })) return false;',
  '  if (second && (await second.count()) !== 1) return false; // the step then fails with the usual message',
  '  const note = `Step ${step}: ${what}`;',
  "  test.info().annotations.push({ type: 'vortex-fallback', description: note });",
  '  console.log(`[vortex-fallback] ${note}`);',
  '  return true;',
  '}',
];

const TAP_OR_AT = [
  '// Fallback only if the locator is absent. A delivered tap error must propagate without another tap.',
  'async function tapOrAt(screen: Screen, target: Locator, x: number, y: number): Promise<void> {',
  '  if (await target.exists()) {',
  '    await target.tap();',
  '    return;',
  '  }',
  '  await assertCoordinateScreen(screen);',
  '  await screen.tap(x, y);',
  '}',
];

function visualFiles(variant: Ctx['variant']): GeneratedFile[] {
  return ['png', 'match', 'replay'].map(name => ({
    path: `mobilewright/${variant}/visual/${name}.ts`,
    content: readFileSync(new URL(`../../visual/${name}.ts`, import.meta.url), 'utf8')
      .replace(/from '(\.\/[a-z]+)\.ts'/g, "from '$1'"),
    framework: 'mobilewright', variant, role: 'support',
  }));
}

function visualImports(path: string): string[] {
  return [
    "import { readFileSync } from 'node:fs';",
    "import { dirname, resolve } from 'node:path';",
    `import { tapVisualTarget } from '${path}';`,
  ];
}

function coordinateGuard(size: Ctx['size'], exported=false): string[] {
  return [
    `${exported?'export ':''}async function assertCoordinateScreen(screen: Screen): Promise<void> {`,
    ...(!size?['  throw new Error("Recorded screen dimensions are missing. Re-record coordinate actions before replay.");']: [
      '  const png = await screen.screenshot({ format: "png", scale: 1 });',
      '  if (png.length < 24 || png.toString("ascii", 1, 4) !== "PNG") throw new Error("Cannot verify coordinate geometry: expected a PNG screenshot.");',
      `  if (png.readUInt32BE(16) !== ${size.width} || png.readUInt32BE(20) !== ${size.height}) throw new Error("Screen geometry changed from ${size.width}x${size.height}. Re-record the coordinate action; no tap was sent.");`,
    ]),
    '}',
  ];
}

const SECRET = [
  '// Sensitive input is never stored in the test: it is read from an environment variable at run time.',
  "function secret(name: string, context = ''): string {",
  '  const value = process.env[name];',
  "  if (!value) throw new Error(`Set the ${name} environment variable${context} to supply the sensitive input.`);",
  '  return value;',
  '}',
];

const ADB_HELPER = [
  "import { execFile } from 'node:child_process';",
  "import { promisify } from 'node:util';",
  'const execAdb = promisify(execFile);',
  adbTransportArgs.toString().replace('(args)', '(args: string[]): string[]').replace('value =>','(value: string) =>'),
  'async function adbCommand(args: string[], secretIndex?: number, secretValue?: string, timeoutMs = 15000): Promise<void> {',
  '  if (process.env.VORTEX_SIMULATED_ADB === "1") throw new Error("Raw ADB commands require a real selected device; simulated replay never contacts hardware.");',
  '  const serial = process.env.VORTEX_ADB_SERIAL;',
  '  if (!serial || !/^[A-Za-z0-9_.:@-]+$/.test(serial)) throw new Error("Set VORTEX_ADB_SERIAL to the selected Android transport serial before replay.");',
  '  const command = [...args];',
  '  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300000) throw new Error("ADB timeout must be 1000–300000 milliseconds.");',
  '  if (secretIndex !== undefined) {',
  '    if (!Number.isInteger(secretIndex) || secretIndex < 0 || secretIndex >= command.length || secretValue === undefined) throw new Error("Invalid sensitive ADB argument.");',
  '    command[secretIndex] = secretValue;',
  '  }',
  '  try {',
  '    const { stdout } = await execAdb("adb", ["-s", serial, ...adbTransportArgs(command)], { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: "buffer" });',
  '    if (stdout.length) await test.info().attach("ADB output", { body: stdout, contentType: "application/octet-stream" });',
  '  } catch { throw new Error("ADB command failed. Check its arguments, device connection and permissions."); }',
  '}',
];

/** Safe file-name part for a screenshot checkpoint. */
export const checkpointName = (n: string | undefined) => (String(n ?? 'checkpoint').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'checkpoint');

const WEB_LOCATOR = [
  '// An element inside the WebView. MobileWright declares page.locator() as returning Playwright\'s Locator, while',
  '// expect() is typed for its MobileWebViewLocator, which is what page.locator() returns at run time.',
  'const webLocator = (page: MobileWebViewPage, selector: string) => page.locator(selector) as unknown as MobileWebViewLocator;',
];

function header(rec: Recording, variant: string, size: Ctx['size']): string[] {
  return [
    `// ${oneLine(rec.name)}: recorded with Vortex Android Recorder (${variant}).`,
    `// Format: ${MW_FORMAT}, written for ${MW_VERIFIED_WITH}. Recording: ${rec.id}${size ? `; screen ${size.width}x${size.height}` : ''}.`,
  ];
}

// ---- Plain -----------------------------------------------------------------------------------

export interface MwOptions {
  caseSlug: string;
  size: { width: number; height: number } | null;
}

function scenarioValue(event: RecordedEvent): string | undefined {
  if (!event.scenarioKey) return undefined;
  const value = `scenario.values[${ts(event.scenarioKey)}]`;
  return event.input?.secretEnv ? `secret(${value}.env)` : value;
}

/** Register a separate test per row, sharing the generated action body and fixtures. */
function testDefinition(rec: Recording, fixtures: string, steps: string[]): string {
  validateScenarios(rec);
  const lines: string[] = [];
  let title = ts(rec.name);
  if (rec.scenarios) {
    const fields = Object.entries(rec.scenarios[0].values);
    const shape = fields.map(([key, value]) => `${ts(key)}: ${typeof value === 'object' ? '{ env: string }' : typeof value}`).join('; ');
    lines.push(`const scenarios: { name: string; values: { ${shape} } }[] = [`);
    for (const row of rec.scenarios) lines.push('  ' + JSON.stringify(row) + ',');
    lines.push('];', '');
    const fixedSecrets = new Set(rec.events.flatMap(event => !event.scenarioKey && event.input?.secretEnv ? [event.input.secretEnv] : []));
    for (const name of fixedSecrets) lines.push(`secret(${ts(name)});`);
    const secretFields = fields.filter(([, value]) => typeof value === 'object');
    if (secretFields.length) {
      lines.push('for (const scenario of scenarios) {');
      for (const [key] of secretFields) {
        lines.push(`  secret(scenario.values[${ts(key)}].env, ' for ' + scenario.name + ${ts(' (' + key + ')')});`);
      }
      lines.push('}', '');
    }
    lines.push('for (const scenario of scenarios) {');
    title += " + ' / ' + scenario.name";
  }
  const test = [`test(${title}, async ({ ${fixtures} }) => {`];
  if (rec.events.some((e) => slowWait(e.observations.settleMs))) test.push('  test.slow(); // slow screens while recording: allow three times the usual test time');
  else if (rec.events.some((e) => e.action.type === 'network')) test.push('  test.slow(); // connecting to the app for fake server answers can take a while: allow three times the usual test time');
  // launchApp only brings an open app forward, on whatever screen it was left
  test.push('  await device.terminateApp(bundleId); // start from a freshly opened app');
  if (rec.events[0]?.action.type !== 'launch_app') test.push('  ' + launchLine(rec));
  test.push('  let appClosed = false;', '  try {');
  if (!steps.length) test.push('    // no steps recorded yet');
  for (const line of steps) test.push(line ? '    ' + line : '');
  // the runner's own failure screenshot is taken after the app was closed below
  test.push('  } catch (error) {', '    // keep the screen as it was when the step failed', "    await device.screen.screenshot().then((body) => test.info().attach('failure-screen', { body, contentType: 'image/png' })).catch(() => {});", '    throw error;');
  test.push('  } finally {', '    if (!appClosed) await device.terminateApp(bundleId);', '  }', '});');
  if (!rec.scenarios) return test.join('\n');
  for (const line of test) lines.push(line ? '  ' + line : '');
  lines.push('}');
  return lines.join('\n');
}

export function generateMobilewrightPlain(rec: Recording, o: MwOptions): { files: GeneratedFile[]; issues: GenerationIssue[] } {
  const pkg = rec.app.package;
  const ctx: Ctx = { pkg, launch: launchLine(rec), size: o.size, issues: [], variant: 'plain', uses: new Set(), wait: 0, slowNetwork: 0 };
  const S: Style = {
    loc: (_s, parts) => mwLocator(parts, pkg, 'screen'),
    act: (kind, _s, parts, _t, opt) => {
      const L = (mwLocator(parts, pkg, 'screen') as { code: string }).code;
      if (opt.fallback) return `await tapOrAt(screen, ${L}, ${opt.fallback.x}, ${opt.fallback.y}); // by name; falls back to the recorded position`;
      const wait = opt.wait ?? 0;
      const pre = opt.checkFirst && kind !== 'scroll_to' ? `await expect(${L}).toBeVisible(${timeoutArg(wait)});\n` : '';
      const own = pre ? 0 : wait; // without a check first, the action itself waits
      const call = { tap: `tap(${timeoutArg(own)})`, longpress: `longPress(${timeoutArg(own)})`, doubletap: `doubleTap(${timeoutArg(own)})`, fill: `fill(${opt.value}${opt.mask ? `, { mask: true${own ? `, timeout: ${own / 1000}_000` : ''} }` : timeoutArg(own, ', ')})`, scroll_to: 'scrollIntoViewIfNeeded()' }[kind];
      return `${pre}await ${L}.${call};`;
    },
    value: (e) => (e.input?.secretEnv ? `secret(${ts(e.input.secretEnv)})` : ts(e.input?.text ?? '')),
    webLoc: (_s, parts) => {
      ctx.uses.add('webLocator');
      return mwLocator(parts, pkg, 'web');
    },
    webAct: (kind, _s, parts, _t, opt) => {
      const L = (mwLocator(parts, pkg, 'web') as { code: string }).code;
      const pre = opt.checkFirst && kind !== 'scroll_to' ? `await expect(${L}).toBeVisible(${timeoutArg(opt.wait ?? 0)});\n` : '';
      return `${pre}await ${L}.${{ tap: 'click()', fill: `fill(${opt.value}${opt.mask ? ', { mask: true }' : ''})`, scroll_to: 'scrollIntoViewIfNeeded()' }[kind]};`;
    },
    webOpen: () => [],
  };
  const b = body(rec, ctx, S).flatMap((l) => l.split('\n'));
  const out: string[] = [...header(rec, 'Plain', o.size)];
  out.push(`import { ${b.some(line => /\bexpect\(/.test(line)) ? 'expect, ' : ''}test } from '@mobilewright/test';`);
  if (ctx.uses.has('visualTap')) out.push(...visualImports('./visual/replay'));
  const mwTypes = [...(ctx.uses.has('tapOrAt') || ctx.uses.has('fallback') ? ['Locator'] : []), ...(ctx.uses.has('coordinateGuard') ? ['Screen'] : []), ...(ctx.uses.has('webLocator') ? ['MobileWebViewLocator', 'MobileWebViewPage'] : [])];
  if (mwTypes.length) out.push(`import type { ${mwTypes.join(', ')} } from 'mobilewright';`);
  out.push('', 'test.use({ autoAppLaunch: false });', '', `const bundleId = ${ts(pkg)};`, ...launchConst(rec));
  if (b.some(line => /\bid\(/.test(line))) out.push('const id = (name: string) => `${bundleId}:id/${name}`;');
  out.push('');
  if (ctx.uses.has('tapOrAt')) out.push(...TAP_OR_AT, '');
  if (ctx.uses.has('coordinateGuard')) out.push(...coordinateGuard(o.size), '');
  if (ctx.uses.has('fallback')) out.push(...FALLBACK_HELPER, '');
  if (ctx.uses.has('secret')) out.push(...SECRET, '');
  if (ctx.uses.has('webLocator')) out.push(...WEB_LOCATOR, '');
  if (ctx.uses.has('adbCommand')) out.push(...ADB_HELPER, '');
  if (ctx.uses.has('condition')) out.push(...CONDITION_HELPER, '');
  out.push(testDefinition(rec, 'device, screen', b), '');
  return {
    files: [{ path: `mobilewright/plain/${o.caseSlug}.test.ts`, content: out.join('\n'), framework: 'mobilewright', variant: 'plain', role: 'entry' },
      ...(ctx.uses.has('visualTap') ? visualFiles('plain') : [])],
    issues: ctx.issues,
  };
}

// ---- POM -------------------------------------------------------------------------------------

const pageClass = (p: PagePlan) => pascal([...p.words, ...(p.words[p.words.length - 1] === 'page' ? [] : ['page'])]);
const pageVar = (p: PagePlan) => camel([...p.words, ...(p.words[p.words.length - 1] === 'page' ? [] : ['page'])]);
const locName = (l: PageLocator) => camel(l.words);
const webClass = (p: PagePlan) => pascal([...p.words, 'web', 'page']);
const webVar = (p: PagePlan) => camel([...p.words, 'web', 'page']);

export function generateMobilewrightPom(rec: Recording, o: MwOptions): { files: GeneratedFile[]; issues: GenerationIssue[] } {
  const pkg = rec.app.package;
  const reg = new PageRegistry();
  const ctx: Ctx = { pkg, launch: launchLine(rec), size: o.size, issues: [], variant: 'pom', uses: new Set(), wait: 0, slowNetwork: 0 };
  const usedPages = new Set<PagePlan>();
  const webReg = new PageRegistry();
  const data = new Map<string, string>(); // key -> event id
  const dataValues: { key: string; text?: string; secretEnv?: string }[] = [];
  const S: Style = {
    loc: (screen, parts, title) => {
      const check = mwLocator(parts, pkg, 'this.screen');
      if ('error' in check) return check;
      const { page, loc } = reg.locator(screen, parts!, title);
      usedPages.add(page);
      return { code: `${pageVar(page)}.${locName(loc)}` };
    },
    act: (kind, screen, parts, title, opt) => {
      const { page, loc } = reg.locator(screen, parts, title);
      usedPages.add(page);
      const m = camel(reg.method(page, kind, loc));
      const args: string[] = [];
      if (kind === 'fill') args.push(opt.value!);
      const flags: string[] = [];
      if (opt.mask) flags.push('mask: true');
      if (opt.fallback) flags.push(`fallback: { x: ${opt.fallback.x}, y: ${opt.fallback.y} }`);
      if (!opt.checkFirst && kind !== 'scroll_to') flags.push('checkFirst: false');
      if (opt.wait && !opt.fallback && kind !== 'scroll_to') flags.push(`timeout: ${opt.wait / 1000}_000`);
      if (flags.length) args.push(`{ ${flags.join(', ')} }`);
      return `await ${pageVar(page)}.${m}(${args.join(', ')});`;
    },
    value: (e, screen, parts, title) => {
      const words = ['type_focused','adb_command'].includes(e.action.type) ? ['focused','input'] : reg.locator(screen, parts, title).loc.words;
      const key = dataKey(e, words, data);
      if (!dataValues.some((d) => d.key === key)) dataValues.push({ key, ...(e.input?.secretEnv ? { secretEnv: e.input.secretEnv } : { text: e.input?.text ?? '' }) });
      return e.input?.secretEnv ? `secrets.${camel(key.split('_'))}()` : `data.${camel(key.split('_'))}`;
    },
    webLoc: (screen, parts, title) => {
      const check = mwLocator(parts, pkg, 'this.web');
      if ('error' in check) return check;
      const { page, loc } = webReg.locator(screen, parts!, title);
      return { code: `${webVar(page)}.${locName(loc)}` };
    },
    webAct: (kind, screen, parts, title, opt) => {
      const { page, loc } = webReg.locator(screen, parts, title);
      const m = camel(webReg.method(page, kind, loc));
      const args = kind === 'fill' ? [opt.value!] : [];
      const flags: string[] = [];
      if (opt.mask) flags.push('mask: true');
      if (!opt.checkFirst && kind !== 'scroll_to') flags.push('checkFirst: false');
      else if (opt.wait && kind !== 'scroll_to') flags.push(`timeout: ${opt.wait / 1000}_000`);
      if (flags.length) args.push(`{ ${flags.join(', ')} }`);
      return `await ${webVar(page)}.${m}(${args.join(', ')});`;
    },
    webOpen: (block) => [...webReg.pages.values()].filter((p) => block.some((l) => new RegExp(`\\b${webVar(p)}\\.`).test(l))).map((p) => `const ${webVar(p)} = new ${webClass(p)}(web);`),
  };
  // data keys for WebView fields come from the web page registry
  const valueNative = S.value;
  S.value = (e, screen, parts, title) => (e.context === 'WEBVIEW' ? valueWeb(e, screen, parts, title) : valueNative(e, screen, parts, title));
  const valueWeb: Style['value'] = (e, screen, parts, title) => {
    const { loc } = webReg.locator(screen, parts, title);
    const key = dataKey(e, loc.words, data);
    if (!dataValues.some((d) => d.key === key)) dataValues.push({ key, ...(e.input?.secretEnv ? { secretEnv: e.input.secretEnv } : { text: e.input?.text ?? '' }) });
    return e.input?.secretEnv ? `secrets.${camel(key.split('_'))}()` : `data.${camel(key.split('_'))}`;
  };
  const b = body(rec, ctx, S).flatMap((l) => l.split('\n'));
  const files: GeneratedFile[] = [];
  const add = (p: string, lines: string[], role: GeneratedFile['role'] = 'support') => files.push({ path: `mobilewright/pom/${p}`, content: lines.join('\n') + '\n', framework: 'mobilewright', variant: 'pom', role });
  const pages = [...reg.pages.values()];

  // pages/app.ts
  add('pages/app.ts', [
    `// Shared app details and helpers for the page objects of "${oneLine(rec.name)}" (generated by Vortex; ${MW_FORMAT}).`,
    `import { expect } from '@mobilewright/test';`,
    `import type { Locator, Screen } from 'mobilewright';`,
    '',
    `export const bundleId = ${ts(pkg)};`,
    'export const id = (name: string) => `${bundleId}:id/${name}`;',
    '',
    ...coordinateGuard(o.size,true),
    '',
    'export interface ActionOptions {',
    '  /** Check the element is visible before acting (default true). */',
    '  checkFirst?: boolean;',
    '  /** Tap this position only if the locator is absent; delivered tap errors propagate. */',
    '  fallback?: { x: number; y: number };',
    '  /** How long to wait for the element, in ms (default: the runner setting). */',
    '  timeout?: number;',
    '}',
    '',
    'export abstract class BasePage {',
    '  constructor(protected readonly screen: Screen) {}',
    '',
    '  protected async tapTarget(target: Locator, o: ActionOptions = {}): Promise<void> {',
    '    if (o.fallback) {',
    '      if (await target.exists()) {',
    '        await target.tap();',
    '        return;',
    '      }',
    '      await assertCoordinateScreen(this.screen);',
    '      await this.screen.tap(o.fallback.x, o.fallback.y);',
    '      return;',
    '    }',
    '    if (o.checkFirst !== false) await expect(target).toBeVisible({ timeout: o.timeout });',
    '    await target.tap({ timeout: o.timeout });',
    '  }',
    '',
    '  protected async ready(target: Locator, o: ActionOptions = {}): Promise<Locator> {',
    '    if (o.checkFirst !== false) await expect(target).toBeVisible({ timeout: o.timeout });',
    '    return target;',
    '  }',
    '}',
  ]);

  for (const p of pages) {
    const cls = pageClass(p);
    const lines = [
      `// ${pascal(p.words)} screen, as recorded in "${oneLine(rec.name)}" (generated by Vortex; ${MW_FORMAT}).`,
      `import type { Locator } from 'mobilewright';`,
      `import { BasePage, id${p.methods.some(m => m.kind !== 'scroll_to') ? ', type ActionOptions' : ''} } from './app';`,
      '',
      `export class ${cls} extends BasePage {`,
    ];
    for (const l of p.locators) {
      const code = (mwLocator(l.parts, pkg, 'this.screen') as { code: string }).code;
      lines.push(`  get ${locName(l)}(): Locator {`, `    return ${code};`, '  }', '');
    }
    for (const m of p.methods) {
      const name = camel([...{ tap: ['tap'], longpress: ['long', 'press'], doubletap: ['double', 'tap'], fill: ['fill'], scroll_to: ['scroll', 'to'] }[m.kind], ...m.loc.words]);
      const L = `this.${locName(m.loc)}`;
      if (m.kind === 'tap') lines.push(`  async ${name}(o: ActionOptions = {}): Promise<void> {`, `    await this.tapTarget(${L}, o);`, '  }', '');
      else if (m.kind === 'longpress') lines.push(`  async ${name}(o: ActionOptions = {}): Promise<void> {`, `    await (await this.ready(${L}, o)).longPress({ timeout: o.timeout });`, '  }', '');
      else if (m.kind === 'doubletap') lines.push(`  async ${name}(o: ActionOptions = {}): Promise<void> {`, `    await (await this.ready(${L}, o)).doubleTap({ timeout: o.timeout });`, '  }', '');
      else if (m.kind === 'fill') lines.push(`  async ${name}(value: string, o: ActionOptions & { mask?: boolean } = {}): Promise<void> {`, `    await (await this.ready(${L}, o)).fill(value, { mask: o.mask, timeout: o.timeout });`, '  }', '');
      else lines.push(`  async ${name}(): Promise<void> {`, `    await ${L}.scrollIntoViewIfNeeded();`, '  }', '');
    }
    if (lines[lines.length - 1] === '') lines.pop();
    lines.push('}');
    // `id` is only needed when a locator uses an app resource-id
    const text = lines.join('\n');
    add(`pages/${cls}.ts`, /\bid\(/.test(text) ? lines : lines.map(l => l.replace('import { BasePage, id', 'import { BasePage')));
  }

  // WebView page objects: built in the test from the attached page (`new XWebPage(web)`), not fixtures
  const webPages = [...webReg.pages.values()];
  for (const p of webPages) {
    const lines = [
      `// ${pascal(p.words)} web page (inside a WebView), as recorded in "${oneLine(rec.name)}" (generated by Vortex; ${MW_FORMAT}).`,
      `import { expect } from '@mobilewright/test';`,
      `import type { MobileWebViewLocator, MobileWebViewPage } from 'mobilewright';`,
      '',
      `export class ${webClass(p)} {`,
      '  constructor(readonly web: MobileWebViewPage) {}',
      '',
    ];
    for (const l of p.locators) lines.push(`  get ${locName(l)}(): MobileWebViewLocator {`, `    return ${(mwLocator(l.parts, pkg, 'this.web') as { code: string }).code};`, '  }', '');
    for (const m of p.methods) {
      const name = camel([...{ tap: ['tap'], longpress: ['long', 'press'], doubletap: ['double', 'tap'], fill: ['fill'], scroll_to: ['scroll', 'to'] }[m.kind], ...m.loc.words]);
      const L = `this.${locName(m.loc)}`;
      const pre = `    if (o.checkFirst !== false) await expect(${L}).toBeVisible({ timeout: o.timeout });`;
      if (m.kind === 'tap') lines.push(`  async ${name}(o: { checkFirst?: boolean; timeout?: number } = {}): Promise<void> {`, pre, `    await ${L}.click();`, '  }', '');
      else if (m.kind === 'fill') lines.push(`  async ${name}(value: string, o: { checkFirst?: boolean; mask?: boolean; timeout?: number } = {}): Promise<void> {`, pre, `    await ${L}.fill(value, { mask: o.mask });`, '  }', '');
      else lines.push(`  async ${name}(): Promise<void> {`, `    await ${L}.scrollIntoViewIfNeeded();`, '  }', '');
    }
    if (lines[lines.length - 1] === '') lines.pop();
    lines.push('}');
    const text = lines.join('\n');
    add(`pages/${webClass(p)}.ts`, /\bexpect\(/.test(text) ? lines : lines.filter((l) => !l.startsWith(`import { expect }`)));
  }

  // fixtures.ts
  const fx = pages.map((p) => `  ${pageVar(p)}: ${pageClass(p)};`);
  add('fixtures.ts', [
    `// Page-object fixtures for "${oneLine(rec.name)}" (generated by Vortex; ${MW_FORMAT}).`,
    `import { expect, test as base } from '@mobilewright/test';`,
    ...pages.map((p) => `import { ${pageClass(p)} } from './pages/${pageClass(p)}';`),
    '',
    pages.length ? `export const test = base.extend<{\n${fx.join('\n')}\n}>({` : 'export const test = base.extend({',
    ...pages.map((p) => `  ${pageVar(p)}: async ({ screen }, use) => {\n    await use(new ${pageClass(p)}(screen));\n  },`),
    '});',
    '',
    'export { expect };',
  ]);

  // data file
  const dataFile = `data/${o.caseSlug}.data`;
  if (dataValues.length) {
    const plain = dataValues.filter((d) => d.text !== undefined);
    const sec = dataValues.filter((d) => d.secretEnv);
    const lines = [`// Test data for "${oneLine(rec.name)}" (generated by Vortex). Edit values here, not in the test.`];
    lines.push('export const data = {', ...plain.map((d) => `  ${camel(d.key.split('_'))}: ${ts(d.text!)},`), '} as const;');
    if (sec.length) {
      lines.push('', ...SECRET, '', '/** Sensitive values come from environment variables; Vortex never stores them. */', 'export const secrets = {', ...sec.map((d) => `  ${camel(d.key.split('_'))}: () => secret(${ts(d.secretEnv!)}),`), '};');
    }
    add(`${dataFile}.ts`, lines);
  }

  // the spec
  const used = pages.filter((p) => usedPages.has(p));
  const hasSecrets = dataValues.some((d) => d.secretEnv);
  const hasData = dataValues.some((d) => d.text !== undefined);
  const bodyText = b.join('\n');
  const usesExpect = /\bexpect\(/.test(bodyText);
  const usesScreenGuard = bodyText.includes('assertCoordinateScreen(screen)');
  const usesScreen = ctx.uses.has('visualTap') || usesScreenGuard || /\bscreen\./.test(bodyText);
  const imports = [`import { ${usesExpect ? 'expect, ' : ''}test } from '../fixtures';`, `import { bundleId${ctx.usesId ? ', id' : ''} } from '../pages/app';`];
  if (usesScreenGuard) imports.push(`import { assertCoordinateScreen } from '../pages/app';`);
  if (ctx.uses.has('visualTap')) imports.push(...visualImports('../visual/replay'));
  if (ctx.uses.has('fallback')) imports.push(`import type { Locator } from 'mobilewright';`);
  for (const p of webPages) imports.push(`import { ${webClass(p)} } from '../pages/${webClass(p)}';`);
  const dataNames = [hasData ? 'data' : '', hasSecrets ? 'secrets' : ''].filter(Boolean);
  if (dataNames.length) imports.push(`import { ${dataNames.join(', ')} } from '../${dataFile}';`);
  const spec = [...header(rec, 'POM', o.size), ...imports, '', 'test.use({ autoAppLaunch: false });', '', ...(rec.app.launchValues ? [...launchConst(rec), ''] : [])];
  if(ctx.uses.has('adbCommand'))spec.push(...ADB_HELPER,'');
  if (ctx.uses.has('condition')) spec.push(...CONDITION_HELPER, '');
  if (ctx.uses.has('fallback')) spec.push(...FALLBACK_HELPER, '');
  const fixtures = ['device', ...(usesScreen ? ['screen'] : []), ...used.map(pageVar)];
  if (rec.scenarios && ctx.uses.has('secret')) spec.push(...SECRET, '');
  spec.push(testDefinition(rec, fixtures.join(', '), b), '');
  files.push({ path: `mobilewright/pom/tests/${o.caseSlug}.test.ts`, content: spec.join('\n'), framework: 'mobilewright', variant: 'pom', role: 'entry' });
  if (ctx.uses.has('visualTap')) files.push(...visualFiles('pom'));
  return { files, issues: ctx.issues };
}
