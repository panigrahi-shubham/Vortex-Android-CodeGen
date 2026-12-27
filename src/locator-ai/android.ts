// "Suggest better locator" for Android: finds the recorded control again on the phone's screen, and tests locators there.
// Two kinds of steps: controls from Android's own description of the screen (works with every build of an app), and
// elements of a web page inside the app (only when that page can be inspected, which needs a debug build).
import { isEditableControl } from '../../public/input-controls.js';
import { bestTarget, idExpr, isDynamic, makeContext, q } from '../locators.js';
import type { LocatorParts, UiStep } from '../model/recording.ts';
import type { TreeNode } from '../tree.js';
import { pageIdentity, type InspectableWebView } from '../webview-inspector.ts';
import { buildContext } from './mask.ts';
import { looksGenerated, looksUtilityClass } from './names.ts';
import { cssProblem } from './schema.ts';
import { suggestLocators, type SuggestResult, type Verdict, type VerifiedLocator } from './suggest.ts';
import type { LocatorProvider, OutlineNode, Strategy, Suggestion } from './types.ts';
import { describeElement, tryLocators, type PageElement, type Selector } from './webview-page.js';

export type StepTarget = NonNullable<UiStep['target']>;
export interface AndroidLocator extends VerifiedLocator {
  good: boolean;
  target: StepTarget;
}

export interface AndroidOptions {
  step: UiStep;
  pkg: string;
  /** One job at a time on the phone. The phone is free while an AI provider thinks. */
  exclusive<R>(job: () => Promise<R>): Promise<R>;
  readScreen(): Promise<{ nodes: TreeNode[]; activity: string | null }>;
  webviews: { list(): Promise<InspectableWebView[]>; evaluate(id: string, script: string): Promise<unknown> };
  providers: LocatorProvider[] | null;
  /** Values that must never be sent: everything typed while recording. */
  secrets: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}

const stop = (message: string) => Object.assign(new Error(message), { httpStatus: 409, code: 'ELEMENT_NOT_FOUND' });
const AGAIN = 'Record the step again, then try again.';
const NOT_SURE = `Vortex cannot tell for certain which control was recorded, because the screen has changed. ${AGAIN}`;
const NOT_HERE = 'The control is not on the screen now. Open that screen on the phone, then try again.';

const WHY: Record<Strategy | 'scoped' | 'position', string> = {
  testId: 'It uses an ID that the developers gave, which rarely changes.',
  role: '',
  label: 'It uses the description that the app gives to screen readers.',
  placeholder: "It uses the field's hint text.",
  altText: "It uses the image's description.",
  title: "It uses the element's title.",
  text: 'It uses the visible text.',
  css: 'It uses the page markup, which can change.',
  scoped: 'It finds the row by its text, then the control inside it.',
  position: 'It uses the position on the screen, which can change.',
};
const BASE: Partial<Record<Strategy, number>> = { testId: 100, label: 85, placeholder: 85, altText: 85, title: 80, text: 75, css: 45 };

/** The provider asked last, so a result can say who suggested it. `before` runs ahead of every question. */
function named(providers: LocatorProvider[] | null, before: () => void) {
  const now = { name: '' };
  const list = providers?.map((p): LocatorProvider => ({
    name: p.name,
    isAvailable: (signal) => p.isAvailable(signal),
    async suggest(context, signal) {
      now.name = p.name;
      try { return await p.suggest(context, signal); } finally { before(); }
    },
  }));
  return { list: list ?? null, now };
}

export function suggestForStep(o: AndroidOptions): Promise<SuggestResult<AndroidLocator>> {
  if (!o.step.target) throw stop('This step does not use a control.');
  return o.step.context === 'WEBVIEW' ? suggestInPage(o) : suggestOnScreen(o);
}

// ---- controls that Android describes -------------------------------------------------------------

/** The name the recorder shows for a control. Same rule as titleOf() in public/index.html. */
const titleOf = (n: TreeNode) => n.text || n.label || n.identifier.split('/').pop() || n.type.split('.').pop();
const holds = (n: TreeNode, p: { x?: number; y?: number }) => p.x !== undefined && p.y !== undefined && p.x >= n.rect.x && p.x < n.rect.x + n.rect.w && p.y >= n.rect.y && p.y < n.rect.y + n.rect.h;

/** Mobilewright's exact matching, for the locators Vortex writes. */
function matching(nodes: TreeNode[], by: string, value: string): TreeNode[] {
  if (by === 'id') return nodes.filter((n) => n.identifier === value || n.identifier.endsWith(`:id/${value}`));
  if (by === 'label') return nodes.filter((n) => n.label === value);
  if (by === 'text') return nodes.filter((n) => (n.text || n.label) === value);
  return nodes.filter((n) => n.type.toLowerCase() === value.toLowerCase());
}

function inside(nodes: TreeNode[], row: TreeNode): TreeNode[] {
  return row.childIds.flatMap((id) => nodes.filter((n) => n.id === id)).flatMap((n) => [n, ...inside(nodes, n)]);
}

/** Every control that a stored locator matches on this screen. */
export function resolveParts(nodes: TreeNode[], parts: LocatorParts): TreeNode[] {
  if (parts.by !== 'scoped') return matching(nodes, parts.by, parts.value ?? '');
  const rows = matching(nodes, 'id', parts.container ?? '').filter((row) => matching(inside(nodes, row), 'text', parts.anchorText ?? '').length);
  return parts.inner ? rows.flatMap((row) => matching(inside(nodes, row), parts.inner!.by, parts.inner!.value)) : rows;
}

/** The recorded control on the screen as it is now. When that is not certain, it says so and does not guess. */
export function findRecorded(nodes: TreeNode[], step: UiStep): TreeNode {
  const target = step.target!, parts = target.parts;
  if (!nodes.length) throw stop(NOT_HERE);
  if (!parts || target.kind === 'coordinate') {
    if (/^(?:Screen point|Visual target|WebView position)\b/.test(step.title ?? '')) throw stop('This step only knows a point on the screen, not a control. Click the control in the picture and record the step again.');
    const hit = nodes.filter((n) => n.visible !== false && holds(n, step)).sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h || b.depth - a.depth || b.id - a.id)[0];
    if (!hit || titleOf(hit) !== step.title) throw stop(NOT_SURE);
    return hit;
  }
  const same = resolveParts(nodes, parts);
  if (!same.length) throw stop(NOT_HERE);
  if (parts.index === undefined) {
    if (same.length > 1) throw stop(NOT_SURE);
    return same[0];
  }
  // a position alone is no proof: the control must also be where it was, or be the only one with its name
  const n = same[parts.index];
  const alike = same.filter((x) => titleOf(x) === step.title);
  if (n && (isEditableControl(n) || alike.includes(n)) && (holds(n, step) || (alike.length === 1 && alike[0] === n))) return n;
  throw stop(NOT_SURE);
}

/** Developers write Android resource IDs by hand. Other IDs come from a web page, where frameworks make them up. */
const madeUp = (id: string) => !/^[\w.]+:id\//.test(id) && looksGenerated(id);
const STRATEGY = { id: 'testId', label: 'label', text: 'text' } as const;

/** The exact locators of one control that match nothing else on this screen. */
function uniqueLocators(nodes: TreeNode[], n: TreeNode, pkg: string): AndroidLocator[] {
  const values = [['id', n.identifier], ['label', n.label], ['text', isEditableControl(n) ? '' : n.text]] as const;
  return values.filter(([by, value]) => value && matching(nodes, by, value).length === 1).map(([by, value]) => simple(by, value, pkg, 'rules'));
}

function simple(by: 'id' | 'label' | 'text', value: string, pkg: string, source: string, reason?: string): AndroidLocator {
  const strategy = STRATEGY[by], weak = by === 'id' ? madeUp(value) : isDynamic(value);
  const score = BASE[strategy]! - (weak ? 30 : 0);
  const code = by === 'id' ? `screen.getByTestId(${idExpr(value, pkg)})` : `screen.${by === 'label' ? 'getByLabel' : 'getByText'}(${q(value)})`;
  const warnings = weak ? [by === 'id' ? 'this ID looks made up by a framework: it may change' : `${by} looks dynamic (count, time or price): it may change between runs`] : [];
  return { code, score, source, reason: reason || WHY[strategy], good: !weak, target: { kind: strategy, expr: code, parts: { by, value }, quality: score, warnings } };
}

const shortType = (n: TreeNode) => n.type.split('.').pop() || 'View';
function outline(nodes: TreeNode[], n: TreeNode, depth: number): OutlineNode {
  const attributes: Record<string, string> = {};
  if (n.identifier) attributes.id = n.identifier;
  if (n.label) attributes.description = n.label;
  if (n.placeholder) attributes.placeholder = n.placeholder;
  const kids = depth > 0 ? n.childIds.slice(0, 5).map((id) => nodes.find((x) => x.id === id)!).filter(Boolean) : [];
  // the text of a field is what the user typed: never sent
  return { tag: shortType(n), attributes, ...(n.text && !isEditableControl(n) ? { text: n.text } : {}), ...(kids.length ? { children: kids.map((k) => outline(nodes, k, depth - 1)) } : {}) };
}

function around(nodes: TreeNode[], n: TreeNode) {
  const parent = nodes.find((x) => x.id === n.parentId) ?? null;
  const row = parent?.childIds ?? [], at = row.indexOf(n.id), siblings: OutlineNode[] = [];
  for (let i = 1; i <= 3 && at >= 0; i++) for (const id of [row[at - i], row[at + i]]) { const s = nodes.find((x) => x.id === id); if (s) siblings.push(outline(nodes, s, 0)); }
  const above = parent && outline(nodes, parent, 0);
  if (above) delete above.text;
  return { element: outline(nodes, n, 2), parent: above, siblings };
}

const inWebPage = (nodes: TreeNode[], n: TreeNode | undefined): boolean => !!n && (/WebView$/i.test(n.type) || inWebPage(nodes, nodes.find((x) => x.id === n.parentId)));

async function suggestOnScreen(o: AndroidOptions): Promise<SuggestResult<AndroidLocator>> {
  const { step, pkg } = o;
  let screen: { nodes: TreeNode[]; found: TreeNode } | null = null;
  const look = async () => {
    if (screen) return screen;
    const { nodes, activity } = await o.readScreen();
    const was = step.screen?.activity;
    if (was && activity && was !== activity) throw stop(`This step was recorded on the ${step.screen!.name || 'other'} screen. Open that screen on the phone, then try again.`);
    return (screen = { nodes, found: findRecorded(nodes, step) });
  };
  const { nodes, found } = await o.exclusive(look);
  const unique = uniqueLocators(nodes, found, pkg);
  const best = bestTarget(found, makeContext(nodes, pkg));
  const rules = [...unique];
  // the recorder's own choice adds "the row with this text" and "the 2nd one". A close parent is a different control, so it is left out.
  if (best.parts && !best.viaAncestor && !unique.some((u) => u.code === best.expr)) {
    const position = best.parts.index !== undefined, scoped = best.parts.by === 'scoped';
    const hits = resolveParts(nodes, best.parts), hit = position ? hits[best.parts.index!] : hits.length === 1 ? hits[0] : null;
    if (hit === found) rules.push({ code: best.expr!, score: best.quality, source: 'rules', reason: WHY[position ? 'position' : scoped ? 'scoped' : STRATEGY[best.parts.by as 'id']], good: scoped, target: { kind: best.kind, expr: best.expr, parts: best.parts, quality: best.quality, warnings: best.warnings } });
  }
  const { list, now } = named(o.providers, () => { screen = null; }); // after an answer, look at the screen as it is then
  const result = await suggestLocators<AndroidLocator>({
    rules,
    isGood: (l) => l.good,
    // An AI can only pick from the ID, description and text that Android gives. If none of them is unique, nobody can.
    providers: unique.length ? list : null,
    context: () => buildContext({ platform: 'Android screen', strategies: ['testId', 'label', 'text'], page: step.screen?.name ?? '', currentLocator: step.target?.expr ?? '(none)', ...around(nodes, found) }, o.secrets),
    verify: (s) => o.exclusive(async (): Promise<Verdict<AndroidLocator>> => {
      const live = await look().catch(() => null);
      if (!live) return { ok: false, why: 'could not be tested, because the screen has changed' };
      const by = s.strategy === 'testId' ? 'id' : s.strategy === 'label' ? 'label' : 'text';
      const hits = matching(live.nodes, by, s.value);
      if (hits.length !== 1) return { ok: false, why: hits.length ? `matches ${hits.length} controls` : 'matches nothing on the screen' };
      if (hits[0] !== live.found) return { ok: false, why: 'matches a different control' };
      if (by === 'text' && isEditableControl(live.found)) return { ok: false, why: 'uses what was typed in the field' };
      const value = by === 'id' ? live.found.identifier : s.value;
      if (by === 'id' && madeUp(value)) return { ok: false, why: `uses "${value}", which looks generated` };
      return { ok: true, locator: simple(by, value, pkg, now.name, s.reason) };
    }),
    signal: o.signal,
    timeoutMs: o.timeoutMs,
  });
  if (!unique.length && !rules.some((r) => r.good)) {
    const none = !found.identifier && !found.label && !found.text;
    result.warning = `${none ? 'Android gives no ID, description or text for this control' : 'Nothing that Android says about this control is true for only this one'}, so there is no better locator to find. ` +
      (inWebPage(nodes, found) ? 'It is part of a web page. With a debug build of the app, choose More, then "Web page inside the app", and record it there. ' : '') + 'Or ask the developers to give it an ID.';
  } else if (result.warning && inWebPage(nodes, found)) result.warning += ' It is part of a web page: with a debug build of the app, More, then "Web page inside the app" gives more choices.';
  return result;
}

// ---- elements of a web page inside the app ---------------------------------------------------------

/** XPath has no escapes for quotes. */
const literal = (s: string) => (!s.includes("'") ? `'${s}'` : !s.includes('"') ? `"${s}"` : `concat('${s.replace(/'/g, `',"'",'`)}')`);
const attribute = (name: string, value: string): Selector => ({ by: 'css', value: `[${name}=${JSON.stringify(value)}]` });
const TEST_IDS = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy'];

/** The selectors that a strategy stands for on this page, best first. Nothing here is taken from an AI answer except the value. */
function selectorsFor(strategy: Strategy, value: string, tag: string): Selector[] {
  const text = literal(value.replace(/\s+/g, ' ').trim());
  switch (strategy) {
    case 'testId': return TEST_IDS.map((name) => attribute(name, value));
    case 'label': return [attribute('aria-label', value), { by: 'xpath', value: `//*[@id=//label[normalize-space(.)=${text}]/@for]` }, { by: 'xpath', value: `//label[normalize-space(.)=${text}]//*[self::input or self::select or self::textarea]` }];
    case 'placeholder': return [attribute('placeholder', value)];
    case 'altText': return [attribute('alt', value)];
    case 'title': return [attribute('title', value)];
    case 'text': return [{ by: 'xpath', value: `//${tag}[normalize-space(.)=${text}]` }];
    default: return [{ by: 'css', value }];
  }
}

const badCss = (value: string) => cssProblem(value, (n) => looksGenerated(n) || looksUtilityClass(n));

function webLocator(strategy: Strategy, value: string, s: Selector, source: string, reason?: string): AndroidLocator {
  const weak = strategy !== 'css' && (strategy === 'testId' ? looksGenerated(value) : isDynamic(value));
  // an ID, a name or a data attribute that somebody wrote is steady; classes and tags are not
  const steady = strategy !== 'css' ? !weak : !badCss(value) && !/[.:]/.test(value.replace(/"[^"]*"/g, '')) && /[#[]/.test(value);
  const score = (strategy === 'css' && steady ? 65 : BASE[strategy]!) - (weak ? 30 : 0);
  const code = `web.locator(${q((s.by === 'xpath' ? 'xpath=' : '') + s.value)})`;
  return { code, score, source, reason: reason || WHY[strategy], good: steady, target: { kind: s.by, expr: code, parts: { by: s.by, value: s.value }, quality: score, warnings: weak ? ['this looks dynamic: it may change between runs'] : [] } };
}

async function suggestInPage(o: AndroidOptions): Promise<SuggestResult<AndroidLocator>> {
  const { step } = o, parts = step.target!.parts;
  if (!parts || (parts.by !== 'css' && parts.by !== 'xpath') || !parts.value) throw stop(`This step has no locator to start from. ${AGAIN}`);
  if (parts.frames?.length) throw stop('This element is inside a frame of the web page, which Vortex cannot read.');
  const recorded: Selector = { by: parts.by, value: parts.value };
  const run = <A extends unknown[], R>(id: string, fn: (...a: A) => R, ...args: A) => o.webviews.evaluate(id, `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`) as Promise<R>;
  const here = (url: string) => { try { return pageIdentity(url); } catch { return ''; } };

  const { id, el } = await o.exclusive(async () => {
    const pages = await o.webviews.list().catch(() => []);
    if (!pages.length) throw stop('Vortex cannot read a web page in the app now. Open that page on the phone. This works only with a debug build of the app; with a release build, record the step from the phone picture instead.');
    const was = step.webview?.url ? here(step.webview.url) : '';
    const same = pages.filter((p) => !was || here(p.url) === was);
    if (!same.length) throw stop('This step was recorded on another web page. Open that page in the app, then try again.');
    if (same.length > 1) throw stop('The app shows this web page more than once, so Vortex cannot tell which one was recorded.');
    const found: PageElement = await run(same[0].id, describeElement, recorded);
    if (!found.matches) throw stop('The element is not on the web page now. Bring it back, then try again.');
    if (found.matches > 1 || (/:nth-|\[\d+\]/.test(recorded.value) && found.name!.slice(0, 100) !== step.title)) throw stop(NOT_SURE.replaceAll('control', 'element').replace('screen', 'page'));
    return { id: same[0].id, el: found };
  });
  const a = el.attributes!, tag = el.tag!;
  const test = async (selectors: Selector[]) => {
    const r = await run(id, tryLocators, recorded, selectors);
    if (r.matches !== 1 || here(r.url) !== here(el.url)) throw stop('The web page has changed.');
    return r.results;
  };
  const wanted: [Strategy, string, Selector][] = [];
  const add = (strategy: Strategy, value: string | undefined) => { if (value) for (const s of selectorsFor(strategy, value, tag)) wanted.push([strategy, value, s]); };
  add('testId', TEST_IDS.map((name) => a[name]).find(Boolean));
  add('label', a['aria-label'] || el.fieldLabel);
  add('placeholder', a.placeholder);
  add('altText', a.alt);
  add('title', a.title);
  if (!el.editable && el.text && el.text.length <= 100) add('text', el.text);
  if (a.id && /^[A-Za-z][\w-]*$/.test(a.id)) add('css', '#' + a.id);
  if (a.name) add('css', `${tag}[name=${JSON.stringify(a.name)}]`);
  wanted.push(['css', recorded.value, recorded]);
  const results = await o.exclusive(() => test(wanted.map((w) => w[2])));
  const rules = wanted.filter((_, i) => results[i].count === 1 && results[i].same).map(([strategy, value, s]) => webLocator(strategy, value, s, 'rules'));

  const { list, now } = named(o.providers, () => {});
  const result = await suggestLocators<AndroidLocator>({
    rules,
    isGood: (l) => l.good,
    providers: list,
    context: () => buildContext({ platform: 'Android WebView page', strategies: ['testId', 'label', 'placeholder', 'altText', 'title', 'text', 'css'], page: el.url, currentLocator: recorded.value, ...el.around! }, o.secrets),
    async verify(s: Suggestion): Promise<Verdict<AndroidLocator>> {
      const problem = s.strategy === 'css' ? badCss(s.value) : null;
      if (problem) return { ok: false, why: problem };
      if (s.strategy === 'text' && el.editable) return { ok: false, why: 'uses what was typed in the field' };
      const selectors = selectorsFor(s.strategy, s.value, tag);
      const live = await o.exclusive(() => test(selectors)).catch(() => null);
      if (!live) return { ok: false, why: 'could not be tested, because the page has changed' };
      const i = live.findIndex((r) => r.count === 1 && r.same);
      if (i >= 0) return { ok: true, locator: webLocator(s.strategy, s.value, selectors[i], now.name, s.reason) };
      const most = Math.max(...live.map((r) => r.count));
      return { ok: false, why: most < 0 ? 'is not a valid selector' : most === 0 ? 'matches nothing on the page' : most === 1 ? 'matches a different element' : `matches ${most} elements` };
    },
    signal: o.signal,
    timeoutMs: o.timeoutMs,
  });
  return result;
}
