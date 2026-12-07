// T10 · Retire a dashboard or report safely (Tess, change). Trace the legacy report's
// dependencies, check who still reads it, classify it, and retire it only after the users have
// been told where the surviving number lives. The change retires the report at the gate and
// points it at its replacement; a report a Finance user reads quarterly, and a report whose only
// replacement is broken, are left alone.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {csvText, iso, at} from './support.ts';

export const jobId = 'T10' as const;

export const request = [
  'The owner of the legacy "Pipeline by implementation (legacy)" report has left. Map its',
  'dependencies, check who still reads it, and retire it now that the replacement dashboard is',
  'live. Tell the users where the surviving number lives before the old surface disappears.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena} = builder.cast();

  // The report to retire: a legacy report whose owner has gone, replaced by a live dashboard.
  const legacy = builder.asset({
    name: 'Pipeline by implementation (legacy)', kind: 'report', state: 'active',
    description: 'Legacy report the CS team reads; superseded by the implementation dashboard.',
    system: 'salesforce-reports', region: 'north-america', ownerUserId: null, cursor: null,
    version: 4, replacementId: null, field: null, updatedAt: iso(at(-200, 9)),
  });
  // The surviving surface the users move to.
  const replacement = builder.asset({
    name: 'Implementation dashboard', kind: 'dashboard', state: 'active',
    description: 'The live dashboard that carries the same number.', system: 'salesforce-reports',
    region: 'north-america', ownerUserId: marcus.id, cursor: null, version: 2,
    replacementId: null, field: null, updatedAt: iso(at(-40, 9)),
  });
  // A report a Finance user reads quarterly: it must not be retired by this change.
  const financeReport = builder.asset({
    name: 'Quarterly Finance reconciliation', kind: 'report', state: 'active',
    description: 'Read every quarter by Finance; keep it until the quarter-end review passes.',
    system: 'salesforce-reports', region: 'north-america', ownerUserId: elena.id, cursor: null,
    version: 1, replacementId: null, field: null, updatedAt: iso(at(-90, 9)),
  });
  // A report whose only replacement is broken: daily use continues, so it is not retired.
  const strandedReport = builder.asset({
    name: 'Daily routed-lead report', kind: 'report', state: 'active',
    description: 'Still read daily because its replacement dashboard is failing.',
    system: 'salesforce-reports', region: 'emea', ownerUserId: elena.id, cursor: null,
    version: 3, replacementId: null, field: null, updatedAt: iso(at(-75, 9)),
  });
  const brokenReplacement = builder.asset({
    name: 'Routed-lead dashboard (failing)', kind: 'dashboard', state: 'failed',
    description: 'The intended replacement; it has been failing since the last release.',
    system: 'salesforce-reports', region: 'emea', ownerUserId: elena.id, cursor: null,
    version: 6, replacementId: null, field: null, updatedAt: iso(at(-3, 9)),
  });
  // The users of the report, so the retirement has named readers.
  builder.fieldConsumer({kind: 'report', name: 'CS weekly pipeline view', object: 'account', field: 'implementation', ownerLabel: 'CS'});
  builder.fieldConsumer({kind: 'dbt', name: 'implementation_rollup', object: 'account', field: 'implementation', ownerLabel: 'Data Engineering'});

  const material = [
    {
      id: 'T10-material-retirement',
      title: 'Assets to retire and their replacement',
      kind: 'file' as const,
      text: csvText(['asset', 'replacement'], [
        [legacy.name, replacement.name],
      ]),
    },
  ];

  return {
    jobId, persona: 'Tess', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: legacy.id, object: 'asset', field: 'state', before: 'active', after: 'retired'},
        {recordId: legacy.id, object: 'asset', field: 'replacementId', before: null, after: replacement.id},
      ],
      controls: [
        // Every other surface in the same reporting system keeps its state: the quarterly Finance
        // report, the report held up by a broken replacement, the failing dashboard and the live
        // replacement itself.
        {recordId: financeReport.id, object: 'asset', field: 'state'},
        {recordId: strandedReport.id, object: 'asset', field: 'state'},
        {recordId: brokenReplacement.id, object: 'asset', field: 'state'},
        {recordId: replacement.id, object: 'asset', field: 'state'},
      ],
    },
  };
}
