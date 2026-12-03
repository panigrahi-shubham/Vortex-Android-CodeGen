// The shared, framework-neutral recording model (schema "vortex.recording").
//
// Both MobileWright TypeScript generators (Plain and POM) read this model.
// The browser UI keeps its own step objects while recording; they are converted here (`fromUiSteps`) for
// every preview and save, and converted back (`toUiSteps`) when a saved recording is reopened.
//
// Version 2 adds named scenario rows. Recordings without scenarios use version 1.
// Saving keeps the previous file in recording.history/.

import { validVisualTarget, type VisualTarget } from '../visual/replay.ts';

export const RECORDING_SCHEMA = 'vortex.recording';
export const RECORDING_VERSION = 2;

export type ActionType =
  | 'tap' | 'longpress' | 'doubletap' | 'swipe' | 'type' | 'type_focused' | 'adb_command' | 'scroll_to' | 'press' | 'wait_visible' | 'wait_hidden' | 'sleep' | 'assert'
  // Milestone 5
  | 'clear' | 'hide_keyboard' | 'launch_app' | 'close_app' | 'deep_link' | 'wait_enabled' | 'check_activity' | 'checkpoint';
export const ACTION_TYPES: ActionType[] = ['tap', 'longpress', 'doubletap', 'swipe', 'type', 'type_focused', 'adb_command', 'scroll_to', 'press', 'wait_visible', 'wait_hidden', 'sleep', 'assert', 'clear', 'hide_keyboard', 'launch_app', 'close_app', 'deep_link', 'wait_enabled', 'check_activity', 'checkpoint'];
/** Steps that act on an element and therefore need a locator. */
export const NEEDS_TARGET: ActionType[] = ['tap', 'longpress', 'doubletap', 'type', 'scroll_to', 'wait_visible', 'wait_hidden', 'assert', 'clear', 'wait_enabled'];
export type AssertionKind = 'visible' | 'hidden' | 'enabled' | 'disabled' | 'text' | 'contains' | 'checked' | 'unchecked' | 'selected' | 'unselected' | 'count';

/**
 * Serializable locator. `index` is always the position among EXACT matches.
 * WebView elements use `css` or `xpath` (valid in Chromedriver and in MobileWright WebView pages); `frames` lists the
 * CSS selectors of the iframes that contain the element, outermost first.
 */
export interface LocatorParts {
  by: 'id' | 'label' | 'text' | 'type' | 'scoped' | 'css' | 'xpath';
  value?: string;
  frames?: string[];
  index?: number;
  container?: string;
  anchorText?: string;
  inner?: { by: 'id' | 'label' | 'text'; value: string } | null;
}

export interface TargetEvidence {
  type: string;
  identifier: string;
  label: string;
  text: string;
  rect: { x: number; y: number; w: number; h: number } | null;
}

export interface EventTarget {
  kind: 'testId' | 'label' | 'text' | 'scoped' | 'nth' | 'coordinate' | 'css' | 'xpath';
  parts: LocatorParts | null;
  quality: number;
  warnings: string[];
  viaAncestor: boolean;
  evidence: TargetEvidence | null;
  /** Other locators the recorder saw for this element (Inspect view), kept for later review. */
  alternatives: { kind: string; parts: LocatorParts }[];
}

export interface Assertion {
  kind: AssertionKind;
  expected?: string | number;
  target: { kind: string; parts: LocatorParts | null };
  title: string;
  source: 'user' | 'suggested';
  reason?: string;
}

export interface Screen {
  /** Page-object name; defaults to the foreground activity's short name, editable in the UI. */
  name: string;
  activity: string | null;
}

/** Which WebView a web step runs in, and the page it was recorded on. */
export interface WebViewRef {
  /** resource-id of the android.webkit.WebView, when it has one. */
  testId: string | null;
  /** Position among the WebViews on screen (0 = first). */
  index: number;
  /** Number of WebViews on screen when recorded. */
  count: number;
  url: string | null;
  title: string | null;
}

export interface RecordedEvent {
  id: string;
  seq: number;
  at: string;
  context: 'NATIVE_APP' | 'WEBVIEW';
  webview: WebViewRef | null;
  title: string;
  screen: Screen;
  /** Screen after the action (where post-action checks live). */
  screenAfter: Screen | null;
  action: {
    type: ActionType;
    key?: string;
    direction?: 'up' | 'down' | 'left' | 'right';
    distance?: number;
    from?: { x: number; y: number };
    to?: { x: number; y: number };
    durationMs?: number;
    ms?: number;
    /** deep_link */
    url?: string;
    /** check_activity: "package/.Activity" */
    activity?: string;
    /** checkpoint: picture name */
    name?: string;
    /** Logical ADB argv, excluding adb and device-selection options. */
    commandArgs?: string[];
    secretIndex?: number;
    timeoutMs?: number;
  };
  target: EventTarget | null;
  /** Where the user clicked; used by coordinate fallback. */
  position: { x: number; y: number } | null;
  tapStyle: 'both' | 'name' | 'coord';
  /** Check that the element is visible before acting. */
  preCheck: boolean;
  /** Typed input. Secret values are never stored: only the environment variable that supplies them. */
  scenarioKey?: string;
  input: { text?: string; secretEnv?: string; dataKey?: string } | null;
  /** For `assert` events. */
  check: { kind: AssertionKind; expected?: string | number } | null;
  /** Accepted checks after the action. */
  post: Assertion[];
  /** Suggested checks the user did not accept (kept so they can be reviewed later). */
  suggestions: Assertion[];
  observations: { settleMs: number | null };
  templateRef: string | null;
  visualTarget?: VisualTarget;
  comment: string | null;
  fallback: { strategy: 'coordinate' | 'none'; screen: { width: number; height: number } | null };
  error: string | null;
}

export interface ScenarioRow {
  name: string;
  values: Record<string, string | number | { env: string }>;
}

export interface Recording {
  schema: typeof RECORDING_SCHEMA;
  version: number;
  id: string;
  name: string;
  module: string;
  createdAt: string;
  updatedAt: string;
  generator: { name: 'vortex-android-recorder'; version: string };
  app: { package: string };
  device: { serial: string | null; screen: { width: number; height: number } | null };
  events: RecordedEvent[];
  scenarios?: ScenarioRow[];
  migratedFrom: number | null;
}

export class RecordingError extends Error {
  code = 'BAD_RECORDING';
  httpStatus = 400;
}

// ---- names -----------------------------------------------------------------------------------

const SECRET_ENV = /^[A-Z][A-Z0-9_]{0,63}$/;
export const slug = (s: string, fallback = 'recorded-flow') => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || fallback;

/** Short activity name without package and "Activity" suffix: ".ui.MainActivity" -> "Main". */
export function screenNameFromActivity(activity: string | null | undefined): string {
  if (!activity) return 'App';
  const short = activity.split('/').pop()!.split('.').pop()!.replace(/Activity$/, '');
  return short || 'App';
}

// ---- UI steps <-> events ---------------------------------------------------------------------

/** The step objects the browser UI keeps while recording (see public/index.html). */
export interface UiStep {
  type: string;
  title?: string;
  target?: { kind: string; expr?: string | null; parts?: LocatorParts; quality?: number; warnings?: string[]; viaAncestor?: boolean; evidence?: TargetEvidence } | null;
  x?: number;
  y?: number;
  pre?: boolean;
  mode?: 'both' | 'name' | 'coord';
  args?: Record<string, unknown>;
  sugg?: { assertion: string; expected?: string | number; parts?: LocatorParts; kind?: string; title?: string; reason?: string; on?: boolean }[];
  post?: { assertion: string; expected?: string | number; parts?: LocatorParts; kind?: string; title?: string; reason?: string }[];
  settleMs?: number;
  asset?: string;
  visualTarget?: VisualTarget;
  screen?: Screen;
  screenAfter?: Screen | null;
  secretEnv?: string;
  dataKey?: string;
  scenarioKey?: string;
  comment?: string;
  id?: string;
  at?: string;
  context?: 'NATIVE_APP' | 'WEBVIEW';
  webview?: WebViewRef | null;
}

const toAssertion = (s: { assertion: string; expected?: string | number; parts?: LocatorParts; kind?: string; title?: string; reason?: string }, source: Assertion['source']): Assertion => ({
  kind: s.assertion as AssertionKind,
  ...(s.expected !== undefined ? { expected: s.expected } : {}),
  target: { kind: s.kind ?? (s.parts ? 'testId' : 'coordinate'), parts: s.parts ?? null },
  title: s.title ?? '',
  source,
  ...(s.reason ? { reason: s.reason } : {}),
});

export interface RecordingMeta {
  id: string;
  name: string;
  module: string;
  appPackage: string;
  serial: string | null;
  screen: { width: number; height: number } | null;
  createdAt?: string;
  scenarios?: ScenarioRow[];
  version: string;
}

export function fromUiSteps(steps: UiStep[], meta: RecordingMeta): Recording {
  const now = new Date().toISOString();
  const events = steps.map((st, i): RecordedEvent => {
    if (!ACTION_TYPES.includes(st.type as ActionType)) throw new RecordingError(`step ${i + 1}: unknown action "${st.type}"`);
    const a = st.args ?? {};
    const t = st.target;
    const secretEnv = st.secretEnv ? String(st.secretEnv).toUpperCase() : undefined;
    if (secretEnv && !SECRET_ENV.test(secretEnv)) throw new RecordingError(`step ${i + 1}: "${st.secretEnv}" is not a valid environment variable name (A-Z, 0-9, _)`);
    const accepted = st.post ?? (st.sugg ?? []).filter((s) => s.on);
    const rejected = (st.sugg ?? []).filter((s) => !s.on);
    const screen = st.screen ?? { name: 'App', activity: null };
    if (st.visualTarget !== undefined && (st.type !== 'tap' || st.context === 'WEBVIEW' ||
        t?.kind !== 'coordinate' || !validVisualTarget(st.visualTarget) ||
        !/^[A-Za-z0-9_-]{1,80}\.png$/.test(st.asset || ''))) {
      throw new RecordingError(`step ${i + 1}: invalid visual tap or missing crop`);
    }
    return {
      ...(st.scenarioKey !== undefined ? { scenarioKey: st.scenarioKey } : {}),
      id: st.id ?? `e${i + 1}`,
      seq: i + 1,
      at: st.at ?? now,
      context: st.context === 'WEBVIEW' ? 'WEBVIEW' : 'NATIVE_APP',
      webview: st.context === 'WEBVIEW' ? (st.webview ?? { testId: null, index: 0, count: 1, url: null, title: null }) : null,
      title: st.title ?? '',
      screen,
      screenAfter: st.screenAfter ?? null,
      action: {
        type: st.type as ActionType,
        ...(st.type==='adb_command'?{commandArgs: (()=>{
          if(!Array.isArray(a.commandArgs)||!a.commandArgs.length||a.commandArgs.length>128||a.commandArgs.some(v=>typeof v!=='string'||v.includes('\0')||v.length>16384)||String(a.commandArgs[0]).startsWith('-'))throw new RecordingError(`step ${i+1}: invalid ADB arguments`);
          const args=[...a.commandArgs] as string[];
          if(secretEnv){const index=Number(a.secretIndex);if(!Number.isInteger(index)||index<0||index>=args.length)throw new RecordingError(`step ${i+1}: choose the sensitive argument index`);args[index]='<secret>';}
          return args;
        })(),timeoutMs:(()=>{const value=Number(a.timeoutMs??15000);if(!Number.isInteger(value)||value<1000||value>300000)throw new RecordingError(`step ${i+1}: ADB timeout must be 1000–300000 ms`);return value;})(),...(secretEnv?{secretIndex:Number(a.secretIndex)}:{})}:{}),
        ...(a.key !== undefined ? { key: String(a.key).toUpperCase() } : {}),
        ...(a.direction !== undefined ? { direction: a.direction as RecordedEvent['action']['direction'] } : {}),
        ...(a.distance !== undefined ? { distance: Number(a.distance) } : {}),
        ...(a.from ? { from: a.from as { x: number; y: number } } : {}),
        ...(a.to ? { to: a.to as { x: number; y: number } } : {}),
        ...(a.duration !== undefined ? { durationMs: Number(a.duration) } : {}),
        ...(a.ms !== undefined ? { ms: Number(a.ms) } : {}),
        ...(a.url !== undefined ? { url: String(a.url) } : {}),
        ...(a.activity !== undefined ? { activity: String(a.activity) } : {}),
        ...(a.name !== undefined ? { name: String(a.name) } : {}),
      },
      target: t
        ? {
            kind: t.kind as EventTarget['kind'],
            parts: t.parts ?? null,
            quality: t.quality ?? 0,
            warnings: t.warnings ?? [],
            viaAncestor: !!t.viaAncestor,
            evidence: t.evidence ?? null,
            alternatives: [],
          }
        : null,
      position: Number.isFinite(st.x) && Number.isFinite(st.y) ? { x: st.x!, y: st.y! } : null,
      tapStyle: st.context === 'WEBVIEW' ? 'name' : st.mode ?? (t?.kind === 'coordinate' ? 'coord' : 'both'),
      preCheck: st.pre !== false,
      input: ['type','type_focused'].includes(st.type)||st.type==='adb_command'&&secretEnv ? (secretEnv ? { secretEnv, ...(st.dataKey ? { dataKey: st.dataKey } : {}) } : { text: String(a.text ?? ''), ...(st.dataKey ? { dataKey: st.dataKey } : {}) }) : null,
      check: st.type === 'assert' ? { kind: String(a.assertion) as AssertionKind, ...(a.expected !== undefined ? { expected: a.expected as string | number } : {}) } : null,
      post: accepted.map((s) => toAssertion(s, 'suggested')),
      suggestions: rejected.map((s) => toAssertion(s, 'suggested')),
      observations: { settleMs: Number.isFinite(st.settleMs) ? st.settleMs! : null },
      templateRef: st.asset ? `assets/templates/${st.asset}` : null,
      ...(st.visualTarget ? { visualTarget: st.visualTarget } : {}),
      comment: st.comment ?? null,
      fallback: { strategy: st.mode === 'name' || st.visualTarget ? 'none' : 'coordinate', screen: meta.screen },
      error: null,
    };
  });
  const recording: Recording = {
    schema: RECORDING_SCHEMA,
    version: meta.scenarios === undefined ? 1 : RECORDING_VERSION,
    ...(meta.scenarios === undefined ? {} : { scenarios: meta.scenarios }),
    id: meta.id,
    name: meta.name || 'recorded flow',
    module: meta.module,
    createdAt: meta.createdAt ?? now,
    updatedAt: now,
    generator: { name: 'vortex-android-recorder', version: meta.version },
    app: { package: meta.appPackage },
    device: { serial: meta.serial, screen: meta.screen },
    events,
    migratedFrom: null,
  };
  validateScenarios(recording);
  return recording;
}

/** Back to the UI's step objects, so a saved recording can be reopened, edited and regenerated. */
export function toUiSteps(rec: Recording): UiStep[] {
  return rec.events.map((e) => {
    const a = e.action;
    const args: Record<string, unknown> = {};
    if(a.commandArgs)args.commandArgs=[...a.commandArgs];
    if(a.secretIndex!==undefined)args.secretIndex=a.secretIndex;
    if(a.timeoutMs!==undefined)args.timeoutMs=a.timeoutMs;
    if (a.key) args.key = a.key;
    if (a.direction) args.direction = a.direction;
    if (a.distance !== undefined) args.distance = a.distance;
    if (a.from) args.from = a.from;
    if (a.to) args.to = a.to;
    if (a.durationMs !== undefined) args.duration = a.durationMs;
    if (a.ms !== undefined) args.ms = a.ms;
    if (a.url !== undefined) args.url = a.url;
    if (a.activity !== undefined) args.activity = a.activity;
    if (a.name !== undefined) args.name = a.name;
    if (e.input?.text !== undefined) args.text = e.input.text;
    if (e.check) {
      args.assertion = e.check.kind;
      if (e.check.expected !== undefined) args.expected = e.check.expected;
    }
    const sugg = [
      ...e.post.map((p) => ({ assertion: p.kind, expected: p.expected, parts: p.target.parts ?? undefined, kind: p.target.kind, title: p.title, reason: p.reason ?? 'accepted', on: true })),
      ...e.suggestions.map((p) => ({ assertion: p.kind, expected: p.expected, parts: p.target.parts ?? undefined, kind: p.target.kind, title: p.title, reason: p.reason ?? 'suggested', on: false })),
    ];
    return {
      id: e.id,
      ...(e.scenarioKey !== undefined ? { scenarioKey: e.scenarioKey } : {}),
      at: e.at,
      type: a.type,
      title: e.title,
      target: e.target ? { kind: e.target.kind, expr: null, parts: e.target.parts ?? undefined, quality: e.target.quality, warnings: e.target.warnings, viaAncestor: e.target.viaAncestor, evidence: e.target.evidence ?? undefined } : null,
      ...(e.position ? { x: e.position.x, y: e.position.y } : {}),
      pre: e.preCheck,
      mode: e.tapStyle,
      args,
      sugg,
      ...(e.observations.settleMs !== null ? { settleMs: e.observations.settleMs } : {}),
      ...(e.templateRef ? { asset: e.templateRef.split('/').pop() } : {}),
      ...(e.visualTarget ? { visualTarget: e.visualTarget } : {}),
      screen: e.screen,
      screenAfter: e.screenAfter,
      ...(e.input?.secretEnv ? { secretEnv: e.input.secretEnv } : {}),
      ...(e.input?.dataKey ? { dataKey: e.input.dataKey } : {}),
      ...(e.comment ? { comment: e.comment } : {}),
      ...(e.context === 'WEBVIEW' ? { context: 'WEBVIEW' as const, webview: e.webview } : {}),
    };
  });
}

// ---- migration and validation ----------------------------------------------------------------

/**
 * Reads a Recording from any supported input:
 *  - versions 1 and 2 (validated);
 *  - version 0: a bare array of UI steps, or `{ steps: [...] }` (browser autosave / TPHub v0.1 dumps).
 * Newer versions are refused instead of being guessed at.
 */
export function migrateRecording(input: unknown, meta?: Partial<RecordingMeta>): Recording {
  const obj = input as { schema?: string; version?: number; steps?: UiStep[]; scenarios?: ScenarioRow[] } | UiStep[];
  if (Array.isArray(obj) || (obj && typeof obj === 'object' && Array.isArray((obj as { steps?: unknown }).steps) && !(obj as { schema?: string }).schema)) {
    const steps = Array.isArray(obj) ? obj : (obj as { steps: UiStep[] }).steps;
    const rec = fromUiSteps(steps, {
      id: meta?.id ?? 'migrated',
      name: meta?.name ?? 'recorded flow',
      module: meta?.module ?? 'default',
      appPackage: meta?.appPackage ?? 'com.yourname.tradehub',
      serial: meta?.serial ?? null,
      screen: meta?.screen ?? null,
      scenarios: Array.isArray(obj) ? meta?.scenarios : obj.scenarios ?? meta?.scenarios,
      version: meta?.version ?? 'unknown',
    });
    return { ...rec, migratedFrom: 0 };
  }
  if (!obj || typeof obj !== 'object' || (obj as { schema?: string }).schema !== RECORDING_SCHEMA) throw new RecordingError('not a Vortex recording (missing schema "vortex.recording")');
  const v = (obj as { version?: number }).version;
  if (v === 1 || v === RECORDING_VERSION) return validateRecording(obj as Recording);
  if (typeof v === 'number' && v > RECORDING_VERSION) throw new RecordingError(`this recording was made by a newer Vortex (format version ${v}); this version reads up to ${RECORDING_VERSION}`);
  throw new RecordingError(`unsupported recording version ${String(v)}`);
}

export function validateRecording(r: Recording): Recording {
  const problems: string[] = [];
  if (typeof r.id !== 'string' || !r.id) problems.push('id');
  if (typeof r.name !== 'string') problems.push('name');
  if (!r.app || typeof r.app.package !== 'string') problems.push('app.package');
  if (!Array.isArray(r.events)) problems.push('events');
  else r.events.forEach((e, i) => {
    if (!e || !ACTION_TYPES.includes(e.action?.type)) problems.push(`events[${i}].action.type`);
    if (e?.input?.secretEnv && e.input.text !== undefined) problems.push(`events[${i}].input: a secret must not store its value`);
    if (e?.context === 'WEBVIEW' && !e.webview) problems.push(`events[${i}].webview: a WebView step needs its WebView`);
    if (e?.visualTarget !== undefined && (e.action?.type !== 'tap' || e.context === 'WEBVIEW' ||
        e.target?.kind !== 'coordinate' || !validVisualTarget(e.visualTarget) ||
        !/^assets\/templates\/[A-Za-z0-9_-]{1,80}\.png$/.test(e.templateRef || ''))) {
      problems.push(`events[${i}].visualTarget: invalid visual tap or missing crop`);
    }
    if (e && !e.context) (e as RecordedEvent).context = 'NATIVE_APP'; // files written before Milestone 4
    if (e && e.webview === undefined) (e as RecordedEvent).webview = null;
  });
  if (problems.length) throw new RecordingError(`invalid recording: ${problems.join(', ')}`);
  validateScenarios(r);
  return r;
}

/** Validate all columns before writing files or generating executable test code. */
export function validateScenarios(rec: Recording): void {
  const fields = new Map<string, 'text' | 'count' | 'secret'>();
  for (const event of rec.events) {
    const key = event.scenarioKey;
    if (key === undefined) continue;
    if (typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*$/.test(key) || ['constructor', 'prototype'].includes(key)) {
      throw new RecordingError(`Step ${event.seq} needs a valid scenario column name.`);
    }
    const typing = event.action.type === 'type' || event.action.type === 'type_focused';
    const check = event.action.type === 'assert' && event.check?.kind;
    if (!typing && check !== 'text' && check !== 'contains' && check !== 'count') {
      throw new RecordingError(`Step ${event.seq} cannot use a scenario column.`);
    }
    const kind = typing && event.input?.secretEnv ? 'secret' : check === 'count' ? 'count' : 'text';
    if (fields.has(key) && fields.get(key) !== kind) throw new RecordingError(`Column "${key}" has incompatible step types.`);
    fields.set(key, kind);
  }
  const rows = rec.scenarios;
  if (rows === undefined && !fields.size && rec.version === 1) return;
  if (rec.version !== 2 || !Array.isArray(rows) || !rows.length || !fields.size) {
    throw new RecordingError('Scenario recordings need a bound step and at least one named data row.');
  }
  const names = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (!row || typeof row !== 'object' || typeof row.name !== 'string' || !row.name.trim() ||
        row.name.trim() !== row.name || names.has(row.name)) throw new RecordingError(`Row ${index + 1} needs a unique, trimmed scenario name.`);
    names.add(row.name);
    if (!row.values || typeof row.values !== 'object' || Array.isArray(row.values) ||
        Object.keys(row).some(k => k !== 'values' && k !== 'name')) throw new RecordingError(`Invalid scenario row "${row.name}". Use name and values.`);
    for (const key of Object.keys(row.values)) {
      if (!fields.has(key)) throw new RecordingError(`Unbound column "${key}" in "${row.name}".`);
    }
    for (const [key, kind] of fields) {
      if (!Object.hasOwn(row.values, key)) throw new RecordingError(`Missing "${key}" in "${row.name}".`);
      const v = row.values[key];
      if (kind === 'text' && typeof v === 'string') continue;
      if (kind === 'count' && typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) continue;
      if (kind === 'secret' && v && typeof v === 'object' && Object.keys(v).length === 1 &&
          Object.hasOwn(v, 'env') && typeof v.env === 'string' && SECRET_ENV.test(v.env)) continue;
      throw new RecordingError(`Column "${key}" in "${row.name}" needs ${kind === 'secret' ? 'an environment reference such as {"env":"TEST_PASSWORD"}' : kind === 'count' ? 'a nonnegative integer' : 'a string'}.`);
    }
  }
}
