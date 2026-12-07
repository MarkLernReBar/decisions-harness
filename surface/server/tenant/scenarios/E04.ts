// E04 · Audit high-confidence matches (Ellis, investigate -> screen).
//
// The trigger: the list looks ready to ship, so Ellis spot-checks the matches the system scored
// strongest before it goes out. The work: open the original sources for a sample, find the rule
// that made the error, then project that error onto the rest of the list so the build can be
// corrected once.
//
// The records the job reads, and the awkward ones its own words imply:
// - the matching rule the build used ("Match by shared leading name"), and the wrong matches it
//   made on the shared word;
// - a subject that looks like the stronger match but is not the one that buys (Ashcombe Mills);
// - a similar name the rule did not match (Ashcombe Provisions), which a reader that trusted the
//   name rather than the match evidence would wrongly hold back;
// - an unrelated row (Delmar Grain), which the error cannot affect.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity} from './support.ts';

export const jobId = 'E04' as const;

export const request = [
  'The list looks ready to ship, so audit the highest-confidence matches first. Open the original',
  'sources for a sample, including the matches the system scored strongest, and check identity,',
  'the plant, the source age and whether the contact actually buys. Then project the same error',
  'onto the rest of the list, so we know which other rows it could affect before we correct the',
  'build.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena} = builder.cast();

  // The matching rule the build used, and the wrong matches it made. The rule matched on the
  // account's source and region — the evidence it matched on — rather than on identity, so the
  // two partner-sourced North America accounts were matched to one owner.
  const rule = builder.routingRule({
    name: 'Match by source and region',
    condition: 'Match a row to an account when the account was created from a partner and sits in North America.',
    fieldsRead: ['createdSource', 'region'],
    match: [{field: 'createdSource', value: 'partner'}, {field: 'region', value: 'north-america'}],
    assigns: {kind: 'user', value: elena.id},
    ownerUserId: marcus.id,
    active: true,
  });
  const mills = placeAccount(builder, {
    name: 'Ashcombe Mills', domain: 'ashcombemills.com', status: 'prospect', createdSource: 'partner',
    ownerUserId: elena.id, createdAt: iso(at(-300, 9)),
  });
  const milling = placeAccount(builder, {
    name: 'Ashcombe Milling', domain: 'ashcombemilling.com', status: 'prospect', createdSource: 'partner',
    createdAt: iso(at(-260, 9)),
  });
  // A similar name the rule did not match: same source, but outside North America, so the error
  // could not affect it though the name makes it look as if it could.
  const provisions = placeAccount(builder, {
    name: 'Ashcombe Provisions', domain: 'ashcombeprovisions.com', status: 'prospect', createdSource: 'partner',
    region: 'emea', createdAt: iso(at(-240, 9)),
  });
  const delmar = placeAccount(builder, {
    name: 'Delmar Grain', domain: 'delmargrain.com', status: 'prospect', createdSource: 'import',
    ownerUserId: marcus.id, createdAt: iso(at(-220, 9)),
  });

  // The wrong matches the rule made, on the source and region it matched rather than identity.
  const wrongMills = builder.fieldHistory({
    recordId: mills.id, object: 'account', field: 'ownerId', oldValue: null, newValue: elena.id,
    at: iso(at(-20, 9)), changedBy: {kind: 'rule', name: rule.name},
  });
  builder.fieldHistory({
    recordId: milling.id, object: 'account', field: 'ownerId', oldValue: null, newValue: elena.id,
    at: iso(at(-19, 9)), changedBy: {kind: 'rule', name: rule.name},
  });

  // The history the trace reads on the subject, in time order.
  const sourced = placeActivity(builder, {
    aboutId: mills.id, aboutType: 'account', system: 'marketing', type: 'form-fill', when: iso(at(-30, 9)),
    detail: 'Ashcombe Mills filled the benchmark form.', whoUserId: marcus.id,
  });
  const engaged = placeActivity(builder, {
    aboutId: mills.id, aboutType: 'account', system: 'outreach', type: 'email', when: iso(at(-25, 9)),
    detail: 'The benchmark email went to Ashcombe Mills.', whoUserId: marcus.id,
  });
  const noted = placeActivity(builder, {
    aboutId: mills.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-15, 9)),
    detail: 'The list build noted Ashcombe Mills as a high-confidence match.', whoUserId: elena.id,
  });
  const viewed = placeActivity(builder, {
    aboutId: mills.id, aboutType: 'account', system: 'marketing', type: 'page-view', when: iso(at(-10, 9)),
    detail: 'Someone at Ashcombe Mills opened the benchmark page.', whoUserId: marcus.id,
  });

  const material = [
    {
      id: 'matched-list',
      title: 'High-confidence matches ready to ship',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Domain', 'Owner'],
        [
          ['Ashcombe Mills', 'ashcombemills.com', 'Elena Novak'],
          ['Ashcombe Milling', 'ashcombemilling.com', 'Elena Novak'],
          ['Ashcombe Provisions', 'ashcombeprovisions.com', ''],
          ['Delmar Grain', 'delmargrain.com', 'Marcus Whitfield'],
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
          subject: 'Ashcombe Mills',
          expectedPath: ['sourced', 'engaged', 'approved'],
          timeline: [
            {eventId: sourced.id, sourceRecordId: sourced.id, source: 'marketing', when: iso(at(-30, 9)), summary: 'Ashcombe Mills filled the benchmark form.'},
            {eventId: engaged.id, sourceRecordId: engaged.id, source: 'outreach', when: iso(at(-25, 9)), summary: 'The benchmark email went to Ashcombe Mills.'},
            {eventId: wrongMills.id, sourceRecordId: wrongMills.id, source: 'salesforce', when: iso(at(-20, 9)), summary: 'The rule "Match by source and region" put the account under Elena.'},
            {eventId: noted.id, sourceRecordId: noted.id, source: 'salesforce', when: iso(at(-15, 9)), summary: 'The list build noted Ashcombe Mills as a high-confidence match.'},
            {eventId: viewed.id, sourceRecordId: viewed.id, source: 'marketing', when: iso(at(-10, 9)), summary: 'Someone at Ashcombe Mills opened the benchmark page.'},
          ],
          firstDivergence: {
            eventId: wrongMills.id,
            step: 'approved',
            whyFirst: 'Planted with the scenario: the rule matched the account on its source and region before any '
              + 'human approval, so the match was never checked. The two events before it are the form fill and the email, in order.',
            expectedEventIds: [sourced.id, engaged.id],
          },
          cause: 'The rule "Match by source and region" matched Ashcombe Mills to the list on its own source and region '
            + '(partner, north-america) and assigned it, with no approval step; the expected approval never happened, so the build trusted the rule.',
          causeRecordIds: [wrongMills.id, rule.id],
          owner: 'Ellis Park — the quality check owner, who corrects the build.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'screen',
          policy: [
            'A row the carried rule matched → hold.',
            'No check fires → send.',
            'Identity is not resolvable to exactly one account → can\'t check.',
          ],
          candidates: [
            {
              candidateId: 'e04-01', subject: 'Ashcombe Mills', disposition: 'hold',
              checks: ['matched-by-carried-rule'],
              reason: 'Ashcombe Mills meets the rule "Match by source and region" (createdSource = partner, region = north-america), the rule that made the error.',
              decidingRecordIds: [wrongMills.id],
            },
            {
              candidateId: 'e04-02', subject: 'Ashcombe Milling', disposition: 'hold',
              checks: ['matched-by-carried-rule'],
              reason: 'Ashcombe Milling meets the rule "Match by source and region" (createdSource = partner, region = north-america), the rule that made the error.',
              decidingRecordIds: [milling.id],
            },
            {
              candidateId: 'e04-03', subject: 'Ashcombe Provisions', disposition: 'send',
              checks: [],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [provisions.id],
            },
            {
              candidateId: 'e04-04', subject: 'Delmar Grain', disposition: 'send',
              checks: [],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [delmar.id],
            },
          ],
        },
        fields: [{field: 'other rows the same error could affect', value: '1 other row(s) the same error could affect: Ashcombe Milling.'}],
      },
    ],
    carries: [{to: 's2', as: 'rule', from: 's1', itemIds: [rule.id]}],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}
