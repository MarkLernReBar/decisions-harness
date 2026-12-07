// A07 · Verify that a queue earns its place (Asha, investigate -> monitor).
//
// The trigger: the weekly desk check shows signals accumulating. The work: inspect which records
// reps work, ignore or retype, ask Mateo's team why, and tell a delivery fault from an irrelevant
// signal. The done-when: there is a specific feed improvement or an explicit decision to retire the
// signal.
//
// s1 inspects the queue's records and the reasons Mateo's team gives. The top cause cites the feed,
// and the records that show which of the two it is: here the reps retyped what the feed delivered,
// which is a delivery fault rather than an irrelevant signal.
//
// s2 carries the feed as a parameter part — exactly one record — and replays the feed's own history
// against the check's condition. The branch the review records follows from what s1 found and from
// the replay, never from a placed decision; its evidence is the worked, ignored and retyped records.
//
// The awkward records the job's own words imply:
// - the week the feed was rebuilt: no signals were expected, so the check must stay quiet on it
//   even though the queue earned nothing that week;
// - the week the queue worked most of the signals: a normal week, which the check must also leave
//   alone;
// - the record whose row the rep had to retype: the same record reps would ignore if the signal
//   were merely irrelevant, so what it shows is what separates the two causes.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, iso, placeActivity} from './support.ts';

export const jobId = 'A07' as const;

// Where the check fires over the feed's history, written out as a literal list worked by hand from
// the desk checks below: the two weeks the queue failed to earn its place, and quiet on the week the
// feed was rebuilt and the week reps worked the signals.
export const A07_FIRED: boolean[] = [true, false, false, true];

// The branch the review records and its evidence, worked by hand from the investigation's records
// and the replay. The branch begins with the name of the branch that held.
export const A07_BRANCH = 'A feed improvement: the investigation\'s records show a delivery fault, and the check partner-referral-feed fires on the week of September 7, the week of September 28.';
export const A07_EVIDENCE = 'The worked, ignored and retyped records: the week of September 7 (signals 60, worked 22, ignored 12, retyped 4); the week of September 28 (signals 70, worked 6, ignored 55, retyped 12).';

export const request = [
  'The weekly desk check shows partner-referral signals accumulating again. Inspect which records the reps',
  'work, ignore or retype — start with the Cottesloe Freight lead — ask Mateo\'s team why, and tell me',
  'whether this is a delivery fault or an irrelevant signal. Then watch the partner-referral signal feed so',
  'we know whether the queue earns its place.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  // Mateo's team works the queue and says why the records are the way they are. Hassan Petrov is
  // the manager whose team keeps it.
  const {asha, hassan} = builder.cast();
  const mateo = hassan;

  // The feed's own record: what it delivers and when the queue is failing to earn its place. It is
  // the record the investigation settles and the check replays.
  const feed = builder.alertConfig({
    id: 'partner-referral-feed',
    subject: 'the partner-referral signal feed',
    words: 'The queue fails to earn its place when reps ignore more than ten signals in a week or retype more than two; '
      + 'a week when the feed delivered nothing is expected while it is being rebuilt.',
    measures: [
      {field: 'signals', label: 'Signals the feed delivered in the week', type: 'number', unit: 'signals'},
      {field: 'worked', label: 'Records reps worked', type: 'number', unit: 'records'},
      {field: 'ignored', label: 'Records reps ignored', type: 'number', unit: 'records'},
      {field: 'retyped', label: 'Records reps retyped', type: 'number', unit: 'records'},
    ],
    fires: {any: [{field: 'ignored', op: 'gt', value: 10}, {field: 'retyped', op: 'gt', value: 2}]},
    persistence: 1,
    destination: 'partner-signals',
    ownerUserId: asha.id,
    updatedAt: iso(at(-30, 9)),
  });

  // The record reps worked, ignored and retype: one lead the signals kept pointing at.
  const lead = builder.lead({company: 'Cottesloe Freight', domain: 'cottesloe.example', email: 'ops@cottesloe.example', source: 'partner', queue: 'partner', ownerUserId: mateo.id, region: 'emea', createdAt: iso(at(-40, 9)), firstTouch: null});

  // What the reps did with the signals, and what Mateo's team said about it. The two records that
  // show the cause are the retyped ones: the delivered rows named no plant, so the reps rebuilt
  // every one of them. An irrelevant signal would have been ignored instead.
  const delivered = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'sequencer', type: 'sequence-step', when: iso(at(-16, 9)), detail: 'The partner-referral signal for Cottesloe Freight reached the SDR queue.', whoUserId: mateo.id});
  const retyped = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-15, 9)), detail: 'The rep rebuilt the row from the account record: the delivered signal named no plant.', whoUserId: mateo.id});
  const team = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-12, 9)), detail: "Mateo's team: the rows the feed delivered were missing the plant, so the reps retyped every one of them.", whoUserId: mateo.id});
  const asked = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'reply', when: iso(at(-8, 9)), detail: 'The SDR lead asked what the partner queue is for, since the signals keep coming back.', whoUserId: asha.id});
  const summary = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'email', when: iso(at(-5, 9)), detail: 'The desk check summary went to the SDR lead with the week\'s counts.', whoUserId: asha.id});

  // The feed's history: the weekly desk checks, each recording what the reps worked, ignored and
  // retyped that week and what really happened. Nothing here says what the review concludes.
  const week = (key: string, signals: number, worked: number, ignored: number, retyped: number, result: 'failure' | 'variation' | 'normal', note: string) => builder.checkRun({
    checkId: feed.id,
    key,
    at: null,
    values: [
      {field: 'signals', value: signals},
      {field: 'worked', value: worked},
      {field: 'ignored', value: ignored},
      {field: 'retyped', value: retyped},
    ],
    result,
    note,
    recordedAt: iso(at(-24, 9)),
  });
  week('the week of September 7', 60, 22, 12, 4, 'failure', 'Reps ignored twelve signals and retyped four; the queue took almost nothing from the feed.');
  week('the week of September 14', 0, 0, 0, 0, 'variation', 'The feed was paused while the plant mapping was rebuilt, so no signals were expected.');
  week('the week of September 21', 55, 40, 4, 1, 'normal', 'Reps worked forty of the fifty-five signals the feed delivered.');
  week('the week of September 28', 70, 6, 55, 12, 'failure', 'Reps ignored fifty-five signals and retyped twelve as the signals kept accumulating.');

  const material = [
    {
      id: 'A07-material-queue',
      title: 'partner-queue-desk-check.md',
      kind: 'file' as const,
      text: 'The weekly desk check of the partner queue, and the feed behind it: the partner-referral signal feed. '
        + 'Mateo\'s team works the queue and says why. The records reps work, ignore or retype are the leads the '
        + 'signals point at, starting with Cottesloe Freight.',
    },
    {
      id: 'A07-material-note',
      title: 'What Asha can change',
      kind: 'message' as const,
      text: 'Asha changes the feed within her remit. Frontline managers own what reps are expected to do. The review '
        + 'records either a specific feed improvement or an explicit decision to retire the signal.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: 'Cottesloe Freight',
          expectedPath: ['delivered', 'worked'],
          timeline: [
            {eventId: delivered.id, sourceRecordId: delivered.id, source: 'sequencer', when: iso(at(-16, 9)), summary: 'The partner-referral signal reached the SDR queue.'},
            {eventId: retyped.id, sourceRecordId: retyped.id, source: 'salesforce', when: iso(at(-15, 9)), summary: 'The rep rebuilt the row: the delivered signal named no plant.'},
            {eventId: team.id, sourceRecordId: team.id, source: 'salesforce', when: iso(at(-12, 9)), summary: "Mateo's team: the rows were missing the plant, so the reps retyped every one."},
            {eventId: asked.id, sourceRecordId: asked.id, source: 'salesforce', when: iso(at(-8, 9)), summary: 'The SDR lead asked what the partner queue is for.'},
            {eventId: summary.id, sourceRecordId: summary.id, source: 'salesforce', when: iso(at(-5, 9)), summary: 'The desk check summary went out with the week\'s counts.'},
          ],
          firstDivergence: {
            eventId: retyped.id,
            step: 'worked',
            whyFirst: 'Planted with the scenario: the rep rebuilt the row instead of working it, which is the first '
              + 'record that leaves the path. The record before it is the delivery itself.',
            expectedEventIds: [delivered.id],
          },
          cause: 'The rep rebuilt the row from the account record because the delivered signal named no plant; the '
            + 'expected step "worked" (an activity of type call from salesforce) never happened, so the record left the '
            + 'path here. Mateo\'s team says the same about every row that week.',
          causeRecordIds: [retyped.id],
          owner: 'Asha Benjamin — who changes the feed within her remit.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'monitor',
          // Where the check fires over the feed's history, and the branch with its evidence: both
          // written out as values worked by hand from the desk checks and the investigation above.
          firings: [...A07_FIRED],
          fields: [
            {field: 'a feed improvement or retirement', value: A07_BRANCH},
            {field: 'the worked, ignored and retyped records or the retirement decision', value: A07_EVIDENCE},
          ],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'feed', from: 's1', itemIds: [feed.id]},
    ],
  };

  return {jobId, persona: 'Asha', request, material, groundTruth: truth};
}