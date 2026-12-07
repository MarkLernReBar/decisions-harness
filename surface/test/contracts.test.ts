import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {LibraryJob} from '../src/contracts/library.ts';
import {
  CHECKED_BY, CoreOp, Criterion, Digest, GENERIC_CHECKS, PAYLOAD_REGION_KINDS, PLAIN_REGION_KINDS, REGION_KINDS_BY_SHAPE,
  LABEL_MAX, RegionSpec, SHAPE_CHECKS, SHARED_REGION_KINDS, SHAPES, SOURCE_STRING_MAX, SteeringControl,
} from '../src/contracts/stream.ts';

describe('region kinds', () => {
  test('every shape and shared kind is either a payload kind or a plain kind, exactly once', () => {
    const declared = [...Object.values(REGION_KINDS_BY_SHAPE).flat(), ...SHARED_REGION_KINDS].sort();
    const covered = [...PAYLOAD_REGION_KINDS, ...PLAIN_REGION_KINDS].sort();
    assert.deepEqual(covered, declared);
    assert.equal(new Set(covered).size, covered.length);
  });

  test('a ledger needs its fields and total; a plain kind opens with its title alone', () => {
    assert.equal(RegionSpec.safeParse({regionId: 'ledger', kind: 'ledger', title: 'Screen'}).success, false);
    assert.equal(RegionSpec.safeParse({regionId: 'ledger', kind: 'ledger', title: 'Screen', fields: ['Company'], total: 3}).success, true);
    assert.equal(RegionSpec.safeParse({regionId: 'gate', kind: 'gate', title: 'Approve'}).success, true);
    assert.equal(RegionSpec.safeParse({regionId: 'gate', kind: 'gate', title: 'Approve', fields: ['x']}).success, false);
    assert.equal(RegionSpec.safeParse({regionId: 'x', kind: 'sparkles', title: 'Nope'}).success, false);
  });
});

// Regression (adapter review F4): real prototype events carried a 347-character column header,
// a 600-character record key and a 356-character owner header, and the contract refused them.
describe('strings copied from a source', () => {
  const long = (length: number) => 'x'.repeat(length);
  const ledger = (field: string, key: string) => RegionSpec.safeParse({
    regionId: 'ledger', kind: 'ledger', title: 'Screen', fields: [field], total: 1, slots: [{index: 0, key, cells: ['a']}],
  }).success;

  test('a record key or column header is bounded only by its source', () => {
    assert.equal(ledger(long(347), long(600)), true);
    assert.equal(ledger(long(SOURCE_STRING_MAX), long(SOURCE_STRING_MAX)), true);
    assert.equal(ledger(long(SOURCE_STRING_MAX + 1), 'Acme'), false);
    assert.equal(ledger('Company', long(SOURCE_STRING_MAX + 1)), false);
    assert.equal(ledger('Company', ''), false);
    assert.equal(SteeringControl.safeParse({id: 'unassigned-first', label: 'Unassigned first', field: long(356), state: 'blank'}).success, true);
    const handoff = {op: 'handoff.prepared', handoffId: 'h', stageId: 's', recipients: ['the sender'], summary: 'Rows to withhold.', regionId: 'ledger', by: {kind: 'code'}};
    assert.equal(CoreOp.safeParse({...handoff, outcomes: ['Withhold'], keys: [long(600)]}).success, true);
  });

  test('a decided label is bounded as the producer clips a decided cell', () => {
    const resolved = (label: string) => CoreOp.safeParse({
      op: 'rows.resolved', regionId: 'ledger', by: {kind: 'code'}, processed: 1, total: 1, tally: [{outcome: label, count: 1}],
      rows: [{index: 0, key: 'L-600', cells: ['L-600', label], sources: ['crm'], disposition: label}],
    }).success;
    assert.equal(resolved(long(LABEL_MAX)), true);
    assert.equal(resolved(long(LABEL_MAX + 1)), false);
  });
});

describe('criteria', () => {
  const criterion = (shape: string, kind: string, extra: object = {}) =>
    Criterion.safeParse({id: 'c-1', text: 'Stated by the partner.', shape, check: {kind, ...extra}, source: 'library', basis: 'partner'});

  test('a shape runs only its own checks and the generic ones', () => {
    for (const shape of SHAPES) {
      for (const kind of SHAPE_CHECKS[shape]) assert.equal(criterion(shape, kind).success, true, shape + ' ' + kind);
      assert.equal(criterion(shape, 'operator-attests', {statement: 'A person confirms it'}).success, true);
    }
    assert.equal(criterion('screen', 'readback-matches').success, false);
    assert.equal(criterion('communicate', 'counts-reconcile').success, false);
  });

  test('a library criterion says whether the partner stated it or its shape requires it, and only a library criterion does', () => {
    const base = {id: 'c-1', text: 'Counts reconcile to the supplied list.', shape: 'screen', check: {kind: 'counts-reconcile'}};
    assert.equal(Criterion.safeParse({...base, source: 'library'}).success, false);
    assert.equal(Criterion.safeParse({...base, source: 'library', basis: 'partner'}).success, true);
    assert.equal(Criterion.safeParse({...base, source: 'library', basis: 'shape'}).success, true);
    assert.equal(Criterion.safeParse({...base, source: 'library', basis: 'stated'}).success, false);
    assert.equal(Criterion.safeParse({...base, source: 'drafted', basis: 'partner'}).success, false);
    assert.equal(Criterion.safeParse({...base, source: 'drafted'}).success, true);
    assert.equal(Criterion.safeParse({...base, source: 'operator'}).success, true);
    assert.equal(Criterion.safeParse({...base, source: 'operator', basis: 'shape'}).success, false);
  });

  test('every check kind has its checkers, and none of them is a generative model', () => {
    const kinds = [...new Set([...Object.values(SHAPE_CHECKS).flat(), ...GENERIC_CHECKS])].sort();
    assert.deepEqual(Object.keys(CHECKED_BY).sort(), kinds);
    for (const checkers of Object.values(CHECKED_BY)) assert.ok(!(checkers as readonly string[]).includes('generation'));
    assert.deepEqual(CHECKED_BY['operator-attests'], ['operator']);
  });
});

describe('digests', () => {
  test('a digest is sha256 and 64 hex digits', () => {
    assert.equal(Digest.safeParse('sha256:' + 'a'.repeat(64)).success, true);
    assert.equal(Digest.safeParse('sha256:' + 'A'.repeat(64)).success, false);
    assert.equal(Digest.safeParse('md5:' + 'a'.repeat(32)).success, false);
  });
});

describe('library jobs', () => {
  const job = {
    jobId: 'T02', persona: 'Tess', title: 'Screen a list before outreach', trigger: 'list',
    triggerText: 'A sender plans to load a sequence or campaign.',
    workText: 'Screen every supplied record against suppression, ownership and open deals.',
    handoffText: 'Return the exclusions, holds and unchecked records to the sender.',
    doneWhenText: 'Counts reconcile to the supplied list and the sender knows which records to withhold and what could not be checked.',
    shapes: ['screen'], classification: 'auto',
    stages: [{stageId: 'screen', shape: 'screen', title: 'Screen the list', checks: ['c-reconcile', 'c-handoff', 'c-reasons']}],
    criteria: [
      {id: 'c-reconcile', text: 'Counts reconcile to the supplied list.', shape: 'screen', check: {kind: 'counts-reconcile'}, source: 'library', basis: 'partner'},
      {id: 'c-handoff', text: 'The records to withhold, and those that could not be checked, are prepared for the sender.', shape: 'screen', check: {kind: 'handoff-prepared', recipients: ['the sender']}, source: 'library', basis: 'partner'},
      {id: 'c-reasons', text: 'Every withheld or unchecked record has a reason and its receipts.', shape: 'screen', check: {kind: 'rows-reasoned'}, source: 'library', basis: 'shape'},
    ],
    anchors: [
      {criterionId: 'c-reconcile', from: 'doneWhen', clause: 'Counts reconcile to the supplied list'},
      {criterionId: 'c-handoff', from: 'doneWhen', clause: 'the sender knows which records to withhold'},
    ],
  };

  test('a well-formed job parses', () => {
    const parsed = LibraryJob.safeParse(job);
    assert.ok(parsed.success, parsed.success ? '' : parsed.error.message);
  });

  test('each criterion is checked by exactly one stage of its own shape', () => {
    assert.equal(LibraryJob.safeParse({...job, stages: [{...job.stages[0], checks: ['c-reconcile']}]}).success, false);
    assert.equal(LibraryJob.safeParse({...job, stages: [{...job.stages[0], shape: 'investigate'}]}).success, false);
  });

  test('a job cannot be closed by attestation alone, and its id belongs to its persona', () => {
    const attested = {...job, criteria: [{id: 'c-reconcile', text: 'A person says so', shape: 'screen', check: {kind: 'operator-attests', statement: 'Done'}, source: 'library'}], stages: [{...job.stages[0], checks: ['c-reconcile']}]};
    assert.equal(LibraryJob.safeParse(attested).success, false);
    assert.equal(LibraryJob.safeParse({...job, persona: 'Nadia'}).success, false);
  });

  test('the program includes the main shape', () => {
    assert.equal(LibraryJob.safeParse({...job, shapes: ['investigate', 'screen']}).success, false);
  });

  test("a partner criterion is anchored once in the partner's words; a shape's check is not", () => {
    const [reconcile, handoff] = job.anchors;
    assert.equal(LibraryJob.safeParse({...job, anchors: [handoff]}).success, false, 'a partner criterion without an anchor');
    assert.equal(LibraryJob.safeParse({...job, anchors: [...job.anchors, reconcile]}).success, false, 'a partner criterion anchored twice');
    assert.equal(LibraryJob.safeParse({...job, anchors: [...job.anchors, {criterionId: 'c-reasons', from: 'doneWhen', clause: 'what could not be checked'}]}).success, false, 'a shape check with an anchor');
    assert.equal(LibraryJob.safeParse({...job, anchors: [{...reconcile, clause: 'Counts reconcile to the CRM'}, handoff]}).success, false, 'a clause the partner did not write');
    assert.equal(LibraryJob.safeParse({...job, anchors: [reconcile, {...handoff, from: 'handoff'}]}).success, false, 'a clause from the wrong column');
    assert.equal(LibraryJob.safeParse({...job, anchors: [reconcile, {...handoff, from: 'handoff', clause: 'Return the exclusions, holds and unchecked records to the sender'}]}).success, true, 'a clause from the hand-off column');
    assert.equal(LibraryJob.safeParse({...job, anchors: [...job.anchors, {criterionId: 'c-ghost', from: 'doneWhen', clause: 'Counts reconcile'}]}).success, false, 'an anchor for no criterion');
  });

  test('a criterion in the library is a library criterion', () => {
    const drafted = {...job, criteria: job.criteria.map(({basis: _basis, ...criterion}) => ({...criterion, source: 'drafted'}))};
    assert.equal(LibraryJob.safeParse(drafted).success, false);
  });
});

// Canvas review (round 2, N2): two slots at one index gave two rows one place on the canvas.
describe('a ledger slot is a row\'s place', () => {
  const ledger = (slots: Array<{index: number; key: string}>) => RegionSpec.safeParse({
    regionId: 'ledger', kind: 'ledger', title: 'Screen', fields: ['Company'], total: 2,
    slots: slots.map((slot) => ({...slot, cells: [slot.key]})),
  });

  test('each index once, within the total', () => {
    assert.equal(ledger([{index: 0, key: 'Alder Freight'}, {index: 1, key: 'Alder Freight'}]).success, true, 'a repeat key at its own index is fine');
    const twice = ledger([{index: 0, key: 'Alder Freight'}, {index: 0, key: 'Brightwell Foods'}]);
    assert.equal(twice.success, false);
    assert.match(twice.error!.issues[0]!.message, /Two slots are row 0/);
    const past = ledger([{index: 2, key: 'Alder Freight'}]);
    assert.equal(past.success, false);
    assert.match(past.error!.issues[0]!.message, /Slot 2 is past the ledger's 2 rows/);
  });
});
