// M09 · Refresh territory lists (Mateo, screen -> change -> screen).
//
// The trigger: the monthly refresh changes the books. The work: prepare a row-level list of
// additions, moves and inactive accounts with reasons; apply the approved routing and field changes;
// then compare the published list with the request — matches, or a discrepancy the contest explains.
//
// The records the job reads, and the awkward ones its own words imply:
// - Ravensmoor Foods: an addition with no owner, to be routed to the EMEA owner.
// - Calderbrook Mills: a move from north-america to emea.
// - Rookwood Supplies: a move the north-america owner contests (a note on the account by the regional
//   owner), so it is held back and later explained.
// - A row naming a record the tenant does not hold: can't check.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity} from './support.ts';

export const jobId = 'M09' as const;

export const request = [
  'The monthly refresh changes the books. Prepare the row-level additions and moves with their',
  'reasons, apply the approved routing and CRM field changes, then compare the next published list',
  'with the request. Regional owners settle contested moves; each discrepancy is explained or it is',
  'not.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {owen, rafael, amara} = builder.cast();

  const addition = placeAccount(builder, {name: 'Ravensmoor Foods', domain: 'ravensmoorfoods.com', status: 'prospect', implementation: 'not-started', ownerUserId: null, region: 'north-america', createdAt: iso(at(-20, 9))});
  const move = placeAccount(builder, {name: 'Calderbrook Mills', domain: 'calderbrookmills.com', status: 'prospect', implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-150, 9))});
  const contested = placeAccount(builder, {name: 'Rookwood Supplies', domain: 'rookwoodsupplies.com', status: 'prospect', implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-140, 9))});
  const inactive = placeAccount(builder, {name: 'Fenwick Haulage', domain: 'fenwickhaulage.com', status: 'former customer', implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-160, 9))});
  // The contest: the account's regional owner's own record of the move it contests.
  const contest = builder.contest({accountId: contested.id, requestedRegion: 'emea', ownerUserId: amara.id, reason: 'The north-america owner contests moving this account to the EMEA book.', recordedAt: iso(at(-3, 10))});

  const material = [
    {
      id: 'territory-request',
      title: 'Territory refresh — the request',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Domain', 'Record', 'Region', 'Owner'],
        [
          [addition.name, 'ravensmoorfoods.com', addition.id, 'emea', 'Rafael Duarte'],
          [move.name, 'calderbrookmills.com', move.id, 'emea', 'Rafael Duarte'],
          [contested.name, 'rookwoodsupplies.com', contested.id, 'emea', 'Rafael Duarte'],
          [inactive.name, 'fenwickhaulage.com', inactive.id, 'north-america', 'Owen Brennan'],
          ['Brackenridge Mills', 'brackenridgemills.com', 'acct-not-held', 'emea', 'Rafael Duarte'],
        ],
      ),
    },
    {
      id: 'refresh-note',
      title: 'How the refresh works',
      kind: 'message' as const,
      text: 'Revenue Systems changes routing and CRM fields for the approved rows. A regional owner who '
        + 'contests a move holds it back; the next published list is compared with this request.',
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
            'The account resolves and the regional owner contests the move → contested.',
            'The account resolves and no contest stands → approved.',
            'The row names no account the tenant holds → can\'t check.',
          ],
          candidates: [
            {candidateId: 'm09-01', subject: 'Ravensmoor Foods', disposition: 'approved', checks: [], reason: 'The addition resolves and no contest stands.', decidingRecordIds: [addition.id]},
            {candidateId: 'm09-02', subject: 'Calderbrook Mills', disposition: 'approved', checks: [], reason: 'The move resolves and no contest stands.', decidingRecordIds: [move.id]},
            {candidateId: 'm09-03', subject: 'Rookwood Supplies', disposition: 'contested', checks: [], reason: 'The north-america owner contests the move.', decidingRecordIds: [contested.id, contest.id]},
            {candidateId: 'm09-04', subject: 'Fenwick Haulage', disposition: 'inactive', checks: [], reason: 'The account is inactive, so the row is listed and not moved.', decidingRecordIds: [inactive.id]},
            {candidateId: 'm09-05', subject: 'Brackenridge Mills', disposition: "can't check", checks: [], reason: 'The row names no account the tenant holds.', decidingRecordIds: []},
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'change',
          writes: [
            {recordId: addition.id, object: 'account', field: 'region', before: 'north-america', after: 'emea'},
            {recordId: addition.id, object: 'account', field: 'ownerUserId', before: null, after: rafael.id},
            {recordId: move.id, object: 'account', field: 'region', before: 'north-america', after: 'emea'},
            {recordId: move.id, object: 'account', field: 'ownerUserId', before: owen.id, after: rafael.id},
          ],
          controls: [
            {recordId: contested.id, object: 'account', field: 'region'},
            {recordId: contested.id, object: 'account', field: 'ownerUserId'},
            {recordId: inactive.id, object: 'account', field: 'region'},
            {recordId: inactive.id, object: 'account', field: 'ownerUserId'},
          ],
        },
      },
      {
        stageId: 's3',
        truth: {
          shape: 'screen',
          policy: [
            'The published list shows what the request asked → matches.',
            'A discrepancy the account\'s contest explains → discrepancy explained.',
            'A discrepancy no contest explains → discrepancy unexplained.',
            'The row names no account → can\'t check.',
          ],
          candidates: [
            {candidateId: 'm09-05', subject: 'Ravensmoor Foods', disposition: 'matches', checks: [], reason: 'The published list shows the requested region and owner.', decidingRecordIds: [addition.id]},
            {candidateId: 'm09-06', subject: 'Calderbrook Mills', disposition: 'matches', checks: [], reason: 'The published list shows the requested region and owner.', decidingRecordIds: [move.id]},
            {candidateId: 'm09-07', subject: 'Rookwood Supplies', disposition: 'discrepancy-explained', checks: [], reason: 'The move was contested, so the published list still shows the old region and owner.', decidingRecordIds: [contested.id, contest.id]},
            {candidateId: 'm09-08', subject: 'Fenwick Haulage', disposition: 'matches', checks: [], reason: 'The published list already shows the inactive account\'s region and owner.', decidingRecordIds: [inactive.id]},
            {candidateId: 'm09-09', subject: 'Brackenridge Mills', disposition: "can't check", checks: [], reason: 'The row names no account the tenant holds.', decidingRecordIds: []},
          ],
        },
        fields: [
          {field: 'list matches or discrepancies explained', value: 'discrepancies explained'},
          {field: 'the request and the published list or the discrepancy explanations', value: 'Discrepancies explained: ' + contested.name + ' — The published list shows ' + contested.region + ' under ' + owen.name + '; the contest by ' + amara.name + ' explains it.'},
        ],
      },
    ],
    carries: [
      {to: 's2', as: 'targets', from: 's1', itemIds: [addition.name, move.name]},
      {to: 's2', as: 'controls', from: 's1', itemIds: [contested.name, inactive.name]},
      // Every place s2's readback reads, stated through the scenario's own objects: the write
      // places (addition, move) then the control places (contested, inactive), each region then
      // owner.
      {to: 's3', as: 'published', from: 's2', itemIds: [
        'account:' + addition.id + ':region', 'account:' + addition.id + ':ownerUserId',
        'account:' + move.id + ':region', 'account:' + move.id + ':ownerUserId',
        'account:' + contested.id + ':region', 'account:' + contested.id + ':ownerUserId',
        'account:' + inactive.id + ':region', 'account:' + inactive.id + ':ownerUserId',
      ]},
    ],
  };

  return {jobId, persona: 'Mateo', request, material, groundTruth: truth};
}
