// Convert a recorded /api/work event stream to the typed operation stream, and back.
//
// The conversion is lossless by construction: every field a legacy event carries lands in an
// operation, and toEvents rebuilds the event from the operations. A field that has no home,
// or an operation that no legacy event can express, throws and names the position rather than
// dropping, defaulting or inventing a value.
//
// Producers are the point of the exercise, so they are derived from the work, never copied
// from the shape of the event:
//   code        status, progress, steering controls, copied cells and counts are computed or
//               replayed by the harness
//   generation  a relational worklist's plan (title, columns) is the shape call's output, a
//               copied snapshot's mapping is connector-display's choose() call, a decided
//               ledger's disposition was labelled by Qwen3-4B-Instruct-2507, and an answer
//               with no known route is unattributed rather than presumed decision-led
import type {Op} from '../contracts/bridge.ts';
import type {Producer, RowOutcome} from '../contracts/stream.ts';
import {type LegacyEvent, parseLegacyEventValue, type PlanPreview, type PreviewRow} from './events.ts';

export class LegacyAdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LegacyAdapterError';
  }
}

// The caller may know which route produced an answer; when it does, that route's producer is
// used. When it does not, the answer is attributed to a generative call with the purpose
// 'unattributed-result', so an unknown provenance can never read as decision-led.
export interface AdapterOptions {
  route?: Producer;
}

const MODEL = 'Qwen3-4B-Instruct-2507';
const CODE: Producer = {kind: 'code'};
const OPERATOR: Producer = {kind: 'operator'};
const ROWS_BY_GENERATION: Producer = {kind: 'generation', model: MODEL, purpose: 'row-disposition'};
const RULE_BY_GENERATION: Producer = {kind: 'generation', model: MODEL, purpose: 'rule-draft'};
const UNATTRIBUTED: Producer = {kind: 'generation', model: MODEL, purpose: 'unattributed-result'};
// A relational worklist's title and column labels are the shape call's output: relational-work.mjs
// always calls compileShape (line 124) before evaluate emits the plan preview (line 719), and the
// call is live.mjs's workCall.complete, which uses models.answer. The run is mixed on that fact.
const PLAN_BY_GENERATION: Producer = {kind: 'generation', model: MODEL, purpose: 'plan-shape'};
// connector-display's choose() (connector-display.mjs:107-115) is a live.mjs workCall.complete call
// that decides display-vs-work and which snapshot column answers each field; the plain preview is
// only emitted after it returns, and those columns drive every copied row.
const MAPPING_BY_GENERATION: Producer = {kind: 'generation', model: MODEL, purpose: 'column-mapping'};
// draftSkill's no-model branch (skills.mjs:156-163) runs only when the operator supplied both
// the policy and the labels, and emits exactly this status pair before it returns: the first
// status is chosen by `policy ?`, the second by `fixedOutcomes ?`, so 'Keeping your rule
// text…' followed by 'Naming the rule…' identifies that branch and no model branch (skills.mjs:153-155).
const KEEPING_RULE_TEXT = 'Keeping your rule text…';
const NAMING_RULE = 'Naming the rule…';

// Validate one value as a legacy event, naming the position and the field when it is not.
export function parseLegacyEvent(value: unknown, where: string | number = 0): LegacyEvent {
  const parsed = parseLegacyEventValue(value);
  if (parsed.ok) return parsed.event;
  const detail = parsed.path ? parsed.path + ': ' + parsed.message : parsed.message;
  throw new LegacyAdapterError('Legacy event ' + where + ' (' + label(value) + ') is not valid: ' + detail);
}

export function parseLegacyStream(text: string): LegacyEvent[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line, index) => {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch (error) {
        throw new LegacyAdapterError('Legacy event ' + index + ' is not JSON: ' + (error instanceof Error ? error.message : 'parse failed'));
      }
      return parseLegacyEvent(value, index);
    });
}

// -------------------------------------------------------------------------- to operations

export function toOps(events: readonly unknown[], options: AdapterOptions = {}): Op[] {
  const ops: Op[] = [];
  let counter = 0;
  // The ledger opened by the most recent plan preview, and the column of the label a generative
  // model chose for each row (decisionFields.outcome), or -1 when rows are only copied.
  let ledger: {regionId: string; decided: boolean; title: string; fields: string[]; outcomeIndex: number} | null = null;
  // Only a run of consecutive status events; a proposal is the operator's own policy only when
  // the two statuses above immediately precede it.
  let lastStatuses: string[] = [];
  // A plain preview is emitted only by connector-display, and only after its choose() call
  // returned (connector-display.mjs:107-115). Once one is seen, the same run's answer is the
  // mapping's output too, so it gets the mapping producer rather than the caller's route.
  let mappingRan = false;

  events.forEach((value, index) => {
    const event = parseLegacyEvent(value, index);
    const precedingStatuses = lastStatuses;
    if (event.type !== 'status') lastStatuses = [];
    switch (event.type) {
      case 'status': {
        lastStatuses = [...lastStatuses, event.message].slice(-2);
        ops.push({op: 'status', text: event.message, by: CODE});
        break;
      }
      case 'work-preview': {
        if (!('stage' in event)) {
          // A snapshot table copied by connector-display: a model-mapped table region and its rows.
          mappingRan = true;
          counter += 1;
          const regionId = 'table-' + counter;
          ops.push({op: 'region.opened', region: {regionId, kind: 'table', title: event.title, fields: [...event.fields]}, by: MAPPING_BY_GENERATION});
          ops.push({op: 'rows.resolved', regionId, rows: event.rows.map((row) => toRowOutcome(row, -1)), by: CODE});
          break;
        }
        if (event.stage === 'plan') {
          counter += 1;
          const regionId = 'ledger-' + counter;
          ledger = {
            regionId, decided: event.decisionFields !== undefined, title: event.title, fields: [...event.fields],
            outcomeIndex: event.decisionFields ? event.fields.indexOf(event.decisionFields.outcome) : -1,
          };
          ops.push({op: 'region.opened', region: planRegion(regionId, event), by: PLAN_BY_GENERATION});
          break;
        }
        if (!ledger) {
          throw new LegacyAdapterError('Legacy event ' + index + ' (work-preview ' + event.stage + ') belongs to no opened ledger.');
        }
        // A later preview restates the ledger's title and fields; the operations keep them once,
        // on the region, so a preview that restates them differently cannot be carried.
        if (event.title !== ledger.title || event.fields.length !== ledger.fields.length
          || event.fields.some((field, column) => field !== ledger!.fields[column])) {
          throw new LegacyAdapterError('Legacy event ' + index + ' (work-preview ' + event.stage + ') changes the title or fields of its ledger.');
        }
        const current = ledger;
        if (event.stage === 'deciding') {
          ops.push({
            op: 'progress', regionId: current.regionId, done: event.processed, total: event.total, unit: 'records',
            current: event.deciding, ...(event.tally ? {tally: event.tally} : {}), by: CODE,
          });
          break;
        }
        ops.push({
          op: 'rows.resolved', regionId: current.regionId, rows: event.rows.map((row) => toRowOutcome(row, current.outcomeIndex)),
          processed: event.processed, total: event.total, ...(event.tally ? {tally: event.tally} : {}),
          by: current.decided ? ROWS_BY_GENERATION : CODE,
        });
        break;
      }
      case 'run-control': {
        ops.push({
          op: 'controls.offered', runId: event.runId, capability: event.capability, total: event.total,
          pending: event.pending, finished: event.finished, owner: event.owner, controls: event.controls, by: CODE,
        });
        break;
      }
      case 'amendment': {
        ops.push({
          op: 'controls.applied', runId: event.runId, sequence: event.sequence, control: event.control,
          label: event.label, applied: true, finished: event.finished, pending: event.pending,
          order: event.order, by: CODE,
        });
        break;
      }
      case 'answer': {
        counter += 1;
        ops.push({
          op: 'result.ready',
          region: {regionId: 'result-' + counter, kind: 'work-object', title: answerTitle(event.object, event.text)},
          text: event.text,
          object: event.object,
          citations: [...event.citations],
          sources: [...event.sources],
          ...(event.inputRequest === undefined ? {} : {inputRequest: event.inputRequest}),
          ...(event.appliedSkill === undefined ? {} : {appliedSkill: event.appliedSkill}),
          ...(event.partial === undefined ? {} : {partial: event.partial}),
          by: mappingRan ? MAPPING_BY_GENERATION : (options.route ?? UNATTRIBUTED),
        });
        break;
      }
      case 'skill-proposal': {
        const byOperator = precedingStatuses.length === 2
          && precedingStatuses[0] === KEEPING_RULE_TEXT && precedingStatuses[1] === NAMING_RULE;
        ops.push({op: 'skill.proposed', skill: event.skill, by: byOperator ? OPERATOR : RULE_BY_GENERATION});
        break;
      }
      case 'error': {
        ops.push({op: 'job.ended', outcome: 'failed', criteria: [], reason: event.message, by: CODE});
        break;
      }
    }
  });

  return ops;
}

function planRegion(regionId: string, event: PlanPreview): Extract<Op, {op: 'region.opened'}>['region'] {
  return {
    regionId, kind: 'ledger', title: event.title, fields: [...event.fields], total: event.total,
    ...(event.slots ? {slots: event.slots.map((slot) => ({index: slot.index, key: slot.key, cells: [...slot.cells]}))} : {}),
    ...(event.decisionFields ? {decisionFields: {...event.decisionFields}} : {}),
  };
}

function toRowOutcome(row: PreviewRow, outcomeIndex: number): RowOutcome {
  // The decided column's cell holds the label a generative model chose; put it on the row's own
  // disposition too, but keep the cell because that is what converts back to the legacy event.
  const disposition = outcomeIndex >= 0 ? row.cells[outcomeIndex] : undefined;
  return {
    cells: [...row.cells],
    sources: [...row.sources],
    ...(row.index === undefined ? {} : {index: row.index}),
    ...(row.key === undefined ? {} : {key: row.key}),
    ...(disposition ? {disposition} : {}),
  };
}

function answerTitle(object: unknown, text: string): string {
  if (object !== null && typeof object === 'object' && 'title' in object && typeof object.title === 'string' && object.title.trim()) {
    return object.title.trim().slice(0, 300);
  }
  return text.slice(0, 300) || 'Result';
}

// ---------------------------------------------------------------------------- to events

// The inverse of toOps over the operations toOps produces. A hand-built operation may convert
// to an event that re-derives a different producer (a ledger region.opened built with
// `by: code` comes back as plan-shape, because a plan preview is only ever a shape call's
// output); the round trip promised here is for the adapter's own operations.
export function toEvents(ops: readonly Op[]): LegacyEvent[] {
  const events: LegacyEvent[] = [];
  const regions = new Map<string, {title: string; fields: string[]; total?: number; decisionFields?: {record: string; outcome: string}}>();
  let pendingTable: string | null = null;

  ops.forEach((op, index) => {
    switch (op.op) {
      case 'status': {
        events.push({type: 'status', message: op.text});
        break;
      }
      case 'region.opened': {
        const region = op.region;
        if (region.kind === 'ledger') {
          regions.set(region.regionId, {
            title: region.title, fields: [...region.fields], total: region.total,
            ...(region.decisionFields ? {decisionFields: {...region.decisionFields}} : {}),
          });
          events.push({
            type: 'work-preview', stage: 'plan', title: region.title, fields: [...region.fields], total: region.total,
            processed: 0, rows: [],
            ...(region.slots ? {slots: region.slots.map((slot) => ({index: slot.index, key: slot.key, cells: [...slot.cells]}))} : {}),
            ...(region.decisionFields ? {decisionFields: {...region.decisionFields}} : {}),
          });
          break;
        }
        if (region.kind === 'table') {
          regions.set(region.regionId, {title: region.title, fields: [...region.fields]});
          pendingTable = region.regionId;
          break;
        }
        return unrepresentable(index, op.op, 'region kind ' + region.kind);
      }
      case 'progress': {
        const region = requireRegion(regions, op.regionId, index, op.op);
        if (!op.current) return unrepresentable(index, op.op, 'progress without a current record');
        // A legacy deciding preview always carries its total; an operation without one cannot be
        // written back without inventing the number (relational-work.mjs:854-856 always sends it).
        if (op.total === undefined) return unrepresentable(index, op.op, 'a legacy deciding preview carries its total');
        events.push({
          type: 'work-preview', stage: 'deciding', title: region.title, fields: [...region.fields],
          total: op.total, processed: op.done, rows: [], deciding: op.current,
          ...(op.tally ? {tally: op.tally} : {}),
        });
        break;
      }
      case 'rows.resolved': {
        const region = requireRegion(regions, op.regionId, index, op.op);
        const rows = op.rows.map((row) => fromRowOutcome(row, region, index, op.op));
        if (pendingTable === op.regionId) {
          pendingTable = null;
          events.push({type: 'work-preview', title: region.title, fields: [...region.fields], rows});
          break;
        }
        // A legacy rows preview always carries both counts; an operation without them cannot be
        // written back without inventing the numbers (relational-work.mjs:843-845 always sends them).
        if (op.processed === undefined || op.total === undefined) {
          return unrepresentable(index, op.op, 'a legacy rows preview carries its processed and total counts');
        }
        events.push({
          type: 'work-preview', stage: 'rows', title: region.title, fields: [...region.fields],
          total: op.total, processed: op.processed, rows,
          ...(op.tally ? {tally: op.tally} : {}),
        });
        break;
      }
      case 'controls.offered': {
        if (op.capability === undefined) unrepresentable(index, op.op, 'a legacy run-control event carries its run\'s capability, and this one has none');
        events.push({
          type: 'run-control', runId: op.runId, capability: op.capability, total: op.total, pending: op.pending,
          finished: op.finished, owner: {...op.owner}, controls: op.controls.map((control) => ({...control})),
        });
        break;
      }
      case 'controls.applied': {
        events.push({
          type: 'amendment', runId: op.runId, sequence: op.sequence, control: op.control, label: op.label,
          applied: true, finished: op.finished, pending: op.pending, order: op.order.map((entry) => ({...entry})),
        });
        break;
      }
      case 'result.ready': {
        events.push({
          type: 'answer', text: op.text, object: op.object, citations: [...op.citations],
          sources: op.sources.map((source) => ({...source})),
          ...(op.inputRequest === undefined ? {} : {inputRequest: op.inputRequest}),
          ...(op.appliedSkill === undefined ? {} : {appliedSkill: op.appliedSkill}),
          ...(op.partial === undefined ? {} : {partial: op.partial}),
        });
        break;
      }
      case 'skill.proposed': {
        events.push({type: 'skill-proposal', skill: op.skill});
        break;
      }
      case 'job.ended': {
        if (op.outcome !== 'failed') return unrepresentable(index, op.op, 'job.ended ' + op.outcome);
        // A legacy error event always carries its message; an ending without a reason cannot be
        // written back without inventing the sentence the person never saw.
        if (op.reason === undefined) return unrepresentable(index, op.op, 'a legacy error event carries its message');
        events.push({type: 'error', message: op.reason});
        break;
      }
      default: {
        return unrepresentable(index, op.op, 'no legacy event');
      }
    }
  });

  return events;
}

function fromRowOutcome(row: RowOutcome, region: {fields: string[]; decisionFields?: {record: string; outcome: string}}, index: number, op: string): {cells: string[]; sources: string[]; index?: number; key?: string} {
  // A decided label and its disposition are set together or are both absent: the label cell is
  // what converts back, so a filled cell without a disposition, or the reverse, would not
  // rebuild its own event.
  const outcome = region.decisionFields ? region.fields.indexOf(region.decisionFields.outcome) : -1;
  const label = outcome >= 0 ? (row.cells[outcome] ?? '') : '';
  const expected = label === '' ? undefined : label;
  if (row.disposition !== expected) {
    if (outcome < 0 && row.disposition !== undefined) {
      return unrepresentable(index, op, 'a disposition on a row whose table has no decided column');
    }
    if (row.disposition === undefined) {
      return unrepresentable(index, op, 'a filled label cell ' + JSON.stringify(label) + ' without its disposition');
    }
    return unrepresentable(index, op, 'disposition ' + JSON.stringify(row.disposition) + ' differs from its label cell ' + JSON.stringify(label));
  }
  return {
    cells: [...row.cells],
    sources: [...row.sources],
    ...(row.index === undefined ? {} : {index: row.index}),
    ...(row.key === undefined ? {} : {key: row.key}),
  };
}

function requireRegion(regions: Map<string, {title: string; fields: string[]; total?: number; decisionFields?: {record: string; outcome: string}}>, regionId: string, index: number, op: string): {title: string; fields: string[]; total?: number; decisionFields?: {record: string; outcome: string}} {
  const region = regions.get(regionId);
  if (!region) return unrepresentable(index, op, 'no region ' + regionId + ' was opened');
  return region;
}

function unrepresentable(index: number, op: string, why: string): never {
  throw new LegacyAdapterError('Operation ' + index + ' (' + op + ') cannot be written as a legacy event: ' + why + '.');
}

// The event's own type name, for an error message about a value that may not have one.
function label(value: unknown): string {
  if (value !== null && typeof value === 'object' && 'type' in value && typeof value.type === 'string') return value.type;
  return value === null ? 'null' : typeof value;
}
