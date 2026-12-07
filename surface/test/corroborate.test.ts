// corroborate: the checker's own reading of one criterion, so the runtime can settle a criterion
// the way the checker reads it and the two cannot disagree (ADR 0013; F20 of the Phase 4 runtime
// review). Each test holds corroborate to what checkStream says of the same criterion when the job
// ends done: the reason after "was checked met, but", or nothing.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream, corroborate} from '../src/contracts/boundary.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {CoreOp} from '../src/contracts/stream.ts';
import {a08Stream, e06Ids, e06Stream, n09Stream, n13Ids, n13Stream} from './fixtures/define-monitor-communicate-stream.ts';
import {library, producers, sampleStream} from './fixtures/sample-stream.ts';

const {code, operator} = producers;
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const options = {library, stageConfigs};

// What checkStream says of each criterion a done ending reports: the reason the records disagree,
// or nothing.
const checkerReasons = (ops: readonly CoreOp[]): Map<string, string> => {
  const reasons = new Map<string, string>();
  for (const violation of checkStream(ops, options)) {
    const said = /^Criterion (\S+) was checked met, but (.*)\.$/s.exec(violation.message);
    if (violation.rule === 'contradicted-by-stream' && said) reasons.set(said[1]!, said[2]!);
  }
  return reasons;
};

const reported = (ops: readonly CoreOp[]): string[] => {
  const ended = ops.at(-1);
  assert.ok(ended && ended.op === 'job.ended' && ended.outcome === 'done', 'the stream ends done');
  return ended.criteria.map((criterion) => criterion.criterionId);
};

// corroborate and checkStream read every criterion the ending reports the same way.
const agree = (ops: readonly CoreOp[]): void => {
  const reasons = checkerReasons(ops);
  for (const id of reported(ops)) assert.equal(corroborate(ops, id, options), reasons.get(id) ?? null, id);
};

const at = (ops: readonly CoreOp[], predicate: (op: CoreOp) => boolean): number => {
  const index = ops.findIndex(predicate);
  assert.ok(index >= 0, 'the stream has the operation this test changes');
  return index;
};

describe('corroborate reads a criterion as the checker does', () => {
  test('on the Phase 4 streams and the Phase 1 sample, every criterion the ending reports', () => {
    for (const ops of [n13Stream(), n09Stream(), a08Stream(), e06Stream(), sampleStream() as CoreOp[]]) {
      agree(ops);
      for (const id of reported(ops)) assert.equal(corroborate(ops, id, options), null, id);
    }
  });

  test('a definition set again after its cases were classified leaves cases-classified unmet', () => {
    const ops = n13Stream();
    const set = ops[at(ops, (op) => op.op === 'definition.set')]!;
    ops.splice(at(ops, (op) => op.op === 'cases.classified') + 1, 0, set);
    agree(ops);
    assert.equal(corroborate(ops, n13Ids.criteria.classified, options), 'definition booking-type was set again after its cases were classified');
  });

  test('a draft written again after its claims were checked leaves claims-receipted unmet', () => {
    const ops = e06Stream();
    const written = ops[at(ops, (op) => op.op === 'draft.written' && op.draftId === e06Ids.drafts.a)]!;
    ops.splice(at(ops, (op) => op.op === 'claims.checked' && op.draftId === e06Ids.drafts.a) + 1, 0, written);
    agree(ops);
    assert.equal(corroborate(ops, e06Ids.criteria.claims, options), 'no decision checked the claims of draft version-a as last written');
  });

  test('a gate asked in a communicate stage, even declined, leaves nothing-sent unmet', () => {
    const ops = e06Stream();
    const digest = 'sha256:' + 'd'.repeat(64);
    ops.splice(at(ops, (op) => op.op === 'draft.written' && op.draftId === e06Ids.drafts.a) + 1, 0,
      {
        op: 'gate.requested', gateId: 'gate-probe', stageId: e06Ids.stages.draft,
        action: {actionId: 'gate-probe-action', kind: 'record.write', destination: 'CRM', summary: 'Save version A as a note', digest},
        preview: {writes: [{recordId: 'note-1', object: 'note', field: 'body', before: null, after: 'Version A.'}]},
        replay: {agrees: true, replayed: 1, differences: []},
        wayBack: 'Remove the note.',
        by: code,
      },
      {op: 'gate.answered', gateId: 'gate-probe', answer: 'declined', digest, by: operator},
    );
    agree(ops);
    assert.equal(corroborate(ops, e06Ids.criteria.sent, options), 'stage E06.s1 asked at gate gate-probe to record.write');
  });

  test('a criterion the job never had is not met', () => {
    assert.equal(corroborate(n13Stream(), 'N13.no-such-criterion', options), 'the job has no criterion N13.no-such-criterion');
  });

  test('a criterion the stream never checked is read as unchecked, not met', () => {
    const ops = n13Stream().filter((op) => !(op.op === 'criterion.checked' && op.criterionId === n13Ids.criteria.classified));
    assert.equal(corroborate(ops, n13Ids.criteria.classified, options), 'the stream never checked it');
  });
});
