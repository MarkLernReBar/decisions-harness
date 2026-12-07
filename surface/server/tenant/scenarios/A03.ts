// A03 · Repair partial writes and duplicate tasks (Asha, screen -> change -> change).
//
// The trigger: a batch run failed halfway and a rep saw two tasks for the same account. The work:
// compare the run log, the target records and the key that identifies a repeated write; split the
// records into missing, duplicate and correct; repair the missing value and close the later
// duplicate task; then document what was repaired and how.
//
// The records the job reads, and the awkward ones its own words imply:
// - Northgate Provisions: the run's log entry says it wrote an owner, and the record holds none.
//   The missing row.
// - Halden Mills: the write landed, and two tasks were created for the same record. The duplicate
//   row, whose later task is closed rather than deleted.
// - Wexley Fabrication: the write landed and one task stands. The correct row, held as a control.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'A03' as const;

export const request = [
  'The owner backfill failed halfway and a rep saw two tasks for the same account. Compare the run',
  'log, the target records and the key used to identify repeated writes, and split the records into',
  'missing, duplicate and correct. Repair the missing value and close the later duplicate task, then',
  'document what was repaired and how. Nothing is deleted.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha, owen} = builder.cast();

  // The run whose writes partially landed.
  const run = builder.asset({
    name: 'Owner backfill v4', kind: 'scheduled-flow', state: 'failed',
    description: 'Backfills the account owner from the territory list; it failed partway.',
    system: 'salesforce', region: 'north-america', ownerUserId: asha.id, cursor: 'run-0042',
    version: 4, replacementId: null, field: null, updatedAt: iso(at(-2, 9)),
  });

  const northgate = placeAccount(builder, {name: 'Northgate Provisions', domain: 'northgateprov.com', status: 'prospect', implementation: 'not-started', ownerUserId: null, region: 'north-america', createdAt: iso(at(-150, 9))});
  const halden = placeAccount(builder, {name: 'Halden Mills', domain: 'haldenmills.com', status: 'prospect', implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-140, 9))});
  const wexley = placeAccount(builder, {name: 'Wexley Fabrication', domain: 'wexleyfab.com', status: 'prospect', implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-130, 9))});

  // The run's log: it meant to set the owner on Northgate and did not land.
  const log = builder.transformation({
    externalId: northgate.id, field: 'ownerUserId', step: 'owner-backfill-v4',
    input: null, output: owen.id, at: iso(at(-2, 9)),
  });
  // Halden's write landed and created two tasks for the same record; Wexley has one.
  const firstTask = builder.workItem({integrationId: run.id, name: 'Assign owner — Halden Mills', recordId: halden.id, state: 'pending', error: 'The run stopped before the first task was cleared.', failedAt: iso(at(-2, 8))});
  const laterTask = builder.workItem({integrationId: run.id, name: 'Assign owner — Halden Mills (retry)', recordId: halden.id, state: 'pending', error: 'The run stopped before the retry task was cleared.', failedAt: iso(at(-2, 9))});
  builder.workItem({integrationId: run.id, name: 'Assign owner — Wexley Fabrication', recordId: wexley.id, state: 'replayed', error: 'Completed.', failedAt: iso(at(-2, 8))});

  const material = [
    {
      id: 'run-log',
      title: 'Owner backfill v4 — run log',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Domain', 'Record'],
        [
          ['Northgate Provisions', 'northgateprov.com', northgate.id],
          ['Halden Mills', 'haldenmills.com', halden.id],
          [wexley.name, 'wexleyfab.com', wexley.id],
        ],
      ),
    },
    {
      id: 'repair-note',
      title: 'What the run meant to do',
      kind: 'message' as const,
      text: 'Owner backfill v4 sets the account owner from the territory list. It failed partway: '
        + 'Northgate\'s write never landed, and Halden got two tasks for the same record. Close the '
        + 'later task; never delete one.',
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
            'The run log names the write and the record does not hold it → missing.',
            'Two tasks stand for one record → duplicate.',
            'The record holds the value and one task stands → correct.',
          ],
          candidates: [
            {candidateId: 'a03-01', subject: 'Northgate Provisions', disposition: 'missing-write', checks: [], reason: 'The run meant to set the owner and the record holds none.', decidingRecordIds: [northgate.id, log.id]},
            {candidateId: 'a03-02', subject: 'Halden Mills', disposition: 'duplicate-task', checks: [], reason: 'Two tasks stand for the same record.', decidingRecordIds: [halden.id, firstTask.id, laterTask.id]},
            {candidateId: 'a03-03', subject: 'Wexley Fabrication', disposition: 'correct', checks: [], reason: 'The record holds the value the run wrote and one task stands.', decidingRecordIds: [wexley.id]},
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'change',
          writes: [
            {recordId: northgate.id, object: 'account', field: 'ownerUserId', before: null, after: owen.id},
            {recordId: laterTask.id, object: 'work-item', field: 'state', before: 'pending', after: 'skipped'},
          ],
          controls: [
            {recordId: wexley.id, object: 'account', field: 'ownerUserId'},
          ],
        },
      },
      {
        stageId: 's3',
        fields: [
          {field: 'what was repaired', value: 'Repaired 2 record(s): account ' + northgate.id + ' ownerUserId; work-item ' + laterTask.id + ' state.'},
          {field: 'how', value: 'Applied 2 write(s); the readback read each at its new value.'},
        ],
      },
    ],
    carries: [
      {to: 's2', as: 'targets', from: 's1', itemIds: [northgate.name, halden.name]},
      {to: 's2', as: 'controls', from: 's1', itemIds: [wexley.name]},
      {to: 's3', as: 'repaired', from: 's2', itemIds: ['account:' + northgate.id + ':ownerUserId', 'work-item:' + laterTask.id + ':state']},
    ],
  };

  return {jobId, persona: 'Asha', request, material, groundTruth: truth};
}
