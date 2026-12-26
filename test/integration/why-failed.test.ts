/**
 * Feature: why a test failed, and a bug report to copy
 * Layer: Integration — MobileWright's real runner, Vortex's real runner, server and page
 * Mocked: the phone (fake driver) and adb (scripted log lines). Passing here is NOT real-device verification.
 * Guards: a crash that does not reach the result, a report without steps or evidence, secrets in a report, a phone that
 *         does not answer blocking or changing the result, a missing failure screenshot, a copy button that copies something else
 * Run: VORTEX_MOBILEWRIGHT_DIR=/path/to/project-with-@mobilewright/test npm run test:integration
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DeviceLeases } from '../../src/devices/device-lease.ts';
import type { Adb } from '../../src/devices/device-manager.ts';
import { detectMobilewright, MobilewrightRunner } from '../../src/engines/mobilewright/runner.ts';
import { buildCase, saveCase } from '../../src/project/project.ts';
import { bugReports, loadReport, renderHtml, writeMeta } from '../../src/reports/report.ts';
import { loadPlaywright } from '../fixtures/webview-host.mjs';
import { PKG, sampleRecording, SAMPLES } from '../support/sample-flow.ts';
import { startServer, stopServer } from '../support/server.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DRIVER = path.join(ROOT, 'test', 'fixtures', 'fake-mobilewright-driver.mjs');
const MW = process.env.VORTEX_MOBILEWRIGHT_DIR ? path.resolve(process.env.VORTEX_MOBILEWRIGHT_DIR) : '';
const noMw = MW && detectMobilewright(MW).ok ? false : 'VORTEX_MOBILEWRIGHT_DIR does not point to a project with @mobilewright/test: skipped, NOT passed';
const pw = loadPlaywright() as any;
const AHEAD = 3600; // this phone's clock is an hour ahead
const SECRET = 'hunter2-very-secret';

function setup() {
  const out = fs.mkdtempSync(path.join(MW, '.vortex-why-it-'));
  process.env.VORTEX_FAKE_SAMPLES = SAMPLES;
  const rec = sampleRecording();
  rec.events[4].check = { ...rec.events[4].check!, expected: 99 }; // fails on the products screen
  const ref = { module: 'shop', case: 'role' };
  const b = buildCase(rec, ref, { frameworks: ['mobilewright'], mode: 'both', target: 'pom', size: { width: 1080, height: 2400 } });
  saveCase(out, ref, { recording: rec, files: b.files, assets: [], mode: 'both', target: 'pom', frameworks: ['mobilewright'], generator: 'it' });
  return { out, files: b.files.filter((f) => f.role === 'entry').map((f) => path.join('shop', 'role', f.path)) };
}

/** A phone whose app crashed two seconds after it was opened. */
function crashingPhone() {
  const calls: string[][] = [];
  let begin = 0;
  const adb: Adb = async (args) => {
    calls.push(args);
    if (args.includes('date')) { begin = Date.now(); return `${Date.now() / 1000 + AHEAD}\n`; }
    const now = Date.now() / 1000 + AHEAD;
    assert.ok(Number(args[args.indexOf('-t') + 1]) >= begin / 1000 + AHEAD - 2, 'only the log of this run is read');
    const l = (at: number, tag: string, text: string) => `${at.toFixed(3)}  4242  4242 E ${tag}: ${text}`;
    return [l(now - 1.5, 'am_proc_start', `[0,4242,10234,${PKG},next-top-activity,{x}]`), l(now - 1, 'AndroidRuntime', `Process: ${PKG}, PID: 4242`), l(now - 1, 'AndroidRuntime', `java.lang.IllegalStateException: bad login ${SECRET}`), l(now - 1, 'AndroidRuntime', `\tat ${PKG}.Edit.save(Edit.kt:9)`)].join('\n');
  };
  return { adb, calls };
}

test('a crash on the phone becomes the cause, with steps, screenshot and a safe report', { skip: noMw, timeout: 120_000 }, async () => {
  const { out, files } = setup();
  process.env.VORTEX_SECRET_WHY = SECRET;
  try {
    const phone = crashingPhone();
    const leases = new DeviceLeases();
    const runner = new MobilewrightRunner({ leases, runsDir: path.join(out, '.runs'), testDriverModule: DRIVER, adb: phone.adb });
    for (const file of files) {
      const { id } = await runner.start({ testsDir: out, files: [file], serial: 'mock-device', appPackage: PKG, timeoutMs: 60_000 });
      const r = await runner.wait(id);
      const f = r.failed[0];
      assert.equal(r.status, 'failed');
      assert.equal(f.diagnosis?.kind, 'app-crashed', file);
      assert.deepEqual(f.diagnosis?.evidence, ['java.lang.IllegalStateException: bad login ****', `at ${PKG}.Edit.save(Edit.kt:9)`]);
      assert.equal(f.steps?.length, 5);
      assert.equal(f.steps?.at(-1), f.step);
      // the screen at the failing step, not the home screen after the app was closed
      const shot = r.artifacts.filter((a) => a.type === 'screenshot');
      assert.equal(shot.length, 1);
      assert.equal(shot[0].test, f.test);
      const dir = runner.get(id).dir;
      assert.ok(fs.readFileSync(path.join(dir, shot[0].file!)).equals(fs.readFileSync(path.join(SAMPLES, 'products.png'))));
      writeMeta(dir, { id, engine: 'mobilewright', label: 'role', files: [file], appPackage: PKG, device: { serial: 'SERIAL-123', model: 'Pixel', androidVersion: '14', sdk: 34, simulated: false }, buildType: 'release', appVersion: '2.1', retry: null });
      const report = loadReport(dir)!;
      const [text] = bugReports(report);
      for (const s of [`Title: The app crashed - ${f.step!.slice(3)}`, `${f.step}   <-- failed here`, '- java.lang.IllegalStateException: bad login ****', `App: ${PKG} 2.1, release build`, 'Phone: Pixel, Android 14', 'failure-screen.png']) assert.ok(text.includes(s), `${s}\n---\n${text}`);
      assert.ok(!text.includes(SECRET) && !text.includes('SERIAL-123') && !text.includes(out));
      assert.ok(renderHtml(report).includes('at ' + PKG + '.Edit.save'));
      assert.equal(leases.holder('mock-device'), null);
    }
    assert.ok(phone.calls.every((c) => c[1] === 'mock-device' && ['date', 'logcat'].some((w) => c.includes(w))), 'the phone is only read');
  } finally {
    delete process.env.VORTEX_SECRET_WHY;
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('a phone that cannot answer changes nothing', { skip: noMw, timeout: 120_000 }, async () => {
  const { out, files } = setup();
  try {
    const runner = new MobilewrightRunner({ leases: new DeviceLeases(), runsDir: path.join(out, '.runs'), testDriverModule: DRIVER, adb: async (args) => { if (args.includes('date')) return `${Date.now() / 1000}`; throw new Error('device offline'); } });
    const r = await runner.wait((await runner.start({ testsDir: out, files: [files[0]], serial: 'mock-device', appPackage: PKG, timeoutMs: 60_000 })).id);
    assert.deepEqual([r.status, r.failed[0].diagnosis?.kind, r.failed[0].diagnosis?.evidence], ['failed', 'count-mismatch', undefined]);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the page shows the reason and copies the report, after a run and from the saved results', { skip: noMw || (pw ? false : 'Playwright is unavailable; skipped, not passed'), timeout: 120_000 }, async () => {
  const { out, files } = setup();
  const state = path.join(out, '.state');
  // one crashed run from an earlier session
  const runner = new MobilewrightRunner({ leases: new DeviceLeases(), runsDir: path.join(state, 'runs'), testDriverModule: DRIVER, adb: crashingPhone().adb });
  const earlier = await runner.start({ testsDir: out, files: [files[0]], serial: 'mock-device', appPackage: PKG, timeoutMs: 60_000, label: 'crashed run' });
  await runner.wait(earlier.id);
  const browser = await pw.chromium.launch();
  const srv = await startServer(state, out);
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    const copied = async () => { await page.locator('#toast', { hasText: 'Bug report copied' }).waitFor(); return (await page.evaluate(() => (globalThis as any).navigator.clipboard.readText())).replace(/\r\n/g, '\n'); };
    await page.goto(srv.base);
    await page.locator('#btnReports').click();
    await page.locator('#repList .rr', { hasText: 'crashed run' }).click();
    await page.locator('#repDetail', { hasText: 'Likely cause: The app crashed' }).waitFor();
    await page.locator('#repDetail code', { hasText: '.Edit.save(Edit.kt:9)' }).waitFor();
    if (process.env.WHY_SHOT) await page.screenshot({ path: process.env.WHY_SHOT });
    await page.locator('#repDetail [data-bug]').click();
    assert.match(await copied(), /^Title: The app crashed - /);
    await page.locator('#repDlg').evaluate((d: any) => d.close());

    await page.locator('#btnRuns').click();
    await page.locator('[data-runcase="shop/role"]').first().click();
    await page.locator('#rResult [data-bug]').waitFor({ timeout: 60_000 });
    assert.equal(await page.locator('#rResult .shots img').count(), 1, 'the failure screenshot is shown');
    await page.locator('#toast').evaluate((t: any) => { t.textContent = ''; });
    await page.locator('#rResult [data-bug]').click();
    const text = await copied();
    assert.match(text, /^Title: Expected 99 elements, found \d+ - /);
    const id = await page.locator('#rResult [data-bug]').getAttribute('data-bug');
    assert.equal(fs.readFileSync(path.join((await srv.api(`/api/reports/${id}`)).body.dir, 'bug-report-1.txt'), 'utf8'), text);

    // straight to the step that failed: the test opens, and the step is marked
    await page.locator('#rResult [data-fixcase="shop/role"]').click();
    await page.locator('#steps .step.failed').waitFor();
    assert.equal(await page.locator('#steps .step.failed').count(), 1);
    assert.equal(await page.locator('#runDlg').evaluate((d: any) => d.open), false);
    assert.equal(await page.locator('#step-4').evaluate((s: any) => s.classList.contains('failed')), true, 'step 5 is the one that failed');
    assert.match(await page.locator('#step-4').innerText(), /Failed in the last run/);
    assert.ok(await page.locator('#step-4 .more').isVisible(), 'its settings are open');
    if (process.env.FIX_SHOT) await page.screenshot({ path: process.env.FIX_SHOT });
    // an older run points at its step as well; a step that is gone is not guessed
    await page.locator('#step-4 [data-del]').click();
    await page.locator('#btnReports').click();
    await page.locator('#repList .rr', { hasText: 'crashed run' }).click();
    await page.locator('#repDetail [data-fixcase]').click();
    await page.locator('#toast', { hasText: 'You changed this step after the run' }).waitFor();
    await page.locator('#repDlg').evaluate((d: any) => d.close());
    await page.locator('#btnUndo').click();
    await page.locator('#btnReports').click();
    await page.locator('#repList .rr', { hasText: 'crashed run' }).click();
    await page.locator('#repDetail [data-fixcase]').click();
    await page.locator('#step-4.failed').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await stopServer(srv.child);
    fs.rmSync(out, { recursive: true, force: true });
  }
});
