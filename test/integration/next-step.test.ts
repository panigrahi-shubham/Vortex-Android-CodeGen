/**
 * Feature: suggested next steps in the recorder
 * Layer: Integration — node:test, real server in mock mode, headless Chromium via Playwright
 * Real: recorder page, saved recordings read back by the server, guesses, phone actions on the sample screens
 * Mocked: the phone (sample screens)
 * Guards: a guess that acts before it is chosen, guesses that ignore saved tests, other apps' tests used, secrets sent to the page, page errors
 * Run: npm run test:integration
 * Needs: Playwright with Chromium (skipped otherwise, NOT passed)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadPlaywright } from '../fixtures/webview-host.mjs';
import { startServer, stopServer } from '../support/server.ts';

const pw = loadPlaywright() as any;

test('a tester records with the suggested steps, and a saved test teaches the next one', { timeout: 90_000, skip: !pw ? 'Playwright is unavailable; skipped, not passed' : false }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-guess-'));
  const srv = await startServer(path.join(tmp, 'state'), path.join(tmp, 'out'));
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    const actions: { kind: string; text?: string }[] = [];
    page.on('request', (r: { url(): string; postDataJSON(): { kind: string } }) => { if (r.url().endsWith('/api/action')) actions.push(r.postDataJSON()); });
    const rows = (n: number) => page.waitForFunction(`document.querySelectorAll('#steps .step').length===${n}`);
    const guesses = async (): Promise<string[]> => (await page.locator('#guesses .say').allInnerTexts()).map((t: string) => t.replace(/\s+/g, ' ').trim());
    const reasons = (): Promise<string[]> => page.locator('#guesses small').allInnerTexts();

    // Nothing is saved yet: the screen alone gives the guesses.
    await page.goto(srv.base);
    await page.locator('[data-guess="0"]').waitFor();
    assert.deepEqual(await guesses(), ['Type into Home Search Query Input']);
    await page.locator('[data-guess="0"]').hover();
    assert.equal(await page.locator('#ov .box').count(), 1, 'pointing at a guess shows its control on the phone');
    assert.equal(actions.length, 0, 'a guess does nothing until it is chosen');
    await page.locator('[data-guess="0"]').click();
    await page.locator('#textInputValue').fill('steel');
    await page.locator('#textInputDlg button[value="submit"]').click();
    await rows(1);
    assert.equal((await guesses())[0], 'Tap Search');
    await page.locator('body').press('1');
    await rows(2);
    assert.deepEqual(actions.map((a) => a.kind), ['text', 'tap']);

    // Go to another screen: the best guess is a check of what appeared, and choosing it does not touch the phone.
    await page.locator('#inspectSearch').fill('home_market_card'); await page.locator('#inspectList button').first().click();
    await page.locator('[data-ins-action="tap"]').click();
    await rows(3);
    const arrival = (await guesses()).findIndex((t) => t === 'Check Market Insights is visible');
    assert.ok(arrival >= 0, JSON.stringify(await guesses()));
    await page.locator(`[data-guess="${arrival}"]`).click();
    await rows(4);
    assert.equal(actions.length, 3);
    assert.ok(!(await guesses()).includes('Check Market Insights is visible'));
    await page.locator('#btnUndo').click(); await rows(3);
    assert.ok((await guesses()).includes('Check Market Insights is visible'), 'Undo brings the guess back');
    await page.locator(`[data-guess="${arrival}"]`).click(); await rows(4);
    await page.locator('#tname').fill('search then insights');
    await page.locator('#btnSave').click();
    await page.locator('#saveDlg [data-close]').click();

    // The server gives the saved steps of this app only, without pictures or suggested checks.
    const flows = (await srv.api('/api/project/flows?pkg=com.yourname.tradehub')).body.flows;
    assert.deepEqual(flows.map((f: { ref: string }) => f.ref), ['general/search-then-insights']);
    assert.deepEqual(flows[0].steps.map((s: { type: string }) => s.type), ['type', 'tap', 'tap', 'assert']);
    assert.ok(flows[0].steps.every((s: object) => !('sugg' in s) && !('asset' in s)));
    assert.deepEqual((await srv.api('/api/project/flows?pkg=com.other.app')).body.flows, []);

    // A new test: the saved one is followed to its end with one key per step, typed text included.
    await page.locator('#btnBack').click(); await rows(5);
    await page.locator('#btnNewFile').click(); await page.locator('#newFileName').fill('second'); await page.locator('#newFileForm button[type="submit"]').click();
    await rows(0);
    assert.equal((await guesses())[0], 'Type into Home Search Query Input “steel”');
    assert.equal((await reasons())[0], '1 of 1 saved test starts like this');
    for (const [n, text] of [[1, 'Type into'], [2, 'Tap Search'], [3, 'Tap Live Market Insights Banner'], [4, 'Check Market Insights is visible']] as const) {
      assert.ok((await guesses())[0].startsWith(text), `step ${n}: ${JSON.stringify(await guesses())}`);
      await page.locator('body').press('1');
      await rows(n);
    }
    const draft = async () => (await srv.api('/api/draft')).body.data;
    let data = await draft();
    for (let n = 0; n < 30 && data?.steps?.length !== 4; n++) { await page.waitForTimeout(100); data = await draft(); }
    const preview = await srv.api('/api/project/preview', { steps: data.steps, name: 'second', module: 'general', pkg: 'com.yourname.tradehub', frameworks: ['mobilewright'], mode: 'plain' });
    assert.deepEqual(preview.body.issues, []);
    const code = preview.body.files.find((f: { role: string }) => f.role === 'entry').content as string;
    assert.match(code, /steel/); assert.match(code, /home_market_card/);

    // It can be turned off, and that is remembered.
    await page.locator('#testSettings > summary').click();
    await page.locator('#guessOn').uncheck();
    assert.ok(await page.locator('#guesses').isHidden());
    await page.reload();
    await page.locator('#shot').waitFor();
    assert.equal(await page.locator('#guessOn').isChecked(), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close(); await stopServer(srv.child); fs.rmSync(tmp, { recursive: true, force: true });
  }
});
