// N05 · Reconcile the operating book to Finance close (Nadia, measure). The operating book counts
// four closed-won deals; Finance close books four lines. Two of them explain the gap: a deal whose
// CRM amount is above its invoice (a data error), and a deal closed in November but invoiced in
// December (a definition disagreement). A fifth booking names no deal, so its owner must say which
// one it belongs to (an open question). The differences add up to the gap by construction.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount, placeOpportunity, placeUser} from './support.ts';

export const jobId = 'N05' as const;

export const request = [
  'Reconcile November\'s operating book to Finance close before the board pack. The controller\'s',
  'closed number differs from the leadership number, so reconcile as of the same date and classify',
  'every difference as a data error, a definition disagreement or real movement, with an owner.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const priya = placeUser(builder, {name: 'Priya Shah', role: 'ae', region: 'north-america'});
  const rina = placeUser(builder, {name: 'Rina Kaur', role: 'ops', region: 'north-america'});
  const harbor = placeAccount(builder, {name: 'Harbor Freight', domain: 'harborfreight.example', ownerUserId: priya.id});
  const alder = placeAccount(builder, {name: 'Alder Foods', domain: 'alderfoods.example', ownerUserId: priya.id});
  const cobalt = placeAccount(builder, {name: 'Cobalt Works', domain: 'cobaltworks.example', ownerUserId: priya.id});
  const dunmore = placeAccount(builder, {name: 'Dunmore Add-on', domain: 'dunmore.example', ownerUserId: priya.id});

  const opp101 = placeOpportunity(builder, {accountId: harbor.id, name: 'Harbor Freight renewal', stage: 'closed-won', amount: 50000, ownerUserId: priya.id});
  const opp102 = placeOpportunity(builder, {accountId: alder.id, name: 'Alder Foods new logo', stage: 'closed-won', amount: 30000, ownerUserId: priya.id});
  const opp103 = placeOpportunity(builder, {accountId: cobalt.id, name: 'Cobalt expansion', stage: 'closed-won', amount: 20000, ownerUserId: rina.id});
  const opp104 = placeOpportunity(builder, {accountId: dunmore.id, name: 'Dunmore add-on', stage: 'closed-won', amount: 10000, ownerUserId: priya.id});
  // The two causes the records themselves state, read by the policy's cause field.
  opp101.differenceCause = 'The CRM amount was not updated after the 10% discount on the invoice.';
  opp103.differenceCause = 'The operating book counts a deal when it closes; Finance books it when it is invoiced.';

  builder.financeCloseLine({opportunityName: 'Harbor Freight renewal', opportunityId: opp101.id, amount: 45000, period: 'Nov', recognizedAt: iso(at(-2, 9)), ownerUserId: rina.id});
  builder.financeCloseLine({opportunityName: 'Alder Foods new logo', opportunityId: opp102.id, amount: 30000, period: 'Nov', recognizedAt: iso(at(-2, 9)), ownerUserId: rina.id});
  builder.financeCloseLine({opportunityName: 'Dunmore add-on', opportunityId: opp104.id, amount: 10000, period: 'Nov', recognizedAt: iso(at(-2, 9)), ownerUserId: rina.id});
  builder.financeCloseLine({opportunityName: 'Renewal, no deal named', opportunityId: null, amount: 5000, period: 'Nov', recognizedAt: iso(at(-1, 9)), ownerUserId: rina.id, openQuestion: 'Which deal does the 5,000 renewal on line 5 belong to?'});

  const material = [
    {
      id: 'N05-material-close',
      title: 'finance-close-nov.csv',
      kind: 'file' as const,
      // The close packet, including the deal Finance booked in December (Cobalt, which the
      // operating book counts on close and Finance books on invoice): the deals the material
      // names scope both books, and the finance line's own period selects which line each row is.
      text: [
        'line,deal,amount,period',
        '1,Harbor Freight renewal,45000,Nov',
        '2,Alder Foods new logo,30000,Nov',
        '3,Cobalt expansion,20000,Dec',
        '4,Dunmore add-on,10000,Nov',
        '5,Renewal no deal named,5000,Nov',
      ].join('\n') + '\n',
    },
  ];

  return {
    jobId, persona: 'Nadia', request, material,
    groundTruth: {
      shape: 'measure',
      figures: [{key: 'operating-book', value: 110000}, {key: 'finance-close', value: 90000}],
      reconciliation: {
        reconciliationId: 'operating-book-less-finance-close', left: 'operating-book', right: 'finance-close',
        differences: [
          {differenceId: opp101.id, amount: 5000, kind: 'data-error', cause: opp101.differenceCause, owner: 'Priya Shah, the deal owner'},
          {differenceId: opp103.id, amount: 20000, kind: 'definition', cause: opp103.differenceCause, owner: 'Rina Kaur, the controller'},
          {differenceId: builder.financeCloseLines.at(-1)!.id, amount: -5000, kind: 'definition', openQuestion: 'Which deal does the 5,000 renewal on line 5 belong to?', owner: 'Rina Kaur, the controller'},
        ],
      },
    },
  };
}
