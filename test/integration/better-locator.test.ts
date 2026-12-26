/**
 * Feature: "Suggest better locator" in the recorder window
 * Layer: Integration — node:test, real server in mock mode, headless Chromium via Playwright
 * Real: recorder page, server routes, the sample web page in Chromium, the command-line provider with its checks
 * Mocked: the phone (sample screens) and the `claude` program (a small script on PATH; no login, no network)
 * Guards: a suggestion that changes the step by itself, an accepted locator for another element, a cancel that leaves
 *         a program running, "Use this" that does not reach the generated test or cannot be undone
 * Run: npm run test:integration
 * Needs: Playwright with Chromium, and not Windows (the fake program is a script); skipped otherwise, NOT passed
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadPlaywright } from '../fixtures/webview-host.mjs';
import { INSIGHTS, INSIGHTS_WEB } from '../support/sample-flow.ts';
import { startServer, stopServer } from '../support/server.ts';

const pw = loadPlaywright() as any;
const skip = !pw ? 'Playwright is unavailable; skipped, not passed' : process.platform === 'win32' ? 'the fake program is a script for Linux and macOS; skipped, not passed' : false;

const FAKE = `#!${process.execPath}
const fs = require('fs'), args = process.argv.slice(2), dir = __dirname;
if (args.includes('--help')) { console.log('--print --output-format --tools --strict-mcp-config --safe-mode --no-session-persistence'); process.exit(); }
if (args[0] === 'auth') process.exit(0);
fs.writeFileSync(dir + '/sent.txt', fs.readFileSync(0, 'utf8'));
fs.writeFileSync(dir + '/pid', String(process.pid));
const answer = fs.readFileSync(dir + '/answer.json', 'utf8');
if (answer === 'wait') setInterval(() => {}, 1000);
else console.log(JSON.stringify({ is_error: false, result: answer }));
`;

test('suggest, use, undo and cancel a better locator for a web page element and a phone control', { timeout: 90_000, skip }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-better-'));
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), FAKE, { mode: 0o755 });
  const reply = (...locators: [string, string][]) => fs.writeFileSync(path.join(bin, 'answer.json'), JSON.stringify({ locators: locators.map(([strategy, value]) => ({ strategy, value, reason: 'It names the metal.' })) }));
  const browser = await pw.chromium.launch(); // before the server, which starts its own browser for the sample page
  const srv = await startServer(path.join(tmp, 'state'), path.join(tmp, 'out'), { PATH: bin + path.delimiter + process.env.PATH, VORTEX_LOCATOR_AI: 'on', VORTEX_LOCATOR_AI_ORDER: 'claude' });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    const rows = (n: number) => page.waitForFunction(`document.querySelectorAll('#steps .step').length===${n}`);
    await page.goto(srv.base);
    await page.locator('#inspectSearch').fill('home_market_card');
    await page.locator('#inspectList button').first().click();
    await page.locator('[data-ins-action="tap"]').click();
    await rows(1);
    await page.locator('#btnTools').click();
    await page.locator('#btnWebview').click();
    await page.waitForFunction("document.querySelectorAll('#wvPages option').length===2");
    await page.locator('#wvPages').selectOption('sample-insights');
    await page.locator('#wvInspect').click();
    await page.locator('#wvSearch').fill('Watch');
    await page.locator('#wvNodes button').nth(1).click();
    await page.locator('[data-wv-action="tap"]').click();
    await rows(2);
    await page.keyboard.press('Escape');

    const step = page.locator('#step-1');
    await page.locator('[data-more="1"]').click();
    const code = async () => String(await page.locator('#code').inputValue()).replace(/rec-\w+/, 'rec'); // the preview has a new number each time
    await page.waitForFunction("document.querySelector('#code').value.includes('nth-of-type')"); // the recorder only had a position
    const before = await code();
    reply(['css', '[data-metal="steel"] button'], ['css', '.watch'], ['css', '[data-metal="gold"] button'], ['text', 'Watch'], ['css', '[data-metal="copper"] button']);
    await step.getByRole('button', { name: 'Suggest better locator' }).click();
    await step.getByText('Suggested by Claude Code.').waitFor();
    assert.equal(await code(), before, 'looking changes nothing');
    assert.match(await step.locator('.better li').first().innerText(), /data-metal="copper".*Strength 65 of 100/s);
    const tried = await step.locator('.better details').textContent();
    for (const why of ['matches a different element', 'matches 3 elements', 'matches nothing on the page']) assert.ok(tried.includes(why), why);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    const sent = fs.readFileSync(path.join(bin, 'sent.txt'), 'utf8');
    assert.match(sent, /untrusted_data/);
    assert.doesNotMatch(sent, /subscribe|steel/i, 'only the element, its parent and what is next to it');

    await step.locator('[data-better-use]').first().click();
    await step.getByText('In use').waitFor();
    await page.locator('#viewCode').click();
    await page.waitForFunction("document.querySelector('#code').value.includes('[data-metal=\"copper\"] button')");
    await page.locator('#viewSteps').click();
    await page.locator('#btnUndo').click();
    await page.waitForFunction("document.querySelector('#code').value.includes('nth-of-type')");
    assert.equal(await code(), before, 'Undo brings the old locator back');
    if (!(await step.locator('.better').count())) await page.locator('[data-more="1"]').click();

    // cancel: the program is stopped, the step stays as it was
    fs.writeFileSync(path.join(bin, 'answer.json'), 'wait');
    fs.rmSync(path.join(bin, 'pid'));
    await step.getByRole('button', { name: 'Suggest better locator' }).click();
    while (!fs.existsSync(path.join(bin, 'pid'))) await new Promise((r) => setTimeout(r, 20));
    await step.getByRole('button', { name: 'Cancel' }).click();
    await step.getByText('Cancelled. The locator was not changed.').waitFor();
    await new Promise((r) => setTimeout(r, 300));
    const pid = Number(fs.readFileSync(path.join(bin, 'pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), 'the program was stopped');

    // the phone shows another screen now: Vortex asks to go back, and then answers from the rules
    await page.locator('[data-more="0"]').click();
    const first = page.locator('#step-0');
    await first.getByRole('button', { name: 'Suggest better locator' }).click();
    await first.getByText(/recorded on the .* screen\. Open that screen on the phone/).waitFor();
    await page.locator('#btnBack').click();
    await rows(3);
    await first.getByRole('button', { name: 'Suggest better locator' }).click();
    await first.getByText('In use').waitFor();
    assert.match(await first.locator('.better li').first().innerText(), /getByTestId\(id\('home_market_card'\)\)/);
    // the web page is closed: it says so
    await step.getByRole('button', { name: 'Suggest better locator' }).click();
    await step.getByText(/cannot read a web page in the app now/).waitFor();
    assert.deepEqual(errors, []);

    // "Skip if not shown" from the window to the generated test
    await first.getByLabel('Skip if not shown (popups)').check();
    await first.getByText('if it is shown').waitFor();
    await page.locator('#viewCode').click();
    await page.waitForFunction("document.querySelector('#code').value.includes('.isVisible({ timeout: 3_000 })')");
  } finally {
    await browser.close();
    await stopServer(srv.child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the rules on a web page: test ID, label, hint, name and text, each tested; with AI off a weak step gets a warning', { timeout: 60_000, skip }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-better-rules-'));
  const srv = await startServer(path.join(tmp, 'state'), path.join(tmp, 'out'), { VORTEX_LOCATOR_AI: 'off' });
  try {
    const { body: home } = await srv.api('/api/screen');
    const card = home.nodes.find((n: any) => n.identifier.endsWith('home_market_card'));
    await srv.api('/api/action', { kind: 'tap', x: card.rect.x + 5, y: card.rect.y + 5, screenId: home.screenId });
    const ask = async (value: string, title = 'x') => (await srv.api('/api/locators/suggest', { step: { type: 'tap', title, context: 'WEBVIEW', webview: INSIGHTS_WEB, screen: INSIGHTS, target: { kind: 'css', parts: { by: 'css', value } } } }));
    const email = await ask('#email');
    assert.deepEqual(email.body.locators.map((l: any) => l.code), [`web.locator('[data-testid="subscribe-email"]')`, `web.locator('[placeholder="you@example.com"]')`, String.raw`web.locator('xpath=//*[@id=//label[normalize-space(.)=\'Email for daily rates\']/@for]')`]);
    assert.equal(email.body.warning, null);
    const button = await ask('#ember1734');
    assert.deepEqual(button.body.locators.map((l: any) => l.score), [100, 75, 45], 'the made-up ID comes last');
    const watch = await ask('section > div:nth-of-type(2) > button', 'Watch');
    assert.match(watch.body.warning, /AI help is off/);
    assert.match((await ask('section > div:nth-of-type(2) > button', 'Buy')).body.error, /cannot tell for certain which element was recorded, because the page has changed/);
    assert.match((await ask('.gone')).body.error, /not on the web page now/);
    assert.match((await srv.api('/api/locators/suggest', { step: {} })).body.error, /Choose a step/);
  } finally {
    await stopServer(srv.child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
