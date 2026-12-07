// A13 "Rehearse peak renewal volume" (ADR 0013). The renewal push boundary's own check and the
// prior quarter-end volume replayed hour by hour through it. The check fires on the hour the
// boundary could not hold and stays quiet on the expected-quiet hours and on the hour that came
// close with a long delay.
//
// The awkward records the job's own words imply: expected-quiet hours at the end of the prior day,
// and an hour just under the boundary with a long delay, which must not fire. The span sits before
// the tenant's clock (2026-11-02T09:00).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'A13';

export const request = 'The quarter-end renewal push approaches. Rehearse a representative prior volume through the renewal push boundary and inspect the delays, failures and resulting records, so the team knows the failure point before peak traffic.';

const QUIET = '2026-10-26';
const WORKING = '2026-10-27';
const at4 = (date: string, hour: number): string => date + 'T' + String(hour).padStart(2, '0') + ':00:00-04:00';

// The hours the rehearsal replays, and what really happened in each: the four quiet hours before
// the working day are expected quiet, the working day's 14:00 is the failure, 13:00 comes just
// under the boundary with a long delay, and every other hour is normal.
export const A13_HOURS: {hour: string; renewals: number; delayMinutes: number; result: 'failure' | 'variation' | 'normal'}[] = [];
for (let hour = 20; hour < 24; hour += 1) A13_HOURS.push({hour: at4(QUIET, hour), renewals: 0, delayMinutes: 0, result: 'variation'});
for (let hour = 0; hour < 24; hour += 1) {
  const failure = hour === 14;
  const near = hour === 13;
  A13_HOURS.push({hour: at4(WORKING, hour), renewals: failure ? 1450 : near ? 1150 : 600 + hour * 10, delayMinutes: failure ? 42 : near ? 55 : 5, result: failure ? 'failure' : 'normal'});
}

// Where the check fires, written out as a literal list worked by hand from the hours above: only
// the working day's 14:00 (1,450 renewals, over the boundary's 1,200) fires. The near hour at
// 1,150 renewals stays quiet.
export const A13_FIRED: boolean[] = [
  false, false, false, false,
  false, false, false, false, false, false, false, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false, false, false,
];

// The c1 values, written out by hand from the hours above as literals, as A13_FIRED is, so a
// wrong label in the hours makes the run disagree with the truth instead of the truth following
// it (D4 confirm review N3): the condition the config states, and the hours the check fired. The
// evidence names the fired hours and their measures only; no hour is listed by its truth label.
const BRANCH_VALUE = 'Failure point known: the check fires where renewals is above 1200; the hours the boundary failed are 2026-10-27T14:00:00-04:00 (the first hour the boundary failed is 2026-10-27T14:00:00-04:00, with renewals 1450, delayMinutes 42).';
export const EVIDENCE_VALUE = 'The check fires where renewals is above 1200. The hours the branch rests on: fired 2026-10-27T14:00:00-04:00 (renewals 1450, delayMinutes 42).';

export function place(builder: TenantBuilder): ScenarioPlacement {
  const check = builder.alertConfig({
    id: 'renewal-boundary',
    subject: 'the renewal push boundary',
    words: 'A rehearsal hour that pushes more than 1,200 renewals through the renewal push boundary is where it fails.',
    measures: [
      {field: 'renewals', label: 'Renewals pushed in the hour', type: 'number', unit: 'renewals'},
      {field: 'delayMinutes', label: 'Queue delay in minutes', type: 'number', unit: 'minutes'},
    ],
    fires: {field: 'renewals', op: 'gt', value: 1200},
    persistence: 1,
    destination: 'renewal-push',
    ownerUserId: null,
    updatedAt: iso(at(-30, 9)),
  });
  for (const entry of A13_HOURS) {
    builder.checkRun({
      checkId: check.id,
      key: entry.hour,
      at: entry.hour,
      values: [{field: 'renewals', value: entry.renewals}, {field: 'delayMinutes', value: entry.delayMinutes}],
      result: entry.result,
      note: entry.result === 'failure' ? 'The boundary pushed 1,450 renewals and the queue backed up for 42 minutes.' : entry.result === 'variation' ? 'No renewals were expected in these hours.' : 'Ordinary hour inside the boundary.',
      recordedAt: entry.hour,
    });
  }
  return {
    jobId,
    persona: 'Asha',
    request,
    material: [{
      id: 'A13-material-rehearsal',
      title: 'renewal-push-rehearsal.md',
      kind: 'file',
      text: 'Rehearsal of the prior quarter-end volume through the renewal push boundary. The boundary holds 1,200 renewals an hour; above it the CRM write times out. Hours replayed: ' + A13_HOURS.length + ', from ' + A13_HOURS[0]!.hour + ' to ' + A13_HOURS.at(-1)!.hour + '.\n',
    }],
    // The c1 values worked by hand from the run: the condition as the config states it, the hours
    // the check fired, and the hours it stayed quiet on.
    groundTruth: {
      shape: 'monitor',
      firings: [...A13_FIRED],
      fields: [
        {field: 'volume sustained or failure point known', value: BRANCH_VALUE},
        {field: 'the delays, failures and resulting records or the limiting step', value: EVIDENCE_VALUE},
      ],
    },
  };
}
