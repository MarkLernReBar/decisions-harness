// The runtime's settle path for Phase 4 criteria (ADR 0013; R-F20, R-F6). A criterion a define,
// monitor or communicate stage settles is written only as the checker reads it: the runtime
// proposes a verdict from its own records, `corroborate` reads the stream with that check
// appended, and the runtime writes met:true only when the checker agrees, otherwise met:false
// with the checker's reason. These tests run `settleStage` on crafted streams and hold the
// verdict and the note to `corroborate` on the same records.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {corroborate} from '../src/contracts/boundary.ts';
import {libraryProgram} from '../src/contracts/library.ts';
import {StageConfigs, type StageConfig} from '../src/contracts/stage-config.ts';
import type {CoreOp} from '../src/contracts/stream.ts';
import type {Op as AnyOp} from '../src/contracts/bridge.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {JobSession, type RuntimeDeps} from '../server/runtime.ts';
import type {DecisionModel} from '../server/decisions.ts';
import {settleStage} from '../server/criteria.ts';
import {a08Ids, a08Stream, e06Ids, e06Stream, n13Ids, n13Stream} from './fixtures/define-monitor-communicate-stream.ts';
import {library, producers} from './fixtures/sample-stream.ts';

const {code, operator} = producers;
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const options = {library, stageConfigs};

const stubModel: DecisionModel = {
  async probability() { return {probability: 0.5, model: 'stub'}; },
  async rank(_query, candidates) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); },
};

const seeded = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const deps: RuntimeDeps = {
  tenant: createTenantSource(seeded), tenantId: PHASE1_TENANT, library, configs: stageConfigs, model: stubModel,
  stream: async function* () { yield ''; }, now: () => 0,
};

const sessionOf = (ops: readonly CoreOp[]): JobSession => {
  const session = new JobSession('job-test', 'cap-test', deps);
  session.ops.push(...(ops as readonly AnyOp[]));
  return session;
};

// Settle one criterion through the runtime's own path: the stage that checks it, its configured
// monitor/define/communicate policy and the job's criteria.
async function settle(session: JobSession, jobId: string, stageId: string, criterionId: string): Promise<{met: boolean; note: string}> {
  const program = libraryProgram(library.find((entry) => entry.jobId === jobId)!);
  const stage = program.stages.find((entry) => entry.stageId === stageId)!;
  const local = stageId.slice(stageId.indexOf('.') + 1);
  const config: StageConfig = stageConfigs[jobId]![local]!;
  const state = {criteria: program.criteria, results: new Map<string, boolean>(), session};
  // Settle only the criterion under test: the stage's other criteria would ask the operator.
  await settleStage(session, {stageId: stage.stageId, checks: [criterionId], shape: stage.shape}, config, state);
  const checked = session.ops.filter((op) => op.op === 'criterion.checked' && op.criterionId === criterionId).at(-1);
  assert.ok(checked && checked.op === 'criterion.checked', 'the settle path checked ' + criterionId);
  return {met: checked.met, note: checked.note ?? ''};
}

const spliceAfter = (ops: readonly CoreOp[], predicate: (op: CoreOp) => boolean, ...insert: CoreOp[]): CoreOp[] => {
  const index = ops.findIndex(predicate);
  assert.ok(index >= 0, 'the stream has the operation the test splices after');
  const copy = [...ops];
  copy.splice(index + 1, 0, ...insert);
  return copy;
};

// What the checker says of the criterion when the runtime has proposed it met: the reason the
// records disagree, or null.
const checkerReads = (ops: readonly CoreOp[], criterionId: string): string | null =>
  corroborate(ops, criterionId, options);

test('R-F20: a definition set again after its cases were classified settles unmet with the checker\'s reason', async () => {
  const base = n13Stream();
  const definition = base.find((op) => op.op === 'definition.set')!;
  const ops = spliceAfter(base, (op) => op.op === 'cases.classified', definition);
  const session = sessionOf(ops);
  const settled = await settle(session, 'N13', 'N13.s1', n13Ids.criteria.classified);
  const reason = checkerReads([...ops, {op: 'criterion.checked', criterionId: n13Ids.criteria.classified, met: true, evidence: [], note: '', by: code}], n13Ids.criteria.classified);
  assert.equal(reason, 'definition booking-type was set again after its cases were classified');
  assert.equal(settled.met, false, 'the runtime does not report the criterion met');
  assert.equal(settled.note, reason);
});

test('R-F20: a draft written again after its claims were checked settles unmet with the checker\'s reason', async () => {
  const base = e06Stream();
  const written = base.find((op) => op.op === 'draft.written' && op.draftId === e06Ids.drafts.a)!;
  const ops = spliceAfter(base, (op) => op.op === 'claims.checked' && op.draftId === e06Ids.drafts.a, written);
  const session = sessionOf(ops);
  const settled = await settle(session, 'E06', 'E06.s2', e06Ids.criteria.claims);
  const reason = checkerReads([...ops, {op: 'criterion.checked', criterionId: e06Ids.criteria.claims, met: true, evidence: [], note: '', by: code}], e06Ids.criteria.claims);
  assert.equal(reason, 'no decision checked the claims of draft version-a as last written');
  assert.equal(settled.met, false);
  assert.equal(settled.note, reason);
});

test('R-F20: a gate asked in a communicate stage settles nothing-sent unmet with the checker\'s reason', async () => {
  const digest = 'sha256:' + 'd'.repeat(64);
  const gate: CoreOp[] = [
    {
      op: 'gate.requested', gateId: 'gate-probe', stageId: e06Ids.stages.draft,
      action: {actionId: 'gate-probe-action', kind: 'record.write', destination: 'CRM', summary: 'Save version A as a note', digest},
      preview: {writes: [{recordId: 'note-1', object: 'note', field: 'body', before: null, after: 'Version A.'}]},
      replay: {agrees: true, replayed: 1, differences: []},
      wayBack: 'Remove the note.', by: code,
    },
    {op: 'gate.answered', gateId: 'gate-probe', answer: 'declined', digest, by: operator},
  ];
  const base = e06Stream();
  const ops = spliceAfter(base, (op) => op.op === 'draft.written' && op.draftId === e06Ids.drafts.a, ...gate);
  const session = sessionOf(ops);
  const settled = await settle(session, 'E06', 'E06.s2', e06Ids.criteria.sent);
  const reason = checkerReads([...ops, {op: 'criterion.checked', criterionId: e06Ids.criteria.sent, met: true, evidence: [], note: '', by: code}], e06Ids.criteria.sent);
  assert.equal(reason, 'stage E06.s1 asked at gate gate-probe to record.write');
  assert.equal(settled.met, false);
  assert.equal(settled.note, reason);
});

test('R-F20: a monitor with two checks, the earlier missing the failure, settles unmet on the earlier check', async () => {
  // The current check becomes a distinct, older check that misses: persistence 5 never fires.
  let currentSet = true;
  let currentReplay = true;
  const ops = a08Stream().map((op) => {
    if (op.op === 'check.set' && currentSet) { currentSet = false; return {...op, checkId: 'lead-feed-old', persistence: 5}; }
    if (op.op === 'check.replayed' && currentReplay) { currentReplay = false; return {...op, checkId: 'lead-feed-old', observations: op.observations.map((observation) => ({...observation, fired: false}))}; }
    return op;
  });
  const session = sessionOf(ops);
  const settled = await settle(session, 'A08', 'A08.s2', a08Ids.criteria.fires);
  const reason = checkerReads([...ops, {op: 'criterion.checked', criterionId: a08Ids.criteria.fires, met: true, evidence: [], note: '', by: code}], a08Ids.criteria.fires);
  assert.ok(reason && /stays quiet through the failure/.test(reason), 'the checker flags the earlier check: ' + reason);
  assert.equal(settled.met, false);
  assert.equal(settled.note, reason);
});

test('R-F20: a criterion whose records agree settles met', async () => {
  const session = sessionOf(n13Stream());
  const settled = await settle(session, 'N13', 'N13.s1', n13Ids.criteria.classified);
  assert.equal(settled.met, true);
  assert.equal(settled.note, 'Every class and covered situation of every definition has a case, each on a record of its own.');
});

test('R-F6: a configured hand-off part whose region holds nothing settles unmet, and writes no hand-off', async () => {
  // E06.s2 hands the s1 draft region over; without a draft.written, the region holds nothing, and
  // the boundary refuses a hand-off of an empty region.
  const base = e06Stream();
  const ops = base.filter((op) => op.op !== 'draft.written' && op.op !== 'handoff.prepared');
  const session = sessionOf(ops);
  const settled = await settle(session, 'E06', 'E06.s2', e06Ids.criteria.handoff);
  assert.equal(settled.met, false);
  assert.equal(session.ops.some((op) => op.op === 'handoff.prepared'), false, 'no hand-off of an empty region was written');
});

const recordedOps = (name: string): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/phase3/' + name, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as CoreOp);

test('item 4: a scenario region that holds content is handed over; an empty one is not', async () => {
  // M14.s1 hands over two scenario regions the plan stage filled. With the scenario set, the
  // checker accepts each part and the runtime writes it; without it, the regions hold nothing and
  // the runtime leaves the criterion unmet rather than restate the boundary rule itself.
  const base = recordedOps('M14.ndjson').filter((op) => op.op !== 'job.ended');
  const before = base.filter((op) => op.op === 'handoff.prepared' && op.stageId === 'M14.s1').length;
  const withContent = sessionOf(base);
  const settled = await settle(withContent, 'M14', 'M14.s1', 'M14.c1');
  assert.equal(settled.met, true);
  assert.equal(withContent.ops.filter((op) => op.op === 'handoff.prepared' && op.stageId === 'M14.s1').length, before + 2, 'both scenario regions were handed over');
  const stripped = base.filter((op) => op.op !== 'scenario.set' && !(op.op === 'handoff.prepared' && op.stageId === 'M14.s1') && !(op.op === 'criterion.checked' && op.criterionId === 'M14.c1'));
  const empty = sessionOf(stripped);
  const emptySettled = await settle(empty, 'M14', 'M14.s1', 'M14.c1');
  assert.equal(emptySettled.met, false);
  assert.equal(empty.ops.some((op) => op.op === 'handoff.prepared'), false, 'no hand-off of an empty scenario region was written');
});

test('item 3: nothing-sent ignores a record-write gate in another shape, as the checker does', async () => {
  // A record-write gate in N13.s1 (define) must not fail N13's communicate nothing-sent criterion:
  // the boundary scopes `asked` to a stage of the criterion's shape.
  const digest = 'sha256:' + 'e'.repeat(64);
  const gate: CoreOp[] = [
    {
      op: 'gate.requested', gateId: 'gate-define', stageId: n13Ids.stages.define,
      action: {actionId: 'gate-define-action', kind: 'record.write', destination: 'CRM', summary: 'Save the definition as a note', digest},
      preview: {writes: [{recordId: 'note-1', object: 'note', field: 'body', before: null, after: 'x'}]},
      replay: {agrees: true, replayed: 1, differences: []},
      wayBack: 'Remove the note.', by: code,
    },
    {op: 'gate.answered', gateId: 'gate-define', answer: 'declined', digest, by: operator},
  ];
  const base = n13Stream();
  const ops = spliceAfter(base, (op) => op.op === 'stage.started' && op.stageId === n13Ids.stages.define, ...gate);
  const session = sessionOf(ops);
  const settled = await settle(session, 'N13', 'N13.s2', n13Ids.criteria.sent);
  const reason = checkerReads([...ops, {op: 'criterion.checked', criterionId: n13Ids.criteria.sent, met: true, evidence: [], note: '', by: code}], n13Ids.criteria.sent);
  assert.equal(reason, null, 'the checker accepts the record-write gate in a define stage');
  assert.equal(settled.met, true, 'the runtime mirrors the checker\'s scope');
});
