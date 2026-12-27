/**
 * Feature: launch values in the recorder and in the test run
 * Layer: Integration — node:test, real server in mock mode, headless Chromium via Playwright, real MobileWright runner
 * Real: recorder page, saved recording, generated Plain and POM tests, the runner that starts the app
 * Mocked: the phone (sample screens; the fake driver writes down how the app was started)
 * Guards: values that never reach the app, a restart that becomes a step, values lost on undo, save and reopen,
 *         a new test that keeps the values of the last one, an old runner that ignores the values without a word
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

test('set launch values, record, save, run and reopen', { timeout: 120_000, skip: !pw || !project ? 'Requires VORTEX_PLAYWRIGHT and VORTEX_MOBILEWRIGHT_DIR; skipped, not passed' : false }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-launch-'));
  const out = fs.mkdtempSync(path.join(path.resolve(project!), '.vortex-launch-it-'));
  const driverLog = path.join(tmp, 'driver.jsonl');
  const srv = await startServer(path.join(tmp, 'state'), out, { VORTEX_FAKE_DRIVER_LOG: driverLog });
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    page.setDefaultTimeout(10_000);
    page.on('dialog', (d: any) => d.accept());
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    const sent: any[] = [];
    page.on('request', (r: any) => { if (r.url().endsWith('/api/action')) sent.push(r.postDataJSON()); });
    const code = (text: string) => page.waitForFunction(`document.querySelector('#code').value.includes(${JSON.stringify(text)})`);
    const label = (text: string) => page.waitForFunction(`document.querySelector('#btnLaunch').textContent === ${JSON.stringify(text)}`);
    await page.goto(srv.base);
    await page.locator('#inspectList button').first().waitFor();

    await page.locator('#testSettings summary').click();
    const open = page.locator('#btnLaunch');
    await open.click();
    await page.locator('#launchText').fill('staging');
    await page.getByRole('button', { name: 'Save only' }).click();
    assert.match(await page.locator('#launchError').innerText(), /name=value/);
    await page.locator('#launchText').fill('env=staging\nnote=two words');
    await page.getByRole('button', { name: 'Save and restart the app' }).click();
    await page.getByText('This is not a step').waitFor();
    assert.equal(sent.at(-1).kind, 'restart_app');
    assert.deepEqual(sent.at(-1).launchValues, { env: 'staging', note: 'two words' });
    assert.equal(await page.locator('#steps .step').count(), 0);
    await label('Launch values (2)');
    await code("'note': 'two words'");
    await page.locator('#btnUndo').click();
    await label('Launch values');
    await open.click();
    await page.locator('#launchText').fill('env=staging\nnote=two words');
    await page.getByRole('button', { name: 'Save only' }).click();

    await page.locator('#inspectSearch').fill('home_market_card');
    await page.locator('#inspectList button').first().click();
    await page.locator('[data-ins-action="tap"]').click();
    await page.waitForFunction("document.querySelectorAll('#steps .step').length===1");
    await page.locator('#tname').fill('Launch flow');
    await page.locator('#mode').selectOption('both');
    await page.locator('#btnSave').click();
    await page.waitForFunction("document.querySelector('#saveDlg').open");
    await page.keyboard.press('Escape');

    for (const variant of ['plain', 'pom']) {
      fs.writeFileSync(driverLog, '');
      const started = await srv.api('/api/runs', { engine: 'mobilewright', scope: 'case', module: 'general', case: 'launch-flow', variant });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      let run: any;
      for (let i = 0; i < 240; i++) {
        run = (await srv.api('/api/runs/' + started.body.id)).body;
        if (!['queued', 'starting', 'running'].includes(run.status)) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(run.status, 'passed', run.summary + '\n' + String(run.output).slice(-2000));
      const starts = fs.readFileSync(driverLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.op === 'launchApp');
      assert.deepEqual(starts.map((l) => l.args), [{ env: 'staging', note: 'two words' }], variant);
    }

    // a new test starts clean; opening the saved one brings the values back
    await page.locator('#btnNewFile').click();
    await page.locator('#newFileName').fill('Other');
    await page.locator('#newFileForm button[type=submit]').click();
    await label('Launch values');
    await page.evaluate("document.querySelector('#runDlg').showModal()");
    await page.evaluate("const b=document.createElement('button');b.dataset.open='general/launch-flow';document.querySelector('#runDlg').append(b);b.click()");
    await label('Launch values (2)');

    // an older runner would start the app without the values
    const old = path.join(tmp, 'old');
    fs.mkdirSync(path.join(old, 'node_modules', '@mobilewright', 'test'), { recursive: true });
    fs.writeFileSync(path.join(old, 'node_modules', '@mobilewright', 'test', 'package.json'), JSON.stringify({ name: '@mobilewright/test', version: '1.3.0' }));
    fs.cpSync(path.join(out, 'general'), path.join(old, 'generated', 'general'), { recursive: true });
    const srv2 = await startServer(path.join(tmp, 'state2'), path.join(old, 'generated'));
    try {
      const refused = await srv2.api('/api/runs', { engine: 'mobilewright', scope: 'case', module: 'general', case: 'launch-flow' });
      assert.equal(refused.status, 409);
      assert.match(refused.body.error, /need MobileWright 1\.5\. The installed runner is 1\.3\.0/);
    } finally { await stopServer(srv2.child); }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await stopServer(srv.child);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});
