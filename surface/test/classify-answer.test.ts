// The classify answer route (ADR 0013): the operator classifies a case for a teaching check.
// A request that was not asked, is not a classify request, is already answered, or names a
// class the definition does not have is refused, and each refusal writes nothing. An answer is
// the request's answer, not a value the job records: it never enters session.recorded.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JobLibrary, libraryProgram} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobInputError, JobSession, type RuntimeDeps} from '../server/runtime.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = createTenantSource(buildTenant('phase-1', 'tenant-a'));

const deps = (): RuntimeDeps => ({
  tenant,
  tenantId: 'tenant-a',
  library,
  configs,
  model: {async probability() { return {probability: 0.99, model: 'stub'}; }, async rank() { return []; }},
  stream: async function* () { yield 'prose'; },
  generate: async () => ({value: {}, tokens: 0}),
  now: () => Date.now(),
});

// A running N13 job, framed and programmed but stopped before the teaching check, so a classify
// request can be opened on a definition the job has set.
function session(): JobSession {
  const job = library.find((entry) => entry.jobId === 'N13')!;
  const program = libraryProgram(job);
  const made = new JobSession('job-n13-test', 'cap-test', deps());
  made.write({op: 'job.framed', frame: {jobId: 'job-n13-test', tenantId: 'tenant-a', trigger: 'request', request: 'Turn the signed definition into cases.', material: [], libraryJob: 'N13', doneWhen: program.criteria}, by: {kind: 'code'}});
  made.write({op: 'program.set', program: {programId: 'program-n13', source: 'library', libraryJob: 'N13', stages: program.stages}, reason: 'test', by: {kind: 'decision', model: 'stub'}});
  made.write({op: 'stage.started', stageId: 'N13.s2', status: 'Check a colleague on an unseen case', by: {kind: 'code'}});
  made.write({
    op: 'input.requested', requestId: 'ask-classify', stageId: 'N13.s2', criterionId: 'N13.c1', kind: 'classify', prompt: 'Which booking type is this deal?',
    definitionId: 'booking-type', case: {caseId: 'birch', label: 'Birch Mills Plant Ogden', facts: {accountLevel: 'plant', ownContract: false, parentContract: true, seatsAdded: 5, transferredMidMonth: false}, receipts: [{sourceId: 'tenant', recordId: 'opp-birch'}]},
    by: {kind: 'code'},
  });
  return made;
}

const open = (made: JobSession) => made.awaitClassify('ask-classify', {criterionId: 'N13.c1', classIds: new Set(['renewal', 'expansion', 'new-logo', 'controller-review']), caseId: 'birch'});

const refusal = async (made: JobSession, body: Parameters<JobSession['answer']>[0]): Promise<void> => {
  const before = made.ops.length;
  assert.throws(() => made.answer(body), (error: unknown) => error instanceof JobInputError && error.status === 422, 'refused with 422');
  assert.equal(made.ops.length, before, 'the refusal writes nothing');
};

describe('the classify answer', () => {
  test('records the one class for the case, and keeps it out of session.recorded', async () => {
    const made = session();
    const waiting = open(made);
    const written = made.answer({kind: 'classify', requestId: 'ask-classify', classId: 'expansion'});
    assert.equal(written.op, 'fields.recorded');
    await waiting;
    const recorded = made.ops.find((op) => op.op === 'fields.recorded');
    assert.ok(recorded && recorded.op === 'fields.recorded');
    assert.equal(recorded.subject, 'birch');
    assert.deepEqual(recorded.values, [{field: 'class', value: 'expansion', receipts: []}]);
    assert.equal(recorded.requestId, 'ask-classify');
    assert.equal(recorded.by.kind, 'operator');
    // The class is the request's answer, not a value the job records.
    assert.equal(made.recorded.some((entry) => entry.field === 'class'), false);
  });

  test('refuses a request that was not asked, writing nothing', async () => {
    const made = session();
    await refusal(made, {kind: 'classify', requestId: 'never-asked', classId: 'expansion'});
  });

  test('refuses a class the definition does not have, writing nothing', async () => {
    const made = session();
    void open(made);
    await refusal(made, {kind: 'classify', requestId: 'ask-classify', classId: 'not-a-class'});
  });

  test('refuses an answer to a request that is not a classify request, writing nothing', async () => {
    const made = session();
    // A fields request, not a classify one, under a different id.
    const waiting = made.awaitAnswer('ask-fields', {kind: 'fields', criterionId: 'N13.c1', fields: ['hypothesis']});
    void waiting;
    await refusal(made, {kind: 'classify', requestId: 'ask-fields', classId: 'expansion'});
  });

  test('refuses a second answer to the same request, writing nothing', async () => {
    const made = session();
    const waiting = open(made);
    made.answer({kind: 'classify', requestId: 'ask-classify', classId: 'expansion'});
    await waiting;
    await refusal(made, {kind: 'classify', requestId: 'ask-classify', classId: 'renewal'});
  });
});
