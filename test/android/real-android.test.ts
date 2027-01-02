/*
 * Feature: the MCP server on a real Android system
 * Layer: end to end. Runs in GitHub Actions on an emulator (.github/workflows/android.yml), or on your own phone.
 * Real: Android, adb, Mobilecli, both Vortex processes, the MCP protocol and the StockPilot demo app (release build)
 * Mocked: nothing
 * Guards: what the simulated phone cannot show: real timing, the keyboard, conditions such as "offline", and that the
 *         phone is as before afterwards
 * Run: VORTEX_ANDROID_SERIAL=... npm run test:android   (StockPilot must be installed)
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startMcp, type ToolAnswer } from '../support/mcp.ts';
import { startServer, stopServer } from '../support/server.ts';

const serial = process.env.VORTEX_ANDROID_SERIAL, APP = 'com.stockpilot.b2b';
const skip = serial ? false : 'set VORTEX_ANDROID_SERIAL to a phone with StockPilot; skipped, not passed';
const evidence = process.env.VORTEX_EVIDENCE_DIR;
const adb = (...args: string[]) => execFileSync('adb', ['-s', serial!, ...args], { encoding: 'utf8' }).trim();
const setting = (table: string, name: string) => adb('shell', 'settings', 'get', table, name);
const elements = (r: ToolAnswer): string[] => r.data.elements ?? r.data.after?.elements ?? [];
const ref = (r: ToolAnswer, words: string) => { const e = elements(r).find((x) => x.includes(words)); assert.ok(e, `no element with ${words}:\n${elements(r).join('\n')}\n${r.text.slice(0, 1500)}`); return e.split(' ')[0]; };
let n = 0;
const keep = (name: string, r: ToolAnswer) => {
  if (!evidence) return r;
  const base = path.join(evidence, `${String(++n).padStart(2, '0')}-${name}`);
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(`${base}.txt`, r.text);
  r.pictures.forEach((p, i) => fs.writeFileSync(`${base}-${i + 1}.png`, p));
  return r;
};

let srv: Awaited<ReturnType<typeof startServer>>, ai: Awaited<ReturnType<typeof startMcp>>;
before(async () => {
  if (skip) return;
  srv = await startServer(fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-real-')), fs.mkdtempSync(path.join(process.cwd(), '.vortex-real-')), {}, ['--device', serial!, '--no-open']);
  ai = await startMcp(['--no-start', '--port', new URL(srv.base).port], {}, 'Real Android check');
  const locked = await ai.call('lock_device', { serial, app: APP });
  assert.equal(locked.own.locked, serial, locked.text);
});
after(async () => { if (skip) return; await ai?.stop(); if (srv) { console.log(srv.log().slice(-3000)); await stopServer(srv.child); } });

const act = async (name: string, input: object) => { const r = keep(name, await ai.call('do_action', input)); assert.equal(r.own.action_done, true, r.text); return r; };

test('look, act, and watch until the screen stands still', { skip, timeout: 240_000 }, async () => {
  adb('shell', 'pm', 'clear', APP);
  const opened = await act('open', { action: 'open_app', pictures: 'way', wait_seconds: 20 });
  assert.equal(opened.own.stands_still, true, opened.text);
  let now = opened;
  if (elements(now).some((e) => /onboarding/.test(e))) now = await act('skip', { action: 'tap', element: ref(now, 'onboarding-skip') });
  ref(now, 'login-submit-button');
  const wrong = await act('empty-login', { action: 'tap', element: ref(now, 'login-submit-button') });
  assert.ok(wrong.data.appeared.includes('Email is required'), wrong.text);
  assert.deepEqual(wrong.data.screen_problems, []);
});

test('check_screen on a real screen, with and without the keyboard', { skip, timeout: 240_000 }, async () => {
  const plain = keep('check', await ai.call('check_screen', { expected: [{ by: 'text', value: 'Email is required' }, { by: 'id', value: 'no-such-id' }] }));
  assert.equal(plain.own.keyboard, 'closed', plain.text);
  assert.equal(plain.data.problems.filter((p: any) => p.problem === 'missing').length, 1);
  const seen = await ai.call('get_screen', { picture: false });
  await act('type', { action: 'type', element: ref(seen, 'id=login-email-input '), text: 'priya@freshmart.in' });
  const typing = keep('check-keyboard', await ai.call('check_screen'));
  assert.equal(typing.own.keyboard, 'open', typing.text);
  assert.deepEqual(typing.data.problems.filter((p: any) => /letters of/.test(p.what)), [], 'the keys are not letters of the app');
  const covered = await ai.call('do_action', { action: 'tap', locator: { by: 'id', value: 'login-terms-link' } }); // at the very bottom: covered on every phone
  assert.match(covered.text, /BEHIND_KEYBOARD/, 'a tap must not press a key of the keyboard');
  await act('hide-keyboard', { action: 'back' });
});

test('a sheet of the app, which Android shows in a window without the name of the app', { skip, timeout: 120_000 }, async () => {
  const r = await act('sheet', { action: 'tap', locator: { by: 'id', value: 'login-language-button' } });
  const list: string[] = r.data.after.elements;
  assert.ok(list.some((e) => /हिन्दी|తెలుగు|English/.test(e)), JSON.stringify(list).slice(0, 600));
  await act('sheet-closed', { action: 'back' });
  ref(await ai.call('get_screen', { picture: false }), 'login-email-input');
});

test('logs are readable', { skip, timeout: 60_000 }, async () => {
  const r = keep('logs', await ai.call('get_logs'));
  assert.equal(r.own.crashed, false, r.text);
});

test('every condition works on Android and is undone', { skip, timeout: 400_000 }, async () => {
  const state = () => ({ wifi: setting('global', 'wifi_on'), data: setting('global', 'mobile_data'), rate: setting('global', 'ingress_rate_limit_bytes_per_second'), font: setting('system', 'font_scale').replace(/^(?:null|1)$/, '1.0'), night: adb('shell', 'cmd', 'uimode', 'night') });
  const was = state();
  await ai.call('compare_screens', { save_as: 'usual' });
  const set = async (condition: string, more = {}) => { const r = keep(condition, await ai.call('set_condition', { condition, ...more })); assert.equal(r.isError, false, r.text); return r; };
  await set('large_font', { font_scale: 1.5 });
  keep('check-large-font', await ai.call('check_screen'));
  assert.equal(state().font, '1.5');
  await set('dark_mode');
  assert.match(state().night, /yes/);
  keep('compare-dark-large', await ai.call('compare_screens', { with: 'usual' }));
  await set('normal');
  await set('offline');
  assert.throws(() => adb('shell', 'ping', '-c', '1', '-W', '3', '8.8.8.8'), 'really offline');
  if (Number(adb('shell', 'getprop', 'ro.build.version.sdk')) >= 33) await set('slow_network');
  else assert.match((await ai.call('set_condition', { condition: 'slow_network' })).text, /version 13/);
  await set('normal');
  await set('background');
  assert.ok(!adb('shell', 'dumpsys', 'activity', 'activities').match(/topResumedActivity=.*com\.stockpilot/), 'not in front');
  await set('normal');
  ref(await ai.call('get_screen', { picture: false }), 'login-email-input');
  const lock = await ai.call('set_condition', { condition: 'locked' });
  if (lock.isError) assert.match(lock.text, /PERSON_NEEDED/); // a phone with a PIN: Vortex must not lock itself out
  else { keep('locked', lock); await set('normal'); ref(await ai.call('get_screen', { picture: false }), 'login-email-input'); }
  await set('app_closed');
  assert.throws(() => adb('shell', 'pidof', APP));
  await set('normal');
  assert.deepEqual({ ...state(), rate: was.rate }, was);
  assert.ok(['-1', 'null', was.rate].includes(state().rate));
});

test('a recording is what the window shows, and nothing stays behind after release', { skip, timeout: 120_000 }, async () => {
  assert.equal(keep('dark', await ai.call('set_condition', { condition: 'dark_mode' })).isError, false);
  await ai.call('release_device');
  for (let i = 0; i < 60 && /yes/.test(adb('shell', 'cmd', 'uimode', 'night')); i++) await new Promise((r) => setTimeout(r, 500));
  assert.match(adb('shell', 'cmd', 'uimode', 'night'), /no/);
});

test('raw captures for the rules', { skip: skip || (evidence ? false : 'only with VORTEX_EVIDENCE_DIR'), timeout: 400_000 }, async () => {
  const { createRealDevice } = await import('../../src/device.js') as any;
  const { createRequire } = await import('node:module');
  const phone = await createRealDevice({ serial, mobilecli: createRequire(path.join(process.cwd(), 'package.json')).resolve('mobilecli') });
  // Signed in, so that every screen opens. The accounts and the password are shown in the demo app itself.
  ai ??= await startMcp(['--no-start', '--port', new URL(srv.base).port], {}, 'Real Android check');
  await ai.call('lock_device', { serial, app: APP });
  await ai.call('do_action', { action: 'open_app' });
  const step = async (name: string, input: object) => act(name, { pictures: 'after', ...input });
  await step('email', { action: 'type', locator: { by: 'id', value: 'login-email-input' }, text: 'buyer@stockpilot.in' });
  await step('password', { action: 'type', locator: { by: 'id', value: 'login-password-input' }, text: 'Pilot@123' });
  await step('close-keyboard', { action: 'back' });
  const signedIn = await step('sign-in', { action: 'tap', locator: { by: 'id', value: 'login-submit-button' }, wait_seconds: 15, expect: { text: 'autofill' } });
  if (signedIn.data.after.window_in_front) {
    // Google asks to save the password, on phones and emulators with Google Play. The code waits behind it.
    await step('google-window', { action: 'back' });
    ref(keep('code', await ai.call('get_screen')), 'otp-screen'); // the app can be read again
  } else assert.equal(signedIn.own.expected_seen, true, signedIn.text); // says what is on the screen instead of the code
  // StockPilot shows the code for 8 seconds only. When it is gone, ask for a new one, as a person would.
  if (process.env.VORTEX_LATE_CODE) await new Promise((r) => setTimeout(r, 10_000));
  const wait = async (id: string, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) {
      const node = (await phone.tree()).find((x: { identifier: string; rect: { h: number } }) => x.identifier.split('/').pop() === id && x.rect.h > 0);
      if (node) return node;
    }
    throw new Error(`${id} did not appear within ${ms / 1000} s`);
  };
  for (let codes = 1; ; codes++) {
    const tapped = keep('fill-code', await ai.call('do_action', { action: 'tap', locator: { by: 'id', value: 'otp-sms-banner' }, pictures: 'after' }));
    if (tapped.own.action_done === true) break;
    if (tapped.text.startsWith('WINDOW_IN_FRONT') && codes < 3) { await step('google-window', { action: 'back' }); continue; }
    assert.ok(codes < 3 && tapped.text.startsWith('NOT_FOUND_ON_SCREEN'), tapped.text);
    const again = (await wait('otp-resend-button', 45_000)).rect;
    await phone.tap(Math.round(again.x + again.w / 2), Math.round(again.y + again.h / 2));
    await wait('otp-sms-banner', 15_000);
  }
  await step('close-number-keys', { action: 'back' });
  await step('verify', { action: 'tap', locator: { by: 'id', value: 'otp-verify-button' }, wait_seconds: 15 });
  await ai.call('release_device');
  const dir = path.join(evidence!, 'raw');
  fs.mkdirSync(dir, { recursive: true });
  for (const link of ['login', 'home', 'catalog', 'product/SKU-10009', 'cart', 'checkout', 'orders', 'compare', 'messages', 'notifications', 'qa-lab', 'seller', 'seller/leads', 'seller/product-form', 'settings', 'reports', 'help', 'market', 'browser', 'kyc', 'quick-list']) {
    adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', `stockpilot://${link}`, APP);
    await new Promise((r) => setTimeout(r, 2500));
    const name = link.replace('/', '-');
    fs.writeFileSync(path.join(dir, `${name}.png`), await phone.screenshot());
    const { toNested } = await import('../../src/tree.js') as any;
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(toNested(await phone.tree())));
  }
});
