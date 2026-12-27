/**
 * Feature: launch values (start the app with values such as env=staging)
 * Layer: Unit — node:test
 * Real: reading and checking the values, phone shell quoting, the recording file, Plain and POM code
 * Mocked: nothing (no phone; the runner is covered in test/integration/launch-values.test.ts)
 * Guards: a value that reaches the phone's shell as a command, a start in the test without the values,
 *         changed code for recordings without values, values lost when a recording is reopened
 * Run: npm run test:unit
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { checkLaunchValues, formatLaunchValues, parseLaunchValues } from '../../public/launch-values.js';
import { launchExtras, launcherComponent } from '../../src/device.js';
import { generateMobilewrightPlain, generateMobilewrightPom } from '../../src/engines/mobilewright/ts-codegen.ts';
import { fromUiSteps, validateRecording, type UiStep } from '../../src/model/recording.ts';
import { HOME, PKG, sampleSteps } from '../support/sample-flow.ts';

const SIZE = { width: 1080, height: 2400 };
const META = { id: 'rec-1', name: 'flow', module: 'm', appPackage: PKG, serial: null, screen: SIZE, version: 'test' };
const code = (steps: UiStep[], launchValues?: Record<string, string>) => [generateMobilewrightPlain, generateMobilewrightPom]
  .map((generate) => generate(fromUiSteps(steps, { ...META, launchValues }), { caseSlug: 'x', size: SIZE }).files.find((f) => f.role === 'entry')!.content);

test('name=value lines are read, and mistakes are explained', () => {
  const values = parseLaunchValues('env=staging\n\n  api.url = https://demo.test/?a=b \n');
  assert.deepEqual(values, { env: 'staging', 'api.url': 'https://demo.test/?a=b' });
  assert.deepEqual(parseLaunchValues(formatLaunchValues(values)), values);
  assert.equal(parseLaunchValues(' \n'), undefined);
  for (const [text, message] of [['staging', /name=value/], ['a=1\na=2', /listed twice/], ['my env=1', /cannot be the name/], ['=x', /cannot be the name/], ['env=', /a value/], ['__proto__=x', /cannot be the name/]] as const) {
    assert.throws(() => parseLaunchValues(text), message, text);
  }
  for (const bad of [[], 'env=1', { env: 1 }, { env: 'a\nb' }, { '--es': 'x' }]) assert.throws(() => checkLaunchValues(bad), JSON.stringify(bad));
});

test('a value stays one argument on the phone, whatever it holds', { skip: process.platform === 'win32' }, () => {
  const value = `it's "a" $HOME \`id\`; ls | cat && $(id) \\`;
  // adb joins the arguments with spaces and the phone's shell splits them again, as sh does here
  const seen = execFileSync('sh', ['-c', `printf '%s\\n' ${launchExtras({ note: value }).join(' ')}`], { encoding: 'utf8' });
  assert.deepEqual(seen.trimEnd().split('\n'), ['--es', 'note', value]);
});

test('the start screen is read from the phone, and only for the chosen app', () => {
  assert.equal(launcherComponent('priority=0 match=0x108000\r\ncom.demo.app/.Main\r\n', 'com.demo.app'), 'com.demo.app/.Main');
  for (const answer of ['No activity found', 'com.android.internal.app/.ResolverActivity', 'com.demo.app/.Main;reboot', '']) {
    assert.throws(() => launcherComponent(answer, 'com.demo.app'), /start screen/, answer);
  }
});

test('every start in Plain and POM gets the values; without values the code is unchanged', () => {
  const launch = { type: 'launch_app', title: 'Launch', screen: HOME } as UiStep;
  const check = sampleSteps()[1];
  const with2 = code([check, launch, check], { env: 'staging', note: "it's" });
  const without = code([check, launch, check]);
  for (const [i, text] of with2.entries()) {
    assert.equal(text.match(/await device\.launchApp\(bundleId, \{ args: launchValues \}\);/g)?.length, 2);
    assert.doesNotMatch(text, /launchApp\(bundleId\)/);
    assert.match(text, /const launchValues = \{\n  'env': 'staging',\n  'note': 'it\\'s',\n\};/);
    assert.doesNotMatch(without[i], /launchValues|args:/);
    const plain = text.replace(/\/\/ The app gets these[\s\S]*?\n\};\n(\n(?=const ADB|test\())?/, '').replaceAll(', { args: launchValues }', '');
    assert.equal(plain.replace(/\n+/g, '\n'), without[i].replace(/\n+/g, '\n'), 'only the values and the start lines differ');
  }
});

test('the values are kept in the recording and checked when it is read', () => {
  const rec = fromUiSteps([sampleSteps()[1]], { ...META, launchValues: { env: 'staging' } });
  assert.deepEqual(validateRecording(JSON.parse(JSON.stringify(rec))).app, { package: PKG, launchValues: { env: 'staging' } });
  assert.deepEqual(fromUiSteps([sampleSteps()[1]], META).app, { package: PKG });
  assert.throws(() => validateRecording({ ...rec, app: { package: PKG, launchValues: { 'a b': 'x' } } }), /cannot be the name/);
});
