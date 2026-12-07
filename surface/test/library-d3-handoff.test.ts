// Review findings M4 (T07: a person and next action for every consequential row, the recurrence
// cited from the material) and M5 (M11: the buyer's hand-off carries the decided next contact,
// not the internal timeline). Each test runs the job through runJob on the tenant, so it fails on
// the code that recorded one person for the unowned row and handed the buyer the timeline.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import type {Op} from '../src/contracts/bridge.ts';
import type {Receipt} from '../src/contracts/stream.ts';
import {buildTenant} from '../server/tenant/world.ts';
import type {Tenant} from '../server/tenant/model.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import {RERANKER_MODEL, type DecisionModel} from '../server/decisions.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const model: DecisionModel = {probability: async () => ({probability: 0.99, model: RERANKER_MODEL}), rank: async () => []};

interface Run {
  session: JobSession;
  ops: readonly Op[];
  outcome: string;
  reason: string | undefined;
  asked: {requestId: string; kind: string; criterionId: string; prompt: string; fields: readonly string[]}[];
}

// Run one library job on a tenant the test may have changed. `answer` plays the operator for the
// requests the job makes: an attestation is met, a request for values gets what `values` returns.
async function run(jobId: string, options: {tenant?: Tenant; material?: {id: string; title: string; text: string}[]; values?: (prompt: string, fields: readonly string[]) => string; note?: (prompt: string) => string; decline?: (criterionId: string) => boolean} = {}): Promise<Run> {
  const world = options.tenant ?? buildTenant(PHASE1_SEED, PHASE1_TENANT);
  const source = createTenantSource(world);
  const scenario = world.scenarios.find((entry) => entry.jobId === jobId)!;
  const job = library.find((entry) => entry.jobId === jobId)!;
  const session = new JobSession('job-' + jobId.toLowerCase() + '-d3t', 'cap-d3t', {
    tenant: source, tenantId: PHASE1_TENANT, library, configs, model, stream: async function* () {}, now: () => 0,
  });
  const asked: Run['asked'] = [];
  session.onOp((op) => {
    if (op.op !== 'input.requested') return;
    asked.push({requestId: op.requestId, kind: op.kind, criterionId: op.criterionId, prompt: op.prompt, fields: op.fields ?? []});
    queueMicrotask(() => {
      if (op.kind === 'attest') session.answer({kind: 'attest', requestId: op.requestId, met: !(options.decline?.(op.criterionId) ?? false), note: options.note ? options.note(op.prompt) : 'Answered in the test.'} as never);
      else if (op.kind === 'fields') session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: options.values ? options.values(op.prompt, op.fields ?? []) : 'Given in the test.'}))});
    });
  });
  const material = options.material ?? scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}));
  const result = await runJob(session, {request: scenario.request, material, libraryJob: jobId}, {job, match: null, nearest: [], refused: false});
  return {session, ops: session.ops, outcome: result.outcome, reason: result.reason, asked};
}

const recordedRows = (ops: readonly Op[], subject: string) => ops.flatMap((op) => (op.op === 'fields.recorded' && op.subject === subject ? [op] : []));
const valueOf = (op: Op, field: string) => (op.op === 'fields.recorded' ? op.values.find((entry) => entry.field === field) : undefined);
const cites = (receipts: readonly Receipt[] | undefined, recordId: string | undefined) => recordId !== undefined && (receipts ?? []).some((receipt) => receipt.recordId === recordId);
const SUBJECT = 'each recurring or consequential exception';

const userNamed = (world: Tenant, name: string, active?: boolean) => world.users.find((user) => user.name === name && (active === undefined || user.active === active))!;
const ruleNamed = (world: Tenant, name: string) => world.routingRules.find((rule) => rule.name === name)!;

describe('M4: T07 records a person and next action for every consequential row', () => {
  test('the two reassign rows each name a person and a next action, with their receipts', async () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const {ops, outcome} = await run('T07', {tenant: world});
    assert.equal(outcome, 'done');
    const rows = recordedRows(ops, SUBJECT);
    const forRow = (name: string) => rows.find((op) => valueOf(op, 'person')?.value.startsWith(name));
    const grayling = forRow('Grayling Precision');
    const thornbury = forRow('Thornbury Castings');
    assert.ok(grayling, 'Grayling Precision (reassign) has a person');
    assert.ok(thornbury, 'Thornbury Castings (reassign) has a person');
    const northAmerica = ruleNamed(world, 'New North America accounts');
    const amara = userNamed(world, 'Amara Osei');
    assert.match(valueOf(grayling!, 'person')!.value, /Amara Osei/);
    assert.match(valueOf(thornbury!, 'person')!.value, /Amara Osei/);
    for (const [op, owner] of [[grayling!, userNamed(world, 'Tobias Hagen', false)], [thornbury!, userNamed(world, 'Elena Novak')]] as const) {
      const person = valueOf(op, 'person')!;
      const action = valueOf(op, 'next action')!;
      assert.ok(cites(person.receipts, northAmerica.id), 'the person cites the rule that names them');
      assert.ok(cites(person.receipts, amara.id), 'the person cites their user record');
      assert.ok(cites(action.receipts, owner.id), 'the action cites the row\'s deciding record (the owner)');
      assert.match(action.value, /Reassign/);
      assert.equal(op.op === 'fields.recorded' && op.by.kind, 'code');
    }
    assert.ok(forRow('Cedarline Works'), 'the unowned row still has its person');
  });

  test('the recurrence is the material\'s own line, cited, and only the configured disposition recurs', async () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const {ops} = await run('T07', {tenant: world});
    const rows = recordedRows(ops, SUBJECT);
    const action = (name: string) => valueOf(rows.find((op) => valueOf(op, 'person')?.value.startsWith(name))!, 'next action')!;
    const cedar = action('Cedarline Works');
    assert.ok(cedar.receipts.some((receipt) => receipt.sourceId === 'T07-material-note' && /come back every morning/.test(receipt.excerpt ?? '')), 'the unowned row cites the material line that says it recurs');
    assert.match(cedar.value, /come back every morning/);
    for (const name of ['Grayling Precision', 'Thornbury Castings']) {
      assert.ok(!action(name).receipts.some((receipt) => receipt.sourceId === 'T07-material-note'), name + ' does not claim a recurrence the material does not state for it');
    }
  });

  test('a material that does not state the recurrence is not credited with one', async () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const material = world.scenarios.find((entry) => entry.jobId === 'T07')!.material.map((item) => ({id: item.id, title: item.title, text: item.id === 'T07-material-note' ? 'The 06:00 standing check flagged five items.' : item.text}));
    const {ops, outcome} = await run('T07', {tenant: world, material});
    assert.equal(outcome, 'done', 'the job still ends done');
    const cedar = recordedRows(ops, SUBJECT).find((op) => valueOf(op, 'person')?.value.startsWith('Cedarline Works'))!;
    const action = valueOf(cedar, 'next action')!;
    assert.doesNotMatch(action.value, /every morning|recurs/i);
    assert.ok(!action.receipts.some((receipt) => receipt.sourceId === 'T07-material-note'));
    const checked = ops.find((op) => op.op === 'criterion.checked' && op.criterionId === 'T07.c2');
    assert.ok(checked && checked.op === 'criterion.checked' && /recurrence/i.test(checked.note ?? ''), 'c2 says the material states no recurrence');
  });

  test('c2 states which rows it covers and which it does not', async () => {
    const {ops} = await run('T07');
    const checked = ops.find((op) => op.op === 'criterion.checked' && op.criterionId === 'T07.c2');
    assert.ok(checked && checked.op === 'criterion.checked');
    const note = checked.note ?? '';
    for (const name of ['Cedarline Works', 'Grayling Precision', 'Thornbury Castings']) assert.match(note, new RegExp(name), 'covers ' + name);
    assert.match(note, /Whitlock Bearings/, 'names the row it leaves out');
    assert.match(note, /Barrowfield Castings/);
  });

  test('a row whose records name no person asks the operator for that row, with stated options', async () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    // The only rule that assigns a north-america account is switched off: nothing names who now
    // owns Grayling Precision or Thornbury Castings.
    ruleNamed(world, 'New North America accounts').active = false;
    const {ops, asked, outcome} = await run('T07', {tenant: world, values: (prompt) => (prompt.includes('Grayling Precision') ? 'Amara Osei' : 'Hassan Petrov')});
    assert.equal(outcome, 'done');
    const requests = asked.filter((entry) => entry.kind === 'fields');
    assert.equal(requests.length, 2, 'one request for each row the records leave open');
    assert.ok(requests.some((entry) => /Grayling Precision/.test(entry.prompt)) && requests.some((entry) => /Thornbury Castings/.test(entry.prompt)), 'each request names its row');
    // The options are the people each row's own records name: its owner and that owner's manager.
    assert.match(requests.find((entry) => /Grayling Precision/.test(entry.prompt))!.prompt, /Tobias Hagen.*Amara Osei \(user-\d+; manager of Tobias Hagen\)/);
    assert.match(requests.find((entry) => /Thornbury Castings/.test(entry.prompt))!.prompt, /Elena Novak.*Hassan Petrov \(user-\d+; manager of Elena Novak\)/);
    assert.ok(requests.every((entry) => entry.fields.length === 1 && entry.fields[0] === 'person'));
    const rows = recordedRows(ops, SUBJECT);
    const byCode = rows.filter((op) => op.op === 'fields.recorded' && op.by.kind === 'code');
    assert.ok(!byCode.some((op) => /Grayling Precision|Thornbury Castings/.test(valueOf(op, 'person')?.value ?? '')), 'code records no person for a row its records do not settle');
    assert.ok(rows.some((op) => op.op === 'fields.recorded' && op.by.kind === 'operator'), 'the operator\'s answers are recorded as theirs');
    assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
  });

  test('with no qualifying row the fields do not ask the operator and cite the screen', async () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const material = [{id: 'T07-material-queue', title: 'operations-exception-queue.csv', text: 'account,domain\nBarrowfield Castings,barrowfieldcastings.example\n'}];
    const {ops, asked, outcome} = await run('T07', {tenant: world, material});
    assert.equal(outcome, 'done');
    assert.deepEqual(asked.filter((entry) => entry.kind === 'fields'), [], 'nobody is asked for a person when there is no exception');
    const rows = recordedRows(ops, SUBJECT);
    assert.equal(rows.length, 1);
    const person = valueOf(rows[0]!, 'person')!;
    assert.match(person.value, /No recurring or consequential exception/);
    assert.ok(person.receipts.length > 0 && person.receipts.some((receipt) => receipt.sourceId === 'T07-material-queue'), 'it cites the screen\'s row');
    assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
  });

  test('the stream is clean and decision-led', async () => {
    const {ops} = await run('T07');
    assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
    assert.equal(classifyRun(ops, {library, stageConfigs: configs}).run, 'decision-led');
  });
});

const contactedOf = (world: Tenant) => world.activities.find((activity) => activity.type === 'email' && /integration proposal/.test(activity.detail))!;

describe('M5: M11\'s buyer hand-off carries the decided next contact, not the timeline', () => {
  test('the buyer\'s hand-off names the next contact and cites the records, not the timeline', async () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const {ops, outcome} = await run('M11', {tenant: world});
    assert.equal(outcome, 'done');
    const buyer = ops.find((op) => op.op === 'handoff.prepared' && op.recipients.includes('the buyer'));
    assert.ok(buyer && buyer.op === 'handoff.prepared');
    assert.notEqual(buyer.regionId, 'M11.s1-timeline', 'the buyer is not handed the internal timeline');
    const opened = ops.find((op) => op.op === 'region.opened' && op.region.regionId === buyer.regionId);
    assert.ok(opened && opened.op === 'region.opened' && opened.stageId === 'M11.s2', 'the decision has its own region on stage s2');
    const rows = ops.filter((op) => op.op === 'rows.resolved' && op.regionId === buyer.regionId).flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    assert.equal(rows.length, 1, 'one decided next contact');
    const text = rows[0]!.cells.join(' | ');
    assert.match(text, /Elena Novak/, 'the rep with the recorded contact');
    const contacted = contactedOf(world);
    assert.ok(cites(rows[0]!.receipts, contacted.id), 'the row cites the recorded contact by its event id');
    assert.ok(cites(rows[0]!.receipts, userNamed(world, 'Elena Novak').id), 'and the user record');
    assert.doesNotMatch(text, /regist|sourc|partner|Dev in Partnerships/i, 'nothing of the sourcing dispute reaches the buyer: ' + text);
    // The sourcing question stays with Partnerships and the regional manager, on the timeline.
    const partnerships = ops.find((op) => op.op === 'handoff.prepared' && op.recipients.includes('Dev in Partnerships'));
    assert.ok(partnerships && partnerships.op === 'handoff.prepared' && partnerships.regionId === 'M11.s1-timeline');
    assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
    assert.equal(classifyRun(ops, {library, stageConfigs: configs}).run, 'decision-led');
  });

  const withSecondContact = () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const first = contactedOf(world);
    const rafael = userNamed(world, 'Rafael Duarte');
    world.activities.push({...first, id: 'act-d3t-second-contact', whoUserId: rafael.id, when: first.when.replace(/T\d\d/, 'T16'), detail: 'Rafael sent Cobbleworth Instruments the pricing sheet.'});
    return {world, first, rafael, elena: userNamed(world, 'Elena Novak')};
  };
  // Candidates come in the order of their first recorded contact (Rafael's is the earlier hour).
  // The operator's answers to the next-contact request, in order; the last one repeats.
  const answers = (...given: string[]) => {
    let at = 0;
    return (prompt: string, fields: readonly string[]) => (fields.includes('Next contact') ? given[Math.min(at++, given.length - 1)]! : 'Given in the test.');
  };
  const buyerRows = (ops: readonly Op[]) => {
    const buyer = ops.find((op) => op.op === 'handoff.prepared' && op.recipients.includes('the buyer'));
    assert.ok(buyer && buyer.op === 'handoff.prepared');
    return ops.filter((op) => op.op === 'rows.resolved' && op.regionId === buyer.regionId).flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
  };
  const contactRequests = (asked: Run['asked']) => asked.filter((entry) => entry.kind === 'fields' && entry.fields.includes('Next contact'));

  test('when two people made a recorded contact the operator is asked for the contact as a field, with both candidates', async () => {
    const {world, first, rafael, elena} = withSecondContact();
    const {ops, asked, outcome} = await run('M11', {tenant: world, values: answers(rafael.name)});
    assert.equal(outcome, 'done', 'the job goes on with the operator\'s choice; it neither stops nor defaults');
    const [choice, ...more] = contactRequests(asked);
    assert.ok(choice, 'the contact is asked as a request for values: ' + JSON.stringify(asked));
    assert.deepEqual(more, []);
    assert.equal(choice.criterionId, 'M11.c3');
    for (const text of [elena.name, elena.id, rafael.name, rafael.id, first.id]) assert.ok(choice.prompt.includes(text), 'the prompt states ' + text + ': ' + choice.prompt);
    assert.match(buyerRows(ops)[0]!.cells.join(' | '), /Rafael Duarte/, 'the operator\'s choice is the contact');
    assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
  });

  test('the order is the answer, the region, the buyer\'s hand-off, then c4\'s attestation', async () => {
    const {world, rafael} = withSecondContact();
    const {ops} = await run('M11', {tenant: world, values: answers(rafael.name)});
    const at = (match: (op: Op) => boolean) => ops.findIndex(match);
    const answered = at((op) => op.op === 'fields.recorded' && op.subject === 'the buyer' && op.by.kind === 'operator');
    const region = at((op) => op.op === 'region.opened' && op.region.regionId === 'M11.s2-table');
    const handoff = at((op) => op.op === 'handoff.prepared' && op.recipients.includes('the buyer'));
    const attest = at((op) => op.op === 'input.requested' && op.criterionId === 'M11.c4');
    assert.ok(answered >= 0 && region > answered && handoff > region && attest > handoff, JSON.stringify({answered, region, handoff, attest}));
    assert.equal(at((op) => op.op === 'criterion.checked' && op.criterionId === 'M11.c4' && at((other) => other === op) < handoff), -1, 'no c4 check before the hand-off');
  });

  test('a negated sentence is not an answer; the exact name is', async () => {
    const {world, rafael} = withSecondContact();
    const {ops, asked, outcome} = await run('M11', {tenant: world, values: answers('Not Elena Novak. Rafael Duarte should take the buyer.', rafael.name)});
    assert.equal(outcome, 'done');
    const requests = contactRequests(asked);
    assert.equal(requests.length, 2, 'the sentence is asked again');
    assert.match(buyerRows(ops)[0]!.cells.join(' | '), /Rafael Duarte/);
    assert.ok(!ops.some((op) => op.op === 'rows.resolved' && JSON.stringify(op).includes('Not Elena')), 'the sentence is never a contact');
  });

  test('a re-ask says why the last answer was not taken', async () => {
    const {world, elena, rafael} = withSecondContact();
    const {asked} = await run('M11', {tenant: world, values: answers('Handled, thanks.', rafael.id)});
    const [, again] = contactRequests(asked);
    assert.ok(again, 'asked again');
    assert.ok(again.prompt.includes('"Handled, thanks." names none of: ' + rafael.name + ' (' + rafael.id + '), ' + elena.name + ' (' + elena.id + ')'), again.prompt);
    assert.notEqual(again.requestId, contactRequests(asked)[0]!.requestId, 'a new request id');
  });

  test('a user id is an answer too', async () => {
    const {world, rafael} = withSecondContact();
    const {ops, outcome} = await run('M11', {tenant: world, values: answers(rafael.id.toUpperCase())});
    assert.equal(outcome, 'done');
    assert.match(buyerRows(ops)[0]!.cells.join(' | '), /Rafael Duarte/);
  });

  test('with no active candidate only an active tenant user is taken, never free text', async () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const elena = userNamed(world, 'Elena Novak');
    elena.active = false;
    const rafael = userNamed(world, 'Rafael Duarte');
    const {ops, asked, outcome} = await run('M11', {tenant: world, values: answers('Handled, thanks.', 'Zed Nonexistent takes it', 'Elena Novak', rafael.name)});
    assert.equal(outcome, 'done');
    const requests = contactRequests(asked);
    assert.equal(requests.length, 4, 'free text, a sentence and a departed user are each asked again');
    assert.match(requests[0]!.prompt, /records name no active candidate/i);
    assert.match(requests[1]!.prompt, /"Handled, thanks\." is not the full name or id of exactly one active user/);
    const [row] = buyerRows(ops);
    assert.equal(row!.cells[0], 'Rafael Duarte');
    assert.ok(cites(row!.receipts, rafael.id), 'the row cites the user\'s record');
    assert.match(row!.reason ?? '', /records named no candidate/i);
    assert.match(row!.reason ?? '', /Rafael Duarte/);
    assert.ok(!ops.some((op) => op.op === 'rows.resolved' && /Handled|Zed/.test(JSON.stringify(op))), 'no free text becomes the contact');
    assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
  });

  test('declining c4 after the hand-off ends the job failed, with the reason', async () => {
    const {outcome, reason} = await run('M11', {decline: (criterionId) => criterionId === 'M11.c4'});
    assert.equal(outcome, 'failed');
    assert.match(reason ?? '', /M11\.c4/);
  });
});

describe('N4: a T07 person is a stated option or an active user, never any text', () => {
  const noNorthAmericaRule = () => {
    const world = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    ruleNamed(world, 'New North America accounts').active = false;
    return world;
  };
  test('"ok" is not recorded as a person; the row is asked again with the reason', async () => {
    const world = noNorthAmericaRule();
    const amara = userNamed(world, 'Amara Osei');
    const hassan = userNamed(world, 'Hassan Petrov');
    const sent = new Map<string, number>();
    const {ops, asked, outcome} = await run('T07', {tenant: world, values: (prompt) => {
      const row = prompt.includes('Grayling Precision') ? 'g' : 't';
      const n = (sent.get(row) ?? 0) + 1;
      sent.set(row, n);
      return n === 1 ? 'ok' : row === 'g' ? amara.name : hassan.id;
    }});
    assert.equal(outcome, 'done');
    const requests = asked.filter((entry) => entry.kind === 'fields');
    assert.equal(requests.length, 4, 'each row is asked twice');
    assert.ok(requests.filter((entry) => /"ok" is not a stated option or the full name or id of exactly one active user/.test(entry.prompt)).length === 2, requests.map((entry) => entry.prompt).join(' || '));
    assert.ok(requests.every((entry) => entry.prompt.includes('user-')), 'the options carry user ids');
    const last = ops.filter((op) => op.op === 'fields.recorded' && op.by.kind === 'code').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    for (const [name, user] of [['Grayling Precision', amara], ['Thornbury Castings', hassan]] as const) {
      const action = last.find((value) => value.field === 'next action' && value.value.startsWith(name))!;
      assert.ok(cites(action.receipts, user.id), name + ' cites the named user\'s record');
    }
    assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
  });
});
