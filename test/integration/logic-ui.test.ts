/**
 * Feature: building If / Else / Repeat logic in the recorder UI without writing code
 * Layer: Integration — node:test, real server in mock mode, headless Chromium via Playwright
 * Real: recorder page, Logic menu, step editor, draft persistence, project preview (Plain)
 * Mocked: the phone (sample screens)
 * Guards: logic steps that cannot be added from the UI, blocks wrapped around the wrong steps, lost edits,
 *         previews that do not contain the logic, page errors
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

test('a tester builds If / Else / Fail / End and wraps a recorded step in Repeat from the Logic menu', { timeout: 90_000, skip: !pw ? 'Playwright is unavailable; skipped, not passed' : false }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-logic-ui-'));
  const srv = await startServer(path.join(tmp, 'state'), path.join(tmp, 'out'));
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    const answers: (string | null)[] = [];
    page.on('dialog', async (d: { type(): string; accept(v?: string): Promise<void>; dismiss(): Promise<void> }) => {
      const a = answers.shift();
      if (a === null || a === undefined) await d.dismiss(); else await d.accept(a);
    });
    // menu items are matched from their start, so "Else" never picks "Else if..."
    const item = (label: string) => page.locator('#menu button').filter({ hasText: new RegExp('^' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\.\\.\\.| \\(|$)') }).first();
    const logic = async (label: string, ...replies: (string | null)[]) => {
      answers.push(...replies);
      await page.locator('#btnLogic').click();
      await item(label).click();
    };
    const cards = () => page.locator('#steps .step');

    await page.goto(srv.base);
    await page.locator('#inspectSearch').fill('home_search_input');
    await page.locator('#inspectList button').first().click();

    // If "Search" is visible (wait 1 s) -> tap Search -> Else -> Fail -> End
    await logic('If');
    answers.push('1');
    await item('is visible').click();
    await page.waitForFunction("document.querySelectorAll('#steps .step').length===1");
    await page.locator('[data-ins-action="tap"]').click();
    await page.waitForFunction("document.querySelectorAll('#steps .step').length===2");
    await logic('Else');
    await logic('Fail with message', 'Search box is missing');
    await logic('End');
    await page.waitForFunction("document.querySelectorAll('#steps .step').length===5");

    // wrap the recorded tap (step 2) in Repeat 3 times
    await logic('Repeat N times', '3', '2');
    await page.waitForFunction("document.querySelectorAll('#steps .step').length===7");
    const heads = await cards().locator('.hd b').allInnerTexts();
    assert.deepEqual(heads.map((h: string) => h.split(' (')[0]), ['IF "Home Search Query Input" is visible', 'REPEAT 3 times', heads[2].split(' (')[0], 'END', 'ELSE', 'FAIL: Search box is missing', 'END']);
    assert.match(heads[2], /^Tap/);
    // indentation follows the blocks
    const margins = await cards().evaluateAll((els: { style: { marginLeft: string } }[]) => els.map((e) => e.style.marginLeft || '0px'));
    assert.deepEqual(margins, ['0px', '18px', '36px', '18px', '0px', '18px', '0px']);
    assert.match(await page.locator('#recordingReview summary').innerText(), /Recording review/);
    assert.doesNotMatch(await page.locator('#recordingReview').evaluate((e: { textContent: string | null }) => e.textContent ?? ''), /has no End|must come after|only works inside/);

    // edit the repeat count in the step editor
    await cards().nth(1).locator('[data-edit]').click();
    await page.locator('#editTimes').fill('4');
    await page.locator('#stepEditForm button[type="submit"]').click();
    await page.waitForFunction("document.querySelector('#step-1 .hd b').textContent==='REPEAT 4 times'");

    // the draft and the generated test contain the logic
    let data = (await srv.api('/api/draft')).body.data;
    for (let n = 0; n < 30 && data?.steps?.length !== 7; n++) { await page.waitForTimeout(100); data = (await srv.api('/api/draft')).body.data; }
    assert.deepEqual(data.steps.map((s: { type: string }) => s.type), ['if', 'repeat', 'tap', 'end', 'else', 'fail', 'end']);
    const preview = await srv.api('/api/project/preview', { steps: data.steps, name: 'logic ui', module: 'logic', pkg: 'com.yourname.tradehub', frameworks: ['mobilewright'], mode: 'plain' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual(preview.body.issues, []);
    const code = preview.body.files.find((f: { role: string }) => f.role === 'entry').content as string;
    assert.match(code, /if \(await vortexCondition\(\(\) => screen\.getByTestId\(id\('home_search_input'\)\)\.isVisible\(\), 1000\)\) \{/);
    assert.match(code, /for \(let pass1 = 1; pass1 <= 4; pass1\+\+\) \{/);
    assert.match(code, /throw new Error\('Step 6: Search box is missing'\);/);

    // an unclosed block is explained in the review panel and by the preview
    await logic('Repeat N times', '2', '');
    await page.waitForFunction("/Step 8: This Repeat has no End yet/.test(document.querySelector('#recordingReview').textContent)");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await stopServer(srv.child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
