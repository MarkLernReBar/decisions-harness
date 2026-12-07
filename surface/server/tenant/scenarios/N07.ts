// N07 · Find structural errors in the commercial model (Nadia, screen -> monitor).
//
// The trigger: the monthly reconciliation surfaces suspicious totals and missing rows. The work:
// check for unmapped reps, orphan plants, duplicate expansions, ownerless territories and vacant
// seats carrying quota, and produce correction requests at record level. The done-when: the list
// shrinks and the same exception stays corrected in the next period.
//
// s1 screens last period's reconciliation. Each row names the reconciliation's own row record, and
// that row names the record a correction request would be raised against. A row is a record-level
// correction request when its record confirms the error it is filed under, not an error when the
// record does not, and can't check when the record is gone.
//
// s2 watches the carried error rows in the next period, which has closed by the tenant's clock. The
// check fires where the same exception is back with no record showing the fix is already approved,
// and stays quiet where a record shows the fix — a vacant seat with a hire already approved — and
// where the exception is gone.
//
// The awkward records the job's own words imply:
// - a vacant seat carrying a quota of exactly 0: a vacancy that carries nothing is not the error
//   the row is filed under, and it sits on the boundary the check reads (monthlyQuota > 0);
// - a row whose record the tenant no longer holds: a correction request cannot be raised against a
//   record that is gone, so the row is can't check;
// - a duplicated expansion booked twice under one name: the row names one of the two, and the
//   check finds the other, so a near-duplicate is what makes the error;
// - a vacant seat whose hire is already approved in the next period, which a requisition record
//   shows: the exception is still measured, and the check must stay quiet on it.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso} from './support.ts';

export const jobId = 'N07' as const;

export const request = [
  'The monthly reconciliation surfaced suspicious totals and missing rows again. Check it for the',
  'structural errors we keep finding — unmapped reps, orphan plants, duplicate expansions, ownerless',
  'territories and vacant seats carrying quota — and produce a correction request at record level for',
  'each one that is real. Then watch the next period so the same exception stays corrected.',
].join(' ');

// The reconciliation's own rows: what each period measured on the record it is about. The run is
// the row record; `values` holds the exception count the reconciliation found, the record a
// correction request would be raised against, and — where one exists — the record that shows the
// fix is already approved.
const LAST_PERIOD = '2026-09-30T17:00:00.000Z';
const NEXT_PERIOD = '2026-10-31T17:00:00.000Z';
const LAST_RECORDED = '2026-10-01T09:00:00.000Z';
const NEXT_RECORDED = '2026-11-01T09:00:00.000Z';

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, amara} = builder.cast();

  // The check's own record: what counts as the same exception back again. The next period's rows
  // are replayed against it, and nothing in it is a run value.
  const check = builder.alertConfig({
    id: 'structural-recurrence',
    subject: 'the commercial model reconciliation',
    words: 'The same structural exception is back when the next period still measures an exception on the record and no record shows the fix is already approved.',
    measures: [
      {field: 'exceptions', label: 'Exceptions the reconciliation found on the record', type: 'number', unit: 'exceptions'},
      {field: 'fix', label: 'The record that shows the fix is already approved', type: 'text'},
    ],
    fires: {all: [{field: 'exceptions', op: 'gte', value: 1}, {field: 'fix', op: 'absent'}]},
    persistence: 1,
    destination: 'commercial-model',
    ownerUserId: marcus.id,
    updatedAt: iso(at(-45, 9)),
  });

  // The accounts each exception sits against, as the reconciliation prints them.
  const kelsall = builder.account({name: 'Kelsall Fabrication', domain: 'kelsall.example', parentId: 'acct-no-longer-held', status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Leeds', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-400, 9)), createdSource: 'salesforce', doNotContact: false});
  const ashgrove = builder.account({name: 'Ashgrove Foods', domain: 'ashgrove.example', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Cork', region: 'emea', country: 'IE'}, plantLocations: [], createdAt: iso(at(-300, 9)), createdSource: 'salesforce', doNotContact: false});
  const vantage = builder.account({name: 'Vantage Foods', domain: 'vantage.example', parentId: null, status: 'customer', implementation: 'live', ownerUserId: amara.id, region: 'emea', billingLocation: {city: 'Rotterdam', region: 'emea', country: 'NL'}, plantLocations: [], createdAt: iso(at(-500, 9)), createdSource: 'salesforce', doNotContact: false});
  const redhaven = builder.account({name: 'Redhaven Marine', domain: 'redhaven.example', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: null, region: 'emea', billingLocation: {city: 'Gdansk', region: 'emea', country: 'PL'}, plantLocations: [], createdAt: iso(at(-260, 9)), createdSource: 'salesforce', doNotContact: false});
  const selkirk = builder.account({name: 'Selkirk Freight', domain: 'selkirk.example', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Glasgow', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-220, 9)), createdSource: 'salesforce', doNotContact: false});
  const corbridge = builder.account({name: 'Corbridge Tools', domain: 'corbridge.example', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: amara.id, region: 'emea', billingLocation: {city: 'Newcastle', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-210, 9)), createdSource: 'salesforce', doNotContact: false});
  const brightmoor = builder.account({name: 'Brightmoor Freight', domain: 'brightmoor.example', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Hull', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-200, 9)), createdSource: 'salesforce', doNotContact: false});

  // An unmapped rep: a rep in the model with no quota mapping record.
  const rep = builder.user({name: 'Tobias Renner', email: 'tobias.renner@example.test', role: 'ae', region: 'emea', queue: null, managerUserId: amara.id, active: true, departedAt: null});

  // A duplicated expansion: two open expansions on one account under one name. The row names one.
  const expansion = builder.opportunity({accountId: vantage.id, name: 'Vantage plant expansion', stage: 'proposal', open: true, amount: 240_000, ownerUserId: amara.id, createdAt: iso(at(-120, 9)), closeDate: iso(at(40, 9)), closedAt: null, source: 'salesforce'});
  builder.opportunity({accountId: vantage.id, name: 'Vantage plant expansion', stage: 'prospecting', open: true, amount: 240_000, ownerUserId: amara.id, createdAt: iso(at(-118, 9)), closeDate: iso(at(45, 9)), closedAt: null, source: 'salesforce'});

  // An ownerless territory: the rule that assigns the territory's book names the person who held
  // the role and has since departed, so no one is reachable behind it. It assigns the book to a
  // person rather than to a region owner, so no account falls under two region-owner rules.
  const departed = builder.user({name: 'Greta Solberg', email: 'greta.solberg@example.test', role: 'manager', region: 'emea', queue: null, managerUserId: amara.id, active: false, departedAt: iso(at(-60, 9))});
  const territoryRule = builder.routingRule({name: 'EMEA enterprise book owner', condition: 'Renewals in the EMEA enterprise book are assigned to the book owner.', fieldsRead: ['region'], assigns: {kind: 'user', value: 'the EMEA enterprise book owner'}, ownerUserId: departed.id, active: true});

  // The vacant seat carrying quota, and the boundary beside it: a vacancy that carries no quota is
  // not the error the row is filed under. The vacant seat already names the rep the hire approved:
  // a seat can be assigned to a rep and still not be occupied.
  const hired = builder.user({name: 'Sofia Lindgren', email: 'sofia.lindgren@example.test', role: 'ae', region: 'emea', queue: null, managerUserId: amara.id, active: true, departedAt: null});
  const vacantSeat = builder.seat({userId: hired.id, region: 'emea', role: 'ae', status: 'vacant', occupied: false, monthlyQuota: 60_000, startsAt: iso(at(-240, 9)), rampCurveId: null, requisitionId: null});
  const clearSeat = builder.seat({userId: null, region: 'emea', role: 'ae', status: 'vacant', occupied: false, monthlyQuota: 0, startsAt: iso(at(-240, 9)), rampCurveId: null, requisitionId: null});

  // The record that shows the hire is already approved behind the vacancy: the approved
  // requisition bound to the seat. The seat names it, the next period's row names it in its fix
  // cell, and the monitor reads it and evaluates its status — an id alone never quiets the check.
  const approvedHire = builder.requisition({title: 'EMEA enterprise AE', region: 'emea', status: 'approved', openedAt: iso(at(-30, 9)), expectedStartAt: iso(at(20, 9)), seatId: vacantSeat.id});
  vacantSeat.requisitionId = approvedHire.id;

  // Last period's reconciliation rows, one per exception the reconciliation found. The row names
  // the record a correction request would be raised against.
  const row = (id: string, key: string, recordId: string, exceptions: number, note: string) => builder.checkRun({
    id,
    checkId: check.id,
    key,
    at: LAST_PERIOD,
    values: [{field: 'exceptions', value: exceptions}, {field: 'fix', value: ''}, {field: 'record', value: recordId}],
    result: exceptions > 0 ? 'failure' : 'normal',
    note,
    recordedAt: LAST_RECORDED,
  });
  const rowOrphan = row('n07-row-orphan-plant', 'the plant without a parent', kelsall.id, 1, 'The plant is listed under a parent the model does not hold.');
  const rowRep = row('n07-row-unmapped-rep', 'the unmapped rep', rep.id, 1, 'The rep has no quota mapping record.');
  const rowDuplicate = row('n07-row-duplicate-expansion', 'the duplicated expansion', expansion.id, 1, 'The expansion is booked twice under one name.');
  const rowTerritory = row('n07-row-ownerless-territory', 'the ownerless territory', territoryRule.id, 1, 'The rule that assigns the territory names a departed owner.');
  const rowSeat = row('n07-row-vacant-seat', 'the vacant seat carrying quota', vacantSeat.id, 1, 'The seat is vacant and still carries a monthly quota.');
  // The awkward rows: the boundary, and the record the tenant no longer holds.
  const rowCleared = row('n07-row-seat-cleared', 'the vacant seat carrying no quota', clearSeat.id, 1, 'The reconciliation measured a quota on a vacancy that carries none.');
  const rowGone = builder.checkRun({
    id: 'n07-row-record-gone',
    checkId: check.id,
    key: 'the record the model no longer holds',
    at: LAST_PERIOD,
    values: [{field: 'exceptions', value: 1}, {field: 'fix', value: ''}, {field: 'record', value: 'seat-00000'}],
    result: 'failure',
    note: 'The row names a record the model no longer holds.',
    recordedAt: LAST_RECORDED,
  });

  // The next period, closed by the tenant's clock. The same exception is back on three rows, one
  // shows a fix a record already approves, and one is gone.
  const nextRow = (key: string, recordId: string, exceptions: number, fix: string, result: 'failure' | 'variation' | 'normal', note: string) => builder.checkRun({
    checkId: check.id,
    key,
    at: NEXT_PERIOD,
    values: [{field: 'exceptions', value: exceptions}, {field: 'fix', value: fix}, {field: 'record', value: recordId}],
    result,
    note,
    recordedAt: NEXT_RECORDED,
  });
  nextRow('the plant without a parent', kelsall.id, 1, '', 'failure', 'The plant is still listed under a parent the model does not hold.');
  nextRow('the unmapped rep', rep.id, 1, '', 'failure', 'The rep still has no quota mapping record.');
  nextRow('the duplicated expansion', expansion.id, 0, '', 'normal', 'The duplicate expansion was closed in this period.');
  nextRow('the ownerless territory', territoryRule.id, 1, '', 'failure', 'The rule still names a departed owner.');
  nextRow('the vacant seat carrying quota', vacantSeat.id, 1, approvedHire.id, 'variation', 'A hire is already approved behind the vacancy.');

  const material = [
    {
      id: 'N07-material-reconciliation',
      title: 'commercial-model-reconciliation-2026-09.csv',
      kind: 'file' as const,
      text: csvText(
        ['Exception', 'Domain', 'Row'],
        [
          ['Kelsall Fabrication', 'kelsall.example', rowOrphan.id],
          ['Ashgrove Foods', 'ashgrove.example', rowRep.id],
          ['Vantage Foods', 'vantage.example', rowDuplicate.id],
          ['Redhaven Marine', 'redhaven.example', rowTerritory.id],
          ['Selkirk Freight', 'selkirk.example', rowSeat.id],
          ['Corbridge Tools', 'corbridge.example', rowCleared.id],
          ['Brightmoor Freight', 'brightmoor.example', rowGone.id],
        ],
      ),
    },
    {
      id: 'N07-material-note',
      title: 'What the reconciliation is for',
      kind: 'message' as const,
      text: 'The monthly commercial model reconciliation (the commercial model reconciliation) lists the structural '
        + 'exceptions it found on the model, one row per record. Data owners receive correction requests at record '
        + 'level; engineers receive a build specification where needed. The rows above are the September run; the '
        + 'October run is closed and is what the recurrence check reads.',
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
            "A row whose record the tenant no longer holds → can't check.",
            'A row whose rep has no quota mapping record → escalate.',
            'A row whose plant sits under a parent the model does not hold → escalate.',
            'A row whose expansion is booked twice under one name → escalate.',
            'A row whose territory rule names no reachable owner → escalate.',
            'A row whose seat is vacant and still carries a monthly quota → escalate.',
            'The record does not confirm the error the row is filed under → send (it is not an error).',
          ],
          candidates: [
            {
              candidateId: 'n07-01',
              subject: 'Kelsall Fabrication',
              disposition: 'escalate',
              checks: ['exact-domain-match', 'orphan-plant'],
              reason: 'Kelsall Fabrication is a plant of acct-no-longer-held, which the tenant does not hold.',
              decidingRecordIds: [kelsall.id],
            },
            {
              candidateId: 'n07-02',
              subject: 'Ashgrove Foods',
              disposition: 'escalate',
              checks: ['exact-domain-match', 'unmapped-rep'],
              reason: 'Tobias Renner has no quota mapping record, so the rep is unmapped.',
              decidingRecordIds: [rep.id],
            },
            {
              candidateId: 'n07-03',
              subject: 'Vantage Foods',
              disposition: 'escalate',
              checks: ['exact-domain-match', 'duplicate-expansion'],
              reason: 'Vantage plant expansion is booked twice: the second expansion is an open expansion under the same name.',
              decidingRecordIds: [expansion.id],
            },
            {
              candidateId: 'n07-04',
              subject: 'Redhaven Marine',
              disposition: 'escalate',
              checks: ['exact-domain-match', 'ownerless-territory'],
              reason: 'The rule "EMEA enterprise book owner" names no reachable owner, so the territory is ownerless.',
              decidingRecordIds: [territoryRule.id],
            },
            {
              candidateId: 'n07-05',
              subject: 'Selkirk Freight',
              disposition: 'escalate',
              checks: ['exact-domain-match', 'vacant-seat-carrying-quota'],
              reason: 'The seat is vacant and still carries a monthly quota of 60000.',
              decidingRecordIds: [vacantSeat.id],
            },
            {
              candidateId: 'n07-06',
              subject: 'Corbridge Tools',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'Corbridge Tools matches corbridge.example on the exact domain corbridge.example.',
              decidingRecordIds: [corbridge.id],
            },
            {
              candidateId: 'n07-07',
              subject: 'Brightmoor Freight',
              disposition: "can't check",
              checks: ['exact-domain-match', 'no-record-found'],
              reason: 'The reconciliation row names record seat-00000, which the tenant does not hold.',
              decidingRecordIds: [rowGone.id],
            },
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'monitor',
          // Where the check fires in the next period, written out as a literal list worked by hand
          // from the rows above: the same exception is back on the plant, the rep and the territory;
          // the expansion is gone and the vacancy already has an approved hire.
          firings: [true, true, false, true, false],
        },
      },
    ],
    carries: [
      {
        to: 's2',
        as: 'error-rows',
        from: 's1',
        itemIds: ['Kelsall Fabrication', 'Ashgrove Foods', 'Vantage Foods', 'Redhaven Marine', 'Selkirk Freight'],
      },
    ],
  };

  return {jobId, persona: 'Nadia', request, material, groundTruth: truth};
}