import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream, classifyRun, type RuleId, type Violation} from '../src/contracts/boundary.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {CoreOp, type Criterion, type RowOutcome, type Stage} from '../src/contracts/stream.ts';
import {digestOf, ids, library, producers, sampleStream} from './fixtures/sample-stream.ts';

const {code, decision, prose, operator} = producers;
// The library's own stage configs.
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const rules = (ops: readonly unknown[]): RuleId[] => checkStream(ops).map((violation) => violation.rule);
// A figure that recomputes from its construction (ADR 0012): five records read, then counted.
const counted = (label: string) => [
  ...[1, 2, 3, 4, 5].map((n) => ({stepId: 'r' + n, label: 'Record ' + n, op: 'input' as const, inputs: [], value: 1, receipts: [{sourceId: 'crm', recordId: 'rec-' + n}]})),
  {stepId: 'n', label, op: 'count' as const, inputs: ['r1', 'r2', 'r3', 'r4', 'r5'], value: 5, receipts: []},
];
// A figure region in the match stage, and a figure settled in it by the given producer.
const heldFigure = (by: CoreOp['by']): CoreOp[] => [
  {op: 'region.opened', stageId: ids.stages.match, region: {regionId: 'held', kind: 'figure', title: 'Records held'}, by: producers.code},
  {op: 'figure.settled', regionId: 'held', key: 'held', label: 'Records held', value: 5, construction: counted('Withheld rows'), by},
];
type OpNamed<N extends CoreOp['op']> = Extract<CoreOp, {op: N}>;
const indexOf = (ops: CoreOp[], predicate: (op: CoreOp) => boolean): number => {
  const index = ops.findIndex(predicate);
  assert.ok(index >= 0, 'the sample stream has the operation this test changes');
  return index;
};
const find = <N extends CoreOp['op']>(ops: CoreOp[], name: N, predicate: (op: OpNamed<N>) => boolean = () => true): [number, OpNamed<N>] => {
  const index = indexOf(ops, (op) => op.op === name && predicate(op as OpNamed<N>));
  return [index, ops[index] as OpNamed<N>];
};
// Replace one operation, keeping the stream otherwise intact.
const swap = (index: number, change: (op: CoreOp) => CoreOp): CoreOp[] => {
  const ops = sampleStream();
  ops[index] = change(ops[index]!);
  return ops;
};
const at = (violations: Violation[], rule: RuleId): number[] => violations.filter((v) => v.rule === rule).map((v) => v.index);
// Let a stage of the sample program check one more criterion. These tests run without the
// library, so a stage may take a criterion its library job does not have.
const alsoChecks = (ops: CoreOp[], stageId: string, criterionId: string): void => {
  const extend = (stages: readonly Stage[]): Stage[] => stages.map((stage) => (stage.stageId === stageId ? {...stage, checks: [...stage.checks, criterionId]} : stage));
  ops.forEach((op, index) => {
    if (op.op === 'program.set') ops[index] = {...op, program: {...op.program, stages: extend(op.program.stages)}};
    if (op.op === 'program.amended') ops[index] = {...op, stages: extend(op.stages)};
  });
};
// A job framed without the library: the same criteria, drafted, which count once a person
// confirms them. A drafted criterion carries no basis; only the library says where it came from.
const draftedFrame = (ops: CoreOp[]): Criterion[] => {
  const framed = ops[0] as OpNamed<'job.framed'>;
  const {libraryJob: _libraryJob, ...frame} = framed.frame;
  const drafted: Criterion[] = frame.doneWhen.map(({basis: _basis, ...criterion}) => ({...criterion, source: 'drafted'}));
  ops[0] = {...framed, frame: {...frame, doneWhen: drafted}};
  return drafted;
};

describe('a clean job stream', () => {
  test('every operation validates against the stream contract', () => {
    for (const [index, op] of sampleStream().entries()) {
      const parsed = CoreOp.safeParse(op);
      assert.ok(parsed.success, 'operation ' + index + ' (' + op.op + '): ' + (parsed.success ? '' : parsed.error.message));
    }
  });

  test('breaks no rule and is decision-led, with its prose recorded by purpose', () => {
    const ops = sampleStream();
    assert.deepEqual(checkStream(ops), []);
    const run = classifyRun(ops);
    assert.equal(run.run, 'decision-led');
    assert.deepEqual(Object.keys(run.generative), ['explanation']);
    assert.equal(run.generative.explanation, ops.filter((op) => op.by.kind === 'generation').length);
  });
});

describe('the generation boundary', () => {
  const generated = (name: CoreOp['op']) => {
    const ops = sampleStream();
    const index = indexOf(ops, (op) => op.op === name);
    return swap(index, (op) => ({...op, by: prose}) as CoreOp);
  };

  for (const name of ['rows.resolved', 'divergence.marked', 'criterion.checked', 'write.applied', 'gate.requested', 'job.framed', 'program.set', 'program.amended', 'event.placed', 'progress', 'job.ended'] as const) {
    test('a generated ' + name + ' is a violation', () => {
      assert.ok(rules(generated(name)).includes('generated-judgment'));
      assert.equal(classifyRun(generated(name)).run, 'mixed');
    });
  }

  test('a generated figure is a violation', () => {
    const ops = sampleStream();
    ops.splice(5, 0, ...heldFigure(prose));
    assert.deepEqual(rules(ops), ['generated-judgment']);
  });

  test('causes are ranked by a decision model, never by a generative one', () => {
    const ranked = (by: CoreOp['by']): CoreOp[] => {
      const ops = sampleStream();
      const [marked] = find(ops, 'divergence.marked');
      ops.splice(marked + 1, 0, {
        op: 'causes.ranked', regionId: 'timeline', by,
        causes: [{causeId: 'rule-ignores-status', text: 'The enrollment rule never reads customer status', probability: 0.91, receipts: [{sourceId: 'sequencer', recordId: 'rule-webinar-follow-up'}]}],
      });
      return ops;
    };
    assert.deepEqual(checkStream(ranked(decision)), []);
    assert.deepEqual(rules(ranked(prose)), ['generated-judgment']);
  });

  test('prose, and a program proposed for a person to confirm, are allowed', () => {
    const ops = sampleStream();
    const [set, original] = find(ops, 'program.set');
    ops[set] = {...original, program: {...original.program, source: 'proposed'}, by: prose};
    ops.splice(set + 1, 0, {op: 'program.confirmed', subject: original.program.programId, by: operator});
    assert.deepEqual(checkStream(ops), []);
  });
});

describe('who produces each operation', () => {
  test('dispositions come from code or a decision, never from a person typing them into the stream', () => {
    const ops = sampleStream();
    const [index] = find(ops, 'rows.resolved');
    assert.deepEqual(rules(swap(index, (op) => ({...op, by: operator}) as CoreOp)), ['wrong-producer']);
  });

  test('a figure comes from code, and a write from code after a person approves it', () => {
    const figure = sampleStream();
    figure.splice(5, 0, ...heldFigure(decision));
    assert.deepEqual(rules(figure), ['wrong-producer']);
    const [write] = find(sampleStream(), 'write.applied');
    assert.deepEqual(rules(swap(write, (op) => ({...op, by: operator}) as CoreOp)), ['wrong-producer']);
  });

  test('the frame is extracted or built by code', () => {
    assert.deepEqual(rules(swap(0, (op) => ({...op, by: operator}) as CoreOp)), ['wrong-producer']);
  });
});

describe('the frame and the program', () => {
  test('a second frame is a violation', () => {
    const ops = sampleStream();
    ops.splice(3, 0, ops[0]!);
    assert.deepEqual(at(checkStream(ops), 'frame-order'), [3]);
  });

  test('the frame opens the stream', () => {
    const ops = sampleStream();
    const [frame] = ops.splice(0, 1);
    ops.splice(1, 0, frame!);
    assert.ok(at(checkStream(ops), 'frame-order').includes(1));
  });

  test('a program is set once; a re-issued program is a violation even when a person confirmed the first', () => {
    const ops = sampleStream();
    const [set, original] = find(ops, 'program.set');
    ops[set] = {...original, program: {...original.program, source: 'proposed'}, by: prose};
    ops.splice(set + 1, 0, {op: 'program.confirmed', subject: original.program.programId, by: operator});
    ops.splice(set + 2, 0, {...original, program: {...original.program, programId: 'program-again'}});
    assert.deepEqual(rules(ops), ['frame-order']);
  });

  test('a confirmation given before its proposal exists confirms nothing', () => {
    const ops = sampleStream();
    const [set, original] = find(ops, 'program.set');
    ops[set] = {...original, program: {...original.program, source: 'proposed'}, by: prose};
    ops.splice(set, 0, {op: 'program.confirmed', subject: original.program.programId, by: operator});
    const violations = checkStream(ops);
    assert.deepEqual(at(violations, 'unknown-reference'), [set]);
    assert.ok(violations.some((v) => v.rule === 'unconfirmed-proposal' && v.op === 'stage.started'));
  });

  test('an amendment cannot redefine a criterion or a stage the job already has', () => {
    const ops = sampleStream();
    const [amended, original] = find(ops, 'program.amended');
    const framed = ops[0] as OpNamed<'job.framed'>;
    const loosened: Criterion = {...framed.frame.doneWhen[0]!, text: 'Counts roughly reconcile'};
    ops[amended] = {...original, criteria: [...original.criteria, loosened]};
    assert.deepEqual(rules(ops), ['duplicate-definition']);
    const restaged = sampleStream();
    restaged[amended] = {...original, stages: [...original.stages, {stageId: ids.stages.match, shape: 'screen', title: 'Screen again', regions: [], checks: []}]};
    assert.deepEqual(rules(restaged), ['duplicate-definition']);
  });

  test('nothing follows the end of a job', () => {
    const ops = sampleStream();
    const [write] = find(ops, 'write.applied');
    ops.push(ops[write]!);
    assert.deepEqual(at(checkStream(ops), 'frame-order'), [ops.length - 1]);
  });
});

describe('proposals and confirmations', () => {
  const proposedProgram = (confirmedBy: 'operator' | 'code' | null) => {
    const ops = sampleStream();
    const [set, original] = find(ops, 'program.set');
    ops[set] = {...original, program: {...original.program, source: 'proposed'}, by: prose};
    if (confirmedBy) ops.splice(set + 1, 0, {op: 'program.confirmed', subject: original.program.programId, by: confirmedBy === 'operator' ? operator : code});
    return {ops, confirmation: set + 1};
  };

  test('a proposed stage that starts before a person confirms it is a violation', () => {
    assert.ok(rules(proposedProgram(null).ops).includes('unconfirmed-proposal'));
  });

  test('a confirmation by code is refused where it is given, and the stage still waits for a person', () => {
    const {ops, confirmation} = proposedProgram('code');
    const violations = checkStream(ops);
    assert.ok(at(violations, 'unconfirmed-proposal').includes(confirmation), 'the confirmation itself is the violation');
    const [started] = find(ops, 'stage.started');
    assert.ok(at(violations, 'unconfirmed-proposal').includes(started), 'the stage start is a violation too');
  });

  test('a proposed amendment needs its own confirmation', () => {
    const ops = sampleStream();
    const [amended, original] = find(ops, 'program.amended');
    ops[amended] = {...original, source: 'proposed', by: prose};
    assert.ok(rules(ops).includes('unconfirmed-proposal'));
    ops.splice(amended + 1, 0, {op: 'program.confirmed', subject: original.amendmentId, by: operator});
    assert.deepEqual(checkStream(ops), []);
  });

  test('criteria a proposal brings count only after a person confirms it, whatever source they claim', () => {
    const extended = (confirmed: boolean): CoreOp[] => {
      const ops = sampleStream();
      const end = ops.length - 1;
      const ended = ops[end] as OpNamed<'job.ended'>;
      const extra: CoreOp[] = [
        {
          op: 'program.amended', amendmentId: 'amend-extra', after: ids.stages.change, source: 'proposed',
          stages: [{stageId: 'extra', shape: 'screen', title: 'Recheck the reasons', regions: [], checks: ['c-extra']}],
          criteria: [{id: 'c-extra', text: 'Every row has a reason.', shape: 'screen', check: {kind: 'rows-reasoned'}, source: 'library', basis: 'partner'}],
          reason: 'A proposal that brings its own criterion.', by: prose,
        },
        ...(confirmed ? [{op: 'program.confirmed', subject: 'amend-extra', by: operator} as const] : []),
        {op: 'stage.started', stageId: 'extra', status: 'Recheck the reasons', by: code},
        {op: 'criterion.checked', criterionId: 'c-extra', met: true, evidence: [], by: code},
        {op: 'stage.ended', stageId: 'extra', outcome: 'complete', by: code},
      ];
      ops.splice(end, 1, ...extra, {...ended, criteria: [...ended.criteria, {criterionId: 'c-extra', met: true}]});
      return ops;
    };
    assert.deepEqual(rules(extended(false)), ['unconfirmed-proposal', 'unconfirmed-criteria']);
    assert.deepEqual(checkStream(extended(true)), []);
  });

  test('done on a drafted criterion that no person confirmed is a violation', () => {
    const ops = sampleStream();
    const drafted = draftedFrame(ops);
    assert.deepEqual(rules(ops), drafted.map(() => 'unconfirmed-criteria'));
    ops.splice(1, 0, {op: 'criteria.confirmed', criteria: drafted.map((criterion) => criterion.id), by: operator});
    assert.deepEqual(checkStream(ops), []);
  });

  test('only a person confirms drafted criteria', () => {
    const ops = sampleStream();
    const drafted = draftedFrame(ops);
    ops.splice(1, 0, {op: 'criteria.confirmed', criteria: drafted.map((criterion) => criterion.id), by: code});
    assert.deepEqual(rules(ops), ['unconfirmed-criteria', ...drafted.map(() => 'unconfirmed-criteria' as const)]);
  });
});

describe('criteria and the end of a job', () => {
  test('done although a criterion was last checked unmet is a violation', () => {
    const ops = sampleStream();
    const [check, original] = find(ops, 'criterion.checked', (op) => op.criterionId === ids.criteria.readback);
    ops[check] = {...original, met: false};
    assert.ok(rules(ops).includes('done-without-criteria'));
  });

  test('done although a criterion was never checked is a violation', () => {
    const ops = sampleStream().filter((op) => !(op.op === 'criterion.checked' && op.criterionId === ids.criteria.cause));
    assert.ok(rules(ops).includes('done-without-criteria'));
  });

  test('done must report every criterion the job has', () => {
    const ops = sampleStream();
    const end = ops.length - 1;
    const ended = ops[end] as OpNamed<'job.ended'>;
    ops[end] = {...ended, criteria: ended.criteria.filter((result) => result.criterionId !== ids.criteria.cause)};
    assert.deepEqual(rules(ops), ['done-without-criteria']);
  });

  test('the contract refuses a done ending with an unmet or missing criterion, and a stop without a reason', () => {
    assert.equal(CoreOp.safeParse({op: 'job.ended', outcome: 'done', criteria: [{criterionId: 'c-1', met: false}], by: code}).success, false);
    assert.equal(CoreOp.safeParse({op: 'job.ended', outcome: 'done', criteria: [], by: code}).success, false);
    assert.equal(CoreOp.safeParse({op: 'job.ended', outcome: 'stopped', criteria: [], by: operator}).success, false);
    assert.equal(CoreOp.safeParse({op: 'job.ended', outcome: 'stopped', criteria: [], reason: 'Stopped before the change.', by: operator}).success, true);
  });

  // A statement about a person, attested by the name-the-list stage. The request is asked by code;
  // the answer comes from the operator and names the request it answers.
  const attested = (by: CoreOp['by'], answers: string | undefined, asked: boolean): CoreOp[] => {
    const ops = sampleStream();
    const framed = ops[0] as OpNamed<'job.framed'>;
    ops[0] = {...framed, frame: {...framed.frame, doneWhen: [...framed.frame.doneWhen, {
      id: 'c-explain', text: 'The rep can explain the incident to the buyer.', shape: 'screen',
      check: {kind: 'operator-attests', statement: 'The rep can explain the incident to the buyer.'}, source: 'library', basis: 'partner',
    }]}};
    alsoChecks(ops, ids.stages.name, 'c-explain');
    const end = ops.length - 1;
    const ended = ops[end] as OpNamed<'job.ended'>;
    ops[end] = {...ended, criteria: [...ended.criteria, {criterionId: 'c-explain', met: true}]};
    ops.splice(end, 0,
      ...(asked ? [{op: 'input.requested', requestId: 'ask-explain', stageId: ids.stages.name, criterionId: 'c-explain', kind: 'attest', prompt: 'Can the rep explain the incident to the buyer?', by: code} as const] : []),
      {op: 'criterion.checked', criterionId: 'c-explain', met: true, evidence: [], ...(answers === undefined ? {} : {requestId: answers}), by});
    return ops;
  };

  // Done is flagged twice: the criterion is not corroborated, and the request asked of the
  // person was never answered by them.
  test('a statement only a person can confirm is not met by code', () => {
    assert.deepEqual(rules(attested(code, 'ask-explain', true)), ['criterion-checker', 'done-without-criteria', 'done-without-criteria']);
    assert.deepEqual(checkStream(attested(operator, 'ask-explain', true)), []);
  });

  // Regression (contract review N3): an attestation counted without anyone having been asked.
  test('a person attests by answering the request that asked them, once', () => {
    assert.deepEqual(rules(attested(operator, undefined, true)), ['unknown-reference', 'done-without-criteria', 'done-without-criteria']);
    assert.deepEqual(rules(attested(operator, 'ask-explain', false)), ['unknown-reference', 'done-without-criteria']);
    const twice = attested(operator, 'ask-explain', true);
    const [answeredAt, answer] = find(twice, 'criterion.checked', (op) => op.criterionId === 'c-explain');
    twice.splice(answeredAt + 1, 0, answer);
    assert.deepEqual(rules(twice), ['duplicate-definition']);
    const elsewhere = attested(operator, 'ask-explain', true);
    const [requestAt, request] = find(elsewhere, 'input.requested', (op) => op.requestId === 'ask-explain');
    elsewhere[requestAt] = {...request, criterionId: ids.criteria.senderHas};
    assert.deepEqual(rules(elsewhere), ['unknown-reference', 'done-without-criteria', 'done-without-criteria']);
  });

  test('a check of a criterion the job never had is a violation', () => {
    const ops = sampleStream();
    ops.splice(4, 0, {op: 'criterion.checked', criterionId: 'c-unknown', met: true, evidence: [], by: code});
    assert.deepEqual(rules(ops), ['unknown-reference']);
  });
});

describe('done agrees with what the stream recorded', () => {
  // The planted readback and replay are consistent with themselves: their values show the
  // difference they report (a claim its own values contradict is tested under ADR 0011).
  test('a readback that did not match cannot meet readback-matches', () => {
    const ops = sampleStream();
    const [index, readback] = find(ops, 'readback.checked');
    ops[index] = {
      ...readback, matches: false, differences: [{recordId: 'enr-2', object: 'enrollment', field: 'status', expected: 'removed', actual: 'active'}],
      read: readback.read!.map((value) => (value.recordId === 'enr-2' ? {...value, value: 'active'} : value)),
    };
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
  });

  test('a replay that disagreed with the preview cannot meet preview-replay-agree', () => {
    const ops = sampleStream();
    const [index, gate] = find(ops, 'gate.requested');
    ops[index] = {
      ...gate,
      replay: {
        ...gate.replay, agrees: false,
        read: gate.replay.read!.map((value) => (value.recordId === 'enr-2' ? {...value, value: 'active'} : value)),
      },
    };
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
  });

  test('a ledger whose tally does not reach its total cannot meet counts-reconcile', () => {
    const ops = sampleStream();
    const resolved = ops.map((op, index) => [op, index] as const).filter(([op]) => op.op === 'rows.resolved');
    const [last, index] = resolved.at(-1)!;
    const rows = last as OpNamed<'rows.resolved'>;
    ops[index] = {...rows, tally: rows.tally!.map((entry, position) => (position === 0 ? {...entry, count: entry.count - 1} : entry))};
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
  });

  test('a cause that never cites the divergence cannot meet cause-cited', () => {
    // The cause keeps the rule it names but drops the enrollment the divergence event rests on.
    const ops = sampleStream().map((op) => (op.op === 'causes.ranked'
      ? {...op, causes: op.causes.map((cause) => ({...cause, receipts: cause.receipts.filter((receipt) => receipt.recordId !== 'enrollment-log')}))}
      : op));
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
    const unmarked = sampleStream().filter((op) => op.op !== 'divergence.marked');
    assert.deepEqual(rules(unmarked), ['contradicted-by-stream']);
  });
});

describe('gates bound to the exact action', () => {
  test('a write before approval is a violation', () => {
    const ops = sampleStream();
    const [answered] = find(ops, 'gate.answered');
    const [answer] = ops.splice(answered, 1);
    const [applied] = find(ops, 'write.applied');
    ops.splice(applied + 1, 0, answer!);
    assert.deepEqual(rules(ops), ['unbound-write', 'contradicted-by-stream']);
  });

  test('a declined gate allows no write', () => {
    const ops = sampleStream();
    const [answered, answer] = find(ops, 'gate.answered');
    ops[answered] = {...answer, answer: 'declined'};
    assert.deepEqual(rules(ops), ['unbound-write', 'contradicted-by-stream']);
  });

  test('a declined gate cannot be answered again into an approval', () => {
    const ops = sampleStream();
    const [answered, answer] = find(ops, 'gate.answered');
    ops.splice(answered, 0, {...answer, answer: 'declined'});
    assert.deepEqual(at(checkStream(ops), 'gate-answered-twice'), [answered + 1]);
    assert.deepEqual(rules(ops), ['gate-answered-twice', 'unbound-write', 'contradicted-by-stream']);
  });

  test('one approval allows one write', () => {
    const ops = sampleStream();
    const [applied, write] = find(ops, 'write.applied');
    ops.splice(applied + 1, 0, write);
    assert.deepEqual(at(checkStream(ops), 'unbound-write'), [applied + 1]);
  });

  test('an approval of a different action allows no write', () => {
    const ops = sampleStream();
    const [answered, answer] = find(ops, 'gate.answered');
    ops[answered] = {...answer, digest: digestOf({writes: []})};
    assert.deepEqual(rules(ops), ['unbound-write', 'unbound-write', 'contradicted-by-stream']);
  });

  test('only a person answers a gate', () => {
    const ops = sampleStream();
    const [answered] = find(ops, 'gate.answered');
    ops[answered] = {...ops[answered]!, by: code} as CoreOp;
    assert.deepEqual(rules(ops), ['gate-answer-producer', 'unbound-write', 'contradicted-by-stream']);
  });

  test('an answer to a gate that was never requested is a violation', () => {
    const ops = sampleStream();
    const [answered, answer] = find(ops, 'gate.answered');
    ops.splice(answered, 0, {...answer, gateId: 'gate-unknown'});
    assert.deepEqual(rules(ops), ['unknown-reference']);
  });
});

describe('references', () => {
  test('a stage, region, event or criterion the stream never defined is a violation', () => {
    const [started] = find(sampleStream(), 'stage.started');
    assert.deepEqual(rules(swap(started, (op) => ({...op, stageId: 'nowhere'}) as CoreOp)).slice(0, 1), ['unknown-reference']);

    const [opened] = find(sampleStream(), 'region.opened');
    assert.ok(rules(swap(opened, (op) => ({...op, stageId: 'nowhere'}) as CoreOp)).includes('unknown-reference'));

    const [progress] = find(sampleStream(), 'progress');
    assert.deepEqual(rules(swap(progress, (op) => ({...op, regionId: 'nowhere'}) as CoreOp)), ['unknown-reference']);

    const [marked] = find(sampleStream(), 'divergence.marked');
    assert.ok(rules(swap(marked, (op) => ({...op, eventId: 'ev-99'}) as CoreOp)).includes('unknown-reference'));

    const [amended] = find(sampleStream(), 'program.amended');
    assert.deepEqual(rules(swap(amended, (op) => ({...op, after: 'nowhere'}) as CoreOp)), ['unknown-reference']);

    const [set] = find(sampleStream(), 'program.set');
    const unchecked = swap(set, (op) => {
      const program = (op as OpNamed<'program.set'>).program;
      return {...op, program: {...program, stages: program.stages.map((stage, position) => (position === 0 ? {...stage, checks: [...stage.checks, 'c-nowhere']} : stage))}} as CoreOp;
    });
    assert.deepEqual(rules(unchecked), ['unknown-reference']);
  });

  test('a region opened twice is a violation', () => {
    const ops = sampleStream();
    const [opened] = find(ops, 'region.opened');
    ops.splice(opened + 1, 0, ops[opened]!);
    assert.deepEqual(rules(ops), ['duplicate-definition']);
  });
});

describe('input that is not an operation', () => {
  test('is reported, not thrown', () => {
    const violations = checkStream([null, 42, {op: 'nope', by: code}, {op: 'status', text: 'x'}]);
    assert.deepEqual(violations.map((v) => [v.rule, v.index]), [['invalid-op', 0], ['invalid-op', 1], ['invalid-op', 2], ['invalid-op', 3]]);
  });

  test('an operation outside its own bounds is invalid', () => {
    const ops: unknown[] = sampleStream();
    const progress = ops.findIndex((op) => (op as CoreOp).op === 'progress');
    ops[progress] = {...(ops[progress] as object), done: 25};
    assert.deepEqual(rules(ops), ['invalid-op']);
  });
});

describe('criteria said to come from the library', () => {
  const withLibrary = (ops: readonly unknown[]): RuleId[] => checkStream(ops, {library}).map((violation) => violation.rule);

  test('the sample stream carries T02 and T06 exactly as the library states them', () => {
    assert.deepEqual(checkStream(sampleStream(), {library}), []);
  });

  test('a library criterion restated more loosely is a violation', () => {
    const ops = sampleStream();
    const framed = ops[0] as OpNamed<'job.framed'>;
    const [first, ...rest] = framed.frame.doneWhen;
    ops[0] = {...framed, frame: {...framed.frame, doneWhen: [{...first!, text: 'Counts roughly reconcile'}, ...rest]}};
    assert.deepEqual(withLibrary(ops), ['criteria-not-from-library']);
    assert.deepEqual(rules(ops), [], 'without the library the restatement cannot be seen');
  });

  test('a library criterion left out of the frame is a violation', () => {
    const ops = sampleStream();
    const framed = ops[0] as OpNamed<'job.framed'>;
    ops[0] = {...framed, frame: {...framed.frame, doneWhen: framed.frame.doneWhen.filter((criterion) => criterion.id !== ids.criteria.sender)}};
    assert.ok(withLibrary(ops).includes('criteria-not-from-library'));
  });

  test('a library stage with other checks, or an amendment without one of its stages, is a violation', () => {
    const ops = sampleStream();
    const [set, program] = find(ops, 'program.set');
    ops[set] = {...program, program: {...program.program, stages: program.program.stages.map((stage) => ({...stage, checks: stage.checks.filter((id) => id !== ids.criteria.reasons)}))}};
    assert.ok(withLibrary(ops).includes('criteria-not-from-library'));
    const amendedOps = sampleStream();
    const [amended, amendment] = find(amendedOps, 'program.amended');
    amendedOps[amended] = {...amendment, stages: amendment.stages.filter((stage) => stage.stageId !== ids.stages.fixCheck)};
    assert.ok(withLibrary(amendedOps).includes('criteria-not-from-library'));
  });

  test('a job the library does not have, or a program from another job than the frame, is a violation', () => {
    const ops = sampleStream();
    const [amended, amendment] = find(ops, 'program.amended');
    ops[amended] = {...amendment, libraryJob: 'T99'};
    assert.ok(withLibrary(ops).includes('criteria-not-from-library'));
    const [set, program] = find(sampleStream(), 'program.set');
    assert.ok(rules(swap(set, () => ({...program, program: {...program.program, libraryJob: 'T03'}}))).includes('criteria-not-from-library'));
  });

  test('library criteria in a frame that names no library job are a violation, with or without the library', () => {
    const ops = sampleStream();
    const framed = ops[0] as OpNamed<'job.framed'>;
    const {libraryJob: _, ...frame} = framed.frame;
    ops[0] = {...framed, frame};
    assert.ok(rules(ops).includes('criteria-not-from-library'));
  });
});

describe('hand-offs, recorded fields and requests to the operator', () => {
  // A fields-recorded criterion on the investigation, as T01 states it: the owner comes from the
  // records, the fix date only from a person.
  const withOwnerAndDate = (date: string | null): CoreOp[] => {
    const ops = sampleStream();
    const framed = ops[0] as OpNamed<'job.framed'>;
    ops[0] = {...framed, frame: {...framed.frame, doneWhen: [...framed.frame.doneWhen, {
      id: 'c-fix', text: 'A recurring routing cause has an owner and fix date.', shape: 'investigate',
      check: {kind: 'fields-recorded', subject: 'the recurring routing cause', fields: ['owner', 'fix date']}, source: 'library', basis: 'partner',
    }]}};
    alsoChecks(ops, ids.stages.trace, 'c-fix');
    const [traced] = find(ops, 'stage.ended', (op) => op.stageId === ids.stages.trace);
    const answer: CoreOp[] = date === null ? [] : [{op: 'fields.recorded', stageId: ids.stages.trace, subject: 'the recurring routing cause', requestId: 'ask-fix-date', values: [{field: 'fix date', value: date, receipts: []}], by: operator}];
    const added: CoreOp[] = [
      {op: 'fields.recorded', stageId: ids.stages.trace, subject: 'the recurring routing cause', values: [{field: 'owner', value: 'Asha Benjamin', receipts: [{sourceId: 'crm', recordId: 'rule-webinar-follow-up'}]}], by: code},
      {op: 'input.requested', requestId: 'ask-fix-date', stageId: ids.stages.trace, criterionId: 'c-fix', kind: 'fields', fields: ['fix date'], prompt: 'When will the rule be fixed?', by: code},
      ...answer,
      {op: 'criterion.checked', criterionId: 'c-fix', met: true, evidence: [], by: code},
    ];
    ops.splice(traced, 0, ...added);
    const end = ops.length - 1;
    const ended = ops[end] as OpNamed<'job.ended'>;
    ops[end] = {...ended, criteria: [...ended.criteria, {criterionId: 'c-fix', met: true}]};
    return ops;
  };

  test('values from the records and from a person meet fields-recorded; a missing value contradicts it', () => {
    assert.deepEqual(checkStream(withOwnerAndDate('2026-12-12')), []);
    assert.deepEqual(rules(withOwnerAndDate(null)), ['done-without-criteria', 'contradicted-by-stream']);
  });

  // Review of round 7, R2: a value code recorded from the records counted without citing them.
  test('a value from the records counts only with its receipt; a person\'s answer is its own source', () => {
    const ops = withOwnerAndDate('2026-12-12');
    const [ownerAt, owner] = find(ops, 'fields.recorded', (op) => op.requestId === undefined && op.subject === 'the recurring routing cause');
    const unsourced = [...ops];
    unsourced[ownerAt] = {...owner, values: owner.values.map((value) => ({...value, receipts: []}))};
    assert.deepEqual(rules(unsourced), ['contradicted-by-stream']);
    assert.match(checkStream(unsourced)[0]!.message, /owner for the recurring routing cause was recorded by code without a receipt/);
    // The fix date is the operator's answer: it has no receipt, and it counts.
    assert.deepEqual(checkStream(ops), []);
  });

  // Regression (contract review N3): code wrote the value a person was asked for, and it counted.
  test('a field asked of a person is met only by that person answering the request', () => {
    const ops = withOwnerAndDate('2026-12-12');
    const [answeredAt, answered] = find(ops, 'fields.recorded', (op) => op.requestId === 'ask-fix-date');
    const byCode = [...ops];
    byCode[answeredAt] = {...answered, by: code};
    assert.deepEqual(rules(byCode), ['wrong-producer', 'done-without-criteria', 'contradicted-by-stream']);
    const unbound = [...ops];
    const {requestId: _requestId, ...withoutRequest} = answered;
    unbound[answeredAt] = {...withoutRequest, by: code};
    assert.deepEqual(rules(unbound), ['done-without-criteria', 'contradicted-by-stream']);
    const unasked = [...ops];
    unasked[answeredAt] = {...answered, values: [...answered.values, {field: 'owner', value: 'Someone else', receipts: []}]};
    // A refused answer records nothing, so the request it named stays unanswered.
    assert.deepEqual(rules(unasked), ['unknown-reference', 'done-without-criteria', 'contradicted-by-stream']);
  });

  test('a generative model records no value and asks nothing', () => {
    const ops = withOwnerAndDate('2026-12-12');
    const [recordedAt] = find(ops, 'fields.recorded');
    const generated = [...ops];
    generated[recordedAt] = {...ops[recordedAt]!, by: prose} as CoreOp;
    assert.ok(rules(generated).includes('generated-judgment'));
    const [askedAt] = find(ops, 'input.requested');
    const asked = [...ops];
    asked[askedAt] = {...ops[askedAt]!, by: prose} as CoreOp;
    assert.ok(rules(asked).includes('generated-judgment'));
  });

  test('a hand-off criterion met without a hand-off to its recipients is contradicted', () => {
    const ops = sampleStream().filter((op) => !(op.op === 'handoff.prepared' && op.handoffId === 'withhold-list'));
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
    const renamed = sampleStream().map((op) => (op.op === 'handoff.prepared' && op.handoffId === 'withhold-list' ? {...op, recipients: ['the rep']} : op));
    assert.deepEqual(rules(renamed), ['contradicted-by-stream']);
  });

  // A refused request or answer records nothing, so the criterion it was for is not corroborated.
  test('requests, recorded fields and hand-offs name stages, criteria and requests that exist', () => {
    const ops = withOwnerAndDate('2026-12-12');
    const [askedAt, asked] = find(ops, 'input.requested', (op) => op.requestId === 'ask-fix-date');
    const [answeredAt, answered] = find(ops, 'fields.recorded', (op) => op.requestId === 'ask-fix-date');
    const unknown = [...ops];
    unknown[askedAt] = {...asked, criterionId: 'c-nowhere'};
    const unknownViolations = checkStream(unknown);
    assert.deepEqual(unknownViolations.map((violation) => violation.rule), ['unknown-reference', 'unknown-reference', 'contradicted-by-stream']);
    assert.deepEqual(at(unknownViolations, 'unknown-reference'), [askedAt, answeredAt]);
    const orphan = [...ops];
    orphan[answeredAt] = {...answered, requestId: 'ask-nothing'};
    assert.deepEqual(rules(orphan), ['unknown-reference', 'done-without-criteria', 'contradicted-by-stream']);
    assert.equal(CoreOp.safeParse({op: 'input.requested', requestId: 'r', stageId: 's', criterionId: 'c', kind: 'attest', fields: ['x'], prompt: 'Confirm', by: code}).success, false);
  });
});

describe('what a hand-off hands over', () => {
  const withholdList = (ops: CoreOp[]) => find(ops, 'handoff.prepared', (op) => op.handoffId === 'withhold-list');

  // Regression (contract review N1): a hand-off counted although it named nothing it handed over.
  test('the contract refuses a hand-off that names neither what it hands over nor why there is nothing', () => {
    const base = {op: 'handoff.prepared', handoffId: 'h', stageId: 's', recipients: ['the sender'], summary: 'The list to withhold.', by: code};
    assert.equal(CoreOp.safeParse(base).success, false);
    assert.equal(CoreOp.safeParse({...base, keys: ['Acme']}).success, false);
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', emptyBecause: 'Nothing was withheld.'}).success, false);
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', outcomes: ['Withhold'], keys: ['Acme', 'Acme']}).success, false);
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', outcomes: ['Withhold'], keys: ['Acme']}).success, true);
    assert.equal(CoreOp.safeParse({...base, emptyBecause: 'Every record can be sent.'}).success, true);
    // Rows are selected by their outcomes, and an empty selection says which outcomes it found none of.
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', keys: ['Acme']}).success, false);
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', outcomes: ['Withhold']}).success, false);
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', outcomes: ['Withhold', 'Withhold'], keys: ['Acme']}).success, false);
    assert.equal(CoreOp.safeParse({...base, outcomes: ['Withhold'], emptyBecause: 'Nothing was withheld.'}).success, false);
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', outcomes: ['Withhold'], keys: ['Acme'], emptyBecause: 'Nothing was withheld.'}).success, false);
    assert.equal(CoreOp.safeParse({...base, regionId: 'ledger', outcomes: ['Withhold'], emptyBecause: 'Nothing was withheld.'}).success, true);
  });

  test('a hand-off names only rows its region resolved', () => {
    const ops = sampleStream();
    const [index, handoff] = withholdList(ops);
    ops[index] = {...handoff, keys: [...handoff.keys!, 'Nobody Industries']};
    const violations = checkStream(ops);
    assert.deepEqual(violations.map((violation) => violation.rule), ['unknown-reference', 'contradicted-by-stream']);
    assert.deepEqual(at(violations, 'unknown-reference'), [index]);
  });

  // Phase 2 (ADR 0011): a write set holds the previewed writes once its stage's gate asks.
  test('a write set can be handed over once its gate previews the writes', () => {
    const ops = sampleStream();
    const [opened] = find(ops, 'region.opened', (op) => op.region.kind === 'write-set');
    const [gateAt] = find(ops, 'gate.requested');
    const owner: CoreOp = {
      op: 'handoff.prepared', handoffId: 'what-changes', stageId: ids.stages.change, recipients: ['the owner'],
      summary: 'What will change, for the owner.', regionId: 'writes', by: code,
    };
    const early = sampleStream();
    early.splice(opened + 1, 0, owner);
    assert.deepEqual(rules(early), ['unknown-reference'], 'the write set holds nothing before the gate');
    const later = sampleStream();
    later.splice(gateAt + 1, 0, owner);
    assert.deepEqual(checkStream(later), []);
  });

  test('a hand-off of a whole region needs the region to hold something', () => {
    const ops = sampleStream();
    const [opened] = find(ops, 'region.opened', (op) => op.region.regionId === 'timeline');
    const [causesAt] = find(ops, 'causes.ranked');
    const trace: CoreOp = {
      op: 'handoff.prepared', handoffId: 'trace', stageId: ids.stages.trace, recipients: ['Sales'],
      summary: 'The trace of the enrollment.', regionId: 'timeline', by: code,
    };
    // Just after the timeline opens, it holds nothing to hand over.
    const early = sampleStream();
    early.splice(opened + 1, 0, trace);
    assert.deepEqual(rules(early), ['unknown-reference']);
    assert.deepEqual(at(checkStream(early), 'unknown-reference'), [opened + 1]);
    // Once its events are placed, the timeline can be handed over whole.
    const later = sampleStream();
    later.splice(causesAt, 0, trace);
    assert.deepEqual(checkStream(later), []);
    // A figure settled by code is something to hand over too.
    const figure = sampleStream();
    figure.splice(opened + 1, 0,
      {op: 'region.opened', stageId: ids.stages.trace, region: {regionId: 'events', kind: 'figure', title: 'Events found'}, by: code},
      {op: 'figure.settled', regionId: 'events', key: 'events', label: 'Events found', value: 5, construction: counted('Events on the timeline'), by: code},
      {...trace, regionId: 'events'});
    assert.deepEqual(checkStream(figure), []);
  });

  test('nothing to hand over is said, with its reason', () => {
    const ops = sampleStream();
    const [index, handoff] = withholdList(ops);
    const {keys: _keys, regionId: _regionId, outcomes: _outcomes, ...rest} = handoff;
    ops[index] = {...rest, emptyBecause: 'Every record on the list can be sent.'};
    assert.deepEqual(checkStream(ops), []);
  });
});

describe('what binds a criterion to the program and the library', () => {
  // Regression (contract review N2): a criterion no stage checked was corroborated by any stage.
  test('a criterion that no stage checks cannot be met', () => {
    const ops = sampleStream();
    const framed = ops[0] as OpNamed<'job.framed'>;
    ops[0] = {...framed, frame: {...framed.frame, doneWhen: [...framed.frame.doneWhen, {
      id: 'c-loose', text: 'Counts reconcile to the supplied list.', shape: 'screen', check: {kind: 'counts-reconcile'}, source: 'library', basis: 'partner',
    }]}};
    const end = ops.length - 1;
    const ended = ops[end] as OpNamed<'job.ended'>;
    ops[end] = {...ended, criteria: [...ended.criteria, {criterionId: 'c-loose', met: true}]};
    ops.splice(end, 0, {op: 'criterion.checked', criterionId: 'c-loose', met: true, evidence: [], by: code});
    const violations = checkStream(ops);
    assert.deepEqual(violations.map((violation) => violation.rule), ['contradicted-by-stream']);
    assert.match(violations[0]!.message, /no stage of the program checks it/);
  });

  test('the sample stream is the library\'s T02 and T06 as stated', () => {
    assert.deepEqual(checkStream(sampleStream(), {library}), []);
  });

  // Regression (contract review N4): a library criterion relabelled as drafted escaped comparison.
  test('a criterion with a library job\'s id is that job\'s criterion, whatever source it claims', () => {
    const ops = sampleStream();
    const framed = ops[0] as OpNamed<'job.framed'>;
    const relabelled = framed.frame.doneWhen.map(({basis: _basis, ...criterion}) => (criterion.id === ids.criteria.reconcile ? {...criterion, source: 'drafted' as const} : {...criterion, basis: _basis}));
    ops[0] = {...framed, frame: {...framed.frame, doneWhen: relabelled}};
    ops.splice(1, 0, {op: 'criteria.confirmed', criteria: [ids.criteria.reconcile], by: operator});
    const violations = checkStream(ops, {library});
    assert.deepEqual(violations.map((violation) => violation.rule), ['criteria-not-from-library']);
    assert.match(violations[0]!.message, new RegExp(ids.criteria.reconcile.replace('.', '\\.')));
  });

  // Regression (contract review N5): a library program could run its stages in any order.
  test('a library program runs its stages in the library\'s order', () => {
    const ops = sampleStream();
    const [index, set] = find(ops, 'program.set');
    ops[index] = {...set, program: {...set.program, stages: [...set.program.stages].reverse()}};
    const violations = checkStream(ops, {library});
    assert.ok(violations.some((violation) => violation.rule === 'criteria-not-from-library' && violation.index === index && /in the order/.test(violation.message)));
  });

  // Regression (contract review N6): an amendment could reuse the program's id.
  test('an amendment does not reuse the program\'s id', () => {
    const ops = sampleStream();
    const [setAt, set] = find(ops, 'program.set');
    const [index, amended] = find(ops, 'program.amended');
    ops[index] = {...amended, amendmentId: set.program.programId};
    const violations = checkStream(ops);
    assert.ok(setAt < index);
    assert.deepEqual(violations[0], {rule: 'duplicate-definition', index, op: 'program.amended', message: 'Amendment ' + set.program.programId + ' is already defined.'});
  });
});

describe('round 3 of the contract review', () => {
  // A criterion the frame adds, as the library would state it.
  const framedWith = (ops: CoreOp[], criterion: Criterion): void => {
    const framed = ops[0] as OpNamed<'job.framed'>;
    ops[0] = {...framed, frame: {...framed.frame, doneWhen: [...framed.frame.doneWhen, criterion]}};
  };
  // Replace the end of the job with these operations, then the end reporting one more criterion met.
  const endingWith = (ops: CoreOp[], criterionId: string, before: CoreOp[]): void => {
    const end = ops.length - 1;
    const ended = ops[end] as OpNamed<'job.ended'>;
    ops.splice(end, 1, ...before, {...ended, criteria: [...ended.criteria, {criterionId, met: true}]});
  };

  // Regression (F1): work was accepted in a stage that never started, even a stage of a proposal
  // no person confirmed.
  test('a region opened before its stage starts is a violation', () => {
    const ops = sampleStream();
    const [started] = find(ops, 'stage.started', (op) => op.stageId === ids.stages.match);
    const [opened] = find(ops, 'region.opened', (op) => op.stageId === ids.stages.match);
    assert.equal(opened, started + 1);
    [ops[started], ops[opened]] = [ops[opened]!, ops[started]!];
    assert.deepEqual(checkStream(ops), [{rule: 'frame-order', index: started, op: 'region.opened', message: 'Stage ' + ids.stages.match + ' has not started; nothing happens in a stage before it starts.'}]);
  });

  test('work in a stage that never started counts for nothing, whether or not a person confirmed its proposal', () => {
    const amendedFix = (confirmed: boolean, started: boolean): CoreOp[] => {
      const ops = sampleStream();
      framedWith(ops, {
        id: 'c-fix', text: 'The fix has its owner recorded.', shape: 'investigate',
        check: {kind: 'fields-recorded', subject: 'the fix', fields: ['owner']}, source: 'library', basis: 'partner',
      });
      endingWith(ops, 'c-fix', [
        {op: 'program.amended', amendmentId: 'amend-fix', after: ids.stages.change, source: 'proposed',
          stages: [{stageId: 'fix', shape: 'investigate', title: 'Record the fix', regions: [], checks: ['c-fix']}], criteria: [],
          reason: 'Record who owns the fix.', by: prose},
        ...(confirmed ? [{op: 'program.confirmed', subject: 'amend-fix', by: operator} as const] : []),
        ...(started ? [{op: 'stage.started', stageId: 'fix', status: 'Record the fix', by: code} as const] : []),
        {op: 'fields.recorded', stageId: 'fix', subject: 'the fix', values: [{field: 'owner', value: 'Asha Benjamin', receipts: [{sourceId: 'crm', recordId: 'rule-webinar-follow-up'}]}], by: code},
        {op: 'criterion.checked', criterionId: 'c-fix', met: true, evidence: [], by: code},
        ...(started ? [{op: 'stage.ended', stageId: 'fix', outcome: 'complete', by: code} as const] : []),
      ]);
      return ops;
    };
    for (const confirmed of [false, true]) {
      const ops = amendedFix(confirmed, false);
      const [recorded] = find(ops, 'fields.recorded', (op) => op.stageId === 'fix');
      const violations = checkStream(ops);
      assert.deepEqual(violations.map((violation) => [violation.rule, violation.index]), [['frame-order', recorded], ['contradicted-by-stream', ops.length - 1]]);
      assert.equal(violations[1]!.message, 'Criterion c-fix was checked met, but it was checked before stage fix started.');
    }
    assert.deepEqual(checkStream(amendedFix(true, true)), []);
  });

  test('a criterion checked before the stage that checks it started is not met', () => {
    // A person attests in the change stage; the stage that checks the attestation never starts.
    for (const amendmentFirst of [true, false]) {
      const ops = sampleStream();
      framedWith(ops, {
        id: 'c-told', text: 'The operator confirms the owner was told.', shape: 'change',
        check: {kind: 'operator-attests', statement: 'The operator confirms the owner was told.'}, source: 'library', basis: 'partner',
      });
      const amendment: CoreOp[] = [
        {op: 'program.amended', amendmentId: 'amend-told', after: ids.stages.change, source: 'proposed',
          stages: [{stageId: 'told', shape: 'change', title: 'Tell the owner', regions: [], checks: ['c-told']}], criteria: [], reason: 'Tell the owner.', by: prose},
        {op: 'program.confirmed', subject: 'amend-told', by: operator},
      ];
      const attestation: CoreOp[] = [
        {op: 'input.requested', requestId: 'ask-told', stageId: ids.stages.change, criterionId: 'c-told', kind: 'attest', prompt: 'Confirm the owner was told.', by: code},
        {op: 'criterion.checked', criterionId: 'c-told', met: true, evidence: [], requestId: 'ask-told', by: operator},
      ];
      const [changeEnded] = find(ops, 'stage.ended', (op) => op.stageId === ids.stages.change);
      ops.splice(changeEnded, 0, ...(amendmentFirst ? [...amendment, ...attestation] : attestation));
      endingWith(ops, 'c-told', amendmentFirst ? [] : amendment);
      const violations = checkStream(ops);
      assert.deepEqual(violations.map((violation) => [violation.rule, violation.index]), [['contradicted-by-stream', ops.length - 1]]);
      assert.equal(violations[0]!.message, 'Criterion c-told was checked met, but it was checked before stage told started.');
    }
  });

  // Regression (F2): a proposal's criteria and stages escaped comparison with the library.
  test('a proposal\'s criteria and stages with a library job\'s id are that job\'s, as stated', () => {
    const program = sampleStream();
    const [setAt, set] = find(program, 'program.set');
    program[setAt] = {...set, program: {...set.program, source: 'proposed', stages: [...set.program.stages, {stageId: 'T02.s9', shape: 'screen', title: 'Recheck', regions: [], checks: []}]}, by: prose};
    program.splice(setAt + 1, 0, {op: 'program.confirmed', subject: set.program.programId, by: operator});
    assert.deepEqual(checkStream(program), []);
    assert.deepEqual(checkStream(program, {library}), [{rule: 'criteria-not-from-library', index: setAt, op: 'program.set', message: 'Stage T02.s9 is not library job T02\'s stage as stated.'}]);

    const amended = (stageId: string, criterion: Criterion): CoreOp[] => {
      const ops = sampleStream();
      endingWith(ops, criterion.id, [
        {op: 'program.amended', amendmentId: 'amend-more', after: ids.stages.change, source: 'proposed',
          stages: [{stageId, shape: 'screen', title: 'One more check', regions: [], checks: [criterion.id]}], criteria: [criterion], reason: 'One more check.', by: prose},
        {op: 'program.confirmed', subject: 'amend-more', by: operator},
        {op: 'stage.started', stageId, status: 'One more check', by: code},
        {op: 'criterion.checked', criterionId: criterion.id, met: true, evidence: [], by: code},
        {op: 'stage.ended', stageId, outcome: 'complete', by: code},
      ]);
      return ops;
    };
    const reasons = {text: 'Every row has its reason.', shape: 'screen', check: {kind: 'rows-reasoned'}} as const;
    const violationsOf = (ops: CoreOp[]) => checkStream(ops, {library}).map((violation) => [violation.rule, violation.index, violation.message]);
    const invented = amended('T06.s9', {id: 'T06.c9', ...reasons, source: 'library', basis: 'partner'});
    const [amendedAt] = find(invented, 'program.amended', (op) => op.amendmentId === 'amend-more');
    assert.deepEqual(checkStream(invented), []);
    assert.deepEqual(violationsOf(invented), [
      ['criteria-not-from-library', amendedAt, 'Criterion T06.c9 is not library job T06\'s criterion as stated.'],
      ['criteria-not-from-library', amendedAt, 'Stage T06.s9 is not library job T06\'s stage as stated.'],
    ]);
    // A proposal states its own criteria under its own ids, and none of them is the library's.
    assert.deepEqual(violationsOf(amended('more', {id: 'c-more', ...reasons, source: 'operator'})), []);
    assert.deepEqual(violationsOf(amended('more', {id: 'c-more', ...reasons, source: 'library', basis: 'partner'})), [
      ['criteria-not-from-library', amendedAt, 'Criterion c-more says it is the library\'s, but no library job has it.'],
    ]);
    // A frame that names no library job does not carry the library's ids either.
    const unnamed = sampleStream();
    const drafted = draftedFrame(unnamed);
    unnamed.splice(1, 0, {op: 'criteria.confirmed', criteria: drafted.map((criterion) => criterion.id), by: operator});
    assert.deepEqual(checkStream(unnamed), []);
    assert.deepEqual(violationsOf(unnamed), drafted.map((criterion) => ['criteria-not-from-library', 0, 'Criterion ' + criterion.id + ' is not library job T02\'s criterion as stated.']));
  });

  // Regression (round 4, R1 and R2): a stage could end before it started, and start twice.
  test('a stage starts once, and ends only after it started', () => {
    const early = sampleStream();
    const [started] = find(early, 'stage.started', (op) => op.stageId === ids.stages.name);
    early.splice(started, 0, {op: 'stage.ended', stageId: ids.stages.name, outcome: 'complete', by: code});
    assert.deepEqual(checkStream(early), [{rule: 'frame-order', index: started, op: 'stage.ended', message: 'Stage ' + ids.stages.name + ' has not started; nothing happens in a stage before it starts.'}]);
    const twice = sampleStream();
    const [first, start] = find(twice, 'stage.started', (op) => op.stageId === ids.stages.match);
    twice.splice(first + 1, 0, start);
    assert.deepEqual(checkStream(twice), [{rule: 'frame-order', index: first + 1, op: 'stage.started', message: 'Stage ' + ids.stages.match + ' already started; a stage starts once.'}]);
  });

  // Regression (F3): a request in a stage the program does not have still registered.
  test('a request in a stage the program does not have asks nothing', () => {
    const ops = sampleStream();
    const [askedAt, asked] = find(ops, 'input.requested', (op) => op.requestId === ids.requests.sender);
    ops[askedAt] = {...asked, stageId: 'nowhere'};
    const [answeredAt] = find(ops, 'criterion.checked', (op) => op.requestId === ids.requests.sender);
    assert.deepEqual(checkStream(ops).map((violation) => [violation.rule, violation.index]), [
      ['unknown-reference', askedAt], ['unknown-reference', answeredAt], ['done-without-criteria', ops.length - 1],
    ]);
  });
});

describe('round 5: causes from the records, citations the text makes, hand-offs by outcome', () => {
  const handoffNamed = (ops: CoreOp[], handoffId: string) => find(ops, 'handoff.prepared', (op) => op.handoffId === handoffId);
  const messages = (ops: readonly unknown[], rule: RuleId): string[] => checkStream(ops).filter((v) => v.rule === rule).map((v) => v.message);

  test('a hand-off of rows names the outcomes that select them', () => {
    const ops = sampleStream();
    const [index, withhold] = handoffNamed(ops, 'withhold-list');
    const {outcomes: _outcomes, ...unnamed} = withhold;
    assert.ok(!CoreOp.safeParse(unnamed).success);
    ops[index] = unnamed as CoreOp;
    assert.deepEqual(at(checkStream(ops), 'invalid-op'), [index]);
  });

  test('a hand-off by outcome hands over exactly the rows that have those outcomes', () => {
    const [index, withhold] = handoffNamed(sampleStream(), 'withhold-list');
    const short = swap(index, () => ({...withhold, keys: withhold.keys!.slice(1)}));
    assert.ok(at(checkStream(short), 'contradicted-by-stream').includes(index));
    const extra = swap(index, () => ({...withhold, keys: [...withhold.keys!, 'Alder Freight']}));
    assert.ok(at(checkStream(extra), 'contradicted-by-stream').includes(index));
    const narrower = swap(index, () => ({...withhold, outcomes: ['withhold']}));
    assert.ok(at(checkStream(narrower), 'contradicted-by-stream').includes(index));
    // The criterion the hand-off was for is not met either.
    assert.ok(messages(short, 'contradicted-by-stream').some((message) => message.includes('T02.c2')));
  });

  test('rows are selected by outcome only after the ledger has resolved them all', () => {
    const ops = sampleStream();
    const lastRow = ops.findLastIndex((op) => op.op === 'rows.resolved' && op.regionId === 'ledger');
    const [moved] = ops.splice(lastRow, 1);
    const [handoffIndex] = handoffNamed(ops, 'withhold-list');
    ops.splice(handoffIndex + 1, 0, moved!);
    assert.deepEqual(at(checkStream(ops), 'frame-order'), [handoffIndex]);
  });

  test('an empty hand-off of a ledger is checked against its rows', () => {
    const ops = sampleStream();
    const [index, affected] = handoffNamed(ops, 'affected');
    const {keys: _keys, ...rest} = affected;
    ops[index] = {...rest, outcomes: ['withhold'], emptyBecause: 'No customer was held back.'};
    assert.ok(at(checkStream(ops), 'contradicted-by-stream').includes(index));

    const declared = sampleStream();
    const [opened, region] = find(declared, 'region.opened', (op) => op.region.regionId === 'fix-check');
    assert.equal(region.region.kind, 'ledger');
    if (region.region.kind !== 'ledger') return;
    declared[opened] = {...region, region: {...region.region, outcomes: [...(region.region.outcomes ?? []), {label: 'Removed', tone: 'hold'}]}};
    const [emptyAt, affectedToo] = handoffNamed(declared, 'affected');
    const {keys: _none, ...restToo} = affectedToo;
    declared[emptyAt] = {...restToo, outcomes: ['Removed'], emptyBecause: 'No enrollment needed removing by hand.'};
    assert.deepEqual(checkStream(declared), []);
  });

  test('a hand-off selects only outcomes its region declares', () => {
    const ops = sampleStream();
    const [index, withhold] = handoffNamed(ops, 'withhold-list');
    const {keys: _keys, ...rest} = withhold;
    ops[index] = {...rest, outcomes: ['Withheld'], emptyBecause: 'Nothing was withheld.'};
    assert.ok(at(checkStream(ops), 'unknown-reference').includes(index));
  });

  test('cause-cited is met by a cause decided from the records that cites the divergence, never by prose', () => {
    const [causesAt] = find(sampleStream(), 'causes.ranked');
    const cause = (ops: CoreOp[]) => messages(ops, 'contradicted-by-stream').filter((message) => message.includes('T06.cause-cited'));

    // Without the cause, the explanation still names and cites ev-4; that is not a cause.
    const without = sampleStream();
    without.splice(causesAt, 1);
    assert.ok(without.some((op) => op.op === 'narrative.delta' && op.cites.includes('ev-4')));
    assert.equal(cause(without).length, 1);
    assert.match(cause(without)[0]!, /no cause was decided from the records/);

    const generated = swap(causesAt, (op) => ({...op, by: prose}) as CoreOp);
    assert.ok(at(checkStream(generated), 'generated-judgment').includes(causesAt));
    assert.equal(cause(generated).length, 1);

    const elsewhere = swap(causesAt, (op) => (op.op !== 'causes.ranked' ? op
      : {...op, causes: op.causes.map((entry) => ({...entry, receipts: [{sourceId: 'crm', recordId: 'accounts'}]}))}));
    assert.equal(cause(elsewhere).length, 1);

    // Citing the divergence event by its own id counts as well as citing its record.
    const byId = swap(causesAt, (op) => (op.op !== 'causes.ranked' ? op
      : {...op, causes: op.causes.map((entry) => ({...entry, receipts: [{sourceId: 'timeline', recordId: 'ev-4'}]}))}));
    assert.deepEqual(checkStream(byId), []);
  });

  test('a narrative cites only what its own text names', () => {
    const ops = sampleStream();
    const deltas = ops.flatMap((op, index) => (op.op === 'narrative.delta' ? [index] : []));
    const first = deltas[0]!;
    const delta = (index: number) => ops[index] as OpNamed<'narrative.delta'>;
    assert.deepEqual(checkStream(ops), []);

    const unnamed = swap(first, (op) => (op.op === 'narrative.delta' ? {...op, cites: ['ev-1']} : op));
    assert.deepEqual(at(checkStream(unnamed), 'unsupported-cite'), [first]);

    const citing = deltas.find((index) => delta(index).cites.length > 0)!;
    const early = swap(first, (op) => (op.op === 'narrative.delta' ? {...op, cites: delta(citing).cites} : op));
    assert.deepEqual(at(checkStream(early), 'unsupported-cite'), [first]);

    // An id the text names only as part of a longer id is not named.
    const longer = swap(first, (op) => (op.op === 'narrative.delta' ? {...op, text: 'See ev-10 ', cites: ['ev-1']} : op));
    assert.deepEqual(at(checkStream(longer), 'unsupported-cite'), [first]);

    // An id split across two deltas is cited once its text is whole; a full stop after it is fine.
    const split = sampleStream();
    split[first] = {...delta(first), text: 'See ev-', cites: []};
    split[deltas[1]!] = {...delta(deltas[1]!), text: '4. ', cites: ['ev-4']};
    assert.deepEqual(checkStream(split), []);
    const ahead = sampleStream();
    ahead[first] = {...delta(first), text: 'See ev-', cites: ['ev-4']};
    ahead[deltas[1]!] = {...delta(deltas[1]!), text: '4. ', cites: []};
    assert.deepEqual(at(checkStream(ahead), 'unsupported-cite'), [first]);
  });
});

describe('round 6: a ledger only by outcome, selections that stay true, declared hand-off parts', () => {
  const handoffNamed = (ops: CoreOp[], handoffId: string) => find(ops, 'handoff.prepared', (op) => op.handoffId === handoffId);
  const ledgerRows = (ops: CoreOp[]) => ops.flatMap((op) => (op.op === 'rows.resolved' && op.regionId === 'ledger' ? op.rows : []));
  const sendKey = ledgerRows(sampleStream()).find((row) => row.disposition === 'send')!.key!;
  const rowIndex = (key: string) => ledgerRows(sampleStream()).find((row) => row.key === key)!.index!;
  const messages = (violations: Violation[], rule: RuleId): string[] => violations.filter((v) => v.rule === rule).map((v) => v.message);

  // Review of round 5, F2: a hand-off of the ledger alone passed and met T02.c2 with all 24 rows.
  test('a ledger is handed over by the outcomes its rows have, never whole', () => {
    const ops = sampleStream();
    const [index, withhold] = handoffNamed(ops, 'withhold-list');
    const {keys: _keys, outcomes: _outcomes, ...whole} = withhold;
    ops[index] = whole;
    const violations = checkStream(ops);
    assert.deepEqual(at(violations, 'handoff-selection'), [index]);
    // Nothing was handed over to the sender, so the sender's criterion is not met either.
    assert.ok(messages(violations, 'contradicted-by-stream').some((message) => message.includes('T02.c2')));
  });

  // Review of round 5, F1: a row resolved again after the hand-off left the hand-off wrong.
  test('no row enters or leaves the rows a hand-off selected, once it is prepared', () => {
    const [index, withhold] = handoffNamed(sampleStream(), 'withhold-list');
    const after = (key: string, disposition?: string) => {
      const ops = sampleStream();
      ops.splice(index + 1, 0, {op: 'rows.resolved', regionId: 'ledger', rows: [{index: rowIndex(key), key, cells: [], sources: [], ...(disposition ? {disposition} : {})}], by: code});
      return ops;
    };
    const handedOver = withhold.keys![0]!;
    // A row the hand-off handed over becomes one to send.
    const leaves = checkStream(after(handedOver, 'send'));
    assert.deepEqual(at(leaves, 'contradicted-by-stream'), [index + 1]);
    assert.match(messages(leaves, 'contradicted-by-stream')[0]!, /leaves the rows that hand-off withhold-list selected/);
    // A row to send becomes one to withhold.
    const enters = checkStream(after(sendKey, 'withhold'));
    assert.deepEqual(at(enters, 'contradicted-by-stream'), [index + 1]);
    assert.match(messages(enters, 'contradicted-by-stream')[0]!, /enters the rows/);
    // A change that keeps the row among the selected outcomes keeps the hand-off true.
    assert.deepEqual(checkStream(after(handedOver, "can't check")), []);
    assert.deepEqual(checkStream(after(handedOver, 'withhold')), []);
    // A row resolved again replaces itself whole, as the canvas shows it: without a disposition
    // it is undecided, so it leaves the selection.
    assert.deepEqual(at(checkStream(after(handedOver)), 'contradicted-by-stream'), [index + 1]);
  });

  // Review of round 5, F3: an event with the divergence's id on another region widened what
  // the cause could cite.
  test('a cause reaches the divergence only through the event on the divergence\'s own region', () => {
    const ops = sampleStream();
    const [causesAt, ranked] = find(ops, 'causes.ranked');
    ops[causesAt] = {...ranked, causes: ranked.causes.map((cause) => ({...cause, receipts: [{sourceId: 'crm', recordId: 'pad-1'}]}))};
    ops.splice(causesAt, 0, {
      op: 'event.placed', regionId: 'ledger',
      event: {eventId: 'ev-4', when: 'Dec 3', source: 'crm', text: 'A record that shares the divergence\'s id.', receipts: [{sourceId: 'crm', recordId: 'pad-1'}]},
      by: code,
    });
    const cause = messages(checkStream(ops), 'contradicted-by-stream').filter((message) => message.includes('T06.cause-cited'));
    assert.equal(cause.length, 1);
    assert.match(cause[0]!, /no cause decided from the records cites the divergence/);
  });

  // Review of round 5, F4: rows selected by outcome on a region with no ledger had no total to
  // be complete against.
  test('only a ledger\'s rows are selected by outcome', () => {
    const [causesAt] = find(sampleStream(), 'causes.ranked');
    const handoff = {op: 'handoff.prepared' as const, handoffId: 'trace-rows', stageId: ids.stages.trace, recipients: ['Sales'], summary: 'The events held.', regionId: 'timeline', by: code};
    // Rows resolved on the timeline, which has no total, handed over by outcome.
    const keyed = sampleStream();
    keyed.splice(causesAt, 0,
      {op: 'rows.resolved', regionId: 'timeline', rows: [{key: 'ev-x', cells: [], sources: [], disposition: 'Hold'}], by: code},
      {...handoff, outcomes: ['Hold'], keys: ['ev-x']});
    assert.deepEqual(at(checkStream(keyed), 'unknown-reference'), [causesAt + 1]);
    // Nor can the timeline be said to hold no rows of an outcome.
    const empty = sampleStream();
    empty.splice(causesAt, 0, {...handoff, outcomes: ['Hold'], emptyBecause: 'No event was held.'});
    assert.deepEqual(at(checkStream(empty), 'unknown-reference'), [causesAt]);
  });

  // Review of round 5, F5: one row without a key made every hand-off by outcome wait forever.
  test('a row without a key counts toward its ledger, and no hand-off can list it', () => {
    // A record whose key could not be read: its row has no key, and the ledger declares no slot for it.
    const strip = (key: string) => sampleStream().map((op): CoreOp => {
      if (op.op === 'region.opened' && op.region.regionId === 'ledger' && op.region.kind === 'ledger') {
        return {...op, region: {...op.region, slots: op.region.slots?.filter((slot) => slot.key !== key)}};
      }
      return op.op === 'rows.resolved' && op.regionId === 'ledger'
        ? {...op, rows: op.rows.map((row) => (row.key === key ? (({key: _key, ...rest}) => rest)(row) : row))} : op;
    });
    // A row to send without a key: the ledger is complete and the withhold list still holds.
    assert.deepEqual(checkStream(strip(sendKey)), []);
    // A row to withhold without a key cannot be handed over by key.
    const [, withhold] = handoffNamed(sampleStream(), 'withhold-list');
    const target = withhold.keys![0]!;
    const ops = strip(target);
    const [index, list] = handoffNamed(ops, 'withhold-list');
    ops[index] = {...list, keys: list.keys!.filter((key) => key !== target)};
    const violations = checkStream(ops);
    assert.ok(at(violations, 'contradicted-by-stream').includes(index));
    assert.ok(messages(violations, 'contradicted-by-stream').some((message) => /1 of them has no key to hand over by/.test(message)));
  });

  // Review of round 5, F7: a keyed hand-off passed on a ledger that declares no outcomes.
  test('rows are selected only by outcomes their ledger declares', () => {
    const ops = sampleStream();
    const [opened, region] = find(ops, 'region.opened', (op) => op.region.regionId === 'fix-check');
    assert.equal(region.region.kind, 'ledger');
    if (region.region.kind !== 'ledger') return;
    const {outcomes: _outcomes, ...undeclared} = region.region;
    ops[opened] = {...region, region: undeclared};
    const [index] = handoffNamed(ops, 'affected');
    assert.deepEqual(at(checkStream(ops), 'unknown-reference'), [index]);
  });

  describe('a configured stage hands over the parts it declares', () => {
    const sender = {criterion: 'c2', recipients: ['the sender'], from: 's1', region: 'ledger', outcomes: ['exclude', 'withhold', 'hold', 'reassign', "can't check"]};
    const configs = (handoffs?: unknown[]) => StageConfigs.parse({T02: {s1: stageConfigs.T02!.s1, s2: {shape: 'screen', ...(handoffs ? {handoffs} : {})}}});
    const check = (handoffs?: unknown[]) => checkStream(sampleStream(), {stageConfigs: configs(handoffs)});
    const [index] = handoffNamed(sampleStream(), 'withhold-list');
    const unmet = (violations: Violation[]) => messages(violations, 'contradicted-by-stream').filter((message) => message.includes('T02.c2'));

    test('a hand-off that carries out its declared part passes, and an unconfigured job is not bound', () => {
      assert.deepEqual(checkStream(sampleStream()), []);
      // The library's own stage configs: the sample's T02 carries out T02.s2's declared part.
      assert.deepEqual(checkStream(sampleStream(), {library, stageConfigs}), []);
      // T06 has no stage config; its hand-off of the fix check is held to the stream alone.
      assert.deepEqual(check([sender]), []);
    });

    test('a hand-off that selects other outcomes than its part declares fails, and so does the criterion', () => {
      const narrower = check([{...sender, outcomes: ['withhold']}]);
      assert.deepEqual(at(narrower, 'handoff-selection'), [index]);
      assert.equal(unmet(narrower).length, 1);
      // The refused hand-off does not count, so the sender received nothing.
      assert.match(unmet(narrower)[0]!, /no hand-off was prepared for the sender/);
      assert.match(messages(narrower, 'handoff-selection')[0]!, /declares the rows of stage T02.s1's ledger with outcome withhold\./);
    });

    test('a hand-off to recipients no part names fails', () => {
      const violations = check([{...sender, recipients: ['the rep']}]);
      assert.deepEqual(at(violations, 'handoff-selection'), [index]);
      assert.match(messages(violations, 'handoff-selection')[0]!, /declares no part for them/);
    });

    test('every part declared for a criterion must be carried out', () => {
      const violations = check([sender, {criterion: 'c2', recipients: ['the rep'], from: 's1', region: 'ledger', outcomes: ['send']}]);
      assert.deepEqual(at(violations, 'handoff-selection'), []);
      assert.equal(unmet(violations).length, 1);
      assert.match(unmet(violations)[0]!, /with outcome send for the rep/);
    });

    test('a part hands over the region of the stage it names', () => {
      // A part names a region its stage opens (review of round 6, P-b): T02.s2 runs no screen.
      assert.throws(() => configs([{...sender, from: 's2'}]), /A ledger comes from a stage with a screen policy; T02.s2 has none\./);
      // Another region of the stage it names does not carry the part out.
      const ops = sampleStream();
      const [endedAt] = find(ops, 'stage.ended', (op) => op.stageId === ids.stages.match);
      ops.splice(endedAt, 0,
        {op: 'region.opened', stageId: ids.stages.match, region: {regionId: 'notes', kind: 'table', title: 'Notes', fields: ['Company']}, by: code},
        {op: 'rows.resolved', regionId: 'notes', rows: [{key: 'Brightwell Foods', cells: ['Brightwell Foods'], sources: []}], by: code});
      const [listAt, list] = handoffNamed(ops, 'withhold-list');
      const {outcomes: _outcomes, keys: _keys, ...whole} = list;
      ops[listAt] = {...whole, regionId: 'notes'};
      const violations = checkStream(ops, {stageConfigs: configs([sender])});
      assert.deepEqual(at(violations, 'handoff-selection'), [listAt]);
      assert.match(messages(violations, 'handoff-selection')[0]!, /hands over region notes; stage T02.s2 declares the rows of stage T02.s1's ledger/);
    });

    test('a configured stage that declares nothing it hands over meets no hand-off criterion', () => {
      const violations = check();
      assert.deepEqual(at(violations, 'handoff-selection'), [index]);
      assert.match(unmet(violations)[0]!, /no hand-off was prepared for the sender/);
      // Prepared in an earlier, unconfigured stage, the hand-off reaches the sender, but the stage
      // that checks the criterion declares nothing it hands over.
      const ops = sampleStream();
      const [at2, list] = handoffNamed(ops, 'withhold-list');
      ops[at2] = {...list, stageId: ids.stages.match};
      const elsewhere = checkStream(ops, {stageConfigs: StageConfigs.parse({T02: {s2: {shape: 'screen'}}})});
      assert.deepEqual(at(elsewhere, 'handoff-selection'), []);
      assert.match(unmet(elsewhere)[0]!, /stage T02.s2's configuration declares nothing it hands over/);
    });
  });
});

describe('round 7: a ledger counts its rows by index, and a part hands over the one region its stage opens', () => {
  const handoffNamed = (ops: CoreOp[], handoffId: string) => find(ops, 'handoff.prepared', (op) => op.handoffId === handoffId);
  const messages = (violations: Violation[], rule: RuleId): string[] => violations.filter((v) => v.rule === rule).map((v) => v.message);
  const sender = {criterion: 'c2', recipients: ['the sender'], from: 's1', region: 'ledger', outcomes: ['exclude', 'withhold', 'hold', 'reassign', "can't check"]};
  const configs = StageConfigs.parse({T02: {s1: stageConfigs.T02!.s1, s2: {shape: 'screen', handoffs: [sender]}}});
  // The sample's ledger rows, changed one at a time.
  const editRows = (ops: CoreOp[], change: (row: RowOutcome) => RowOutcome | null): CoreOp[] => ops.flatMap((op): CoreOp[] => {
    if (op.op !== 'rows.resolved' || op.regionId !== 'ledger') return [op];
    const rows = op.rows.flatMap((row) => {
      const changed = change(row);
      return changed ? [changed] : [];
    });
    return rows.length ? [{...op, rows}] : [];
  });
  const withoutSlots = (ops: CoreOp[]): CoreOp[] => ops.map((op) => (op.op === 'region.opened' && op.region.regionId === 'ledger' && op.region.kind === 'ledger'
    ? {...op, region: (({slots: _slots, ...rest}) => rest)(op.region)} : op));

  // Review of round 6, N6: a second ledger on T02.s1 carried out the sender's part with one row.
  test('a decoy ledger on the stage a part draws on is refused, and does not carry the part out', () => {
    const ops = sampleStream();
    const [endedAt] = find(ops, 'stage.ended', (op) => op.stageId === ids.stages.match);
    const [, opened] = find(ops, 'region.opened', (op) => op.region.regionId === 'ledger');
    const outcomes = opened.region.kind === 'ledger' ? opened.region.outcomes : undefined;
    ops.splice(endedAt, 0,
      {op: 'region.opened', stageId: ids.stages.match, region: {regionId: 'decoy', kind: 'ledger', title: 'Decoy', fields: ['Company'], total: 2, outcomes}, by: code},
      {op: 'rows.resolved', regionId: 'decoy', rows: [
        {index: 0, key: 'Ghost Co', cells: ['Ghost Co'], sources: [], disposition: 'withhold'},
        {index: 1, key: 'Other Co', cells: ['Other Co'], sources: [], disposition: 'send'},
      ], processed: 2, total: 2, tally: [{outcome: 'withhold', count: 1}, {outcome: 'send', count: 1}], by: decision});
    // Without a part drawing on T02.s1, a second ledger there is the stream's own business.
    assert.deepEqual(checkStream(ops), []);
    const [listAt, list] = handoffNamed(ops, 'withhold-list');
    ops[listAt] = {...list, regionId: 'decoy', keys: ['Ghost Co']};
    const violations = checkStream(ops, {stageConfigs: configs});
    assert.deepEqual(at(violations, 'handoff-selection'), [endedAt, listAt]);
    assert.match(messages(violations, 'handoff-selection')[0]!, /Stage T02.s1 opens a second ledger, decoy, after ledger; a hand-off part of its job hands over that stage's ledger/);
    assert.match(messages(violations, 'handoff-selection')[1]!, /hands over the rows of decoy with outcome/);
    assert.ok(messages(violations, 'contradicted-by-stream').some((message) => /T02.c2.*no hand-off was prepared for the sender/.test(message)));
  });

  // Review of round 6, N1: a row resolved twice without a key counted twice toward the total,
  // so a ledger with a row missing still read as complete.
  test('a row resolved again is one row: a ledger with a row missing is not complete', () => {
    const [, list] = handoffNamed(sampleStream(), 'withhold-list');
    const missing = 'Brightwell Foods';
    const dropped = withoutSlots(editRows(sampleStream(), (row) => (row.key === missing ? null : row)));
    // Alder Freight is read without its key, twice.
    const [aldersAt, alder] = find(dropped, 'rows.resolved', (op) => op.regionId === 'ledger' && op.rows.some((row) => row.key === 'Alder Freight'));
    const keyless = {...alder, rows: alder.rows.map((row) => (({key: _key, ...rest}) => rest)(row))};
    dropped.splice(aldersAt, 1, keyless, keyless);
    const [listAt] = handoffNamed(dropped, 'withhold-list');
    dropped[listAt] = {...list, keys: list.keys!.filter((key) => key !== missing)};
    const violations = checkStream(dropped);
    assert.deepEqual(at(violations, 'frame-order'), [listAt]);
    assert.match(messages(violations, 'frame-order')[0]!, /after 23 of its 24 rows were resolved/);
  });

  // M04.c2: a repeat appearance on the list keeps its own row and disposition.
  test('a repeat appearance of a key is its own row', () => {
    const ops = sampleStream().map((op): CoreOp => {
      if (op.op === 'region.opened' && op.region.regionId === 'ledger' && op.region.kind === 'ledger') {
        return {...op, region: {...op.region, slots: op.region.slots?.map((slot) => (slot.key === 'Zephyr Instruments' ? {...slot, key: 'Alder Freight'} : slot))}};
      }
      return op;
    });
    const repeated = editRows(ops, (row) => (row.key === 'Zephyr Instruments' ? {...row, key: 'Alder Freight'} : row));
    assert.deepEqual(checkStream(repeated), []);
    assert.deepEqual(checkStream(repeated, {library, stageConfigs}), []);
  });

  test('a ledger row names its index, within the total, and the record its slot declares', () => {
    const rowAt = (ops: CoreOp[], key: string) => find(ops, 'rows.resolved', (op) => op.regionId === 'ledger' && op.rows.some((row) => row.key === key))[0];
    const noIndex = editRows(sampleStream(), (row) => (row.key === 'Alder Freight' ? (({index: _index, ...rest}) => rest)(row) : row));
    assert.ok(at(checkStream(noIndex), 'unknown-reference').includes(rowAt(noIndex, 'Alder Freight')));
    assert.match(messages(checkStream(noIndex), 'unknown-reference')[0]!, /Row Alder Freight of ledger ledger names no index/);
    const past = editRows(sampleStream(), (row) => (row.key === 'Alder Freight' ? {...row, index: 24} : row));
    assert.ok(at(checkStream(past), 'unknown-reference').includes(rowAt(past, 'Alder Freight')));
    assert.match(messages(checkStream(past), 'unknown-reference')[0]!, /at index 24, past the ledger's 24 rows/);
    // A row in another record's place: the slot says Brightwell Foods.
    const swapped = editRows(sampleStream(), (row) => (row.key === 'Brightwell Foods' ? {...row, key: 'Ghost Co'} : row));
    assert.ok(at(checkStream(swapped), 'contradicted-by-stream').includes(rowAt(swapped, 'Ghost Co')));
    assert.match(messages(checkStream(swapped), 'contradicted-by-stream')[0]!, /Row 1 of ledger ledger is Ghost Co, but the ledger declared it as Brightwell Foods/);
    // The declared record read without its key is that record (round 8, F1).
    const unread = editRows(sampleStream(), (row) => (row.key === 'Brightwell Foods' ? (({key: _key, ...rest}) => rest)(row) : row));
    assert.deepEqual(checkStream(unread), []);
    // Without slots, a row keeps the record it was first resolved as.
    const plain = withoutSlots(sampleStream());
    const [firstAt, first] = find(plain, 'rows.resolved', (op) => op.regionId === 'ledger' && op.rows.some((row) => row.key === 'Alder Freight'));
    plain.splice(firstAt + 1, 0, {...first, rows: first.rows.map((row) => ({...row, key: 'Ghost Co'}))});
    assert.deepEqual(at(checkStream(plain), 'contradicted-by-stream'), [firstAt + 1]);
    assert.match(messages(checkStream(plain), 'contradicted-by-stream')[0]!, /Row 0 of ledger ledger is Ghost Co, but the ledger resolved it as Alder Freight/);
  });
});

describe('round 8: a row read without its key, and a region outside its stage', () => {
  const editRows = (ops: CoreOp[], change: (row: RowOutcome) => RowOutcome): CoreOp[] => ops.map((op): CoreOp => (op.op === 'rows.resolved' && op.regionId === 'ledger'
    ? {...op, rows: op.rows.map(change)} : op));
  const withoutSlots = (ops: CoreOp[]): CoreOp[] => ops.map((op) => (op.op === 'region.opened' && op.region.regionId === 'ledger' && op.region.kind === 'ledger'
    ? {...op, region: (({slots: _slots, ...rest}) => rest)(op.region)} : op));
  const keyless = (row: RowOutcome): RowOutcome => (({key: _key, ...rest}) => rest)(row);

  // Review of round 7, F1: a row read without its key was refused, though its slot names the record.
  test('a row read without its key is the record its place names, and can be handed over', () => {
    const unread = editRows(sampleStream(), (row) => (row.key === 'Brightwell Foods' ? keyless(row) : row));
    assert.deepEqual(checkStream(unread), []);
    assert.deepEqual(checkStream(unread, {library, stageConfigs}), []);
    // Without slots, a row resolved again without its key keeps the record it was resolved as.
    const plain = withoutSlots(sampleStream());
    const [firstAt, first] = find(plain, 'rows.resolved', (op) => op.regionId === 'ledger' && op.rows.some((row) => row.key === 'Brightwell Foods'));
    plain.splice(firstAt + 1, 0, {...first, rows: first.rows.map(keyless)});
    assert.deepEqual(checkStream(plain), []);
  });

  // Review of round 7, F2: a region opened without a stage escaped the one-region-per-kind rule.
  test('in a framed job, every region opens in the stage whose work it shows', () => {
    const ops = sampleStream();
    const [endedAt] = find(ops, 'stage.ended', (op) => op.stageId === ids.stages.match);
    const [, opened] = find(ops, 'region.opened', (op) => op.region.regionId === 'ledger');
    ops.splice(endedAt, 0, {op: 'region.opened', region: {...opened.region, regionId: 'anon'}, by: code});
    const violations = checkStream(ops);
    assert.deepEqual(at(violations, 'frame-order'), [endedAt]);
    assert.match(violations.find((v) => v.rule === 'frame-order')!.message, /Region anon opens outside any stage; in a framed job each region opens in the stage whose work it shows/);
  });

  // Review of round 8, N1: a region opened before program.set escaped the stage rule.
  test('a region opened before the program is set is outside any stage too', () => {
    const ops = sampleStream();
    const [programAt] = find(ops, 'program.set');
    const [, opened] = find(ops, 'region.opened', (op) => op.region.regionId === 'ledger');
    ops.splice(programAt, 0, {op: 'region.opened', region: {...opened.region, regionId: 'early'}, by: code});
    const violations = checkStream(ops);
    assert.ok(at(violations, 'frame-order').includes(programAt));
    assert.match(violations.find((v) => v.rule === 'frame-order' && v.index === programAt)!.message, /Region early opens outside any stage/);
  });
});

// ------------------------------------------------------------------ ADR 0011: change checks

describe('the change checks read their values (ADR 0011)', () => {
  const at = <N extends CoreOp['op']>(ops: CoreOp[], name: N) => find(ops, name);
  const withRead = (values: readonly {recordId: string; value: unknown}[] | undefined, recordId: string, value: string) =>
    values!.map((entry) => (entry.recordId === recordId ? {...entry, value} : entry));
  const messages = (ops: readonly unknown[]) => checkStream(ops).map((violation) => violation.rule + ': ' + violation.message);

  test('a readback that says it matches is contradicted by a value it read', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    ops[index] = {...readback, read: withRead(readback.read, 'enr-9', 'active') as typeof readback.read};
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /readback says it matches the write set, but the readback reads enrollment enr-9 status as "active" where the write set has "removed"/);
  });

  test('a readback that says it does not match while its values match is contradicted', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    ops[index] = {...readback, matches: false};
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /readback says it does not match, but every write reads its new value/);
  });

  test('a readback without values cannot meet readback-matches or controls-unchanged', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    const {read: _read, changed: _changed, ...bare} = readback;
    ops[index] = bare;
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'contradicted-by-stream']);
    assert.match(messages(ops).join('\n'), /T06\.readback-matches was checked met, but the readback at gate gate-1 carries no values to compare with the write set/);
    assert.match(messages(ops).join('\n'), /T06\.c2 was checked met, but the readback at gate gate-1 carries no values to compare with the controls/);
  });

  test('controls-unchanged needs controls declared before the write', () => {
    const ops = sampleStream();
    const [index, gate] = at(ops, 'gate.requested');
    const {controls: _controls, ...bare} = gate;
    ops[index] = bare;
    // The criterion reads the gate's own values; the carry rule holds the gate to the controls
    // the stage carried (ADR 0015), one violation per carried control left out.
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'carry-matches-source', 'carry-matches-source', 'carry-matches-source']);
    assert.match(messages(ops)[0]!, /gate gate-1 declared no controls before the write/);
  });

  test('a control that changed contradicts controls-unchanged, though the change log missed it', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    ops[index] = {...readback, read: withRead(readback.read, 'enr-1', 'removed') as typeof readback.read};
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /control enrollment enr-1 status was "active" and the readback reads "removed"/);
  });

  test('a place changed outside the write set contradicts controls-unchanged, though no control shows it', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    ops[index] = {...readback, changed: [...readback.changed!, {recordId: 'acc-77', object: 'account', field: 'status'}]};
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /the readback shows account acc-77 status changed, outside the write set/);
  });

  test('a readback that does not say what the write changed cannot meet controls-unchanged', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    const {changed: _changed, ...bare} = readback;
    ops[index] = bare;
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /the readback did not say what the write changed/);
  });

  test('a replay that says it agrees is contradicted by a value it replayed', () => {
    const ops = sampleStream();
    const [index, gate] = at(ops, 'gate.requested');
    ops[index] = {...gate, replay: {...gate.replay, read: withRead(gate.replay.read, 'enr-19', 'active') as typeof gate.replay.read}};
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /replay says it agrees with the preview, but the replay reads enrollment enr-19 status as "active"/);
  });

  test('a replay that changed a place outside the write set disagrees with its preview', () => {
    const ops = sampleStream();
    const [index, gate] = at(ops, 'gate.requested');
    ops[index] = {...gate, replay: {...gate.replay, changed: [...gate.replay.changed!, {recordId: 'enr-1', object: 'enrollment', field: 'status'}]}};
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /the replay shows enrollment enr-1 status changed, outside the write set/);
  });

  test('a replay that says it disagrees while its values agree is contradicted', () => {
    const ops = sampleStream();
    const [index, gate] = at(ops, 'gate.requested');
    ops[index] = {...gate, replay: {...gate.replay, agrees: false}};
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /replay says it disagrees with the preview, but its values agree with it/);
  });

  test('a replay without values cannot meet preview-replay-agree', () => {
    const ops = sampleStream();
    const [index, gate] = at(ops, 'gate.requested');
    const {read: _read, changed: _changed, ...bare} = gate.replay;
    ops[index] = {...gate, replay: bare};
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /the replay at gate gate-1 carries no values to compare with the preview/);
  });

  test('a write set applied in part is not the write its approval allowed', () => {
    const ops = sampleStream();
    const [index, applied] = at(ops, 'write.applied');
    ops[index] = {...applied, applied: applied.applied - 1};
    assert.deepEqual(rules(ops), ['unbound-write', 'contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /Gate gate-1 approved a write set of 4 writes; 3 were applied/);
  });

  test('a gate and its values name each place once, and a control is never a written place', () => {
    const ops = sampleStream();
    const [index, gate] = at(ops, 'gate.requested');
    const write = gate.preview.writes[0]!;
    const plant = (op: unknown) => {
      const planted = [...ops];
      planted[index] = op as CoreOp;
      return rules(planted)[0];
    };
    assert.equal(plant({...gate, controls: [...gate.controls!, {recordId: write.recordId, object: write.object, field: write.field, value: write.before, why: 'x'}]}), 'invalid-op');
    assert.equal(plant({...gate, controls: [...gate.controls!, gate.controls![0]!]}), 'invalid-op');
    assert.equal(plant({...gate, preview: {writes: [...gate.preview.writes, write]}}), 'invalid-op');
    assert.equal(plant({...gate, preview: {writes: [{...write, after: write.before}, ...gate.preview.writes.slice(1)]}}), 'invalid-op');
    assert.equal(plant({...gate, replay: {...gate.replay, read: [...gate.replay.read!, gate.replay.read![0]!]}}), 'invalid-op');
  });

  // The contract review of P2-A (review/p2a-contract-review.md).
  test('a gate is read back once: a second readback cannot replace a failing one (review H1)', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    // The first readback finds a write that did not land, and says so; a clean one follows.
    const failing = {...readback, matches: false, read: withRead(readback.read, 'enr-2', 'active') as typeof readback.read};
    ops.splice(index, 0, failing);
    const found = messages(ops);
    assert.deepEqual(rules(ops), ['duplicate-definition', 'contradicted-by-stream'], found.join('\n'));
    assert.match(found[0]!, /^duplicate-definition: Gate gate-1 was already read back; a write is read back once\./);
    assert.match(found[1]!, /T06\.readback-matches was checked met, but the readback at gate gate-1 did not match/);
  });

  test('a change log that does not show the writes cannot show what else changed (review M1)', () => {
    for (const keep of [(changed: unknown[]) => [], (changed: unknown[]) => changed.slice(1)]) {
      const ops = sampleStream();
      const [index, readback] = at(ops, 'readback.checked');
      ops[index] = {...readback, changed: keep(readback.changed!) as typeof readback.changed};
      assert.deepEqual(rules(ops), ['contradicted-by-stream']);
      assert.match(messages(ops)[0]!, /T06\.c2 was checked met, but the readback's change log does not show the write at enrollment enr-\d+ status, so it cannot show what else changed/);
    }
  });

  test('a replay whose change log omits a write disagrees with its preview (review M1)', () => {
    const ops = sampleStream();
    const [index, gate] = at(ops, 'gate.requested');
    ops[index] = {...gate, replay: {...gate.replay, changed: gate.replay.changed!.slice(1)}};
    assert.deepEqual(rules(ops), ['contradicted-by-stream', 'contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /replay says it agrees with the preview, but the replay's change log does not show the write at enrollment enr-\d+ status/);
  });

  test('a difference names its place, the object included (review L2)', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    const failing = (difference: object) => ({...readback, matches: false, differences: [difference], read: withRead(readback.read, 'enr-2', 'active') as typeof readback.read});
    ops[index] = failing({recordId: 'enr-2', field: 'status', expected: 'removed', actual: 'active'}) as CoreOp;
    assert.equal(rules(ops)[0], 'invalid-op');
    ops[index] = failing({recordId: 'enr-2', object: 'enrollment', field: 'status', expected: 'removed', actual: 'active'}) as CoreOp;
    assert.ok(!rules(ops).includes('invalid-op'), messages(ops).join('\n'));
  });

  test('a readback counts the writes it read, and a replay at least the records it writes (review L3)', () => {
    const ops = sampleStream();
    const [index, readback] = at(ops, 'readback.checked');
    ops[index] = {...readback, checked: 100};
    assert.deepEqual(rules(ops), ['contradicted-by-stream']);
    assert.match(messages(ops)[0]!, /Gate gate-1's readback says it checked 100 writes, but it read 4 of them\./);

    const replayed = sampleStream();
    const [at2, gate] = at(replayed, 'gate.requested');
    // The preview writes four places on three enrollments, so a replay that covered two
    // records is short of what the preview writes.
    replayed[at2] = {...gate, replay: {...gate.replay, replayed: 2}};
    assert.deepEqual(rules(replayed), ['contradicted-by-stream']);
    assert.match(messages(replayed)[0]!, /Gate gate-1's replay says it replayed 2 records, but its preview writes to 3\./);
  });

  test('the sample gate is clean: values read, controls held, nothing changed outside, one write approved', () => {
    assert.deepEqual(checkStream(sampleStream()), []);
  });
});

// P2-B's checkpoint: A05's done-when needs the recovery path shown, and the stream carried the
// way back only as prose. A gate that writes records carries it as writes too, and the schema
// holds them to the exact inverse of the preview, so the canvas shows the recovery path value by
// value without computing one.
describe('the way back as writes', () => {
  type Write = OpNamed<'gate.requested'>['preview']['writes'][number];
  const inverse = (writes: readonly Write[]): Write[] => writes.map(({before, after, ...place}) => ({...place, before: after, after: before}));
  const withWayBack = (change: (writes: Write[]) => Write[]): CoreOp[] => {
    const ops = sampleStream();
    const [index, gate] = find(ops, 'gate.requested');
    ops[index] = {...gate, wayBackWrites: {writes: change(inverse(gate.preview.writes))}};
    return ops;
  };
  const refused = (ops: CoreOp[]): string => {
    const violations = checkStream(ops);
    const [gateAt] = find(sampleStream(), 'gate.requested');
    assert.deepEqual(violations.filter((violation) => violation.rule === 'invalid-op').map((violation) => violation.index), [gateAt]);
    return violations.find((violation) => violation.rule === 'invalid-op')!.message;
  };

  test('a gate carries its way back as the exact inverse of its preview, in any order', () => {
    assert.deepEqual(checkStream(withWayBack((writes) => writes)), []);
    assert.deepEqual(checkStream(withWayBack((writes) => [...writes].reverse())), []);
    const ops = sampleStream();
    const [, gate] = find(ops, 'gate.requested');
    assert.deepEqual(gate.wayBackWrites, {writes: inverse(gate.preview.writes)}, 'the sample gate shows its recovery path');
  });

  test('a way back that leaves a write in place is refused', () => {
    assert.match(refused(withWayBack((writes) => writes.slice(1))), /The way back does not undo the write at enrollment enr-\d+ status\./);
  });

  test('a way back that writes a place the preview does not write is refused', () => {
    const stray: Write = {recordId: 'acc-77', object: 'account', field: 'status', before: 'customer', after: 'prospect'};
    assert.match(refused(withWayBack((writes) => [...writes, stray])), /The way back writes account acc-77 status, which the preview does not write\./);
  });

  test('a way back that does not restore the value before is refused', () => {
    const wrong = withWayBack((writes) => writes.map((write, at) => (at === 0 ? {...write, after: 'paused'} : write)));
    assert.match(refused(wrong), /The way back at enrollment enr-\d+ status goes from "removed" to "paused"; it must go from "removed" back to "active"\./);
  });
});
