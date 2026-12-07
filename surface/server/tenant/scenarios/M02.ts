// M02 · Answer an ownership question in the moment (Mateo, screen -> define).
//
// The trigger: a rep asks who should handle a buyer before the next conversation. The work: look
// up the applicable rules of engagement and the account context, then separate a documented
// handoff from a case the rule leaves open, and reply with the next person or the exception owner.
//
// The records the job reads, and the awkward ones its own words imply:
// - the account the rep asks about (Kestrel Ridge Supply, no owner) and the two accounts the rules
//   relate to it (its Toledo site and a similar-name account), both owned and in region;
// - a similar name, Kestrel Ridge Logistics, which the rule relates to the group though the name is
//   not the asked account's — the name alone proves nothing, so the rule decides;
// - the policy the rule comes from, a signed definition the ownership question is answered by.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'M02' as const;

export const request = [
  'A rep asks who should handle Kestrel Ridge Supply before the next conversation with the buyer.',
  'Look up the rules of engagement for account ownership and the account context, and tell the rep',
  'the next person, or the exception owner when the rule leaves the case open.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, owen, sara, amara} = builder.cast();

  // The signed rules of engagement: an account with an owner is a documented handoff; one with no
  // owner is an open case, whose exception owner is the regional manager the routing rule names.
  builder.signedDefinition({
    kind: 'playbook-policy',
    subject: 'the rules of engagement for account ownership',
    words: 'An account with a named owner is a documented handoff: work it with that owner. An account '
      + 'with no owner is an open case: it goes to the regional manager the routing rule names.',
    fields: [
      {field: 'owner', label: 'The owner on the account record', type: 'text'},
      {field: 'nextPerson', label: 'The next person or exception owner', type: 'text'},
    ],
    classes: [
      {classId: 'documented-handoff', label: 'A documented handoff', when: {field: 'owner', op: 'present'}},
      {classId: 'open-case', label: 'An open case', when: {field: 'owner', op: 'absent'}},
    ],
    ownerUserId: sara.id,
    signedByUserId: amara.id,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    signedAt: iso(at(-200, 9)),
  });

  // The account the rep asks about: no owner, so the rule leaves it open.
  const supply = placeAccount(builder, {
    name: 'Kestrel Ridge Supply', domain: 'kestrelridgesupply.com', status: 'prospect',
    ownerUserId: null, createdAt: iso(at(-150, 9)),
  });
  // The accounts the rules relate to it: both owned and in region.
  const toledo = placeAccount(builder, {
    name: 'Kestrel Ridge Supply — Toledo', domain: 'kestrelridgesupply-toledo.com', status: 'prospect',
    ownerUserId: owen.id, createdAt: iso(at(-140, 9)),
  });
  const logistics = placeAccount(builder, {
    name: 'Kestrel Ridge Logistics', domain: 'kestrelridgelogistics.com', status: 'prospect',
    ownerUserId: marcus.id, createdAt: iso(at(-130, 9)),
  });

  // The routing rule the unowned account falls through: the regional manager it names is the
  // exception owner. The truth resolves it as the engine does — the region-owner rules for the
  // account's region, exactly one — never by name, and a rule without match values applies by
  // the region of the user its assignment names, not its owner's.
  const assignedRegion = (rule: {assigns: {value: string}}): string | undefined => builder.users.find((user) => user.id === String(rule.assigns.value))?.region;
  const applicableRules = builder.routingRules.filter((rule) => rule.active && rule.assigns.kind === 'region-owner' && (rule.match
    ? rule.match.every((entry) => String((supply as unknown as Record<string, unknown>)[entry.field] ?? '') === String(entry.value ?? ''))
    : assignedRegion(rule) === supply.region));
  if (applicableRules.length !== 1) throw new Error('M02 expects exactly one applicable region-owner rule for the unowned account; it found ' + applicableRules.length + '.');

  const material = [
    {
      id: 'ownership-question',
      title: 'Accounts the ownership question covers',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Domain'],
        [
          ['Kestrel Ridge Supply', 'kestrelridgesupply.com'],
          ['Kestrel Ridge Supply — Toledo', 'kestrelridgesupply-toledo.com'],
          ['Kestrel Ridge Logistics', 'kestrelridgelogistics.com'],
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
          shape: 'screen',
          policy: [
            'An account with no owner → escalate.',
            'An account whose owner is active and inside its region → workable.',
            'No check fires → workable.',
            'Identity is not resolvable to exactly one account → can\'t check.',
          ],
          candidates: [
            {candidateId: 'm02-01', subject: 'Kestrel Ridge Supply', disposition: 'escalate', checks: ['owner-unowned'], reason: 'Kestrel Ridge Supply has no owner on the record. The routing rule "New North America accounts" assigns it.', decidingRecordIds: [applicableRules[0]!.id]},
            {candidateId: 'm02-02', subject: 'Kestrel Ridge Supply — Toledo', disposition: 'workable', checks: ['no-conflict'], reason: 'Owen Brennan is active and inside north-america.', decidingRecordIds: [owen.id]},
            {candidateId: 'm02-03', subject: 'Kestrel Ridge Logistics', disposition: 'workable', checks: ['no-conflict'], reason: 'Marcus Whitfield is active and inside north-america.', decidingRecordIds: [marcus.id]},
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'define',
          cases: [
            {caseId: supply.id, classId: 'open-case'},
            {caseId: toledo.id, classId: 'documented-handoff'},
            {caseId: logistics.id, classId: 'documented-handoff'},
          ],
        },
      },
    ],
    carries: [{to: 's2', as: 'cases', from: 's1', itemIds: ['Kestrel Ridge Supply', 'Kestrel Ridge Supply — Toledo', 'Kestrel Ridge Logistics']}],
  };

  return {jobId, persona: 'Mateo', request, material, groundTruth: truth};
}
