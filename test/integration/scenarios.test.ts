import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loadPlaywright } from '../fixtures/webview-host.mjs';
import { PKG, webSampleSteps } from '../support/sample-flow.ts';
import { startServer, stopServer } from '../support/server.ts';

const runner = process.env.VORTEX_MOBILEWRIGHT_DIR;
const pw = loadPlaywright() as any;

test('edit, validate, save and replay Market Insights scenarios in both formats', {
  skip: !runner || !pw ? 'Requires MobileWright and Chromium' : false,
  timeout: 160_000,
}, async () => {
  const root = fs.mkdtempSync(path.join(runner!, '.vortex-scenarios-'));
  const srv = await startServer(path.join(root, 'state'), path.join(root, 'out'), {
    VORTEX_SECRET_VALID_EMAIL: 'reader@example.test',
    VORTEX_SECRET_MISSING_EMAIL: '',
  });
  try {
    const browser = await pw.chromium.launch();
    try {
      const steps = webSampleSteps().slice(0, 4);
      const rows = [
        { name: 'Valid email', values: { email: 'reader@example.test', expected: 'Subscribed: reader@example.test' } },
        { name: 'Empty email', values: { email: '', expected: 'Enter an email address' } },
      ];
      const ref = { module: 'insights', case: 'subscribe' };
      const data = { pkg: PKG, device: 'mock-device', name: ref.case, module: ref.module, steps };
      assert.equal((await srv.api('/api/draft', { revision: 0, data })).status, 200);

      const page = await browser.newPage();
      await page.goto(srv.base);
      await page.locator('#btnRestore').click();
      await page.locator('#testSettings > summary').click();
      await page.locator('#mode').selectOption('both');
      await page.locator('#btnScenarios').click();
      await page.locator('#scenarioBindings [data-index="1"]').fill('email');
      await page.locator('#scenarioBindings [data-index="3"]').fill('expected');
      await page.locator('#scenarioAdd').click();
      assert.equal(JSON.parse(await page.locator('#scenarioRows').inputValue())[0].values.email, 'buyer@example.com');
      await page.locator('#scenarioJson > summary').click();
      await page.locator('#scenarioRows').fill(JSON.stringify([{ name: 'Incomplete', values: { expected: 'x' } }]));
      await page.locator('#scenarioApply').click();
      await page.waitForFunction("document.querySelector('#scenarioError').textContent.includes('Missing')");
      await page.locator('#scenarioRows').fill(JSON.stringify(rows));
      await page.locator('#scenarioApply').click();
      await page.locator('#scenarioDialog').waitFor({ state: 'hidden' });
      await page.locator('#btnSave').click();
      await page.locator('#saveDlg [data-close]').click();
      const saved = (await srv.api('/api/project/recording?module=insights&case=subscribe')).body;
      assert.deepEqual(saved.recording.scenarios, rows);
      assert.equal(saved.steps[1].scenarioKey, 'email');

      await page.locator('#btnRuns').click();
      page.once('dialog', (d: { accept(): Promise<void> }) => d.accept());
      await page.locator('[data-open="insights/subscribe"]').click();
      await page.locator('#btnScenarios').click();
      assert.deepEqual(JSON.parse(await page.locator('#scenarioRows').inputValue()), rows);
      assert.equal(await page.locator('#scenarioBindings [data-index="3"]').inputValue(), 'expected');
      await page.locator('#scenarioDialog [data-close]').click();

      const replay = async (variant: string) => {
        const response = await srv.api('/api/runs', { ...ref, engine: 'mobilewright', scope: 'case', variant });
        assert.equal(response.status, 200, JSON.stringify(response.body));
        const id = response.body.id;
        for (let i = 0; i < 500; i++) {
          const { body } = await srv.api('/api/runs/' + id);
          if (body.result) return { result: body.result, id };
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        assert.fail('Timed out waiting for scenario replay');
      };
      for (const variant of ['plain', 'pom']) {
        const { result } = await replay(variant);
        assert.equal(result.status, 'passed', JSON.stringify(result));
        assert.equal(result.tests.passed, 2);
        assert.deepEqual(result.outcomes.map((o: { title: string }) => o.title.split(' / ').pop()), rows.map(r => r.name));
      }

      rows[1].values.expected = 'Incorrect response';
      const changed = await srv.api('/api/project/save', { ...data, steps: saved.steps, mode: 'both', scenarios: rows });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      const { result, id } = await replay('pom');
      assert.equal(result.tests.passed, 1);
      assert.equal(result.tests.failed, 1);
      assert.match(result.failed[0].test, /Empty email/);
      assert.match(result.failed[0].step, /4\. Check "status"/);
      const html = (await srv.api('/api/reports/' + id + '/export.html')).body;
      assert.match(html, /Valid email/);
      assert.match(html, /Empty email/);

      saved.steps[1].secretEnv = 'VORTEX_SECRET_VALID_EMAIL';
      const secretRows = rows.map((row, index) => ({
        ...row, values: { ...row.values, email: { env: index === 0 ? 'VORTEX_SECRET_VALID_EMAIL' : 'VORTEX_SECRET_MISSING_EMAIL' } },
      }));
      const secretCase = await srv.api('/api/project/save', { ...data, steps: saved.steps, mode: 'both', scenarios: secretRows });
      assert.equal(secretCase.status, 200, JSON.stringify(secretCase.body));
      for (const variant of ['plain', 'pom']) {
        const { result: missing } = await replay(variant);
        assert.equal(missing.status, 'error');
        assert.equal(missing.tests.total, 0);
        assert.match(missing.summary, /VORTEX_SECRET_MISSING_EMAIL.*Empty email/);
      }
    } finally {
      await browser.close();
    }
  } finally {
    await stopServer(srv.child);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
