/**
 * Feature: fake server answers in the recorder and in the test run
 * Layer: Integration — node:test, real server in mock mode, headless Chromium via Playwright, real MobileWright runner
 * Real: recorder page, live rules, saved recording, generated Plain and POM tests, MobileWright's device.route()
 * Mocked: the phone (sample screens) and its server requests (test/fixtures/network-app.mjs)
 * Guards: a rule that never reaches the app, a step without its rule, answers left on after a run, a release build
 *         without an explanation, an old runner that does not know device.route()
 * Run: npm run test:integration
 * Needs: Playwright with Chromium and VORTEX_MOBILEWRIGHT_DIR (skipped otherwise, NOT passed)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadPlaywright } from '../fixtures/webview-host.mjs';
import { startServer, stopServer } from '../support/server.ts';

const pw = loadPlaywright() as any;
const project = process.env.VORTEX_MOBILEWRIGHT_DIR;
const skip = !pw || !project ? 'Requires VORTEX_PLAYWRIGHT and VORTEX_MOBILEWRIGHT_DIR; skipped, not passed' : false;

async function finished(srv: Awaited<ReturnType<typeof startServer>>, body: Record<string, unknown>) {
  const started = await srv.api('/api/runs', { engine: 'mobilewright', scope: 'case', module: 'general', ...body });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  for (let i = 0; i < 480; i++) {
    const run = (await srv.api('/api/runs/' + started.body.id)).body;
    if (!['queued', 'starting', 'running'].includes(run.status)) return run;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('the run did not finish');
}

test('fake an answer while recording, go back to the real server, save and run', { timeout: 180_000, skip }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-net-'));
  const out = fs.mkdtempSync(path.join(path.resolve(project!), '.vortex-net-it-'));
  const driverLog = path.join(tmp, 'driver.jsonl');
  const srv = await startServer(path.join(tmp, 'state'), out, { VORTEX_FAKE_DRIVER_LOG: driverLog });
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    page.setDefaultTimeout(10_000);
    page.on('dialog', (d: any) => d.accept());
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    const shot = (name: string) => (process.env.VORTEX_SHOTS ? page.screenshot({ path: path.join(process.env.VORTEX_SHOTS, name + '.png') }) : null);
    const stepCount = (n: number) => page.waitForFunction(`document.querySelectorAll('#steps .step').length===${n}`);
    const tap = async (id: string) => {
      await page.locator('#inspectSearch').fill(id);
      await page.locator('#inspectList button').first().click();
      await page.locator('[data-ins-action="tap"]').click();
    };
    const openPanel = async () => { await page.locator('#btnMore').click(); await page.getByRole('button', { name: 'Fake a server answer…' }).click(); };
    const banner = page.locator('#netBanner');
    await page.goto(srv.base);
    await page.locator('#inspectList button').first().waitFor();
    assert.equal(await banner.isVisible(), false);

    // find out what the app asks for
    await openPanel();
    await page.locator('#netWatch').click();
    await page.locator('#netWatching').waitFor();
    await page.locator('#netDlg [data-close]').click();
    assert.match(await banner.innerText(), /listing what the app asks/);
    assert.equal(await page.locator('#steps .step').count(), 0, 'listing is not a step');
    await tap('home_my_products_button');
    await stepCount(1);
    await page.locator('#netPick').click();
    await page.locator('#netSeen button').first().waitFor();
    await page.setViewportSize({ width: 1366, height: 640 }); // a laptop: the list must not shrink to nothing
    assert.match(await page.locator('#netSeen').innerText(), /GET \/api\/products/);
    assert.doesNotMatch(await page.locator('#netSeen').innerText(), /token|4711/);
    await page.locator('#netSeen button').first().click();
    assert.equal(await page.locator('#netForm [name=address]').inputValue(), '/api/products');
    await page.setViewportSize({ width: 1500, height: 1000 });

    // a mistake is explained in the window
    await page.locator('#netForm [value=error]').check();
    await page.locator('#netForm [name=errorStatus]').fill('200');
    await page.locator('#netUse').click();
    assert.match(await page.locator('#netError').innerText(), /400 to 599/);
    await page.locator('#netForm [name=errorStatus]').fill('503');
    await shot('dialog-error');
    await page.locator('#netUse').click();
    await stepCount(2);
    assert.match(await page.locator('#step-1').innerText(), /Fake the server for\s*\/api\/products\s*with server error 503/);
    assert.match(await banner.innerText(), /gets fake server answers. \/api\/products: server error 503/);
    await shot('banner');

    // the app on the phone really gets it
    await page.locator('#btnBack').click();
    await stepCount(3);
    await tap('home_my_products_button');
    await stepCount(4);
    assert.equal((await srv.api('/api/network')).body.seen[0].count, 2);

    // back to the real server: a step, and nothing left on the phone
    await page.locator('#netReset').click();
    await stepCount(5);
    assert.match(await page.locator('#step-4').innerText(), /Back to the real server/);
    assert.match(await banner.innerText(), /listing/);
    await page.locator('#netStop').click();
    await banner.waitFor({ state: 'hidden' });
    assert.equal((await srv.api('/api/network')).body.state, 'off');

    // change the saved answer without the phone
    await page.locator('[data-more="1"]').click();
    await page.locator('[data-edit="1"]').click();
    assert.equal(await page.locator('#netUse').isVisible(), false);
    assert.equal(await page.locator('#netForm [name=errorStatus]').inputValue(), '503');
    await page.locator('#netForm [value=reply]').check();
    await page.locator('#netForm [name=body]').fill('{"items": [');
    assert.match(await page.locator('#netJson').innerText(), /not valid JSON/);
    await page.locator('#netForm [name=body]').fill('{"items": []}');
    assert.match(await page.locator('#netJson').innerText(), /Valid JSON/);
    await shot('dialog-reply');
    await page.locator('#netAdd').click();
    await page.waitForFunction(`document.querySelector('#step-1').innerText.includes('your answer (status 200)')`);
    await page.waitForFunction(`document.querySelector('#code').value.includes('{"items": []}')`);
    await page.locator('#btnUndo').click();
    await page.waitForFunction(`document.querySelector('#step-1').innerText.includes('server error 503')`);

    await page.locator('#tname').fill('Fake server');
    await page.locator('#testSettings summary').click();
    await page.locator('#mode').selectOption('both');
    // answers that are still on must not reach the test run
    await srv.api('/api/network', { action: 'add', rule: { answer: 'offline', address: '' } });
    await page.locator('#btnSave').click();
    await page.waitForFunction("document.querySelector('#saveDlg').open");
    await page.keyboard.press('Escape');
    for (const variant of ['plain', 'pom']) {
      fs.writeFileSync(driverLog, '');
      const run = await finished(srv, { case: 'fake-server', variant });
      assert.equal(run.status, 'passed', run.summary + '\n' + String(run.output).slice(-2500));
      assert.equal((await srv.api('/api/network')).body.state, 'off', 'switched off before the run');
      const answers = fs.readFileSync(driverLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.op === 'answer');
      assert.deepEqual(answers.map((a) => [a.from, a.status]), [['server', 200], ['test', 503]], variant);
    }
    assert.deepEqual(errors, []);

    // an older runner does not know device.route()
    const old = path.join(tmp, 'old');
    fs.mkdirSync(path.join(old, 'node_modules', '@mobilewright', 'test'), { recursive: true });
    fs.writeFileSync(path.join(old, 'node_modules', '@mobilewright', 'test', 'package.json'), JSON.stringify({ name: '@mobilewright/test', version: '1.5.0' }));
    fs.cpSync(path.join(out, 'general'), path.join(old, 'generated', 'general'), { recursive: true });
    const srv2 = await startServer(path.join(tmp, 'state2'), path.join(old, 'generated'));
    try {
      const refused = await srv2.api('/api/runs', { engine: 'mobilewright', scope: 'case', module: 'general', case: 'fake-server' });
      assert.equal(refused.status, 409);
      assert.match(refused.body.error, /needs MobileWright 1\.6\. The installed runner is 1\.5\.0/);
    } finally { await stopServer(srv2.child); }
  } finally {
    await browser.close();
    await stopServer(srv.child);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('every kind of answer runs in MobileWright, and a release build is explained', { timeout: 180_000, skip }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-net-'));
  const out = fs.mkdtempSync(path.join(path.resolve(project!), '.vortex-net-it-'));
  const driverLog = path.join(tmp, 'driver.jsonl');
  const screen = { name: 'Main', activity: null };
  const net = (args: Record<string, unknown>) => ({ type: 'network', title: '', args, screen });
  const open = { type: 'tap', title: 'My Products', mode: 'name', screen, target: { kind: 'testId', parts: { by: 'id', value: 'com.yourname.tradehub:id/home_my_products_button' }, quality: 1, warnings: [] } };
  const home = { type: 'press', title: 'Back', args: { key: 'BACK' }, screen };
  const wait = { type: 'sleep', title: '', args: { ms: 1500 }, screen };
  const save = (name: string, steps: unknown[]) => ({ steps, name, module: 'general', pkg: 'com.yourname.tradehub', frameworks: ['mobilewright'], mode: 'plain' });
  const srv = await startServer(path.join(tmp, 'state'), out, { VORTEX_FAKE_DRIVER_LOG: driverLog });
  let release: Awaited<ReturnType<typeof startServer>> | null = null;
  try {
    const saved = await srv.api('/api/project/save', save('answers', [
      net({ answer: 'offline', address: '/api/products', once: true }), open, home, open, home,
      net({ answer: 'reply', address: '/api/products', status: 404, body: '{"why":"it\'s gone"}' }), open, home,
      net({ answer: 'slow', address: '/api/products', seconds: 1 }), open, wait, home, { type: 'network_reset', title: '', args: {}, screen }, open,
      { type: 'close_app', title: '', args: {}, screen }, net({ answer: 'offline', address: '' }), { type: 'launch_app', title: '', args: {}, screen }, open,
    ]));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const run = await finished(srv, { case: 'answers' });
    assert.equal(run.status, 'passed', run.summary + '\n' + String(run.output).slice(-2500));
    const got = fs.readFileSync(driverLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.op === 'answer');
    assert.deepEqual(got.map((a) => a.error ?? `${a.from} ${a.status}`), ['internetdisconnected', 'server 200', 'test 404', 'test 404', 'server 200', 'internetdisconnected']);
    assert.equal(got[2].body, '{"why":"it\'s gone"}');
    assert.ok(got[3].ms >= 1000, 'the slow answer came late');

    release = await startServer(path.join(tmp, 'state2'), out, { VORTEX_FAKE_NETWORK_ERROR: 'com.yourname.tradehub is not debuggable' });
    const refused = await release.api('/api/network', { action: 'add', rule: { answer: 'offline', address: '' } });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /this is a release build/);
    const failed = await finished(release, { case: 'answers' });
    assert.equal(failed.status, 'failed');
    const report = (await release.api('/api/reports/' + failed.id)).body;
    assert.match(JSON.stringify(report), /Fake server answers need a debug build/);
  } finally {
    await stopServer(srv.child);
    if (release) await stopServer(release.child);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('a real phone connection: release builds are refused, debug builds reach the real Mobilecli', { timeout: 60_000, skip: process.platform === 'win32' ? 'POSIX fake adb executable; hardware not exercised' : skip }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-net-adb-'));
  const bin = path.join(tmp, 'bin'), flags = path.join(tmp, 'flags.txt'), calls = path.join(tmp, 'calls.txt');
  fs.mkdirSync(bin);
  fs.writeFileSync(flags, 'HAS_CODE ALLOW_BACKUP');
  fs.writeFileSync(path.join(bin, 'adb'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');
if (args[0] === 'devices') console.log('List of devices attached\\nphone-one device usb:1 model:One');
else if (args.includes('package')) console.log('    flags=[ ' + fs.readFileSync(${JSON.stringify(flags)}, 'utf8') + ' ]');
`, { mode: 0o755 });
  const srv = await startServer(path.join(tmp, 'state'), path.join(tmp, 'out'), { PATH: bin + path.delimiter + process.env.PATH }, ['--device', 'phone-one', '--no-open']);
  try {
    const add = () => srv.api('/api/network', { action: 'add', rule: { answer: 'offline', address: '' } });
    const release = await add();
    assert.equal(release.body.code, 'RELEASE_BUILD', JSON.stringify(release.body));
    fs.writeFileSync(flags, 'DEBUGGABLE HAS_CODE');
    const debug = await add(); // Mobilecli runs for real, and does not find this made-up phone
    assert.equal(debug.body.code, 'NETWORK_FAILED', JSON.stringify(debug.body));
    assert.match(debug.body.error, /phone-one/);
    assert.equal((await srv.api('/api/network')).body.state, 'off');
    assert.equal((await srv.api('/api/network', { action: 'explode' })).status, 400);
    assert.doesNotMatch(fs.readFileSync(calls, 'utf8'), /kill-server/);
  } finally { await stopServer(srv.child); fs.rmSync(tmp, { recursive: true, force: true }); }
});
