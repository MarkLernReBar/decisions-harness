// N12 · Prepare the quarterly business review (Nadia, measure then measure). Sales commits 210,000
// across three deals; Finance's revenue view books 180,000. Three disagreements sit between them:
// a deal whose CRM amount is above the booked amount (a data error), an open commitment Finance
// has not booked because the implementation is not live (a pending decision, left only), and a
// booking Sales never committed (right only). The second stage records the decisions the review
// produces, which only the people in the room know.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount, placeOpportunity, placeUser} from './support.ts';

export const jobId = 'N12' as const;

export const request = [
  'The quarterly review needs a common pre-read. Bring together the Sales commitments, the CS',
  'implementation status and Finance\'s revenue view, expose the differences and separate the',
  'pending decisions from the settled figures.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const nadia = placeUser(builder, {name: 'Nadia Vasquez', role: 'ops', region: 'north-america'});
  const rina = placeUser(builder, {name: 'Rina Solberg', role: 'ops', region: 'north-america'});
  const harborline = placeAccount(builder, {name: 'Harborline Fabrication', domain: 'harborlinefab.example', ownerUserId: nadia.id, implementation: 'live'});
  const ironvale = placeAccount(builder, {name: 'Ironvale Works', domain: 'ironvaleworks.example', ownerUserId: nadia.id, implementation: 'live'});
  // The implementation is not live, so Finance has not booked the commitment.
  const kestrel = placeAccount(builder, {name: 'Kestrel Systems', domain: 'kestrelsystems.example', ownerUserId: nadia.id, implementation: 'in-progress'});
  const millbrook = placeAccount(builder, {name: 'Millbrook Fabrication', domain: 'millbrookfab.example', ownerUserId: rina.id, implementation: 'live'});

  placeOpportunity(builder, {accountId: harborline.id, name: 'Harborline press rebuild', stage: 'closed-won', amount: 90000, ownerUserId: nadia.id});
  const ironvaleDeal = placeOpportunity(builder, {accountId: ironvale.id, name: 'Ironvale line two', stage: 'closed-won', amount: 70000, ownerUserId: nadia.id});
  const kestrelDeal = placeOpportunity(builder, {accountId: kestrel.id, name: 'Kestrel controls retrofit', stage: 'proposal', amount: 50000, ownerUserId: nadia.id});
  ironvaleDeal.differenceCause = 'The CRM amount was not updated after the credit note.';
  kestrelDeal.differenceCause = 'The implementation is not live, so Finance has not booked the commitment.';

  builder.reportingBooking({dealName: 'Harborline press rebuild', opportunityId: harborline.id, amount: 90000, period: 'Q4', recognizedAt: iso(at(-2, 9)), ownerUserId: rina.id});
  builder.reportingBooking({dealName: 'Ironvale line two', opportunityId: ironvale.id, amount: 60000, period: 'Q4', recognizedAt: iso(at(-2, 9)), ownerUserId: rina.id});
  // Finance booked a deal Sales never committed; the booking itself states the open question.
  const millbrookBooking = builder.reportingBooking({dealName: 'Millbrook conveyor upgrade', opportunityId: millbrook.id, amount: 30000, period: 'Q4', recognizedAt: iso(at(-1, 9)), ownerUserId: rina.id, openQuestion: 'Why does Finance book a deal Sales has not committed?'});

  return {
    jobId, persona: 'Nadia', request,
    material: [{
      id: 'N12-material-pre-read',
      title: 'qbr-pre-read.csv',
      kind: 'file' as const,
      // The pre-read lists every deal either function counts, so both sides are read from the same
      // sample and the one-sided records show where they disagree.
      text: 'deal,period\nHarborline press rebuild,Q4\nIronvale line two,Q4\nKestrel controls retrofit,Q4\nMillbrook conveyor upgrade,Q4\n',
    }],
    groundTruth: {
      shape: 'measure',
      figures: [
        {key: 'sales-commitments', value: 210000},
        {key: 'finance-view', value: 180000},
      ],
      reconciliation: {
        reconciliationId: 'sales-commitments-less-finance-view', left: 'sales-commitments', right: 'finance-view',
        differences: [
          {differenceId: ironvaleDeal.id, amount: 10000, kind: 'data-error', cause: ironvaleDeal.differenceCause, owner: 'Nadia Vasquez, the deal owner'},
          {differenceId: kestrelDeal.id, amount: 50000, kind: 'movement', cause: kestrelDeal.differenceCause, owner: 'Nadia Vasquez, the deal owner'},
          {differenceId: millbrookBooking.id, amount: -30000, kind: 'definition', openQuestion: millbrookBooking.openQuestion, owner: 'Rina Solberg, the controller'},
        ],
      },
    },
  };
}
