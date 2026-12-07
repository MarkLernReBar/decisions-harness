// T13 · Align operational and financial definitions (Tess, measure then measure). A sample of three
// closed-won deals is read through both views. The operating view counts 180,000; the finance view
// books 130,000 as of the same period. Two records explain the gap: a deal whose CRM amount was
// never updated after the discount (a data error), and a deal the operating view counts on close
// while Finance books it in the next period (a definition disagreement). Stage 1 settles each
// view's figure; stage 2 reconciles them and settles the differences.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount, placeOpportunity, placeUser} from './support.ts';

export const jobId = 'T13' as const;

export const request = [
  'The quarter boundary produced two competing coverage measures. Compare both definitions with a',
  'sample of closed deals and the mapping into financial reporting, and identify exactly where the',
  'populations diverge.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const tess = placeUser(builder, {name: 'Tess Amara', role: 'ops', region: 'north-america'});
  const rina = placeUser(builder, {name: 'Rina Adeyemi', role: 'ops', region: 'north-america'});
  const larkspur = placeAccount(builder, {name: 'Larkspur Press', domain: 'larkspurpress.example', ownerUserId: tess.id});
  const ochre = placeAccount(builder, {name: 'Ochre Foundry', domain: 'ochrefoundry.example', ownerUserId: tess.id});
  const wexford = placeAccount(builder, {name: 'Wexford Controls', domain: 'wexfordcontrols.example', ownerUserId: rina.id});

  placeOpportunity(builder, {accountId: larkspur.id, name: 'Larkspur Press renewal', stage: 'closed-won', amount: 80000, ownerUserId: tess.id});
  const ochreDeal = placeOpportunity(builder, {accountId: ochre.id, name: 'Ochre Foundry expansion', stage: 'closed-won', amount: 60000, ownerUserId: tess.id});
  // The definition disagreement is settled by the controller, so the deal is owned by Finance.
  const wexfordDeal = placeOpportunity(builder, {accountId: wexford.id, name: 'Wexford Controls upgrade', stage: 'closed-won', amount: 40000, ownerUserId: rina.id});
  ochreDeal.differenceCause = 'The CRM amount was not updated after the 10% discount on the invoice.';
  wexfordDeal.differenceCause = 'The operating view counts a deal when it closes; Finance books it in the period it is invoiced.';

  // The signed rule, stored twice: the words Finance signed, and the typed classes each view's
  // filter is read from. The engine cites this record in each figure's construction.
  builder.ruling({
    subject: 'Closed coverage definition',
    words: 'Finance signs the coverage definition for the Oct period: a closed-won deal amount is counted in the period Finance recognises the invoice, so the financial view counts the deals Finance recognised in Oct, and the operational and financial views diverge only on deals whose period differs or whose amount changed.',
    fields: [{field: 'stage', label: 'The deal stage', type: 'text'}, {field: 'period', label: 'The period Finance recognises', type: 'text'}],
    classes: [
      {classId: 'operational', label: 'Counts a closed-won deal when it closes', when: {field: 'stage', op: 'eq', value: 'closed-won'}},
      {classId: 'financial', label: 'Counts a deal in the period Finance recognises it', when: {field: 'period', op: 'eq', value: 'Oct'}},
    ],
    decidedByUserId: rina.id,
    enforcedByUserId: rina.id,
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
    coveredFrom: '2026-10-01',
    coveredTo: '2026-10-31',
    alreadyPaidRule: 'Deals already recognised in a prior period are not restated.',
    decidedAt: iso(at(-3, 9)),
  });

  builder.reportingBooking({dealName: 'Larkspur Press renewal', opportunityId: larkspur.id, amount: 80000, period: 'Oct', recognizedAt: iso(at(-2, 9)), ownerUserId: rina.id});
  builder.reportingBooking({dealName: 'Ochre Foundry expansion', opportunityId: ochre.id, amount: 50000, period: 'Oct', recognizedAt: iso(at(-2, 9)), ownerUserId: rina.id});
  // Booked in November, so the October sample does not hold it: the definition difference.
  builder.reportingBooking({dealName: 'Wexford Controls upgrade', opportunityId: wexford.id, amount: 40000, period: 'Nov', recognizedAt: iso(at(-1, 9)), ownerUserId: rina.id});

  return {
    jobId, persona: 'Tess', request,
    material: [
      {
        id: 'T13-material-definition',
        title: 'signed-coverage-definition.md',
        kind: 'paste' as const,
        // The signed definition the sample is read against. It is the operator's own document,
        // not a second tenant measure, so no other job's read of the signed measure changes.
        text: 'Signed coverage definition (Finance, 2026-10-31): a closed-won deal amount is counted in the period Finance recognises the invoice.\n',
      },
      {
        id: 'T13-material-sample',
        title: 'closed-deals-sample.csv',
        kind: 'file' as const,
        // The sample the signed definition is read against, and the period each row is read in. The
        // November line falls outside the October sample, which is where the populations diverge.
        text: 'deal,period\nLarkspur Press renewal,Oct\nOchre Foundry expansion,Oct\nWexford Controls upgrade,Oct\n',
      },
    ],
    groundTruth: {
      shape: 'measure',
      figures: [
        {key: 'operational-sample', value: 180000},
        {key: 'financial-sample', value: 130000},
      ],
      reconciliation: {
        reconciliationId: 'operational-sample-less-financial-sample', left: 'operational-sample', right: 'financial-sample',
        differences: [
          {differenceId: ochreDeal.id, amount: 10000, kind: 'data-error', cause: ochreDeal.differenceCause, owner: 'Tess Amara, the deal owner'},
          {differenceId: wexfordDeal.id, amount: 40000, kind: 'definition', cause: wexfordDeal.differenceCause, owner: 'Rina Adeyemi, the controller'},
        ],
      },
    },
  };
}
