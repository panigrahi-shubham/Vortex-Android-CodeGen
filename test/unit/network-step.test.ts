/**
 * Feature: fake server answers (MobileWright 1.6 device.route)
 * Layer: Unit — node:test
 * Real: the rules, the recording file, Plain and POM code, the live rules, MobileWright's own network bridge
 * Mocked: the app's requests (test/fixtures/network-app.mjs) and Mobilecli's answers (a small HTTP server)
 * Guards: a rule that answers the wrong request, changed code for recordings without these steps, a token from an address
 *         on the screen, answers that stay on after a run or a closed app, a release build that is not explained
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { mobilecliNetworkBridge } from '@mobilewright/protocol';
import { checkNetwork } from '../../public/network-tools.js';
import { stepSentence } from '../../public/step-text.js';
import { generate } from '../../src/codegen.js';
import { debuggableFrom } from '../../src/device.js';
import { generateMobilewrightPlain, generateMobilewrightPom } from '../../src/engines/mobilewright/ts-codegen.ts';
import { callNetworkRpc } from '../../src/mobilecli-rpc.ts';
import { fromUiSteps, toUiSteps, validateRecording, type UiStep } from '../../src/model/recording.ts';
import { stepLabels } from '../../src/model/output.ts';
import { createNetworkLive, explainNetworkError, plainAddress, type NetworkBridge } from '../../src/network-live.ts';
import { diagnoseFailure } from '../../src/reports/diagnosis.ts';
import { createNetworkApp, PRODUCTS_URL } from '../fixtures/network-app.mjs';
import { HOME, PKG, sampleSteps } from '../support/sample-flow.ts';

const SIZE = { width: 1080, height: 2400 };
const META = { id: 'rec-1', name: 'flow', module: 'm', appPackage: PKG, serial: null, screen: SIZE, version: 'test' };
const net = (args: Record<string, unknown>) => ({ type: 'network', title: '', args, screen: HOME }) as UiStep;
const back = { type: 'network_reset', title: '', args: {}, screen: HOME } as UiStep;
const check = sampleSteps()[1];
const code = (steps: UiStep[]) => [generateMobilewrightPlain, generateMobilewrightPom].map((make) => {
  const { files, issues } = make(fromUiSteps(steps, META), { caseSlug: 'x', size: SIZE });
  assert.deepEqual(issues, []);
  return files.find((f) => f.role === 'entry')!.content;
});

test('settings are checked, and only what the answer uses is kept', () => {
  assert.deepEqual(checkNetwork({ answer: 'offline', address: ' /api/orders ', status: 500, body: 'x' }), { answer: 'offline', address: '/api/orders' });
  assert.deepEqual(checkNetwork({ answer: 'error', once: true }), { answer: 'error', address: '', status: 500, once: true });
  assert.deepEqual(checkNetwork({ answer: 'reply', status: '404', body: '{}' }), { answer: 'reply', address: '', status: 404, body: '{}' });
  for (const [args, message] of [[{}, /Choose what/], [{ answer: 'offline', address: 'my orders' }, /without spaces/], [{ answer: 'error', status: 200 }, /400 to 599/],
    [{ answer: 'reply', status: 100 }, /200 to 599/], [{ answer: 'reply', body: 'x'.repeat(100_001) }, /100,000/], [{ answer: 'slow', seconds: 31 }, /1 to 30/], [{ answer: 'slow', seconds: '' }, /1 to 30/]] as const) {
    assert.throws(() => checkNetwork(args), message, JSON.stringify(args).slice(0, 80));
  }
});

test('Plain and POM answer the requests with device.route', () => {
  const nasty = `it's "x"\n\${1}\\`;
  for (const text of code([net({ answer: 'offline', address: '/api/orders' }), net({ answer: 'error', address: '', status: 503, once: true }), check,
    net({ answer: 'reply', address: "/a'b", body: '{"items":[]}' }), net({ answer: 'reply', address: '/raw', status: 404, body: nasty }), net({ answer: 'slow', address: '/slow', seconds: 7 }), check, back, check])) {
    for (const line of [
      "await device.route((url) => url.href.includes('/api/orders'), (route) => route.abort('internetdisconnected'));",
      "await device.route('**/*', (route) => route.fulfill({ status: 503 }), { times: 1 });",
      `await device.route((url) => url.href.includes('/a\\'b'), (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' }));`,
      "await new Promise((resolve) => setTimeout(resolve, 7_000));", 'await route.fallback();', 'await device.unrouteAll();', 'test.slow();',
      '// 1. Fake the server for /api/orders: no internet', '// 8. Back to the real server']) assert.ok(text.includes(line), line + '\n' + text);
    assert.ok(text.includes(`body: 'it\\'s "x"\\n\${1}\\\\' }`), text);
    // checks wait for the slow answer, and only until the real server is back
    assert.match(text, /fallback\(\);\n\s+\}\);\n\s+\/\/ 7\.[^\n]*\n[^\n]*timeout: 17_000/);
    assert.doesNotMatch(text.slice(0, text.indexOf('/slow')), /timeout: 17_000/);
  }
});

test('recordings without these steps get the same code, and the old format refuses them', () => {
  for (const text of code(sampleSteps().filter((s) => s.context !== 'WEBVIEW'))) assert.doesNotMatch(text, /device\.route|unrouteAll|fake server/i);
  assert.throws(() => generate([net({ answer: 'offline' })], { name: 'x' }), /require MobileWright Plain or POM/);
});

test('the step is kept in the recording, reopened and named', () => {
  const step = net({ answer: 'reply', address: '/api/orders', status: 200, body: '[]', once: true });
  const saved = validateRecording(JSON.parse(JSON.stringify(fromUiSteps([step, back], META))));
  assert.deepEqual(toUiSteps(saved).map((s) => [s.type, s.args]), [['network', step.args], ['network_reset', {}]]);
  assert.deepEqual(stepLabels(saved.events), ['1. Fake the server for /api/orders: your answer (status 200), first time only', '2. Back to the real server']);
  assert.equal(stepSentence(step), 'Fake the server for "/api/orders" with your answer (status 200), first time only');
  saved.events[0].action.network!.status = 99;
  assert.throws(() => validateRecording(saved), /Step 1: The status number/);
  assert.throws(() => fromUiSteps([net({ answer: 'explode' })], META), /Step 1: Choose what/);
});

const live = (app = createNetworkApp(), extra = {}) => ({ app, net: createNetworkLive({ bridge: async () => app.bridge as unknown as NetworkBridge, sleep: async () => {}, ...extra }) });

test('live rules: newest first, first time only, slow then the next rule, and back to the real server', async () => {
  const { app, net: on } = live();
  await on.add(PKG, { answer: 'error', address: '/api/products', status: 503 });
  await on.add(PKG, { answer: 'slow', address: '/api/products', seconds: 1 });
  await on.add(PKG, { answer: 'offline', address: '', once: true });
  assert.equal(on.status().rules.length, 3);
  assert.equal((await app.request(PRODUCTS_URL)).error, 'internetdisconnected');
  assert.deepEqual(on.status().rules.map((r) => r.answer), ['slow', 'error'], 'used up');
  assert.equal((await app.request(PRODUCTS_URL)).status, 503);
  assert.equal((await app.request('https://api.tradehub.test/other')).from, 'server');
  await on.add(PKG, { answer: 'reply', address: '/api/products', body: '{"items":[]}' });
  const { from, status, type, body } = await app.request(PRODUCTS_URL);
  assert.deepEqual({ from, status, type, body }, { from: 'test', status: 200, type: 'application/json', body: '{"items":[]}' });
  assert.equal((await on.reset()).state, 'off');
  assert.equal((await app.request(PRODUCTS_URL)).from, 'server');
});

test('the list of requests never shows what stands after the question mark', async () => {
  const { app, net: on } = live();
  await on.watch(PKG, true);
  await app.request(PRODUCTS_URL); await app.request(PRODUCTS_URL); await app.request('https://api.tradehub.test/', 'POST');
  assert.deepEqual(on.status().seen, [{ method: 'POST', address: 'api.tradehub.test', count: 1 }, { method: 'GET', address: '/api/products', count: 2 }]);
  assert.doesNotMatch(JSON.stringify(on.status()), /4711/);
  assert.equal(plainAddress('not a url'), '');
  await on.stop();
  assert.deepEqual(on.status(), { state: 'off', rules: [], watching: false, seen: [], problem: null });
});

test('a closed app is noticed, and the rules come back with the app', async () => {
  const { app, net: on } = live();
  await on.add(PKG, { answer: 'offline', address: '' });
  app.closed(); // by itself, for example a crash
  assert.equal(on.status().state, 'waiting');
  assert.match(on.status().problem!, /real answers/);
  assert.equal((await on.resume(PKG)).state, 'on');
  await on.appStopping(); // by Vortex
  assert.equal(on.status().state, 'waiting');
  await on.appStarted(PKG);
  assert.equal(on.status().problem, null);
  assert.equal((await app.request(PRODUCTS_URL)).error, 'internetdisconnected');
});

test('a phone that cannot fake answers keeps nothing, and says why', async () => {
  const refused = live(createNetworkApp({ attachError: () => 'com.demo.app is not debuggable' }));
  await assert.rejects(refused.net.add(PKG, { answer: 'offline' }), /debug build of the app, and this is a release build/);
  assert.equal(refused.net.status().state, 'off');
  const checked = live(createNetworkApp(), { check: async () => { throw Object.assign(new Error('release'), { httpStatus: 409 }); } });
  await assert.rejects(checked.net.watch(PKG, true), /release/);
  for (const [text, message] of [['app x is not in the foreground, y is', /Open the app/], ['a network listener is already running on device z', /Another program/], [' OkHttp is not present in the app', /does not use OkHttp/], ['boom', /boom/]] as const) assert.match(explainNetworkError(new Error(text)).message, message);

  const stuck = createNetworkLive({ bridge: async () => ({ attach: async () => ({ close: async () => { throw new Error('no answer'); } }) }) as unknown as NetworkBridge });
  await stuck.watch(PKG, true);
  await assert.rejects(stuck.stop(), /could not be switched off/);
  assert.equal(stuck.status().state, 'off');
});

test('debug and release builds are told apart from the phone\'s own answer', () => {
  assert.equal(debuggableFrom('  Packages:\r\n    versionCode=1\r\n    flags=[ DEBUGGABLE HAS_CODE ALLOW_BACKUP ]\r\n'), true);
  assert.equal(debuggableFrom('    pkgFlags=[ HAS_CODE ALLOW_BACKUP ]\n    privatePkgFlags=[ DEBUGGABLE_NOT ]'), false);
  assert.equal(debuggableFrom('Unable to find package: com.x'), null);
});

test('a failed run says when fake answers were the reason', () => {
  const kind = (message: string, details = '') => diagnoseFailure({ message, details }).kind;
  assert.equal(kind('Error: device.route: com.x is not debuggable'), 'network-fake');
  assert.equal(kind('Error: Network interception of com.x was lost, so its requests reach the real server: closed'), 'network-fake');
  assert.equal(kind('Expected element to be visible, but it was not', "> 12 | await device.route('**/*', (route) => route.abort());"), 'element-not-found');
});

test("MobileWright's own bridge works over Vortex's connection to Mobilecli", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let events: unknown[] = [{ type: 'paused', requestId: 'r1', url: PRODUCTS_URL, method: 'GET' }];
  let lost = false;
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const { id, method, params } = JSON.parse(text);
    calls.push({ method, params });
    const reply = (x: object) => res.end(JSON.stringify({ jsonrpc: '2.0', id, ...x }));
    if (params.deviceId !== 'phone') return reply({ error: { code: -32000, message: 'Server error', data: 'device not found' } });
    if (method === 'device.network.enable') return reply(params.bundleId === PKG ? { result: { sessionId: 's1' } } : { error: { code: -32000, message: 'Server error', data: `${params.bundleId} is not debuggable` } });
    if (method === 'device.network.poll') {
      if (lost) return reply({ error: { code: -32000, message: 'Server error', data: 'network session not found: s1' } });
      const page = events; events = [];
      if (!page.length) await new Promise((r) => setTimeout(r, 20));
      return reply({ result: { cursor: 'c', events: page } });
    }
    reply({ result: { status: 'ok' } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
  const on = createNetworkLive({ bridge: async () => mobilecliNetworkBridge((method, params, timeoutMs) => callNetworkRpc(endpoint, method, { deviceId: 'phone', ...params }, timeoutMs ?? 5000) as never) as unknown as NetworkBridge });
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok(), JSON.stringify(calls.slice(-3))); };
  try {
    await assert.rejects(on.add('com.release', { answer: 'offline' }), /release build/);
    await on.add(PKG, { answer: 'reply', address: '/api/products', status: 404, body: 'gone' });
    await until(() => calls.some((c) => c.method === 'device.network.fulfill'));
    assert.deepEqual(calls.find((c) => c.method === 'device.network.fulfill')!.params, { deviceId: 'phone', sessionId: 's1', requestId: 'r1', status: 404, headers: { 'content-type': 'text/plain' }, body: Buffer.from('gone').toString('base64') });
    lost = true;
    await until(() => on.status().state === 'waiting');
    lost = false;
    await on.resume(PKG);
    await on.reset();
    assert.equal(calls.filter((c) => c.method === 'device.network.disable').length, 1);
    await assert.rejects(callNetworkRpc(endpoint, 'device.webview.evaluate', {}, 1000), /Only network calls/);
  } finally { await on.stop().catch(() => {}); server.closeAllConnections(); server.close(); }
});
