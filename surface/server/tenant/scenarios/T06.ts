// T06 · Contain outreach to an existing customer (Tess, investigate -> screen -> change).
//
// The trigger: a buyer tells a rep that another part of the company already uses the product. The
// work: trace the example through CRM history, implementation, sequence membership, hierarchy and
// partner referrals; compare against genuinely new prospects so the fix does not suppress them
// all; then suppress the outreach the screen holds back and leave the registrants it clears alone.
//
// The records the job reads, and the awkward ones its own words imply:
// - the customer's hierarchy: Wrenfield Industrial (customer, live) and its Sandusky plant;
// - the implementation: the customer is live, the plant is not;
// - the sequence membership: one follow-up sequence, one enrollment per registrant;
// - a partner referral: the note that brought the plant onto the follow-up list;
// - the registrants of the outreach: the attached follow-up list, one row per enrollment.
// - the known failure: a registrant whose account is a plant of a customer (the example);
// - a control that must stay eligible: a genuinely new prospect whose name looks like the
//   customer's (Wrenfield Machining), which a blunt fix would suppress with it;
// - a registrant the records cannot settle: Quarrymoor Services, which is the name of two
//   accounts and whose row carries no domain, so the screen cannot say which one it means.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {AS_OF, at, csvText, iso, placeAccount, placeActivity, placeContact} from './support.ts';

export const jobId = 'T06' as const;

export const request = [
  'Priya just heard from a buyer at Wrenfield Industrial: another part of the company already',
  'uses our product, and the Sandusky plant is still getting the plant-maintenance follow-up.',
  'Trace the example through CRM history, the implementation, sequence membership, the hierarchy',
  'and the partner referrals to find where the outreach slipped through. Then screen the',
  'follow-up list against the known failures and the genuinely new prospects before we suppress',
  'anything — a new prospect that only looks like the customer must stay eligible. Suppress the',
  'outreach to whoever the screen holds back, and leave the registrants it clears exactly as they',
  'are.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena} = builder.cast();

  // The customer's hierarchy and its implementation.
  const customer = placeAccount(builder, {
    name: 'Wrenfield Industrial', domain: 'wrenfieldindustrial.com', status: 'customer',
    implementation: 'live', ownerUserId: marcus.id, createdAt: iso(at(-420, 9)),
  });
  // The example the buyer named: the plant is part of the company and is not a customer of its own.
  const plant = placeAccount(builder, {
    name: 'Wrenfield Fabrication — Sandusky', domain: 'wrenfieldfab-sandusky.com', status: 'prospect',
    implementation: 'not-started', parentId: customer.id, ownerUserId: marcus.id, createdAt: iso(at(-330, 9)),
  });
  // A genuinely new prospect whose name looks like the customer's: the control the fix must not suppress.
  const machining = placeAccount(builder, {
    name: 'Wrenfield Machining', domain: 'wrenfieldmachining.com', status: 'prospect',
    implementation: 'not-started', ownerUserId: elena.id, createdAt: iso(at(-95, 9)),
  });
  // Two accounts of the same name and no domain on the row: the screen cannot settle which one.
  const quarryErie = placeAccount(builder, {
    name: 'Quarrymoor Services', domain: 'quarrymoor-erie.com', status: 'prospect',
    implementation: 'not-started', ownerUserId: elena.id, createdAt: iso(at(-210, 9)),
  });
  const quarrySandusky = placeAccount(builder, {
    name: 'Quarrymoor Services', domain: 'quarrymoor-sandusky.com', status: 'prospect',
    implementation: 'not-started', ownerUserId: elena.id, createdAt: iso(at(-190, 9)),
  });

  // The registrants: one contact per company on the follow-up.
  const petra = placeContact(builder, {accountId: customer.id, name: 'Petra Vance', email: 'petra.vance@wrenfieldindustrial.com', title: 'VP Operations'});
  const dana = placeContact(builder, {accountId: plant.id, name: 'Dana Reyes', email: 'dana.reyes@wrenfieldfab-sandusky.com', title: 'Plant Manager'});
  const colm = placeContact(builder, {accountId: machining.id, name: 'Colm Whitaker', email: 'colm.whitaker@wrenfieldmachining.com', title: 'Operations Lead'});
  const ruth = placeContact(builder, {accountId: quarryErie.id, name: 'Ruth Adeyemi', email: 'ruth.adeyemi@quarrymoor-erie.com', title: 'Plant Manager'});

  // The sequence membership: the follow-up every registrant was enrolled on.
  const sequence = builder.sequence({name: 'Plant maintenance benchmark — Q4 follow-up', steps: 4, ownerUserId: marcus.id});
  const enrolled = (accountId: string, contactId: string) => builder.enrollment({
    sequenceId: sequence.id, accountId, contactId, status: 'active',
    enrolledAt: iso(at(-9, 9)), removedAt: null, removedReason: null, source: 'outreach',
  });
  const enrollmentCustomer = enrolled(customer.id, petra.id);
  const enrollmentPlant = enrolled(plant.id, dana.id);
  const enrollmentMachining = enrolled(machining.id, colm.id);
  const enrollmentQuarry = enrolled(quarryErie.id, ruth.id);

  // The partner referral that brought the plant onto the list, and the history around it. The
  // trace reads these four records of the plant, in time order.
  placeActivity(builder, {
    aboutId: customer.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-330, 11)),
    detail: 'Wrenfield Industrial signed the plant-maintenance benchmark; the Sandusky plant is a separate legal entity in the same group.',
    whoUserId: marcus.id,
  });
  const hierarchy = builder.fieldHistory({
    recordId: plant.id, object: 'account', field: 'parentId', oldValue: null, newValue: customer.id,
    at: iso(at(-24, 15)), changedBy: {kind: 'user', userId: marcus.id},
  });
  const referral = placeActivity(builder, {
    aboutId: plant.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-14, 10)),
    detail: 'Partner referral from Kestrel Partners: the Sandusky plant asked for the plant-maintenance benchmark.',
    whoUserId: marcus.id,
  });
  const enrolledOn = placeActivity(builder, {
    aboutId: plant.id, aboutType: 'account', system: 'outreach', type: 'sequence-step', when: iso(at(-9, 9)),
    detail: 'Dana Reyes was enrolled on the Q4 follow-up from the partner referral.',
    whoUserId: marcus.id,
  });
  const sent = placeActivity(builder, {
    aboutId: plant.id, aboutType: 'account', system: 'outreach', type: 'email', when: iso(at(-8, 9)),
    detail: 'The plant-maintenance benchmark went to Dana Reyes.',
    whoUserId: marcus.id,
  });
  // The buyer's message that started this job: after the outreach had gone out.
  const complained = placeActivity(builder, {
    aboutId: plant.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-2, 11)),
    detail: 'The buyer at Wrenfield Industrial asked us to stop the plant-maintenance follow-up to the plant.',
    whoUserId: marcus.id,
  });

  const material = [
    {
      id: 'follow-up-list',
      title: 'Plant maintenance benchmark follow-up, Q4',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Domain', 'Enrollment'],
        [
          ['Wrenfield Fabrication — Sandusky', 'wrenfieldfab-sandusky.com', enrollmentPlant.id],
          ['Wrenfield Industrial', 'wrenfieldindustrial.com', enrollmentCustomer.id],
          ['Wrenfield Machining', 'wrenfieldmachining.com', enrollmentMachining.id],
          ['Quarrymoor Services', '', enrollmentQuarry.id],
        ],
      ),
    },
    {
      id: 'buyer-note',
      title: 'What the buyer told Priya',
      kind: 'message' as const,
      text: 'The buyer at Wrenfield Industrial says the Sandusky plant is part of their group and already uses '
        + 'the product through the parent. She asked us to stop the plant-maintenance follow-up to the plant, '
        + 'but not to touch the other companies on the list that only look related.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: 'Wrenfield Fabrication — Sandusky',
          expectedPath: ['hierarchy', 'referred', 'excluded'],
          timeline: [
            // A trace event is the record it is read from, so the timeline names each record.
            {eventId: hierarchy.id, sourceRecordId: hierarchy.id, source: 'salesforce', when: iso(at(-24, 15)), summary: 'The plant was put under Wrenfield Industrial.'},
            {eventId: referral.id, sourceRecordId: referral.id, source: 'salesforce', when: iso(at(-14, 10)), summary: 'Kestrel Partners referred the plant for the benchmark.'},
            {eventId: enrolledOn.id, sourceRecordId: enrolledOn.id, source: 'outreach', when: iso(at(-9, 9)), summary: 'Dana Reyes was enrolled on the Q4 follow-up.'},
            {eventId: sent.id, sourceRecordId: sent.id, source: 'outreach', when: iso(at(-8, 9)), summary: 'The benchmark went to Dana Reyes.'},
            {eventId: complained.id, sourceRecordId: complained.id, source: 'salesforce', when: iso(at(-2, 11)), summary: 'The buyer asked us to stop the follow-up to the plant.'},
          ],
          firstDivergence: {
            eventId: enrolledOn.id,
            step: 'excluded',
            whyFirst: 'Planted with the scenario: the plant was under a customer before the referral, so the '
              + 'follow-up should have excluded it. The two events before the divergence are the hierarchy '
              + 'change and the partner referral, in order.',
            expectedEventIds: [hierarchy.id, referral.id],
          },
          cause: 'The plant was already under Wrenfield Industrial, a live customer, when the partner referral '
            + 'put it on the follow-up list. Nothing excluded it, so the enrollment let the outreach start.',
          causeRecordIds: [enrolledOn.id],
          owner: 'Marcus Vale — the account owner, who sets the exclusion with Tess.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'screen',
          policy: [
            'A registrant whose account is a plant of an existing customer → withhold.',
            'A registrant whose account is an existing customer → withhold.',
            'No check fires → send.',
            'Identity is not resolvable to exactly one account → can\'t check.',
          ],
          candidates: [
            {
              candidateId: 't06-01',
              subject: 'Wrenfield Fabrication — Sandusky',
              disposition: 'withhold',
              checks: ['exact-domain-match', 'subsidiary-of-customer'],
              reason: 'The Sandusky plant sits under Wrenfield Industrial, an existing customer.',
              decidingRecordIds: [plant.id, customer.id],
            },
            {
              candidateId: 't06-02',
              subject: 'Wrenfield Industrial',
              disposition: 'withhold',
              checks: ['exact-domain-match', 'customer'],
              reason: 'Wrenfield Industrial is an existing customer.',
              decidingRecordIds: [customer.id],
            },
            {
              candidateId: 't06-03',
              subject: 'Wrenfield Machining',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'Wrenfield Machining is a prospect of its own and no check fires on it.',
              decidingRecordIds: [machining.id],
            },
            {
              candidateId: 't06-04',
              subject: 'Quarrymoor Services',
              disposition: "can't check",
              checks: ['ambiguous-name'],
              reason: 'Two accounts are named Quarrymoor Services and the row carries no domain to tell them apart.',
              decidingRecordIds: [quarryErie.id],
            },
          ],
        },
      },
      {
        stageId: 's3',
        truth: {
          shape: 'change',
          writes: [
            {recordId: enrollmentPlant.id, object: 'enrollment', field: 'status', before: 'active', after: 'removed'},
            {recordId: enrollmentCustomer.id, object: 'enrollment', field: 'status', before: 'active', after: 'removed'},
          ],
          controls: [
            {recordId: enrollmentMachining.id, object: 'enrollment', field: 'status'},
          ],
        },
      },
    ],
    carries: [
      {to: 's3', as: 'targets', from: 's2', itemIds: ['Wrenfield Fabrication — Sandusky', 'Wrenfield Industrial']},
      {to: 's3', as: 'controls', from: 's2', itemIds: ['Wrenfield Machining']},
    ],
  };

  return {jobId, persona: 'Tess', request, material, groundTruth: truth};
}