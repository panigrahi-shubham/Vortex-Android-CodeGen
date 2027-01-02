// suggest_cases: what no saved test covers on a screen, and which old faults are like it. Facts and gaps for the
// connected AI to turn into cases. Fixed rules, no AI, and never an expected result.

import fs from 'node:fs';
import path from 'node:path';
import type { LocatorParts, RecordedEvent } from '../model/recording.ts';
import { migrateRecording } from '../model/recording.ts';
import { caseDir, listProject } from '../project/project.ts';
import { CONDITIONS } from './conditions.ts';
import { keyOf, plainId, type Bug, type Flaky, type Item, type KnownScreen, type Rule } from './memory.ts';
import { idWords } from './privacy.ts';

export interface SavedTest { test: string; events: RecordedEvent[]; rows: Record<string, unknown>[] }

export function testsOf(outDir: string, app: string, limit = 500): SavedTest[] {
  const out: SavedTest[] = [];
  for (const m of listProject(outDir).modules) for (const c of m.cases) {
    if (out.length >= limit) return out;
    try {
      const rec = migrateRecording(JSON.parse(fs.readFileSync(path.join(caseDir(outDir, { module: c.module, case: c.case }), 'recording.json'), 'utf8')));
      if (rec.app.package === app) out.push({ test: `${c.module}/${c.case}`, events: rec.events, rows: (rec.scenarios ?? []).map((r) => r.values) });
    } catch { /* a recording that cannot be read covers nothing */ }
  }
  return out;
}

/** Everything a locator points at, the way the screen map writes it. */
function keysOf(p: LocatorParts | null | undefined): string[] {
  if (!p) return [];
  if (p.by === 'scoped') return [...(p.container ? [keyOf({ by: 'id', value: plainId(p.container) })] : []), ...(p.inner ? [keyOf({ by: p.inner.by, value: p.inner.by === 'id' ? plainId(p.inner.value) : p.inner.value })] : [])];
  return p.value && ['id', 'label', 'text'].includes(p.by) ? [keyOf({ by: p.by, value: p.by === 'id' ? plainId(p.value) : p.value })] : [];
}
function pointsAt(e: RecordedEvent): string[] {
  const t = e.target, ev = t?.evidence;
  return [...keysOf(t?.parts), ...(ev?.identifier ? [keyOf({ by: 'id', value: plainId(ev.identifier) })] : [])];
}

interface Try { what: string; done: (v: string) => boolean; needs?: RegExp }
const num = (v: string) => (/^-?\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : null);
const EMAIL = /e-?mail/, PHONE = /phone|mobile/, NUMBER = /qty|quantity|amount|price|count|number of|stock|limit|percent|discount|moq/, PASSWORD = /password|passcode/, CODE = /\botp\b|\bpin\b|verification code/, SEARCH = /search|find/, TAX = /gstin?|\bpan\b|ifsc/, COUPON = /coupon|promo|voucher/;
const TRIES: Try[] = [
  { what: 'empty', done: (v) => v === '' },
  { what: 'only spaces', done: (v) => v !== '' && !v.trim() },
  { what: 'very long (300 letters)', done: (v) => v.length >= 200 },
  { what: 'signs such as \' " < > &', done: (v) => /['"<>&]/.test(v) },
  { needs: EMAIL, what: 'an email without @', done: (v) => !!v.trim() && !v.includes('@') },
  { needs: EMAIL, what: 'an email with a space before or after it', done: (v) => v.includes('@') && v !== v.trim() },
  { needs: EMAIL, what: 'an email in capital letters', done: (v) => v.includes('@') && /[A-Z]/.test(v) },
  { needs: PHONE, what: 'one digit too few', done: (v) => /^\d{9}$/.test(v) },
  { needs: PHONE, what: 'one digit too many', done: (v) => /^\d{11}$/.test(v) },
  { needs: PHONE, what: 'letters in the number', done: (v) => /\d/.test(v) && /[a-z]/i.test(v) },
  { needs: NUMBER, what: '0', done: (v) => num(v) === 0 },
  { needs: NUMBER, what: 'a negative number', done: (v) => (num(v) ?? 0) < 0 },
  { needs: NUMBER, what: 'a decimal number', done: (v) => /^\d+\.\d+$/.test(v) },
  { needs: NUMBER, what: 'a very large number', done: (v) => (num(v) ?? 0) >= 100_000 },
  { needs: NUMBER, what: 'the limits from the rules: just below, exactly, and just above', done: () => false },
  { needs: PASSWORD, what: 'a wrong password', done: () => false },
  { needs: CODE, what: 'a wrong code', done: () => false },
  { needs: CODE, what: 'too few digits', done: (v) => /^\d{1,3}$/.test(v) },
  { needs: TAX, what: 'a wrong format', done: () => false },
  { needs: COUPON, what: 'an unknown code', done: () => false },
  { needs: COUPON, what: 'small letters', done: (v) => /[a-z]/.test(v) },
  { needs: SEARCH, what: 'words that find nothing', done: () => false },
  { needs: SEARCH, what: 'a part of a word', done: () => false },
];

/** A test may find a control by its words although it has an id. */
const aliases = (i: Item) => [keyOf(i), ...(i.kind === 'text' ? [] : [keyOf({ by: 'label', value: i.name }), keyOf({ by: 'text', value: i.name }), ...(i.text ? [keyOf({ by: 'text', value: i.text })] : [])])];

const NOISE = new Set('a an and are as at be button by can do error field for from has have id in input is it label link list must no not of on or page screen shown shows text than that the then this title to user view when with'.split(' '));
export const wordsOf = (...s: (string | null | undefined)[]): Set<string> => new Set(s.flatMap((x) => idWords((x ?? '').replace(/\//g, ' ')).split(' ')).map((w) => w.replace(/(?<=\w{3})s$/, '')).filter((w) => w.length > 2 && !NOISE.has(w)));
const shared = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w));
const sameScreen = (a: string | null, b: string) => !!a && a.trim().toLowerCase() === b.toLowerCase();

export interface SuggestInput { screen: KnownScreen; tests: SavedTest[]; rules: Rule[]; bugs: Bug[]; flaky: Flaky[] }

export function suggest(o: SuggestInput) {
  const { screen } = o;
  const acted = new Set<string>(), checked = new Set<string>(), typed = new Map<string, { values: string[]; secret: boolean }>(), touching = new Set<string>(), cited = new Set<string>();
  const here = new Set(screen.items.map(keyOf));
  let offlineTest = false;
  for (const t of o.tests) for (const e of t.events) {
    const keys = pointsAt(e);
    if (e.action.type === 'network' && keys.length === 0) offlineTest = true;
    if (keys.some((k) => here.has(k) && k.startsWith('id|'))) touching.add(t.test);
    for (const id of (e.comment ?? '').match(/\brule-[0-9a-f]{8}\b/g) ?? []) cited.add(id);
    for (const k of keys) {
      (e.check ? checked : acted).add(k);
      if (e.action.type === 'clear') (typed.get(k) ?? typed.set(k, { values: [], secret: false }).get(k)!).values.push('');
      if (e.input) {
        const v = typed.get(k) ?? typed.set(k, { values: [], secret: false }).get(k)!;
        if (e.input.text !== undefined) v.values.push(e.input.text);
        if (e.input.secretEnv) v.secret = true;
        const data = e.input.dataKey;
        if (data) for (const row of t.rows) if (row[data] !== undefined && typeof row[data] !== 'object') v.values.push(String(row[data]));
      }
    }
    for (const p of e.post) for (const k of keysOf(p.target.parts)) checked.add(k);
  }
  const element = (i: Item) => ({ by: i.by, value: i.value, name: i.name, ...(i.many ? { many: true } : {}) });
  const untested = screen.items.flatMap((i): (ReturnType<typeof element> & { kind: Item['kind']; gap: string })[] => {
    const used = (set: Set<string>) => aliases(i).some((k) => set.has(k));
    if (i.kind === 'text') return used(checked) ? [] : [{ ...element(i), kind: i.kind, gap: 'no test checks it' }];
    if (used(acted)) return [];
    return [{ ...element(i), kind: i.kind, gap: used(checked) ? 'checked, but no test uses it' : 'no test uses it' }];
  });
  const inputs = screen.items.filter((i) => i.kind === 'field').map((i) => {
    const words = [...idWords(i.value).split(' '), i.name.toLowerCase()].join(' '), all = aliases(i).flatMap((k) => typed.get(k) ?? []), values = all.flatMap((t) => t.values);
    return { ...element(i), tested_values: values.length + (all.some((t) => t.secret) ? 1 : 0), not_tested: TRIES.filter((x) => (!x.needs || x.needs.test(words)) && !values.some(x.done)).map((x) => x.what) };
  }).filter((i) => i.not_tested.length);
  const states = [
    ...CONDITIONS.filter((c) => !screen.conditions.includes(c) && !(c === 'offline' && offlineTest)).map((c) => ({ state: c.replace('_', ' '), gap: 'this screen was never looked at in this state', how: `set_condition ${c}` })),
    ...screen.items.filter((i) => i.kind === 'switch' && i.states.includes('on') !== i.states.includes('off')).map((i) => ({ state: `"${i.name}" ${i.states.includes('on') ? 'off' : 'on'}`, gap: 'never seen this way' })),
    ...screen.items.filter((i) => i.kind !== 'text' && !i.many && i.states.includes('disabled') && !i.states.includes('enabled')).map((i) => ({ state: `"${i.name}" enabled`, gap: 'only seen disabled: find out what enables it' })),
    ...(screen.items.some((i) => i.many) ? [{ state: 'the list without entries', gap: 'Vortex cannot see whether this was tested' }, { state: 'the list with one entry, and with very many', gap: 'Vortex cannot see whether this was tested' }] : []),
  ];
  const mine = wordsOf(screen.name, ...screen.items.flatMap((i) => [i.name, i.by === 'id' ? i.value : ''])), kinds = wordsOf(screen.name, ...screen.items.filter((i) => i.kind !== 'text').map((i) => i.value));
  const near = <T extends { screen: string | null }>(list: T[], words: (x: T) => Set<string>, least: number) => list.map((x) => { const same = sameScreen(x.screen, screen.name), common = shared(words(x), mine); return { x, same, common, score: (same ? 10 : 0) + common.length + shared(words(x), kinds).length / 2 }; })
    .filter((r) => r.same || r.common.length >= least).sort((a, b) => b.score - a.score);
  const why = (r: { same: boolean; common: string[] }) => [r.same ? 'the same screen' : '', r.common.length ? `the same words: ${r.common.slice(0, 5).join(', ')}` : ''].filter(Boolean).join('; ');
  const similar = near(o.bugs, (b) => wordsOf(b.title, b.expected, b.actual, b.screen), 2).slice(0, 8).map((r) => ({ id: r.x.id, title: r.x.title, screen: r.x.screen, expected: r.x.expected, actual: r.x.actual, status: r.x.status, test: r.x.test, similar_because: why(r) }));
  const rules = near(o.rules, (x) => wordsOf(x.text, x.screen), 1).slice(0, 20).map((r) => ({ id: r.x.id, text: r.x.text, has_test: cited.has(r.x.id), fits_because: why(r) }));
  return {
    untested_elements: untested.slice(0, 60), ...(untested.length > 60 ? { more_untested_elements: untested.length - 60 } : {}),
    untested_inputs: inputs.slice(0, 30), untested_states: states.slice(0, 30), similar_past_bugs: similar, business_rules: rules,
    known_flaky: o.flaky.filter((f) => touching.has(f.test) && !f.stable_since).map((f) => ({ test: f.test, times: f.times, last: f.last, why: f.why })),
    tests_on_this_screen: [...touching].sort().slice(0, 50),
  };
}
