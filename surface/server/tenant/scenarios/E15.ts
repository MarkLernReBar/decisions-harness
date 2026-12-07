// E15 · Map sibling plants for an expansion conversation (Ellis, investigate -> screen).
//
// The trigger: an AE or CSM wants the other sites under an account with a trial or renewal. The
// work: verify the parent links, the site-level usage, the open opportunities and the contracting
// entity, then give the AE or CS a short list with evidence and the relationships still unresolved.
//
// The records the job reads, and the awkward ones its own words imply:
// - the contracting entity (Corliss Foods, customer, live) and its two verified sites (Findlay,
//   Marion), each linked to it on the record;
// - a site linked to a different company (Corliss Foods — Sidney, under Corliss Foodservice): the
//   CRM's own parent link may be wrong, which is the unproven link;
// - a similar name with no link (Corliss Provisions): a name alone proves nothing;
// - an unrelated row (Delmar Grain), which cannot support a conversation.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity, placeOpportunity} from './support.ts';

export const jobId = 'E15' as const;

export const request = [
  'An AE wants other sites under Corliss Foods before the renewal conversation. Inspect the',
  'site-level usage, the known parent links, the open opportunities and the contracting entity.',
  'Give me a short list of the plants that can support the conversation, why, and which',
  'relationships still need verification. Sales decides how each account is treated.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena} = builder.cast();

  // The contracting entity the request names: a customer, live, with no parent above it.
  const parent = placeAccount(builder, {
    name: 'Corliss Foods', domain: 'corlissfoods.com', status: 'customer', implementation: 'live',
    ownerUserId: marcus.id, createdAt: iso(at(-420, 9)),
  });
  // Two verified sites, linked to the parent on their own records.
  const findlay = placeAccount(builder, {
    name: 'Corliss Foods — Findlay', domain: 'corlissfoods-findlay.com', parentId: parent.id, status: 'prospect',
    implementation: 'in-progress', ownerUserId: marcus.id, createdAt: iso(at(-200, 9)),
  });
  const marion = placeAccount(builder, {
    name: 'Corliss Foods — Marion', domain: 'corlissfoods-marion.com', parentId: parent.id, status: 'prospect',
    implementation: 'not-started', ownerUserId: marcus.id, createdAt: iso(at(-190, 9)),
  });
  // A different company the CRM wrongly linked a site to.
  const foodservice = placeAccount(builder, {
    name: 'Corliss Foodservice', domain: 'corlissfoodservice.com', status: 'prospect',
    ownerUserId: elena.id, createdAt: iso(at(-260, 9)),
  });
  // The site whose CRM parent link names the wrong company.
  const sidney = placeAccount(builder, {
    name: 'Corliss Foods — Sidney', domain: 'corlissfoods-sidney.com', parentId: foodservice.id, status: 'prospect',
    implementation: 'not-started', ownerUserId: elena.id, createdAt: iso(at(-180, 9)),
  });
  // A similar name with no link to the parent at all.
  const provisions = placeAccount(builder, {
    name: 'Corliss Provisions', domain: 'corlissprovisions.com', status: 'prospect',
    createdAt: iso(at(-170, 9)),
  });
  // A plant the records link under the parent that the material does not name: the screen reads
  // the records, not only the list, so this sibling is screened too.
  const dayton = placeAccount(builder, {
    name: 'Corliss Foods — Dayton', domain: 'corlissfoods-dayton.com', parentId: parent.id, status: 'prospect',
    implementation: 'not-started', ownerUserId: marcus.id, createdAt: iso(at(-150, 9)),
  });
  // A distinct account: no other scenario places a company of this name or domain.
  const delmar = placeAccount(builder, {
    name: 'Delmar Feed', domain: 'delmarfeed.com', status: 'prospect',
    ownerUserId: elena.id, createdAt: iso(at(-160, 9)),
  });

  // The open opportunities and the site-level usage the investigation reads.
  const renewal = placeOpportunity(builder, {accountId: parent.id, name: 'Corliss Foods renewal', stage: 'negotiation', ownerUserId: marcus.id, createdAt: iso(at(-120, 9))});
  const expansion = placeOpportunity(builder, {accountId: findlay.id, name: 'Findlay expansion', stage: 'proposal', ownerUserId: marcus.id, createdAt: iso(at(-60, 9))});
  const renewed = placeActivity(builder, {
    aboutId: parent.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-20, 10)),
    detail: 'Corliss Foods renewed the benchmark; the group\'s other sites are handled from the parent.', whoUserId: marcus.id,
  });
  const visited = placeActivity(builder, {
    aboutId: findlay.id, aboutType: 'account', system: 'marketing', type: 'page-view', when: iso(at(-15, 9)),
    detail: 'Findlay opened the benchmark page.', whoUserId: marcus.id,
  });
  const used = placeActivity(builder, {
    aboutId: marion.id, aboutType: 'account', system: 'outreach', type: 'email', when: iso(at(-10, 9)),
    detail: 'The benchmark email went to Marion.', whoUserId: marcus.id,
  });
  const want = placeActivity(builder, {
    aboutId: parent.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-5, 9)),
    detail: 'The AE asked for the other sites under Corliss Foods.', whoUserId: marcus.id,
  });

  const material = [
    {
      id: 'site-map',
      title: 'Sites to check under Corliss Foods',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Domain'],
        [
          ['Corliss Foods — Findlay', 'corlissfoods-findlay.com'],
          ['Corliss Foods — Marion', 'corlissfoods-marion.com'],
          ['Corliss Foods — Sidney', 'corlissfoods-sidney.com'],
          ['Corliss Provisions', 'corlissprovisions.com'],
          ['Delmar Feed', 'delmarfeed.com'],
        ],
      ),
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: 'Corliss Foods',
          expectedPath: ['linked', 'referred'],
          timeline: [
            {eventId: parent.id, sourceRecordId: parent.id, source: 'tenant', when: iso(at(-420, 9)), summary: 'Corliss Foods is the contracting entity; the CRM links it under no parent.'},
            {eventId: renewal.id, sourceRecordId: renewal.id, source: 'tenant', when: iso(at(-120, 9)), summary: 'Corliss Foods renewal — negotiation; the CRM records an open opportunity for the parent.'},
            {eventId: expansion.id, sourceRecordId: expansion.id, source: 'tenant', when: iso(at(-60, 9)), summary: 'Findlay expansion — proposal; the CRM records an open opportunity at the site.'},
            {eventId: renewed.id, sourceRecordId: renewed.id, source: 'salesforce', when: iso(at(-20, 10)), summary: 'Corliss Foods renewed the benchmark; the group\'s other sites are handled from the parent.'},
            {eventId: visited.id, sourceRecordId: visited.id, source: 'marketing', when: iso(at(-15, 9)), summary: 'Findlay opened the benchmark page.'},
            {eventId: used.id, sourceRecordId: used.id, source: 'outreach', when: iso(at(-10, 9)), summary: 'The benchmark email went to Marion.'},
            {eventId: want.id, sourceRecordId: want.id, source: 'salesforce', when: iso(at(-5, 9)), summary: 'The AE asked for the other sites under Corliss Foods.'},
          ],
          firstDivergence: {
            eventId: parent.id,
            step: 'linked',
            whyFirst: 'Planted with the scenario: the contracting entity has no parent link of its own, and the parent link the '
              + 'path expects was never recorded above it. No event comes before it.',
            expectedEventIds: [],
          },
          cause: 'Corliss Foods is the contracting entity; the CRM links it under no parent, and the record that would put it '
            + 'under one never happened. The site Corliss Foods — Sidney is the one whose CRM link names another company, so which parent is real is settled against the entity\'s own record.',
          causeRecordIds: [parent.id],
          owner: 'Ellis Park — the growth engineer, who brings the evidence to the AE.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'screen',
          policy: [
            'A plant the records link under the carried parent → workable.',
            'A plant whose record links it to another account → escalate.',
            'A similar name with no link → hold.',
            'No check fires → send.',
            'Identity is not resolvable to exactly one account → can\'t check.',
          ],
          candidates: [
            {candidateId: 'e15-01', subject: 'Corliss Foods — Findlay', disposition: 'workable', checks: ['sibling-of-carried-parent'], reason: 'Corliss Foods — Findlay sits under Corliss Foods on the record.', decidingRecordIds: [findlay.id]},
            {candidateId: 'e15-02', subject: 'Corliss Foods — Marion', disposition: 'workable', checks: ['sibling-of-carried-parent'], reason: 'Corliss Foods — Marion sits under Corliss Foods on the record.', decidingRecordIds: [marion.id]},
            {candidateId: 'e15-03', subject: 'Corliss Foods — Sidney', disposition: 'escalate', checks: ['unlinked-plant'], reason: 'Corliss Foods — Sidney is linked to another account (Corliss Foodservice), not to Corliss Foods.', decidingRecordIds: [sidney.id]},
            {candidateId: 'e15-04', subject: 'Corliss Provisions', disposition: 'hold', checks: ['similar-name-to-carried-parent'], reason: 'Corliss Provisions shares the leading word "corliss" with Corliss Foods and no record links it.', decidingRecordIds: [provisions.id]},
            {candidateId: 'e15-05', subject: 'Delmar Feed', disposition: 'send', checks: [], reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.', decidingRecordIds: [delmar.id]},
            {candidateId: 'e15-06', subject: 'Corliss Foods — Dayton', disposition: 'workable', checks: ['sibling-of-carried-parent'], reason: 'Corliss Foods — Dayton sits under Corliss Foods on the record.', decidingRecordIds: [dayton.id]},
          ],
        },
        fields: [{field: 'relationships that still need verification', value: 'Corliss Foods — Sidney — Corliss Foods — Sidney is linked to another account (Corliss Foodservice), not to Corliss Foods. Corliss Provisions — Corliss Provisions shares the leading word "corliss" with Corliss Foods and no record links it.'}],
      },
    ],
    carries: [{to: 's2', as: 'parent', from: 's1', itemIds: [parent.id]}],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}
