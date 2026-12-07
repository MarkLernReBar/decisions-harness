// E12 · Restore a broken growth workflow (Ellis, change). A refresh failed mid-run, leaving a
// cohort of accounts incomplete. Ellis repairs the owned refresh: he raises its code version and
// points it back at the start of the affected cohort, so the job runs and the previously
// affected cohort is re-checked. A healthy refresh is left alone.
//
// The cohort the refresh builds is a record the tenant holds: the expected members, in account
// order, and the membership row the CRM holds for each. A row built before the expected cohort
// was set is stale; a member with no row is missing. The failed run walked past the first stale
// row, so the cursor it holds sits after the first affected member, and the repair points it
// back to that member (F3: the criterion reads these records, not only the asset's own).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {csvText, iso, at} from './support.ts';

const COHORT_NAME = 'Trial cohort';

export const jobId = 'E12' as const;

export const request = [
  'The overnight growth refresh failed after the source field changed meaning, so part of the',
  'trial cohort is missing from the CRM. Repair the owned refresh, raise its version, and point',
  'it back at the first record of the affected cohort so the missing rows are rebuilt.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis} = builder.cast();

  // The trial cohort's expected members: eight accounts from the tail of the background block,
  // in account-id order, which is the order the refresh walks.
  const members = builder.accounts.slice(3100, 3200).filter((account) => account.status === 'prospect').slice(0, 8);
  if (members.length < 8) throw new Error('E12 needs eight prospect accounts to hold the trial cohort.');
  // The expected cohort was set after the source field changed meaning; a row built before it
  // was built under the old meaning.
  const expected = builder.priorCohort({
    id: 'cohort-e12-trial', name: COHORT_NAME, createdAt: iso(at(-2, 20)),
    memberAccountIds: members.map((account) => account.id), source: 'salesforce',
    // A row built before this was built under the old meaning; the members are walked by account id.
    freshSince: iso(at(-2, 20)), walkOrder: 'account-id',
  });
  // The rows the CRM holds: three rebuilt after the change, one old row the failed run walked
  // past, one more rebuilt, and no row for the last three members, where the run failed.
  const built: {at: number; reason: string}[] = [
    {at: at(-1, 2), reason: 'Opened a trial in the product event feed.'},
    {at: at(-1, 3), reason: 'Opened a trial in the product event feed.'},
    {at: at(-1, 4), reason: 'Opened a trial in the product event feed.'},
    {at: at(-9, 5), reason: 'Opened a trial in the product event feed.'},
    {at: at(-1, 5), reason: 'Opened a trial in the product event feed.'},
  ];
  const rows = built.map((row, index) => builder.cohortMembership({
    id: 'mem-e12-' + String(index + 1).padStart(2, '0'), cohortId: expected.id, accountId: members[index]!.id, reason: row.reason, builtAt: iso(row.at),
  }));
  const firstAffected = members[3]!;
  const failedAt = members[5]!;

  // The refresh that failed. Its cohortId links the cohort it builds. It is held where the failed
  // run stopped, after the rows it walked, which is past the first affected member.
  const refresh = builder.asset({
    name: 'Trial cohort refresh', kind: 'refresh', state: 'failed',
    description: 'Rebuilds the trial cohort membership from the product event feed.',
    system: 'growth-pipeline', region: 'north-america', ownerUserId: ellis.id, cursor: failedAt.id,
    version: 4, replacementId: null, field: null, updatedAt: iso(at(-1, 6)), cohortId: expected.id,
  });
  // A refresh outside the material: healthy, and it must not be restarted.
  const healthy = builder.asset({
    name: 'Expansion cohort refresh', kind: 'refresh', state: 'active',
    description: 'Rebuilds the expansion cohort; it ran clean overnight.',
    system: 'growth-pipeline', region: 'emea', ownerUserId: ellis.id, cursor: 'acct-9002',
    version: 2, replacementId: null, field: null, updatedAt: iso(at(-1, 6)),
  });

  const material = [
    {
      id: 'E12-material-repair',
      title: 'The refresh to repair and where to re-check from',
      kind: 'file' as const,
      text: csvText(['asset', 'recheck from'], [
        [refresh.name, firstAffected.id],
      ]),
    },
  ];

  return {
    jobId, persona: 'Ellis', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: refresh.id, object: 'asset', field: 'state', before: 'failed', after: 'active'},
        {recordId: refresh.id, object: 'asset', field: 'version', before: 4, after: 5},
        {recordId: refresh.id, object: 'asset', field: 'cursor', before: failedAt.id, after: firstAffected.id},
      ],
      controls: [
        // The healthy refresh keeps its state while the broken one is repaired.
        {recordId: healthy.id, object: 'asset', field: 'state'},
      ],
      // The cohort the criterion reads: every expected member and the rows the CRM holds for
      // them, the stale row and the three missing members among them.
      reads: [{criterionId: 'c2', recordIds: [expected.id, ...members.map((account) => account.id), ...rows.map((row) => row.id)]}],
    },
  };
}
