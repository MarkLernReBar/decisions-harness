// The Phase 4 engines end to end (ADR 0013): N13's define and teaching check, A08's monitor and
// adjusted replay, A01's feed freshness, T03's field definition and N03's ruling, run through
// runJob on the tenant's own records, with the boundary holding every stream to its contract.
// Each class, firing and fact is compared with the scenario's hand-written truth.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob, type Intake, type RuntimeDeps} from '../server/runtime.ts';
import {A08_ADJUSTED_FIRED} from '../server/tenant/scenarios/A08.ts';
import {A01_FIRED, A01_TRUTH} from '../server/tenant/scenarios/A01.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = createTenantSource(buildTenant('phase-1', 'tenant-a'));

const deps = (): RuntimeDeps => ({
  tenant,
  tenantId: 'tenant-a',
  library,
  configs,
  model: {async probability() { return {probability: 0.99, model: 'stub'}; }, async rank(_query, candidates) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); }},
  stream: async function* () { yield 'prose'; },
  // The engine writes each draft from the settled facts with a generative model, so the stub
  // returns one sentence per fact the prompt names, copying the fact's words (N13.s2's note now
  // carries the worked examples, so it has more than one sentence).
  generate: async (input) => {
    const user = input.messages[input.messages.length - 1]?.content ?? '';
    const lines = (user.split('Facts:\n')[1] ?? '').split('\n').filter(Boolean);
    return {value: {sentences: lines.map((line) => ({text: line.slice(line.indexOf(': ') + 2)}))}, tokens: 0};
  },
  now: () => Date.now(),
});

// The operator plays themselves: a classify request is answered with the class worked by hand, and
// an attestation is confirmed. The attest wait is registered after its request is written, so the
// answer is queued to run once the session is actually waiting on it.
const run = async (jobId: string, play: {classify?: string} = {}): Promise<{session: JobSession; outcome: string}> => {
  const job = library.find((entry) => entry.jobId === jobId)!;
  const scenario = tenant.scenario('tenant-a', jobId)!;
  const session = new JobSession('job-' + jobId.toLowerCase() + '-test', 'cap-test', deps());
  session.onOp((op) => {
    const request = op as {op?: string; kind?: string; requestId?: string};
    if (request.op === 'input.requested' && request.kind === 'classify' && play.classify !== undefined) session.answer({kind: 'classify', requestId: request.requestId!, classId: play.classify});
    if (request.op === 'input.requested' && request.kind === 'attest') queueMicrotask(() => session.answer({kind: 'attest', requestId: request.requestId!, met: true}));
  });
  const intake: Intake = {job, match: null, nearest: [], refused: false};
  const result = await runJob(session, {request: scenario.request, material: scenario.material, libraryJob: jobId}, intake);
  return {session, outcome: result.outcome};
};

const clean = (session: JobSession): void => {
  const violations = checkStream(session.ops, {library, stageConfigs: configs});
  assert.deepEqual(violations.map((violation) => violation.rule + ': ' + violation.message), []);
  assert.equal(classifyRun(session.ops, {library, stageConfigs: configs}).run, 'decision-led');
};

const classifiedCases = (session: JobSession): Map<string, string> => {
  const classified = session.ops.find((op) => op.op === 'cases.classified');
  assert.ok(classified && classified.op === 'cases.classified');
  return new Map(classified.cases.map((entry) => [entry.caseId, entry.classId]));
};

const recordedFields = (session: JobSession, subject: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const op of session.ops) if (op.op === 'fields.recorded' && op.subject === subject) for (const value of op.values) values.set(value.field, value.value);
  return values;
};

// The scenario's hand-written classes: each case's class, read from the placement, never from an
// engine run.
const truthCases = (jobId: string): Map<string, string> => {
  const groundTruth = tenant.scenario('tenant-a', jobId)!.groundTruth;
  assert.equal(groundTruth.shape, 'define');
  const cases = groundTruth.shape === 'define' ? groundTruth.cases ?? [] : [];
  return new Map(cases.map((entry) => [entry.caseId, entry.classId]));
};

describe('the Phase 4 engines', () => {
  test('N13 sets its definition, classifies each case by hand, and checks a colleague', async () => {
    const {session, outcome} = await run('N13', {classify: 'expansion'});
    assert.equal(outcome, 'done', 'N13 ends done');
    clean(session);
    // Round 2: the definition states the situations its cases must cover, from the policy.
    const set = session.ops.find((op) => op.op === 'definition.set');
    assert.ok(set && set.op === 'definition.set');
    assert.deepEqual((set.covers ?? []).map((situation) => situation.name), ['a parent', 'a plant', 'a mid-month transfer']);
    // Every class the definition states has a case with the class worked out by hand.
    const truth = truthCases('N13');
    for (const [caseId, classId] of classifiedCases(session)) assert.equal(classId, truth.get(caseId), 'case ' + caseId + ' is classified as worked by hand');
    const taught = session.ops.find((op) => op.op === 'teaching.checked');
    assert.ok(taught && taught.op === 'teaching.checked');
    assert.equal(taught.cases[0]?.classId, 'expansion');
  });

  test('A08 sets the check, replays it, and adjusts it so it fires on the outage only', async () => {
    const {session, outcome} = await run('A08');
    assert.equal(outcome, 'done', 'A08 ends done');
    clean(session);
    // Round 2: each check states its series from the policy and every observation its instant.
    for (const op of session.ops) if (op.op === 'check.set') assert.deepEqual(op.series, {kind: 'times', every: {count: 1, unit: 'hour'}});
    for (const op of session.ops) if (op.op === 'check.replayed') for (const observation of op.observations) assert.equal(observation.at, observation.key);
    const replays = session.ops.filter((op) => op.op === 'check.replayed');
    assert.equal(replays.length, 2, 'the check is replayed twice: as it is, then adjusted');
    const last = replays.at(-1)!;
    assert.ok(last.op === 'check.replayed');
    assert.deepEqual(last.observations.map((observation) => observation.fired), [...A08_ADJUSTED_FIRED], 'the adjusted check fires on the outage hours only');
    const checks = session.ops.filter((op) => op.op === 'check.set');
    assert.equal(checks.length, 2, 'the adjusted check is the same id set again');
    assert.equal(new Set(checks.map((op) => (op.op === 'check.set' ? op.checkId : ''))).size, 1);
  });

  test('A01 replays the feed every hour and fires on the outage hours only', async () => {
    const {session, outcome} = await run('A01');
    assert.equal(outcome, 'done', 'A01 ends done');
    clean(session);
    const replays = session.ops.filter((op) => op.op === 'check.replayed');
    assert.equal(replays.length, 1, 'A01 replays the check once');
    const replay = replays[0]!;
    assert.ok(replay.op === 'check.replayed');
    // Round 2: every observation states the instant it was read at.
    for (const observation of replay.observations) assert.equal(observation.at, observation.key);
    // Every hour of the span is replayed, nights included, and each one's truth and firing are the
    // values worked by hand from the incident and the calendar.
    assert.equal(replay.observations.length, A01_FIRED.length);
    assert.deepEqual(replay.observations.map((observation) => observation.fired), [...A01_FIRED], 'the check fires on the outage hours inside business hours');
    assert.deepEqual(replay.observations.map((observation) => observation.truth), [...A01_TRUTH], 'the holiday is variation, the outage a failure, and the resumed day normal');
    // c1's interruption is filled by code from the records: fresh records arrived and resumed.
    const fields = recordedFields(session, 'the interruption');
    assert.match(fields.get('fresh records or a named owner') ?? '', /Fresh records arrived: the feed resumed at 2026-10-29T12:00:00-04:00/);
    assert.match(fields.get('the load times, counts and timestamps or the communicated workaround') ?? '', /2026-10-28T20:00:00-04:00 loaded 0 rows/);
  });

  test('T03 states the field meaning, classifies both sides of the boundary, and reads the field metadata', async () => {
    const {session, outcome} = await run('T03');
    assert.equal(outcome, 'done', 'T03 ends done');
    clean(session);
    const truth = truthCases('T03');
    for (const [caseId, classId] of classifiedCases(session)) assert.equal(classId, truth.get(caseId), 'case ' + caseId + ' is classified as worked by hand');
    // The boundary case (created exactly on the effective date) counts; the case with an empty
    // domain is excluded.
    const classes = classifiedCases(session);
    assert.equal([...classes.values()].filter((classId) => classId === 'counts').length, 2, 'exactly two cases count');
    assert.equal([...classes.values()].filter((classId) => classId === 'excluded').length, 3, 'three cases are excluded');
    // c2's fields come from the field's own metadata records.
    const fields = recordedFields(session, 'the field definition');
    assert.match(fields.get('owner') ?? '', /Halima Okoro owns the meaning of account\.domain; it is written by Domain-from-website flow, Clearbit enrichment/);
    assert.match(fields.get('where a change will propagate') ?? '', /propagates to 2 consumers: report Territory coverage by domain, dbt dim_account_domain/);
    // c4 hands the definition, its cases and the consumers a change reaches, to the business
    // owner and Finance (R-F4).
    const handoffs = session.ops.filter((op) => op.op === 'handoff.prepared') as unknown as {regionId: string; recipients: string[]}[];
    assert.deepEqual(handoffs.map((handoff) => handoff.regionId), ['T03.s1-definition', 'T03.s1-cases', 'T03.s1-consumers']);
    const consumers = session.ops.find((op) => op.op === 'rows.resolved' && op.regionId === 'T03.s1-consumers');
    assert.ok(consumers && consumers.op === 'rows.resolved');
    assert.deepEqual(consumers.rows.map((row) => row.cells[0]), ['Territory coverage by domain', 'dim_account_domain']);
    assert.ok(consumers.rows.every((row) => row.receipts?.some((receipt) => receipt.recordId)), 'each consumer row cites its record');
  });

  test('N03 states the ruling, classifies the cases on either side of its effective date, and hands it to managers', async () => {
    const {session, outcome} = await run('N03');
    assert.equal(outcome, 'done', 'N03 ends done');
    clean(session);
    const truth = truthCases('N03');
    for (const [caseId, classId] of classifiedCases(session)) assert.equal(classId, truth.get(caseId), 'case ' + caseId + ' is classified as worked by hand');
    // The already-credited case keeps the old credit; the boundary case takes the corrected one.
    const classes = classifiedCases(session);
    assert.equal([...classes.values()].filter((classId) => classId === 'kept-old-credit').length, 1, 'one already-credited case keeps the old credit');
    assert.equal([...classes.values()].filter((classId) => classId === 'corrected-credit').length, 2, 'two customers take the corrected credit');
    const handoffs = session.ops.filter((op) => op.op === 'handoff.prepared') as unknown as {regionId: string; recipients: string[]}[];
    assert.deepEqual(handoffs.map((handoff) => handoff.regionId), ['N03.s1-definition', 'N03.s1-cases', 'N03.s1-table']);
    // R-F1: the managers' table carries the ruling's terms, each row copied from the record and
    // each receipt citing the record and the field.
    const table = session.ops.find((op) => op.op === 'rows.resolved' && op.regionId === 'N03.s1-table');
    assert.ok(table && table.op === 'rows.resolved');
    const term = (name: string) => table.rows.find((row) => row.cells[0] === name);
    assert.equal(term('Who decided')?.cells[1], 'Ines Duarte');
    assert.equal(term('Effective from')?.cells[1], '2026-07-01');
    assert.equal(term('How already-paid cases are treated')?.cells[1], 'An account created before 2026-07-01 that was already credited keeps the credit it received; no adjustment is raised.');
    assert.ok(term('Who decided')?.receipts?.some((receipt) => receipt.field === 'decidedByUserId'), 'the decider row cites the ruling field');
    assert.ok(term('Who decided')?.receipts?.some((receipt) => receipt.sourceId === 'users'), 'the decider row cites the user record');
  });
});
