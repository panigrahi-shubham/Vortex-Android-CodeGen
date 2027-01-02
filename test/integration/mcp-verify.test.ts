/*
 * Feature: verify_test through the MCP server: the person allows it, then fixed rules decide
 * Layer: integration
 * Real: both processes, the MCP protocol, the approval in the Vortex window in Chromium, and the MobileWright runner
 * Mocked: the phone (sample screens). Nothing here says that it works on a real phone.
 * Guards: a verdict without real runs, runs that nobody allowed, changed copies of a test that stay behind
 * Run: VORTEX_MOBILEWRIGHT_DIR=... VORTEX_PLAYWRIGHT=... npm run test:integration
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startMcp } from '../support/mcp.ts';
import { startServer, stopServer } from '../support/server.ts';

const APP = 'com.yourname.tradehub', mwDir = process.env.VORTEX_MOBILEWRIGHT_DIR, browserPath = process.env.VORTEX_PLAYWRIGHT;

test('verify_test proves a good test and names what is wrong with the others',
  { skip: !mwDir || !browserPath ? 'set VORTEX_MOBILEWRIGHT_DIR and VORTEX_PLAYWRIGHT' : false, timeout: 170_000 }, async () => {
  const out = fs.mkdtempSync(path.join(process.cwd(), '.vortex-mcp-'));
  const srv = await startServer(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-mcp-state-')), out);
  const ai = await startMcp(['--mock', '--no-start', '--port', new URL(srv.base).port], {}, 'Codex');
  let browser: any;
  try {
    browser = await createRequire(path.join(browserPath!, 'package.json'))('playwright').chromium.launch();
    const page = await browser.newPage();
    await page.goto(srv.base);
    const strip = page.locator('#aiPanel');
    await ai.call('lock_device', { app: APP });
    await ai.call('do_action', { action: 'tap', locator: { by: 'text', value: 'My Products' }, pictures: 'none' });
    const check = { kind: 'text', element: { by: 'id', value: `${APP}:id/myproducts_title_text` }, expected: 'My Products', expected_from: 'story' };
    const own = await ai.call('generate_test', { name: 'open products', module: 'ai', steps: [{ do: 'tap', element: { by: 'label', value: 'Old name' }, fallback: { by: 'text', value: 'My Products' } }], checks: [check] });
    assert.equal(own.isError, false, own.text);

    // ---- strict verification: the person allows it, then the rules decide
    const prove = async (test: string) => {
      const asked = ai.call('verify_test', { test });
      await strip.getByText('deletes all data').waitFor();
      await strip.getByRole('button', { name: 'Allow once' }).click();
      let v = await asked;
      for (let i = 0; i < 6 && !v.own.finished; i++) v = await ai.call('get_job', { job_id: v.own.job_id, wait_seconds: 40 });
      return v;
    };
    const proven = await prove('ai/open-products');
    assert.equal(proven.own.verdict, 'VERIFIED', proven.text);
    assert.deepEqual(proven.data.runs.map((r: any) => [r.status, r.pictures]), [['passed', 1], ['passed', 1], ['passed', 1]]);
    assert.deepEqual(proven.data.changed_value, { from: 'My Products', to: 'My Products (changed by Vortex)', test_failed_as_it_should: true });
    assert.equal(proven.data.fallback_used.length, 1);
    assert.match(proven.own.practice_mode, /simulated/);
    const tap = [{ do: 'tap', element: { by: 'text', value: 'My Products' } }];
    await ai.call('generate_test', { name: 'story differs', module: 'ai', steps: tap, checks: [{ ...check, expected: 'Our Products' }] });
    const bug = await prove('ai/story-differs');
    assert.equal(bug.own.verdict, 'POSSIBLE APP BUG', bug.text);
    assert.equal(bug.data.possible_bug.expected, 'Our Products');
    assert.equal(bug.data.possible_bug.app_shows, 'My Products');
    assert.match(bug.own.bug_note, /Do not change the expected value/);
    await ai.call('generate_test', { name: 'only visible', module: 'ai', steps: tap, checks: [{ kind: 'visible', element: check.element, expected_from: 'story' }] });
    assert.equal((await prove('ai/only-visible')).own.verdict, 'WEAK CHECK');
    assert.ok(!fs.existsSync(path.join(path.dirname(own.data.folder), '..', '.vortex-verify')), 'the changed copies are gone');

  } finally {
    await browser?.close(); await ai.stop(); await stopServer(srv.child);
    fs.rmSync(out, { recursive: true, force: true });
  }
});
