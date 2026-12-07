// T07 · Clear the operations exception queue (Tess, screen then screen). A standing check
// surfaces an exception queue: unowned accounts, a departed owner, an owner outside the region
// and a record with no domain at all. The first stage dispositions every item; the second
// records the person and next action for the recurring exception and reasons every row.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {csvText, placeAccount, placeUser, screenTruth} from './support.ts';
import type {PolicyRule} from './support.ts';

export const jobId = 'T07' as const;

export const request = [
  'The standing check has surfaced this morning\'s operations exception queue. Work it item by',
  'item: fix the documented cases, park the unresolved ones with a reason, and assign a person and',
  'a next action for the recurring or consequential exception so every item is resolved or',
  'explicitly parked.',
].join(' ');

const POLICY: PolicyRule[] = [
  {kind: 'owner-unowned', disposition: 'escalate'},
  {kind: 'owner-departed', disposition: 'reassign'},
  {kind: 'owner-wrong-region', disposition: 'reassign'},
];

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {owen, elena, tobias} = builder.cast();
  // The APAC coverage owner, so this queue's recurring exception reads its own regional rule and
  // not one another scenario placed (a read scoped by the account's region, never by position).
  const apac = placeUser(builder, {name: 'Priya Natarajan', role: 'ops', region: 'apac'});

  // The regional-owner rule the unowned account falls through: its owner is the person who must
  // fix it, so the recurring exception has a named person and a next action.
  const rule = builder.routingRule({
    name: 'APAC coverage owner',
    condition: 'An account with no owner in APAC is assigned to the APAC coverage owner.',
    fieldsRead: ['region'],
    assigns: {kind: 'region-owner', value: 'apac'},
    ownerUserId: apac.id,
    active: true,
  });

  const unowned = placeAccount(builder, {name: 'Cedarline Works', domain: 'cedarlineworks.example', status: 'prospect', ownerUserId: null, region: 'apac'});
  const departed = placeAccount(builder, {name: 'Grayling Precision', domain: 'graylingprecision.example', status: 'prospect', ownerUserId: tobias.id, region: 'north-america'});
  const wrongRegion = placeAccount(builder, {name: 'Thornbury Castings', domain: 'thornburycastings.example', status: 'prospect', ownerUserId: elena.id, region: 'north-america'});
  const fine = placeAccount(builder, {name: 'Barrowfield Castings', domain: 'barrowfieldcastings.example', status: 'prospect', ownerUserId: owen.id, region: 'north-america'});

  const list = csvText(
    ['account', 'domain'],
    [
      ['Cedarline Works', 'cedarlineworks.example'],
      ['Grayling Precision', 'graylingprecision.example'],
      ['Thornbury Castings', 'thornburycastings.example'],
      ['Whitlock Bearings', ''],
      ['Barrowfield Castings', 'barrowfieldcastings.example'],
    ],
  );

  const candidates = [
    screenTruth({
      candidateId: 'T07-1', subject: 'Cedarline Works', policy: POLICY, fallback: 'workable',
      fallbackReason: 'No owner problem was found.',
      fired: [
        {kind: 'exact-domain-match', recordId: unowned.id, because: 'Cedarline Works matches the account on the exact domain cedarlineworks.example.'},
        {kind: 'owner-unowned', recordId: rule.id, because: 'Cedarline Works has no owner on the record. The routing rule "APAC coverage owner" assigns it.'},
      ],
    }),
    screenTruth({
      candidateId: 'T07-2', subject: 'Grayling Precision', policy: POLICY, fallback: 'workable',
      fallbackReason: 'No owner problem was found.',
      fired: [
        {kind: 'exact-domain-match', recordId: departed.id, because: 'Grayling Precision matches the account on the exact domain graylingprecision.example.'},
        {kind: 'owner-departed', recordId: tobias.id, because: 'The owner Tobias Hagen has departed and cannot work the row.'},
      ],
    }),
    screenTruth({
      candidateId: 'T07-3', subject: 'Thornbury Castings', policy: POLICY, fallback: 'workable',
      fallbackReason: 'No owner problem was found.',
      fired: [
        {kind: 'exact-domain-match', recordId: wrongRegion.id, because: 'Thornbury Castings matches the account on the exact domain thornburycastings.example.'},
        {kind: 'owner-wrong-region', recordId: elena.id, because: 'Elena Novak works emea but Thornbury Castings is in north-america.'},
      ],
    }),
    screenTruth({
      candidateId: 'T07-4', subject: 'Whitlock Bearings', policy: POLICY, fallback: "can't check",
      fallbackReason: 'The row could not be resolved to one account.',
      fired: [{kind: 'missing-domain', recordId: null, because: 'The row has no domain and no account name matched, so the check cannot run.'}],
    }),
    screenTruth({
      candidateId: 'T07-5', subject: 'Barrowfield Castings', policy: POLICY, fallback: 'workable',
      fallbackReason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
      fired: [{kind: 'exact-domain-match', recordId: fine.id, because: 'Barrowfield Castings matches the account on the exact domain barrowfieldcastings.example.'}],
    }),
  ];

  const material = [
    {id: 'T07-material-queue', title: 'operations-exception-queue.csv', kind: 'file' as const, text: list},
    {id: 'T07-material-note', title: 'Standing check note', kind: 'message' as const, text: 'The 06:00 standing check flagged five items: unowned accounts, a departed owner, an owner outside the region, and one record with no domain at all. The unowned ones come back every morning.'},
  ];

  return {
    jobId,
    persona: 'Tess',
    request,
    material,
    groundTruth: {
      shape: 'screen',
      policy: [
        'An account with no owner on the record is escalated to the coverage owner who must fix the rule.',
        'An account whose owner has departed is reassigned.',
        'An account whose owner works another region is reassigned.',
        'Every other identified account is workable.',
      ],
      candidates,
    },
  };
}
