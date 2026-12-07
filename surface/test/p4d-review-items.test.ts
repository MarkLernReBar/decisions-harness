// The P4-D D4 round's review items (review N1–N4), in the engines this batch owns:
//  - N1: N09's revised-examples branch names the class the confused cases were answered with,
//    from the definition's own label, not a fixed sentence;
//  - N2: the opening-hours record is required to be exactly one;
//  - N3: the revised post's sentences are checked against the whole fact set, not themselves;
//  - N4: the revision needs exactly one confusion group and one channel, or the stage stops.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {JobSession, type RuntimeDeps} from '../server/runtime.ts';
import {runMonitorStage} from '../server/engines/monitor.ts';
import {confusionGroup, revisedPostSupported, singleChannel} from '../server/engines/define.ts';
import {runDefineStage, runTeachingStage} from '../server/engines/define.ts';
import {revisedExamplesValue} from '../server/criteria.ts';
import {checkClaim, RERANKER_MODEL, type DecisionModel} from '../server/decisions.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);

const deps = (tenant: ReturnType<typeof createTenantSource>): RuntimeDeps => ({
  tenant, tenantId: PHASE1_TENANT, library: [], configs,
  model: {async probability() { return {probability: 0.99, model: RERANKER_MODEL}; }, async rank() { return []; }},
  stream: async function* () {}, now: () => 0,
});

describe('review N1: the revised-examples branch names the class the cases were answered with', () => {
  const definition = {
    definitionId: 'split-ruling',
    fields: [],
    classes: [
      {classId: 'kept', label: 'Old split kept: the deal closed before November and was already paid.'},
      {classId: 'recalculated', label: 'Recalculated: the deal closed before November and was not yet paid.'},
    ],
    cases: [], recordIds: [], effectiveFrom: '2026-11-01', effectiveTo: null, decidedAt: null, coveredCaseIds: new Set<string>(),
  };
  const revision = (answerClassId: string) => ({
    stageId: 'N09.s1', definitionId: 'split-ruling',
    confusion: [{caseId: 'crane', answerClassId, messageId: 'msg-1'}, {caseId: 'dove', answerClassId, messageId: 'msg-2'}],
    example: {caseId: 'crane', receipts: [{sourceId: 'tenant', recordId: 'crane'}]},
  });

  test('the value carries the class label the definition gives, whatever class was answered', () => {
    const kept = revisedExamplesValue(revision('kept'), definition as never)!;
    assert.match(kept, /^Revised examples:/);
    assert.match(kept, /Old split kept: the deal closed before November and was already paid\./, 'the answered class\'s own label');
    assert.doesNotMatch(kept, /keeping a split the ruling does not give/, 'not the fixed sentence the review found');
    const recalculated = revisedExamplesValue(revision('recalculated'), definition as never)!;
    assert.match(recalculated, /Recalculated: the deal closed before November and was not yet paid\./);
    assert.doesNotMatch(recalculated, /Old split kept/, 'a different class reads a different label');
  });

  test('a class the definition does not have leaves the field unestablished', () => {
    assert.equal(revisedExamplesValue(revision('not-a-class'), definition as never), null);
  });
});

describe('review N2: the tenant has exactly one opening-hours record', () => {
  const request = built.scenarios.find((entry) => entry.jobId === 'A01')!.request;
  test('two opening-hours records stop A01\'s stage rather than move its business hours', () => {
    const [hours] = built.businessHours;
    assert.ok(hours, 'the tenant has an opening-hours record');
    const twice = {...built, businessHours: [hours, {...hours, id: 'hours-second'}]};
    const source = createTenantSource(twice);
    const session = new JobSession('review-n2', 'cap', deps(source));
    assert.throws(
      () => runMonitorStage(session, 'A01.s1', configs['A01']!.s1!.monitor!, source, PHASE1_TENANT, request, [], false),
      /2 opening-hours records; exactly one is read/,
    );
  });
});

describe('review N3: the revised post is checked against the whole fact set', () => {
  // A model that supports a sentence only when the evidence is a fact set that holds it and is not
  // the sentence itself: the vacuous self-check the review found would score every sentence true.
  const crossFact: DecisionModel = {
    async probability(proposition, evidence) { return {probability: evidence !== proposition && evidence.includes(proposition) ? 0.99 : 0.05, model: RERANKER_MODEL}; },
    async rank() { return []; },
  };

  test('each sentence is supported by the joined facts, and a sentence the facts do not state is not', async () => {
    const facts = [{text: 'The ruling applies from 1 November.'}, {text: 'Crane is now a worked example.'}];
    assert.deepEqual(await revisedPostSupported(crossFact, facts), [true, true], 'the joined fact set supports each sentence');
    const self = await checkClaim(crossFact, facts[0]!.text, facts[0]!.text);
    assert.notEqual(self.supported, true, 'the old self-check is vacuous: the model will not support a claim on its own word');
    const stray = await checkClaim(crossFact, 'A sentence no fact states.', facts.map((fact) => fact.text).join(' '));
    assert.equal(stray.supported, false, 'a sentence the facts do not state is not supported');
  });

  test('the run stops when the facts do not support the revised post (the guard, exercised)', async () => {
    // The function the run calls: runReviseStage checks the revised post with revisedPostSupported
    // and stops on a false. A model that will not support any claim drives that stop.
    const source = createTenantSource(built);
    const scenario = built.scenarios.find((entry) => entry.jobId === 'N09')!;
    const policy = configs['N09']!.s1!.define!;
    assert.ok('teaching' in policy && policy.teaching?.revise, 'N09 has a revision teaching rule');
    const refusing: DecisionModel = {
      async probability() { return {probability: 0.05, model: RERANKER_MODEL}; },
      async rank(_query, candidates) { return candidates.map((candidate) => ({id: candidate.id, score: candidate.id === 'kept' ? 0.99 : 0.05})).sort((a, b) => b.score - a.score); },
    };
    const session = new JobSession('n3-stop', 'cap', {...deps(source), model: refusing});
    runDefineStage(session, 'N09.s1', policy, source, PHASE1_TENANT, scenario.request, scenario.material);
    await assert.rejects(
      () => runTeachingStage(session, 'N09.s2', 'N09.c1', policy, policy.teaching!, source, PHASE1_TENANT, refusing, scenario.request, scenario.material),
      /states a fact the decision model does not support/,
    );
  });
});

describe('review N4: the revision needs one confusion group and one channel', () => {
  const caseOf = (classId: string, answerClassId: string) => ({classId, answer: {classId: answerClassId}});

  test('exactly one class reaching alike is the confusion; two classes stop the stage', () => {
    const one = confusionGroup([caseOf('a', 'x'), caseOf('b', 'x'), caseOf('c', 'y')], 2);
    assert.deepEqual(one.map((entry) => entry.classId), ['a', 'b']);
    assert.throws(() => confusionGroup([caseOf('a', 'x'), caseOf('b', 'x'), caseOf('c', 'y'), caseOf('d', 'y')], 2), /no rule names which confusion to revise/);
    assert.throws(() => confusionGroup([caseOf('a', 'x'), caseOf('b', 'y')], 2), /were not answered the same wrong way/);
  });

  test('every question names the same channel, or the stage stops', () => {
    assert.equal(singleChannel([{channel: 'sales-reps'}, {channel: 'sales-reps'}]), 'sales-reps');
    assert.throws(() => singleChannel([{channel: 'sales-reps'}, {channel: 'gk-questions'}]), /are in 2 channels/);
  });
});
