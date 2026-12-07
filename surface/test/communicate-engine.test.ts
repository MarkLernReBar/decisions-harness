// The communicate engine's own tests: code settles the facts, the model writes the words, and
// the runtime holds every number and every claim to the facts the sentence cites. A sentence it
// cannot confirm is rewritten within the policy's bound and then withheld; a draft with nothing
// left, or with a fact it must state withheld, stops the stage with its reason.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, type RuntimeDeps} from '../server/runtime.ts';
import {runCommunicateStage, type RuntimeGenerate} from '../server/engines/communicate.ts';
import type {CommunicatePolicy} from '../src/contracts/stage-config.ts';
import type {DecisionModel} from '../server/decisions.ts';

const tenant = createTenantSource(buildTenant('phase-1', 'tenant-a'));

const model = (probability: number): DecisionModel => ({
  async probability() { return {probability, model: 'stub'}; },
  async rank(_query, candidates) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); },
});

const session = (model_: DecisionModel): JobSession => new JobSession('job-test', 'cap-test', {
  tenant, tenantId: 'tenant-a', library: [], configs: {},
  model: model_,
  stream: async function* () { yield ''; },
  now: () => 0,
} as unknown as RuntimeDeps);

const policy = (maxRewrites: number): CommunicatePolicy => ({
  kind: 'ruling-post',
  facts: [{factId: 'amount', from: {kind: 'material', titleContains: 'the-brief', readBy: 'code'}}],
  drafts: [{draftId: 'note', titleFrom: {factId: 'amount', field: 'title'}, audience: ['Maya'], purpose: 'brief', cites: ['amount'], maxSentences: 2, maxRewrites}],
});

const material = [{id: 'm1', title: 'the-brief', text: 'The contract is worth $48,750 and closes on 2026-11-30.'}];
const call = async (generate: RuntimeGenerate, maxRewrites = 1, probability = 0.99): Promise<{ops: unknown[]; error: string | null}> => {
  const s = session(model(probability));
  try {
    await runCommunicateStage(s, 'T17.s1', policy(maxRewrites), tenant, 'tenant-a', 'Hand the brief to Maya.', material, model(probability), generate);
    return {ops: s.ops, error: null};
  } catch (error) {
    return {ops: s.ops, error: error instanceof Error ? error.message : String(error)};
  }
};
const scripted = (values: unknown[]): RuntimeGenerate => {
  let at = 0;
  return async () => ({value: values[Math.min(at++, values.length - 1)], tokens: 0});
};
const draft = (text: string) => ({words: 'The amount', sentences: [{text, cites: ['amount']}]});

describe('the communicate engine holds a draft to its facts', () => {
  test('a clean draft is written and its claims checked', async () => {
    const {ops, error} = await call(scripted([draft('The contract is worth $48,750.')]));
    assert.equal(error, null);
    const written = ops.filter((op) => (op as {op: string}).op === 'draft.written');
    assert.equal(written.length, 1);
    // Round 2: each checked sentence is {index, supported}; every sentence is a claim, so the
    // operation carries no per-sentence claim flag.
    const checked = ops.find((op) => (op as {op: string}).op === 'claims.checked') as {sentences: unknown};
    assert.deepEqual(checked.sentences, [{index: 0, supported: true}]);
  });

  test('an audience that states a number no cited fact states stops the stage', async () => {
    const s = session(model(0.99));
    const audiencePolicy: CommunicatePolicy = {
      kind: 'ruling-post',
      facts: [{factId: 'amount', from: {kind: 'material', titleContains: 'the-brief', readBy: 'code'}}],
      drafts: [{draftId: 'note', titleFrom: {factId: 'amount', field: 'title'}, audience: ['Maya, 9 deals'], purpose: 'brief', cites: ['amount'], maxSentences: 2, maxRewrites: 1}],
    };
    await assert.rejects(
      () => runCommunicateStage(s, 'T17.s1', audiencePolicy, tenant, 'tenant-a', 'Hand the brief to Maya.', material, model(0.99), scripted([draft('The contract is worth $48,750.')])),
      /audience .* states 9/,
    );
  });

  test('a rounded number is rewritten and then accepted', async () => {
    const {ops, error} = await call(scripted([draft('The contract is worth nearly $50k.'), {text: 'The contract is worth $48,750.'}]));
    assert.equal(error, null);
    const written = ops.filter((op) => (op as {op: string}).op === 'draft.written') as {sentences: {text: string}[]}[];
    assert.equal(written.length, 2, 'the rewrite is a new version of the draft');
    assert.match(written.at(-1)!.sentences[0]!.text, /48,750/);
    assert.ok(ops.some((op) => (op as {op: string}).op === 'claims.checked'));
  });

  test('a sentence still wrong after the bound is withheld, and the stage stops with its reason', async () => {
    const {ops, error} = await call(scripted([draft('The contract is worth nearly $50k.'), {text: 'The contract is worth nearly $50k.'}]), 1);
    assert.ok(error !== null && /has no sentence left|must state fact amount/.test(error), 'the stage stops with the withheld fact');
    // R-F22: the version that held the withheld sentence is checked with that sentence false.
    const checked = ops.find((op) => (op as {op: string}).op === 'claims.checked') as {sentences: {index: number; supported: boolean}[]} | undefined;
    assert.ok(checked && checked.sentences.some((sentence) => sentence.supported === false), 'the withheld sentence shows as unsupported');
  });

  test('a sentence the facts cannot settle is never decided by default', async () => {
    const {error} = await call(scripted([draft('The contract is worth $48,750.')]), 0, 0.5);
    assert.ok(error !== null && /has no sentence left|must state fact amount/.test(error));
  });

  test('an empty result stops the stage rather than write nothing', async () => {
    const {error} = await call(scripted([{}]));
    assert.ok(error !== null && /returned no sentences/.test(error));
  });

  test('a record with an empty words field stops the stage with its reason', async () => {
    const empty = new JobSession('job-test', 'cap-test', {
      tenant, tenantId: 'tenant-a', library: [], configs: {}, model: model(0.99), stream: async function* () { yield ''; }, now: () => 0,
    } as unknown as RuntimeDeps);
    const badPolicy: CommunicatePolicy = {
      kind: 'handoff-package',
      facts: [{factId: 'empty', from: {kind: 'record', collection: 'investigation-working', idField: 'id', wordsField: 'nope', where: [{field: 'subject', value: 'The lead feed stopped'}]}}],
      recordsFrom: 'investigation-working', testsFrom: 'test-results',
      drafts: [{draftId: 'note', titleFrom: {factId: 'empty', field: 'title'}, audience: ['Maya'], purpose: 'brief', cites: ['empty'], maxSentences: 1, maxRewrites: 0}],
    };
    await assert.rejects(
      () => runCommunicateStage(empty, 'T17.s1', badPolicy, tenant, 'tenant-a', 'Hand the record The lead feed stopped to Maya.', [], model(0.99), scripted([draft('x')])),
      /has no nope field/,
    );
  });
});
