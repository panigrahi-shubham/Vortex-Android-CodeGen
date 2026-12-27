/**
 * Feature: building If / Else / Repeat logic in the recorder UI without writing code
 * Layer: Integration — node:test, real server in mock mode, headless Chromium via Playwright
 * Real: recorder page, chosen-control panel, step list, insertion marker, Undo, draft persistence, project preview (Plain)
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

test('a tester builds If / Otherwise / Repeat with forms, and every edit keeps the blocks closed', { timeout: 90_000, skip: !pw ? 'Playwright is unavailable; skipped, not passed' : false }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-logic-ui-'));
  const srv = await startServer(path.join(tmp, 'state'), path.join(tmp, 'out'));
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    const rows = (n: number) => page.waitForFunction(`document.querySelectorAll('#steps .step').length===${n}`);
    const text = async () => (await page.locator('#steps > .step, #steps > #marker').allInnerTexts()).map((t: string) => t.split('\n').filter((x) => !/^\d+$/.test(x)).join(' ').replace(/ The screen did not change.*/, '').trim());
    const choose = async () => { await page.locator('#inspectSearch').fill('home_search_input'); await page.locator('#inspectList button').first().click(); };
    const actions: string[] = [];
    page.on('request', (r: { url(): string }) => { if (r.url().endsWith('/api/action')) actions.push(r.url()); });
    const name = 'Home Search Query Input';

    await page.goto(srv.base);
    assert.match(await page.locator('#marker').innerText(), /add the first step/);
    await choose();

    // The If form adds a closed block, and the next step goes inside it. Nothing is tapped yet.
    await page.locator('[data-ins-form="if"]').click();
    await page.locator('#inspectDetail [name=wait]').fill('1');
    await page.locator('#inspectDetail button[type=submit]').click();
    await rows(3);
    assert.deepEqual(await text(), [`If ${name} is visible, waiting up to 1 s`, 'New steps go here', 'Otherwise', 'End of If']);
    await page.locator('[data-ins-check="0"]').click();
    await rows(4);
    assert.equal(actions.length, 0, 'choosing a control and adding checks never touches the phone');
    await page.locator('[data-ins-action="tap"]').click();
    await rows(5);
    assert.equal(actions.length, 1);

    // + on Otherwise moves the marker there; the message is typed in the row
    await page.locator('#step-3 .line [data-at]').click();
    await page.locator('#btnFail').click();
    await rows(6);
    await page.locator('[data-fail="4"]').fill('Search box is missing');
    await page.locator('[data-fail="4"]').press('Tab');

    // wrap the recorded tap (step 3) in a Repeat, then use the count buttons
    await page.locator('#btnRepeat').click();
    await page.locator('#blockForm [name=wrap]').check();
    await page.locator('#blockForm [name=from]').fill('3');
    await page.locator('#blockForm [name=to]').fill('4');
    await page.locator('#blockForm button[type=submit]').click();
    await page.waitForFunction("/cut through/.test(document.querySelector('#toast').textContent)");
    await page.locator('#blockForm [name=to]').fill('3');
    await page.locator('#blockForm button[type=submit]').click();
    await rows(8);
    await page.locator('[data-times="2"][data-by="1"]').click();
    const expected = [`If ${name} is visible, waiting up to 1 s`, `Check ${name} is visible`, 'Repeat −4+ times', `Tap ${name}`, 'End of repeat', 'New steps go here', 'Otherwise', 'Fail with', 'End of If'];
    assert.deepEqual(await text(), expected);
    const margins = await page.locator('#steps .step').evaluateAll((els: { style: { marginLeft: string } }[]) => els.map((e) => parseInt(e.style.marginLeft) || 0));
    assert.deepEqual(margins, [0, 28, 28, 56, 28, 0, 28, 0]);
    assert.ok(await page.locator('#recordingReview').isHidden(), 'nothing to check: every block is closed');

    // delete takes the whole block; Undo brings it back exactly
    await page.locator('#step-2 [data-del]').click(); await rows(5);
    await page.locator('#btnUndo').click(); await rows(8);
    assert.deepEqual(await text(), expected);
    await page.locator('#step-0 [data-del]').click(); await rows(0);
    await page.keyboard.press('Control+z'); await rows(8);

    // move and unwrap keep blocks whole
    await page.locator('[data-more="2"]').click();
    await page.locator('[data-move="2"][data-offset="-1"]').click();
    assert.equal((await text())[1].slice(0, 6), 'Repeat');
    await page.locator('#btnUndo').click();
    assert.deepEqual(await text(), expected);

    // the draft and the generated test contain the logic
    let data = (await srv.api('/api/draft')).body.data;
    for (let n = 0; n < 30 && !(data?.steps?.length === 8 && data.steps[2].type === 'repeat'); n++) { await page.waitForTimeout(100); data = (await srv.api('/api/draft')).body.data; }
    assert.deepEqual(data.steps.map((s: { type: string }) => s.type), ['if', 'assert', 'repeat', 'tap', 'end', 'else', 'fail', 'end']);
    const preview = await srv.api('/api/project/preview', { steps: data.steps, name: 'logic ui', module: 'logic', pkg: 'com.yourname.tradehub', frameworks: ['mobilewright'], mode: 'plain' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual(preview.body.issues, []);
    const code = preview.body.files.find((f: { role: string }) => f.role === 'entry').content as string;
    assert.match(code, /if \(await vortexCondition\(\(\) => screen\.getByTestId\(id\('home_search_input'\)\)\.isVisible\(\), 1000\)\) \{/);
    assert.match(code, /for \(let pass1 = 1; pass1 <= 4; pass1\+\+\) \{/);
    assert.match(code, /throw new Error\('Step 7: Search box is missing'\);/);

    // a second condition for the same If, and Repeat until with its limit and text
    await choose();
    await page.locator('[data-more="0"]').click();
    await page.locator('[data-else-if="0"]').click();
    await page.locator('#inspectDetail [name=check]').selectOption({ label: 'contains the text' });
    await page.locator('#inspectDetail [name=text]').fill('steel');
    await page.locator('#inspectDetail button[type=submit]').click();
    await rows(9);
    await page.locator('#step-8 [data-at]').click();
    await page.locator('[data-ins-form="while"]').click();
    await page.locator('#inspectDetail [name=until]').selectOption('1');
    await page.locator('#inspectDetail [name=check]').selectOption({ label: 'is enabled' });
    await page.locator('#inspectDetail [name=max]').fill('7');
    await page.locator('#inspectDetail button[type=submit]').click();
    await rows(11);
    const after = await text();
    assert.equal(after[5], `Otherwise, if ${name} contains “steel”`);
    assert.deepEqual(after.slice(-3), [`Repeat until ${name} is enabled, at most 7 times`, 'New steps go here', 'End of repeat']);
    assert.match(await page.locator('#recordingReview').innerText(), /Things to check/, 'an empty repeat is pointed out');
    await page.locator('#btnBreak').click();
    await rows(12);

    // text marked as secret cannot come back with Undo
    await page.locator('[data-ins-action="type"]').click();
    await page.locator('#textInputValue').fill('not-for-history');
    await page.locator('#textInputDlg button[value="submit"]').click();
    await rows(13);
    await page.locator('[data-more="11"]').click();
    await page.locator('[data-sens="11"]').check();
    await page.waitForFunction("document.querySelector('#btnUndo').disabled");
    assert.doesNotMatch(await page.locator('#steps').innerText(), /not-for-history/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await stopServer(srv.child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
