// N01 · Explain pipeline movement before the review (Nadia, investigate -> screen).
//
// The trigger: the CRO and sales VP are about to review pipeline. The work: compare the snapshot
// from the last review with current opportunity history, the stage definitions and the call
// evidence, isolate the largest moves, and check the rollup against the reps who should appear.
//
// The records the job reads, and the awkward ones its own words imply:
// - the review's snapshot, as material a rev-ops person brings: each deal's stage and amount as of
//   the review (Meridian Freight — fleet, Quarry Line — depot);
// - the opportunity history: the stage, amount and owner changes on those deals since the review;
// - the stage definitions, a signed definition a real CRM keeps;
// - a rep whose only deal is closed-lost (Otto Beckett) is missing from the rollup with the reason
//   the records give; a departed rep (Nora Petrova) still appears in the expected list;
// - a name the tenant has no user for (Alexi Fontaine), which the rollup cannot be checked against.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity, placeOpportunity} from './support.ts';

export const jobId = 'N01' as const;

export const request = [
  'The CRO and sales VP are about to review pipeline. Start with the largest move, Meridian Freight,',
  'and compare the snapshot from the last review with current opportunity history, the stage',
  'definitions and the call evidence, so the pre-read explains the movements that could affect a',
  'decision. Then check the rollup against the reps who should appear in it.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {sara, asha} = builder.cast();
  // The stage definitions a real CRM keeps: the order the pipeline stages run in.
  builder.signedDefinition({
    kind: 'glossary-term',
    subject: 'the pipeline stage definitions',
    words: 'Pipeline stages run prospecting, qualification, proposal, negotiation, closed-won. A deal '
      + 'that leaves that order is a movement the review must be able to explain.',
    fields: [{field: 'stage', label: 'The stage a deal is in', type: 'text'}],
    classes: [
      {classId: 'open', label: 'An open stage'},
      {classId: 'closed', label: 'A closed stage'},
    ],
    ownerUserId: asha.id,
    signedByUserId: sara.id,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    signedAt: iso(at(-200, 9)),
  });

  // The reps the review expects in the rollup, and the deals that settle whether they are.
  const rhea = builder.user({name: 'Rhea Anand', email: 'rhea.anand@lindenfold.example', role: 'ae', region: 'north-america', queue: null, managerUserId: sara.id, active: true, departedAt: null});
  const kian = builder.user({name: 'Kian Duarte', email: 'kian.duarte@lindenfold.example', role: 'ae', region: 'north-america', queue: null, managerUserId: sara.id, active: true, departedAt: null});
  const nora = builder.user({name: 'Nora Petrova', email: 'nora.petrova@lindenfold.example', role: 'ae', region: 'north-america', queue: null, managerUserId: sara.id, active: false, departedAt: iso(at(-30, 9))});
  const otto = builder.user({name: 'Otto Beckett', email: 'otto.beckett@lindenfold.example', role: 'ae', region: 'north-america', queue: null, managerUserId: sara.id, active: true, departedAt: null});

  // The account whose largest move the review will ask about, and another rep's account.
  const meridian = placeAccount(builder, {
    name: 'Meridian Freight', domain: 'meridianfreight.com', status: 'prospect', implementation: 'not-started',
    ownerUserId: rhea.id, createdAt: iso(at(-260, 9)),
  });
  const quarry = placeAccount(builder, {
    name: 'Quarry Line Logistics', domain: 'quarrylinelogistics.com', status: 'prospect', implementation: 'not-started',
    ownerUserId: kian.id, createdAt: iso(at(-220, 9)),
  });
  const fleet = placeOpportunity(builder, {accountId: meridian.id, name: 'Meridian Freight — fleet', stage: 'negotiation', amount: 320_000, ownerUserId: rhea.id, createdAt: iso(at(-90, 9))});
  const depot = placeOpportunity(builder, {accountId: quarry.id, name: 'Quarry Line — depot', stage: 'proposal', amount: 180_000, ownerUserId: kian.id, createdAt: iso(at(-80, 9))});
  // A deal the last review did not hold, created after its as-of date: new since it, a movement
  // with no baseline. It closes between its creation and the clock, as N02 places a close.
  const expansion = placeOpportunity(builder, {accountId: meridian.id, name: 'Meridian Freight — expansion', stage: 'closed-lost', amount: 90_000, ownerUserId: otto.id, createdAt: iso(at(-20, 9))});
  expansion.closedAt = iso(at(-15, 9));

  // The snapshot the last review used: each deal's stage and amount as of the review.
  // The opportunity history since: the owner, stage and amount of the largest move.
  const moved = builder.fieldHistory({
    recordId: fleet.id, object: 'opportunity', field: 'ownerId', oldValue: null, newValue: rhea.id,
    at: iso(at(-35, 9)), changedBy: {kind: 'user', userId: sara.id},
  });
  const advanced = builder.fieldHistory({
    recordId: fleet.id, object: 'opportunity', field: 'stage', oldValue: 'qualification', newValue: 'negotiation',
    at: iso(at(-33, 9)), changedBy: {kind: 'user', userId: rhea.id},
  });
  const repriced = builder.fieldHistory({
    recordId: fleet.id, object: 'opportunity', field: 'amount', oldValue: 240_000, newValue: 320_000,
    at: iso(at(-31, 9)), changedBy: {kind: 'user', userId: rhea.id},
  });
  const sourced = placeActivity(builder, {
    aboutId: meridian.id, aboutType: 'account', system: 'marketing', type: 'form-fill', when: iso(at(-40, 9)),
    detail: 'Meridian Freight filled the fleet form.', whoUserId: rhea.id,
  });
  const engaged = placeActivity(builder, {
    aboutId: meridian.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-38, 9)),
    detail: 'A discovery call with Meridian Freight.', whoUserId: rhea.id,
  });
  const noted = placeActivity(builder, {
    aboutId: meridian.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-20, 9)),
    detail: 'The review pre-read noted the Meridian Freight move.', whoUserId: sara.id,
  });
  const reviewed = placeActivity(builder, {
    aboutId: meridian.id, aboutType: 'account', system: 'salesforce', type: 'task', when: iso(at(-10, 9)),
    detail: 'The pipeline review is scheduled.', whoUserId: sara.id,
  });

  const material = [
    {
      id: 'review-snapshot',
      title: 'Pipeline snapshot from the last review',
      kind: 'file' as const,
      text: csvText(
        ['Deal', 'Stage', 'Amount', 'As of'],
        [
          ['Meridian Freight — fleet', 'qualification', '240000', '2026-09-25'],
          ['Quarry Line — depot', 'proposal', '180000', '2026-09-25'],
        ],
      ),
    },
    {
      id: 'expected-reps',
      title: 'Reps expected in the pipeline rollup',
      kind: 'file' as const,
      text: csvText(
        ['Name', 'Region'],
        [
          ['Rhea Anand', 'north-america'],
          ['Kian Duarte', 'north-america'],
          ['Otto Beckett', 'north-america'],
          ['Nora Petrova', 'north-america'],
          ['Alexi Fontaine', 'emea'],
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
          subject: 'Meridian Freight',
          expectedPath: ['sourced', 'engaged', 'confirmed'],
          timeline: [
            {eventId: sourced.id, sourceRecordId: sourced.id, source: 'marketing', when: iso(at(-40, 9)), summary: 'Meridian Freight filled the fleet form.'},
            {eventId: engaged.id, sourceRecordId: engaged.id, source: 'salesforce', when: iso(at(-38, 9)), summary: 'A discovery call with Meridian Freight.'},
            {eventId: moved.id, sourceRecordId: moved.id, source: 'salesforce', when: iso(at(-35, 9)), summary: 'Meridian Freight — fleet: the owner moved from no one to Rhea Anand, against the snapshot (qualification at 240000 as of the last review) and the stage definitions "the pipeline stage definitions".'},
            {eventId: advanced.id, sourceRecordId: advanced.id, source: 'salesforce', when: iso(at(-33, 9)), summary: 'Meridian Freight — fleet: the stage moved from qualification to negotiation, against the snapshot (qualification at 240000 as of the last review) and the stage definitions "the pipeline stage definitions".'},
            {eventId: repriced.id, sourceRecordId: repriced.id, source: 'salesforce', when: iso(at(-31, 9)), summary: 'Meridian Freight — fleet: the amount moved from 240000 to 320000, against the snapshot (qualification at 240000 as of the last review) and the stage definitions "the pipeline stage definitions".'},
            {eventId: noted.id, sourceRecordId: noted.id, source: 'salesforce', when: iso(at(-20, 9)), summary: 'The review pre-read noted the Meridian Freight move.'},
            {eventId: reviewed.id, sourceRecordId: reviewed.id, source: 'salesforce', when: iso(at(-10, 9)), summary: 'The pipeline review is scheduled.'},
            {eventId: expansion.id, sourceRecordId: expansion.id, source: 'tenant', when: iso(at(-20, 9)), summary: 'Meridian Freight — expansion: not in the last review; now closed-lost at 90000.'},
          ],
          firstDivergence: {
            eventId: moved.id,
            step: 'confirmed',
            whyFirst: 'Planted with the scenario: the snapshot and the opportunity history show the owner changed before the stage '
              + 'definition confirms the move, so the largest move was never handed. The two events before it are the form fill and the call, in order.',
            expectedEventIds: [sourced.id, engaged.id],
          },
          cause: 'The snapshot from the last review and the opportunity history show Meridian Freight — fleet moved from qualification '
            + 'at 240000 to negotiation at 320000, and its owner moved to Rhea Anand, with no stage-definition confirmation; the expected '
            + 'step "confirmed" never happened, so the movement left the path here.',
          causeRecordIds: [moved.id],
          owner: 'Nadia Iqbal — the revenue operations manager, who prepares the review.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'screen',
          policy: [
            'An expected rep who owns no open opportunity → hold.',
            'No check fires → workable.',
            'Identity is not resolvable to exactly one rep → can\'t check.',
          ],
          candidates: [
            {candidateId: 'n01-01', subject: 'Rhea Anand', disposition: 'workable', checks: [], reason: 'The rep appears in the rollup.', decidingRecordIds: []},
            {candidateId: 'n01-02', subject: 'Kian Duarte', disposition: 'workable', checks: [], reason: 'The rep appears in the rollup.', decidingRecordIds: []},
            {candidateId: 'n01-03', subject: 'Otto Beckett', disposition: 'hold', checks: ['absent-from-rollup'], reason: 'Otto Beckett owns no open opportunity, so they do not appear in the rollup.', decidingRecordIds: [otto.id]},
            {candidateId: 'n01-04', subject: 'Nora Petrova', disposition: 'hold', checks: ['absent-from-rollup'], reason: 'Nora Petrova owns no open opportunity and their user record is inactive.', decidingRecordIds: [nora.id]},
            {candidateId: 'n01-05', subject: 'Alexi Fontaine', disposition: "can't check", checks: [], reason: 'The row could not be resolved to one rep.', decidingRecordIds: []},
          ],
        },
      },
    ],
    carries: [],
  };

  return {jobId, persona: 'Nadia', request, material, groundTruth: truth};
}
