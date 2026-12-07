// The independent review of the Phase 4 contract (ADR 0013), finding by finding: each test is a
// stream or a reading the review showed the contract got wrong, and what the contract does now.
// Every test here except the two pins of stated rules (M6, L1) failed on the contract the review
// read; the pins hold rules the ADR now states, so a change to either is deliberate.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream, numberTokens} from '../src/contracts/boundary.ts';
import {libraryProgram} from '../src/contracts/library.ts';
import {holds} from '../src/contracts/predicate.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {CoreOp, Receipt} from '../src/contracts/stream.ts';
import {apply, initialJobState} from '../src/stream/store.ts';
import {
  a08Ids, a08Stream, e06Ids, e06Stream, n09Ids, n09Stream, n13Cases, n13Ids, n13Stream, n13Unseen,
} from './fixtures/define-monitor-communicate-stream.ts';
import {library, producers} from './fixtures/sample-stream.ts';

const {code, decision, operator} = producers;
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const found = (ops: readonly unknown[]) => checkStream(ops, {library, stageConfigs}).map((violation) => violation.rule + '@' + violation.index + ': ' + violation.message);
type OpNamed<N extends CoreOp['op']> = Extract<CoreOp, {op: N}>;
const where = <N extends CoreOp['op']>(ops: readonly CoreOp[], name: N, predicate: (op: OpNamed<N>) => boolean = () => true): number => {
  const index = ops.findIndex((op) => op.op === name && predicate(op as OpNamed<N>));
  assert.ok(index >= 0, 'the stream has the operation this test changes');
  return index;
};
const edit = <N extends CoreOp['op']>(ops: CoreOp[], name: N, change: (op: OpNamed<N>) => CoreOp, predicate?: (op: OpNamed<N>) => boolean): CoreOp[] => {
  const index = where(ops, name, predicate);
  ops[index] = change(ops[index] as OpNamed<N>);
  return ops;
};
const insertAfter = <N extends CoreOp['op']>(ops: CoreOp[], name: N, added: CoreOp[], predicate?: (op: OpNamed<N>) => boolean): CoreOp[] => {
  ops.splice(where(ops, name, predicate) + 1, 0, ...added);
  return ops;
};
const insertBefore = <N extends CoreOp['op']>(ops: CoreOp[], name: N, added: CoreOp[], predicate?: (op: OpNamed<N>) => boolean): CoreOp[] => {
  ops.splice(where(ops, name, predicate), 0, ...added);
  return ops;
};
const contradicted = (ops: readonly CoreOp[], criterionId: string, reason: string) =>
  'contradicted-by-stream@' + (ops.length - 1) + ': Criterion ' + criterionId + ' was checked met, but ' + reason + '.';
const crm = (recordId: string): Receipt => ({sourceId: 'crm', recordId});
const adjustedReplay = (op: OpNamed<'check.replayed'>) => op.regionId === a08Ids.regions.adjustedHistory;
const adjustedCheck = (op: OpNamed<'check.set'>) => op.regionId === a08Ids.regions.adjusted;

describe('H1, H2: a replay is the series its check reads', () => {
  test('a replay of times is read in the order of its instants, not the order it is listed in', () => {
    const ops = edit(a08Stream(), 'check.replayed', (op) => ({...op, observations: [...op.observations].reverse()}), adjustedReplay);
    assert.ok(found(ops).includes('contradicted-by-stream@' + where(ops, 'check.replayed', adjustedReplay) + ': The replay of check lead-feed is not the series the check reads: observation 1 (2026-11-27T11:00-05:00) is not after the one before it.'), found(ops).join('\n'));
  });

  test('every observation of a replay of times states its instant', () => {
    const ops = edit(a08Stream(), 'check.replayed', (op) => ({...op, observations: op.observations.map(({at: _at, ...observation}) => observation)}), adjustedReplay);
    assert.match(found(ops).join('\n'), /is not the series the check reads: observation 0 states no instant/);
  });

  test('a replay of cases has no order, so its check fires on one case at a time', () => {
    const ops = edit(a08Stream(), 'check.set', (op) => ({...op, series: {kind: 'cases'}}), adjustedCheck);
    assert.match(found(ops).join('\n'), /reads cases, which have no order, so it fires on one case at a time: persistence 1/);
  });

  test('a replay of cases fires on each failing case: two failing cases in a row are two failures', () => {
    // The adjusted check read as cases, one at a time. The outage's 09:00 case is outside business
    // hours in this telling, so the check does not fire on it; the next failing case does not
    // stand in for it.
    const ops = edit(a08Stream(), 'check.set', (op) => ({...op, series: {kind: 'cases'}, persistence: 1}), adjustedCheck);
    edit(ops, 'check.replayed', (op) => ({
      ...op,
      observations: op.observations.map(({at: _at, ...observation}) => {
        const values = observation.key === '2026-11-27T09:00' ? {...observation.values, businessHours: false} : observation.values;
        return {...observation, values, fired: values.rows === 0 && values.businessHours === true};
      }),
    }), adjustedReplay);
    assert.deepEqual(found(ops), [contradicted(ops, a08Ids.criteria.fires, 'check lead-feed stays quiet through the failure at 2026-11-27T09:00')]);
  });

  test('a replay of times cannot leave out the hours its check misfired in', () => {
    // The review's probe: the noisy alert replayed without the holiday and the night.
    const misfired = new Set(['2026-11-26T10:00', '2026-11-26T11:00', '2026-11-27T01:00', '2026-11-27T02:00', '2026-11-27T03:00', '2026-11-27T04:00']);
    const ops = edit(a08Stream(), 'check.set', (op) => ({...op, fires: {field: 'rows', op: 'eq', value: 0}, persistence: 1}), adjustedCheck);
    edit(ops, 'check.replayed', (op) => ({...op, observations: op.observations.filter((observation) => !misfired.has(observation.key)).map((observation) => ({...observation, fired: observation.values.rows === 0}))}), adjustedReplay);
    assert.match(found(ops).join('\n'), /The replay of check lead-feed is not the series the check reads: observation 2 \(2026-11-26T12:00-05:00\) is not 1 hour after the one before it, so the replay leaves observations out/);
  });
});

describe('H3: nothing-sent reads every gate the job applied', () => {
  const applied = (gateId: string, kind: 'connector.apply' | 'schedule.set' | 'record.write'): CoreOp[] => {
    const digest = 'sha256:' + 'c'.repeat(64);
    return [
      {
        op: 'gate.requested', gateId, stageId: n13Ids.stages.define,
        action: {actionId: gateId + '-action', kind, destination: 'Outreach', summary: 'Act on the booking-type note', digest},
        preview: {writes: [{recordId: 'note-1', object: 'note', field: 'body', before: null, after: 'Booking types, as signed.'}]},
        replay: {agrees: true, replayed: 1, differences: []},
        wayBack: 'Remove the note.',
        by: code,
      },
      {op: 'gate.answered', gateId, answer: 'approved', digest, by: operator},
      {op: 'write.applied', gateId, digest, applied: 1, by: code},
    ];
  };

  test('a connector applied, or a send scheduled, outside the communicate stages is something sent', () => {
    const connector = insertAfter(n13Stream(), 'cases.classified', applied('sync-note', 'connector.apply'));
    assert.ok(found(connector).includes(contradicted(connector, n13Ids.criteria.sent, 'gate sync-note applied a connector')), found(connector).join('\n'));
    const scheduled = insertAfter(n13Stream(), 'cases.classified', applied('send-note', 'schedule.set'));
    assert.ok(found(scheduled).includes(contradicted(scheduled, n13Ids.criteria.sent, 'gate send-note scheduled a send')), found(scheduled).join('\n'));
  });

  test('a record written in another stage is not a send', () => {
    const ops = insertAfter(n13Stream(), 'cases.classified', applied('save-note', 'record.write'));
    assert.ok(!found(ops).some((line) => line.includes(n13Ids.criteria.sent)), found(ops).join('\n'));
  });
});

describe('H4: every class and covered situation shows on a record of its own', () => {
  test('a case cites a record', () => {
    const ops = edit(n13Stream(), 'cases.classified', (op) => ({...op, cases: op.cases.map((entry) => (entry.caseId === 'alder' ? {...entry, receipts: [{sourceId: 'crm'}]} : entry))}));
    assert.ok(found(ops).some((line) => line.startsWith('invalid-op@' + where(ops, 'cases.classified')) && line.includes('A case cites at least one record.')), found(ops).join('\n'));
  });

  test('cases that all cite one record show no class on its own', () => {
    const ops = edit(n13Stream(), 'cases.classified', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, receipts: [crm('opp-n13-shared')]}))}));
    assert.ok(found(ops).includes(contradicted(ops, n13Ids.criteria.classified, 'every record the cases of class renewal cite is cited by a case outside it too, so no record of definition booking-type shows class renewal on its own')), found(ops).join('\n'));
  });

  test('a situation the definition must cover needs a case', () => {
    const ops = edit(n13Stream(), 'definition.set', (op) => ({...op, covers: [...(op.covers ?? []), {name: 'a parent moved mid-month', when: {all: [{field: 'accountLevel', op: 'eq', value: 'parent'}, {field: 'transferredMidMonth', op: 'eq', value: true}]}}]}));
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.classified, 'no case of definition booking-type shows situation a parent moved mid-month')]);
  });
});

describe('M1, M2, L3, L4: a teaching check shows a colleague taught by the examples', () => {
  const unseenAs = (ops: CoreOp[], unseen: ReturnType<typeof n13Unseen>) => {
    edit(ops, 'input.requested', (op) => ({...op, case: unseen}), (op) => op.kind === 'classify');
    edit(ops, 'fields.recorded', (op) => ({...op, subject: unseen.caseId}), (op) => op.requestId === n13Ids.request);
    return edit(ops, 'teaching.checked', (op) => ({...op, cases: [{...unseen, classId: 'expansion', answer: {classId: 'expansion', requestId: n13Ids.request}}]}));
  };

  test('M1: an example written in other capitals and spacing is not unseen', () => {
    const tulsa = n13Cases().find((entry) => entry.caseId === 'tulsa')!;
    const ops = unseenAs(n13Stream(), {caseId: 'tulsa-again', label: tulsa.label, facts: {...tulsa.facts, accountLevel: ' Plant '}, receipts: [crm('opp-n13-new')]});
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.teaching, 'case tulsa-again has the facts of an agreed example')]);
  });

  test('M2: an answer read from the records cites the record it was given in', () => {
    const ops = edit(n09Stream(), 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId: entry.answer.classId, answeredBy: 'Lena Park', receipts: [{sourceId: 'slack'}]}}))}));
    assert.ok(found(ops).some((line) => line.startsWith('invalid-op@' + where(ops, 'teaching.checked')) && line.includes('An answer read from the records cites the record it was given in.')), found(ops).join('\n'));
  });

  test('L4: a teaching check needs agreed examples classified before it', () => {
    const ops = n09Stream().filter((op) => op.op !== 'cases.classified');
    assert.ok(found(ops).includes(contradicted(ops, n09Ids.criteria.teaching, 'no agreed examples of definition split-ruling as it stands were classified before its teaching check')), found(ops).join('\n'));
  });

  test('L3: one answer shows one teaching check', () => {
    const ops = n13Stream();
    insertAfter(ops, 'teaching.checked', [ops[where(ops, 'teaching.checked')]!]);
    assert.ok(found(ops).includes('contradicted-by-stream@' + (where(ops, 'teaching.checked') + 1) + ': The teaching check of definition booking-type does not hold as stated: the answer to request ask-classify was already used by an earlier teaching check; one answer shows one check.'), found(ops).join('\n'));
  });

  // A first check the colleague fails, then a second, on another unseen case, they pass.
  const failedThenPassed = (between: CoreOp[]): CoreOp[] => {
    const ops = n13Stream();
    edit(ops, 'fields.recorded', (op) => ({...op, values: [{field: 'class', value: 'renewal', receipts: []}]}), (op) => op.requestId === n13Ids.request);
    edit(ops, 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId: 'renewal', requestId: n13Ids.request}}))}));
    const oak = {caseId: 'oak', label: 'Oak Ridge Foods adds 12 seats', facts: {accountLevel: 'parent', ownContract: true, parentContract: false, seatsAdded: 12, transferredMidMonth: false}, receipts: [crm('opp-n13-oak')]};
    return insertAfter(ops, 'teaching.checked', [
      ...between,
      {op: 'input.requested', requestId: 'ask-classify-2', stageId: n13Ids.stages.teach, criterionId: n13Ids.criteria.teaching, kind: 'classify', prompt: 'Using the worked cases, which booking type is this deal?', definitionId: n13Ids.definition, case: oak, by: code},
      {op: 'fields.recorded', stageId: n13Ids.stages.teach, subject: 'oak', values: [{field: 'class', value: 'expansion', receipts: []}], requestId: 'ask-classify-2', by: operator},
      {op: 'teaching.checked', regionId: n13Ids.regions.teaching, definitionId: n13Ids.definition, cases: [{...oak, classId: 'expansion', answer: {classId: 'expansion', requestId: 'ask-classify-2'}}], by: code},
    ]);
  };
  const failed = 'a teaching check of definition booking-type found that the colleague classified case birch as renewal, and the definition gives expansion, and neither the definition nor its examples were revised before the next';
  const moreCases = (cases: OpNamed<'cases.classified'>['cases']): CoreOp[] => [
    {op: 'region.opened', stageId: n13Ids.stages.teach, region: {regionId: 'more-cases', kind: 'cases', title: 'Another worked case'}, by: code},
    {op: 'cases.classified', regionId: 'more-cases', definitionId: n13Ids.definition, cases, by: code},
  ];

  test('L3: a failed teaching check stands until the definition or its examples are revised', () => {
    const ops = failedThenPassed([]);
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.teaching, failed)]);
  });

  test('L3: classifying the same examples again revises nothing', () => {
    const ops = failedThenPassed(moreCases(n13Cases()));
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.teaching, failed)]);
  });

  test('L3: setting the same definition again revises nothing', () => {
    const ops = n13Stream();
    const definition = ops[where(ops, 'definition.set')]!;
    const again: CoreOp[] = [
      {op: 'region.opened', stageId: n13Ids.stages.teach, region: {regionId: 'definition-again', kind: 'definition', title: 'Booking type, set again'}, by: code},
      {...definition, regionId: 'definition-again'} as CoreOp,
      ...moreCases(n13Cases()),
    ];
    const failedFirst = failedThenPassed(again);
    assert.deepEqual(found(failedFirst), [contradicted(failedFirst, n13Ids.criteria.teaching, failed)]);
  });

  test('L3: a new example revises them, and the next check counts', () => {
    const maple = {caseId: 'maple', label: 'Maple Plant Fresno\'s first contract, under Maple\'s', facts: {accountLevel: 'plant', ownContract: false, parentContract: true, seatsAdded: 8, transferredMidMonth: false}, receipts: [crm('opp-n13-maple'), crm('acc-maple')], classId: 'expansion'};
    const ops = failedThenPassed(moreCases([maple]));
    assert.deepEqual(found(ops), []);
  });
});

describe('M3, M4, M5, M9, L5: a draft says only what its facts state', () => {
  test('M3: a sign and a multiplier are part of the number', () => {
    assert.deepEqual(numberTokens('Usage changed by -30% in October.'), ['-30']);
    assert.deepEqual(numberTokens('-$5,000'), ['-5000']);
    assert.deepEqual(numberTokens('fell 30k, or 30 thousand'), ['30000', '30000']);
    assert.deepEqual(numberTokens('$1.2M, 1.2 million, 3bn'), ['1200000', '1200000', '3000000000']);
    assert.deepEqual(numberTokens('30m of a $30m deal'), ['30', '30000000']);
    assert.deepEqual(numberTokens('COVID-19, pages 10-20'), ['19', '10', '20']);
    assert.deepEqual(numberTokens('48,000 at 12.50 on day 007'), ['48000', '12.5', '7']);
    const signed = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: op.sentences.map((sentence, at) => (at === 0 ? {...sentence, text: 'Usage at Harbor Freight changed by -30% in October.'} : sentence))}), (op) => op.draftId === e06Ids.drafts.a);
    assert.deepEqual(found(signed), [contradicted(signed, e06Ids.criteria.claims, 'sentence 0 of draft version-a states -30, which no fact it cites states')]);
    const scaled = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: op.sentences.map((sentence, at) => (at === 0 ? {...sentence, text: 'Usage at Harbor Freight fell 30k in October.'} : sentence))}), (op) => op.draftId === e06Ids.drafts.a);
    assert.deepEqual(found(scaled), [contradicted(scaled, e06Ids.criteria.claims, 'sentence 0 of draft version-a states 30000, which no fact it cites states')]);
  });

  test('M4: large numbers stay exact', () => {
    assert.deepEqual(numberTokens('12345678901234567890'), ['12345678901234567890']);
    assert.notDeepEqual(numberTokens('12345678901234567890'), numberTokens('12345678901234568000'));
    assert.deepEqual(numberTokens('9007199254740993'), ['9007199254740993']);
  });

  test('M5: a date reads the same written either way', () => {
    assert.deepEqual(numberTokens('14 November 2026'), ['14', '11', '2026']);
    assert.deepEqual(numberTokens('Nov 14'), ['11', '14']);
    assert.deepEqual(numberTokens('2026-11-14'), ['2026', '11', '14']);
    const ops = edit(n13Stream(), 'facts.settled', (op) => ({...op, facts: op.facts.map((fact) => (fact.factId === 'reno-move' ? {...fact, text: 'Dunmore Plant Reno moved to a new parent on 14 November 2026.'} : fact))}));
    assert.deepEqual(found(ops), []);
  });

  test('a sentence\'s numbers come from the facts that sentence cites, not from the draft\'s other facts', () => {
    // 30 is in the usage fact sentence 0 cites; sentence 1 cites only the reply.
    const ops = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: op.sentences.map((sentence, at) => (at === 1 ? {...sentence, text: 'You asked for a usage review 30 days before renewal.'} : sentence))}), (op) => op.draftId === e06Ids.drafts.a);
    assert.deepEqual(found(ops), [contradicted(ops, e06Ids.criteria.claims, 'sentence 1 of draft version-a states 30, which no fact it cites states')]);
  });

  test('M9: a number in the audience is held to the facts the draft cites', () => {
    const ops = edit(e06Stream(), 'draft.written', (op) => ({...op, audience: ['the 12 reps on the renewal desk']}), (op) => op.draftId === e06Ids.drafts.a);
    assert.deepEqual(found(ops), [contradicted(ops, e06Ids.criteria.claims, 'the audience "the 12 reps on the renewal desk" of draft version-a states 12, which no fact the draft cites states')]);
  });

  test('L5: every sentence is a claim, so a sentence that cites nothing is refused whatever it says', () => {
    const ops = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: [...op.sentences, {text: 'Would next week work?', cites: []}]}), (op) => op.draftId === e06Ids.drafts.a);
    edit(ops, 'claims.checked', (op) => ({...op, sentences: [...op.sentences, {index: op.sentences.length, supported: true}]}), (op) => op.draftId === e06Ids.drafts.a);
    assert.deepEqual(found(ops), [contradicted(ops, e06Ids.criteria.claims, 'sentence 2 of draft version-a cites no fact')]);
  });
});

describe('M6, M7: the monitor criteria read every check in the job', () => {
  test('M7: a check set in a stage of another shape must be replayed too', () => {
    // A library amendment adds N13's stages; its define stage sets a second check that is never
    // replayed. Both of A08's criteria read it.
    const n13 = libraryProgram(library.find((entry) => entry.jobId === 'N13')!);
    const ops = insertBefore(a08Stream(), 'job.ended', [
      {op: 'program.amended', amendmentId: 'add-n13', after: a08Ids.stages.adjust, source: 'library', libraryJob: 'N13', stages: n13.stages, criteria: n13.criteria, reason: 'The adjusted alert needs its booking definition.', by: decision},
      {op: 'stage.started', stageId: n13Ids.stages.define, status: 'Setting a second check', by: code},
      {op: 'region.opened', stageId: n13Ids.stages.define, region: {regionId: 'second-check', kind: 'check', title: 'A second alert'}, by: code},
      {
        op: 'check.set', regionId: 'second-check', checkId: 'second-alert', subject: 'Rows loaded each hour',
        measures: [{field: 'rows', label: 'Rows loaded in the hour', type: 'number'}], fires: {field: 'rows', op: 'lt', value: 5}, persistence: 1,
        series: {kind: 'times', every: {count: 1, unit: 'hour'}}, receipts: [{sourceId: 'alert-config', recordId: 'second-alert'}], by: code,
      },
      {op: 'stage.ended', stageId: n13Ids.stages.define, outcome: 'complete', by: code},
    ]);
    const lines = found(ops);
    assert.ok(lines.includes(contradicted(ops, a08Ids.criteria.fires, 'check second-alert as last set was not replayed')), lines.join('\n'));
    assert.ok(lines.includes(contradicted(ops, a08Ids.criteria.quiet, 'check second-alert as last set was not replayed')), lines.join('\n'));
  });

  test('M6 (pins the stated rule): a check that waits longer than a failure lasts does not fire within it', () => {
    // A one-hour outage and a check that needs two empty business hours: the check misses it, and
    // the criterion says so rather than excusing the short failure.
    const ops = edit(a08Stream(), 'check.replayed', (op) => ({
      ...op,
      observations: op.observations.map((observation) => (observation.key === '2026-11-27T10:00' || observation.key === '2026-11-27T11:00'
        ? {...observation, values: {...observation.values, rows: 90}, truth: 'normal' as const, truthReceipts: [], fired: false}
        : observation)),
    }), adjustedReplay);
    assert.deepEqual(found(ops), [contradicted(ops, a08Ids.criteria.fires, 'check lead-feed stays quiet through the failure at 2026-11-27T09:00')]);
  });
});

describe('L1, L2: the evaluator', () => {
  test('L1 (pins the stated rule): not-in, like every comparison, is false on an empty field, and not flips it', () => {
    assert.equal(holds({field: 'region', op: 'not-in', values: ['west']}, {region: null}), false);
    assert.equal(holds({not: {field: 'region', op: 'in', values: ['west']}}, {region: null}), true);
    assert.equal(holds({field: 'region', op: 'ne', value: 'west'}, {region: null}), false);
  });

  test('M1: a condition reads words as the comparison of two cases does', () => {
    assert.equal(holds({field: 'accountLevel', op: 'eq', value: 'plant'}, {accountLevel: ' Plant '}), true);
    assert.equal(holds({field: 'accountLevel', op: 'in', values: ['parent', 'plant']}, {accountLevel: 'PLANT'}), true);
    assert.equal(holds({field: 'accountLevel', op: 'ne', value: 'plant'}, {accountLevel: 'Plant'}), false);
    assert.equal(holds({field: 'accountLevel', op: 'absent'}, {accountLevel: '   '}), true);
  });

  test('L2: only calendar dates are ordered among words', () => {
    assert.equal(holds({field: 'closeDate', op: 'gte', value: '2026-11-01'}, {closeDate: '2026-9-30'}), false);
    assert.equal(holds({field: 'closeDate', op: 'lt', value: '2026-11-01'}, {closeDate: '2026-9-30'}), false);
    assert.equal(holds({field: 'closeDate', op: 'gte', value: '2026-11-01'}, {closeDate: '2026-11-03'}), true);
  });
});

describe('L6: the store holds a person\'s classification to the definition', () => {
  const fold = (ops: readonly CoreOp[]) => ops.reduce(apply, initialJobState);

  test('the canvas folds N13 with the person\'s class, and refuses a class the definition does not have', () => {
    assert.equal(fold(n13Stream()).error, null);
    const ops = edit(n13Stream(), 'fields.recorded', (op) => ({...op, values: [{field: 'class', value: 'upsell', receipts: []}]}), (op) => op.requestId === n13Ids.request);
    assert.equal(fold(ops).error?.message, 'request "ask-classify" was answered upsell, which is not a class of definition "booking-type"');
  });

  test('a classify request names a definition that was set', () => {
    const ops = n13Stream().filter((op) => op.op !== 'definition.set' && op.op !== 'cases.classified');
    assert.equal(fold(ops).error?.message, 'request "ask-classify" asks a person to classify by definition "booking-type", which was never set');
  });
});
