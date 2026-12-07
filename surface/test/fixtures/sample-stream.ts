// A complete job stream with honest producers, on the library's own programs: T02 screens a
// webinar list and finds three customers already in a sequence; the program grows library job
// T06, which traces how they got there, screens the fix against those known failures and new
// prospects, and applies it through a gate. Used by the boundary tests as the clean case and
// replayed by the canvas in development. Values are sample data; the harness produces real
// streams.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {JobLibrary, libraryProgram, type LibraryJob} from '../../src/contracts/library.ts';
import type {Control, CoreOp, FieldPlace, Producer, ReadValue, WriteSet} from '../../src/contracts/stream.ts';

const JEV = 'typesafe/jev-1.14-20261014';
export const producers = {
  extraction: {kind: 'extraction', model: JEV},
  decision: {kind: 'decision', model: JEV},
  code: {kind: 'code'},
  prose: {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'explanation'},
  operator: {kind: 'operator'},
} as const satisfies Record<string, Producer>;

export const library: readonly LibraryJob[] = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const fromLibrary = (jobId: string) => {
  const job = library.find((entry) => entry.jobId === jobId);
  if (!job) throw new Error('The library has no job ' + jobId + '.');
  return libraryProgram(job);
};

// The ids the tests change, by what they are.
export const ids = {
  stages: {match: 'T02.s1', name: 'T02.s2', trace: 'T06.s1', fixCheck: 'T06.s2', change: 'T06.s3'},
  criteria: {
    reconcile: 'T02.c1', sender: 'T02.c2', reasons: 'T02.c3', senderHas: 'T02.c4',
    caught: 'T06.c1', controls: 'T06.c2', affected: 'T06.c3', correction: 'T06.c4', cause: 'T06.cause-cited', fixCounts: 'T06.counts-reconcile',
    replay: 'T06.preview-replay-agree', readback: 'T06.readback-matches', approved: 'T06.exact-action-approved',
  },
  amendment: 'amend-t06',
  gate: 'gate-1',
  requests: {sender: 'ask-sender', correction: 'ask-correction'},
} as const;

const ROWS: ReadonlyArray<readonly [string, 'send' | 'customer' | 'deal' | 'unknown', string?]> = [
  ['Alder Freight', 'send'], ['Brightwell Foods', 'customer'], ['Cobalt Plastics', 'send'], ['Dunmore Tooling', 'send'],
  ['Elmstead Labs', 'unknown', 'No domain in the list; two accounts share this name'], ['Fairhaven Metals', 'deal', 'Open deal in Negotiation'],
  ['Granite Ridge Manufacturing', 'send'], ['Harrow & Pike', 'send'], ['Ironvale Castings', 'customer'], ['Juniper Packaging', 'send'],
  ['Kestrel Robotics', 'send'], ['Lakeshore Polymers', 'send'], ['Marlow Fasteners', 'send'], ['Northgate Coatings', 'deal', 'Open deal in Proposal'],
  ['Oakline Pumps', 'send'], ['Pinecrest Molding', 'send'], ['Quarry Lane Steel', 'unknown', 'Domain not found in the CRM or enrichment'],
  ['Redfern Composites', 'send'], ['Saltmarsh Valves', 'customer'], ['Tidewater Gears', 'send'], ['Upland Extrusion', 'send'],
  ['Westbrook Bearings', 'send'], ['Yarrow Hydraulics', 'send'], ['Zephyr Instruments', 'send'],
];
// T02.s1's dispositions, spelled as its screen policy gives them (library/stage-configs.json):
// a hand-off part names a ledger's outcomes exactly as the ledger labels them.
const OUTCOME = {
  send: {label: 'send', reason: 'No customer, open deal or opt-out found'},
  customer: {label: 'withhold', reason: 'Customer, already enrolled in Webinar follow-up'},
  deal: {label: 'hold', reason: ''},
  unknown: {label: "can't check", reason: ''},
} as const;

const EVENTS = [
  {when: '2024–2025', source: 'CRM', text: 'Brightwell, Ironvale and Saltmarsh become customers', record: 'accounts'},
  {when: 'Nov 20', source: 'Marketing automation', text: 'Rule “Webinar follow-up” created: enroll every registrant', record: 'rule-webinar-follow-up'},
  {when: 'Dec 2', source: 'Webinar platform', text: 'Brightwell, Ironvale and Saltmarsh register', record: 'registrations'},
  {when: 'Dec 2', source: 'Sequencer', text: 'The rule enrolls all three without reading customer status', record: 'enrollment-log'},
  {when: 'Dec 3', source: 'Sequencer', text: 'First email scheduled for Dec 10; nothing sent yet', record: 'schedule'},
] as const;

// The explanation names each event it rests on, and cites an event only in the word that names it.
const STORY = 'Three current customers registered [ev-3] for the webinar on Dec 2. The Webinar follow-up rule [ev-2], created on Nov 20, '
  + 'enrolls every registrant and never reads customer status, so they were enrolled [ev-4] with the prospects. Nothing has gone '
  + 'out: the first email [ev-5] is scheduled for Dec 10.';
const EVENT_MARK = /ev-[0-9]+/g;

export const digestOf = (value: unknown): string => 'sha256:' + createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function sampleStream(): CoreOp[] {
  const {extraction, decision, code, prose, operator} = producers;
  const {stages, criteria} = ids;
  const t02 = fromLibrary('T02');
  const t06 = fromLibrary('T06');
  const ops: CoreOp[] = [];
  const customers = ROWS.flatMap((row, index) => (row[1] === 'customer' ? [index] : []));
  const prospects = ROWS.flatMap((row, index) => (row[1] === 'send' ? [index] : [])).slice(0, 3);
  const checked = (criterionId: string, note: string, evidence: Array<{sourceId: string; recordId?: string}>): CoreOp =>
    ({op: 'criterion.checked', criterionId, met: true, evidence, note, by: code});

  ops.push({
    op: 'job.framed',
    frame: {
      jobId: 'job-t02-0001', tenantId: 'tenant-sample', trigger: 'list',
      request: "Screen the webinar list before Thursday's follow-up. Hold anyone who is already a customer or has an open deal.",
      material: [{id: 'webinar-registrants', title: 'webinar-registrants.csv', kind: 'file', rows: 24}],
      libraryJob: 'T02',
      doneWhen: t02.criteria,
    },
    by: extraction,
  });
  ops.push({
    op: 'program.set',
    program: {programId: 'program-t02', source: 'library', libraryJob: 'T02', stages: t02.stages},
    reason: 'Matches library job T02, screen a list before outreach.',
    by: decision,
  });

  // T02.s1: match the list against customers, deals and touches.
  ops.push({op: 'stage.started', stageId: stages.match, status: 'Matching 24 names against 3,112 accounts', estimateMs: 6000, by: code});
  ops.push({
    op: 'region.opened', stageId: stages.match,
    region: {
      regionId: 'ledger', kind: 'ledger', title: 'Screen · 24 registrants', fields: ['Company', 'Disposition', 'Reason'], total: 24,
      slots: ROWS.map((row, index) => ({index, key: row[0], cells: [row[0], '', '']})),
      decisionFields: {record: 'Company', outcome: 'Disposition'},
      outcomes: [
        {label: 'exclude', tone: 'hold'}, {label: 'withhold', tone: 'hold'}, {label: 'hold', tone: 'hold'},
        {label: 'reassign', tone: 'hold'}, {label: 'send', tone: 'clear'}, {label: "can't check", tone: 'unknown'},
      ],
    },
    by: code,
  });
  const tally = new Map<string, number>();
  ROWS.forEach(([name, kind, special], index) => {
    const outcome = OUTCOME[kind];
    const reason = special ?? outcome.reason;
    ops.push({op: 'progress', regionId: 'ledger', done: index, total: 24, unit: 'records', current: {index, key: name}, by: code});
    tally.set(outcome.label, (tally.get(outcome.label) ?? 0) + 1);
    ops.push({
      op: 'rows.resolved', regionId: 'ledger',
      rows: [{
        index, key: name, cells: [name, outcome.label, reason], sources: ['webinar-registrants', 'crm-accounts'],
        disposition: outcome.label, reason,
        receipts: [{sourceId: 'webinar-registrants', recordId: name}, {sourceId: 'crm-accounts', recordId: name}],
      }],
      processed: index + 1, total: 24,
      tally: [...tally].map(([label, n]) => ({outcome: label, count: n})),
      by: decision,
    });
  });
  ops.push(checked(criteria.reconcile, "24 = 17 send + 3 withhold + 2 hold + 2 can't check", [{sourceId: 'webinar-registrants'}]));
  ops.push({op: 'stage.ended', stageId: stages.match, outcome: 'complete', ms: 5400, by: code});

  // T02.s2: name the exclusions, holds and unchecked rows for the sender.
  ops.push({op: 'stage.started', stageId: stages.name, status: 'Naming 5 rows not to send and 2 unchecked rows', by: code});
  ops.push(checked(criteria.reasons, "Each of the 7 withheld, held or can't-check rows has a reason and its receipts", [{sourceId: 'crm-accounts'}]));
  ops.push({
    op: 'handoff.prepared', handoffId: 'withhold-list', stageId: stages.name, recipients: ['the sender'],
    summary: "Withhold 3 customers, hold 2 open deals and check 2 by hand before Thursday's follow-up; each row carries its reason and records.",
    regionId: 'ledger', outcomes: ['exclude', 'withhold', 'hold', 'reassign', "can't check"], keys: ROWS.filter((row) => row[1] !== 'send').map((row) => row[0]), by: code,
  });
  ops.push(checked(criteria.sender, 'The withhold list is prepared for the sender; nothing was sent', [{sourceId: 'webinar-registrants'}]));
  ops.push({
    op: 'input.requested', requestId: ids.requests.sender, stageId: stages.name, criterionId: criteria.senderHas, kind: 'attest',
    prompt: 'Return the exclusions, holds and unchecked records to the sender, then confirm the sender has them.', by: code,
  });
  ops.push({
    op: 'criterion.checked', criterionId: criteria.senderHas, met: true, evidence: [],
    note: 'Returned to the sender in the campaign thread.', requestId: ids.requests.sender, by: operator,
  });
  ops.push({op: 'stage.ended', stageId: stages.name, outcome: 'complete', by: code});

  ops.push({
    op: 'program.amended', amendmentId: ids.amendment, after: stages.name, source: 'library', libraryJob: 'T06',
    stages: t06.stages, criteria: t06.criteria,
    reason: 'Three withheld customers are already enrolled in the Webinar follow-up sequence (library job T06).',
    by: decision,
  });

  // T06.s1: trace the customers' path through history.
  ops.push({op: 'stage.started', stageId: stages.trace, status: 'Reading CRM history, webinar registrations and the sequence log', by: code});
  ops.push({
    op: 'region.opened', stageId: stages.trace,
    region: {regionId: 'timeline', kind: 'timeline', title: 'How did three customers enter Webinar follow-up?', subjects: customers.map((index) => ROWS[index]![0]), extent: {items: EVENTS.length}},
    by: code,
  });
  EVENTS.forEach((event, index) => {
    ops.push({
      op: 'event.placed', regionId: 'timeline',
      event: {eventId: 'ev-' + (index + 1), when: event.when, source: event.source, text: event.text, receipts: [{sourceId: event.source.toLowerCase().replace(/ /g, '-'), recordId: event.record}]},
      by: extraction,
    });
  });
  ops.push({op: 'divergence.marked', regionId: 'timeline', eventId: 'ev-4', note: 'The rule never reads customer status, so customers and prospects take the same path from here.', by: decision});
  // The cause is decided from the records: the rule's condition and the enrollment it made.
  ops.push({op: 'region.opened', stageId: stages.trace, region: {regionId: 'causes', kind: 'causes', title: 'Cause'}, by: code});
  ops.push({
    op: 'causes.ranked', regionId: 'causes',
    causes: [{
      causeId: 'cause-rule-condition',
      text: 'The Webinar follow-up rule enrolls every registrant; its condition never reads customer status, so the three customers were enrolled on Dec 2.',
      receipts: [{sourceId: 'sequencer', recordId: 'enrollment-log'}, {sourceId: 'marketing-automation', recordId: 'rule-webinar-follow-up', field: 'condition'}],
    }],
    by: code,
  });
  ops.push({op: 'region.opened', stageId: stages.trace, region: {regionId: 'why', kind: 'narrative', title: 'Why it happened', fields: ['explanation']}, by: code});
  for (const word of STORY.split(' ')) {
    ops.push({op: 'narrative.delta', regionId: 'why', field: 'explanation', text: word + ' ', cites: word.match(EVENT_MARK) ?? [], by: prose});
  }
  ops.push({op: 'narrative.done', regionId: 'why', field: 'explanation', by: prose});
  ops.push(checked(criteria.cause, 'The cause decided from the records cites the divergence event ev-4.', [{sourceId: 'sequencer', recordId: 'enrollment-log'}]));
  ops.push({op: 'stage.ended', stageId: stages.trace, outcome: 'complete', by: code});

  // T06.s2: screen the fixed rule against the known failures and new prospects.
  const fixRows = [...customers, ...prospects];
  ops.push({op: 'stage.started', stageId: stages.fixCheck, status: 'Running the fixed rule on 3 known failures and 3 prospects', by: code});
  ops.push({
    op: 'region.opened', stageId: stages.fixCheck,
    region: {
      regionId: 'fix-check', kind: 'ledger', title: 'Fixed rule · known failures and prospects', fields: ['Company', 'Result', 'Reason'], total: fixRows.length,
      slots: fixRows.map((row, index) => ({index, key: ROWS[row]![0], cells: [ROWS[row]![0], '', '']})),
      decisionFields: {record: 'Company', outcome: 'Result'},
      outcomes: [{label: 'send', tone: 'clear'}, {label: 'withhold', tone: 'hold'}],
    },
    by: code,
  });
  const fixTally = new Map<string, number>();
  const fixSettled: {itemId: string; value: string; receipts: {sourceId: string; recordId: string}[]}[] = [];
  fixRows.forEach((row, index) => {
    const name = ROWS[row]![0];
    const customer = ROWS[row]![1] === 'customer';
    const result = customer ? 'withhold' : 'send';
    const reason = customer ? 'Customer; the fixed rule reads customer status' : 'Prospect; enrolled as before';
    fixTally.set(result, (fixTally.get(result) ?? 0) + 1);
    ops.push({
      op: 'rows.resolved', regionId: 'fix-check',
      rows: [{index, key: name, cells: [name, result, reason], sources: ['crm-accounts', 'rule-webinar-follow-up'], disposition: result, reason,
        receipts: [{sourceId: 'crm-accounts', recordId: name}, {sourceId: 'sequencer', recordId: 'enr-' + (row + 1)}]}],
      processed: index + 1, total: fixRows.length,
      tally: [...fixTally].map(([label, n]) => ({outcome: label, count: n})),
      by: code,
    });
    fixSettled.push({itemId: name, value: result, receipts: [{sourceId: 'crm-accounts', recordId: name}, {sourceId: 'sequencer', recordId: 'enr-' + (row + 1)}]});
  });
  ops.push(checked(criteria.caught, 'All 3 known failures are not enrolled by the fixed rule, each with its reason.', [{sourceId: 'rule-webinar-follow-up'}]));
  ops.push(checked(criteria.fixCounts, '6 = 3 not enrolled + 3 enrolled', [{sourceId: 'crm-accounts'}]));
  ops.push({op: 'stage.ended', stageId: stages.fixCheck, outcome: 'complete', by: code});

  // T06.s3: apply the suppression through a gate and read it back.
  const preview: WriteSet = {
    writes: [
      ...customers.map((index) => ({recordId: 'enr-' + (index + 1), object: 'enrollment', field: 'status', before: 'active', after: 'removed'})),
      {recordId: 'enr-' + (customers[0]! + 1), object: 'enrollment', field: 'removedReason', before: null, after: 'Customer; the fixed rule reads customer status.'},
    ],
  };
  // The other 21 registrants keep their enrollment: the controls this write must leave as they
  // are. The replay on a copy and the readback both read every write and every control, and
  // the sandbox's change log names the places the write changed.
  const controls: Control[] = ROWS.map((_, index) => index)
    .filter((index) => !customers.includes(index))
    .map((index) => ({recordId: 'enr-' + (index + 1), object: 'enrollment', field: 'status', value: 'active', why: 'A registrant who is not a customer stays enrolled.'}));
  const read: ReadValue[] = [
    ...preview.writes.map(({recordId, object, field, after}) => ({recordId, object, field, value: after})),
    ...controls.map(({recordId, object, field, value}) => ({recordId, object, field, value})),
  ];
  const changed: FieldPlace[] = preview.writes.map(({recordId, object, field}) => ({recordId, object, field}));
  const digest = digestOf(preview);
  ops.push({op: 'stage.started', stageId: stages.change, status: 'Previewing the change and replaying the last 40 registrants', by: code});
  // What the change works on: the registrants the screen held back, and the ones it kept
  // eligible (ADR 0015). One operation per part, before the stage opens anything.
  ops.push({
    op: 'stage.carried', stageId: stages.change, as: 'targets', from: stages.fixCheck,
    take: {kind: 'rows', dispositions: ['withhold']},
    items: fixSettled.filter((item) => item.value === 'withhold'), by: code,
  });
  ops.push({
    op: 'stage.carried', stageId: stages.change, as: 'controls', from: stages.fixCheck,
    take: {kind: 'rows', dispositions: ['send']},
    items: fixSettled.filter((item) => item.value === 'send'), by: code,
  });
  ops.push({op: 'region.opened', stageId: stages.change, region: {regionId: 'writes', kind: 'write-set', title: 'Check customer status before enrolling', extent: {rows: preview.writes.length}}, by: code});
  ops.push({
    op: 'gate.requested', gateId: ids.gate, stageId: stages.change,
    action: {actionId: 'action-1', kind: 'record.write', destination: 'crm-sandbox/tenant-sample', summary: 'Remove 3 enrollments and add a customer check to the rule', digest},
    preview, replay: {agrees: true, replayed: 40, differences: [], read, changed},
    wayBack: "The rule's history keeps the previous version, and the preview lists every enrollment removed.",
    wayBackWrites: {writes: preview.writes.map(({before, after, ...place}) => ({...place, before: after, after: before}))},
    controls,
    by: code,
  });
  ops.push(checked(criteria.replay, 'The replay of the last 40 registrants matches the preview.', [{sourceId: 'crm-sandbox', recordId: 'replay-40'}]));
  ops.push({op: 'gate.answered', gateId: ids.gate, answer: 'approved', digest, by: operator});
  ops.push({op: 'write.applied', gateId: ids.gate, digest, applied: preview.writes.length, by: code});
  ops.push({op: 'readback.checked', gateId: ids.gate, matches: true, checked: preview.writes.length, differences: [], read, changed, by: code});
  ops.push(checked(criteria.readback, 'The sandbox readback matches all 4 writes.', [{sourceId: 'crm-sandbox', recordId: 'readback-1'}]));
  ops.push(checked(criteria.approved, 'The one write ran after approval of its exact action.', [{sourceId: 'crm-sandbox', recordId: 'action-1'}]));
  ops.push(checked(criteria.controls, 'The 21 other registrants keep their enrollment.', [{sourceId: 'crm-sandbox', recordId: 'readback-1'}]));
  ops.push({
    op: 'handoff.prepared', handoffId: 'affected', stageId: stages.change, recipients: ['Sales', 'CS'],
    summary: 'The 3 affected customers, the enrollments removed and the reason, for Sales and CS.',
    regionId: 'fix-check', outcomes: ['withhold'], keys: customers.map((index) => ROWS[index]![0]), by: code,
  });
  ops.push(checked(criteria.affected, 'The affected IDs, touches and exceptions are prepared for Sales and CS; nothing was sent.', [{sourceId: 'crm-sandbox', recordId: 'readback-1'}]));
  ops.push({
    op: 'input.requested', requestId: ids.requests.correction, stageId: stages.change, criterionId: criteria.correction, kind: 'attest',
    prompt: 'Confirm that anyone who received the earlier wrong answer now has the correction.', by: code,
  });
  ops.push({
    op: 'criterion.checked', criterionId: criteria.correction, met: true, evidence: [{sourceId: 'sequencer', recordId: 'schedule'}],
    note: 'No email went out before the fix (the first send was Dec 10), so no one received the wrong answer.', requestId: ids.requests.correction, by: operator,
  });
  ops.push({op: 'stage.ended', stageId: stages.change, outcome: 'complete', by: code});

  ops.push({
    op: 'job.ended', outcome: 'done',
    criteria: [...t02.criteria, ...t06.criteria].map((criterion) => ({criterionId: criterion.id, met: true})),
    by: code,
  });
  return ops;
}
