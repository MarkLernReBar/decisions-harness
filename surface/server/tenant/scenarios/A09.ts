// A09 · Pause and resume jobs across a freeze (Asha, change). A close freeze paused the
// scheduled writers at the agreed boundary; the freeze has lifted, and the operator resumes
// them at the point they left off, so the first post-resume batch reaches the intended records
// without missing or duplicating the paused interval. The change resumes the writers through the
// gate: each paused scheduled flow goes active, and its cursor moves to the agreed resume point.
//
// Each writer syncs the closed deals of its region, in the order they closed. The freeze caught
// each one mid-batch: the cursor it holds is the first deal of the batch in flight, and the deals
// after it, up to the pause, were already sent. The deals closed since the pause are the paused
// interval. The right resume point is the first deal of that interval: an earlier cursor sends a
// deal twice, a later one skips a deal (F3: the criterion reads these records).
import type {TenantBuilder} from '../world.ts';
import type {Opportunity, ScenarioPlacement} from '../model.ts';
import {csvText, iso, at, DAY} from './support.ts';

export const jobId = 'A09' as const;

export const request = [
  'The close freeze has lifted. Resume the scheduled writers that were paused at the agreed',
  'boundary, at the point the freeze ended, so the first post-resume batch reaches the intended',
  'records without missing or duplicating the paused interval.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha} = builder.cast();

  // The deals each writer syncs: closed-won deals of the writer's region, from accounts at the
  // tail of the background block. Two were sent before the pause, three closed since.
  const deal = (id: string, region: 'north-america' | 'emea', closedAtMs: number, label: string): Opportunity => {
    const account = builder.accounts.slice(2900, 3000).find((entry) => entry.region === region);
    if (!account) throw new Error('A09 needs an account in ' + region + ' to close a deal for.');
    return builder.opportunity({
      id, accountId: account.id, name: account.name + ' — ' + label, stage: 'closed-won', open: false,
      amount: 60_000, ownerUserId: account.ownerUserId, createdAt: iso(closedAtMs - 45 * DAY),
      closeDate: iso(closedAtMs), closedAt: iso(closedAtMs), source: 'salesforce',
    });
  };
  const closeSentBefore = [deal('opp-a09-ns-01', 'north-america', at(-7, 10), 'Site Rollout'), deal('opp-a09-ns-02', 'north-america', at(-6, 0), 'Renewal')];
  deal('opp-a09-ns-03', 'north-america', at(-5, 9), 'Expansion');
  deal('opp-a09-ns-04', 'north-america', at(-3, 14), 'New Line');
  deal('opp-a09-ns-05', 'north-america', at(-1, 11), 'Renewal');
  const billingSentBefore = [deal('opp-a09-em-01', 'emea', at(-8, 9), 'Pilot'), deal('opp-a09-em-02', 'emea', at(-6, 1), 'Renewal')];
  deal('opp-a09-em-03', 'emea', at(-4, 10), 'Expansion');
  deal('opp-a09-em-04', 'emea', at(-2, 15), 'Site Rollout');
  deal('opp-a09-em-05', 'emea', at(-1, 9), 'Renewal');

  // The first deal a writer has not sent: the first closed-won deal of its region closed since
  // the pause, in the order the writer walks them (when they closed, then id).
  const accountRegion = new Map(builder.accounts.map((account) => [account.id, account.region]));
  const firstSince = (region: string, pausedAtMs: number): Opportunity => {
    const found = builder.opportunities
      .filter((entry) => entry.stage === 'closed-won' && entry.closedAt !== null && accountRegion.get(entry.accountId) === region && Date.parse(entry.closedAt) >= pausedAtMs)
      .sort((a, b) => Date.parse(a.closedAt!) - Date.parse(b.closedAt!) || a.id.localeCompare(b.id))[0];
    if (!found) throw new Error('A09 has no deal closed in ' + region + ' since the pause.');
    return found;
  };
  const closeResume = firstSince('north-america', at(-6, 2));
  const billingResume = firstSince('emea', at(-6, 3));
  const walked = (region: string): Opportunity[] => builder.opportunities
    .filter((entry) => entry.stage === 'closed-won' && entry.closedAt !== null && accountRegion.get(entry.accountId) === region)
    .sort((a, b) => Date.parse(a.closedAt!) - Date.parse(b.closedAt!) || a.id.localeCompare(b.id));
  const sinceOf = (region: string, pausedAtMs: number): string[] => walked(region).filter((entry) => Date.parse(entry.closedAt!) >= pausedAtMs).map((entry) => entry.id);
  // The last deal sent before the pause: the boundary the resumed writer must not cross back over.
  const lastSentBefore = (region: string, pausedAtMs: number): string => walked(region).filter((entry) => Date.parse(entry.closedAt!) < pausedAtMs).at(-1)!.id;

  // The two writers the freeze paused, each held at the first deal of the batch in flight.
  const closeSync = builder.asset({
    name: 'Close sync to Finance', kind: 'scheduled-flow', state: 'paused',
    description: 'Nightly sync of closed deals into the finance export.', system: 'finance-exports',
    region: 'north-america', ownerUserId: asha.id, cursor: closeSentBefore[0]!.id, version: 3,
    replacementId: null, field: null, updatedAt: iso(at(-6, 2)), pausedAt: iso(at(-6, 2)),
  });
  const billingSync = builder.asset({
    name: 'Billing export refresh', kind: 'scheduled-flow', state: 'paused',
    description: 'Hourly refresh of the billing export the finance team reads.', system: 'finance-exports',
    region: 'emea', ownerUserId: asha.id, cursor: billingSentBefore[0]!.id, version: 5,
    replacementId: null, field: null, updatedAt: iso(at(-6, 3)), pausedAt: iso(at(-6, 3)),
  });
  // A writer the freeze did not pause: it must keep its state and its cursor.
  const untouched = builder.asset({
    name: 'Territory rollup refresh', kind: 'scheduled-flow', state: 'active',
    description: 'Weekly territory rollup, outside the freeze window.', system: 'finance-exports',
    region: 'north-america', ownerUserId: asha.id, cursor: 'run-0003', version: 2,
    replacementId: null, field: null, updatedAt: iso(at(-9, 8)),
  });
  // A retired writer: it was not paused by the freeze and must not be resumed.
  const retired = builder.asset({
    name: 'Legacy duplicate sync', kind: 'scheduled-flow', state: 'retired',
    description: 'Superseded by the close sync; kept for its run history only.', system: 'finance-exports',
    region: 'north-america', ownerUserId: asha.id, cursor: 'run-0000', version: 1,
    replacementId: null, field: null, updatedAt: iso(at(-120, 8)),
  });
  const material = [
    {
      id: 'A09-material-schedule',
      title: 'Writers paused at the freeze boundary',
      kind: 'file' as const,
      text: csvText(['writer', 'resume from'], [
        [closeSync.name, closeResume.id],
        [billingSync.name, billingResume.id],
      ]),
    },
  ];

  return {
    jobId, persona: 'Asha', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: closeSync.id, object: 'asset', field: 'state', before: 'paused', after: 'active'},
        {recordId: closeSync.id, object: 'asset', field: 'cursor', before: closeSentBefore[0]!.id, after: closeResume.id},
        {recordId: billingSync.id, object: 'asset', field: 'state', before: 'paused', after: 'active'},
        {recordId: billingSync.id, object: 'asset', field: 'cursor', before: billingSentBefore[0]!.id, after: billingResume.id},
      ],
      controls: [
        // A writer the freeze did not pause keeps its state; a retired writer is not resumed.
        {recordId: untouched.id, object: 'asset', field: 'state'},
        {recordId: retired.id, object: 'asset', field: 'state'},
      ],
      // The batch the criterion reads: every deal closed since each pause, which the resumed
      // writer reaches once, and the deal of the batch in flight that it must not reach again.
      reads: [{criterionId: 'c1', recordIds: [...sinceOf('north-america', at(-6, 2)), ...sinceOf('emea', at(-6, 3)), lastSentBefore('north-america', at(-6, 2)), lastSentBefore('emea', at(-6, 3))]}],
    },
  };
}
