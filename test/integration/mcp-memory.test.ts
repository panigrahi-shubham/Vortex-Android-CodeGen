/*
 * Feature: memory and suggest_cases through the MCP server
 * Layer: integration
 * Real: both processes, the MCP protocol, the approval in the Vortex window in Chromium, the files next to the tests
 * Mocked: the phone (sample screens). Nothing here says that it works on a real phone.
 * Guards: a rule that the AI writes without the person, an expected value from a rule that does not exist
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

const APP = 'com.yourname.tradehub', browserPath = process.env.VORTEX_PLAYWRIGHT;

test('rules and bugs come from the person only, and suggest_cases uses them',
  { skip: browserPath ? false : 'set VORTEX_PLAYWRIGHT', timeout: 120_000 }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-memory-out-'));
  const srv = await startServer(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-memory-state-')), out);
  const ai = await startMcp(['--mock', '--no-start', '--port', new URL(srv.base).port], {}, 'Claude Code');
  const file = (topic: string) => path.join(out, '.vortex-memory', APP, `${topic}.json`);
  let browser: any;
  try {
    browser = await createRequire(path.join(browserPath!, 'package.json'))('playwright').chromium.launch();
    const page = await browser.newPage();
    await page.goto(srv.base);
    const strip = page.locator('#aiPanel');
    await ai.call('lock_device', { app: APP });
    await ai.call('do_action', { action: 'tap', locator: { by: 'text', value: 'My Products' }, pictures: 'none' });
    const look = await ai.call('get_screen', { picture: false });
    assert.ok(look.data.screen_name, look.text);

    // ---- a rule
    const words = 'The product list has a button to add a product';
    const asked = ai.call('remember', { what: 'business_rule', text: words, screen: look.data.screen_name });
    await strip.getByText(`Claude Code 1.0 wants to: Remember the business rule: "${words}"`).waitFor();
    assert.ok(!fs.existsSync(file('business_rules')), 'nothing is written before the person has answered');
    await strip.getByRole('button', { name: 'Allow once' }).click();
    const rule = (await asked).own.remembered;
    assert.match(rule, /^rule-/);
    const no = ai.call('remember', { what: 'business_rule', text: 'Every price is right' });
    await strip.getByText('Every price is right').waitFor();
    await strip.getByRole('button', { name: "Don't allow" }).click();
    assert.equal((await no).own.refused_by_person, true);
    assert.doesNotMatch(fs.readFileSync(file('business_rules'), 'utf8'), /Every price/);

    // ---- a bug needs an expected result from somewhere else than the app
    const bug = { what: 'past_bug', text: 'The add product button is missing for new sellers', expected: 'The button is there', actual: 'No button' };
    assert.match((await ai.call('remember', bug)).text, /does not come from the app/);
    const kept = ai.call('remember', { ...bug, expected_from: 'person' });
    await strip.getByText('expected "The button is there"').waitFor();
    await strip.getByRole('button', { name: 'Allow once' }).click();
    const bugId = (await kept).own.remembered;

    // ---- a check may only name a rule that exists
    const check = { kind: 'visible', element: { by: 'text', value: '+ Add Product' }, expected_from: 'business_rules' };
    const make = (c: object, name: string) => ai.call('generate_test', { name, module: 'ai', steps: [{ do: 'tap', element: { by: 'text', value: 'My Products' } }], checks: [c] });
    assert.match((await make(check, 'no rule')).text, /NO_RULE/);
    assert.match((await make({ ...check, rule: 'rule-00000000' }, 'no rule')).text, /NO_RULE/);
    const before = await ai.call('suggest_cases');
    assert.deepEqual(before.data.business_rules.map((r: any) => [r.id, r.has_test]), [[rule, false]]);
    assert.deepEqual(before.data.similar_past_bugs.map((b: any) => b.id), [bugId]);
    const gap = (r: typeof before) => r.data.untested_elements.filter((e: any) => /add new product/i.test(e.name)).map((e: any) => e.gap);
    assert.deepEqual(gap(before), ['no test uses it'], before.text);
    const made = await make({ ...check, rule }, 'add button');
    assert.match(fs.readFileSync(path.join(made.data.folder, 'recording.json'), 'utf8'), new RegExp(rule), 'the check says which rule it comes from');
    const after = await ai.call('suggest_cases', { screen: look.data.screen_name });
    assert.equal(after.data.business_rules[0].has_test, true);
    assert.deepEqual(gap(after), ['checked, but no test uses it']);
    assert.ok(after.data.untested_states.some((s: any) => s.state === 'offline'));

    // ---- reading and forgetting
    const all = await ai.call('read_memory');
    assert.deepEqual([all.data.business_rules.length, all.data.past_bugs.length, all.data.known_flaky.length], [1, 1, 0]);
    assert.ok(all.data.screen_map.length >= 2, all.text);
    const gone = ai.call('forget', { id: rule });
    await strip.getByText(`Forget: "${words}"`).waitFor();
    await strip.getByRole('button', { name: 'Allow once' }).click();
    assert.equal((await gone).own.forgotten, rule);
    assert.deepEqual((await ai.call('read_memory', { about: 'business_rules' })).data.business_rules, []);
  } finally {
    await browser?.close(); await ai.stop(); await stopServer(srv.child);
    fs.rmSync(out, { recursive: true, force: true });
  }
});
