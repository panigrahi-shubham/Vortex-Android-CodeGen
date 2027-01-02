// The StockPilot benchmark: the same cases on the original app and on a copy with 20 planted faults, through the MCP server.
// node bench/stockpilot/run.ts --serial <device> --clean <apk> --buggy <apk> --results <folder> [--only case,case] [--no-tests]
// It installs both builds and deletes the data of StockPilot on that device. Use an emulator or a phone for tests.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMcp, type ToolAnswer } from '../../test/support/mcp.ts';
import { startServer, stopServer } from '../../test/support/server.ts';
import { STOCKPILOT } from './bugs.ts';
import { CASES, KNOWN, PROOFS, RULES, SWEEP } from './cases.ts';
import { markdown, score, type Build, type Results } from './report.ts';
import { Tester } from './tester.ts';

const option = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const need = (name: string) => { const v = option(name); if (!v) throw new Error(`${name} is missing`); return v; };
const serial = need('--serial'), apk = { clean: path.resolve(need('--clean')), buggy: path.resolve(need('--buggy')) }, results = path.resolve(need('--results')), only = option('--only')?.split(','), APP = STOCKPILOT.app;
for (const f of Object.values(apk)) if (!fs.existsSync(f)) throw new Error(`${f} does not exist`);
const began = Date.now(), seconds = (t: number) => Math.round((Date.now() - t) / 100) / 10;
fs.mkdirSync(results, { recursive: true });

const out = fs.mkdtempSync(path.join(process.cwd(), '.vortex-bench-')), state = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-bench-'));
const srv = await startServer(state, out, {}, ['--device', serial, '--no-open']);
const ai = await startMcp(['--no-start', '--port', new URL(srv.base).port], {}, 'StockPilot benchmark');

// ---- the person: allows what the cases need, and refuses everything else
const token = /name="vortex-window" content="(\w+)"/.exec(await (await fetch(srv.base)).text())![1];
const windowCall = async (op: string, body: object = {}) => (await fetch(`${srv.base}/api/agent/window/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Vortex-Window': token }, body: JSON.stringify(body) })).json() as Promise<{ approvals?: { id: string; what: string; because: string }[] }>;
const EXPECTED = [/^Remember the business rule: /, /^Verify the test /, /^Tap "Send reset link"/, /^Tap "Clear/];
const asked: string[] = [];
let over = false;
const person = (async () => {
  while (!over) {
    for (const a of (await windowCall('poll', { visible: true }).catch(() => ({ approvals: [] }))).approvals ?? []) {
      const allow = EXPECTED.some((e) => e.test(a.what));
      asked.push(`${allow ? 'allowed' : 'refused'}: ${a.what}`);
      if (!allow) console.log(`the person refused (${a.because}): ${a.what.slice(0, 120)}`);
      console.log(`    [person] ${asked.at(-1)}`);
      await windowCall('decide', { id: a.id, allow });
    }
    await new Promise((r) => setTimeout(r, 400));
  }
})();

let n = 0;
const keep = (name: string, r: ToolAnswer) => {
  const base = path.join(results, `${String(++n).padStart(3, '0')}-${name.replace(/[^\w-]+/g, '-')}`);
  fs.writeFileSync(`${base}.txt`, r.text);
  r.pictures.forEach((p, i) => fs.writeFileSync(`${base}-${i + 1}.png`, p));
};
const r: Results = { date: new Date().toISOString().slice(0, 10), phone: '', stockpilot: STOCKPILOT.commit, vortex: '', cases: [], proofs: [], sweep: [], reported: [], approvals: 0, actions: 0, minutes: 0 };
const ruleIds: Record<string, string> = {};
const save = () => fs.writeFileSync(path.join(results, 'results.json'), JSON.stringify(r, null, 1));

async function round(build: Build) {
  const t = new Tester(ai.call, serial, APP, (name, a) => keep(`${build}-${name}`, a));
  const doubt = async (name: string) => { try { keep(`${build}-${name}`, await ai.call('get_screen')); } catch { /* the phone does not answer */ } };
  console.log(`\n== ${build === 'clean' ? 'the original app' : 'the app with the planted bugs'}`);
  t.adb('install', '-r', apk[build]);
  if (!Object.keys(ruleIds).length) for (const [name, text] of Object.entries(RULES)) ruleIds[name] = (await t.tool('remember', { what: 'business_rule', text })).own.remembered;
  const cases = CASES.filter((c) => !only || only.includes(c.id));
  for (const needs of ['login', 'home'] as const) {
    if (needs === 'login') await t.firstStart(); else await t.signIn();
    for (const c of cases.filter((x) => x.needs === needs)) {
      const t0 = Date.now();
      let findings: string[] = [], error: string | null = null, again: string | null = null;
      for (let turn = 0; turn < 2; turn++) {
        try { findings = await c.run(t, build); error = null; break; }
        catch (e) {
          error = (e as Error).message.slice(0, 500);
          again ??= error;
          await doubt(`${c.id}-stopped`);
          // Once more from a fresh start of the app, like a person who got lost.
          await t.act({ action: 'open_app' }).catch(() => {}); await t.look().catch(() => {});
        }
      }
      r.cases.push({ id: c.id, build, findings, error, second_try: again, seconds: seconds(t0) });
      if (findings.length || error) await doubt(c.id);
      console.log(`  ${error ? 'STOP' : findings.length ? 'WRONG' : 'ok   '} ${c.id} (${seconds(t0)} s)${error ? `: ${error}` : findings.map((f) => `\n        ${f}`).join('')}`);
      save();
    }
  }
  if (build === 'clean' && !only) for (const [link, id] of SWEEP) {
    try {
      await t.open(link, id);
      const p = (await t.check(link)).map((x) => `${x.problem} (${x.sure}): ${x.what}`);
      r.sweep.push({ screen: link, findings: p });
      console.log(`  look at ${link}: ${p.length ? p.map((x) => `\n        ${x}`).join('') : 'nothing'}`);
    } catch (e) { r.sweep.push({ screen: link, findings: [], error: (e as Error).message.slice(0, 300) }); console.log(`  look at ${link}: STOP ${(e as Error).message.slice(0, 300)}`); }
  }
  if (!process.argv.includes('--no-tests')) for (const p of PROOFS) {
    const t0 = Date.now(), test = `bench/${p.name.replaceAll(' ', '-')}`;
    let verdict = 'COULD NOT RUN', reasons: string[] = [], runs = 0;
    try {
      await t.look();
      if (build === 'clean') keep(`${build}-write-${p.name}`, await t.tool('generate_test', { name: p.name, module: 'bench', steps: p.steps, checks: [{ ...p.check, expected_from: 'business_rules', rule: ruleIds[p.rule], note: RULES[p.rule] }] }));
      let a = await t.tool('verify_test', { test });
      while (a.own.finished === false) a = await t.tool('get_job', { job_id: a.own.job_id, wait_seconds: 45 });
      keep(`${build}-verify-${p.name}`, a);
      verdict = a.own.verdict ?? verdict; reasons = a.data.reasons ?? a.own.reasons ?? []; runs = (a.data.runs ?? []).length;
    } catch (e) { reasons = [(e as Error).message.slice(0, 500)]; }
    r.proofs.push({ name: p.name, build, bug: p.bug, verdict, reasons, runs, seconds: Math.round(seconds(t0)) });
    console.log(`  test "${p.name}": ${verdict} (${seconds(t0)} s) ${reasons.join(' ')}`);
    save();
  }
  r.reported.push(...t.reported.map((what) => ({ build, what })));
  r.actions += t.actions;
}

let failed: unknown = null;
try {
  execFileSync('adb', ['-s', serial, 'install', '-r', apk.clean], { timeout: 180_000 });
  const locked = await ai.call('lock_device', { serial, app: APP });
  if (locked.isError || !locked.own.locked) throw new Error(locked.text);
  const prop = (name: string) => execFileSync('adb', ['-s', serial, 'shell', 'getprop', name], { encoding: 'utf8' }).trim();
  r.phone = `${/^emulator-/.test(serial) ? 'emulator' : prop('ro.product.model')}, Android ${prop('ro.build.version.release')}`;
  r.vortex = (JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string }).version;
  await round('clean');
  await round('buggy');
} catch (e) { failed = e; } finally {
  over = true;
  await person;
  await ai.call('release_device').catch(() => {});
  await ai.stop();
  if (fs.existsSync(out)) fs.cpSync(out, path.join(results, 'tests'), { recursive: true, filter: (f) => !/node_modules|\.(?:zip|webm|mp4)$/.test(f) });
  fs.writeFileSync(path.join(results, 'vortex.log'), srv.log());
  await stopServer(srv.child);
  fs.rmSync(out, { recursive: true, force: true });
}
r.approvals = asked.length;
r.minutes = Math.round((Date.now() - began) / 6000) / 10;
save();
const text = markdown(r, score(r, CASES, KNOWN));
fs.writeFileSync(path.join(results, 'report.md'), text);
console.log(`\n${text}`);
if (failed) { console.error(failed); process.exit(1); }
