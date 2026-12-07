// A15 · Correct a product signal attributed to the wrong plant (Asha, change). The event
// occurred at a plant but is attributed to the parent. The plant account is derived through the
// identity map from the event's site key, and the corrected site and queue come from that
// account's own records.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'A15' as const;

export const request = [
  'An event that occurred at one site appears against the parent account. Trace the event ID',
  'through the identity join, correct the attribution, the site and the queue, and replay the',
  'known siblings and unaffected controls.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena, asha} = builder.cast();

  const parent = placeAccount(builder, {name: 'Brackenhill Precision', domain: 'brackenhillprecision.example', region: 'north-america', ownerUserId: marcus.id, billing: {city: 'Toledo', region: 'north-america', country: 'United States'}});
  const plant = placeAccount(builder, {name: 'Brackenhill Grenoble Plant', domain: 'brackenhillgrenoble.example', region: 'emea', ownerUserId: elena.id, billing: {city: 'Grenoble', region: 'emea', country: 'France'}, plants: [{city: 'Grenoble', region: 'emea', country: 'France'}]});
  builder.identityMap({externalId: 'site-grenoble-01', accountId: plant.id, method: 'manual', mappedAt: iso(at(-30, 9)), source: 'marketing'});
  builder.routingRule({
    name: 'EMEA inbound',
    condition: 'An EMEA account goes to the EMEA inbound queue.',
    fieldsRead: ['region'],
    match: [{field: 'region', value: 'emea'}],
    assigns: {kind: 'queue', value: 'emea-inbound'},
    ownerUserId: asha.id,
    active: true,
  });

  const event = builder.productEvent({externalId: 'evt-90001', attributedAccountId: parent.id, siteKey: 'site-grenoble-01', site: 'Toledo', queue: 'north-america-inbound', occurredAt: iso(at(-20, 9))});
  // An unaffected sibling: another event attributed to the same parent, which must keep its site.
  const sibling = builder.productEvent({externalId: 'evt-90002', attributedAccountId: parent.id, siteKey: 'site-toledo-01', site: 'Toledo', queue: 'north-america-inbound', occurredAt: iso(at(-19, 9))});

  const material = [
    {id: 'A15-material-event', title: 'Event', kind: 'paste' as const, text: csvText(['event id', 'note'], [['evt-90001', 'Attributed to the parent account.']])},
  ];

  return {
    jobId, persona: 'Asha', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: event.id, object: 'product-event', field: 'attributedAccountId', before: parent.id, after: plant.id},
        {recordId: event.id, object: 'product-event', field: 'site', before: 'Toledo', after: 'Grenoble'},
        {recordId: event.id, object: 'product-event', field: 'queue', before: 'north-america-inbound', after: 'emea-inbound'},
      ],
      controls: [
        {recordId: event.id, object: 'product-event', field: 'occurredAt'},
        {recordId: sibling.id, object: 'product-event', field: 'site'},
      ],
    },
  };
}
