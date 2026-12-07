// ADR 0015: what a stage carries from an earlier stage's settled result. The contracts refuse
// a carry from a later stage, an empty selection and a producer other than code; the rule
// carry-matches-source holds every carried part to its config's take and holds a change's writes
// to the records its carried targets cite. The runtime resolves a take from the job session's own
// results, and a cause take carries only the records of the object it names.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {Op} from '../src/contracts/bridge.ts';
import type {Op as AnyOp} from '../src/contracts/bridge.ts';
import {checkStream} from '../src/contracts/boundary.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, carryItems} from '../server/runtime.ts';
import {readFileSync} from 'node:fs';

const CODE = {kind: 'code' as const};
const DIGEST = 'sha256:' + 'a'.repeat(64);

const configs = StageConfigs.parse({
  T06: {
    s1: {
      shape: 'screen',
      screen: {
        candidates: {kind: 'material-table', record: 'account', columns: {name: 'Company', domain: 'Domain'}},
        identity: {
          keys: [{kind: 'domain', settles: 'exact', check: 'exact-domain-match', onMultiple: 'unresolved'}],
          absent: 'missing-domain',
          noMatch: 'no-account-found',
        },
        checks: [{kind: 'customer', disposition: 'withhold'}],
        fallback: 'send',
        cantCheck: "can't check",
      },
    },
    s2: {
      shape: 'change',
      carry: [
        {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['withhold']}},
        {as: 'controls', from: 's1', take: {kind: 'rows', dispositions: ['send']}},
      ],
      change: {
        kind: 'enrollment-suppression',
        readback: 's2',
        wayBack: 'inverse-writes',
        targets: {kind: 'carried', part: 'targets', object: 'enrollment'},
        controls: {kind: 'carried', part: 'controls', object: 'enrollment'},
        writes: [{field: 'status', to: 'removed'}],
        why: 'The registrants the screen kept eligible stay enrolled.',
      },
    },
  },
});

// The rows the fixture's screen settles: Reg A is held back, Reg B stays eligible.
const row = (index: number, key: string, disposition: string, recordId: string, also: readonly string[] = []): AnyOp => Op.parse({
  op: 'rows.resolved',
  regionId: 'T06.s1-ledger',
  rows: [{index, key, cells: [key, disposition], sources: ['tenant'], disposition, reason: 'the screen decided it',
    receipts: [{sourceId: 'tenant', recordId}, ...also.map((id) => ({sourceId: 'tenant', recordId: id}))]}],
  processed: index + 1,
  total: 2,
  by: CODE,
});

const gate = (gateId: string, writes: {object: string; recordId: string; field: string; before: unknown; after: unknown}[], controls: {object: string; recordId: string; field: string; value: unknown; why: string}[]): AnyOp => Op.parse({
  op: 'gate.requested',
  gateId,
  stageId: 'T06.s2',
  action: {actionId: gateId, kind: 'record.write', destination: 'crm-sandbox/tenant-a', summary: 'Suppress the held-back enrollments.', digest: DIGEST},
  preview: {writes},
  replay: {agrees: true, replayed: writes.length, differences: [], read: [], changed: []},
  wayBack: 'The way back is the inverse write set.',
  controls,
  by: CODE,
});

// The fixture stream: a screen that settles two rows, then a change that carries them and
// writes one enrollment while holding the other.
function stream(over: {
  carried?: AnyOp[];
  ended?: AnyOp[];
  gates?: AnyOp[];
  write?: {object: string; recordId: string; field: string; before: unknown; after: unknown}[];
  controls?: {object: string; recordId: string; field: string; value: unknown; why: string}[];
  rows?: AnyOp[];
} = {}): AnyOp[] {
  const writes = over.write ?? [{object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'}];
  const controls = over.controls ?? [{object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active', why: 'The screen kept this registrant eligible.'}];
  const carried = over.carried ?? [
    Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
    Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
  ];
  return [
    Op.parse({op: 'job.framed', frame: {jobId: 'job-t06-carry', tenantId: 'tenant-a', trigger: 'message', request: 'Contain the outreach.', material: [], libraryJob: 'T06', doneWhen: [{id: 'T06.c1', text: 'Every record the fixed rule holds back has its reason and receipts.', shape: 'screen', check: {kind: 'rows-reasoned'}, source: 'library', basis: 'partner'}]}, by: CODE}),
    Op.parse({
      op: 'program.set',
      program: {
        programId: 'program-t06',
        source: 'library',
        libraryJob: 'T06',
        stages: [
          {stageId: 'T06.s1', shape: 'screen', title: 'Screen the registrants', regions: [], checks: []},
          {stageId: 'T06.s2', shape: 'change', title: 'Suppress the outreach', regions: [], checks: []},
        ],
      },
      reason: 'The operator chose library job T06.',
      by: CODE,
    }),
    Op.parse({op: 'stage.started', stageId: 'T06.s1', status: 'Screen the registrants', by: CODE}),
    Op.parse({op: 'region.opened', stageId: 'T06.s1', region: {regionId: 'T06.s1-ledger', kind: 'ledger', title: 'Registrants', fields: ['Company', 'Disposition'], total: 2, slots: [], decisionFields: {record: 'Company', outcome: 'Disposition'}, outcomes: []}, by: CODE}),
    ...(over.rows ?? [row(0, 'Reg A', 'withhold', 'enr-1'), row(1, 'Reg B', 'send', 'enr-2')]),
    Op.parse({op: 'stage.ended', stageId: 'T06.s1', outcome: 'complete', by: CODE}),
    Op.parse({op: 'stage.started', stageId: 'T06.s2', status: 'Suppress the outreach', by: CODE}),
    ...carried,
    ...(over.gates ?? [gate('gate-1', writes, controls)]),
    Op.parse({op: 'write.applied', gateId: 'gate-1', digest: DIGEST, applied: writes.length, by: CODE}),
    ...(over.ended ?? [Op.parse({op: 'stage.ended', stageId: 'T06.s2', outcome: 'complete', by: CODE})]),
    Op.parse({op: 'job.ended', outcome: 'stopped', criteria: [], reason: 'The fixture stops after the gate; the rule is what is under test.', by: CODE}),
  ];
}

const rules = (ops: readonly AnyOp[]): string[] =>
  [...new Set(checkStream(ops, {stageConfigs: configs}).filter((violation) => violation.rule === 'carry-matches-source'))].map((violation) => violation.message);

describe('the carried parts of a stage (ADR 0015)', () => {
  test('the fixture stream is clean', () => {
    assert.deepEqual(rules(stream()), []);
  });

  test('a carry from a stage that has not ended is refused', () => {
    // The screen is still running when the change carries its rows.
    const ops = stream();
    const ended = ops.findIndex((op) => op.op === 'stage.ended' && op.stageId === 'T06.s1');
    const messages = rules([...ops.slice(0, ended), ...ops.slice(ended + 1)]);
    assert.ok(messages.some((message) => /had not ended/.test(message)), messages.join(' | '));
  });

  test('a part the config does not declare is refused', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'exceptions', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
      ],
    });
    assert.ok(rules(ops).some((message) => /does not declare/.test(message)), rules(ops).join(' | '));
  });

  test('a declared part carried twice is refused', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
      ],
    });
    assert.ok(rules(ops).some((message) => /carried targets twice/.test(message)), rules(ops).join(' | '));
  });

  test('a declared part never carried is refused', () => {
    const ops = stream({
      carried: [Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE})],
    });
    assert.ok(rules(ops).some((message) => /declares part controls and never carried it/.test(message)), rules(ops).join(' | '));
  });

  test('a stage that carries nothing at all is held to its declared parts', () => {
    const ops = stream({carried: []});
    assert.ok(rules(ops).some((message) => /declares part targets and never carried it/.test(message)), rules(ops).join(' | '));
    assert.ok(rules(ops).some((message) => /declares part controls and never carried it/.test(message)), rules(ops).join(' | '));
  });

  test('an item the source did not settle is refused', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [
          {itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]},
          {itemId: 'Reg Z', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-9'}]},
        ], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
    });
    assert.ok(rules(ops).some((message) => /Reg Z.*did not settle/.test(message)), rules(ops).join(' | '));
  });

  test('a missing item is refused', () => {
    // The part takes both dispositions and only one row is carried.
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold', 'send']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
    });
    const messages = rules(ops);
    assert.ok(messages.some((message) => /Reg B.*out of part targets/.test(message)), messages.join(' | '));
  });

  test('an op whose take differs from its config\'s is refused', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
    });
    const messages = rules(ops);
    assert.ok(messages.some((message) => /carried targets taking rows with disposition send, which its configuration does not declare; it takes rows with disposition withhold/.test(message)), messages.join(' | '));
  });

  test('without the configs, an op whose items are not its take\'s selection is refused', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
        // A row the source never settled, carried with a take that does not select it either.
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'exceptions', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg Z', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-9'}]}], by: CODE}),
      ],
    });
    const found = [...new Set(checkStream(ops).filter((violation) => violation.rule === 'carry-matches-source'))].map((violation) => violation.message);
    assert.ok(found.some((message) => /Reg Z.*did not settle/.test(message)), found.join(' | '));
  });

  test('a stage.carried at or after its stage\'s first region.opened is refused', () => {
    const ops = stream();
    const at = ops.findIndex((op) => op.op === 'stage.carried');
    const region = ops.findIndex((op) => op.op === 'region.opened' && op.stageId === 'T06.s2');
    assert.equal(region, -1, 'the fixture opens no region in s2 before the carry');
    // The stage opens its table region first and carries afterwards.
    const opened = Op.parse({op: 'region.opened', stageId: 'T06.s2', region: {regionId: 'T06.s2-table-0', kind: 'table', title: 'Registrants', fields: ['Registrant'], extent: {rows: 1}}, by: CODE});
    const moved = [...ops.slice(0, at), opened, ...ops.slice(at)];
    const messages = [...new Set(checkStream(moved, {stageConfigs: configs}).filter((violation) => violation.rule === 'carry-matches-source'))].map((violation) => violation.message);
    assert.ok(messages.some((message) => /after its first region opened/.test(message)), messages.join(' | '));
  });

  test('a changed value is refused', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
    });
    assert.ok(rules(ops).some((message) => /Reg A.*and T06\.s1 settled it as "withhold"/.test(message)), rules(ops).join(' | '));
  });

  test('a receipt that is not the source\'s own is refused, down to its field', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1', field: 'status'}]}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
    });
    assert.ok(rules(ops).some((message) => /Reg A.*receipts that are not T06\.s1's own/.test(message)), rules(ops).join(' | '));
  });

  test('a write outside the carried targets is refused', () => {
    const ops = stream({write: [{object: 'enrollment', recordId: 'enr-2', field: 'status', before: 'active', after: 'removed'}], controls: []});
    assert.ok(rules(ops).some((message) => /gate-1 writes enrollment enr-2 status, which no carried target cites/.test(message)), rules(ops).join(' | '));
  });

  test('a target with no write is refused', () => {
    const ops = stream({
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [
          {itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]},
          {itemId: 'Reg C', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-3'}]},
        ], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
    });
    assert.ok(rules(ops).some((message) => /Gate gate-1 leaves carried target Reg C with no write/.test(message)), rules(ops).join(' | '));
  });

  test('a control the gate does not declare is refused', () => {
    const ops = stream({controls: []});
    assert.ok(rules(ops).some((message) => /Carried control Reg B is not among gate gate-1's controls/.test(message)), rules(ops).join(' | '));
  });


  test('a carried controls part is held to the gate even when no targets were carried', () => {
    // A stage that carries only its controls: the gate must still declare them (ADR 0015,
    // "this holds for a declared controls part whether or not targets was carried").
    const ops = stream({
      carried: [Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE})],
      controls: [],
    });
    const messages = rules(ops);
    assert.ok(messages.some((message) => /Carried control Reg B is not among gate gate-1's controls\./.test(message)), messages.join(' | '));
  });

  test('every gate the stage asks for is held to the carried targets', () => {
    // The stage previews, changes its plan and previews again; the second gate writes a record
    // no target cites.
    const second = gate('gate-2', [{object: 'enrollment', recordId: 'enr-7', field: 'status', before: 'active', after: 'removed'}], []);
    const ops = stream({gates: [gate('gate-1', [{object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'}], [{object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active', why: 'Held.'}]), second]});
    const messages = rules(ops);
    assert.ok(messages.some((message) => /gate-2 writes enrollment enr-7 status/.test(message)), messages.join(' | '));
    assert.ok(!messages.some((message) => /gate-1 writes/.test(message)), messages.join(' | '));
  });

  test('every gate writes every carried target', () => {
    // The first gate writes both targets; the second writes one. Each gate's preview is the
    // whole change (ADR 0015), so the second gate leaves Reg C without a write.
    const ops = stream({
      gates: [
        gate('gate-1', [
          {object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'},
          {object: 'enrollment', recordId: 'enr-3', field: 'status', before: 'active', after: 'removed'},
        ], [{object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active', why: 'Held.'}]),
        gate('gate-2', [{object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'}], [{object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active', why: 'Held.'}]),
      ],
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [
          {itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]},
          {itemId: 'Reg C', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-3'}]},
        ], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
    });
    assert.ok(rules(ops).some((message) => /Gate gate-2 leaves carried target Reg C with no write/.test(message)), rules(ops).join(' | '));
  });


  test('a target written on two records at the first gate is refused, naming that gate', () => {
    // The reviewer's probe: gate 1 writes one target on two records the item cites, gate 2
    // writes it on one. Each gate's preview is the whole change, so gate 1 is refused.
    const receipts = [{sourceId: 'tenant', recordId: 'enr-1'}, {sourceId: 'tenant', recordId: 'enr-9'}];
    const ops = stream({
      rows: [row(0, 'Reg A', 'withhold', 'enr-1', ['enr-9']), row(1, 'Reg B', 'send', 'enr-2')],
      carried: [
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts}], by: CODE}),
        Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}], by: CODE}),
      ],
      gates: [
        gate('gate-1', [
          {object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'},
          {object: 'enrollment', recordId: 'enr-9', field: 'status', before: 'active', after: 'removed'},
        ], [{object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active', why: 'Held.'}]),
        gate('gate-2', [{object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'}],
          [{object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active', why: 'Held.'}]),
      ],
    });
    const messages = rules(ops);
    assert.ok(messages.some((message) => /Gate gate-1 writes carried target Reg A on 2 records; a target is one record\./.test(message)), messages.join(' | '));
    assert.ok(!messages.some((message) => /Gate gate-2 writes carried target/.test(message)), messages.join(' | '));
  });

  test('a producer other than code is refused', () => {
    const ops = stream({
      carried: [Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}], by: {kind: 'decision', model: 'stub'}})],
    });
    const found = checkStream(ops, {stageConfigs: configs}).filter((violation) => violation.op === 'stage.carried');
    assert.ok(found.some((violation) => violation.rule === 'wrong-producer'), found.map((violation) => violation.rule).join(','));
    assert.ok(found.some((violation) => violation.rule === 'carry-matches-source'), found.map((violation) => violation.rule).join(','));
  });

  test('an empty selection is refused by the contract', () => {
    assert.throws(() => Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [], by: CODE}), /at least 1|Too small/i);
    assert.throws(() => Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Reg A', value: 'withhold', receipts: []}, {itemId: 'Reg A', value: 'withhold', receipts: []}], by: CODE}), /Duplicate id/);
  });

  test('a stage cannot carry from itself or from a later stage', () => {
    const self = JSON.parse(JSON.stringify(configs)) as typeof configs;
    self.T06!.s2!.carry = [{as: 'targets', from: 's2', take: {kind: 'rows', dispositions: ['withhold']}}];
    assert.throws(() => StageConfigs.parse(self), /carries only from a stage before it/);
    const later = JSON.parse(JSON.stringify(configs)) as typeof configs;
    later.T06!.s1!.carry = [{as: 'targets', from: 's2', take: {kind: 'rows', dispositions: ['withhold']}}];
    assert.throws(() => StageConfigs.parse(later), /carries only from a stage before it/);
    const notAStage = JSON.parse(JSON.stringify(configs)) as typeof configs;
    notAStage.T06!.s2!.carry = [{as: 'targets', from: 'the screen', take: {kind: 'rows', dispositions: ['withhold']}}];
    assert.throws(() => StageConfigs.parse(notAStage), /s<number>/);
    const twice = JSON.parse(JSON.stringify(configs)) as typeof configs;
    twice.T06!.s2!.carry = [
      {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['withhold']}},
      {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['send']}},
    ];
    assert.throws(() => StageConfigs.parse(twice), /declared twice/);
  });
});

describe('the runtime resolves every take from the session it settled (ADR 0015)', () => {
  const tenant = buildTenant('phase-1', 'tenant-a');
  const source = createTenantSource(tenant);
  const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
  const session = new JobSession('job-takes', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  const receipt = {sourceId: 'tenant', recordId: 'rec-1'};
  const step = {stepId: 'step-1', label: 'Enrolled', op: 'input', inputs: [], value: 3, baseline: 3, receipts: [receipt]};
  // The settled results of the earlier stage, as the engines leave them on the session.
  session.screens.set('T06.s1', {
    rows: [
      {index: 0, key: 'Reg A', cells: [], sources: [], disposition: 'withhold', reason: 'a customer', receipts: [receipt], by: {kind: 'code'}, checks: [], decidingRecordIds: ['rec-1'], identity: 'settled'},
      {index: 1, key: 'Reg B', cells: [], sources: [], disposition: 'send', reason: 'no check fired', receipts: [{sourceId: 'tenant', recordId: 'rec-2'}], by: {kind: 'code'}, checks: [], decidingRecordIds: ['rec-2'], identity: 'settled'},
    ],
    materialId: 'list', total: 2, fields: ['Registrant', 'Disposition'], outcomes: [], tally: [],
  });
  session.defines.set('T06.s1', {
    definitionId: 'def-1', fields: [], classes: [], effectiveFrom: '2026-01-01', effectiveTo: null,
    recordIds: ['rec-1'], terms: undefined,
    cases: [
      {caseId: 'case-1', label: 'A', facts: {}, receipts: [receipt], classId: 'expansion'},
      {caseId: 'case-2', label: 'B', facts: {}, receipts: [{sourceId: 'tenant', recordId: 'rec-2'}], classId: 'excluded'},
    ],
  } as never);
  session.measures.set('T06.s1', {
    stageId: 'T06.s1',
    figures: [{key: 'enrolled', label: 'Enrolled', value: 3, construction: [step as never]}],
  } as never);
  session.plans.set('scenario-1', {
    scenario: {steps: [step as never]}, stageId: 'T06.s1', criterionId: 'T06.c1', leaves: new Map(),
  } as never);
  session.gates.set('gate-1', {
    gateId: 'gate-1', stageId: 'T06.s1', writeSet: {writes: [{object: 'enrollment', recordId: 'rec-1', field: 'status', before: 'active', after: 'removed'}]},
    controls: [], digest: 'sha256:' + 'a'.repeat(64), replay: {agrees: true, replayed: 1, differences: []}, answer: 'approved', applied: 1,
    readback: {matches: true, checked: 1, differences: [], read: [], changed: []},
  } as never);

  test('rows come from the screen the earlier stage ran', () => {
    assert.deepEqual(carryItems(session, 'T06.s1', {kind: 'rows', dispositions: ['withhold']}).map((item) => [item.itemId, item.value]), [['Reg A', 'withhold']]);
    assert.deepEqual(carryItems(session, 'T06.s1', {kind: 'rows', dispositions: ['send']}).map((item) => item.receipts.map((entry) => entry.recordId)), [['rec-2']]);
    // Nothing when no row has the disposition the take names.
    assert.deepEqual(carryItems(session, 'T06.s1', {kind: 'rows', dispositions: ['exclude']}), []);
  });

  test('cases come from the definition the earlier stage classified', () => {
    const items = carryItems(session, 'T06.s1', {kind: 'cases', classes: ['expansion']});
    assert.deepEqual(items.map((item) => [item.itemId, item.value]), [['case-1', 'expansion']]);
    assert.deepEqual(items[0]!.receipts, [receipt]);
    assert.deepEqual(carryItems(session, 'T06.s1', {kind: 'cases', classes: ['recalculated']}), []);
  });

  test('figures come from the measure the earlier stage settled', () => {
    const items = carryItems(session, 'T06.s1', {kind: 'figures', keys: ['enrolled', 'never-settled']});
    assert.deepEqual(items.map((item) => [item.itemId, item.value]), [['enrolled', 3]]);
    assert.deepEqual(items[0]!.receipts, [receipt]);
  });

  test('steps come from the plan the earlier stage set', () => {
    const items = carryItems(session, 'T06.s1', {kind: 'steps', stepIds: ['step-1', 'step-2']});
    assert.deepEqual(items.map((item) => [item.itemId, item.value]), [['step-1', 3]]);
    assert.deepEqual(items[0]!.receipts, [receipt]);
  });

  test('writes come from the gate the readback confirmed', () => {
    const items = carryItems(session, 'T06.s1', {kind: 'writes'});
    assert.deepEqual(items.map((item) => [item.itemId, item.value]), [['enrollment:rec-1:status', 'removed']]);
    assert.deepEqual(items[0]!.receipts, [], 'a confirmed write carries no receipts');
    // A readback that did not match confirms nothing.
    const open = new JobSession('job-takes-open', 'cap', {
      tenant: source, tenantId: tenant.tenantId, library, configs,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {},
      now: () => 0,
    });
    open.gates.set('gate-2', {
      gateId: 'gate-2', stageId: 'T06.s1', writeSet: {writes: [{object: 'enrollment', recordId: 'rec-1', field: 'status', before: 'active', after: 'removed'}]},
      controls: [], digest: 'sha256:' + 'b'.repeat(64), replay: {agrees: true, replayed: 1, differences: []}, answer: 'approved', applied: 1,
      readback: {matches: false, checked: 1, differences: [], read: [], changed: []},
    } as never);
    assert.deepEqual(carryItems(open, 'T06.s1', {kind: 'writes'}), []);
    assert.deepEqual(carryItems(session, 'T06.s2', {kind: 'writes'}), [], 'a gate of another stage settles nothing here');
  });
});

describe('a change policy names its carried parts targets and controls (ADR 0015)', () => {
  test('a policy whose parts are named anything else is refused', () => {
    const other = JSON.parse(JSON.stringify(configs)) as typeof configs;
    (other.T06!.s2!.change as {targets: unknown; controls: unknown}).targets = {kind: 'carried', part: 'held', object: 'enrollment'};
    assert.throws(() => StageConfigs.parse(other), /targets/);
    (other.T06!.s2!.change as {targets: unknown; controls: unknown}).targets = {kind: 'carried', part: 'targets', object: 'enrollment'};
    (other.T06!.s2!.change as {targets: unknown; controls: unknown}).controls = {kind: 'carried', part: 'held', object: 'enrollment'};
    assert.throws(() => StageConfigs.parse(other), /controls/);
  });
});

describe('a cause take names one object (ADR 0015)', () => {
  const tenant = buildTenant('phase-1', 'tenant-a');
  const source = createTenantSource(tenant);
  const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
  const CAUSE_RECEIPTS: {sourceId: string; recordId: string; excerpt?: string}[] = [{sourceId: 'tenant', recordId: source.enrollments(tenant.tenantId)[0]!.id, excerpt: 'the enrollment'}];
  const account = source.accounts(tenant.tenantId)[0]!;
  const enrollment = source.enrollments(tenant.tenantId)[0]!;

  test('only the named object\'s records are carried', () => {
    const session = new JobSession('job-cause', 'cap', {
      tenant: source, tenantId: tenant.tenantId, library, configs,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {},
      now: () => 0,
    });
    // The cause cites the account that shows the waste and the enrollment it left in the sequence.
    session.causes.push({
      stageId: 'T06.s1',
      recordIds: [account.id, enrollment.id],
      receipts: [
        {sourceId: 'tenant', recordId: account.id, excerpt: 'the account the outreach went to'},
        {sourceId: 'tenant', recordId: enrollment.id, excerpt: 'the enrollment left active'},
      ],
    });
    const ofOne = carryItems(session, 'T06.s1', {kind: 'cause', object: 'enrollment'});
    assert.deepEqual(ofOne.map((item) => item.itemId), [enrollment.id]);
    assert.deepEqual(ofOne[0]!.receipts.map((receipt) => receipt.recordId), [enrollment.id]);
    const ofTheOther = carryItems(session, 'T06.s1', {kind: 'cause', object: 'account'});
    assert.deepEqual(ofTheOther.map((item) => item.itemId), [account.id]);
    // Nothing is carried when the cause cites no record of the named object.
    assert.deepEqual(carryItems(session, 'T06.s1', {kind: 'cause', object: 'product-event'}), []);
  });

  test('the checker refuses a cause-take item the top cause does not cite', () => {
    const made = StageConfigs.parse({
      T06: {
        s1: {shape: 'investigate', investigate: {
          subject: {record: 'account', from: {request: true}, match: 'name'},
          sources: [{kind: 'activity', of: ['subject']}],
          expectedPath: ['created', 'touched'],
          steps: [
            {step: 'created', source: 'activity', type: 'note'},
            {step: 'touched', source: 'activity', type: 'email'},
          ],
        }},
        s2: {
          shape: 'change',
          carry: [{as: 'targets', from: 's1', take: {kind: 'cause', object: 'enrollment'}}],
          change: {
            kind: 'enrollment-suppression', readback: 's2', wayBack: 'inverse-writes',
            targets: {kind: 'carried', part: 'targets', object: 'enrollment'},
            controls: {kind: 'carried', part: 'controls', object: 'enrollment'},
            writes: [{field: 'status', to: 'removed'}],
            why: 'The outreach stops.',
          },
        },
      },
    });
    const build = (items: {itemId: string; receipts: {sourceId: string; recordId: string; excerpt?: string; field?: string}[]}[]): AnyOp[] => [
      Op.parse({op: 'job.framed', frame: {jobId: 'job-t06-cause', tenantId: 'tenant-a', trigger: 'message', request: 'Contain the outreach.', material: [], libraryJob: 'T06', doneWhen: [{id: 'T06.c1', text: 'Every record the fixed rule holds back has its reason and receipts.', shape: 'screen', check: {kind: 'rows-reasoned'}, source: 'library', basis: 'partner'}]}, by: CODE}),
      Op.parse({
        op: 'program.set',
        program: {
          programId: 'program-t06',
          source: 'library',
          libraryJob: 'T06',
          stages: [
            {stageId: 'T06.s1', shape: 'investigate', title: 'Trace it', regions: [], checks: []},
            {stageId: 'T06.s2', shape: 'change', title: 'Suppress it', regions: [], checks: []},
          ],
        },
        reason: 'The operator chose library job T06.',
        by: CODE,
      }),
      Op.parse({op: 'stage.started', stageId: 'T06.s1', status: 'Trace it', by: CODE}),
      Op.parse({op: 'region.opened', stageId: 'T06.s1', region: {regionId: 'T06.s1-causes', kind: 'causes', title: 'Cause'}, by: CODE}),
      Op.parse({op: 'causes.ranked', regionId: 'T06.s1-causes', causes: [{causeId: 'cause-1', text: 'The rule left the enrollment active.', receipts: CAUSE_RECEIPTS}], by: CODE}),
      Op.parse({op: 'stage.ended', stageId: 'T06.s1', outcome: 'complete', by: CODE}),
      Op.parse({op: 'stage.started', stageId: 'T06.s2', status: 'Suppress it', by: CODE}),
      Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'cause', object: 'enrollment'}, items, by: CODE}),
      Op.parse({op: 'stage.ended', stageId: 'T06.s2', outcome: 'complete', by: CODE}),
      Op.parse({op: 'job.ended', outcome: 'stopped', criteria: [], reason: 'The fixture stops after the carry.', by: CODE}),
    ];
    const clean = checkStream(build([{itemId: enrollment.id, receipts: CAUSE_RECEIPTS}]), {stageConfigs: made})
      .filter((violation) => violation.rule === 'carry-matches-source');
    assert.deepEqual(clean.map((violation) => violation.message), []);
    const wrong = checkStream(build([{itemId: account.id, receipts: [{sourceId: 'tenant', recordId: account.id}]}]), {stageConfigs: made})
      .filter((violation) => violation.rule === 'carry-matches-source');
    assert.ok(wrong.some((violation) => /did not settle/.test(violation.message)), wrong.map((violation) => violation.message).join(' | '));
    // A cause take is held to the records the top cause cites, and to that cause's own receipts.
    const badReceipts = checkStream(build([{itemId: enrollment.id, receipts: [{sourceId: 'tenant', recordId: enrollment.id, excerpt: 'the enrollment', field: 'status'}]}]), {stageConfigs: made})
      .filter((violation) => violation.rule === 'carry-matches-source');
    assert.ok(badReceipts.some((violation) => /receipts that are not T06\.s1's own/.test(violation.message)), badReceipts.map((violation) => violation.message).join(' | '));
  });
});
describe('a change may write a member\'s related records (ADR 0015)', () => {
  // A repair of one account: the account itself and the later of its two work-items. The
  // targets name the related object the policy writes beside the member.
  const repairConfigs = (related?: {object: string; link: string}[]) => StageConfigs.parse({
    T06: {
      s1: {
        shape: 'screen',
        screen: {
          candidates: {kind: 'material-table', record: 'account', columns: {name: 'Company', domain: 'Domain'}},
          identity: {keys: [{kind: 'domain', settles: 'exact', check: 'exact-domain-match', onMultiple: 'unresolved'}], absent: 'missing-domain', noMatch: 'no-account-found'},
          checks: [{kind: 'customer', disposition: 'withhold'}],
          fallback: 'send',
          cantCheck: "can't check",
        },
      },
      s2: {
        shape: 'change',
        carry: [
          {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['withhold']}},
          {as: 'controls', from: 's1', take: {kind: 'rows', dispositions: ['send']}},
        ],
        change: {
          kind: 'enrollment-suppression',
          readback: 's2',
          wayBack: 'inverse-writes',
          targets: {kind: 'carried', part: 'targets', object: 'account', ...(related ? {related} : {})},
          controls: {kind: 'carried', part: 'controls', object: 'account'},
          writes: [{field: 'state', to: 'closed'}],
          why: 'The repair leaves every other work-item as it is.',
        },
      },
    },
  });

  const receipts = [{sourceId: 'tenant', recordId: 'acct-1'}, {sourceId: 'tenant', recordId: 'witem-3'}, {sourceId: 'tenant', recordId: 'witem-4'}];
  const repairStream = (writeRecord: string): AnyOp[] => stream({
    rows: [row(0, 'Halden Mills', 'withhold', 'acct-1', ['witem-3', 'witem-4']), row(1, 'Reg B', 'send', 'acct-2')],
    carried: [
      Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'targets', from: 'T06.s1', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Halden Mills', value: 'withhold', receipts}], by: CODE}),
      Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'controls', from: 'T06.s1', take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Reg B', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'acct-2'}]}], by: CODE}),
    ],
    gates: [gate('gate-1', [{object: 'work-item', recordId: writeRecord, field: 'state', before: 'open', after: 'closed'}],
      [{object: 'account', recordId: 'acct-2', field: 'ownerUserId', value: 'u-1', why: 'Held.'}])],
  });

  const carry = (ops: AnyOp[], configs: ReturnType<typeof repairConfigs>) =>
    [...new Set(checkStream(ops, {stageConfigs: configs}).filter((violation) => violation.rule === 'carry-matches-source'))].map((violation) => violation.message);

  test('a write on a related record is refused when the targets declare no related object', () => {
    const messages = carry(repairStream('witem-4'), repairConfigs());
    assert.ok(messages.some((message) => /Gate gate-1 writes work-item witem-4 state, which is not a account place/.test(message)), messages.join(' | '));
  });

  test('a write on a declared related record the target cites is clean', () => {
    assert.deepEqual(carry(repairStream('witem-4'), repairConfigs([{object: 'work-item', link: 'recordId'}])), []);
  });

  test('a write on a related record the target does not cite is refused', () => {
    const messages = carry(repairStream('witem-9'), repairConfigs([{object: 'work-item', link: 'recordId'}]));
    assert.ok(messages.some((message) => /Gate gate-1 writes work-item witem-9 state, which no carried target cites/.test(message)), messages.join(' | '));
  });
});

describe('a readback take carries what was read, not what was meant (ADR 0015)', () => {
  // A comparison stage reads what the change stage's readback checked: every place it read,
  // write places and control places alike, matching or not.
  const compareConfigs = StageConfigs.parse({
    T06: {
      s1: {
        shape: 'change',
        change: {
          kind: 'enrollment-suppression',
          readback: 's1',
          wayBack: 'inverse-writes',
          targets: {kind: 'carried', part: 'targets', object: 'enrollment'},
          controls: {kind: 'carried', part: 'controls', object: 'enrollment'},
          writes: [{field: 'status', to: 'removed'}],
          why: 'The registrants the screen kept eligible stay enrolled.',
        },
      },
      s2: {
        shape: 'screen',
        carry: [{as: 'published', from: 's1', take: {kind: 'readback'}}],
        screen: {
          candidates: {kind: 'material-table', record: 'account', columns: {name: 'Company', domain: 'Domain'}},
          identity: {keys: [{kind: 'domain', settles: 'exact', check: 'exact-domain-match', onMultiple: 'unresolved'}], absent: 'missing-domain', noMatch: 'no-account-found'},
          checks: [{kind: 'customer', disposition: 'withhold'}],
          fallback: 'send',
          cantCheck: "can't check",
        },
      },
    },
  });

  const read = [
    {object: 'enrollment', recordId: 'enr-1', field: 'status', value: 'removed'},
    {object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active'},
    {object: 'rule', recordId: 'rule-1', field: 'condition', value: 'every registrant'},
  ];

  // The stream: a change stage that wrote and read back (one place did not match), then a stage
  // that carries what the readback read.
  const compareStream = (items: {itemId: string; value?: unknown; receipts?: {sourceId: string; recordId?: string}[]}[]): AnyOp[] => [
    Op.parse({op: 'job.framed', frame: {jobId: 'job-t06-readback', tenantId: 'tenant-a', trigger: 'message', request: 'Contain the outreach.', material: [], libraryJob: 'T06', doneWhen: [{id: 'T06.c1', text: 'Every record the fixed rule holds back has its reason and receipts.', shape: 'screen', check: {kind: 'rows-reasoned'}, source: 'library', basis: 'partner'}]}, by: CODE}),
    Op.parse({op: 'program.set', program: {programId: 'program-t06', source: 'library', libraryJob: 'T06', stages: [
      {stageId: 'T06.s1', shape: 'change', title: 'Suppress the outreach', regions: [], checks: []},
      {stageId: 'T06.s2', shape: 'screen', title: 'Compare what was published', regions: [], checks: []},
    ]}, reason: 'The operator chose library job T06.', by: CODE}),
    Op.parse({op: 'stage.started', stageId: 'T06.s1', status: 'Suppress the outreach', by: CODE}),
    Op.parse({op: 'region.opened', stageId: 'T06.s1', region: {regionId: 'T06.s1-write-set', kind: 'write-set', title: 'Previewed writes', extent: {rows: 1}}, by: CODE}),
    Op.parse({op: 'gate.requested', gateId: 'gate-1', stageId: 'T06.s1',
      action: {actionId: 'gate-1', kind: 'record.write', destination: 'crm-sandbox/tenant-a', summary: 'Suppress the held-back enrollments.', digest: DIGEST},
      preview: {writes: [{object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'}]},
      replay: {agrees: true, replayed: 1, differences: [], read: [], changed: []},
      wayBack: 'The way back is the inverse write set.',
      controls: [{object: 'enrollment', recordId: 'enr-2', field: 'status', value: 'active', why: 'Held.'}],
      by: CODE}),
    Op.parse({op: 'gate.answered', gateId: 'gate-1', answer: 'approved', digest: DIGEST, by: {kind: 'operator'}}),
    Op.parse({op: 'write.applied', gateId: 'gate-1', digest: DIGEST, applied: 1, by: CODE}),
    // One place did not land: the readback reads all three and says it does not match.
    Op.parse({op: 'readback.checked', gateId: 'gate-1', matches: false, checked: 3,
      differences: [{object: 'enrollment', recordId: 'enr-1', field: 'status', expected: 'removed', actual: 'active'}],
      read, changed: [{object: 'enrollment', recordId: 'enr-1', field: 'status'}], by: CODE}),
    Op.parse({op: 'stage.ended', stageId: 'T06.s1', outcome: 'complete', by: CODE}),
    Op.parse({op: 'stage.started', stageId: 'T06.s2', status: 'Compare what was published', by: CODE}),
    Op.parse({op: 'stage.carried', stageId: 'T06.s2', as: 'published', from: 'T06.s1', take: {kind: 'readback'}, items, by: CODE}),
    Op.parse({op: 'stage.ended', stageId: 'T06.s2', outcome: 'complete', by: CODE}),
    Op.parse({op: 'job.ended', outcome: 'stopped', criteria: [], reason: 'The fixture stops after the carry.', by: CODE}),
  ];

  const settled = read.map((value) => ({itemId: value.object + ':' + value.recordId + ':' + value.field, value: value.value, receipts: []}));
  const carry = (ops: AnyOp[]) =>
    [...new Set(checkStream(ops, {stageConfigs: compareConfigs}).filter((violation) => violation.rule === 'carry-matches-source'))].map((violation) => violation.message);

  test('every place the readback read is carried, matching or not', () => {
    assert.deepEqual(carry(compareStream(settled)), []);
  });

  test('a carried item whose value differs from the value read is refused', () => {
    const wrong = settled.map((item, index) => (index === 0 ? {...item, value: 'active'} : item));
    const messages = carry(compareStream(wrong));
    assert.ok(messages.some((message) => /enrollment:enr-1:status as "active", and T06\.s1 settled it as "removed"/.test(message)), messages.join(' | '));
  });

  test('a carried item for a place the readback did not read is refused', () => {
    const extra = [...settled, {itemId: 'enrollment:enr-9:status', value: 'removed', receipts: []}];
    const messages = carry(compareStream(extra));
    assert.ok(messages.some((message) => /enrollment:enr-9:status as published, which T06\.s1 did not settle/.test(message)), messages.join(' | '));
  });

  test('the runtime carries every place its last readback read, with the values read', () => {
    const session = new JobSession('job-readback', 'cap', {
      tenant: createTenantSource(buildTenant('phase-1', 'tenant-a')), tenantId: 'tenant-a', library: [], configs: compareConfigs,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {},
      now: () => 0,
    });
    // Two gates: the first confirmed its writes, the second read three places and did not
    // match. The take carries the last readback's places.
    session.gates.set('gate-1', {
      gateId: 'gate-1', stageId: 'T06.s1', writeSet: {writes: [{object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'}]},
      controls: [], digest: 'sha256:' + 'a'.repeat(64), replay: {agrees: true, replayed: 1, differences: []}, answer: 'approved', applied: 1,
      readback: {matches: true, checked: 1, differences: [], read: [{object: 'enrollment', recordId: 'enr-1', field: 'status', value: 'removed'}], changed: []},
    } as never);
    session.gates.set('gate-2', {
      gateId: 'gate-2', stageId: 'T06.s1', writeSet: {writes: [{object: 'enrollment', recordId: 'enr-1', field: 'status', before: 'active', after: 'removed'}]},
      controls: [], digest: 'sha256:' + 'b'.repeat(64), replay: {agrees: true, replayed: 1, differences: []}, answer: 'approved', applied: 1,
      readback: {matches: false, checked: 3, differences: [], read, changed: []},
    } as never);
    assert.deepEqual(carryItems(session, 'T06.s1', {kind: 'readback'}), settled);
    // A stage whose gate never read back settles nothing, and the empty selection stops the job.
    assert.deepEqual(carryItems(session, 'T06.s2', {kind: 'readback'}), []);
  });
});
