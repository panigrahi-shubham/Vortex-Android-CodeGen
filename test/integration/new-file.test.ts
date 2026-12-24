import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadPlaywright } from '../fixtures/webview-host.mjs';
import { startServer, stopServer } from '../support/server.ts';

const pw = loadPlaywright() as any;
test('New file protects previous cases, restores unsaved files, and saves independently in project and legacy formats', {
  skip: !pw && 'Requires Playwright and Chromium', timeout: 60_000,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-new-file-'));
  const out = path.join(root, 'out');
  const srv = await startServer(path.join(root, 'state'), out);
  try {
    const browser = await pw.chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(srv.base);
      await page.locator('#btnSleep').click();
      await page.locator('#tmodule').fill('checkout');
      await page.locator('#tname').fill('Original');
      await page.locator('#testSettings > summary').click();
      await page.locator('#mode').selectOption('both');
      await page.locator('#btnSave').click();
      await page.locator('#saveDlg [data-close]').click();
      const originalPath = path.join(out, 'checkout', 'original', 'recording.json');
      const original = fs.readFileSync(originalPath, 'utf8');

      await page.locator('#btnSleep').click();
      await page.locator('#btnNewFile').click();
      assert.ok(await page.locator('#newFileWarning').isVisible());
      await page.locator('#newFileDlg [data-close]').click();
      assert.equal(await page.locator('#steps .step').count(), 2);
      assert.equal(await page.locator('#tname').inputValue(), 'Original');

      async function startFile(name: string) {
        await page.locator('#btnNewFile').click();
        await page.locator('#newFileName').fill(name);
        await page.locator('#newFileDlg button[type=submit]').click();
      }
      await startFile('ORIGINAL!');
      assert.equal(await page.locator('#steps .step').count(), 0);
      assert.equal(await page.locator('#tmodule').inputValue(), 'checkout');
      assert.equal(await page.locator('#mode').inputValue(), 'both');
      assert.ok(await page.locator('#g3run').isDisabled());

      await page.reload();
      await page.locator('#btnNewFile').click();
      assert.match(await page.locator('#newFileWarning').innerText(), /recovery/);
      await page.locator('#newFileDlg [data-close]').click();
      await page.locator('#btnRestore').click();
      await page.waitForFunction("document.querySelector('#tname').value === 'ORIGINAL!'");
      await page.locator('#btnSleep').click();
      await page.locator('#btnSave').click();
      await page.waitForFunction("document.querySelector('#toast').textContent.includes('already exists')");
      assert.equal(fs.readFileSync(originalPath, 'utf8'), original);
      assert.equal(await page.locator('#steps .step').count(), 1);

      await page.locator('#tname').fill('Second');
      await page.locator('#btnSave').click();
      await page.locator('#saveDlg [data-close]').click();
      await page.locator('#btnSleep').click();
      await page.locator('#btnSave').click();
      await page.locator('#saveDlg [data-close]').click();
      assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'checkout', 'second', 'recording.json'), 'utf8')).events.length, 2);

      await page.locator('#testSettings > summary').click();
      await page.locator('#fw').selectOption('legacy');
      const legacy = path.join(out, 'existing.spec.ts');
      fs.writeFileSync(legacy, '// hand-edited test');
      await startFile('Existing');
      assert.equal(await page.locator('#fw').inputValue(), 'legacy');
      await page.locator('#btnSleep').click();
      await page.locator('#btnSave').click();
      await page.waitForFunction("document.querySelector('#toast').textContent.includes('existing.spec.ts already exists')");
      assert.equal(fs.readFileSync(legacy, 'utf8'), '// hand-edited test');
      await page.locator('#tname').fill('Fresh legacy');
      await page.locator('#btnSave').click();
      await page.waitForFunction("document.querySelector('#toast').textContent.includes('fresh-legacy.spec.ts')");
      assert.match(fs.readFileSync(path.join(out, 'fresh-legacy.spec.ts'), 'utf8'), /1500/);

      const existingImage = path.join(out, 'assets', 'step-1.png');
      fs.writeFileSync(existingImage, 'existing image');
      const request = { name: 'Image case', createOnly: true, code: '// new test',
        assets: [{ name: 'step-1.png', dataUrl: 'data:image/png;base64,' + Buffer.from('new image').toString('base64') }] };
      assert.equal((await srv.api('/api/save', request)).status, 409);
      assert.equal(fs.readFileSync(existingImage, 'utf8'), 'existing image');
      assert.ok(!fs.existsSync(path.join(out, 'image-case.spec.ts')));
      request.assets[0].name = 'new-image.png';
      assert.equal((await srv.api('/api/save', request)).status, 200);
    } finally { await browser.close(); }
  } finally {
    await stopServer(srv.child);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
