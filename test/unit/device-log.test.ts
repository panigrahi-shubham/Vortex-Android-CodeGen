/**
 * Feature: explaining a failure from the phone's own log
 * Layer: Unit, on lines in Android's documented `logcat -v threadtime -v epoch` format
 * Guards: a crash that is missed or blamed on the wrong test or app, a popup or another app in front that is not
 *         named, claims made when the log cannot be read, private address parts in the evidence
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockOffset, deviceFacts, parseDeviceLog, readDeviceLog } from '../../src/reports/device-log.ts';
import { diagnoseFailure } from '../../src/reports/diagnosis.ts';

const T = 1_797_000_000;
const PKG = 'com.shop';
const line = (sec: number, tag: string, text: string, pid = 1500, level = 'I') => `         ${(T + sec).toFixed(3)}  ${pid}  ${pid + 9} ${level} ${tag.padEnd(8)}: ${text}`;
const stop = (sec: number) => line(sec, 'ActivityManager', `Force stopping ${PKG} appid=10234 user=0: from pid 9921`);
const start = (sec: number, pid = 4242) => line(sec, 'am_proc_start', `[0,${pid},10234,${PKG},next-top-activity,{${PKG}/${PKG}.MainActivity}]`);
const front = (sec: number, component: string) => line(sec, 'wm_set_resumed_activity', `[0,${component},resumeTopActivity - onActivityStateChanged]`);
const app = (sec: number) => front(sec, `${PKG}/.MainActivity`);
const home = (sec: number) => front(sec, 'com.motorola.launcher3/com.android.launcher3.CustomizationPanelLauncher');
const crash = (sec: number, pkg = PKG, pid = 4242) => [
  line(sec, 'AndroidRuntime', 'FATAL EXCEPTION: main', pid, 'E'),
  line(sec, 'AndroidRuntime', `Process: ${pkg}, PID: ${pid}`, pid, 'E'),
  line(sec, 'AndroidRuntime', `java.lang.RuntimeException: Unable to start activity ComponentInfo{${pkg}/${pkg}.Cart}`, pid, 'E'),
  line(sec, 'AndroidRuntime', '\tat android.app.ActivityThread.performLaunchActivity(ActivityThread.java:3449)', pid, 'E'),
  line(sec, 'AndroidRuntime', 'Caused by: java.lang.NullPointerException: total is null', pid, 'E'),
  line(sec, 'AndroidRuntime', '\tat java.util.Objects.requireNonNull(Objects.java:220)', pid, 'E'),
  line(sec, 'AndroidRuntime', `\tat ${pkg}.Cart.onCreate(Cart.kt:31)`, pid, 'E'),
  line(sec, 'AndroidRuntime', '\t... 12 more', pid, 'E'),
  line(sec + 0.01, 'am_crash', `[${pid},0,${pkg},955792964,java.lang.NullPointerException,total is null,Objects.java,220]`),
].join('\n');
const facts = (...lines: string[]) => deviceFacts(parseDeviceLog(['--------- beginning of main', ...lines].join('\r\n')), PKG, T * 1000, (T + 60) * 1000);

test('a crash is found with its root cause and the app\'s own code line', () => {
  const f = facts(stop(1), home(1.1), start(2), app(2.2), crash(9), home(9.5), stop(15), home(15.2));
  assert.equal(f.crashed, true);
  assert.deepEqual(f.evidence, ['java.lang.NullPointerException: total is null', 'at com.shop.Cart.onCreate(Cart.kt:31)']);
  const d = diagnoseFailure({ message: 'ExpectError: Expected element to be visible, but it was not', appPackage: PKG, device: f });
  assert.equal(d.kind, 'app-crashed');
  assert.deepEqual(d.evidence, f.evidence);
  // the event line alone is enough
  assert.deepEqual(facts(stop(1), start(2), app(2), line(9, 'am_crash', `[4242,0,${PKG},0,java.lang.IllegalStateException,no cart,Cart.kt,31]`)).evidence, ['java.lang.IllegalStateException: no cart']);
});

test('native crashes and freezes are found', () => {
  const native = facts(start(2), app(2), line(8, 'DEBUG', `pid: 4242, tid: 4260, name: Render  >>> ${PKG} <<<`, 7001, 'F'), line(8, 'DEBUG', 'signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0', 7001, 'F'));
  assert.deepEqual([native.crashed, native.evidence[0]], [true, 'signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0']);
  const anr = facts(start(2), app(2), line(20, 'am_anr', `[0,4242,${PKG},955792964,Input dispatching timed out (Waited 5001ms, for MotionEvent)]`));
  assert.deepEqual([anr.notResponding, anr.evidence], [true, ['Reason: Input dispatching timed out (Waited 5001ms, for MotionEvent)']]);
  assert.equal(diagnoseFailure({ message: 'x', device: anr }).kind, 'app-not-responding');
});

test('only the app under test, this test, and its last use of the app count', () => {
  assert.equal(facts(start(2), app(2), crash(5, 'com.other', 77)).crashed, false);
  assert.equal(facts(start(2), app(2), crash(5, 'com.shopping', 77)).crashed, false);
  assert.equal(facts(start(2), app(2), crash(80)).crashed, false, 'after this test');
  assert.equal(facts(crash(0.5), stop(1), start(2), app(2), stop(15), home(15.2)).crashed, false, 'left over from the test before');
  assert.equal(facts(start(2), app(2), crash(4), stop(6), start(7), app(7), stop(15)).crashed, false, 'the test opened the app again and went on');
  const part = facts(start(2), app(2), crash(5, `${PKG}:push`, 78));
  assert.equal(part.crashed, false);
  assert.deepEqual(part.evidence, ['A background part of the app also crashed (com.shop:push)']);
});

test('the app in front is named only when it was not the app under test', () => {
  const kind = (...l: string[]) => { const device = facts(stop(1), start(2), app(2), ...l, stop(15), home(15.2)); return diagnoseFailure({ message: 'Expected element to be visible, but it was not', appPackage: PKG, device }).kind; };
  const popup = front(5, 'com.google.android.permissioncontroller/com.android.permissioncontroller.permission.ui.GrantPermissionsActivity');
  assert.equal(kind(), 'element-not-found', 'the home screen after the test closed the app is not a cause');
  assert.equal(kind(popup), 'permission-popup');
  assert.equal(kind(popup, app(7)), 'element-not-found', 'the popup was answered');
  assert.equal(kind(home(6)), 'app-left-foreground');
  assert.equal(kind(front(6, 'com.android.chrome/com.google.android.apps.chrome.Main')), 'app-left-foreground');
  assert.equal(facts(home(6)).front, null, 'the app never appeared in this log');
  assert.equal(diagnoseFailure({ message: 'Set the VORTEX_SECRET_PIN environment variable', device: facts(start(2), app(2), home(6)) }).kind, 'missing-secret');
});

test('script errors of the app\'s own page are evidence, not the cause', () => {
  const js = (pid: number) => line(6, 'chromium', '[INFO:CONSOLE(12)] "Uncaught TypeError: cart is undefined", source: https://shop.test/app.js?token=abc (12)', pid);
  const f = facts(start(2), app(2), js(4242), js(4242), js(5555));
  assert.deepEqual(f.evidence, ["Script error in the app's page: Uncaught TypeError: cart is undefined (https://shop.test/app.js)"]);
  assert.equal(diagnoseFailure({ message: 'something new', device: f }).kind, 'unknown');
});

test('no clock or no log means no answer', async () => {
  const say = (out: string | Error) => async () => { if (out instanceof Error) throw out; return out; };
  assert.equal(await clockOffset(say(new Error('offline')), 's'), null);
  assert.equal(await clockOffset(say('date: bad format'), 's'), null);
  assert.ok(Math.abs((await clockOffset(say(`${(Date.now() / 1000 + 90).toFixed(3)}000000\n`), 's'))! - 90_000) < 1000);
  assert.ok(Math.abs((await clockOffset(say(`${Math.floor(Date.now() / 1000)}.%N\n`), 's'))!) <= 1100, 'old phones print no fraction');
  assert.equal(await readDeviceLog(say(new Error('logcat: bad option')), 's', 0), null);
  assert.deepEqual(deviceFacts([], PKG, 0, 1), { crashed: false, notResponding: false, front: null, evidence: [] });
});
