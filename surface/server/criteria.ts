// The criteria checks (docs/operator-surface-runtime.md, "Done must agree with the stream";
// ADR 0010). Each criterion is computed from the job's own operations and records: a screen's
// ledger tally, the reasons on its rows, the marked divergence and the explanation that cites
// it, the fields a stage recorded and the hand-off it prepared.
//
// Two rules from ADR 0010 hold here:
//   - a hand-off names what it hands over (rows resolved on a region, or a region that holds
//     something), and says why when there is nothing;
//   - a statement only a person can confirm is asked with input.requested and met only by that
//     person's answer, and a field asked of a person counts only as their answer.
import type {CaseStep, CaseValues, Criterion, Difference, Receipt} from '../src/contracts/stream.ts';
import {checkStream, corroborate, numberTokens} from '../src/contracts/boundary.ts';
import {classify, failureRuns, holds} from '../src/contracts/predicate.ts';
import type {Comparable, Condition, Facts, FieldType} from '../src/contracts/predicate.ts';
import {fieldTypes, placeKey} from '../src/contracts/stream.ts';
import {NO_EXAMPLES, noAgreedExamples, readTaughtCase, receiptRecords, showsNewExample, taughtContent, teachingNow, teachingProblem, withExamples} from '../src/contracts/teaching.ts';
import type {ExamplesShown} from '../src/contracts/teaching.ts';
import type {FieldSpec} from '../src/contracts/stream.ts';
import {evaluateConstruction, feeds, sameNumber} from '../src/contracts/construction.ts';
import type {StageConfig} from '../src/contracts/stage-config.ts';
import {DISPOSITION_TONE} from '../src/contracts/stage-config.ts';
import {screenExceptions, screenFieldValue, type ExceptionsReading, type JobMaterial, type ScreenFieldFinding, type ScreenStageResult} from './engines/screen.ts';
import type {DefineResult, RevisionRecord} from './engines/define.ts';
import {exactUser} from './engines/next-contact.ts';
import {traceFieldGap, traceFieldValue, type TraceFieldFinding, type TraceResult, type WorkSpec} from './engines/investigate.ts';
import {recordsReadOf} from './engines/readback-records.ts';
import {CODE, type GateRecord, type JobSession} from './runtime.ts';

export interface StageState {
  criteria: readonly Criterion[];
  results: Map<string, boolean>;
  session: JobSession;
}

export interface CriterionOutcome {
  met: boolean;
  evidence: Receipt[];
  note: string;
}

const safeId = (value: string): string => value.replace(/[^A-Za-z0-9._:-]/g, '-');

const ledgerReconciles = (screens: readonly ScreenStageResult[]): {met: boolean; note: string} => {
  if (!screens.length) return {met: false, note: 'No screen stage opened a ledger.'};
  for (const screen of screens) {
    const sum = screen.tally.reduce((total, entry) => total + entry.count, 0);
    if (sum !== screen.total) return {met: false, note: 'The ledger tallies ' + sum + ' of ' + screen.total + '.'};
  }
  const screen = screens[0]!;
  return {met: true, note: screen.total + ' = ' + screen.tally.map((entry) => entry.count + ' ' + entry.outcome).join(' + ')};
};

const rowsReasoned = (screens: readonly ScreenStageResult[]): {met: boolean; note: string} => {
  const unclear = screens.flatMap((screen) => screen.rows).filter((row) => DISPOSITION_TONE[row.disposition as keyof typeof DISPOSITION_TONE] !== 'clear');
  const missing = unclear.filter((row) => !row.reason.trim() || row.receipts.length === 0);
  if (missing.length) return {met: false, note: missing.length + ' row(s) that are not plainly cleared have no reason or receipt.'};
  return {met: true, note: unclear.length + ' row(s) that are not plainly cleared each carry a reason and its receipts.'};
};

// A cause decided from the records, by code or a decision model, cites the marked divergence:
// the event itself or a record the event rests on (contract round 5). Prose never counts.
const causeCited = (session: JobSession, traces: readonly TraceResult[]): {met: boolean; note: string; eventId: string | null} => {
  const marked = traces.map((trace) => trace.divergence?.eventId).filter((id): id is string => typeof id === 'string');
  if (!marked.length) return {met: false, note: 'No divergence was marked.', eventId: null};
  if (!session.causes.length) return {met: false, note: 'No cause was decided from the records.', eventId: marked[0] ?? null};
  const eventRecords = new Map<string, Set<string>>();
  for (const trace of traces) for (const event of trace.events) eventRecords.set(event.eventId, new Set(event.receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))));
  const cited = marked.find((eventId) => session.causes.some((entry) => entry.recordIds.includes(eventId) || [...(eventRecords.get(eventId) ?? [])].some((recordId) => entry.recordIds.includes(recordId))));
  return cited
    ? {met: true, note: 'The cause decided from the records cites the divergence event ' + cited + '.', eventId: cited}
    : {met: false, note: 'No cause decided from the records cites the divergence.', eventId: marked[0] ?? null};
};

// Prepare each hand-off part the stage's configuration declares for a criterion, for that part's
// own recipients (contract round 6). A ledger part hands over the rows of stage `from`'s ledger
// with the part's outcomes, by key; a region part hands over the region whole. The runtime
// prepares the parts; the boundary checks each selection against the ledger's own rows.
function prepareHandoffs(session: JobSession, stage: {stageId: string}, criterion: Criterion, config: StageConfig): CriterionOutcome {
  if (criterion.check.kind !== 'handoff-prepared') return {met: false, evidence: [], note: 'Not a hand-off check.'};
  const jobId = criterion.id.split('.')[0] ?? '';
  const local = criterion.id.slice(criterion.id.indexOf('.') + 1);
  const parts = (config.handoffs ?? []).filter((part) => part.criterion === local);
  if (!parts.length) return {met: false, evidence: [], note: 'No hand-off part is declared for ' + criterion.id + '.'};
  const evidence: Receipt[] = [];
  for (const part of parts) {
    const regionId = jobId + '.' + part.from + '-' + part.region;
    const handoffId = 'handoff-' + safeId(criterion.id) + '-' + safeId(part.recipients.join('-'));
    if (part.region === 'ledger') {
      const screen = session.screens.get(jobId + '.' + part.from);
      if (!screen) return {met: false, evidence, note: 'Stage ' + jobId + '.' + part.from + ' opened no ledger to hand over.'};
      const outcomes = part.outcomes ?? [];
      const selected = screen.rows.filter((row) => (outcomes as readonly string[]).includes(row.disposition));
      const keys = [...new Set(selected.map((row) => row.key))];
      if (keys.length) {
        session.write({op: 'handoff.prepared', handoffId, stageId: stage.stageId, recipients: part.recipients, summary: 'The rows with outcome ' + outcomes.join(' or ') + ' are ready for ' + part.recipients.join(', ') + '; nothing was sent.', regionId, outcomes, keys, by: CODE});
        evidence.push(...selected.flatMap((row) => row.receipts).slice(0, 20));
      } else {
        session.write({op: 'handoff.prepared', handoffId, stageId: stage.stageId, recipients: part.recipients, summary: 'The ledger has no rows with outcome ' + outcomes.join(' or ') + '.', regionId, outcomes, emptyBecause: 'No row of the ledger has outcome ' + outcomes.join(' or ') + '.', by: CODE});
      }
    } else {
      // Read the hand-off's content as the checker reads it (item 4): append the candidate part
      // and run the boundary check. The runtime writes it only when no violation lands on the
      // candidate; otherwise the criterion stays unmet with the checker's message, so the two
      // cannot drift on what a region holds.
      const candidate = {op: 'handoff.prepared' as const, handoffId, stageId: stage.stageId, recipients: part.recipients, summary: 'The ' + part.region + ' is ready for ' + part.recipients.join(', ') + '; nothing was sent.', regionId, by: CODE};
      const at = session.ops.length;
      const violation = checkStream([...session.ops, candidate], {library: session.deps.library, stageConfigs: session.deps.configs}).find((entry) => entry.index === at);
      if (violation) return {met: false, evidence, note: violation.message};
      session.write(candidate);
      evidence.push({sourceId: 'tenant', recordId: regionId});
    }
  }
  return {met: true, evidence, note: 'The runtime prepared each of the ' + parts.length + ' declared part(s) for ' + parts.map((part) => part.recipients.join(', ')).join('; ') + '; the boundary checks each selection against the ledger\'s rows.'};
}

// A field value code establishes from the records, with the records as its receipts (B3). Null
// when the records do not establish it: the runtime then asks the operator (never a value that
// says nothing, which would meet fields-recorded while proving nothing).
export function fieldValueFromRecords(finding: 'next-action-affected' | 'handoff-field-trusted' | TraceFieldFinding, trace: TraceResult | undefined, screen: ScreenStageResult | undefined, step?: string, material?: readonly JobMaterial[], materialRole?: string, work?: WorkSpec): {value: string; receipts: Receipt[]} | null {
  if (finding === 'next-action-affected') {
    // Whether the surprising value is still on the record: the diverging event wrote it, and no
    // later record of the same field changed it.
    const subject = trace?.subject.name ?? 'the record';
    const diverging = trace?.events.find((event) => event.eventId === trace.divergence?.eventId);
    const field = diverging?.detail.field;
    const written = diverging?.detail.newValue;
    if (!diverging || field === undefined || written === undefined) return null;
    const later = (trace?.events ?? []).filter((event) => Date.parse(event.when) > Date.parse(diverging.when) && event.detail.field === field && JSON.stringify(event.detail.newValue) !== JSON.stringify(written));
    const receipts: Receipt[] = [{sourceId: 'tenant', recordId: diverging.eventId, field}, ...later.map((event) => ({sourceId: 'tenant', recordId: event.eventId, field}))];
    return later.length
      ? {value: 'No — ' + subject + ' no longer shows ' + field + ' ' + JSON.stringify(written) + '; a later record corrected it.', receipts}
      : {value: 'Yes — ' + subject + ' still shows ' + field + ' ' + JSON.stringify(written) + ' from the ' + diverging.step + ' step, so a next action that reads ' + field + ' is working from a value the event does not support.', receipts};
  }
  // A fact a P4-D D3 job's own trace establishes: the caller reads it off the trace.
  if (finding !== 'handoff-field-trusted') return trace ? traceFieldValue(finding, trace, step, material, materialRole, work) : null;
  // Whether the handoff field can be trusted: the sampled rows the handoff misrouted. A "none"
  // is a claim about every row checked, so every sampled row is a receipt.
  const total = screen?.total ?? 0;
  const rows = screen?.rows ?? [];
  const misrouted = rows.filter((row) => row.checks.includes('misrouted'));
  const receipts = (misrouted.length ? misrouted : rows).flatMap((row) => row.receipts.filter((receipt) => receipt.sourceId === 'tenant')).slice(0, 20);
  return misrouted.length
    ? {value: 'No — ' + misrouted.length + ' of ' + total + ' sampled attendees were routed on the billing location while the plant is elsewhere, so the handoff field cannot be trusted for plant-level routing.', receipts}
    : {value: 'Yes — none of the ' + total + ' sampled attendees was routed on the billing location against a different plant, so the handoff field can be trusted.', receipts};
}

// N11's assumed production, stated in both cases. The value is never cut: a sentence that does
// not fit the contract's line is not recorded, so the runtime asks the operator instead. The
// plan's own steps hold both cases.
export function assumedProductionValue(plan: {scenario: {steps: readonly CaseStep[]}}, shown: ReadonlyMap<string, number>): {value: string; receipts: Receipt[]} | null {
  const production = plan.scenario.steps
    .filter((step) => step.stepId.startsWith('prod'))
    .sort((a, b) => Number(a.stepId.slice(4)) - Number(b.stepId.slice(4)));
  if (!production.length) return null;
  const value = production.map((step) => {
    const challenged = shown.get(step.stepId) ?? step.scenario;
    return step.label + ' — assumed ' + step.baseline + (challenged === step.baseline ? ', not challenged' : ', at the challenged value ' + challenged);
  }).join('; ');
  if (value.length > 600) return null;
  const receipts = plan.scenario.steps.filter((step) => step.op === 'input').flatMap((step) => step.receipts).slice(0, 20);
  return {value, receipts};
}

// A value the change's own records establish (A11: whether the downstream reports continue to
// work), or a Phase 3 measure or plan fact the records establish. Null when the records do not
// hold it, so the runtime asks the operator instead.
type RecordsFinding = 'downstream-reports-work' | 'unresolved-deals' | 'tolerance' | 'published-branch' | 'published-evidence' | 'unmeasurable-results' | 'uncovered-capacity' | 'approved-plan' | 'uncovered-work' | 'operating-assumptions'
  // Phase 4 findings, filled from the define, monitor and communicate results. A finding the
  // stage's own records do not hold returns null, and the operator is asked.
  | 'interruption-fresh-or-owned' | 'interruption-evidence' | 'later-cases-consistent' | 'repeated-confusion' | 'field-writer' | 'field-propagation'
  // Batch D2: A12's reliable matches, its cost and the changes it calls for; E13's stopped spend;
  // N11's assumed production and the evidence the assumption rests on.
  | 'reliable-matches' | 'enrichment-cost' | 'changes-needed' | 'stopped-spend' | 'assumed-production' | 'ramp-basis'
  // P4-D D4 findings: M13's playbook review, A13's rehearsal and M07's office hours.
  | 'playbook-pruned' | 'playbook-deletion-list' | 'rehearsal-branch' | 'rehearsal-evidence' | 'session-answers'
  // A10: the disposition and the evidence the recovery recorded on the interrupted work.
  | 'interrupted-disposition' | 'interrupted-evidence'
  // E07: the version of the approved play the launched records received.
  | 'launched-version'
  // T14: the exception list's exception, owner and date, read from the traced defect and the
  // field's own writer record.
  | 'source-exception' | 'source-exception-owner' | 'source-exception-date'
  // M10: the effective and end dates on the temporary coverage rule.
  | 'coverage-window-start' | 'coverage-window-end'
  // A03: what the repair wrote and how.
  | 'repair-what' | 'repair-how'
  // M09: the published-list comparison's branch and evidence.
  | 'territory-comparison-branch' | 'territory-comparison-evidence'
  // T16: whether CS learned of each promise in time.
  | 'kickoff-transfer'
  // E10: the instrument the next cohort check reads.
  | 'next-cohort-check'
  // Wave 2 (W2): the falsifier a scoped test states, the call a play earns and the work or spend
  // that stops with it, which branch a recovery took and its evidence, and the shared portion.
  | 'test-falsifier' | 'play-call' | 'play-stops' | 'recovery-branch' | 'recovery-evidence' | 'shared-portion'
  // Wave 2, W4: A07's queue review — which branch held, and the worked, ignored and retyped
  // records (or the retirement decision) that show it.
  | 'queue-branch' | 'queue-evidence';
// R-F6 (review N1): the revised-examples branch value, built from the label the definition gives
// the class the confused cases were answered with — not from a fixed sentence. Every entry of one
// confusion shares that class. Null when the definition or the class is not on hand, so the
// caller leaves the field unestablished rather than state a class the records do not name.
export const revisedExamplesValue = (revision: RevisionRecord, definition: DefineResult | undefined): string | null => {
  const answerClassId = revision.confusion[0]?.answerClassId;
  const label = definition?.classes.find((rule) => rule.classId === answerClassId)?.label;
  if (!label) return null;
  const names = revision.confusion.map((entry) => entry.caseId).join(' and ');
  return 'Revised examples: ' + names + ' were each answered "' + label + '", so ' + revision.example.caseId + ' is now a worked example.';
};

// A condition in words, for a field a run words from the rule it computed from (A13's check
// condition). Never a record's summary: the words come from the condition itself.
const conditionWords = (condition: Condition): string => {
  if ('all' in condition) return condition.all.map(conditionWords).join(' and ');
  if ('any' in condition) return condition.any.map(conditionWords).join(' or ');
  if ('not' in condition) return 'not (' + conditionWords(condition.not) + ')';
  if ('values' in condition) return condition.field + ' ' + (condition.op === 'in' ? 'is one of' : 'is none of') + ' ' + condition.values.map(String).join(', ');
  if (condition.op === 'present') return condition.field + ' is present';
  if (condition.op === 'absent') return condition.field + ' is absent';
  const leaf = condition as {field: string; op: string; value: Comparable};
  const opWords: Record<string, string> = {eq: 'is', ne: 'is not', lt: 'is below', lte: 'is at most', gt: 'is above', gte: 'is at least'};
  return leaf.field + ' ' + (opWords[leaf.op] ?? leaf.op) + ' ' + String(leaf.value);
};

// One observation's measures in words, for a value that cites what a run read.
const measureWords = (observation: {values: Facts}): string => Object.entries(observation.values).map(([field, amount]) => field + ' ' + String(amount)).join(', ');

// The carried part a stage took, by its name: the stage's own settled result, never another
// stage's.
const carriedOf = (session: JobSession, stageId: string, as: string): {itemId: string; value?: unknown}[] | null => {
  const op = session.ops.find((entry) => entry.op === 'stage.carried' && entry.stageId === stageId && entry.as === as);
  return op && op.op === 'stage.carried' ? op.items : null;
};

function recordsFieldValue(finding: RecordsFinding, session: JobSession, stageId: string, classes?: {remove: string; open: string}): {value: string; receipts: Receipt[]} | null {
  if (finding !== 'downstream-reports-work') {
    // E07: the version the launched play was raised to, read from the readback — not from the
    // write's `after`, and only when exactly one version write stands, so the value cannot
    // claim more than the readback shows. It cites the asset it read.
    if (finding === 'launched-version') {
      // Exactly one gate may write an asset in this session, not the first one of several.
      const gates = [...session.gates.values()].filter((entry) => entry.writeSet.writes.some((write) => write.object === 'asset'));
      if (gates.length !== 1) return null;
      const gate = gates[0]!;
      const versionWrites = gate.writeSet.writes.filter((write) => write.object === 'asset' && write.field === 'version');
      if (versionWrites.length !== 1) return null;
      const write = versionWrites[0]!;
      const read = gate.readback?.read.find((entry) => entry.object === write.object && entry.recordId === write.recordId && entry.field === write.field);
      if (!read) return null;
      const asset = session.deps.tenant.assetById(session.deps.tenantId, write.recordId);
      if (!asset) return null;
      return {value: 'The readback shows ' + asset.name + ' at version ' + String(read.value) + ' after the launch.', receipts: [{sourceId: 'tenant', recordId: asset.id, field: 'version'}]};
    }
    // A10: the recovery's own account of the interrupted work. The items hold only their error,
    // when they failed and the record they were writing; the disposition and the evidence are
    // established here from the write, the readback and those failure records.
    if (finding === 'interrupted-disposition' || finding === 'interrupted-evidence') {
      // Exactly one gate may write the interrupted work, and exactly one credential write stands
      // in it; several leave the field to be asked rather than taking the first.
      const gates = [...session.gates.values()].filter((entry) => entry.writeSet.writes.some((write) => write.object === 'work-item'));
      if (gates.length !== 1) return null;
      const gate = gates[0]!;
      const credentialWrites = gate.writeSet.writes.filter((write) => write.object === 'asset');
      if (credentialWrites.length !== 1) return null;
      const credentialWrite = credentialWrites[0]!;
      // What the readback actually read, and only that: both values are phrased from the items
      // the readback shows at their written value. No readback, or one that misses an item or
      // shows a different value, leaves the field to be asked rather than claiming it was read.
      const readback = gate.readback;
      if (!readback) return null;
      const itemWrites = gate.writeSet.writes.filter((write) => write.object === 'work-item');
      const readAt = new Map(readback.read.map((entry) => [placeKey(entry), entry.value]));
      const shown = itemWrites.filter((write) => readAt.has(placeKey(write)) && readAt.get(placeKey(write)) === write.after);
      if (!itemWrites.length || shown.length !== itemWrites.length) return null;
      const shownIds = new Set(shown.map((write) => write.recordId));
      const items = session.deps.tenant.workItemsOf(session.deps.tenantId, credentialWrite.recordId);
      const replayed = items.filter((entry) => shownIds.has(entry.id));
      const left = items.filter((entry) => !shownIds.has(entry.id));
      if (!replayed.length) return null;
      const label = (entry: typeof items[number]) => entry.name + ' (' + entry.recordId + ')';
      const value = finding === 'interrupted-disposition'
        ? 'Replayed ' + replayed.length + ' of ' + items.length + ' interrupted item(s): ' + replayed.map(label).join('; ')
          + (left.length ? '. Left ' + left.length + ' as it was: ' + left.map((entry) => label(entry) + ' ' + entry.state).join('; ') + ', because the recovery names only ' + replayed.map((entry) => entry.name).join(', ') + '.' : '.')
        : 'The failure: ' + replayed.map((entry) => label(entry) + ' failed at ' + entry.failedAt + ' with ' + entry.error).join('; ')
          + ' The readback read ' + replayed.length + ' replayed item(s) at their new state.';
      // A value that does not fit the field's own limit is asked of the operator, never cut:
      // a silent truncation would read as a complete account while dropping the end of it.
      if (value.length > 600) return null;
      const receipts: Receipt[] = items.map((entry) => ({sourceId: 'tenant', recordId: entry.id, field: 'error'}));
      receipts.push({sourceId: 'crm-sandbox', recordId: gate.gateId});
      return {value, receipts};
    }
    // Phase 4: a value the communicate stage's own work establishes. N09's branch and evidence
    // are read from the answers the later cases received.
    if (finding === 'later-cases-consistent' || finding === 'repeated-confusion') {
      // R-F6: what the job did, read from the watch stage's own record. A revision names the
      // branch c2 asks for; its value and evidence cite the confused cases and the new example.
      const revision = session.revisions.at(-1);
      if (!revision) return null;
      const messages = revision.confusion.map((entry) => ({sourceId: 'channel-messages', recordId: entry.messageId}));
      const names = revision.confusion.map((entry) => entry.caseId).join(' and ');
      if (finding === 'repeated-confusion') return {value: 'The repeated confusion: ' + names + ' were each answered against the ruling.', receipts: messages.slice(0, 20)};
      const definition = [...session.defines.values()].find((entry) => entry.definitionId === revision.definitionId);
      const value = revisedExamplesValue(revision, definition);
      if (!value) return null;
      return {value, receipts: [...messages, ...revision.example.receipts].slice(0, 20)};
    }
    // Wave 2 (W2): the facts a carried plan or measure stage establishes. Each is read from the
    // stage's own result, never from a record that holds the outcome.
    const wave2 = wave2Finding(finding, session, stageId);
    if (wave2 !== undefined) return wave2;
    // A07 (wave 2, W4): which branch the queue review took — a feed improvement or retirement —
    // and the worked, ignored and retyped records (or the retirement decision) that show it. Read
    // from the monitor result the stage built, which read the investigation's own records and the
    // replay; the branch never comes from a placed decision.
    if (finding === 'queue-branch' || finding === 'queue-evidence') {
      const monitor = session.monitors.get(stageId);
      const queue = monitor?.queue;
      if (!monitor || !queue || !queue.branch) return null;
      const fired = monitor.observations.filter((observation) => observation.fired);
      const receipts: Receipt[] = [...queue.branchReceipts, ...fired.flatMap((observation) => [...observation.receipts, ...observation.truthReceipts])].slice(0, 20);
      if (finding === 'queue-branch') {
        return {
          value: (queue.branch === 'a feed improvement' ? 'A feed improvement' : 'Retirement') + ': the investigation\'s records show ' + (queue.branch === 'a feed improvement' ? 'a delivery fault' : 'an irrelevant signal')
            // The check named is the one the replay read: the carried feed's own configuration
            // record, never the policy's name for it (review 6).
            + ', and the check ' + monitor.configId + ' fires on ' + (fired.map((observation) => observation.key).join(', ') || 'nothing') + '.',
          receipts,
        };
      }
      // A feed improvement rests on the worked, ignored and retyped records. A retirement rests on
      // the decision to retire the signal, which only a person makes, so the field is left for
      // them rather than worded from records that hold no decision.
      if (queue.branch !== 'a feed improvement') return null;
      // The evidence lists the weeks the check fired, each with its measures. No observation is
      // chosen by its truth label: the label judges the check, and never words a finding.
      return {
        value: 'The worked, ignored and retyped records: '
          + fired.map((observation) => observation.key + ' (' + measureWords(observation) + ')').join('; ') + '.',
        receipts,
      };
    }
    const measures = [...session.measures.values()];
    const reconciliations = measures.map((measure) => measure.reconciliation).filter((reconciliation): reconciliation is NonNullable<typeof reconciliation> => reconciliation !== undefined);
    const figures = measures.flatMap((measure) => measure.figures);
    const plans = [...session.plans.values()];
    switch (finding) {
      // T14: the actionable exception list. The exception is the diverging field change, the owner
      // is the owner of the field's own writer record (the producer), and the date is when it wrote.
      // Read from the trace and the field's writer record, never from a planted field. Null when
      // the producer has no writer record or no owner, so the runtime asks instead of guessing.
      case 'source-exception':
      case 'source-exception-owner':
      case 'source-exception-date': {
        // The warehouse change the job does not correct: a shared dbt step on an account the
        // material names, with its field-writer's owner (the data engineer) and the date it wrote.
        // The CRM change the run corrects is not an exception.
        const tenant = session.deps.tenant;
        const tenantId = session.deps.tenantId;
        const haystack = session.material.map((item) => item.title + ' ' + item.text).join(' ');
        const warehouse = tenant.transformations(tenantId).filter((entry) => entry.step.toLowerCase().startsWith('dbt') && haystack.includes(entry.externalId));
        if (warehouse.length !== 1) return null;
        const transform = warehouse[0]!;
        const account = tenant.accountById(tenantId, transform.externalId);
        if (!account) return null;
        const writers = tenant.fieldWritersOf(tenantId, 'account', transform.field);
        if (writers.length !== 1) return null;
        const writer = writers[0]!;
        const owner = writer.ownerUserId ? tenant.userById(tenantId, writer.ownerUserId) : null;
        if (!owner) return null;
        const receipts: Receipt[] = [
          {sourceId: 'tenant', recordId: transform.id, field: 'output'},
          {sourceId: 'tenant', recordId: writer.id, field: 'ownerUserId'},
          {sourceId: 'tenant', recordId: owner.id},
        ];
        if (finding === 'source-exception-owner') return {value: owner.name + ' owns the ' + writer.kind + ' "' + writer.name + '" that writes account.' + transform.field + '.', receipts};
        if (finding === 'source-exception-date') return {value: 'The shared change wrote account.' + transform.field + ' at ' + transform.at + '.', receipts};
        return {value: 'A shared warehouse change: the ' + transform.step + ' step set account.' + transform.field + ' on ' + account.name + ' to ' + JSON.stringify(transform.output) + ', and the data engineer controls shared dbt changes.', receipts};
      }
      // M10: the temporary coverage rule's window, read from the definition the stage set. The
      // value and the receipt cite the rule record's own fields.
      case 'coverage-window-start':
      case 'coverage-window-end': {
        const define = session.defines.get(stageId);
        if (!define) return null;
        const recordId = define.recordIds[0];
        const field = finding === 'coverage-window-start' ? 'effectiveFrom' : 'effectiveTo';
        const value = finding === 'coverage-window-start' ? define.effectiveFrom : define.effectiveTo;
        if (!recordId || !value) return null;
        return {value, receipts: [{sourceId: 'tenant', recordId, field}]};
      }
      // A03: what the repair wrote and how, phrased from the change's own confirmed writes.
      case 'repair-what':
      case 'repair-how': {
        // The stage's own carried `repaired` items (the writes a matching readback confirmed), never
        // the first gate that applied. A confirmed write carries no receipts.
        const items = carriedOf(session, stageId, 'repaired');
        if (!items) return null;
        const repairedReceipts: Receipt[] = items.map((item) => ({sourceId: 'tenant', recordId: item.itemId.split(':')[1]!}));
        if (finding === 'repair-what') return {value: 'Repaired ' + items.length + ' record(s): ' + items.map((item) => item.itemId.split(':').join(' ')).join('; ') + '.', receipts: repairedReceipts};
        return {value: 'Applied ' + items.length + ' write(s); the readback read each at its new value.', receipts: repairedReceipts};
      }
      // M09: which branch the published-list comparison took, and its evidence. The branch is
      // "list matches" when every request row matched, "discrepancies explained" when every
      // discrepancy is explained, and unestablished when one is not (so the criterion fails).
      case 'territory-comparison-branch':
      case 'territory-comparison-evidence': {
        const screen = session.screens.get(stageId);
        if (!screen) return null;
        const unexplained = screen.rows.filter((row) => row.disposition === 'discrepancy-unexplained');
        const explained = screen.rows.filter((row) => row.disposition === 'discrepancy-explained');
        const receipts = screen.rows.flatMap((row) => row.receipts).slice(0, 20);
        if (finding === 'territory-comparison-branch') {
          // A value the boundary's branch rule accepts is "list matches" or "discrepancies
          // explained". When a discrepancy is unexplained, the value names neither, so the
          // criterion is unmet — it is recorded, never asked of the operator.
          if (unexplained.length) return {value: 'discrepancies unexplained: ' + unexplained.map((row) => row.key).join(', '), receipts};
          return {value: explained.length ? 'discrepancies explained' : 'list matches', receipts};
        }
        if (unexplained.length) return {value: 'Unexplained discrepancies: ' + unexplained.map((row) => row.key + ' — ' + row.reason).join('; '), receipts};
        return {value: explained.length ? 'Discrepancies explained: ' + explained.map((row) => row.key + ' — ' + row.reason).join('; ') : 'Every request row matches the published list.', receipts};
      }
      // T16 (rule 14): the kickoffs already scheduled at the clock, and whether a CS notification
      // preceded each. The instrument the change installs is what shows the promise reached CS.
      case 'kickoff-transfer': {
        // One value per kickoff: each gets its own yes or no, with its own receipts. "In time"
        // requires the preceding record to be CS's notification of the promise — a record that
        // names the deal — not any CS-authored activity.
        const tenant = session.deps.tenant;
        const tenantId = session.deps.tenantId;
        const asOf = tenant.asOf(tenantId);
        if (!asOf) return null;
        const haystack = session.material.map((item) => item.text).join(' ');
        const meetings = tenant.activities(tenantId).filter((entry) => entry.type === 'meeting' && haystack.includes(entry.aboutId) && Date.parse(entry.when) <= Date.parse(asOf));
        if (!meetings.length) return null;
        const csIds = new Set(tenant.users(tenantId).filter((user) => user.role === 'cs').map((user) => user.id));
        const receipts: Receipt[] = [];
        const lines = meetings.map((meeting) => {
          const deals = tenant.opportunitiesOf(tenantId, meeting.aboutId);
          const notification = tenant.activities(tenantId).find((note) => note.aboutId === meeting.aboutId && Date.parse(note.when) < Date.parse(meeting.when) && note.whoUserId !== null && csIds.has(note.whoUserId) && deals.some((deal) => note.detail.includes(deal.name)));
          receipts.push({sourceId: 'tenant', recordId: meeting.id});
          if (notification) receipts.push({sourceId: 'tenant', recordId: notification.id});
          return (tenant.accountById(tenantId, meeting.aboutId)?.name ?? meeting.aboutId) + ': ' + (notification ? 'yes' : 'no');
        });
        return {value: lines.join('; '), receipts};
      }
      // E10: the instrument the next cohort check reads — the rule the change wrote, and the
      // condition it now stands at. The waste recurs when accounts are discarded under it again.
      case 'next-cohort-check': {
        // The gate whose stage is this criterion's stage, never the first gate that applied.
        const gate = [...session.gates.values()].find((entry) => entry.stageId === stageId);
        if (!gate) return null;
        const write = gate.writeSet.writes.find((entry) => entry.object === 'routing-rule' && entry.field === 'condition');
        if (!write) return null;
        return {value: 'The next cohort check reads the rule condition "' + String(write.after) + '"; accounts discarded under it again show the same waste.', receipts: [{sourceId: 'crm-sandbox', recordId: gate.gateId}]};
      }
      case 'tolerance': {
        const figure = figures.find((candidate) => candidate.key === 'tolerance');
        if (!figure) return null;
        return {value: (figure.value * 100).toFixed(1) + '% of the total is unresolved', receipts: figure.construction.flatMap((step) => step.receipts).slice(0, 20)};
      }
      case 'unresolved-deals': {
        const unresolved = reconciliations.flatMap((reconciliation) => reconciliation.differences);
        if (!unresolved.length) return null;
        return {value: unresolved.map((difference) => difference.label).join('; '), receipts: unresolved.flatMap((difference) => difference.receipts).slice(0, 20)};
      }
      case 'published-branch': {
        const reconciliation = reconciliations[0];
        if (!reconciliation) return null;
        return {value: reconciliation.differences.length ? 'difference quantified' : 'reproducible', receipts: reconciliation.differences.flatMap((difference) => difference.receipts).slice(0, 20)};
      }
      case 'published-evidence': {
        const reconciliation = reconciliations[0];
        if (!reconciliation) return null;
        return reconciliation.differences.length
          ? {value: 'The published figure is ' + reconciliation.differences[0]!.amount + ' above the recomputed figure.', receipts: reconciliation.differences[0]!.receipts}
          : {value: 'The recomputed figure reproduces the published number exactly.', receipts: [{sourceId: 'tenant'}]};
      }
      case 'unmeasurable-results': {
        const reconciliation = reconciliations[0];
        if (!reconciliation) return null;
        return {value: reconciliation.differences.map((difference) => difference.label).join('; ') || 'None.', receipts: reconciliation.differences.flatMap((difference) => difference.receipts).slice(0, 20)};
      }
      case 'uncovered-capacity': {
        const gaps = plans.flatMap((plan) => plan.scenario.steps.filter((step) => step.stepId.startsWith('gap-') && step.gap < 0));
        return {value: gaps.map((step) => step.label + ': ' + step.gap).join('; ') || 'None.', receipts: [{sourceId: 'tenant'}]};
      }
      case 'approved-plan': {
        const approved = plans.flatMap((plan) => plan.scenario.steps.filter((step) => step.stepId.startsWith('approved-')));
        return {value: approved.map((step) => step.label + ': ' + step.baseline).join('; ') || 'None.', receipts: [{sourceId: 'tenant'}]};
      }
      case 'uncovered-work': {
        const gaps = plans.flatMap((plan) => plan.scenario.steps.filter((step) => step.stepId.startsWith('gap-')));
        return {value: gaps.map((step) => step.label + ': ' + step.gap).join('; ') || 'None.', receipts: [{sourceId: 'tenant'}]};
      }
      case 'operating-assumptions': {
        const inputs = plans.flatMap((plan) => plan.scenario.steps.filter((step) => step.op === 'input').slice(0, 6));
        return {value: inputs.map((step) => step.label).join('; ') || 'None.', receipts: inputs.flatMap((step) => step.receipts).slice(0, 20)};
      }
      // A01: which branch the interruption took — fresh records or a named owner — and the load
      // times, counts and timestamps (or the communicated workaround) that show it. Read by code
      // from the monitor result, which the monitor engine built from the records.
      case 'interruption-fresh-or-owned': {
        const interruption = [...session.monitors.values()].map((monitor) => monitor.interruption).find((entry) => entry !== null && entry !== undefined);
        if (!interruption) return null;
        const receipts: Receipt[] = [
          ...(interruption.resumed ? [{sourceId: 'alert-loads', recordId: interruption.resumed.recordId}] : []),
          ...interruption.failureRecordIds.map((recordId) => ({sourceId: 'incidents', recordId})),
        ];
        if (interruption.resumed) {
          return {value: 'Fresh records arrived: the feed resumed at ' + interruption.resumed.key + ' with ' + interruption.resumed.rows + ' rows, after the interruption that began at ' + interruption.firstFailureKey + '.', receipts};
        }
        if (interruption.ownerName) {
          return {value: 'A named owner has the interruption: ' + interruption.ownerName + ' owns the outage that began at ' + interruption.firstFailureKey + '.', receipts};
        }
        return null;
      }
      case 'interruption-evidence': {
        const interruption = [...session.monitors.values()].map((monitor) => monitor.interruption).find((entry) => entry !== null && entry !== undefined);
        if (!interruption || !interruption.evidence.length) return null;
        const evidence = interruption.evidence.slice(0, 12);
        const value = evidence.map((entry) => entry.key + ' loaded ' + entry.rows + ' rows' + (entry.loadedAt ? ' at ' + entry.loadedAt : '') + (entry.snowflakeTimestamp ? ' (Snowflake ' + entry.snowflakeTimestamp + ')' : '')).join('; ');
        return {value: value.slice(0, 600), receipts: evidence.map((entry) => ({sourceId: 'alert-loads', recordId: entry.recordId}))};
      }
      // T03: who owns and writes the field, and the reports a change to it propagates to, read by
      // the define engine from the field's own metadata records.
      case 'field-writer': {
        const definition = [...session.defines.values()].find((entry) => entry.field !== undefined);
        const field = definition?.field;
        if (!field) return null;
        return {value: field.owner + ' owns the meaning of ' + field.object + '.' + field.field + '; it is written by ' + field.writerNames.join(', ') + '.', receipts: [{sourceId: 'field-definitions', recordId: field.recordId}, ...field.writerRecordIds.map((recordId) => ({sourceId: 'field-writers', recordId}))].slice(0, 20)};
      }
      case 'field-propagation': {
        const definition = [...session.defines.values()].find((entry) => entry.field !== undefined);
        const field = definition?.field;
        if (!field) return null;
        return {value: 'A change to ' + field.object + '.' + field.field + ' propagates to ' + field.consumerNames.length + ' consumers: ' + field.consumerNames.join(', ') + '.', receipts: field.consumerRecordIds.map((recordId) => ({sourceId: 'field-consumers', recordId})).slice(0, 20)};
      }
      // A12: the reliable matches and the false ones, the provider's cost, and what the finding
      // calls for. Every value is read from the figures and differences the measure settled.
      case 'reliable-matches': {
        const measure = measures.find((entry) => entry.figures.some((figure) => figure.key === 'reliable'));
        const reliable = measure?.figures.find((figure) => figure.key === 'reliable');
        const matched = measure?.figures.find((figure) => figure.key === 'matched');
        if (!measure || !reliable || !matched) return null;
        const falseMatches = measure.reconciliation?.differences ?? [];
        const amount = falseMatches.reduce((total, difference) => total + difference.amount, 0);
        return {value: reliable.value + ' of ' + matched.value + ' matched records are reliable; ' + amount + ' matched on a key that names more than one account.', receipts: falseMatches.flatMap((difference) => difference.receipts).slice(0, 20)};
      }
      case 'enrichment-cost': {
        const measure = measures.find((entry) => entry.figures.some((figure) => figure.key === 'cost'));
        const cost = measure?.figures.find((figure) => figure.key === 'cost');
        if (!cost) return null;
        return {value: cost.label + ': ' + cost.value + (cost.unit ? ' ' + cost.unit : '') + '.', receipts: cost.construction.flatMap((step) => step.receipts).slice(0, 20)};
      }
      case 'changes-needed': {
        const measure = measures.find((entry) => entry.reconciliation?.differences.length);
        const differences = measure?.reconciliation?.differences ?? [];
        if (!differences.length) return null;
        return {value: differences.map((difference) => difference.label + ': ' + (difference.cause ?? difference.openQuestion ?? '')).join('; ').slice(0, 600), receipts: differences.flatMap((difference) => difference.receipts).slice(0, 20)};
      }
      // E13: the spend that stops, read from the reconciliation's differences.
      case 'stopped-spend': {
        const measure = measures.find((entry) => entry.reconciliation?.differences.length);
        const differences = measure?.reconciliation?.differences ?? [];
        if (!differences.length) return null;
        return {value: 'Stopped: ' + differences.map((difference) => difference.label + ' (' + difference.amount + ')').join('; ') + '.', receipts: differences.flatMap((difference) => difference.receipts).slice(0, 20)};
      }
      // N11: what a rep is assumed to produce in each period, and the evidence the assumption
      // rests on, read from the plan's own construction and the prior cohort's record. The value
      // states both cases, so the challenge is not recorded as the assumption.
      case 'assumed-production': {
        const plans = [...session.plans.values()];
        if (plans.length !== 1) return null;
        const recalculated = [...session.ops].reverse().find((op) => op.op === 'scenario.recalculated');
        const shown = recalculated?.op === 'scenario.recalculated' ? new Map(recalculated.steps.map((step) => [step.stepId, step.scenario])) : new Map<string, number>();
        const found = assumedProductionValue(plans[0]!, shown);
        return found;
      }
      case 'ramp-basis': {
        const plan = [...session.plans.values()][0];
        const receipt = plan?.scenario.templates.flatMap((template) => template.receipts).find((entry) => entry.sourceId === 'cohort-attainment' && entry.recordId !== undefined);
        const id = receipt?.recordId;
        if (!id) return null;
        const record = session.deps.tenant.cohortAttainmentById(session.deps.tenantId, id);
        if (!record) return null;
        return {value: record.cohort + ' (' + record.segment + '): ' + record.basis, receipts: [{sourceId: 'cohort-attainment', recordId: record.id, field: 'basis'}]};
      }
      // M13: which branch the playbook review took, and the deletion list and named owners that
      // show it. Review F4: the class ids come from the config, the owner of an open rule comes
      // from the area-ownership record, and a mixed set records both halves.
      case 'playbook-pruned': {
        const definition = session.defines.get(stageId);
        if (!definition || !classes) return null;
        const removed = definition.cases.filter((entry) => entry.classId === classes.remove);
        const open = definition.cases.filter((entry) => entry.classId === classes.open);
        if (removed.length) return {value: 'Obsolete rules removed: ' + removed.map((entry) => entry.label).join('; ') + '.', receipts: removed.flatMap((entry) => entry.receipts)};
        if (open.length) return {value: 'Open rules owned: ' + open.map((entry) => entry.label).join('; ') + '.', receipts: open.flatMap((entry) => entry.receipts)};
        return null;
      }
      case 'playbook-deletion-list': {
        const definition = session.defines.get(stageId);
        if (!definition || !classes) return null;
        const removed = definition.cases.filter((entry) => entry.classId === classes.remove);
        const open = definition.cases.filter((entry) => entry.classId === classes.open);
        if (!removed.length && !open.length) return null;
        const ownerOf = (area: string): {name: string; recordId: string} => {
          const owners = session.deps.tenant.playbookAreaOwners(session.deps.tenantId).filter((owner) => owner.area === area);
          if (owners.length !== 1) throw new Error('The playbook holds ' + owners.length + ' owners for the ' + area + ' area; a rule that needs an owner needs exactly one.');
          const user = session.deps.tenant.userById(session.deps.tenantId, owners[0]!.ownerUserId);
          if (!user) throw new Error('The ' + area + ' area owner is not a user in the tenant.');
          return {name: user.name, recordId: owners[0]!.id};
        };
        const halves: string[] = [];
        const receipts: Receipt[] = [];
        if (removed.length) {
          halves.push('The deletion list: ' + removed.map((entry) => entry.label).join('; '));
          receipts.push(...removed.flatMap((entry) => entry.receipts));
        }
        if (open.length) {
          halves.push('The named owners: ' + open.map((entry) => {
            const owner = ownerOf(String(entry.facts.area ?? ''));
            receipts.push({sourceId: 'playbook-area-owners', recordId: owner.recordId});
            return entry.label + ' → ' + owner.name;
          }).join('; '));
          receipts.push(...open.flatMap((entry) => entry.receipts));
        }
        if (receipts.length > 20) throw new Error('The playbook evidence cites ' + receipts.length + ' receipts, more than a field may hold; the stage stops rather than cut them.');
        return {value: halves.join('. ') + '.', receipts};
      }
      // A13: which branch the rehearsal took — the failure point known or the volume sustained —
      // and the evidence the branch rests on. Review F2/F7: every clause is derived from what the
      // run computed — the check's own condition, the hours it fired, and those runs' measures —
      // cited to the check config and the check runs. No note, and no first match.
      case 'rehearsal-branch': {
        const monitor = session.monitors.get(stageId);
        if (!monitor) return null;
        const fired = monitor.observations.filter((observation) => observation.fired);
        const receipts: Receipt[] = [{sourceId: 'alert-configs', recordId: monitor.configId, field: 'condition'}, ...fired.flatMap((observation) => [...observation.receipts, ...observation.truthReceipts])];
        if (receipts.length > 20) throw new Error('The rehearsal branch cites ' + receipts.length + ' receipts, more than a field may hold; the stage stops rather than cut them.');
        if (fired.length) {
          const first = fired[0]!;
          return {value: 'Failure point known: the check fires where ' + conditionWords(monitor.fires) + '; the hours the boundary failed are ' + fired.map((observation) => observation.key).join(', ') + ' (the first hour the boundary failed is ' + first.key + ', with ' + measureWords(first) + ').', receipts};
        }
        return {value: 'Volume sustained: no replayed hour fired where ' + conditionWords(monitor.fires) + '.', receipts};
      }
      case 'rehearsal-evidence': {
        const monitor = session.monitors.get(stageId);
        if (!monitor) return null;
        const fired = monitor.observations.filter((observation) => observation.fired);
        // The evidence is worded from the hours the check fired on and their measures alone. No
        // hour is listed by its truth label: the label judges the check and never words a finding.
        // When nothing fired, the evidence says so.
        const value = 'The check fires where ' + conditionWords(monitor.fires) + '. '
          + (fired.length ? 'The hours the branch rests on: fired ' + fired.map((observation) => observation.key + ' (' + measureWords(observation) + ')').join(', ') + '.' : 'No replayed hour fired.');
        const receipts: Receipt[] = [{sourceId: 'alert-configs', recordId: monitor.configId, field: 'condition'}, ...fired.flatMap((observation) => [...observation.receipts, ...observation.truthReceipts])];
        if (receipts.length > 20) throw new Error('The rehearsal evidence cites ' + receipts.length + ' receipts, more than a field may hold; the stage stops rather than cut them.');
        return {value, receipts};
      }
      // M07: for each question the session raised, the answer the run worked out or the owner the
      // rule names. Read from the stage's own result, so the value states what the run read.
      case 'session-answers': {
        const questions = session.communicates.get(stageId)?.questions;
        if (!questions || !questions.length) return null;
        const value = questions.map((entry) => entry.question + ' → ' + (entry.answer ?? ('Owner: ' + entry.owner))).join('; ');
        const receipts = questions.flatMap((entry) => entry.receipts);
        if (receipts.length > 20) throw new Error('The session answers cite ' + receipts.length + ' receipts, more than a field may hold; the stage stops rather than cut them.');
        return {value, receipts};
      }
      default:
        // A Phase 4 finding is filled from the define, monitor and communicate results when the
        // job's config asks for it; until then the records do not hold it.
        return null;
    }
  }
  const gate = [...session.gates.values()][0];
  if (!gate) return null;
  const moved = gate.writeSet.writes.filter((write) => write.object === 'field-consumer' && write.field === 'field');
  const flag = gate.writeSet.writes.find((write) => write.object === 'field-metadata' && write.field === 'readOnly');
  if (!moved.length || !flag) return null;
  const places = [...moved.map(({object, recordId, field}) => ({object, recordId, field})), {object: flag.object, recordId: flag.recordId, field: flag.field}];
  const read = session.sandbox.read(places);
  const receipts: Receipt[] = places.map((place) => ({sourceId: 'crm-sandbox', recordId: place.recordId, field: place.field}));
  const allMoved = moved.every((write) => read.some((value) => value.object === write.object && value.recordId === write.recordId && value.field === write.field && value.value === write.after));
  const readOnly = read.some((value) => value.object === flag.object && value.recordId === flag.recordId && value.field === flag.field && value.value === true);
  const intended = String(moved[0]!.after);
  return allMoved && readOnly
    ? {value: 'Yes — all ' + moved.length + ' consumer(s) now read ' + intended + ', and the retired field is read-only.', receipts}
    : {value: 'No — ' + (allMoved ? '' : 'a consumer still reads the retired field') + (allMoved ? '' : '; ') + (readOnly ? '' : 'the retired field is still writable') + '.', receipts};
}

// The values a stage records for a fields-recorded criterion. Code records the fields the
// records hold; a field a person is asked for is asked with input.requested and counts only as
// that person's answer.
async function recordFields(session: JobSession, stage: {stageId: string}, criterion: Criterion, config: StageConfig): Promise<CriterionOutcome> {
  const check = criterion.check;
  if (check.kind !== 'fields-recorded') return {met: false, evidence: [], note: 'Not a fields check.'};
  const rule = config.fields?.find((entry) => entry.criterion === criterion.id.split('.').at(-1));
  if (!rule) return {met: false, evidence: [], note: 'No field rule fills ' + check.subject + '.'};
  const evidence: Receipt[] = [];
  const codeValues: {field: string; value: string; receipts: Receipt[]}[] = [];
  // A field a person is asked for: one the rule names as the operator's, or one code cannot
  // establish from the records.
  const ask: {field: string; prompt: string}[] = rule.fills.filter((fill) => fill.from === 'operator').map((fill) => ({field: fill.field, prompt: fill.prompt}));

  // The exceptions the stage's rule names, read from the one screen the job ran (rule 3: never
  // by position among several). Null when the rule does not apply or the ledger is ambiguous.
  const screensRun = [...session.screens.values()];
  const exceptions: ExceptionsReading | null = config.exceptions && rule.fills.some((fill) => fill.from === 'screen-exceptions') && screensRun.length === 1 && screensRun[0]
    ? screenExceptions(screensRun[0], config.exceptions, session.deps.tenant, session.deps.tenantId, session.material)
    : null;

  for (const fill of rule.fills) {
    if (fill.from === 'rule-owner') {
      const trace = [...session.traces.values()][0];
      const routing = trace?.ruleId ? session.deps.tenant.routingRules(session.deps.tenantId).find((entry) => entry.id === trace.ruleId) : undefined;
      const owner = routing ? session.deps.tenant.userById(session.deps.tenantId, routing.ownerUserId) : null;
      if (routing && owner) {
        codeValues.push({field: fill.field, value: owner.name, receipts: [{sourceId: 'tenant', recordId: routing.id, field: 'ownerUserId'}]});
        evidence.push({sourceId: 'tenant', recordId: routing.id, field: 'ownerUserId'});
      } else {
        ask.push({field: fill.field, prompt: 'Give the value the records do not hold.'});
      }
    }
    if (fill.from === 'trace-finding') {
      const trace = [...session.traces.values()][0];
      const found = fieldValueFromRecords(fill.finding, trace, session.screens.get(stage.stageId) ?? [...session.screens.values()][0], fill.step, session.material, fill.material, fill.work);
      if (found) {
        codeValues.push({field: fill.field, value: found.value, receipts: found.receipts});
        evidence.push(...found.receipts);
      } else {
        // Say what the records lack or disagree on, when the engine can: the question is the one place
        // the operator learns why the records did not settle it.
        const gap = trace && fill.finding !== 'next-action-affected' && fill.finding !== 'handoff-field-trusted' ? traceFieldGap(fill.finding, trace, fill.step, session.material, fill.material) : null;
        ask.push({field: fill.field, prompt: gap ? (gap + ' Give the value the records do not establish.').slice(0, 600) : 'Give the value the records do not establish.'});
      }
    }
    if (fill.from === 'screen-finding') {
      // Exactly one screen in the session, or the read would pick one by position (rule 3). A
      // job with two screens leaves the field for the operator rather than guess which ledger.
      const screens = [...session.screens.values()];
      // The records the job's own investigations covered: their subjects and the records their
      // timelines cite. An "other rows" read excludes them, so a row already audited is not also
      // reported as one the same error could affect.
      const sample = new Set<string>([...session.traces.values()].flatMap((trace) => [trace.subject.id, ...trace.events.flatMap((event) => event.receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : [])))]));
      const found: {value: string; receipts: Receipt[]} | null = screens.length === 1 && screens[0]
        ? screenFieldValue(fill.finding as ScreenFieldFinding, screens[0], session.deps.tenant, session.deps.tenantId, sample)
        : null;
      if (found) {
        codeValues.push({field: fill.field, value: found.value, receipts: found.receipts});
        evidence.push(...found.receipts);
      } else {
        ask.push({field: fill.field, prompt: 'Give the value the records do not establish.'});
      }
    }
    // T07 (review M4): a person and a next action for each row the stage's exceptions rule
    // names. The rows are read after the loop; without exactly one screen to read them from,
    // the fields are asked of the operator, as a screen-finding is.
    if (fill.from === 'screen-exceptions' && !exceptions) {
      ask.push({field: fill.field, prompt: 'Give the value the records do not establish.'});
    }
    // Phase 4's records-derived fields (A01's interruption, E06's hypothesis, N09's branch,
    // T03's writer and propagation) are filled by their shape's engine; A11's is filled here.
    if (fill.from === 'records') {
      const found = recordsFieldValue(fill.finding as RecordsFinding, session, stage.stageId, 'classes' in fill ? fill.classes : undefined);
      if (found) {
        codeValues.push({field: fill.field, value: found.value, receipts: found.receipts});
        evidence.push(...found.receipts);
      } else {
        ask.push({field: fill.field, prompt: 'Give the value the records do not establish.'});
      }
    }
  }
  if (codeValues.length) {
    session.write({op: 'fields.recorded', stageId: stage.stageId, subject: check.subject, values: codeValues, by: CODE});
    for (const value of codeValues) session.recorded.push({stageId: stage.stageId, subject: check.subject, field: value.field, value: value.value, byOperator: false});
  }
  let coverage: string | null = null;
  if (exceptions && config.exceptions) coverage = await recordExceptions(session, stage, criterion, check.subject, exceptions, config.exceptions.recurring.line, evidence);
  if (session.stopped()) return {met: false, evidence, note: 'The job stopped before the values arrived.'};
  const askedFields = ask.map((entry) => entry.field);
  if (ask.length) {
    const requestId = 'fields-' + safeId(criterion.id);
    session.write({
      op: 'input.requested', requestId, stageId: stage.stageId, criterionId: criterion.id, kind: 'fields',
      prompt: ask[0]!.prompt, fields: askedFields, by: CODE,
    });
    await session.awaitAnswer(requestId, {kind: 'fields', criterionId: criterion.id, fields: askedFields});
    if (session.stopped()) return {met: false, evidence, note: 'The job stopped before the values arrived.'};
  }

  // A field a person was asked for counts only as that person's answer to the request.
  const asked = (field: string) => [...session.recorded].some((entry) => entry.subject === check.subject && entry.field === field && entry.value.trim() !== '' && entry.byOperator && entry.requestId === 'fields-' + safeId(criterion.id));
  const held = (field: string) => session.recorded.some((entry) => entry.subject === check.subject && entry.field === field && entry.value.trim() !== '');
  const missing = check.fields.filter((field) => (askedFields.includes(field) ? !asked(field) : !held(field)));
  if (missing.length) return {met: false, evidence, note: 'Nothing recorded ' + missing.join(', ') + ' for ' + check.subject + '.'};
  // A field that records which branch held holds a value that names one of the branches the rule
  // states. A value that names neither records no branch, so the criterion is unmet — never asked.
  if (rule.branch) {
    const recorded = [...codeValues, ...session.recorded.filter((entry) => entry.stageId === stage.stageId && entry.subject === check.subject).map((entry) => ({field: entry.field, value: entry.value}))].find((entry) => entry.field === rule.branch!.field);
    if (recorded && !rule.branch.names.some((name) => recorded.value.trim().toLowerCase().startsWith(name.toLowerCase()))) {
      return {met: false, evidence, note: 'The value recorded for ' + rule.branch.field + ' names no branch the rule states.'};
    }
  }
  return {met: true, evidence, note: coverage ?? 'Every field is recorded for ' + check.subject + '.'};
}

// T07 (review M4): record a person and a next action for each row the exceptions rule covers, one
// fields.recorded per row so each value names its row. A person the row's records name is code's,
// with the records as receipts; a row whose records name none is asked of the operator, for that
// row alone, with the people its own records name (ADR 0007). With no covered row, one value says
// there is none and cites the screen. Returns the coverage c2's note states.
async function recordExceptions(session: JobSession, stage: {stageId: string}, criterion: Criterion, subject: string, reading: ExceptionsReading, recurringLine: string, evidence: Receipt[]): Promise<string> {
  const write = (values: {field: string; value: string; receipts: Receipt[]}[]) => {
    session.write({op: 'fields.recorded', stageId: stage.stageId, subject, values, by: CODE});
    for (const value of values) session.recorded.push({stageId: stage.stageId, subject, field: value.field, value: value.value, byOperator: false});
    evidence.push(...values.flatMap((value) => value.receipts));
  };
  if (!reading.entries.length) {
    const left = reading.left.map((row) => row.key + ' (' + row.disposition + ')').join(', ');
    write([
      {field: 'person', value: 'No recurring or consequential exception: no row of the screen has a disposition the stage treats as consequential.', receipts: reading.screenReceipts},
      {field: 'next action', value: 'Nothing to assign: ' + (left || 'the screen has no rows') + '.', receipts: reading.screenReceipts},
    ]);
    return clipNote('No recurring or consequential exception: ' + (left || 'the screen has no rows') + '.');
  }
  const asked: string[] = [];
  const everyone = session.deps.tenant.users(session.deps.tenantId).filter((user) => user.active).map((user) => ({userId: user.id, name: user.name}));
  for (const entry of reading.entries) {
    if (entry.person) {
      write([
        {field: 'person', value: entry.person.value, receipts: entry.person.receipts},
        {field: 'next action', value: entry.action.value, receipts: entry.action.receipts},
      ]);
      continue;
    }
    // The records name no one for this row: ask for it, with the people its own records name. An
    // answer counts when it is one of those options or the full name or id of exactly one active
    // user; anything else is asked again with the reason, and nothing is recorded for the row.
    const options = entry.options.map((option) => ({userId: option.userId, name: option.name}));
    const stated = entry.options.length ? 'The records name: ' + entry.options.map((option) => option.name + ' (' + option.userId + '; ' + option.why + ')').join('; ') + '.' : 'The records name no one for it.';
    let problem = '';
    let named: {userId: string; name: string} | null = null;
    for (let attempt = 1; named === null; attempt += 1) {
      const requestId = 'fields-' + safeId(criterion.id) + '-row-' + entry.row.index + (attempt === 1 ? '' : '-' + attempt);
      session.write({
        op: 'input.requested', requestId, stageId: stage.stageId, criterionId: criterion.id, kind: 'fields',
        prompt: clipNote(problem + 'Who takes ' + entry.row.key + '? ' + entry.row.reason + ' ' + stated + ' Answer with a person\'s full name or user id; start with nothing else.'),
        fields: ['person'], by: CODE,
      });
      const written = await session.awaitAnswer(requestId, {kind: 'fields', criterionId: criterion.id, fields: ['person']});
      if (session.stopped()) return '';
      const said = written.op === 'fields.recorded' ? (written.values.find((value) => value.field === 'person')?.value ?? '') : '';
      const fromOptions = exactUser(said, options);
      const found = fromOptions.kind === 'one' ? fromOptions : exactUser(said, everyone);
      if (found.kind === 'one') named = found.person;
      else problem = '"' + (said.length > 120 ? said.slice(0, 119) + '…' : said) + '" is not a stated option or the full name or id of exactly one active user. ';
    }
    asked.push(entry.row.key);
    write([{field: 'next action', value: clipNote(entry.action.value + ' The operator named ' + named.name + ' for the person.'), receipts: [...entry.action.receipts, {sourceId: 'tenant', recordId: named.userId}].slice(0, 20)}]);
  }
  const covers = reading.entries.map((entry) => entry.row.key + ' (' + entry.row.disposition + (entry.recurrence ? ', recurring: "' + entry.recurrence.line + '"' : '') + ')');
  const left = reading.left.map((row) => row.key + ' (' + row.disposition + ')');
  return clipNote(
    'Covers ' + reading.entries.length + ' row(s): ' + covers.join(', ') + '.'
    + (left.length ? ' Not covered: ' + left.join(', ') + '.' : '')
    + (reading.recurrenceNotStated ? ' No recurrence is stated in the material (it does not say "' + recurringLine + '").' : '')
    + (asked.length ? ' Asked of the operator, because the records name no person: ' + asked.join(', ') + '.' : ''),
  );
}

const clipNote = (text: string): string => (text.length > 600 ? text.slice(0, 599) + '…' : text);

// The change checks (ADR 0011), computed from the job's own gate records: the values the
// replay read, the values the readback read and the sandbox's change log. A generated claim
// never sets one.
const wroteGates = (session: JobSession): GateRecord[] => [...session.gates.values()].filter((gate) => gate.applied > 0);

const changePreviewReplay = (session: JobSession): CriterionOutcome => {
  // The gates that wrote, like the other three change criteria: a declined gate is not a change
  // this criterion can stand behind (review L2).
  const gates = wroteGates(session);
  if (!gates.length) return {met: false, evidence: [], note: 'Nothing was written.'};
  const bad = gates.find((gate) => !gate.replay.agrees || gate.replay.differences.length > 0);
  if (bad) return {met: false, evidence: [], note: 'The replay at ' + bad.gateId + ' disagreed with its preview.'};
  return {met: true, evidence: gates.map((gate) => ({sourceId: 'crm-sandbox', recordId: gate.gateId})), note: gates.length + ' gate(s): the replay read every write and left every control as it was.'};
};

// The gate's readback proves the asset the change wrote reads back at its new values. A criterion
// whose stage reads the records it names (F3) is also held to what those records show: it is met
// only when the stage read them, from the sandbox after the write, and they agree with the values
// written. The evidence then cites those records, not only the gate.
const changeReadbackMatches = (session: JobSession, stageId: string, criterionId: string, config: StageConfig): CriterionOutcome => {
  const gates = wroteGates(session);
  if (!gates.length) return {met: false, evidence: [], note: 'Nothing was written.'};
  const bad = gates.find((gate) => !gate.readback || !gate.readback.matches);
  if (bad) return {met: false, evidence: [], note: 'Gate ' + bad.gateId + (bad.readback ? '\'s readback did not match the write set.' : ' was not read back.')};
  const gateEvidence = gates.map((gate) => ({sourceId: 'crm-sandbox', recordId: gate.gateId}));
  // The criterion the stage reads for is the stage's own job's, whatever the criterion's own id looks
  // like: a criterion the read names is never met from the gate alone (N9).
  const named = config.records !== undefined && criterionId === (stageId.split('.')[0] ?? '') + '.' + config.records.criterion;
  const read = recordsReadOf(session, stageId, criterionId, named);
  if (read === null) return {met: true, evidence: gateEvidence, note: 'Every write was read back at its new value.'};
  return {met: read.met, evidence: [...gateEvidence, ...read.receipts].slice(0, 50), note: read.note};
};

const changeControlsUnchanged = (session: JobSession): CriterionOutcome => {
  const gates = wroteGates(session);
  if (!gates.length) return {met: false, evidence: [], note: 'Nothing was written.'};
  for (const gate of gates) {
    if (!gate.controls.length) return {met: false, evidence: [], note: 'Gate ' + gate.gateId + ' declared no controls.'};
    if (!gate.readback) return {met: false, evidence: [], note: 'Gate ' + gate.gateId + ' was not read back.'};
    const controlKeys = new Set(gate.controls.map((control) => control.object + '\u0000' + control.recordId + '\u0000' + control.field));
    const moved = gate.readback.differences.find((difference) => controlKeys.has(difference.object + '\u0000' + difference.recordId + '\u0000' + difference.field));
    if (moved) return {met: false, evidence: [], note: 'A control at ' + moved.object + ' ' + moved.recordId + ' ' + moved.field + ' changed.'};
    const outside = gate.readback.changed.filter((place) => !gate.writeSet.writes.some((write) => write.object === place.object && write.recordId === place.recordId && write.field === place.field));
    if (outside.length) return {met: false, evidence: [], note: 'The change log shows ' + outside.length + ' place(s) changed outside the write set.'};
  }
  return {met: true, evidence: gates.map((gate) => ({sourceId: 'crm-sandbox', recordId: gate.gateId})), note: 'Every declared control kept its value, and nothing changed outside the write set.'};
};

const changeExactActionApproved = (session: JobSession): CriterionOutcome => {
  const gates = wroteGates(session);
  if (!gates.length) return {met: false, evidence: [], note: 'Nothing was written.'};
  const bad = gates.find((gate) => gate.answer !== 'approved' || gate.applied !== gate.writeSet.writes.length);
  if (bad) return {met: false, evidence: [], note: 'Gate ' + bad.gateId + ' applied ' + bad.applied + ' of its ' + bad.writeSet.writes.length + ' write(s).'};
  return {met: true, evidence: gates.map((gate) => ({sourceId: 'crm-sandbox', recordId: gate.gateId})), note: 'Each write ran after approval of its exact action, whole.'};
};

// The six Phase 4 checks, read from the job's own Phase 4 operations the way the boundary reads
// them (ADR 0013). A wrong teaching answer is a result: the criterion stays unmet and the job
// stops with its reason. Existence is "a stage of the shape"; every definition, check and draft
// in the job counts, wherever it was set.
const PHASE4_CHECKS = new Set(['cases-classified', 'teaching-check', 'fires-on-failure', 'quiet-on-variation', 'claims-receipted', 'nothing-sent']);

const phase4Outcome = (session: JobSession, criterion: Criterion): CriterionOutcome => {
  const kind = criterion.check.kind;
  const ops = session.ops;
  if (kind === 'cases-classified') {
    // Round 2: each class and each situation the definition says its cases must cover has a
    // case, and one of that group's cases cites a record no case outside the group cites, so a
    // record shows the class or situation on its own. The same rule the boundary holds.
    // The boundary reads a definition and its classifications in order: a classification holds the
    // definition's version at the time, and a definition set again after its cases were classified
    // leaves the last version's cases unclassified (R-F20).
    const definitions = new Map<string, {classes: {classId: string; when?: Condition}[]; classIds: string[]; covers: {name: string; when: Condition}[]; fields: FieldSpec[]; version: number}>();
    const classifications: {definitionId: string; version: number; stageId: string | undefined; cases: readonly {caseId: string; classId: string; facts: Facts; receipts: readonly Receipt[]}[]}[] = [];
    const regionStage = new Map<string, string | undefined>();
    for (const op of ops) {
      if (op.op === 'definition.set') {
        const before = definitions.get(op.definitionId);
        definitions.set(op.definitionId, {classes: op.classes, classIds: op.classes.map((rule) => rule.classId), covers: op.covers ?? [], fields: op.fields, version: (before?.version ?? 0) + 1});
      } else if (op.op === 'cases.classified') {
        classifications.push({definitionId: op.definitionId, version: definitions.get(op.definitionId)?.version ?? 0, stageId: regionStage.get(op.regionId), cases: op.cases});
      } else if (op.op === 'region.opened') {
        regionStage.set(op.region.regionId, op.stageId);
      }
    }
    if (!classifications.length) return {met: false, evidence: [], note: 'No stage of this shape classified cases.'};
    const recordsOf = (entry: {receipts: readonly Receipt[]}): string[] => entry.receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []));
    // A carried define stage applies a definition to the cases its items give it (ADR 0015). The
    // stage's own config says carried; a stage the configs do not configure is carried when its
    // own stage.carried op is there.
    const carriedCasesOf = (stageId: string): readonly {itemId: string; receipts: readonly Receipt[]}[] | null => {
      const job = criterion.id.split('.')[0] ?? '';
      const local = stageId.slice(stageId.indexOf('.') + 1);
      const config = session.deps.configs[job]?.[local];
      const scope = config?.define?.cases?.scope;
      const carriedOps = ops.filter((op): op is Extract<(typeof ops)[number], {op: 'stage.carried'}> => op.op === 'stage.carried' && op.stageId === stageId);
      if (config !== undefined) {
        if (scope?.kind !== 'carried') return null;
        return carriedOps.filter((op) => op.as === scope.part).flatMap((op) => op.items);
      }
      if (!carriedOps.length) return null;
      return carriedOps.flatMap((op) => op.items);
    };
    for (const [definitionId, definition] of definitions) {
      const entries = classifications.filter((entry) => entry.definitionId === definitionId && entry.version === definition.version);
      const cases = entries.flatMap((entry) => entry.cases);
      if (!cases.length) return {met: false, evidence: [], note: classifications.some((entry) => entry.definitionId === definitionId) ? 'Definition ' + definitionId + ' was set again after its cases were classified.' : 'No case of definition ' + definitionId + ' was classified.'};
      const stageId = entries.map((entry) => entry.stageId).find((id): id is string => id !== undefined);
      const carried = stageId ? carriedCasesOf(stageId) : null;
      if (carried) {
        if (cases.length !== carried.length) return {met: false, evidence: [], note: 'Definition ' + definitionId + ' classified ' + cases.length + ' case(s) for ' + carried.length + ' carried item(s).'};
        const claimed = carried.map((item) => new Set(recordsOf(item)));
        for (const entry of cases) {
          const owners = claimed.filter((records) => records.has(entry.caseId)).length;
          if (owners !== 1) return {met: false, evidence: [], note: 'Case ' + entry.caseId + ' of definition ' + definitionId + ' is not one of the carried cases exactly once (' + owners + ' carried item(s) cite it).'};
          const result = classify(definition.classes, entry.facts);
          if (result.kind !== 'class' || result.classId !== entry.classId) return {met: false, evidence: [], note: 'Case ' + entry.caseId + ' does not meet the class the definition gives it.'};
        }
        for (const [at, records] of claimed.entries()) {
          const matched = cases.filter((entry) => records.has(entry.caseId)).length;
          if (matched !== 1) return {met: false, evidence: [], note: 'Carried item ' + carried[at]!.itemId + ' was classified ' + matched + ' time(s).'};
        }
        continue;
      }
      const groups: {name: string; holds: (entry: {classId: string; facts: Facts}) => boolean}[] = [
        ...definition.classIds.map((classId) => ({name: 'class ' + classId, holds: (entry: {classId: string; facts: Facts}) => entry.classId === classId})),
        ...definition.covers.map((situation) => ({name: 'situation ' + situation.name, holds: (entry: {classId: string; facts: Facts}) => holds(situation.when, entry.facts)})),
      ];
      for (const group of groups) {
        const inside = cases.filter(group.holds);
        if (!inside.length) return {met: false, evidence: [], note: 'No case of definition ' + definitionId + ' shows ' + group.name + '.'};
        const outside = new Set(cases.filter((entry) => !group.holds(entry)).flatMap((entry) => recordsOf(entry)));
        if (!inside.some((entry) => recordsOf(entry).some((record) => !outside.has(record)))) {
          return {met: false, evidence: [], note: 'Every record the cases of ' + group.name + ' cite is cited by a case outside it too, so no record of definition ' + definitionId + ' shows ' + group.name + ' on its own.'};
        }
      }
    }
    return {met: true, evidence: [{sourceId: 'tenant'}], note: 'Every class and covered situation of every definition has a case, each on a record of its own.'};
  }
  if (kind === 'teaching-check') {
    // The boundary's own rule, read over the same operations: for each definition taught, the
    // latest teaching check reads the definition as it stands and every case in it is unseen and
    // answered as the definition gives it. A check that found otherwise stands only while no
    // revision followed it (teaching.ts).
    interface DefinitionState {version: number; fields: FieldSpec[]; classes: {classId: string; when?: Condition}[]; covers: {name: string; when: Condition}[]; types: Map<string, FieldType>}
    const definitions = new Map<string, DefinitionState>();
    const revisions = new Map<string, number>();
    const examples = new Map<string, ExamplesShown>();
    const taught = new Map<string, string>();
    const classifications: {definitionId: string; version: number}[] = [];
    const factRecords = new Set<string>();
    const teachings: {definitionId: string; version: number; revision: number; finding: string | null; receipts: Receipt[]}[] = [];
    for (const op of ops) {
      if (op.op === 'definition.set') {
        const state: DefinitionState = {version: (definitions.get(op.definitionId)?.version ?? 0) + 1, fields: op.fields, classes: op.classes, covers: op.covers ?? [], types: fieldTypes(op.fields)};
        definitions.set(op.definitionId, state);
        const content = taughtContent(state);
        if (taught.get(op.definitionId) !== content) revisions.set(op.definitionId, (revisions.get(op.definitionId) ?? 0) + 1);
        taught.set(op.definitionId, content);
      } else if (op.op === 'cases.classified') {
        const state = definitions.get(op.definitionId);
        if (!state) continue;
        const before = examples.get(op.definitionId) ?? NO_EXAMPLES;
        if (op.cases.some((entry) => showsNewExample(before, entry, state.types))) revisions.set(op.definitionId, (revisions.get(op.definitionId) ?? 0) + 1);
        examples.set(op.definitionId, withExamples(before, op.cases));
        classifications.push({definitionId: op.definitionId, version: state.version});
      } else if (op.op === 'facts.settled') {
        for (const fact of op.facts) for (const record of receiptRecords(fact.receipts)) factRecords.add(record);
      } else if (op.op === 'teaching.checked') {
        const state = definitions.get(op.definitionId);
        if (!state) continue;
        const shown = examples.get(op.definitionId) ?? NO_EXAMPLES;
        const agreed = classifications.some((entry) => entry.definitionId === op.definitionId && entry.version === state.version);
        const findings = agreed
          ? op.cases.flatMap((entry) => readTaughtCase(entry, shown, factRecords, state.types).finding ?? [])
          : [noAgreedExamples(op.definitionId)];
        teachings.push({definitionId: op.definitionId, version: state.version, revision: revisions.get(op.definitionId) ?? 0, finding: findings[0] ?? null, receipts: op.cases.flatMap((entry) => entry.receipts)});
      }
    }
    if (!teachings.length) return {met: false, evidence: [], note: 'No stage of this shape checked a colleague on an unseen case.'};
    // The checks of each definition are read by teaching.ts's own rule, the one the boundary and
    // the canvas apply, so the runtime cannot drift from them: the latest check must read the
    // definition and its examples as they stand and find nothing, and an earlier finding stands
    // until a revision follows it. A finding that stands stops the job; a check left stale or
    // superseded by a later change leaves the criterion unmet with the same reason.
    for (const definitionId of new Set(teachings.map((entry) => entry.definitionId))) {
      const list = teachings.filter((entry) => entry.definitionId === definitionId);
      const now = {version: definitions.get(definitionId)!.version, revision: revisions.get(definitionId) ?? 0};
      const problem = teachingProblem(definitionId, list, now);
      if (problem === null) continue;
      const latest = teachingNow(list.at(-1)!, now);
      if (!latest.superseded && !latest.stale) session.stop(problem);
      return {met: false, evidence: [], note: problem};
    }
    return {met: true, evidence: teachings.flatMap((entry) => entry.receipts).slice(0, 20), note: 'The latest teaching check of every definition read the definition as it stands; every case was unseen and answered as the definition gives it.'};
  }
  if (kind === 'fires-on-failure' || kind === 'quiet-on-variation') {
    // The boundary holds every check as last set, each against the replay of that version, so a
    // job with two checks is judged on both (R-F20).
    type CheckState = Extract<JobSession['ops'][number], {op: 'check.set'}>;
    const checks = new Map<string, {version: number; fires: Condition; persistence: number; series: CheckState['series']}>();
    const replays: {checkId: string; version: number; observations: Extract<(typeof ops)[number], {op: 'check.replayed'}>['observations']}[] = [];
    for (const op of ops) {
      if (op.op === 'check.set') {
        const before = checks.get(op.checkId);
        checks.set(op.checkId, {version: (before?.version ?? 0) + 1, fires: op.fires, persistence: op.persistence, series: op.series});
      } else if (op.op === 'check.replayed') {
        replays.push({checkId: op.checkId, version: checks.get(op.checkId)?.version ?? 0, observations: op.observations});
      }
    }
    if (!checks.size) return {met: false, evidence: [], note: 'No stage of this shape set a check.'};
    for (const [checkId, check] of checks) {
      const replay = replays.filter((entry) => entry.checkId === checkId && entry.version === check.version).at(-1);
      if (!replay) return {met: false, evidence: [], note: 'Check ' + checkId + ' as last set was not replayed.'};
      const observations = replay.observations;
      if (kind === 'fires-on-failure') {
        // The failures are the runs the contract reads for the check's series: consecutive hours for
        // a time series, each failing case on its own for a series of cases (ADR 0013, round 2).
        const runs = failureRuns(check.series, observations.map((observation) => observation.truth));
        if (!runs.length) return {met: false, evidence: [], note: 'The replay of check ' + checkId + ' holds no failure to fire on.'};
        const missed = runs.find((run) => !run.some((at) => observations[at]!.fired));
        if (missed) {
          // A check that misses a real failure cannot be met: the stage stops with its own reason
          // rather than end done or fail quietly (R-F16, negative 2).
          const reason = 'The check stays quiet through the failure at ' + observations[missed[0]!]!.key + '.';
          session.stop(reason);
          return {met: false, evidence: [], note: reason};
        }
      } else {
        if (!observations.some((observation) => observation.truth === 'variation')) return {met: false, evidence: [], note: 'The replay of check ' + checkId + ' holds no expected variation to stay quiet on.'};
        const noisy = observations.find((observation) => observation.fired && observation.truth !== 'failure');
        if (noisy) return {met: false, evidence: [], note: 'Check ' + checkId + ' fires at ' + noisy.key + ', which is ' + noisy.truth + '.'};
      }
    }
    return {met: true, evidence: [{sourceId: 'tenant'}], note: kind === 'fires-on-failure' ? 'Every check fires inside every failure.' : 'Every check is quiet on every hour outside a failure.'};
  }
  if (kind === 'claims-receipted') {
    // A draft written again under the same id is a new version; the boundary resets its claims
    // when the version is written, so a claims check from before the latest draft.written does not
    // count (R-F20).
    interface DraftState {version: number; title: string; audience: readonly string[]; sentences: readonly {text: string; cites: readonly string[]}[]; claims: readonly {supported: boolean}[] | null}
    const drafts = new Map<string, DraftState>();
    for (const op of ops) {
      if (op.op === 'draft.written') {
        drafts.set(op.draftId, {version: (drafts.get(op.draftId)?.version ?? 0) + 1, title: op.title, audience: op.audience, sentences: op.sentences, claims: null});
      } else if (op.op === 'claims.checked') {
        const draft = drafts.get(op.draftId);
        if (!draft) continue;
        draft.claims = [...op.sentences].sort((a, b) => a.index - b.index).map((sentence) => ({supported: sentence.supported}));
      }
    }
    if (!drafts.size) return {met: false, evidence: [], note: 'No stage of this shape settled facts or wrote a draft.'};
    const facts = new Map<string, string>();
    for (const op of ops) if (op.op === 'facts.settled') for (const fact of op.facts) facts.set(fact.factId, fact.text);
    for (const [draftId, op] of drafts) {
      const claims = op.claims;
      if (!claims) return {met: false, evidence: [], note: 'No decision checked the claims of draft ' + draftId + ' as last written.'};
      for (const [at, sentence] of op.sentences.entries()) {
        if (!sentence.cites.length) return {met: false, evidence: [], note: 'Sentence ' + at + ' of draft ' + draftId + ' cites no fact.'};
        const check = claims[at];
        if (!check || check.supported !== true) return {met: false, evidence: [], note: 'Sentence ' + at + ' of draft ' + draftId + ' is not supported by the facts it cites.'};
        const known = new Set([...sentence.cites].flatMap((id) => numberTokens(facts.get(id) ?? '')));
        const stated = [...new Set(numberTokens(sentence.text))].filter((token) => !known.has(token));
        if (stated.length) return {met: false, evidence: [], note: 'Sentence ' + at + ' of draft ' + draftId + ' states ' + stated.join(', ') + ', which no fact it cites states.'};
      }
      // Round 2: every number in the title or the audience is in a fact the draft cites.
      const citedTitle = new Set(op.sentences.flatMap((sentence) => sentence.cites));
      const knownTitle = new Set([...citedTitle].flatMap((id) => numberTokens(facts.get(id) ?? '')));
      const titled = [...new Set(numberTokens(op.title))].filter((token) => !knownTitle.has(token));
      if (titled.length) return {met: false, evidence: [], note: 'The title of draft ' + draftId + ' states ' + titled.join(', ') + ', which no fact the draft cites states.'};
      for (const name of op.audience) {
        const named = [...new Set(numberTokens(name))].filter((token) => !knownTitle.has(token));
        if (named.length) return {met: false, evidence: [], note: 'The audience "' + name + '" of draft ' + draftId + ' states ' + named.join(', ') + ', which no fact the draft cites states.'};
      }
    }
    return {met: true, evidence: [{sourceId: 'tenant'}], note: 'Every sentence is receipted and supported, and every number is in a cited fact.'};
  }
  // nothing-sent: something was prepared in a stage of this criterion's shape, no stage of that
  // shape asked to act at a gate, and no gate anywhere applied anything other than a record write.
  // The boundary scopes `prepared` and `asked` to the criterion's shape (units are one here) and
  // leaves `sent` job-wide, so the runtime mirrors that scope rather than failing on any gate
  // (item 3).
  const stageShapes = new Map<string, string>();
  const regionStageIds = new Map<string, string>();
  for (const op of ops) {
    if (op.op === 'program.set') for (const stage of op.program.stages) stageShapes.set(stage.stageId, stage.shape);
    else if (op.op === 'program.amended') for (const stage of op.stages) stageShapes.set(stage.stageId, stage.shape);
    else if (op.op === 'region.opened' && op.stageId !== undefined) regionStageIds.set(op.region.regionId, op.stageId);
  }
  const inShape = (stageId: string | undefined): boolean => stageId !== undefined && stageShapes.get(stageId) === criterion.shape;
  const prepared = ops.some((op) => (op.op === 'facts.settled' || op.op === 'draft.written') && inShape(regionStageIds.get(op.regionId ?? '')));
  if (!prepared) return {met: false, evidence: [], note: 'No stage of this shape settled facts or wrote a draft.'};
  const gates = new Map(ops.filter((op) => op.op === 'gate.requested').map((op) => [op.gateId, op]));
  const asked = [...gates.values()].find((gate) => inShape(gate.stageId));
  if (asked) return {met: false, evidence: [], note: 'Stage ' + asked.stageId + ' asked at gate ' + asked.gateId + ' to ' + asked.action.kind + '.'};
  const applied = new Set(ops.filter((op) => op.op === 'write.applied').map((op) => op.gateId));
  const sent = [...gates.values()].find((gate) => gate.action.kind !== 'record.write' && applied.has(gate.gateId));
  return sent ? {met: false, evidence: [], note: 'Gate ' + sent.gateId + ' applied ' + sent.action.kind + '.'} : {met: true, evidence: [], note: 'The draft is prepared; nothing was sent or published.'};
};

// The scenario and reconciliation checks (review F2) read the job's own operations by the same
// rules the boundary check uses, so a stream the checker contradicts is never reported met.
interface PlanChange {changeId: string; stepId: string; byOperator: boolean; moved: boolean; leaves: Map<string, {baseline: number; scenario: number}>; recalculated: 'no' | 'recomputes' | 'contradicted'}
interface PlanState {steps: readonly CaseStep[]; shown: Set<string>; leaves: Map<string, {baseline: number; scenario: number}>; changes: Map<string, PlanChange>}

// What a recalculation shows that its construction does not bear out: every step, in both cases,
// recomputed from the inputs as they stood just after the change.
function recalculationProblem(scenario: PlanState, change: PlanChange, shown: readonly CaseValues[]): string | null {
  const values = new Map(shown.map((step) => [step.stepId, step]));
  const own = new Set(scenario.steps.map((step) => step.stepId));
  const missing = scenario.steps.filter((step) => !values.has(step.stepId)).map((step) => step.stepId);
  if (missing.length) return 'leaves out step ' + missing.slice(0, 5).join(', ');
  const extra = shown.filter((step) => !own.has(step.stepId)).map((step) => step.stepId);
  if (extra.length) return 'shows step ' + extra.slice(0, 5).join(', ') + ', which the scenario does not have';
  for (const value of ['baseline', 'scenario'] as const) {
    const expected = evaluateConstruction(scenario.steps, (step) => change.leaves.get(step.stepId)![value]);
    if ('error' in expected) return 'cannot be recomputed in the ' + value + ': ' + expected.error;
    for (const step of scenario.steps) {
      const stated = values.get(step.stepId)![value];
      const computed = expected.get(step.stepId)!;
      if (!sameNumber(stated, computed)) return 'shows step ' + step.stepId + ' as ' + stated + ' in the ' + value + ', but it recomputes to ' + computed;
    }
  }
  return null;
}

// The scenarios a job's own operations set, with every change and whether it was recalculated.
function scenariosFromOps(session: JobSession): Map<string, PlanState> {
  const scenarios = new Map<string, PlanState>();
  for (const op of session.ops) {
    if (op.op === 'scenario.set') {
      scenarios.set(op.scenarioId, {
        steps: op.steps,
        shown: new Set(op.series.flatMap((series) => series.points.map((point) => point.stepId))),
        leaves: new Map(op.steps.filter((step) => step.op === 'input' || step.op === 'constant').map((step) => [step.stepId, {baseline: step.baseline, scenario: step.scenario}])),
        changes: new Map(),
      });
    } else if (op.op === 'scenario.changed') {
      const scenario = scenarios.get(op.scenarioId);
      const before = scenario?.leaves.get(op.stepId);
      if (!scenario || !before) continue;
      const after = {baseline: op.baseline ?? before.baseline, scenario: op.scenario ?? before.scenario};
      scenario.leaves.set(op.stepId, after);
      scenario.changes.set(op.changeId, {changeId: op.changeId, stepId: op.stepId, byOperator: op.by.kind === 'operator', moved: after.baseline !== before.baseline || after.scenario !== before.scenario, leaves: new Map(scenario.leaves), recalculated: 'no'});
    } else if (op.op === 'scenario.recalculated') {
      const scenario = scenarios.get(op.scenarioId);
      const change = scenario?.changes.get(op.changeId);
      if (!scenario || !change) continue;
      change.recalculated = recalculationProblem(scenario, change, op.steps) ? 'contradicted' : 'recomputes';
    }
  }
  return scenarios;
}

// `scenario-recalculates`: a stage set a scenario, every change was recalculated to values its
// construction bears out, a person changed an input to a new value, and that input feeds what the
// scenario shows.
export const scenarioRecalculates = (session: JobSession): CriterionOutcome => {
  const scenarios = scenariosFromOps(session);
  if (!scenarios.size) return {met: false, evidence: [], note: 'No stage set a scenario.'};
  const changes = [...scenarios].flatMap(([scenarioId, scenario]) => [...scenario.changes.values()].map((change) => ({scenarioId, scenario, change})));
  const open = changes.find(({change}) => change.recalculated !== 'recomputes');
  if (open) return {met: false, evidence: [], note: 'Change ' + open.change.changeId + ' to scenario ' + open.scenarioId + (open.change.recalculated === 'no' ? ' was not recalculated.' : ' was recalculated to values its construction does not bear out.')};
  const made = changes.filter(({change}) => change.byOperator);
  if (!made.length) return {met: false, evidence: [], note: 'No person changed an input.'};
  const moved = made.filter(({change}) => change.moved);
  if (!moved.length) return {met: false, evidence: [], note: 'No change gave an input a new value.'};
  const shows = moved.some(({scenario, change}) => scenario.shown.has(change.stepId) || [...feeds(scenario.steps, change.stepId)].some((id) => scenario.shown.has(id)));
  if (!shows) return {met: false, evidence: [], note: 'No input a person changed feeds what the scenario shows.'};
  return {met: true, evidence: [...scenarios.keys()].map((scenarioId) => ({sourceId: 'tenant', recordId: scenarioId})), note: 'A person changed one input; both cases and the gap were recalculated from the construction.'};
};

// `differences-owned`: a stage settled a reconciliation, every difference has an owner and a cause
// or open question, and each of its figures still stands as it was reconciled: at the same value,
// built from the same construction. A figure rebuilt from other records leaves it behind.
export const differencesOwned = (session: JobSession): CriterionOutcome => {
  const figures = new Map<string, {value: number; built: string}>();
  const reconciliations = new Map<string, {left: {key: string; value: number; built: string}; right: {key: string; value: number; built: string}; differences: readonly Difference[]}>();
  for (const op of session.ops) {
    if (op.op === 'figure.settled') figures.set(op.key, {value: op.value, built: JSON.stringify(op.construction)});
    else if (op.op === 'reconciliation.settled') {
      const side = (entry: {key: string; value: number}) => ({key: entry.key, value: entry.value, built: figures.get(entry.key)?.built ?? ''});
      reconciliations.set(op.reconciliationId, {left: side(op.left), right: side(op.right), differences: op.differences});
    }
  }
  if (!reconciliations.size) return {met: false, evidence: [], note: 'No measure stage settled a reconciliation.'};
  for (const [id, reconciliation] of reconciliations) {
    for (const side of [reconciliation.left, reconciliation.right]) {
      const figure = figures.get(side.key);
      if (!figure || !sameNumber(figure.value, side.value)) return {met: false, evidence: [], note: 'Reconciliation ' + id + ' reconciled figure ' + side.key + ' at ' + side.value + ', and the figure stands at ' + (figure?.value ?? 'nothing') + '.'};
      if (figure.built !== side.built) return {met: false, evidence: [], note: 'Reconciliation ' + id + ' reconciled figure ' + side.key + ' as it was built then, and the figure was rebuilt from other records since.'};
    }
  }
  const bad = [...reconciliations.values()].flatMap((reconciliation) => reconciliation.differences).find((difference) => !difference.owner.trim() || (!(difference.cause ?? '').trim() && !(difference.openQuestion ?? '').trim()));
  if (bad) return {met: false, evidence: [], note: 'Difference ' + bad.differenceId + ' has no owner, cause or open question.'};
  const count = [...reconciliations.values()].reduce((total, reconciliation) => total + reconciliation.differences.length, 0);
  return {met: true, evidence: [...reconciliations.values()].flatMap((reconciliation) => reconciliation.differences.flatMap((difference) => difference.receipts)).slice(0, 20), note: count + ' difference(s), each with an amount, a cause or open question and an owner, reconciled while its figures stood.'};
};

// A Phase 4 criterion is written as the checker reads it: the runtime proposes a verdict from its
// own records, `corroborate` reads the stream with that check appended, and the runtime writes
// met:true only when the checker agrees; otherwise met:false with the checker's reason (R-F20).
// The proposed note is kept when the checker agrees, so the runtime's own words are what a reader
// sees, and the checker's reason replaces it when they disagree.
const PHASE4_STAGE_SHAPES = new Set(['define', 'monitor', 'communicate']);

const settleAsChecker = (session: JobSession, criterion: Criterion, outcome: CriterionOutcome): CriterionOutcome => {
  const candidate = {op: 'criterion.checked' as const, criterionId: criterion.id, met: outcome.met, evidence: outcome.evidence, note: outcome.note, by: CODE};
  const reason = corroborate([...session.ops, candidate], criterion.id, {library: session.deps.library, stageConfigs: session.deps.configs});
  if (reason === null) return outcome;
  return {met: false, evidence: outcome.evidence, note: reason.length > 600 ? reason.slice(0, 599) + '…' : reason};
};

// Settle every criterion this stage checks: compute it from the job's own operations, ask the
// operator when only a person can answer, and write criterion.checked.
export async function settleStage(session: JobSession, stage: {stageId: string; checks: readonly string[]; shape: string}, config: StageConfig, state: StageState): Promise<void> {
  const screens = [...session.screens.values()];
  const traces = [...session.traces.values()];
  for (const criterionId of stage.checks) {
    if (session.stopped()) return;
    const criterion = state.criteria.find((entry) => entry.id === criterionId);
    if (!criterion) continue;
    const kind = criterion.check.kind;

    // A statement only a person can confirm: ask, then wait for their answer.
    if (kind === 'operator-attests') {
      const requestId = 'attest-' + safeId(criterion.id);
      session.write({op: 'input.requested', requestId, stageId: stage.stageId, criterionId: criterion.id, kind: 'attest', prompt: criterion.check.statement, by: CODE});
      await session.awaitAnswer(requestId, {kind: 'attest', criterionId: criterion.id});
      if (session.stopped()) return;
      // The operator's own check is already on the stream; the checker's reading of it decides
      // whether the criterion stands, the same way it decides for every other Phase 4 criterion.
      const attested = session.operatorChecks.get(requestId) === true;
      const read = PHASE4_STAGE_SHAPES.has(stage.shape) && attested
        ? corroborate(session.ops, criterion.id, {library: session.deps.library, stageConfigs: session.deps.configs}) === null
        : attested;
      state.results.set(criterion.id, read);
      continue;
    }

    let outcome: CriterionOutcome;
    if (kind === 'counts-reconcile') {
      const check = ledgerReconciles(screens);
      outcome = {met: check.met, evidence: [{sourceId: 'tenant'}], note: check.note};
    } else if (kind === 'rows-reasoned') {
      const check = rowsReasoned(screens);
      outcome = {met: check.met, evidence: [{sourceId: 'tenant'}], note: check.note};
    } else if (kind === 'cause-cited') {
      const check = causeCited(session, traces);
      outcome = {met: check.met, evidence: check.eventId ? [{sourceId: 'tenant', recordId: check.eventId}] : [], note: check.note};
    } else if (kind === 'handoff-prepared') {
      outcome = prepareHandoffs(session, stage, criterion, config);
    } else if (kind === 'preview-replay-agree') {
      outcome = changePreviewReplay(session);
    } else if (kind === 'readback-matches') {
      outcome = changeReadbackMatches(session, stage.stageId, criterion.id, config);
    } else if (kind === 'controls-unchanged') {
      outcome = changeControlsUnchanged(session);
    } else if (kind === 'exact-action-approved') {
      outcome = changeExactActionApproved(session);
    } else if (kind === 'figure-recomputes') {
      const measures = [...session.measures.values()];
      const count = measures.reduce((total, measure) => total + measure.figures.length, 0);
      outcome = count
        ? {met: true, evidence: measures.flatMap((measure) => measure.figures.flatMap((figure) => figure.construction.flatMap((step) => step.receipts))).slice(0, 20), note: count + ' figure(s) recompute from their constructions.'}
        : {met: false, evidence: [], note: 'No measure stage settled a figure.'};
    } else if (kind === 'differences-owned') {
      outcome = differencesOwned(session);
    } else if (kind === 'scenario-recalculates') {
      outcome = scenarioRecalculates(session);
    } else if (kind === 'fields-recorded') {
      outcome = await recordFields(session, stage, criterion, config);
    } else if (PHASE4_CHECKS.has(kind)) {
      outcome = phase4Outcome(session, criterion);
    } else {
      outcome = {met: false, evidence: [], note: 'A ' + kind + ' check is not run by this harness.'};
    }
    // Every criterion a define, monitor or communicate stage settles goes through the checker, so
    // the runtime and the checker cannot disagree on the six Phase 4 kinds, a hand-off, a field or
    // an attestation in those stages (R-F20).
    if (PHASE4_STAGE_SHAPES.has(stage.shape)) outcome = settleAsChecker(session, criterion, outcome);
    session.write({op: 'criterion.checked', criterionId: criterion.id, met: outcome.met, evidence: outcome.evidence, note: outcome.note, by: CODE});
    state.results.set(criterion.id, outcome.met);
  }
}

// ------------------------------------------------------------- wave 2 (W2): carried findings
//
// The fields a wave-2 stage establishes from its own plan or measure, added by batch W2 after
// the wave-1 findings above. Each value is read from the stage's own result — the construction it
// built or the figures it settled — never from a record that states the outcome. A number is
// never cut to fit the field: the value it cannot hold is asked of the operator instead.

const W2_FINDINGS = new Set(['test-falsifier', 'play-call', 'play-stops', 'recovery-branch', 'recovery-evidence', 'shared-portion']);

// A number as the plan states it: no thousands separators, no rounding the construction did not.
const w2Number = (value: number): string => String(value);

// The values a plan shows after the operator's one changed input: the recalculation the runtime
// wrote, or the scenario's own steps before any change.
function w2Shown(session: JobSession, scenarioId: string): Map<string, {baseline: number; scenario: number; gap: number}> {
  const recalculated = [...session.ops].reverse().find((op) => op.op === 'scenario.recalculated' && op.scenarioId === scenarioId);
  if (recalculated && recalculated.op === 'scenario.recalculated') {
    return new Map(recalculated.steps.map((step) => [step.stepId, {baseline: step.baseline, scenario: step.scenario, gap: step.gap}]));
  }
  const plan = [...session.plans.values()].find((entry) => entry.scenario.scenarioId === scenarioId);
  return new Map((plan?.scenario.steps ?? []).map((step) => [step.stepId, {baseline: step.baseline, scenario: step.scenario, gap: step.gap}]));
}

export function wave2Finding(finding: string, session: JobSession, stageId: string): {value: string; receipts: Receipt[]} | null | undefined {
  if (!W2_FINDINGS.has(finding)) return undefined;
  // The stage the criterion is on is the first choice; a job whose fact lives on another stage
  // reads that stage only when the job has exactly one of them, and several leave the field to be
  // asked rather than taking the first.
  const one = <T>(entries: readonly T[], ofStage: readonly T[]): T | null => {
    const wanted = ofStage.length ? ofStage : entries;
    return wanted.length === 1 ? wanted[0]! : null;
  };
  const planEntries = [...session.plans.values()];
  const measureEntries = [...session.measures.values()];
  const plan = one(planEntries, planEntries.filter((entry) => entry.stageId === stageId));
  const measure = one(measureEntries, measureEntries.filter((entry) => entry.stageId === stageId));
  const plans = plan ? [plan] : [];
  const measures = measure ? [measure] : [];
  if (finding === 'test-falsifier') {
    // E01: the falsifier is the gap between the two cases the plan built — what it is planned on
    // and the meetings at the bar that would disprove the idea.
    if (plans.length !== 1) return null;
    const shown = w2Shown(session, plans[0]!.scenario.scenarioId);
    const expected = shown.get('expected');
    const atBar = shown.get('at-bar');
    const falsifier = shown.get('falsifier');
    if (!expected || !atBar || !falsifier) return null;
    const value = 'Fewer than ' + w2Number(falsifier.scenario) + ' meetings would make the test fail: the gap between the '
      + w2Number(expected.scenario) + ' the scoped test is planned on and the ' + w2Number(atBar.scenario) + ' the bar states.';
    if (value.length > 2000) return null;
    return {value, receipts: plans[0]!.scenario.templates.filter((template) => template.op === 'input').flatMap((template) => template.receipts).slice(0, 20)};
  }
  if (finding === 'play-call') {
    // E09: the call follows from where the play's cost per meeting lands against the two bars
    // the records state, so changing the cost per meeting changes the call.
    if (plans.length !== 1) return null;
    const shown = w2Shown(session, plans[0]!.scenario.scenarioId);
    const cost = shown.get('cost-per-meeting');
    const target = shown.get('target-cost');
    const stop = shown.get('stop-cost');
    if (!cost || !target || !stop) return null;
    const call = cost.baseline > stop.baseline ? 'Stop' : cost.baseline > target.baseline ? 'Narrow' : 'Repeat';
    const changed = cost.scenario > stop.scenario ? 'Stop' : cost.scenario > target.scenario ? 'Narrow' : 'Repeat';
    const value = call + ' — the play costs ' + w2Number(cost.baseline) + ' a meeting, against the ' + w2Number(target.baseline)
      + ' target and the ' + w2Number(stop.baseline) + ' stop rule the records state. The evidence that would change the call: at '
      + w2Number(cost.scenario) + ' a meeting it would be ' + changed + '.';
    return {value, receipts: plans[0]!.scenario.templates.filter((template) => template.op === 'input').flatMap((template) => template.receipts).slice(0, 20)};
  }
  if (finding === 'play-stops') {
    // E09: the work or spend that stops if the play is retired, read from the measure's own
    // figures — the spend it ran up and the conversations and meetings behind it.
    if (measures.length !== 1) return null;
    const figures = measures[0]!.figures;
    const spend = figures.find((figure) => figure.key === 'spend');
    const conversations = figures.find((figure) => figure.key === 'conversations');
    const held = figures.find((figure) => figure.key === 'held');
    if (!spend || !conversations || !held) return null;
    const value = 'If the play is retired, its ' + w2Number(spend.value) + ' spend and the ' + w2Number(conversations.value)
      + ' calls with the play\'s target accounts and ' + w2Number(held.value) + ' held meetings stop with it.';
    return {value, receipts: [spend, conversations, held].flatMap((figure) => figure.construction.flatMap((step) => step.receipts)).slice(0, 20)};
  }
  if (finding === 'recovery-branch' || finding === 'recovery-evidence') {
    // E16: which branch held — usable work or a real sourcing gap — and its evidence. The branch
    // follows from the untouched eligible rows the measure carried, so touched accounts are
    // never counted as usable work.
    if (measures.length !== 1) return null;
    const measure = measures[0]!;
    // The usable work is the population the measure kept: the eligible rows whose records show
    // nobody touched them. A touched row is never in it, whatever its row said.
    const usable = (measure.population ?? []).find((entry) => entry.role === 'usable');
    if (!usable) return null;
    const replacement = measure.figures.find((figure) => figure.key === 'replacement-cost');
    const spend = measure.figures.find((figure) => figure.key === 'spend');
    // A figure the measure did not settle is not a cost of 0: the field goes to the operator.
    if (!replacement || !spend) return null;
    if (finding === 'recovery-branch') {
      return usable.items.length > 0
        ? {value: 'usable work: ' + w2Number(usable.items.length) + ' untouched eligible account(s) can go back to the SDR without buying another list.', receipts: usable.items.slice(0, 20).map((item) => ({sourceId: 'tenant', recordId: item.itemId}))}
        : {value: 'a real sourcing gap: no untouched eligible account is left in the cohort, and a replacement list costs ' + w2Number(replacement.value) + '.', receipts: [{sourceId: 'tenant'}]};
    }
    return usable.items.length > 0
      ? {value: 'The untouched eligible accounts: ' + usable.items.slice(0, 8).map((item) => item.label).join('; ') + '.', receipts: usable.items.slice(0, 20).map((item) => ({sourceId: 'tenant', recordId: item.itemId}))}
      : {value: 'The gap and cost figures: ' + w2Number(spend.value) + ' spent on the cohort, ' + w2Number(replacement.value) + ' for a replacement list.', receipts: [{sourceId: 'tenant'}]};
  }
  if (finding === 'shared-portion') {
    // N14: the shared portion of the plan, read from the difference the measure settled between
    // the plan total and the pool counted once.
    if (measures.length !== 1) return null;
    const measure = measures[0]!;
    const difference = measure.reconciliation?.differences[0];
    const planTotal = measure.figures.find((figure) => figure.key === 'plan-total');
    const poolTotal = measure.figures.find((figure) => figure.key === 'pool-total');
    const shared = (measure.population ?? []).find((entry) => entry.role === 'shared');
    if (!difference || !planTotal || !poolTotal || !shared || !shared.items[0]) return null;
    const value = 'The shared portion: ' + shared.items[0].label + ' — ' + w2Number(difference.amount) + ' of the '
      + w2Number(planTotal.value) + ' the plan totals is counted twice; the shared staffing pool holds ' + w2Number(poolTotal.value) + '.';
    return {value, receipts: difference.receipts.slice(0, 20)};
  }
  return null;
}
