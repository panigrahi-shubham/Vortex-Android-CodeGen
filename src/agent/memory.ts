// What Vortex remembers about an app between sessions, in four files that a person can read and change:
//   business_rules.json  what must be true. Only the person puts something in.
//   past_bugs.json       faults that the person confirmed.
//   known_flaky.json     tests that passed and failed without a change. Written by verify_test.
//   screen_map.json      screens and controls that were seen. Says what exists, never what is right.
// They lie next to the tests, in .vortex-memory/<app>, so a team can share them. No private data, no AI.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isEditableControl } from '../../public/input-controls.js';
import { assertPackage } from '../device.js';
import { isDynamic } from '../locators.js';
import { screenNameFromActivity } from '../model/recording.ts';
import { atomicWrite } from '../project/project.ts';
import type { TreeNode } from '../tree.js';
import { hasMask, idWords, mask, maskId, withoutIcons, type MaskedNode } from './privacy.ts';
import { AgentError } from './sessions.ts';

export interface Rule { id: string; text: string; screen: string | null; added: string }
export interface Bug { id: string; title: string; screen: string | null; expected: string; actual: string; expected_from: string; test: string | null; status: 'open' | 'fixed'; found: string }
export interface Flaky { test: string; times: number; first: string; last: string; why: string; /** Verified again after the last time. */ stable_since: string | null }
export type ItemKind = 'button' | 'field' | 'switch' | 'text';
export interface Item {
  kind: ItemKind; by: 'id' | 'label' | 'text';
  /** Numbers in an id often belong to the data, so they are kept as "#". */
  value: string;
  name: string;
  /** The visible words, when they differ from the name. */
  text?: string;
  /** Several on one screen, such as rows. */
  many?: true;
  states: string[];
}
export interface KnownScreen { name: string; activity: string | null; first_seen: string; last_seen: string; conditions: string[]; items: Item[] }

const FILES = { business_rules: 'rules', past_bugs: 'bugs', known_flaky: 'tests', screen_map: 'screens' } as const;
export type Topic = keyof typeof FILES;
export const TOPICS = Object.keys(FILES) as Topic[];
const ABOUT: Record<Topic, string> = {
  business_rules: 'What must be true in this app. Tests may take expected results from here. You can add a line by hand: { "text": "..." }.',
  past_bugs: 'Faults that a person confirmed. Vortex uses them to suggest cases.',
  known_flaky: 'Tests that passed and failed without a change of the app. Written by verify_test.',
  screen_map: 'Screens and controls that Vortex has seen. It says what exists, not what is right.',
};
const MAX_SCREENS = 200, MAX_ITEMS = 300;
const today = () => new Date().toISOString().slice(0, 10);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const idOf = (kind: string, s: string) => `${kind}-${createHash('sha1').update(oneLine(s).toLowerCase()).digest('hex').slice(0, 8)}`;
export const plainId = (id: string) => (id.split(':id/').pop() ?? id).replace(/\d+/g, '#');

export function createMemory(outDir: () => string) {
  const file = (app: string, topic: Topic) => path.join(outDir(), '.vortex-memory', assertPackage(app), `${topic}.json`);

  function read<T>(app: string, topic: Topic): T[] {
    const from = file(app, topic);
    let raw: string;
    try { raw = fs.readFileSync(from, 'utf8'); } catch { return []; }
    let data: Record<string, unknown>;
    // A slip of a person's hand must not cost them what they wrote.
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>; } catch (e) { throw new AgentError('MEMORY_BROKEN', `${from} is not valid JSON (${(e as Error).message.slice(0, 120)}). Ask the person to correct it. Vortex does not write over it.`); }
    const list = data?.[FILES[topic]];
    if (!Array.isArray(list)) throw new AgentError('MEMORY_BROKEN', `${from} has no list "${FILES[topic]}". Ask the person to correct it. Vortex does not write over it.`);
    return list.filter((x) => x && typeof x === 'object') as T[];
  }
  const write = (app: string, topic: Topic, list: unknown[]) => { fs.mkdirSync(path.dirname(file(app, topic)), { recursive: true }); atomicWrite(file(app, topic), JSON.stringify({ about: ABOUT[topic], [FILES[topic]]: list }, null, 2) + '\n'); };
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? oneLine(v) : null);

  const rules = (app: string): Rule[] => read<Partial<Rule>>(app, 'business_rules').flatMap((r) => { const text = str(r.text); return text ? [{ id: str(r.id) ?? idOf('rule', text), text, screen: str(r.screen), added: str(r.added) ?? '' }] : []; });
  const bugs = (app: string): Bug[] => read<Partial<Bug>>(app, 'past_bugs').flatMap((b) => { const title = str(b.title); return title ? [{ id: str(b.id) ?? idOf('bug', title), title, screen: str(b.screen), expected: str(b.expected) ?? '', actual: str(b.actual) ?? '', expected_from: str(b.expected_from) ?? '', test: str(b.test), status: b.status === 'fixed' ? 'fixed' as const : 'open' as const, found: str(b.found) ?? '' }] : []; });
  const flaky = (app: string): Flaky[] => read<Flaky>(app, 'known_flaky').filter((f) => typeof f.test === 'string');
  const screens = (app: string): KnownScreen[] => read<KnownScreen>(app, 'screen_map').filter((s) => typeof s.name === 'string').map((s) => ({ ...s, conditions: Array.isArray(s.conditions) ? s.conditions : [], items: Array.isArray(s.items) ? s.items.filter((i) => typeof i?.value === 'string').map((i) => ({ ...i, name: String(i.name ?? i.value), states: Array.isArray(i.states) ? i.states : [] })) : [] }));

  return {
    file, rules, bugs, flaky, screens,
    makeRule: (text: string, screen: string | null): Rule => ({ id: idOf('rule', mask(text)), text: oneLine(mask(text)), screen: screen && oneLine(mask(screen)), added: today() }),
    makeBug: (b: Omit<Bug, 'id' | 'found' | 'status'>): Bug => { const c = (s: string) => oneLine(mask(s)); return { id: idOf('bug', c(b.title)), title: c(b.title), screen: b.screen && c(b.screen), expected: c(b.expected), actual: c(b.actual), expected_from: b.expected_from, test: b.test, status: 'open', found: today() }; },
    putRule(app: string, r: Rule) { write(app, 'business_rules', [...rules(app).filter((x) => x.id !== r.id), r]); },
    putBug(app: string, b: Bug) { write(app, 'past_bugs', [...bugs(app).filter((x) => x.id !== b.id), b]); },
    drop(app: string, id: string) {
      if (rules(app).some((r) => r.id === id)) write(app, 'business_rules', rules(app).filter((r) => r.id !== id));
      else if (bugs(app).some((b) => b.id === id)) write(app, 'past_bugs', bugs(app).filter((b) => b.id !== id));
    },
    /** After verify_test. A stable result does not remove the entry: what was flaky once may be so again. */
    sawTest(app: string, test: string, flakyBecause: string | null) {
      const all = flaky(app), old = all.find((f) => f.test === test);
      if (!flakyBecause) { if (old && !old.stable_since) write(app, 'known_flaky', all.map((f) => (f === old ? { ...f, stable_since: today() } : f))); return; }
      const now: Flaky = { test, times: (old?.times ?? 0) + 1, first: old?.first ?? today(), last: today(), why: oneLine(mask(flakyBecause)).slice(0, 400), stable_since: null };
      write(app, 'known_flaky', [...all.filter((f) => f !== old), now]);
    },
    /** Adds what is on the screen now. Writes only when there is something new. */
    sawScreen(app: string, now: KnownScreen) {
      const all = screens(app), old = all.find((s) => s.name === now.name);
      const next = old ? merge(old, now) : now;
      if (old && JSON.stringify(old) === JSON.stringify(next)) return;
      write(app, 'screen_map', [...all.filter((s) => s !== old), next].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_SCREENS));
    },
  };
}
export type Memory = ReturnType<typeof createMemory>;

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])].sort();
export const keyOf = (i: { by: string; value: string }) => `${i.by}|${i.value}`;
function merge(a: KnownScreen, b: KnownScreen): KnownScreen {
  const items = new Map(a.items.map((i) => [keyOf(i), i]));
  for (const i of b.items) { const o = items.get(keyOf(i)); items.set(keyOf(i), o ? { ...o, ...(o.many || i.many ? { many: true as const } : {}), states: union(o.states, i.states) } : i); }
  return { ...a, activity: b.activity ?? a.activity, last_seen: b.last_seen, conditions: union(a.conditions, b.conditions), items: [...items.values()].slice(0, MAX_ITEMS) };
}

const SCREEN_ID = /(?:^|[-_.])(?:screen|page|fragment)$|(?:Screen|Page|Fragment)$/;
/** A name that stays the same when the data on the screen changes. */
export function screenName(nodes: TreeNode[], masked: MaskedNode[], activity: string | null, size: { width: number; height: number }): string {
  const big = nodes.filter((n) => n.visible !== false && SCREEN_ID.test(plainId(n.identifier)) && n.rect.w * n.rect.h > 0.5 * size.width * size.height).at(-1); // the last one is drawn on top
  if (big) return idWords(maskId(plainId(big.identifier))).replace(/ (?:screen|page|fragment)$/, '');
  const base = screenNameFromActivity(activity && maskId(activity));
  const title = nodes.filter((n) => n.visible !== false && /(?:^|[-_])(?:title|header|toolbar|heading)(?:$|[-_])/i.test(plainId(n.identifier).replace(/([a-z])([A-Z])/g, '$1_$2')) && n.rect.h > 0 && n.rect.y < 0.35 * size.height && withoutIcons(n.text).trim()).sort((a, b) => a.rect.y - b.rect.y || b.rect.h - a.rect.h)[0];
  const words = title && withoutIcons(masked[title.id].text).trim();
  return words && words.length <= 40 && !hasMask(words) && !isDynamic(words) ? `${base}: ${words}` : base;
}

const SWITCH = /(?:Switch|CheckBox|RadioButton|ToggleButton)(?:Compat)?$/i, BUTTON = /(?:Button|Chip|TabView|Spinner|SeekBar|\bTab)$/i;
const PRESSABLE = /(?:^|[-_])(?:button|btn|link|tab|chip|card|row|item|toggle|option|menu|fab)(?:$|[-_])/i;
export function screenSeen(nodes: TreeNode[], masked: MaskedNode[], activity: string | null, size: { width: number; height: number }, conditions: string[]): KnownScreen {
  const items = new Map<string, Item>(), inButton = new Set<number>();
  for (const n of nodes) {
    if (n.parentId !== null && inButton.has(n.parentId)) inButton.add(n.id); // set below for the parent, which comes first
    if (n.visible === false || n.rect.w <= 0 || n.rect.h <= 0 || n.rect.y >= size.height || n.rect.y + n.rect.h <= 0) continue;
    const id = plainId(n.identifier), m = masked[n.id], field = isEditableControl(n), sw = SWITCH.test(n.type), named = /View(?:Group)?$/i.test(n.type) && !/(?:Text|Scroll|Recycler|List|Web|Image)View$/i.test(n.type) && !!n.label && n.rect.w * n.rect.h < 0.5 * size.width * size.height;
    const button = !field && !sw && (BUTTON.test(n.type) || PRESSABLE.test(id.replace(/([a-z])([A-Z])/g, '$1_$2')) && !/TextView$/i.test(n.type) || named && !!id);
    const kind: ItemKind | null = field ? 'field' : sw ? 'switch' : button ? 'button' : n.identifier && withoutIcons(n.text).trim() && !inButton.has(n.id) ? 'text' : null;
    if (!kind) continue;
    if (kind === 'button') inButton.add(n.id);
    const words = withoutIcons(m.label || (field ? '' : m.text) || m.placeholder).trim();
    const by = n.identifier ? 'id' : n.label ? 'label' : 'text', value = n.identifier ? id : words;
    if (!value || value.length > 200 || by !== 'id' && (hasMask(value) || isDynamic(value)) || hasMask(maskId(value)) || /^(?:content|action_bar_root|statusBarBackground|navigationBarBackground)$/.test(value)) continue;
    // The words of a result are what the app shows now. They are not kept, so that nobody takes them for right.
    const keep = (w: string) => kind !== 'text' && !!w && w.length <= 60 && !hasMask(w) && !isDynamic(w), fits = keep(words);
    const shown = field ? '' : withoutIcons(m.text).trim();
    const states = [...(kind === 'text' ? [] : [n.enabled ? 'enabled' : 'disabled']), ...(sw && n.checked !== null ? [n.checked ? 'on' : 'off'] : []), ...(field ? [n.text && n.text !== n.placeholder ? 'filled' : 'empty'] : [])];
    const k = keyOf({ by, value }), old = items.get(k);
    items.set(k, old ? { ...old, many: true, states: union(old.states, states) } : { kind, by, value, name: fits ? words : idWords(value) || value, ...(keep(shown) && shown !== words ? { text: shown } : {}), states: states.sort() });
  }
  return { name: screenName(nodes, masked, activity, size), activity: activity && maskId(activity), first_seen: today(), last_seen: today(), conditions: [...conditions].sort(), items: [...items.values()].slice(0, MAX_ITEMS) };
}
