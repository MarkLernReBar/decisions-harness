// Phase 4: definitions, monitor checks and communications are held to rules code can rerun (ADR
// 0013). A definition classifies its cases as it states; a colleague classifies an unseen case
// as the definition does; a check fires within every replayed failure and nowhere else; every
// claim a draft makes cites a fact, its numbers come from those facts, and nothing is sent.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream, classifyRun, type RuleId} from '../src/contracts/boundary.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {CoreOp} from '../src/contracts/stream.ts';
import {
  a08Ids, a08Observations, a08Stream, ADJUSTED_FIRED, CURRENT_FIRED, e06Ids, e06Stream, n09Ids, n09Stream, n13Cases, n13Claims, n13Ids,
  n13Sentences, n13Stream, n13Unseen,
} from './fixtures/define-monitor-communicate-stream.ts';
import {library, producers} from './fixtures/sample-stream.ts';

const {code, decision, extraction, prose, operator} = producers;
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const check = (ops: readonly unknown[]) => checkStream(ops, {library, stageConfigs});
const found = (ops: readonly unknown[]) => check(ops).map((violation) => violation.rule + '@' + violation.index + ': ' + violation.message);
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
const rulesAt = (ops: readonly unknown[], rule: RuleId): number[] => check(ops).filter((violation) => violation.rule === rule).map((violation) => violation.index);
const atEnd = (ops: readonly CoreOp[]) => ops.length - 1;
const contradicted = (ops: readonly CoreOp[], criterionId: string, reason: string) =>
  'contradicted-by-stream@' + atEnd(ops) + ': Criterion ' + criterionId + ' was checked met, but ' + reason + '.';

describe('a definition classifies its cases as it states', () => {
  test('N13 maps the signed definition and checks a colleague, clean against the library and decision-led', () => {
    assert.deepEqual(found(n13Stream()), []);
    assert.equal(classifyRun(n13Stream(), {library, stageConfigs}).run, 'decision-led');
  });

  test('a case given a class its facts do not meet is not a valid classification', () => {
    const ops = edit(n13Stream(), 'cases.classified', (op) => ({...op, cases: op.cases.map((entry) => (entry.caseId === 'tulsa' ? {...entry, classId: 'new-logo'} : entry))}));
    const at = where(ops, 'cases.classified');
    assert.deepEqual(found(ops).filter((line) => line.startsWith('contradicted-by-stream@' + at)), [
      'contradicted-by-stream@' + at + ': Definition booking-type does not classify its cases as stated: case tulsa is given class new-logo, but the definition gives it expansion.',
    ]);
    // Without a valid classification, nothing shows the definition's cases.
    assert.ok(found(ops).includes(contradicted(ops, n13Ids.criteria.classified, 'no define stage classified cases')));
  });

  test('a definition that gives a case two classes, or none, does not say what the case is', () => {
    const overlap = edit(n13Stream(), 'definition.set', (op) => ({...op, classes: op.classes.map((rule) => (rule.classId === 'new-logo' ? {...rule, when: {field: 'ownContract', op: 'eq', value: false}} : rule))}));
    assert.match(found(overlap).join('\n'), /case tulsa meets the conditions of expansion and new-logo, so the definition does not say which it is/);
    const noRest = edit(n13Stream(), 'definition.set', (op) => ({...op, classes: op.classes.filter((rule) => rule.classId !== 'controller-review')}));
    assert.match(found(noRest).join('\n'), /case reno meets no class's condition, and no class takes the rest/);
  });

  test('a case states every field the definition reads, each of its type', () => {
    const missing = edit(n13Stream(), 'cases.classified', (op) => ({...op, cases: op.cases.map((entry) => (entry.caseId === 'harbor' ? {...entry, facts: {...entry.facts, seatsAdded: '0'}} : entry))}));
    assert.match(found(missing).join('\n'), /case harbor states seatsAdded as "0", not a number/);
  });

  test('a definition has at most one class for the rest, and its conditions read only its own fields', () => {
    const twoRests = edit(n13Stream(), 'definition.set', (op) => ({...op, classes: op.classes.map((rule) => (rule.classId === 'new-logo' ? {classId: rule.classId, label: rule.label} : rule))}));
    const at = where(twoRests, 'definition.set');
    assert.ok(rulesAt(twoRests, 'invalid-op').includes(at));
    assert.match(found(twoRests).join('\n'), /Definition booking-type has 2 classes without a condition/);
    const undeclared = edit(n13Stream(), 'definition.set', (op) => ({...op, fields: op.fields.filter((field) => field.field !== 'parentContract')}));
    assert.match(found(undeclared).join('\n'), /Class expansion's condition reads field parentContract, which is not declared/);
  });

  test('cases-classified needs a case for every class: a record on either side of each boundary', () => {
    const ops = edit(n13Stream(), 'cases.classified', (op) => ({...op, cases: op.cases.filter((entry) => entry.caseId !== 'reno')}));
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.classified, 'no case of definition booking-type shows class controller-review')]);
  });

  test('a definition set again leaves its earlier classification behind', () => {
    const ops = n13Stream();
    const definition = ops[where(ops, 'definition.set')]!;
    insertAfter(ops, 'cases.classified', [definition]);
    assert.ok(found(ops).includes(contradicted(ops, n13Ids.criteria.classified, 'definition booking-type was set again after its cases were classified')));
  });

  test('a model may read a definition from the material, but not write one; code classifies', () => {
    const generated = edit(n13Stream(), 'definition.set', (op) => ({...op, by: prose}));
    assert.deepEqual(rulesAt(generated, 'generated-judgment'), [where(generated, 'definition.set')]);
    const decided = edit(n13Stream(), 'cases.classified', (op) => ({...op, by: decision}));
    assert.deepEqual(rulesAt(decided, 'wrong-producer'), [where(decided, 'cases.classified')]);
  });

  test('a definition and its cases go in the regions that show them', () => {
    const ops = edit(n13Stream(), 'cases.classified', (op) => ({...op, regionId: n13Ids.regions.definition}));
    assert.match(found(ops).join('\n'), /Region booking-type-definition is a definition region; a classification is settled in a cases region/);
  });
});

describe('a colleague classifies an unseen case as the definition does', () => {
  const answerWith = (ops: CoreOp[], classId: string) => {
    edit(ops, 'fields.recorded', (op) => ({...op, values: [{field: 'class', value: classId, receipts: []}]}), (op) => op.requestId === n13Ids.request);
    return edit(ops, 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId, requestId: n13Ids.request}}))}));
  };

  test('a wrong answer is the teaching check\'s result, and leaves the criterion unmet', () => {
    const ops = answerWith(n13Stream(), 'renewal');
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.teaching, 'the colleague classified case birch as renewal, and the definition gives expansion')]);
  });

  test('a case among the agreed examples is not unseen, by its id, its facts or its records', () => {
    const tulsa = n13Cases().find((entry) => entry.caseId === 'tulsa')!;
    const asked = (unseen: ReturnType<typeof n13Unseen>) => {
      const ops = edit(n13Stream(), 'input.requested', (op) => ({...op, case: unseen}), (op) => op.kind === 'classify');
      edit(ops, 'fields.recorded', (op) => ({...op, subject: unseen.caseId}), (op) => op.requestId === n13Ids.request);
      return edit(ops, 'teaching.checked', (op) => ({...op, cases: [{...unseen, classId: 'expansion', answer: {classId: 'expansion', requestId: n13Ids.request}}]}));
    };
    const same = asked({caseId: tulsa.caseId, label: tulsa.label, facts: tulsa.facts, receipts: tulsa.receipts});
    assert.deepEqual(found(same), [contradicted(same, n13Ids.criteria.teaching, 'case tulsa is one of the agreed examples')]);
    const renamed = asked({caseId: 'tulsa-again', label: tulsa.label, facts: tulsa.facts, receipts: [{sourceId: 'crm', recordId: 'opp-n13-new'}]});
    assert.deepEqual(found(renamed), [contradicted(renamed, n13Ids.criteria.teaching, 'case tulsa-again has the facts of an agreed example')]);
    const reread = asked({...n13Unseen(), receipts: [{sourceId: 'crm', recordId: 'opp-n13-tulsa'}, {sourceId: 'crm', recordId: 'acc-cobalt'}]});
    assert.deepEqual(found(reread), [contradicted(reread, n13Ids.criteria.teaching, 'every record case birch cites is among the agreed examples')]);
    // A case that cites no record is not a case at all: nothing would show it is unseen (review H4).
    const unrecorded = asked({...n13Unseen(), receipts: [{sourceId: 'crm'}]});
    assert.deepEqual(rulesAt(unrecorded, 'invalid-op'), [where(unrecorded, 'input.requested', (op) => op.kind === 'classify'), where(unrecorded, 'teaching.checked')]);
    assert.match(found(unrecorded).join('\n'), /case\.receipts A case cites at least one record\./);
  });

  test('a teaching check states the answer the person gave to the request', () => {
    const ops = edit(n13Stream(), 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId: 'renewal', requestId: n13Ids.request}}))}));
    const at = where(ops, 'teaching.checked');
    assert.ok(found(ops).includes('contradicted-by-stream@' + at + ': The teaching check of definition booking-type does not hold as stated: the person answered request ask-classify with expansion, not renewal.'));
  });

  test('a teaching check answers with the request that asked about this case, on these facts, once it was answered', () => {
    const otherFacts = edit(n13Stream(), 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, facts: {...entry.facts, seatsAdded: 6}}))}));
    const at = where(otherFacts, 'teaching.checked');
    assert.ok(found(otherFacts).includes('contradicted-by-stream@' + at + ': The teaching check of definition booking-type does not hold as stated: case birch\'s answer names request ask-classify, which did not ask a person to classify this case.'));
    const unanswered = n13Stream().filter((op) => !(op.op === 'fields.recorded' && op.requestId === n13Ids.request));
    const teachingAt = where(unanswered, 'teaching.checked');
    const lines = found(unanswered);
    assert.ok(lines.includes('contradicted-by-stream@' + teachingAt + ': The teaching check of definition booking-type does not hold as stated: request ask-classify was not answered.'));
    assert.ok(lines.includes('done-without-criteria@' + atEnd(unanswered) + ': Done although request ask-classify, for criterion N13.c1, was never answered.'));
  });

  test('a classify request is answered by the person, once, with the class of the case it asked about', () => {
    const byCode = edit(n13Stream(), 'fields.recorded', (op) => ({...op, by: code}), (op) => op.requestId === n13Ids.request);
    assert.deepEqual(rulesAt(byCode, 'wrong-producer'), [where(byCode, 'fields.recorded', (op) => op.requestId === n13Ids.request)]);
    const notAClass = edit(n13Stream(), 'fields.recorded', (op) => ({...op, values: [{field: 'class', value: 'upsell', receipts: []}]}), (op) => op.requestId === n13Ids.request);
    assert.match(found(notAClass).join('\n'), /Request ask-classify was answered upsell, which is not a class of definition booking-type/);
    const otherCase = edit(n13Stream(), 'fields.recorded', (op) => ({...op, subject: 'tulsa'}), (op) => op.requestId === n13Ids.request);
    assert.match(found(otherCase).join('\n'), /Request ask-classify asked a person to classify case birch; its answer records the class of that case alone/);
    const twice = n13Stream();
    const answer = twice[where(twice, 'fields.recorded', (op) => op.requestId === n13Ids.request)]!;
    insertAfter(twice, 'fields.recorded', [answer], (op) => op.requestId === n13Ids.request);
    assert.deepEqual(rulesAt(twice, 'duplicate-definition'), [where(twice, 'fields.recorded', (op) => op.requestId === n13Ids.request) + 1]);
  });

  test('a classify request names the case without its class, for a teaching check, on the definition\'s fields', () => {
    const leaked = edit(n13Stream(), 'input.requested', (op) => ({...op, case: {...op.case!, classId: 'expansion'}} as CoreOp), (op) => op.kind === 'classify');
    assert.deepEqual(rulesAt(leaked, 'invalid-op'), [where(n13Stream(), 'input.requested', (op) => op.kind === 'classify')]);
    const wrongCriterion = edit(n13Stream(), 'input.requested', (op) => ({...op, criterionId: n13Ids.criteria.claims}), (op) => op.kind === 'classify');
    assert.match(found(wrongCriterion).join('\n'), /Criterion N13.claims-receipted is a claims-receipted check, not one a classified case meets/);
    const unread = edit(n13Stream(), 'input.requested', (op) => ({...op, case: {...op.case!, facts: {...op.case!.facts, region: 'west'}}}), (op) => op.kind === 'classify');
    assert.match(found(unread).join('\n'), /Request ask-classify asks about case birch, which states region, which is not declared/);
  });

  test('a classify request names the definition and the case, and no other request does', () => {
    const caseless = edit(n13Stream(), 'input.requested', (op) => {
      const {case: _case, ...rest} = op;
      return rest as CoreOp;
    }, (op) => op.kind === 'classify');
    assert.ok(rulesAt(caseless, 'invalid-op').includes(where(n13Stream(), 'input.requested', (op) => op.kind === 'classify')));
    const attest = edit(e06Stream(), 'input.requested', (op) => ({...op, definitionId: 'booking-type'}), (op) => op.kind === 'attest');
    assert.deepEqual(rulesAt(attest, 'invalid-op'), [where(attest, 'input.requested', (op) => op.kind === 'attest')]);
  });

  test('done waits for the person\'s answer', () => {
    const ops = n13Stream().filter((op) => !(op.op === 'fields.recorded' && op.requestId === n13Ids.request) && op.op !== 'teaching.checked');
    assert.ok(found(ops).includes('done-without-criteria@' + atEnd(ops) + ': Done although request ask-classify, for criterion N13.c1, was never answered.'));
  });

  test('N09 reads the answers later cases received, revises its examples and checks again, clean and decision-led', () => {
    assert.deepEqual(found(n09Stream()), []);
    assert.equal(classifyRun(n09Stream(), {library, stageConfigs}).run, 'decision-led');
  });

  test('an answer read from the records names who gave it and cites where', () => {
    const ops = edit(n09Stream(), 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId: entry.answer.classId, answeredBy: 'Lena Park', receipts: []}}))}));
    assert.deepEqual(rulesAt(ops, 'invalid-op'), [where(ops, 'teaching.checked')]);
  });

  test('teaching-check is not met without a teaching check, or once the definition changed after it', () => {
    const none = n09Stream().filter((op) => op.op !== 'teaching.checked');
    assert.ok(found(none).includes(contradicted(none, n09Ids.criteria.teaching, 'no communicate stage checked a colleague on an unseen case')));
    const changed = n09Stream();
    const last = changed.findLast((op) => op.op === 'teaching.checked');
    insertAfter(changed, 'teaching.checked', [changed[where(changed, 'definition.set')]!], (op) => op === last);
    assert.ok(found(changed).includes(contradicted(changed, n09Ids.criteria.teaching, 'definition split-ruling was set again after its teaching check')));
  });
});

describe('a check fires on the replayed failure and stays quiet on expected variation', () => {
  const adjusted = (op: OpNamed<'check.replayed'>) => op.regionId === a08Ids.regions.adjustedHistory;

  test('A08 replays the alert as it is and as adjusted, clean and decision-led', () => {
    assert.deepEqual(found(a08Stream()), []);
    assert.equal(classifyRun(a08Stream(), {library, stageConfigs}).run, 'decision-led');
  });

  test('a replay states where the check fires as code recomputes it', () => {
    const fired = [...ADJUSTED_FIRED];
    fired[25] = true;
    const ops = edit(a08Stream(), 'check.replayed', (op) => ({...op, observations: a08Observations(fired)}), adjusted);
    const at = where(ops, 'check.replayed', adjusted);
    assert.ok(found(ops).includes('contradicted-by-stream@' + at + ': The replay of check lead-feed says it fires at 2026-11-27T09:00, but its condition, held 2 observations in a row, does not fire there.'));
  });

  test('every observation states the check\'s measures', () => {
    const ops = edit(a08Stream(), 'check.replayed', (op) => ({...op, observations: op.observations.map((observation, at) => (at === 2 ? {...observation, values: {rows: 0}} : observation))}), adjusted);
    assert.match(found(ops).join('\n'), /observation 2026-11-26T10:00 does not state businessHours/);
  });

  test('the alert as it is fires on the holiday, so it is not quiet on variation', () => {
    const ops = a08Stream().filter((op, at, all) => at < where(all, 'check.set', (entry) => entry.regionId === a08Ids.regions.adjusted) || (op.op !== 'check.set' && op.op !== 'check.replayed'));
    assert.deepEqual(found(ops), [contradicted(ops, a08Ids.criteria.quiet, 'check lead-feed fires at 2026-11-26T10:00, which is expected variation')]);
  });

  test('a check that waits too long stays quiet through the failure', () => {
    const ops = edit(a08Stream(), 'check.set', (op) => ({...op, persistence: 4}), (op) => op.regionId === a08Ids.regions.adjusted);
    edit(ops, 'check.replayed', (op) => ({...op, observations: a08Observations(ADJUSTED_FIRED.map(() => false))}), adjusted);
    assert.deepEqual(found(ops), [contradicted(ops, a08Ids.criteria.fires, 'check lead-feed stays quiet through the failure at 2026-11-27T09:00 to 2026-11-27T11:00')]);
  });

  test('neither criterion is met by a replay without the case it is about', () => {
    const noFailure = edit(a08Stream(), 'check.replayed', (op) => ({...op, observations: op.observations.map((observation) => (observation.truth === 'failure' ? {...observation, truth: 'normal' as const, truthReceipts: []} : observation))}), adjusted);
    assert.deepEqual(found(noFailure), [
      contradicted(noFailure, a08Ids.criteria.fires, 'the replay of check lead-feed holds no failure to fire on'),
      contradicted(noFailure, a08Ids.criteria.quiet, 'check lead-feed fires at 2026-11-27T10:00, which is normal'),
    ]);
    // The replay keeps every hour; the records simply call none of them expected variation.
    const noVariation = edit(a08Stream(), 'check.replayed', (op) => ({...op, observations: op.observations.map((observation) => (observation.truth === 'variation' ? {...observation, truth: 'normal' as const, truthReceipts: []} : observation))}), adjusted);
    assert.deepEqual(found(noVariation), [contradicted(noVariation, a08Ids.criteria.quiet, 'the replay of check lead-feed holds no expected variation to stay quiet on')]);
  });

  test('a check reads only its own measures', () => {
    const adjustedCheck = (op: OpNamed<'check.set'>) => op.regionId === a08Ids.regions.adjusted;
    const ops = edit(a08Stream(), 'check.set', (op) => ({...op, fires: {field: 'leads', op: 'eq', value: 0}}), adjustedCheck);
    assert.deepEqual(rulesAt(ops, 'invalid-op'), [where(ops, 'check.set', adjustedCheck)]);
    assert.match(found(ops).join('\n'), /Check lead-feed's condition reads field leads, which is not declared/);
  });

  test('a check set again must be replayed again', () => {
    const ops = a08Stream();
    insertAfter(ops, 'check.replayed', [ops[where(ops, 'check.set', (op) => op.regionId === a08Ids.regions.adjusted)]!], adjusted);
    assert.deepEqual(found(ops), [
      contradicted(ops, a08Ids.criteria.fires, 'check lead-feed as last set was not replayed'),
      contradicted(ops, a08Ids.criteria.quiet, 'check lead-feed as last set was not replayed'),
    ]);
  });

  test('a failure or a variation cites the record that says so', () => {
    const ops = edit(a08Stream(), 'check.replayed', (op) => ({...op, observations: op.observations.map((observation) => ({...observation, truthReceipts: []}))}), adjusted);
    assert.deepEqual(rulesAt(ops, 'invalid-op'), [where(ops, 'check.replayed', adjusted)]);
  });

  test('code replays a check; a model writes neither the check nor its replay', () => {
    const generated = edit(a08Stream(), 'check.replayed', (op) => ({...op, by: prose}), adjusted);
    assert.deepEqual(rulesAt(generated, 'generated-judgment'), [where(generated, 'check.replayed', adjusted)]);
    const decided = edit(a08Stream(), 'check.set', (op) => ({...op, by: decision}), (op) => op.regionId === a08Ids.regions.adjusted);
    assert.deepEqual(rulesAt(decided, 'wrong-producer'), [where(decided, 'check.set', (op) => op.regionId === a08Ids.regions.adjusted)]);
    assert.deepEqual(CURRENT_FIRED.length, ADJUSTED_FIRED.length);
  });
});

describe('every claim carries a receipt, and nothing is sent', () => {
  const versionA = (op: {draftId: string}) => op.draftId === e06Ids.drafts.a;

  test('E06 drafts a message and its variant, clean and decision-led although a model wrote the drafts', () => {
    assert.deepEqual(found(e06Stream()), []);
    const run = classifyRun(e06Stream(), {library, stageConfigs});
    assert.equal(run.run, 'decision-led');
    assert.deepEqual(run.generative, {draft: 2});
  });

  test('a number a draft states must be in a fact it cites', () => {
    const ops = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: op.sentences.map((sentence, at) => (at === 0 ? {...sentence, text: 'Usage at Harbor Freight fell 35% in October.'} : sentence))}), versionA);
    assert.deepEqual(found(ops), [contradicted(ops, e06Ids.criteria.claims, 'sentence 0 of draft version-a states 35, which no fact it cites states')]);
    const asked = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: op.sentences.map((sentence, at) => (at === 1 ? {...sentence, text: 'You asked for a 20-minute usage review before renewal.'} : sentence))}), versionA);
    assert.deepEqual(found(asked), [contradicted(asked, e06Ids.criteria.claims, 'sentence 1 of draft version-a states 20, which no fact it cites states')]);
    const titled = edit(e06Stream(), 'draft.written', (op) => ({...op, title: 'Usage review before your 2027 renewal'}), versionA);
    assert.deepEqual(found(titled), [contradicted(titled, e06Ids.criteria.claims, 'the title of draft version-a states 2027, which no fact the draft cites states')]);
  });

  test('a claim cites a fact and its facts support it', () => {
    const uncited = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: op.sentences.map((sentence, at) => (at === 1 ? {...sentence, cites: []} : sentence))}), versionA);
    assert.deepEqual(found(uncited), [contradicted(uncited, e06Ids.criteria.claims, 'sentence 1 of draft version-a cites no fact')]);
    const unsupported = edit(e06Stream(), 'claims.checked', (op) => ({...op, sentences: op.sentences.map((sentence) => (sentence.index === 1 ? {...sentence, supported: false} : sentence))}), versionA);
    assert.deepEqual(found(unsupported), [contradicted(unsupported, e06Ids.criteria.claims, 'sentence 1 of draft version-a says what the facts it cites do not support')]);
  });

  test('a draft written again needs its claims checked again', () => {
    const ops = e06Stream();
    insertAfter(ops, 'claims.checked', [ops[where(ops, 'draft.written', versionA)]!], versionA);
    assert.deepEqual(found(ops), [contradicted(ops, e06Ids.criteria.claims, 'no decision checked the claims of draft version-a as last written')]);
  });

  test('a claims check covers every sentence of the latest version once, and only a decision makes it', () => {
    const partial = edit(e06Stream(), 'claims.checked', (op) => ({...op, sentences: op.sentences.slice(0, 1)}), versionA);
    const at = where(partial, 'claims.checked', versionA);
    assert.ok(found(partial).includes('contradicted-by-stream@' + at + ': The claims check of draft version-a covers sentences 0; its latest version has 2, each checked once.'), found(partial).join('\n'));
    const byCode = edit(e06Stream(), 'claims.checked', (op) => ({...op, by: code}), versionA);
    assert.deepEqual(rulesAt(byCode, 'wrong-producer'), [where(byCode, 'claims.checked', versionA)]);
    const unpaired = edit(e06Stream(), 'claims.checked', (op) => ({...op, sentences: op.sentences.map((sentence) => ({index: sentence.index}))} as unknown as CoreOp), versionA);
    assert.deepEqual(rulesAt(unpaired, 'invalid-op'), [where(unpaired, 'claims.checked', versionA)]);
  });

  test('a draft cites settled facts and varies a written draft; a fact is settled once, never by a model', () => {
    const unknown = edit(e06Stream(), 'draft.written', (op) => ({...op, sentences: [...op.sentences, {text: 'Renewal is in March.', cites: ['renewal-date']}]}), versionA);
    assert.match(found(unknown).join('\n'), /unknown-reference@\d+: Draft version-a cites renewal-date, which no facts.settled settled/);
    const orphan = edit(e06Stream(), 'draft.written', (op) => ({...op, variantOf: 'version-z'}), (op) => op.draftId === e06Ids.drafts.b);
    assert.match(found(orphan).join('\n'), /Draft version-b is a variant of draft version-z, which was not written/);
    const itself = edit(e06Stream(), 'draft.written', (op) => ({...op, variantOf: op.draftId}), (op) => op.draftId === e06Ids.drafts.b);
    assert.deepEqual(rulesAt(itself, 'invalid-op'), [where(itself, 'draft.written', (op) => op.draftId === e06Ids.drafts.b)]);
    const generated = edit(e06Stream(), 'facts.settled', (op) => ({...op, by: prose}));
    assert.deepEqual(rulesAt(generated, 'generated-judgment'), [where(generated, 'facts.settled')]);
    const twice = e06Stream();
    insertAfter(twice, 'facts.settled', [twice[where(twice, 'facts.settled')]!]);
    assert.deepEqual(rulesAt(twice, 'duplicate-definition'), [where(twice, 'facts.settled') + 1]);
    const extracted = edit(e06Stream(), 'facts.settled', (op) => ({...op, by: extraction}));
    assert.deepEqual(found(extracted), []);
  });

  test('a communicate stage that asks to publish has not left everything unsent', () => {
    const gate: CoreOp = {
      op: 'gate.requested', gateId: 'post-message', stageId: e06Ids.stages.clear,
      action: {actionId: 'publish-step', kind: 'publish', destination: 'Outreach sequence 12', summary: 'Publish version A as step 1', digest: 'sha256:' + 'a'.repeat(64)},
      preview: {writes: [{recordId: 'step-1', object: 'sequence-step', field: 'body', before: null, after: 'Usage at Harbor Freight fell 30% in October.'}]},
      replay: {agrees: true, replayed: 1, differences: []},
      wayBack: 'Remove step 1 from the sequence.',
      by: code,
    };
    const ops = insertAfter(e06Stream(), 'handoff.prepared', [gate]);
    assert.deepEqual(found(ops), [contradicted(ops, e06Ids.criteria.sent, 'stage E06.s2 asked at gate post-message to publish')]);
  });

  test('a publish anywhere in the job means something was sent', () => {
    const digest = 'sha256:' + 'b'.repeat(64);
    const published: CoreOp[] = [
      {
        op: 'gate.requested', gateId: 'publish-definition', stageId: n13Ids.stages.define,
        action: {actionId: 'publish-wiki', kind: 'publish', destination: 'Sales wiki: booking types', summary: 'Publish the booking-type definition', digest},
        preview: {writes: [{recordId: 'wiki-booking-types', object: 'page', field: 'body', before: null, after: 'Booking types, as signed.'}]},
        replay: {agrees: true, replayed: 1, differences: []},
        wayBack: 'Restore the page from its history.',
        by: code,
      },
      {op: 'gate.answered', gateId: 'publish-definition', answer: 'approved', digest, by: operator},
      {op: 'write.applied', gateId: 'publish-definition', digest, applied: 1, by: code},
    ];
    const ops = insertAfter(n13Stream(), 'cases.classified', published);
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.sent, 'gate publish-definition published')]);
  });

  test('nothing-sent and claims-receipted are not met by a stage that prepared nothing', () => {
    const ops = e06Stream().filter((op) => !['facts.settled', 'draft.written', 'claims.checked', 'handoff.prepared'].includes(op.op));
    const lines = found(ops);
    assert.ok(lines.includes(contradicted(ops, e06Ids.criteria.claims, 'no communicate stage settled facts or wrote a draft')));
    assert.ok(lines.includes(contradicted(ops, e06Ids.criteria.sent, 'no communicate stage settled facts or wrote a draft')));
  });

  test('a draft and its facts go in the regions that show them', () => {
    const ops = edit(e06Stream(), 'draft.written', (op) => ({...op, regionId: e06Ids.regions.brief}), versionA);
    assert.match(found(ops).join('\n'), /Region angle-facts is a brief region; a draft is settled in a draft region/);
  });

  test('the N13 note holds its numbers to its facts: a date restated another way still reads the same numbers', () => {
    const ops = edit(n13Stream(), 'draft.written', (op) => ({...op, sentences: n13Sentences().map((sentence, at) => (at === 2 ? {...sentence, text: 'Dunmore Plant Reno moved parents on 14 November 2026, so the controller decides it.'} : sentence))}));
    assert.deepEqual(found(ops), []);
    assert.equal(n13Claims().length, n13Sentences().length);
  });
});
