// Two complete job streams for Phase 3, on the library's own programs (ADR 0012). N05 reconciles
// the operating book to Finance close: two figures built from their records, and a variance
// list whose differences add up to the gap, each with its cause or open question and its owner.
// N04 models a delayed hire: one construction evaluated for the submitted plan and for the moved
// start, a person moves the start again, and code recalculates both cases and the gap. Used by
// the boundary tests as the clean cases. The values are worked out here with plain arithmetic,
// not with the contract's evaluator, so the tests check the evaluator against them.
import {libraryProgram} from '../../src/contracts/library.ts';
import type {CaseStep, CaseValues, CoreOp, Series, Step} from '../../src/contracts/stream.ts';
import {library, producers} from './sample-stream.ts';

const fromLibrary = (jobId: string) => libraryProgram(library.find((entry) => entry.jobId === jobId)!);

export const measureIds = {
  stage: 'N05.s1',
  criteria: {owned: 'N05.c1', recomputes: 'N05.figure-recomputes'},
  regions: {figures: 'books', variance: 'variance'},
  figures: {book: 'operating-book', close: 'finance-close'},
  reconciliation: 'nov-variance',
} as const;

const input = (stepId: string, label: string, value: number, sourceId: string, recordId: string, field: string): Step =>
  ({stepId, label, op: 'input', inputs: [], value, receipts: [{sourceId, recordId, field}]});
const summed = (stepId: string, label: string, steps: readonly Step[]): Step =>
  ({stepId, label, op: 'sum', inputs: steps.map((step) => step.stepId), value: steps.reduce((total, step) => total + step.value, 0), receipts: []});

// The operating book's four deals and Finance's four booked lines, as of Nov 30.
const DEALS = [['opp-101', 'Harbor Freight renewal', 50000], ['opp-102', 'Alder Foods new logo', 30000], ['opp-103', 'Cobalt expansion', 20000], ['opp-104', 'Dunmore add-on', 10000]] as const;
const LINES = [['line-1', 'Harbor Freight', 45000], ['line-2', 'Alder Foods', 30000], ['line-4', 'Dunmore', 10000], ['line-5', 'Renewal, no deal named', 5000]] as const;

export function bookConstruction(): Step[] {
  const deals = DEALS.map(([id, label, amount]) => input(id, label, amount, 'crm', id, 'amount'));
  return [...deals, summed('book', 'Operating book, Nov 30', deals)];
}
export function closeConstruction(): Step[] {
  const lines = LINES.map(([id, label, amount]) => input(id, label, amount, 'finance-close', id, 'amount'));
  return [...lines, summed('close', 'Finance close, Nov 30', lines)];
}

export function measureStream(): CoreOp[] {
  const {extraction, decision, code} = producers;
  const n05 = fromLibrary('N05');
  const {stage, criteria, regions, figures} = measureIds;
  const book = bookConstruction();
  const close = closeConstruction();
  return [
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-n05-0001', tenantId: 'tenant-sample', trigger: 'schedule',
        request: 'Reconcile November\'s operating book to Finance close before the board pack. Rina\'s closed number is 90,000; leadership has 110,000.',
        material: [{id: 'finance-close', title: 'finance-close-nov.csv', kind: 'file', rows: 4}],
        libraryJob: 'N05',
        doneWhen: n05.criteria,
      },
      by: extraction,
    },
    {op: 'program.set', program: {programId: 'program-n05', source: 'library', libraryJob: 'N05', stages: n05.stages}, reason: 'Matches library job N05, reconcile the operating book to Finance close.', by: decision},
    {op: 'stage.started', stageId: stage, status: 'Reading 4 deals and 4 booked lines as of Nov 30', estimateMs: 2000, by: code},
    {op: 'region.opened', stageId: stage, region: {regionId: regions.figures, kind: 'figure', title: 'Operating book and Finance close, Nov 30'}, by: code},
    {op: 'region.opened', stageId: stage, region: {regionId: regions.variance, kind: 'reconciliation', title: 'Variance list'}, by: code},
    {op: 'figure.settled', regionId: regions.figures, key: figures.book, label: 'Operating book', value: 110000, unit: 'USD', asOf: '2026-11-30', construction: book, by: code},
    {op: 'figure.settled', regionId: regions.figures, key: figures.close, label: 'Finance close', value: 90000, unit: 'USD', asOf: '2026-11-30', construction: close, by: code},
    {
      op: 'reconciliation.settled', regionId: regions.variance, reconciliationId: measureIds.reconciliation, label: 'Operating book less Finance close',
      left: {key: figures.book, value: 110000}, right: {key: figures.close, value: 90000},
      differences: [
        {
          differenceId: 'opp-101-amount', label: 'Harbor Freight: the CRM amount is above the invoice', amount: 5000,
          construction: [
            input('crm', 'CRM amount', 50000, 'crm', 'opp-101', 'amount'),
            input('invoiced', 'Invoiced amount', 45000, 'finance-close', 'line-1', 'amount'),
            {stepId: 'gap', label: 'CRM less invoice', op: 'difference', inputs: ['crm', 'invoiced'], value: 5000, receipts: []},
          ],
          kind: 'data-error', cause: 'The CRM amount was not updated after the 10% discount on the invoice.',
          owner: 'Priya Shah, the deal owner', receipts: [{sourceId: 'crm', recordId: 'opp-101', field: 'owner'}],
        },
        {
          differenceId: 'opp-103-timing', label: 'Cobalt expansion: closed Nov 30, invoiced Dec 2', amount: 20000,
          construction: [input('crm', 'CRM amount', 20000, 'crm', 'opp-103', 'amount')],
          kind: 'definition', cause: 'The operating book counts a deal when it closes; Finance books it when it is invoiced.',
          owner: 'Rina, the controller', receipts: [{sourceId: 'finance-policy', recordId: 'revenue-recognition'}],
        },
        {
          differenceId: 'line-5-unmatched', label: 'A renewal Finance booked with no deal in the CRM', amount: -5000,
          construction: [
            {stepId: 'none', label: 'No deal in the CRM', op: 'constant', inputs: [], value: 0, receipts: []},
            input('booked', 'Booked on line 5', 5000, 'finance-close', 'line-5', 'amount'),
            {stepId: 'gap', label: 'CRM less Finance', op: 'difference', inputs: ['none', 'booked'], value: -5000, receipts: []},
          ],
          openQuestion: 'Which deal does the 5,000 renewal on line 5 belong to?',
          owner: 'Nadia, RevOps', receipts: [{sourceId: 'finance-close', recordId: 'line-5'}],
        },
      ],
      by: decision,
    },
    {op: 'criterion.checked', criterionId: criteria.recomputes, met: true, evidence: [{sourceId: 'crm'}, {sourceId: 'finance-close'}], note: '110,000 = 50,000 + 30,000 + 20,000 + 10,000; 90,000 = 45,000 + 30,000 + 10,000 + 5,000', by: code},
    {op: 'criterion.checked', criterionId: criteria.owned, met: true, evidence: [{sourceId: 'crm'}, {sourceId: 'finance-close'}], note: '20,000 = 5,000 data error + 20,000 definition - 5,000 open question', by: code},
    {op: 'stage.ended', stageId: stage, outcome: 'complete', ms: 1800, by: code},
    {op: 'job.ended', outcome: 'done', criteria: [{criterionId: criteria.owned, met: true}, {criterionId: criteria.recomputes, met: true}], by: code},
  ];
}

export const planIds = {
  stages: {model: 'N04.s1', handover: 'N04.s2'},
  criteria: {recalculates: 'N04.c1', comparison: 'N04.c2', explain: 'N04.c3'},
  regions: {inputs: 'inputs', series: 'series', gap: 'gap'},
  scenario: 'delayed-hire',
  change: 'change-1',
  requests: {change: 'ask-change', explain: 'ask-explain'},
} as const;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'] as const;
const RAMP = [0, 0.25, 0.5, 1] as const;
const QUOTA = 100;
// The ramp curve read at a month's place since the start, held to the curve's ends.
const ramped = (index: number): number => RAMP[Math.min(Math.max(index, 0), RAMP.length - 1)]!;

// Every step of the delayed-hire scenario, given the start month in each case. Month m's place
// since the start is m - start + 1; its capacity is the quota times the ramp at that place.
export function hireSteps(start: {baseline: number; scenario: number}): CaseStep[] {
  const both = (value: number) => ({baseline: value, scenario: value, gap: 0});
  const cases = (baseline: number, scenario: number) => ({baseline, scenario, gap: scenario - baseline});
  const steps: CaseStep[] = [
    {stepId: 'quota', label: 'Monthly capacity at full ramp', op: 'input', inputs: [], ...both(QUOTA), receipts: [{sourceId: 'capacity-plan', recordId: 'hire-dana', field: 'monthly capacity'}]},
    {stepId: 'start', label: 'Start month', op: 'input', inputs: [], ...cases(start.baseline, start.scenario), receipts: [{sourceId: 'capacity-plan', recordId: 'hire-dana', field: 'start'}, {sourceId: 'request'}]},
    ...RAMP.map((value, at): CaseStep => ({stepId: 'ramp' + at, label: 'Ramp, month ' + at, op: 'input', inputs: [], ...both(value), receipts: [{sourceId: 'ramp-curves', recordId: 'standard-ae', field: 'month ' + at}]})),
    {stepId: 'one', label: 'One month', op: 'constant', inputs: [], ...both(1), receipts: []},
  ];
  MONTHS.forEach((month, at) => {
    const m = at + 1;
    const place = {baseline: m - start.baseline + 1, scenario: m - start.scenario + 1};
    steps.push(
      {stepId: 'm' + m, label: month, op: 'constant', inputs: [], ...both(m), receipts: []},
      {stepId: 'since' + m, label: month + ', months since the start', op: 'difference', inputs: ['m' + m, 'start'], ...cases(place.baseline - 1, place.scenario - 1), receipts: []},
      {stepId: 'place' + m, label: month + ', place on the ramp', op: 'sum', inputs: ['since' + m, 'one'], ...cases(place.baseline, place.scenario), receipts: []},
      {stepId: 'ramp-at' + m, label: month + ', ramp', op: 'lookup', inputs: ['place' + m, ...RAMP.map((_, i) => 'ramp' + i)], ...cases(ramped(place.baseline), ramped(place.scenario)), receipts: []},
      {stepId: 'cap' + m, label: month + ' capacity', op: 'product', inputs: ['quota', 'ramp-at' + m], ...cases(QUOTA * ramped(place.baseline), QUOTA * ramped(place.scenario)), receipts: []},
    );
  });
  const quarter = (q: number, months: readonly number[]): CaseStep => {
    const capacity = (startMonth: number) => months.reduce((total, m) => total + QUOTA * ramped(m - startMonth + 1), 0);
    return {stepId: 'q' + q, label: 'Q' + q + ' capacity', op: 'sum', inputs: months.map((m) => 'cap' + m), ...cases(capacity(start.baseline), capacity(start.scenario)), receipts: []};
  };
  steps.push(quarter(1, [1, 2, 3]), quarter(2, [4, 5, 6]));
  return steps;
}

export const hireSeries = (): Series[] => [
  {seriesId: 'capacity', label: 'Capacity by month', unit: 'USD k', points: MONTHS.map((period, at) => ({period, stepId: 'cap' + (at + 1)}))},
  {seriesId: 'quarters', label: 'Capacity by quarter', unit: 'USD k', points: [{period: 'Q1', stepId: 'q1'}, {period: 'Q2', stepId: 'q2'}]},
];

export const valuesOf = (steps: readonly CaseStep[]): CaseValues[] => steps.map(({stepId, baseline, scenario, gap}) => ({stepId, baseline, scenario, gap}));

export function planStream(): CoreOp[] {
  const {extraction, decision, code, operator} = producers;
  const n04 = fromLibrary('N04');
  const {stages, criteria, regions, requests} = planIds;
  return [
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-n04-0001', tenantId: 'tenant-sample', trigger: 'record',
        request: 'Dana Ortiz now starts in March, not January. Show the VP and CRO what that does to capacity this half.',
        material: [{id: 'capacity-plan', title: 'capacity-plan-h1.csv', kind: 'file', rows: 6}],
        libraryJob: 'N04',
        doneWhen: n04.criteria,
      },
      by: extraction,
    },
    {op: 'program.set', program: {programId: 'program-n04', source: 'library', libraryJob: 'N04', stages: n04.stages}, reason: 'Matches library job N04, model a delayed hire.', by: decision},
    {op: 'stage.started', stageId: stages.model, status: 'Building the submitted plan and the moved start over 6 months', estimateMs: 1500, by: code},
    {op: 'region.opened', stageId: stages.model, region: {regionId: regions.inputs, kind: 'scenario-inputs', title: 'Inputs'}, by: code},
    {op: 'region.opened', stageId: stages.model, region: {regionId: regions.series, kind: 'scenario-series', title: 'Submitted plan and moved start, by month'}, by: code},
    {op: 'region.opened', stageId: stages.model, region: {regionId: regions.gap, kind: 'gap', title: 'Capacity lost or regained'}, by: code},
    {
      op: 'scenario.set', stageId: stages.model, scenarioId: planIds.scenario, label: 'Dana Ortiz starts in March, not January',
      baselineLabel: 'Submitted plan: starts in January', scenarioLabel: 'Start moved to March',
      steps: hireSteps({baseline: 1, scenario: 3}), series: hireSeries(), by: code,
    },
    {op: 'input.requested', requestId: requests.change, stageId: stages.model, criterionId: criteria.recalculates, kind: 'scenario', scenarioId: planIds.scenario, prompt: 'Change one input, such as the start month, to see both cases and the gap recalculate.', by: code},
    {op: 'scenario.changed', scenarioId: planIds.scenario, changeId: planIds.change, stepId: 'start', scenario: 2, requestId: requests.change, by: operator},
    {op: 'scenario.recalculated', scenarioId: planIds.scenario, changeId: planIds.change, steps: valuesOf(hireSteps({baseline: 1, scenario: 2})), by: code},
    {op: 'criterion.checked', criterionId: criteria.recalculates, met: true, evidence: [{sourceId: 'capacity-plan', recordId: 'hire-dana'}], note: 'Moving the start to February recalculated both cases and the gap: Q1 75 against 175, Q2 300 against 300.', by: code},
    {op: 'stage.ended', stageId: stages.model, outcome: 'complete', ms: 1200, by: code},
    {op: 'stage.started', stageId: stages.handover, status: 'Preparing the editable comparison for the VP and CRO', by: code},
    {op: 'handoff.prepared', handoffId: 'comparison', stageId: stages.handover, recipients: ['the VP and CRO'], summary: 'Both cases by month and quarter, and the gap, with the start month editable.', regionId: regions.series, by: code},
    {op: 'criterion.checked', criterionId: criteria.comparison, met: true, evidence: [{sourceId: 'capacity-plan'}], note: 'The comparison is prepared for the VP and CRO; nothing was sent.', by: code},
    {op: 'input.requested', requestId: requests.explain, stageId: stages.handover, criterionId: criteria.explain, kind: 'attest', prompt: 'Can the VP and CRO explain which months lose or regain capacity?', by: code},
    {op: 'criterion.checked', criterionId: criteria.explain, met: true, evidence: [], note: 'Walked through it in the meeting.', requestId: requests.explain, by: operator},
    {op: 'stage.ended', stageId: stages.handover, outcome: 'complete', by: code},
    {op: 'job.ended', outcome: 'done', criteria: [{criterionId: criteria.recalculates, met: true}, {criterionId: criteria.comparison, met: true}, {criterionId: criteria.explain, met: true}], by: code},
  ];
}
