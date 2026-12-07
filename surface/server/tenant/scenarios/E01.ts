// E01 · Translate a growth idea into a testable audience (Ellis, screen -> plan). An AE proposes
// a set of plants to pursue. The screen reasons the sample against the CRM history, the product
// events and the rep feedback, and admits the plants that show the timely signal and fit the
// idea; the plan turns the admitted audience into a scoped test and states, in advance, the
// result that would make the test fail.
//
// The records the job reads, and the awkward ones its own words imply:
// - the timely signal: the product event each plant produced this month, recorded in the CRM as
//   the marketing page view it produced (the unit of selection is the plant, the signal the event);
// - the rep feedback: the note each rep left on the plant, older than the signal window, so the
//   signal is what admits a row and not a note;
// - the CRM history: the prior cohort each plant was already worked in, the customer status and
//   the parent a plant sits under;
// - the false positive: Harbourline Foods — Dover, which shows the signal and looks like the
//   idea, and does not fit it, because it is a plant of an existing customer (c2);
// - a plant the records cannot settle: Quarrymoor Foods, the name of two accounts and a row with
//   no domain to tell them apart;
// - the prior cohort's rate and the bar that would disprove the idea, each as the number its own
//   record publishes, so no number lives in the config.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {AS_OF, at, csvText, iso, placeAccount, placeActivity} from './support.ts';

export const jobId = 'E01' as const;

export const request = [
  'Priya\'s AE thinks we should go after food and beverage plants that opened a second packaging',
  'line this quarter. Before anyone builds a list, turn the idea into a testable audience: reason',
  'the plants he proposed against our CRM history, the product events and the rep feedback, admit',
  'the ones that fit and say why each of the others does not — including the ones that only look',
  'like they fit. Then give Growth and the working SDR a scoped test, and say in advance what',
  'result would make the test fail.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, marcus, elena} = builder.cast();

  // The customer the false positive sits under, and the plant that is part of it.
  const group = placeAccount(builder, {
    name: 'Harbourline Foods Group', domain: 'harbourlinefoods.example', status: 'customer',
    implementation: 'live', ownerUserId: marcus.id, createdAt: iso(at(-520, 9)),
  });
  const harbourline = placeAccount(builder, {
    name: 'Harbourline Foods — Dover', domain: 'harbourline-dover.example', status: 'prospect',
    parentId: group.id, ownerUserId: marcus.id, createdAt: iso(at(-210, 9)),
  });
  // An existing customer the idea must not pursue again.
  const vantage = placeAccount(builder, {
    name: 'Vantage Pack Co', domain: 'vantagepack.example', status: 'customer',
    implementation: 'live', ownerUserId: elena.id, createdAt: iso(at(-640, 9)),
  });
  // A plant already worked in the prior cohort: it waits rather than being admitted again.
  const ridgeway = placeAccount(builder, {
    name: 'Ridgeway Cold Storage', domain: 'ridgewaycold.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-300, 9)),
  });
  // A plant that asked not to be contacted.
  const marrowfield = placeAccount(builder, {
    name: 'Marrowfield Bakeries', domain: 'marrowfieldbakeries.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-160, 9)), doNotContact: true,
  });
  // Five plants that fit the idea: a product event this month, no exclusion.
  const copperfield = placeAccount(builder, {
    name: 'Copperfield Kitchens', domain: 'copperfieldkitchens.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-140, 9)),
  });
  const larkspur = placeAccount(builder, {
    name: 'Larkspur Provisions', domain: 'larkspurprovisions.example', status: 'prospect',
    ownerUserId: elena.id, createdAt: iso(at(-120, 9)),
  });
  const tollgate = placeAccount(builder, {
    name: 'Tollgate Freezers', domain: 'tollgatefreezers.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-110, 9)),
  });
  const bramblewick = placeAccount(builder, {
    name: 'Bramblewick Dairy', domain: 'bramblewickdairy.example', status: 'prospect',
    ownerUserId: marcus.id, createdAt: iso(at(-95, 9)),
  });
  const fenwick = placeAccount(builder, {
    name: 'Fenwick Cold Cuts', domain: 'fenwickcoldcuts.example', status: 'prospect',
    ownerUserId: elena.id, createdAt: iso(at(-90, 9)),
  });
  // Two accounts of one name and a row with no domain: the screen cannot settle which one it is.
  const quarryErie = placeAccount(builder, {
    name: 'Quarrymoor Foods', domain: 'quarrymoor-erie.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-260, 9)),
  });
  const quarrySandusky = placeAccount(builder, {
    name: 'Quarrymoor Foods', domain: 'quarrymoor-sandusky.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-240, 9)),
  });

  // The timely signal: the product event each plant produced this month, recorded as the
  // marketing page view it produced. The rep feedback is older than the window, so a note alone
  // never admits a row.
  const signal = (account: {id: string}, day: number, detail: string) =>
    placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'marketing', type: 'page-view', when: iso(at(day, 10)), detail, whoUserId: ellis.id});
  const feedback = (account: {id: string}, day: number, detail: string) =>
    placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(day, 15)), detail, whoUserId: marcus.id});

  signal(harbourline, -6, 'Second packaging line: the plant ran the benchmark page twice this week.');
  feedback(harbourline, -40, 'AE feedback: the Dover plant opened a second packaging line and the group wants a benchmark.');
  signal(vantage, -5, 'Second packaging line: the product logged a new line on the packaging dashboard.');
  feedback(vantage, -35, 'Rep feedback: Vantage asked for the benchmark again; they are already a customer.');
  signal(ridgeway, -4, 'Second packaging line: the plant viewed the packaging benchmark twice.');
  signal(marrowfield, -3, 'Second packaging line: the plant opened the packaging benchmark.');
  signal(copperfield, -7, 'Second packaging line: a new line went live and the plant read the benchmark.');
  feedback(copperfield, -30, 'Rep feedback: Copperfield is the shape of account this idea is about.');
  signal(larkspur, -8, 'Second packaging line: the plant read the packaging benchmark.');
  feedback(larkspur, -33, 'Rep feedback: Larkspur opened a second line in September.');
  signal(tollgate, -9, 'Second packaging line: the plant read the packaging benchmark twice.');
  signal(bramblewick, -10, 'Second packaging line: the plant read the packaging benchmark.');
  signal(fenwick, -11, 'Second packaging line: the plant read the packaging benchmark.');
  signal(quarryErie, -12, 'Second packaging line: the plant read the packaging benchmark.');
  signal(quarrySandusky, -12, 'Second packaging line: the plant read the packaging benchmark.');

  // The prior cohort Ridgeway was already worked in.
  builder.priorCohort({
    name: 'Q3 packaging benchmark cohort',
    createdAt: iso(at(-70, 9)),
    memberAccountIds: [ridgeway.id],
    source: 'sequencer',
  });

  // The two numbers the scoped test rests on, each on the cohort's own record: the rate the
  // prior cohort booked and the rate at which the idea does not earn another cohort. Neither
  // number is in the config.
  const priorRate = builder.cohortAttainment({
    cohort: 'Q3 packaging benchmark cohort',
    segment: 'packaging plants',
    monthly: [0.4, 0.35],
    quotaMonthly: 0.4,
    basis: 'The Q3 cohort booked 4 meetings over the 10 plants it worked: 0.4 a plant.',
    ownerUserId: ellis.id,
    measuredAt: iso(at(-14, 9)),
  });
  const disproveBar = builder.cohortAttainment({
    cohort: 'Q2 packaging benchmark cohort',
    segment: 'packaging plants',
    monthly: [0.2],
    quotaMonthly: 0.2,
    basis: 'The Q2 cohort booked 0.2 meetings a plant and was not repeated; the growth review set that rate as the bar below which the idea does not earn another cohort.',
    ownerUserId: ellis.id,
    measuredAt: iso(at(-120, 9)),
  });

  const material = [
    {
      id: 'E01-material-proposed',
      title: 'Plants proposed for the packaging-line idea',
      kind: 'file' as const,
      text: csvText(
        ['Plant', 'Domain', 'Signal', 'Account'],
        [
          ['Harbourline Foods — Dover', 'harbourline-dover.example', 'Second packaging line, opened 26 Oct', harbourline.id],
          ['Vantage Pack Co', 'vantagepack.example', 'Second packaging line, opened 21 Oct', vantage.id],
          ['Ridgeway Cold Storage', 'ridgewaycold.example', 'Second packaging line, opened 18 Oct', ridgeway.id],
          ['Marrowfield Bakeries', 'marrowfieldbakeries.example', 'Second packaging line, opened 12 Oct', marrowfield.id],
          ['Copperfield Kitchens', 'copperfieldkitchens.example', 'Second packaging line, opened 27 Oct', copperfield.id],
          ['Larkspur Provisions', 'larkspurprovisions.example', 'Second packaging line, opened 25 Oct', larkspur.id],
          ['Tollgate Freezers', 'tollgatefreezers.example', 'Second packaging line, opened 24 Oct', tollgate.id],
          ['Bramblewick Dairy', 'bramblewickdairy.example', 'Second packaging line, opened 23 Oct', bramblewick.id],
          ['Fenwick Cold Cuts', 'fenwickcoldcuts.example', 'Second packaging line, opened 22 Oct', fenwick.id],
          ['Quarrymoor Foods', '', 'Second packaging line, opened 21 Oct', quarryErie.id],
        ],
      ),
    },
    {
      id: 'E01-material-rate',
      title: 'The numbers the scoped test rests on',
      kind: 'file' as const,
      text: csvText(
        ['rate figure', 'bar figure'],
        [
          [priorRate.cohort, disproveBar.cohort],
        ],
      ),
    },
    {
      id: 'E01-material-idea',
      title: 'What the AE proposed',
      kind: 'message' as const,
      text: 'The AE proposes food and beverage plants that opened a second packaging line this quarter. '
        + 'The unit of selection is the plant; the timely signal is the product event on the packaging '
        + 'benchmark. Existing customers, plants of existing customers and accounts we asked not to '
        + 'contact are out. A plant already worked in the prior cohort waits for that cohort\'s readout.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'screen',
          policy: [
            'A plant that is an existing customer → exclude.',
            'A plant under an existing customer → exclude.',
            'A plant that asked not to be contacted → exclude.',
            'A plant already worked in the prior cohort → hold.',
            'A plant with a product event in the last 14 days → workable.',
            'Identity is not resolvable to exactly one account → can\'t check.',
          ],
          candidates: [
            {
              candidateId: 'e01-01',
              subject: 'Harbourline Foods — Dover',
              disposition: 'exclude',
              checks: ['subsidiary-of-customer'],
              reason: 'Harbourline Foods — Dover is a plant of Harbourline Foods Group, an existing customer.',
              decidingRecordIds: [group.id],
            },
            {
              candidateId: 'e01-02',
              subject: 'Vantage Pack Co',
              disposition: 'exclude',
              checks: ['customer'],
              reason: 'Vantage Pack Co is an existing customer.',
              decidingRecordIds: [vantage.id],
            },
            {
              candidateId: 'e01-03',
              subject: 'Ridgeway Cold Storage',
              disposition: 'hold',
              checks: ['prior-cohort-membership'],
              reason: 'Ridgeway Cold Storage was in the prior cohort "Q3 packaging benchmark cohort".',
              decidingRecordIds: [ridgeway.id],
            },
            {
              candidateId: 'e01-04',
              subject: 'Marrowfield Bakeries',
              disposition: 'exclude',
              checks: ['do-not-contact'],
              reason: 'Marrowfield Bakeries carries a do-not-contact flag.',
              decidingRecordIds: [marrowfield.id],
            },
            {
              candidateId: 'e01-05',
              subject: 'Copperfield Kitchens',
              disposition: 'workable',
              checks: ['recent-touch'],
              reason: 'Copperfield Kitchens was touched in the last 14 days.',
              decidingRecordIds: [copperfield.id],
            },
            {
              candidateId: 'e01-06',
              subject: 'Larkspur Provisions',
              disposition: 'workable',
              checks: ['recent-touch'],
              reason: 'Larkspur Provisions was touched in the last 14 days.',
              decidingRecordIds: [larkspur.id],
            },
            {
              candidateId: 'e01-07',
              subject: 'Tollgate Freezers',
              disposition: 'workable',
              checks: ['recent-touch'],
              reason: 'Tollgate Freezers was touched in the last 14 days.',
              decidingRecordIds: [tollgate.id],
            },
            {
              candidateId: 'e01-08',
              subject: 'Bramblewick Dairy',
              disposition: 'workable',
              checks: ['recent-touch'],
              reason: 'Bramblewick Dairy was touched in the last 14 days.',
              decidingRecordIds: [bramblewick.id],
            },
            {
              candidateId: 'e01-09',
              subject: 'Fenwick Cold Cuts',
              disposition: 'workable',
              checks: ['recent-touch'],
              reason: 'Fenwick Cold Cuts was touched in the last 14 days.',
              decidingRecordIds: [fenwick.id],
            },
            {
              candidateId: 'e01-10',
              subject: 'Quarrymoor Foods',
              disposition: "can't check",
              checks: ['ambiguous-name'],
              reason: 'Quarrymoor Foods is the name of two accounts and the row has no domain to tell them apart.',
              decidingRecordIds: [quarryErie.id],
            },
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'plan',
          scenarioId: 'E01-scenario',
          // The team challenges the prior cohort's rate; both cases and the gap recalculate from
          // the same construction.
          change: {stepId: 'rate', scenario: 0.3},
          steps: [
            {stepId: 'audience', baseline: 5, scenario: 5, gap: 0},
            {stepId: 'rate', baseline: 0.4, scenario: 0.3, gap: -0.1},
            {stepId: 'bar', baseline: 0.2, scenario: 0.2, gap: 0},
            {stepId: 'expected', baseline: 2, scenario: 1.5, gap: -0.5},
            {stepId: 'at-bar', baseline: 1, scenario: 1, gap: 0},
            {stepId: 'falsifier', baseline: 1, scenario: 0.5, gap: -0.5},
          ],
          fields: [
            {
              field: 'the result that would make the test fail',
              value: 'Fewer than 0.5 meetings would make the test fail: the gap between the 1.5 the scoped test is planned on and the 1 the bar states.',
            },
          ],
        },
      },
    ],
    carries: [
      {
        to: 's2', as: 'admitted', from: 's1',
        itemIds: ['Copperfield Kitchens', 'Larkspur Provisions', 'Tollgate Freezers', 'Bramblewick Dairy', 'Fenwick Cold Cuts'],
      },
    ],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}
