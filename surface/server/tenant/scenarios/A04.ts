// A04 · Explain a single surprising CRM value (Asha, investigate). An account shows a
// lifecycle value nobody expected. The trace follows the event through identity mapping and
// the transformation log to the field history write, and finds the first incorrect value.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeAccount, placeActivity} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'A04' as const;

export const request = [
  'A rep says Calderbrook Precision shows lifecycle "customer" and it is not one. Follow the',
  'event that put that value there through identity mapping and the transformation log to the',
  'field history, and find the first incorrect value. Give me a trace I can inspect.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus} = builder.cast();

  const account = placeAccount(builder, {name: 'Calderbrook Precision', domain: 'calderbrookprecision.com', status: 'prospect', ownerUserId: marcus.id, createdSource: 'import'});

  const received = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'marketing', type: 'form-fill', when: iso(at(-20, 8)), detail: 'Product event evt-77210 arrived from the Snowflake feed.', whoLabel: 'Snowflake'});
  const transformed = builder.transformation({externalId: 'evt-77210', field: 'lifecycle', step: 'lifecycle-default', input: 'unknown', output: 'customer', at: iso(at(-20, 9))});
  const mapped = builder.identityMap({externalId: 'evt-77210', accountId: account.id, method: 'exact-domain', mappedAt: iso(at(-20, 10)), source: 'marketing'});
  const written = builder.fieldHistory({object: 'account', recordId: account.id, field: 'lifecycle', oldValue: 'prospect', newValue: 'customer', at: iso(at(-20, 11)), changedBy: {kind: 'integration', name: 'Product-event loader'}});
  const question = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-1, 9)), detail: 'Rep asked why the account shows lifecycle customer.', whoUserId: marcus.id});

  const events: PlacedEvent[] = [
    {eventId: 'A04-e1', sourceRecordId: received.id, source: 'marketing', when: received.when, step: 'event-received', summary: 'evt-77210 arrived from the product-event feed.'},
    {eventId: 'A04-e2', sourceRecordId: transformed.id, source: 'marketing', when: transformed.at, step: 'transformed', summary: 'The lifecycle-default transform ran and set lifecycle to customer.'},
    {eventId: 'A04-e3', sourceRecordId: mapped.id, source: 'marketing', when: mapped.mappedAt, step: 'identity-mapped', summary: 'The event was mapped to Calderbrook Precision by exact domain.'},
    {eventId: 'A04-e4', sourceRecordId: written.id, source: 'salesforce', when: written.at, step: 'written', summary: 'The product-event loader wrote lifecycle customer to the account.'},
    {eventId: 'A04-e5', sourceRecordId: question.id, source: 'salesforce', when: question.when, step: 'note', summary: 'A rep flagged the surprising value.'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Calderbrook Precision — lifecycle',
    expectedPath: ['event-received', 'identity-mapped', 'transformed', 'written'],
    divergence: {eventId: 'A04-e2', step: 'identity-mapped'},
    events,
    marker: {
      cause: 'The lifecycle-default transform ran before the identity map resolved the event, so the default value for an unknown identity was written to the account as if the event described it.',
      owner: 'Asha Benjamin (Revenue Systems) owns the pipeline order; Data Engineering owns the shared transform contract.',
      decidingRecordIds: [transformed.id, mapped.id, written.id],
    },
  });

  const material = [
    {
      id: 'A04-material-record',
      title: 'Calderbrook Precision',
      kind: 'record' as const,
      text: 'Account Calderbrook Precision (calderbrookprecision.com), status prospect, lifecycle **customer**. Last write: product-event loader.',
    },
    {
      id: 'A04-material-log',
      title: 'Product-event loader log, evt-77210',
      kind: 'paste' as const,
      text: '08:00 event received evt-77210\n09:00 transform lifecycle-default unknown -> customer\n10:00 identity mapped evt-77210 -> calderbrookprecision.com\n11:00 write account lifecycle=customer',
    },
  ];

  return {jobId, persona: 'Asha', request, material, groundTruth};
}
