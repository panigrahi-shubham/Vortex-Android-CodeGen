// Small things a tester meets every day: Enter in a dialog, saving over another test, the test data table, and results.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startServer, stopServer } from '../support/server.ts';

const mwDir = process.env.VORTEX_MOBILEWRIGHT_DIR;
const browserPath = process.env.VORTEX_PLAYWRIGHT;

test('recorder: Enter types, saving over another test asks, test data is a table, results open the newest run',
  { skip: !mwDir || !browserPath ? 'set VORTEX_MOBILEWRIGHT_DIR and VORTEX_PLAYWRIGHT' : false, timeout: 100_000 }, async () => {
  const out = fs.mkdtempSync(path.join(process.cwd(), '.vortex-polish-'));
  const srv = await startServer(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-polish-state-')), out);
  let browser: any;
  const titles = async () => (await srv.api('/api/project/recording?module=general&case=recorded-flow')).body.steps.map((s: any) => s.title);
  try {
    browser = await createRequire(path.join(browserPath!, 'package.json'))('playwright').chromium.launch();
    const open = async () => {
      const page = await (await browser.newContext()).newPage();
      const asked: string[] = [], errors: string[] = [];
      let answer = false;
      page.on('dialog', (d: any) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
      page.on('pageerror', (e: Error) => errors.push(e.message));
      await page.goto(srv.base);
      const pick = async (id: string) => { await page.locator('#inspectSearch').fill(id); await page.locator('#inspectList button').first().click(); };
      const save = async () => { await page.locator('#btnSave').click(); await page.locator('#saveDlg [data-close]').click(); };
      return { page, asked, errors, pick, save, say: (yes: boolean) => { answer = yes; } };
    };

    // ---- the first test: type with Enter
    const first = await open();
    await first.pick('home_search_input');
    await first.page.locator('[data-ins-action="type"]').click();
    await first.page.locator('#textInputValue').fill('steel');
    await first.page.locator('#textInputValue').press('Enter');
    await first.page.locator('#steps .step').first().waitFor();
    assert.match(await first.page.locator('#steps .step').first().innerText(), /Type into[\s\S]*steel/);
    await first.pick('home_search_input');
    await first.page.locator('[data-ins-action="type"]').click();
    await first.page.locator('#textInputValue').fill('copper');
    await first.page.locator('#textInputDlg').getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await first.page.locator('#steps .step').count(), 1, 'Cancel still cancels');
    await first.save();
    const saved = await titles();

    // ---- test data without JSON
    await first.page.locator('#testSettings > summary').click();
    await first.page.locator('#btnScenarios').click();
    assert.ok(await first.page.locator('#scenarioAdd').isDisabled(), 'no row without a value to change');
    await first.page.getByRole('button', { name: 'Change the value of step 1 per row' }).click();
    const column = await first.page.locator('#scenarioBindings [data-index="0"]').inputValue();
    assert.match(column, /^[a-z][A-Za-z0-9]*$/);
    await first.page.locator('#scenarioAdd').click();
    await first.page.locator('#scenarioAdd').click();
    await first.page.locator('[data-cell="0:name"]').fill('Steel');
    await first.page.locator('[data-cell="1:name"]').fill('Copper');
    await first.page.locator(`[data-cell="1:${column}"]`).fill('copper');
    await first.page.locator('#scenarioBindings [data-index="0"]').fill('word'); // a renamed column keeps its values
    await first.page.locator('#scenarioBindings [data-index="0"]').press('Tab');
    assert.equal(await first.page.locator('[data-cell="1:word"]').inputValue(), 'copper');
    await first.page.locator('#scenarioAdd').click();
    await first.page.getByRole('button', { name: 'Remove row 3' }).click();
    await first.page.locator('#scenarioApply').click();
    await first.page.locator('#scenarioDialog').waitFor({ state: 'hidden' });
    await first.page.locator('#btnScenarios', { hasText: 'Test data (2 rows)' }).waitFor();
    await first.save();
    assert.deepEqual((await srv.api('/api/project/recording?module=general&case=recorded-flow')).body.recording.scenarios,
      [{ name: 'Steel', values: { word: 'steel' } }, { name: 'Copper', values: { word: 'copper' } }]);
    assert.deepEqual(first.asked, [], 'saving the same test again does not ask');

    // ---- the result, and the newest run in Results
    await first.page.locator('#g3run').click();
    await first.page.waitForFunction("document.querySelector('#rResult')?.textContent?.includes('PASSED')", {}, { timeout: 45_000 });
    assert.equal(await first.page.locator('#rHead').innerText(), 'Last run');
    await first.page.waitForFunction("!document.querySelector('#rLog').open");
    await first.page.locator('#runDlg button[data-close]').click();
    await first.page.locator('#btnReports').click();
    await first.page.locator('#repDetail dl').first().waitFor();
    assert.equal(await first.page.locator('#repList .rr.on').count(), 1);
    assert.equal(await first.page.locator('#repCount').innerText(), '1 run');
    assert.deepEqual(first.errors, []);

    // ---- another session, the same default name
    const second = await open();
    await second.pick('home_market_card');
    await second.page.locator('[data-ins-check="0"]').click();
    await second.page.locator('#btnSave').click();
    await second.page.waitForFunction("document.querySelector('#toast').textContent.includes('Not saved')");
    assert.match(second.asked[0], /general\/recorded-flow/);
    assert.deepEqual(await titles(), saved, 'the older test is untouched');
    second.say(true);
    await second.save();
    assert.notDeepEqual(await titles(), saved, 'replaced after a yes');
    await second.pick('home_market_card');
    await second.page.locator('[data-ins-check="0"]').click();
    await second.save();
    assert.equal(second.asked.length, 2, 'asked once per save that would replace another test');
    assert.deepEqual(second.errors, []);
  } finally {
    await browser?.close();
    await stopServer(srv.child);
    fs.rmSync(out, { recursive: true, force: true });
  }
});
