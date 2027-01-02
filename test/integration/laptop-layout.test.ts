// On a small laptop every window fits, its main button stays in view, and a failed result says why before the technical part.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startServer, stopServer } from '../support/server.ts';

const mwDir = process.env.VORTEX_MOBILEWRIGHT_DIR;
const browserPath = process.env.VORTEX_PLAYWRIGHT;

test('recorder: windows fit a laptop, saved tests show their last result, and the reason comes first',
  { skip: !mwDir || !browserPath ? 'set VORTEX_MOBILEWRIGHT_DIR and VORTEX_PLAYWRIGHT' : false, timeout: 100_000 }, async () => {
  const out = fs.mkdtempSync(path.join(process.cwd(), '.vortex-laptop-'));
  const srv = await startServer(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-laptop-state-')), out);
  let browser: any;
  try {
    browser = await createRequire(path.join(browserPath!, 'package.json'))('playwright').chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1366, height: 600 } });
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await page.goto(srv.base);
    await page.locator('#inspectList button').first().waitFor();

    // ---- every window and menu
    const problems = await page.evaluate(`(() => {
      const found = [], view = (r) => r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
      for (const dialog of document.querySelectorAll('dialog')) {
        dialog.showModal();
        const body = dialog.querySelector('.dlg'), main = dialog.querySelector('.dlg-ft .primary');
        if (!view(dialog.getBoundingClientRect())) found.push(dialog.id + ' is larger than the page');
        if (body.scrollWidth > body.clientWidth + 1) found.push(dialog.id + ' scrolls sideways');
        if (main && !view(main.getBoundingClientRect())) found.push(dialog.id + ' hides its main button');
        body.scrollTop = body.scrollHeight;
        if (!view(dialog.querySelector('h2').getBoundingClientRect())) found.push(dialog.id + ' scrolls its title away');
        dialog.close();
      }
      return found;
    })()`);
    assert.deepEqual(problems, []);
    await page.locator('#btnMore').click();
    const menu = await page.locator('#phoneMenu').boundingBox();
    assert.ok(menu.y >= 0 && menu.y + menu.height <= 600, 'the phone menu is inside the page');
    assert.ok(menu.height > 500, 'the phone menu uses the height of the page');
    await page.keyboard.press('Escape');

    // ---- a check that fails
    await page.locator('#inspectSearch').fill('home_role_badge_text');
    await page.locator('#inspectList button').first().click();
    await page.locator('#inspectDetail [data-ins-check]', { hasText: 'Its text is' }).click();
    await page.locator('[data-more="0"]').click();
    await page.locator('#step-0 [data-edit]').click();
    await page.locator('#editExpected').fill('Role: BUYER');
    await page.locator('#stepEditor button[type="submit"]').click();
    await page.locator('#btnSave').click();
    await page.locator('#saveBody', { hasText: 'is saved' }).waitFor();
    await page.locator('#saveDlg [data-close]').click();
    await page.locator('#btnRuns').click();
    await page.locator('#rProject .case', { hasText: 'Not run yet' }).waitFor();
    await page.locator('#rProject [data-runcase]').click();
    await page.locator('#rProject .case .stat.failed').waitFor({ timeout: 60_000 });
    for (const where of ['#rResult', '#repDetail']) {
      if (where === '#repDetail') {
        await page.locator('#rResult [data-openrep]').click();
        await page.locator('#repDetail .headline').waitFor();
      }
      const text = await page.locator(where).innerText();
      assert.match(text, /FAILED[\s\S]*Likely cause[\s\S]*Role: BUYER[\s\S]*Role: SELLER[\s\S]*Fix this step[\s\S]*Technical details/, where);
      assert.doesNotMatch(text, /exit code/i, `${where}: folded until someone asks`);
    }
    await page.locator('#repList .rr').focus(); // a run can be opened with the keyboard
    assert.equal(await page.evaluate('document.activeElement.className'), 'rr on');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await stopServer(srv.child);
    fs.rmSync(out, { recursive: true, force: true });
  }
});
