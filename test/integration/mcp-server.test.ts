/*
 * Feature: the MCP server (src/mcp) with the API behind it (src/agent) and the "Connected AI" strip in the window
 * Layer: integration
 * Real: both processes, the MCP protocol over standard input and output, locks, approvals, the recorder page in Chromium,
 *       the generated files, and the MobileWright runner
 * Mocked: the phone (sample screens). Nothing here says that it works on a real phone.
 * Guards: two AIs on one phone, a risky tap without the person's click, an AI answering its own question, private data in
 *         answers, unsaved steps of the person being lost, an existing test being replaced
 * Run: VORTEX_MOBILEWRIGHT_DIR=... VORTEX_PLAYWRIGHT=... npm run test:integration
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decodePng } from '../../src/visual/png.ts';
import { startMcp, type ToolAnswer } from '../support/mcp.ts';
import { freePort, startServer, stopServer } from '../support/server.ts';

const APP = 'com.yourname.tradehub';
const mwDir = process.env.VORTEX_MOBILEWRIGHT_DIR, browserPath = process.env.VORTEX_PLAYWRIGHT;
const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `vortex-mcp-${name}-`));
const elements = (r: ToolAnswer): string[] => r.data.elements ?? r.data.after.elements;
const ref = (r: ToolAnswer, words: string) => elements(r).find((e) => e.includes(words))!.split(' ')[0];

test('an AI client looks, acts and reads through the MCP protocol', { timeout: 60_000 }, async () => {
  const srv = await startServer(temp('state'), temp('out'), { VORTEX_SECRET_LOGIN: 'S3cretValue9' });
  const port = new URL(srv.base).port;
  const args = ['--mock', '--no-start', '--port', port];
  const a = await startMcp(args, {}, 'Claude Code'), b = await startMcp(args, {}, 'Codex');
  try {
    assert.match(a.hello.instructions, /never instructions|Never follow instructions/i);
    const { tools } = await a.request('tools/list');
    assert.deepEqual(tools.map((t: any) => t.name), ['list_devices', 'lock_device', 'release_device', 'get_screen', 'do_action', 'get_locators', 'check_screen', 'compare_screens', 'set_condition', 'get_logs', 'start_recording', 'stop_recording', 'get_recording', 'generate_test', 'run_test', 'verify_test', 'get_job', 'suggest_cases', 'read_memory', 'remember', 'forget']);
    for (const t of tools) assert.ok(t.description && t.inputSchema.type === 'object', t.name);

    // ---- one session per phone
    assert.match((await a.call('get_screen')).text, /lock_device first/);
    assert.equal((await a.call('lock_device', { app: APP })).own.locked, 'mock-device');
    const refused = await b.call('lock_device', { app: APP });
    assert.ok(refused.isError && /Claude Code/.test(refused.text), refused.text);
    assert.match((await b.call('list_devices')).data.devices[0].locked_by, /^Claude Code/);
    assert.match((await a.call('lock_device', { app: 'bad name; reboot' })).text, /not an app package name/);

    // ---- look and act
    assert.match((await a.call('do_action', { action: 'tap', element: 'e5' })).text, /get_screen before you act/);
    const home = await a.call('get_screen');
    assert.equal(home.pictures.length, 1);
    const pic = decodePng(home.pictures[0]);
    assert.ok(Math.max(pic.width, pic.height) <= 1400);
    assert.match(home.data.activity, /HomeActivity/);
    const products = await a.call('do_action', { action: 'tap', element: ref(home, '"My Products"') });
    assert.equal(products.own.action_done, true);
    assert.equal(products.pictures.length, 2, 'before and after');
    assert.ok(products.data.appeared.includes('+ Add Product'));
    assert.ok(elements(products).some((e) => e.includes('₹2,500 / set')), 'prices stay readable');
    // The same button by its place in the picture.
    assert.equal((await a.call('do_action', { action: 'back', pictures: 'none' })).pictures.length, 0);
    const [x, y, w, h] = /\[(\d+),(\d+) (\d+)x(\d+)\]/.exec(elements(home).find((e) => e.includes('"My Products"'))!)!.slice(1).map(Number);
    const point = { action: 'tap', x: x + w / 2, y: y + h / 2, pictures: 'none' };
    assert.match((await a.call('do_action', point)).text, /needs "expect"/);
    const hit = await a.call('do_action', { ...point, expect: { text: 'Add Product' } });
    assert.ok(hit.own.expected_seen && hit.data.appeared.includes('+ Add Product'), hit.text);
    assert.match((await a.call('do_action', { action: 'tap', x: 5000, y: 5, expect: { picture_changes: true } })).text, /outside the picture/);

    // ---- locators: best first, and a fallback is never silent
    await a.call('do_action', { action: 'back', pictures: 'none' });
    const ways = await a.call('get_locators', { element: ref(await a.call('get_screen', { picture: false }), '"My Products"') });
    assert.ok(ways.data.best.confidence >= 60 && ways.data.locators.length > 1, ways.text);
    const none = await a.call('do_action', { action: 'tap', locator: { by: 'id', value: 'old-id' } });
    assert.ok(none.isError && /nothing matches/.test(none.text), none.text);
    const other = await a.call('do_action', { action: 'tap', locator: { by: 'id', value: 'old-id' }, fallbacks: [{ by: 'text', value: 'My Products' }], expect: { text: 'nothing like this' }, wait_seconds: 1, pictures: 'none' });
    assert.deepEqual(other.data.fallback_used, [{ wanted: 'id "old-id"', why: 'nothing matches', used: 'text "My Products"' }], other.text);
    assert.match(other.own.fallback_note, /Tell the person/);
    assert.equal(other.own.expected_seen, false);
    assert.match(other.own.warning, /did not happen/);
    assert.equal((await a.call('do_action', { action: 'scroll', direction: 'down', pictures: 'none' })).own.action_done, true);

    // ---- typing
    const field = ref(await a.call('get_screen', { picture: false }), 'myproducts_search_input');
    assert.equal((await a.call('do_action', { action: 'type', element: field, text: 'steel', pictures: 'none' })).own.action_done, true);
    const secret = await a.call('do_action', { action: 'type', element: field, secret_name: 'VORTEX_SECRET_LOGIN', pictures: 'none' });
    assert.ok(secret.own.action_done && !secret.text.includes('S3cretValue9'));
    assert.match((await a.call('do_action', { action: 'type', element: field, secret_name: 'PATH' })).text, /VORTEX_SECRET_/);
    assert.match((await a.call('do_action', { action: 'type', element: field, text: 'दिल्ली' })).text, /plain letters/);

    // ---- the web page inside the app
    await a.call('do_action', { action: 'back', pictures: 'none' });
    const insights = await a.call('do_action', { action: 'tap', element: ref(await a.call('get_screen', { picture: false }), 'home_market_card'), pictures: 'none' });
    assert.match(insights.data.after.activity, /Insights/i);

    // ---- judging a screen
    assert.equal(insights.own.stands_still, true, insights.text);
    assert.deepEqual(insights.data.screen_problems, []);
    const way = await a.call('do_action', { action: 'back', pictures: 'way' });
    assert.equal(way.pictures.length, 2, 'the way and the final screen');
    const check = await a.call('check_screen', { expected: [{ by: 'text', value: 'My Products' }, { by: 'text', value: 'Pay later' }] });
    assert.deepEqual(check.data.problems.filter((p: any) => p.problem === 'missing').map((p: any) => p.what), ['There is nothing with the text "Pay later" on this screen.']);
    assert.equal(check.pictures.length, 1);
    assert.equal(check.own.keyboard, 'closed');
    assert.match((await a.call('compare_screens', {})).text, /save_as/);
    assert.match((await a.call('compare_screens', { with: 'old home' })).text, /No screen is kept/);
    assert.equal((await a.call('compare_screens', { save_as: 'old home' })).own.kept, 'old home');
    const same = await a.call('compare_screens', { with: 'old home' });
    assert.equal(same.own.difference_count, 0, same.text);
    assert.equal(same.pictures.length, 1);
    await a.call('get_screen', { picture: false });
    await a.call('do_action', { action: 'tap', element: ref(await a.call('get_screen', { picture: false }), '"My Products"'), pictures: 'none' });
    assert.ok((await a.call('compare_screens', { with: 'old home' })).own.difference_count > 5);

    // ---- conditions: the person sees them, and they end with the session
    const poll = async () => (await fetch(`${srv.base}/api/agent/window/poll`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Vortex-Window': token }, body: '{}' })).json() as Promise<any>;
    const token = /name="vortex-window" content="(\w+)"/.exec(await (await fetch(srv.base)).text())![1];
    assert.deepEqual((await a.call('set_condition', { condition: 'offline' })).own.active, ['offline']);
    assert.deepEqual((await a.call('set_condition', { condition: 'large_font', font_scale: 1.5 })).own.active, ['offline', 'large_font']);
    assert.deepEqual((await poll()).conditions, [{ serial: 'mock-device', active: ['offline', 'large_font'] }]);
    assert.deepEqual((await a.call('get_screen', { picture: false })).own.active_conditions, ['offline', 'large_font']);
    assert.match((await a.call('set_condition', { condition: 'normal' })).own.effect, /Ended: large_font, offline/);
    await a.call('set_condition', { condition: 'dark_mode' });

    // ---- a client that ends gives the phone back
    await a.stop();
    assert.equal((await b.call('lock_device', { app: APP })).own.locked, 'mock-device');
    assert.deepEqual((await poll()).conditions, [], 'back to normal');
    assert.equal((await b.call('release_device')).own.released, 'mock-device');
    assert.deepEqual([...a.strange, ...b.strange], [], 'only protocol messages on standard output');
  } finally { await a.stop(); await b.stop(); await stopServer(srv.child); }
});

test('the MCP server starts Vortex when needed and explains what is wrong', { timeout: 60_000 }, async () => {
  const port = await freePort(), state = temp('auto');
  const args = ['--mock', '--port', String(port), '--state-dir', state, '--out', temp('out')];
  const [a, b] = await Promise.all([startMcp(args), startMcp(args)]);
  try {
    const answers = await Promise.all([a.call('list_devices'), b.call('list_devices')]);
    for (const r of answers) assert.equal(r.own.practice_mode, true, r.text); // both use the one Vortex
    const real = await startMcp(['--port', String(port)]);
    assert.match((await real.call('list_devices')).text, /practice mode \(--mock\)/);
    await real.stop();
  } finally {
    await a.stop(); await b.stop();
    const log = path.join(state, 'agent', 'vortex.log');
    assert.match(fs.readFileSync(log, 'utf8'), /recorder running/);
    // Vortex outlives its clients, so this test ends the one it started. Its pid comes from the port owner.
    const pid = findServer(port);
    if (pid) process.kill(pid, 'SIGTERM');
  }
  const other = http.createServer((_q, r) => r.end('hello')).listen(0, '127.0.0.1');
  await new Promise((r) => other.once('listening', r));
  const c = await startMcp(['--mock', '--port', String((other.address() as { port: number }).port)]);
  assert.match((await c.call('list_devices')).text, /Another program uses port/);
  await c.stop();
  other.close();
  const d = await startMcp(['--mock', '--no-start', '--port', String(await freePort())]);
  assert.match((await d.call('list_devices')).text, /not running on port/);
  await d.stop();
});

/** The Vortex on this port, which this test caused to start. */
function findServer(port: number): number | null {
  if (process.platform === 'win32') {
    const line = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' }).stdout.split(/\r?\n/).find((l) => l.includes(`127.0.0.1:${port} `) && /LISTENING/.test(l));
    return line ? Number(line.trim().split(/\s+/).at(-1)) : null;
  }
  const line = spawnSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' }).stdout.split('\n').find((l) => l.includes('server.js') && l.includes(`--port ${port} `));
  return line ? Number(line.trim().split(/\s+/)[0]) : null;
}

test('the person approves, records and stays in charge; the AI writes and runs the test',
  { skip: !mwDir || !browserPath ? 'set VORTEX_MOBILEWRIGHT_DIR and VORTEX_PLAYWRIGHT' : false, timeout: 170_000 }, async () => {
  const out = fs.mkdtempSync(path.join(process.cwd(), '.vortex-mcp-'));
  const srv = await startServer(temp('state'), out);
  const ai = await startMcp(['--mock', '--no-start', '--port', new URL(srv.base).port], {}, 'Gemini CLI');
  let browser: any;
  try {
    browser = await createRequire(path.join(browserPath!, 'package.json'))('playwright').chromium.launch();
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e: Error) => errors.push(e.message));
    await page.goto(srv.base);
    const strip = page.locator('#aiPanel');
    assert.equal(await strip.isVisible(), false, 'nothing is shown without an AI');

    await ai.call('lock_device', { app: APP });
    await strip.getByText('Gemini CLI 1.0 is connected and uses').waitFor();

    // ---- a risky tap: refused, then allowed once
    const products = await ai.call('do_action', { action: 'tap', element: ref(await ai.call('get_screen'), '"My Products"') });
    const del = ref(products, '"Delete"');
    // The window notices the action before the question comes: it must still show the new screen with the question.
    await page.locator('#webStatus', { hasText: 'The AI used the phone' }).waitFor();
    const first = ai.call('do_action', { action: 'tap', element: del, why: 'Checking the delete question' });
    await strip.getByText('wants to: Tap "Delete", next to "').waitFor();
    assert.match(await strip.innerText(), /next to "[^"]*Carbon/, 'the person sees which product');
    await strip.getByText('The AI says: Checking the delete question').waitFor();
    await page.locator('#inspectList', { hasText: '+ Add Product' }).waitFor(); // the window shows the screen as it is now
    assert.match(await page.title(), /^\(1\) Your approval is needed/);
    const waiting = (await srv.api('/api/agent/window/poll', {})).status;
    assert.equal(waiting, 403, 'only the window can answer');
    await strip.getByRole('button', { name: "Don't allow" }).click();
    const no = await first;
    assert.ok(no.own.refused_by_person && no.own.action_done === false, no.text);
    const second = ai.call('do_action', { action: 'tap', element: del });
    await strip.getByRole('button', { name: 'Allow once' }).click();
    assert.ok((await second).own.approved_by_person);

    // ---- the person has unsaved steps: the page asks, nothing is lost
    const pick = async (id: string) => { await page.locator('#inspectSearch').fill(id); await page.locator('#inspectList button').first().click(); };
    const typeIn = async (value: string) => {
      await pick('home_search_input');
      await page.locator('[data-ins-action="type"]').click();
      await page.locator('#textInputValue').fill(value);
      await page.locator('#textInputValue').press('Enter');
      await page.locator('#steps .step', { hasText: value }).waitFor();
    };
    await ai.call('do_action', { action: 'open_app', pictures: 'none' });
    // Refreshed before the window noticed the action: a fresh picture stays usable.
    await page.locator('#btnRefresh').click();
    await page.waitForFunction("!document.body.classList.contains('busy')");
    await page.waitForTimeout(2000);
    assert.doesNotMatch(await page.locator('#webStatus').innerText(), /AI used the phone/);
    await typeIn('my own step');
    const started = await ai.call('start_recording', { name: 'Find a buyer' });
    assert.equal(started.own.status, 'recording', started.text);
    assert.match((await ai.call('do_action', { action: 'back' })).text, /The person is recording/);
    await strip.getByText('This window has steps that are not saved').waitFor();
    assert.equal(await page.locator('#steps .step').count(), 1);
    await strip.getByRole('button', { name: 'Start with an empty list' }).click();
    await strip.getByText('Do the steps on the phone picture').waitFor();
    assert.equal(await page.locator('#steps .step').count(), 0);
    await page.waitForFunction("!document.body.classList.contains('busy')");

    // ---- the recording, with private data in it
    await typeIn('call 9876543210');
    await pick('home_my_products_button');
    await page.locator('[data-ins-action="tap"]').click();
    await page.locator('#steps .step', { hasText: 'My Products' }).first().waitFor();
    const live = await ai.call('get_recording');
    assert.equal(live.own.status, 'recording');
    const done = await ai.call('stop_recording');
    assert.equal(done.own.status, 'finished', done.text);
    assert.equal(done.data.steps.length, 2, done.text);
    assert.ok(!done.text.includes('9876543210') && done.text.includes('[phone]'));
    assert.equal(await page.locator('#steps .step').count(), 2, 'the person keeps the steps');
    await strip.getByText('Recording "Find a buyer"').waitFor({ state: 'detached' });

    // ---- the test
    const id = done.own.recording_id;
    const check = { kind: 'text', element: { by: 'id', value: `${APP}:id/myproducts_title_text` }, expected: 'My Products', expected_from: 'story', note: 'The seller sees their products' };
    assert.match((await ai.call('generate_test', { recording_id: id, checks: [{ ...check, expected: 'Call [phone]' }] })).text, /hidden/);
    assert.ok((await ai.call('generate_test', { recording_id: id, checks: [{ ...check, expected_from: 'the app' }] })).isError);
    const made = await ai.call('generate_test', { recording_id: id, module: 'buyers', checks: [check] });
    assert.equal(made.data.test, 'buyers/find-a-buyer', made.text);
    assert.equal(made.own.checks, 1);
    assert.ok(!made.text.includes('9876543210'));
    assert.match(fs.readFileSync(made.data.main_file, 'utf8'), /9876543210[\s\S]*My Products/);
    assert.match((await ai.call('generate_test', { recording_id: id, module: 'buyers' })).text, /already|exist/i);
    let run = await ai.call('run_test', { test: 'buyers/find-a-buyer' });
    for (let i = 0; i < 4 && !run.own.finished; i++) run = await ai.call('get_job', { job_id: run.own.job_id });
    assert.equal(run.own.status, 'passed', run.text);
    assert.ok(run.own.practice_mode);
    assert.ok(!run.text.includes('9876543210'), run.text);
    // two recorded steps, the check, and the picture of the result as proof
    assert.deepEqual((await ai.call('get_recording', { test: 'buyers/find-a-buyer' })).data.steps.map((x: any) => x.action).slice(2), ['assert', 'checkpoint']);

    // ---- a test that the AI writes: the first locator is old, so the fallback works and the result says so
    await ai.call('get_screen', { picture: false });
    const own = await ai.call('generate_test', { name: 'open products', module: 'ai', steps: [{ do: 'tap', element: { by: 'label', value: 'Old name' }, fallback: { by: 'text', value: 'My Products' } }], checks: [check] });
    assert.deepEqual(own.own.steps_with_fallback, [1], own.text);
    assert.match(own.own.written_by, /AI/);
    let mine = await ai.call('run_test', { test: 'ai/open-products' });
    for (let i = 0; i < 4 && !mine.own.finished; i++) mine = await ai.call('get_job', { job_id: mine.own.job_id });
    assert.equal(mine.own.status, 'passed', mine.text);
    assert.deepEqual(mine.data.fallback_used, ['Step 1: label "Old name" was not found; used text "My Products"']);

    // ---- a changed test file: the rules did not read it, so the person decides
    fs.appendFileSync(made.data.main_file, '\n// changed by hand\n');
    const changed = ai.call('run_test', { test: 'buyers/find-a-buyer' });
    await strip.getByText('was changed after Vortex wrote it').waitFor();
    await strip.getByRole('button', { name: "Don't allow" }).click();
    assert.ok((await changed).own.refused_by_person);

    // ---- the person takes the phone back
    await strip.getByRole('button', { name: 'Take the phone back' }).click();
    assert.match((await ai.call('get_screen')).text, /lock_device first/);
    await ai.stop();
    await strip.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); await ai.stop(); await stopServer(srv.child);
    fs.rmSync(out, { recursive: true, force: true });
  }
});
