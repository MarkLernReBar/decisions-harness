import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {describe, test} from 'node:test';
import {relationalWork} from '../../prototype/relational-work.mjs';
import {RunControl} from '../../prototype/run-amendment.mjs';
import {draftSkill} from '../../prototype/skills.mjs';
import {classifyRun, checkStream} from '../src/contracts/boundary.ts';
import {Op} from '../src/contracts/bridge.ts';
import {LegacyAdapterError, parseLegacyEvent, parseLegacyStream, toEvents, toOps} from '../src/legacy/adapter.ts';
import {LegacyEvent, type PlanPreview} from '../src/legacy/events.ts';
import {CORPUS, type CorpusEntry} from './fixtures/legacy-corpus.ts';

const FIXTURES = new URL('./fixtures/legacy-streams/', import.meta.url);
const readText = (file: string): string => readFileSync(fileURLToPath(new URL(file, FIXTURES)), 'utf8');
const optionsOf = (entry: CorpusEntry) => (entry.producer ? {route: entry.producer} : {});
const parseStream = (file: string) => parseLegacyStream(readText(file));

// The prototype modules are plain JS, so their default parameters infer narrower types than the
// values they actually accept. Type the seam once, here, rather than widen the producers' code.
interface RelationalSource {id: string; title: string; text: string}
interface RelationalResult {text: string; object: unknown; citations: string[]; inlineSources: unknown[]}
const runRelationalWork = (options: {
  prompt: string;
  sources: RelationalSource[];
  shape: unknown;
  emit: (event: unknown) => void;
  decide: () => Promise<{rows: unknown[]; catalog?: string[]}>;
  control?: object;
}): Promise<unknown> => {
  const call = {complete: async () => ({content: JSON.stringify(options.shape)})};
  const run = relationalWork as unknown as (input: {
    input: {prompt: string; sources: RelationalSource[]; history: unknown[]; previous: null};
    call: {complete: () => Promise<{content: string}>};
    emit: (event: unknown) => void;
    decide: () => Promise<{rows: unknown[]; catalog?: string[]}>;
    control?: object;
  }) => Promise<unknown>;
  return run({
    input: {prompt: options.prompt, sources: options.sources, history: [], previous: null},
    call,
    emit: options.emit,
    decide: options.decide,
    ...(options.control ? {control: options.control} : {}),
  });
};

describe('a recorded stream, line by line', () => {
  test('INDEX.md and the fixtures agree with the corpus table', () => {
    const files = readdirSync(FIXTURES).filter((name) => name.endsWith('.ndjson')).sort();
    assert.deepEqual([...CORPUS.map((entry) => entry.file)].sort(), files, 'every fixture is in the corpus table, and the table names no missing file');
    const index = readText('INDEX.md');
    for (const entry of CORPUS) assert.ok(index.includes('`' + entry.file + '`'), 'INDEX.md lists ' + entry.file);
  });

  for (const entry of CORPUS) {
    test(entry.file + ' parses, converts, round-trips and classifies as ' + entry.expected, () => {
      const text = readText(entry.file);
      const lines = text.split('\n').filter((line) => line.trim().length > 0);

      // Every line is one legacy event, checked before anything converts it. JSON.parse
      // throws on a non-JSON line, which fails the test with the offending line named.
      lines.forEach((line, index) => {
        const parsed = LegacyEvent.safeParse(JSON.parse(line));
        assert.ok(parsed.success, 'line ' + index + ' is a legacy event' + (parsed.success ? '' : ': ' + parsed.error.message));
      });

      const events = parseLegacyStream(text);
      assert.equal(events.length, lines.length);
      const ops = toOps(events, optionsOf(entry));

      // Every operation the adapter produces is a valid member of the Op union.
      ops.forEach((op, index) => {
        const parsed = Op.safeParse(op);
        assert.ok(parsed.success, 'operation ' + index + ' (' + op.op + ')' + (parsed.success ? '' : ': ' + parsed.error.message));
      });

      // Exact inverses, both ways.
      assert.deepEqual(toEvents(ops), events, 'toEvents(toOps(events)) is the original stream');
      assert.deepEqual(toOps(toEvents(ops), optionsOf(entry)), ops, 'toOps(toEvents(ops)) is the operation stream');

      assert.equal(classifyRun(ops).run, entry.expected, 'the run classification');
      // A legacy stream has no program and no stages; the one rule it may meet is the one its
      // classification reads.
      assert.deepEqual(checkStream(ops).filter((violation) => violation.rule !== 'generated-judgment'), [], 'no rule but generated-judgment');
    });
  }
});

describe('honest producers', () => {
  test('a decided ledger attributes every resolved row to the generative row decision, and its controls to code', () => {
    const ops = toOps(parseStream('fresh-relational-steer.ndjson'));
    const resolved = ops.filter((op) => op.op === 'rows.resolved');
    assert.ok(resolved.length > 0, 'the steering stream decided rows');
    for (const op of resolved) {
      assert.equal(op.by.kind, 'generation', 'a decided row is generative');
      assert.equal(op.by.model, 'Qwen3-4B-Instruct-2507');
      assert.equal(op.by.purpose, 'row-disposition');
    }
    const controls = ops.filter((op) => op.op === 'controls.offered' || op.op === 'controls.applied');
    assert.equal(controls.length, 2, 'the run offered and applied one control');
    for (const op of controls) assert.deepEqual(op.by, {kind: 'code'});
    assert.equal(classifyRun(ops).generative['row-disposition'], resolved.length, 'every disposition, and only a disposition, is recorded by purpose');
  });

  test('a snapshot is model-mapped, its copied rows are code, and progress is code', () => {
    const snapshot = toOps(parseStream('fresh-snapshot.ndjson'), {route: {kind: 'code'}});
    const table = snapshot.find((op) => op.op === 'region.opened');
    assert.ok(table, 'the snapshot opened a table region');
    assert.deepEqual(table.by, {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'column-mapping'}, 'the mapping came from connector-display\'s choose() call');
    const copied = snapshot.filter((op) => op.op === 'rows.resolved');
    assert.equal(copied.length, 1, 'the snapshot opened one table region with one row set');
    for (const op of copied) assert.deepEqual(op.by, {kind: 'code'});
    assert.equal(classifyRun(snapshot).run, 'mixed', 'the mapping call is a generative judgment, so the run is mixed');

    const ledger = toOps(parseStream('fresh-relational-steer.ndjson'));
    const progress = ledger.filter((op) => op.op === 'progress');
    assert.ok(progress.length > 0);
    for (const op of progress) assert.deepEqual(op.by, {kind: 'code'});
  });

  test('an answer uses the route producer the caller gives and is otherwise an unattributed generative result', () => {
    const known = toOps(parseStream('fresh-sample-triage.ndjson'), {route: {kind: 'code'}});
    const ready = known.find((op) => op.op === 'result.ready');
    assert.ok(ready, 'the stream carried an answer');
    assert.deepEqual(ready.by, {kind: 'code'});

    const unknown = toOps(parseStream('run2-canvas-00.ndjson'));
    const unattributed = unknown.find((op) => op.op === 'result.ready');
    assert.ok(unattributed, 'the stream carried an answer');
    assert.deepEqual(unattributed.by, {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'unattributed-result'});
    assert.equal(classifyRun(unknown).run, 'mixed', 'an unattributed answer can never read as decision-led');
  });

  test('a drafted rule is inert until confirmed, so the run stays decision-led', () => {
    // fresh-skill-draft states both the policy and the labels, the branch with no model call,
    // so the proposal is the operator's own words packaged by code.
    const stated = toOps(parseStream('fresh-skill-draft.ndjson'));
    const proposed = stated.find((op) => op.op === 'skill.proposed');
    assert.ok(proposed, 'the draft stream proposed a rule');
    assert.deepEqual(proposed.by, {kind: 'operator'});
    assert.deepEqual(checkStream(stated), [], 'a proposal breaks no rule');
    assert.equal(classifyRun(stated).run, 'decision-led', 'a proposal is not a judgment');

    // A terminal-only recording carries no statuses, so the branch cannot be told: the
    // conservative generative default is kept, and the run is still decision-led.
    const unknown = toOps(parseStream('run2-skill-01.ndjson'));
    const unattributed = unknown.find((op) => op.op === 'skill.proposed');
    assert.ok(unattributed);
    assert.deepEqual(unattributed.by, {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'rule-draft'});
    assert.equal(classifyRun(unknown).run, 'decision-led');
  });

  test('an error ends the job as failed, by code, with its message as the reason', () => {
    const ops = toOps(parseStream('fresh-error.ndjson'));
    assert.deepEqual(ops, [{op: 'job.ended', outcome: 'failed', criteria: [], reason: 'Attach the records the saved rule should read.', by: {kind: 'code'}}]);
  });
});

describe('what cannot be represented is refused, not dropped', () => {
  test('an unknown event type throws and names the position and the type', () => {
    assert.throws(() => toOps([{type: 'sparkles', message: 'hi'}]), (error: unknown) => {
      assert.ok(error instanceof LegacyAdapterError);
      assert.match(error.message, /event 0/);
      assert.match(error.message, /sparkles/);
      return true;
    });
  });

  test('a malformed field throws and names the field', () => {
    assert.throws(() => toOps([{type: 'status'}]), (error: unknown) => {
      assert.ok(error instanceof LegacyAdapterError);
      assert.match(error.message, /event 0/);
      assert.match(error.message, /message/);
      return true;
    });
    assert.throws(() => parseLegacyEvent({type: 'work-preview', stage: 'plan', title: 'x', fields: [], total: 1, processed: 0, rows: []}, 3), /event 3/);
  });

  test('a plan preview with rows, or for a different type, is refused', () => {
    // A plan preview with a non-empty rows list is not what the emitter produces.
    assert.equal(LegacyEvent.safeParse({type: 'work-preview', stage: 'plan', title: 'x', fields: ['a'], total: 1, processed: 0, rows: [{cells: ['a'], sources: []}]}).success, false);
    // A deciding preview outside a ledger has no operation to belong to.
    assert.throws(() => toOps([{type: 'work-preview', stage: 'deciding', title: 'x', fields: ['a'], total: 1, processed: 0, rows: [], deciding: {index: 0, key: 'k'}}]), /belongs to no opened ledger/);
  });

  test('a ledger update that restates its title or fields differently is refused', () => {
    const plan = {type: 'work-preview', stage: 'plan', title: 'Leads', fields: ['Lead', 'Outcome'], total: 1, processed: 0, rows: []};
    const deciding = {type: 'work-preview', stage: 'deciding', title: 'Leads', fields: ['Lead', 'Outcome'], total: 1, processed: 0, rows: [], deciding: {index: 0, key: 'L-1'}};
    assert.equal(toOps([plan, deciding]).length, 2);
    assert.throws(() => toOps([plan, {...deciding, title: 'Other leads'}]), /changes the title or fields of its ledger/);
    assert.throws(() => toOps([plan, {...deciding, fields: ['Lead', 'Decision']}]), /changes the title or fields of its ledger/);
  });

  test('an operation no legacy event carries throws and names it', () => {
    assert.throws(() => toEvents([{op: 'narrative.done', regionId: 'brief', field: 'text', by: {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'explanation'}}]), (error: unknown) => {
      assert.ok(error instanceof LegacyAdapterError);
      assert.match(error.message, /narrative\.done/);
      return true;
    });
    assert.throws(() => toEvents([{op: 'job.ended', outcome: 'done', criteria: [{criterionId: 'c-1', met: true}], by: {kind: 'code'}}]), /job\.ended done/);
  });
});

describe('the review fixes (F1-F5)', () => {
  const planOf = (file: string): PlanPreview => {
    const plan = parseStream(file).find((event): event is PlanPreview => event.type === 'work-preview' && 'stage' in event && event.stage === 'plan');
    assert.ok(plan, file + ' has a plan preview');
    return plan;
  };

  test('F1: a decided row carries the label in its disposition, and keeps it in its cell', () => {
    const plan = planOf('fresh-relational-steer.ndjson');
    assert.ok(plan.decisionFields, 'the plan names its decided columns');
    const outcomeIndex = plan.fields.indexOf(plan.decisionFields.outcome);
    assert.ok(outcomeIndex >= 0);
    const ops = toOps(parseStream('fresh-relational-steer.ndjson'));
    let decided = 0;
    for (const op of ops.filter((candidate): candidate is Extract<Op, {op: 'rows.resolved'}> => candidate.op === 'rows.resolved')) {
      for (const row of op.rows) {
        const label = row.cells[outcomeIndex] ?? '';
        if (label) {
          assert.equal(row.disposition, label, 'the disposition is the label the model chose');
          decided += 1;
        } else {
          assert.equal(row.disposition, undefined, 'an undecided row has no disposition');
        }
      }
    }
    assert.ok(decided > 0, 'the fixture has model-decided rows');

    // A disposition that does not match its label cell cannot be written back as the event.
    const resolved = ops.filter((op): op is Extract<Op, {op: 'rows.resolved'}> => op.op === 'rows.resolved');
    const first = resolved[0];
    assert.ok(first && first.rows[0]);
    const rewritten = ops.map((op) => op === first ? {...first, rows: [{...first.rows[0]!, disposition: 'Not the label'}]} : op);
    assert.throws(() => toEvents(rewritten), /differs from its label cell/);

    // The label cell is clipped to LABEL_MAX, which is what the disposition schema allows.
    const labels = resolved.flatMap((op) => op.rows.map((row) => row.disposition)).filter((value): value is string => value !== undefined);
    assert.ok(labels.every((label) => label.length <= 1000));
  });

  test('F2: a relational plan is the shape call\'s output and a snapshot is the mapping call\'s, so both runs are mixed', () => {
    const relational = toOps(parseStream('fresh-relational-steer.ndjson'));
    const planRegion = relational.find((op): op is Extract<Op, {op: 'region.opened'}> => op.op === 'region.opened' && op.region.kind === 'ledger');
    assert.ok(planRegion);
    assert.deepEqual(planRegion.by, {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'plan-shape'});
    assert.ok(checkStream(relational).some((violation) => violation.rule === 'generated-judgment' && violation.op === 'region.opened'));
    assert.equal(classifyRun(relational).run, 'mixed');

    const snapshot = toOps(parseStream('fresh-snapshot.ndjson'), {route: {kind: 'code'}});
    const tableRegion = snapshot.find((op): op is Extract<Op, {op: 'region.opened'}> => op.op === 'region.opened' && op.region.kind === 'table');
    assert.ok(tableRegion);
    assert.deepEqual(tableRegion.by, {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'column-mapping'});
    assert.equal(classifyRun(snapshot).run, 'mixed');
  });

  test('F3: toEvents refuses an operation that lacks the counts or message its legacy event requires', () => {
    const table: Op = {op: 'region.opened', region: {regionId: 'table-a', kind: 'table', title: 'Snapshot', fields: ['a']}, by: {kind: 'code'}};
    const progress: Op = {op: 'progress', regionId: 'table-a', done: 1, unit: 'records', current: {index: 0, key: 'k'}, by: {kind: 'code'}};
    assert.throws(() => toEvents([table, progress]), /carries its total/);

    const ledger: Op = {op: 'region.opened', region: {regionId: 'ledger-a', kind: 'ledger', title: 'Leads', fields: ['Lead'], total: 3}, by: {kind: 'code'}};
    const noCounts: Op = {op: 'rows.resolved', regionId: 'ledger-a', rows: [], by: {kind: 'code'}};
    assert.throws(() => toEvents([ledger, noCounts]), /carries its processed and total/);
    const noTotal: Op = {op: 'rows.resolved', regionId: 'ledger-a', rows: [], processed: 1, by: {kind: 'code'}};
    assert.throws(() => toEvents([ledger, noTotal]), /carries its processed and total/);

    const ended: Op = {op: 'job.ended', outcome: 'failed', criteria: [], by: {kind: 'code'}};
    assert.throws(() => toEvents([ended]), /carries its message/);
  });

  test('F4: the real producer strings up to SOURCE_STRING_MAX flow through the adapter', async () => {
    const keyHeader = 'K'.repeat(347);
    const ownerHeader = 'Owner ' + 'o'.repeat(350); // 356 characters, and a word-boundary owner header
    const recordKey = 'R'.repeat(600);
    const events: unknown[] = [];
    const emit = (event: unknown) => { events.push(event); };
    // The prototype modules are plain JS, so their default parameters infer narrower types than
    // the values they actually accept (emit is called with an event, decide is only read for rows,
    // control is a RunControl). Type the seam here rather than widen the producer's own code.
    const control = new (RunControl as unknown as new (options: {emit: (event: unknown) => void}) => object)({emit});
    const shape = {name: 'MODEL-PLAN-NAME', entity: 'lead', primary: {table: 'leads', key: keyHeader}, join: [], copy: []};
    const call = {complete: async () => ({content: JSON.stringify(shape)})};
    const runRelational = relationalWork as unknown as (options: {
      input: {prompt: string; sources: {id: string; title: string; text: string}[]; history: unknown[]; previous: null};
      call: {complete: () => Promise<{content: string}>};
      emit: (event: unknown) => void;
      decide: () => Promise<{rows: unknown[]}>;
      control: object;
    }) => Promise<unknown>;
    // The producer emits the plan and the run-control first, then refuses its own object because the
    // 347-character header is past work-object's limits.field. That is exactly the case the review
    // reports: the request really did write these events before it failed, so the adapter must accept
    // them. Swallow the later object error and inspect the events that were emitted.
    await runRelational({
      input: {prompt: 'Give me one row per lead with a disposition for each record.', sources: [{id: 'leads-real', title: 'Leads', text: keyHeader + ',' + ownerHeader + '\n' + recordKey + ',Ren'}], history: [], previous: null},
      call,
      emit,
      decide: async () => ({rows: []}),
      control,
    }).then(() => undefined, () => undefined);

    const parsed = events.map((event, index) => parseLegacyEvent(event, index));
    const plan = parsed.find((event): event is PlanPreview => event.type === 'work-preview' && 'stage' in event && event.stage === 'plan');
    assert.ok(plan, 'the real relational-work run emitted its plan');
    assert.equal(plan.fields[0]?.length, 347, 'a 347-character key-column header is accepted');
    assert.equal(plan.slots?.[0]?.key.length, 600, 'a 600-character record key is accepted');
    const runControl = parsed.find((event) => event.type === 'run-control');
    assert.ok(runControl && runControl.type === 'run-control');
    assert.equal(runControl.owner.field?.length, 356, 'a 356-character owner header is accepted');

    const ops = toOps(events);
    assert.deepEqual(toEvents(ops), parsed, 'the real stream still round-trips exactly');
  });

  test('F5: a preview outside the producer\'s own relations is refused at the boundary', () => {
    const rows = {type: 'work-preview', stage: 'rows', title: 'Leads', fields: ['a'], total: 2, processed: 7, rows: [{cells: ['a'], sources: []}]};
    assert.equal(LegacyEvent.safeParse(rows).success, false, 'processed cannot pass total');
    assert.throws(() => parseLegacyEvent(rows, 0), /processed/);

    const plan = {type: 'work-preview', stage: 'plan', title: 'Leads', fields: ['a'], total: 1, processed: 0, rows: [], decisionFields: {record: 'a', outcome: 'b'}};
    assert.equal(LegacyEvent.safeParse(plan).success, false, 'the decided columns must be in fields');
    assert.throws(() => parseLegacyEvent(plan, 0), /decisionFields/);
  });
});

describe('the round-2 fixes (N1-N4)', () => {
  test('N1: a proposal the operator stated is attributed to the operator, not to a draft call', async () => {
    const events: unknown[] = [];
    const emit = (event: unknown) => { events.push(event); };
    let calls = 0;
    const call = {complete: async () => { calls += 1; throw new Error('this branch must not call the model'); }};
    const draft = draftSkill as unknown as (options: {
      input: {prompt: string; sources: unknown[]; history: unknown[]; previous: null};
      call: {complete: () => Promise<never>};
      emit: (event: unknown) => void;
    }) => Promise<unknown>;
    const skill = await draft({input: {prompt: 'Work the fresh leads first. Hold anything with an open opportunity.', sources: [], history: [], previous: null}, call, emit});
    assert.equal(calls, 0, 'the stated-policy and stated-labels branch makes no model call');
    const statuses = events.map((event, index) => parseLegacyEvent(event, index)).map((event) => event.type === 'status' ? event.message : '');
    assert.deepEqual(statuses, ['Keeping your rule text…', 'Naming the rule…'], 'the branch is named by its two statuses');
    events.push({type: 'skill-proposal', skill});
    const ops = toOps(events);
    const proposed = ops.find((op) => op.op === 'skill.proposed');
    assert.ok(proposed);
    assert.deepEqual(proposed.by, {kind: 'operator'});
    assert.deepEqual(toEvents(ops), events.map((event, index) => parseLegacyEvent(event, index)));
  });

  test('N2: a snapshot stream attributes its answer to the mapping call, not to the caller\'s code route', () => {
    const ops = toOps(parseStream('fresh-snapshot.ndjson'), {route: {kind: 'code'}});
    const ready = ops.find((op) => op.op === 'result.ready');
    assert.ok(ready);
    assert.deepEqual(ready.by, {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'column-mapping'});
    assert.ok(checkStream(ops).some((violation) => violation.rule === 'generated-judgment' && violation.op === 'result.ready'));
    assert.equal(classifyRun(ops).run, 'mixed');
  });

  test('N3: a filled label cell and its disposition are set together or not at all', () => {
    const events = parseStream('fresh-relational-steer.ndjson');
    const plan = events.find((event): event is PlanPreview => event.type === 'work-preview' && 'stage' in event && event.stage === 'plan');
    assert.ok(plan?.decisionFields, 'the fixture plan names its decided columns');
    const outcomeIndex = plan.fields.indexOf(plan.decisionFields.outcome);
    const ops = toOps(events);
    const decided = ops.filter((op): op is Extract<Op, {op: 'rows.resolved'}> => op.op === 'rows.resolved')
      .flatMap((op) => op.rows).find((row) => (row.cells[outcomeIndex] ?? '') !== '');
    assert.ok(decided, 'the fixture has a decided row');
    const stripped = ops.map((op) => op.op === 'rows.resolved'
      ? {...op, rows: op.rows.map((row) => row === decided ? {...row, disposition: undefined} : row)}
      : op);
    assert.throws(() => toEvents(stripped), /without its disposition/);
  });

  test('N4a: a status quoting a 2500-character header stays inside the 600-character status cap', async () => {
    const keyHeader = 'K'.repeat(2500);
    const events: unknown[] = [];
    const emit = (event: unknown) => { events.push(event); };
    await runRelationalWork({
      prompt: 'Give me one row per lead with a disposition for each record.',
      sources: [{id: 'big', title: 'Big', text: keyHeader + ',Owner\nr1,Ren'}],
      shape: {name: 'Big worklist', entity: 'lead', primary: {table: 'big', key: keyHeader}, join: [], copy: []},
      decide: async () => ({rows: []}),
      emit,
    }).then(() => undefined, () => undefined);
    const parsed = events.map((event, index) => parseLegacyEvent(event, index));
    const status = parsed.find((event): event is Extract<typeof parsed[number], {type: 'status'}> => event.type === 'status' && event.message.startsWith('Matching records on'));
    assert.ok(status, 'the run emitted the matching status');
    assert.ok(status.message.length <= 600, 'the status fits the op cap: ' + status.message.length);
    assert.deepEqual(toEvents(toOps(events)), parsed);
  });

  test('N4b: an owner reason quoting 400-character headers stays inside the 600-character cap', () => {
    const ownerHeader = 'Owner ' + 'a'.repeat(394);
    const assigneeHeader = 'Assignee ' + 'b'.repeat(392);
    const events: unknown[] = [];
    const emit = (event: unknown) => { events.push(event); };
    const control = new (RunControl as unknown as new (options: {emit: (event: unknown) => void}) => {bind: (options: unknown) => void})({emit});
    control.bind({keys: ['r1', 'r2'], owner: null, ambiguous: [ownerHeader, assigneeHeader]});
    const parsed = events.map((event, index) => parseLegacyEvent(event, index));
    const runControl = parsed.find((event) => event.type === 'run-control');
    assert.ok(runControl && runControl.type === 'run-control');
    assert.ok((runControl.owner.reason ?? '').length <= 600, 'the reason fits the cap: ' + (runControl.owner.reason ?? '').length);
    assert.deepEqual(toEvents(toOps(events)), parsed);
  });

  test('N4c: an answer quoting 1000-character keys stays inside the 20000-character answer cap', async () => {
    const key = (index: number) => 'K'.repeat(996) + String(index).padStart(4, '0');
    const rows = Array.from({length: 30}, (_, index) => key(index) + ',Acct ' + index + ',Ren');
    const events: unknown[] = [];
    const emit = (event: unknown) => { events.push(event); };
    const labels = ['Alpha', 'Beta', 'Gamma'];
    const result = await runRelationalWork({
      prompt: 'Give me one row per lead with a disposition for each record.',
      sources: [{id: 'keys', title: 'Keys', text: ['Lead ID,Account,Owner', ...rows].join('\n')}],
      shape: {name: 'Keys worklist', entity: 'lead', primary: {table: 'keys', key: 'Lead ID'}, join: [], copy: [{label: 'Account', table: 'keys', column: 'Account'}]},
      decide: async () => ({catalog: labels, rows: Array.from({length: 30}, (_, index) => ({outcome: labels[index % labels.length]}))}),
      emit,
    }) as RelationalResult;
    assert.ok(result.text.length <= 20000, 'the answer text fits the cap: ' + result.text.length);
    const answer = {type: 'answer', text: result.text, object: result.object, citations: result.citations, sources: result.inlineSources};
    const parsed = [...events, answer].map((event, index) => parseLegacyEvent(event, index));
    assert.deepEqual(toEvents(toOps([...events, answer])), parsed);
  });
});

describe('a round trip is sensitive to every field', () => {
  test('changing one field of one event changes the result, and the change survives the trip', () => {
    const events = parseStream('fresh-snapshot.ndjson');
    const changed = events.map((event, index) => (index === 0 && event.type === 'status' ? {...event, message: event.message + ' (edited)'} : event));
    assert.notDeepEqual(changed, events, 'the fixture was changed');
    const back = toEvents(toOps(changed));
    assert.notDeepEqual(back, events, 'a changed field changes the round trip');
    assert.deepEqual(back, changed, 'the changed stream round-trips exactly');
    assert.deepEqual(toOps(back), toOps(changed), 'the operations follow the field');
  });

  test('the sample core stream is untouched by the adapter', () => {
    // The adapter is additive: the existing stream contract is unchanged, so its own
    // operations still validate as members of the widened Op union.
    const core = readFileSync(fileURLToPath(new URL('../fixtures/streams/sample-t02-t06.ndjson', import.meta.url)), 'utf8');
    const ops = core.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
    assert.ok(ops.every((op) => Op.safeParse(op).success), 'every sample core operation parses as Op');
  });
});
