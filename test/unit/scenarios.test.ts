import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromUiSteps, migrateRecording, toUiSteps } from '../../src/model/recording.ts';
import { generateMobilewrightPlain, generateMobilewrightPom } from '../../src/engines/mobilewright/ts-codegen.ts';
import { parseReport } from '../../src/engines/mobilewright/runner.ts';
import { webSampleSteps } from '../support/sample-flow.ts';

const meta = { id: 'rec', name: 'subscribe', module: 'insights', appPackage: 'com.yourname.tradehub', serial: null, screen: null, version: 'test' };
const opts = { caseSlug: 'subscribe', size: null };
const steps = webSampleSteps().slice(0, 4);
steps[1].scenarioKey = 'email';
steps[3].scenarioKey = 'expected';
const row = { name: 'Blank', values: { email: '', expected: 'Enter an email address' } };

test('scenario validation and round trip preserve binding identity and empty input', () => {
  const rec = fromUiSteps(steps, { ...meta, scenarios: [row] });
  assert.equal(rec.version, 2);
  const saved = migrateRecording(JSON.parse(JSON.stringify(rec)));
  assert.deepEqual(saved.scenarios, [row]);
  assert.deepEqual(migrateRecording({ steps, scenarios: [row] }, meta).scenarios, [row]);
  assert.deepEqual(toUiSteps(saved).map(s => s.scenarioKey), steps.map(s => s.scenarioKey));
  assert.equal(fromUiSteps(webSampleSteps(), meta).version, 1);
  assert.throws(() => fromUiSteps(steps, meta), /bound step/);
  assert.throws(() => fromUiSteps(steps, { ...meta, scenarios: [row, row] }), /unique/);
  assert.throws(() => fromUiSteps(steps, { ...meta, scenarios: [{ ...row, values: { expected: '' } }] }), /Missing "email"/);
  assert.throws(() => fromUiSteps(steps, { ...meta, scenarios: [{ ...row, values: { ...row.values, extra: 'x' } }] }), /Unbound/);
  const codeLikeValue = 'async ({ device, screen';
  const focused = fromUiSteps([{ type: 'type_focused', title: 'Input', scenarioKey: 'input' }], {
    ...meta, scenarios: [{ name: 'Code sample', values: { input: codeLikeValue } }],
  });
  const pom = generateMobilewrightPom(focused, opts);
  const entry = pom.files.find(f => f.role === 'entry')!.content;
  assert.ok(entry.includes(JSON.stringify({ name: 'Code sample', values: { input: codeLikeValue } })));
});

test('both exporters use a single action body and validate secret references and typed counts', () => {
  const secretSteps = steps.map(s => ({...s}));
  secretSteps[1].secretEnv = 'DEFAULT_EMAIL';
  secretSteps[3].args = { assertion: 'count', expected: 1 };
  const values = {email: {env:'SCENARIO_EMAIL'}, expected: 1};
  const create = (v: typeof row.values | typeof values) => fromUiSteps(secretSteps, { ...meta, scenarios: [{name:'A', values:v}] });
  assert.throws(() => create(row.values), /environment reference/);
  assert.throws(() => create({...values, expected:-1}), /nonnegative integer/);
  const rec = fromUiSteps(secretSteps, { ...meta, scenarios: Array.from({ length: 200 }, (_, i) => ({ name: 'Row ' + i, values })) });
  for (const generate of [generateMobilewrightPlain, generateMobilewrightPom]) {
    const result = generate(rec, opts);
    assert.deepEqual(result.issues, []);
    const entry = result.files.find(f => f.role === 'entry')!.content;
    assert.equal(entry.match(/await device\.launchApp\(/g)?.length, 1);
    assert.match(entry, /secret\(scenario\.values\['email'\]\.env\)/);
    assert.match(entry, /mask: true/);
    assert.match(entry, /toHaveCount\(scenario\.values\['expected'\]\)/);
  }
});

test('a retry pass keeps its own count and attempt history', () => {
  const result = parseReport({ stats:{expected:1, flaky:1, unexpected:0, skipped:0}, suites:[{title:'', specs:[
    {title:'Valid email', file:'subscribe.test.ts', line:10, tests:[{status:'flaky', results:[{status:'failed'},{status:'passed'}]}]},
  ]}]});
  assert.equal(result.passed,1);
  assert.equal(result.flaky,1);
  assert.equal(result.total,2);
  assert.equal(result.outcomes[0].status,'passed on retry');
  assert.deepEqual(result.outcomes[0].attempts.map(a=>a.status), ['failed','passed']);
});
