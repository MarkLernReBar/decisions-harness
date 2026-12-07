// The stage configuration: every Phase 1 stage has a typed config, the vocabulary a config is
// written in is the tenant's own, and the field rules name the criteria and fields the library
// states. Authored from the design partner's "Work and evidence" (docs/operator-surface-runtime.md).
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {ACTIVITY_TYPES, ASSET_KINDS, ASSET_STATES, WORK_ITEM_STATES, DISPOSITIONS, HandoffPart, isCandidateScreenPolicy, isComparisonPolicy, SCREEN_CHECK_KINDS, ScreenCheck, StageConfig, StageConfigs, SYSTEMS} from '../src/contracts/stage-config.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import * as tenantModel from '../server/tenant/model.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const JOBS = ['T02', 'T08', 'M01', 'E03', 'T01', 'A04', 'M04', 'M08'];
const CHANGE_JOBS = ['T05', 'A05', 'A15', 'A11', 'A09', 'T10', 'A10', 'E12', 'E07', 'A14', 'M12', 'T14', 'M10', 'A03', 'A02', 'M09', 'T16', 'E10'];  // the P4-D change jobs are appended as they land
const PHASE3_JOBS = ['T09', 'N02', 'N05', 'E08', 'N04', 'N10', 'M14'];
// Phase 4 jobs configured so far (the rest land after their engines).
const PHASE4_JOBS = ['N13', 'A08', 'A01', 'T03', 'N03', 'E06', 'T17', 'N09'];
// P4-D batch D3 appends six investigate and screen jobs.
const D3_JOBS = ['M03', 'T15', 'E11', 'M05', 'M11', 'T07'];
const CARRY_JOBS = ['T06'];
// Wave 2, batch W4: the four jobs whose stages end in a monitor or a communicate.
const W4_JOBS = ['N07', 'A07', 'E05', 'M06'];
// Wave 2, W3: the investigate-and-screen and screen-and-define jobs.
const W3_JOBS = ['E04', 'E15', 'N01', 'M02', 'N06'];
// Batch D2's measure and plan jobs.
const D2_JOBS = ['A12', 'N11', 'T12', 'E13', 'T04', 'T13', 'N12'];
const D4_JOBS = ['M13', 'A13', 'A06', 'M07', 'N08', 'T11', 'N15'];
// Wave 2, W2: six plan and measure receivers, appended as they land.
const W2_JOBS = ['E01', 'E14', 'E09', 'E02', 'E16', 'N14'];
const CONFIGURED_JOBS = [...JOBS, ...CHANGE_JOBS, ...PHASE3_JOBS, ...PHASE4_JOBS, ...D3_JOBS, ...D2_JOBS, ...D4_JOBS, ...CARRY_JOBS, ...W3_JOBS, ...W2_JOBS, ...W4_JOBS];

describe('the stage configuration', () => {
  test('the vocabulary a config is written in is the tenant\'s own', () => {
    assert.deepEqual([...SCREEN_CHECK_KINDS], [...tenantModel.SCREEN_CHECK_KINDS]);
    assert.deepEqual([...DISPOSITIONS], [...tenantModel.DISPOSITIONS]);
    assert.deepEqual([...SYSTEMS], [...tenantModel.SYSTEMS]);
    assert.deepEqual([...ACTIVITY_TYPES], [...tenantModel.ACTIVITY_TYPES]);
    assert.deepEqual([...ASSET_KINDS], [...tenantModel.ASSET_KINDS]);
    assert.deepEqual([...ASSET_STATES], [...tenantModel.ASSET_STATES]);
    assert.deepEqual([...WORK_ITEM_STATES], [...tenantModel.WORK_ITEM_STATES]);
  });

  test('every built stage has a config and no other job or stage does', () => {
    assert.deepEqual(Object.keys(configs).sort(), [...CONFIGURED_JOBS].sort());
    for (const jobId of CONFIGURED_JOBS) {
      const job = library.find((entry) => entry.jobId === jobId);
      assert.ok(job, 'the library has ' + jobId);
      const stages = job.stages.map((stage) => stage.stageId);
      assert.deepEqual(Object.keys(configs[jobId]!).sort(), [...stages].sort(), jobId + ' has a config for each stage');
      for (const stage of job.stages) {
        const config = configs[jobId]![stage.stageId]!;
        assert.equal(config.shape, stage.shape, jobId + '.' + stage.stageId + ' has the library\'s shape');
        if (stage.shape === 'screen') assert.equal(config.investigate, undefined);
        if (stage.shape === 'investigate') assert.equal(config.screen, undefined);
      }
    }
  });

  test('each job runs its screen once, on the stage the ledger belongs to, and its trace once', () => {
    for (const jobId of CONFIGURED_JOBS) {
      const job = library.find((entry) => entry.jobId === jobId)!;
      const screenStages = job.stages.filter((stage) => configs[jobId]![stage.stageId]!.screen);
      const traceStages = job.stages.filter((stage) => configs[jobId]![stage.stageId]!.investigate);
      // A policy runs on the first stage of its shape; a later stage of the same shape only
      // names the result. Wave 2, W1: a later screen stage may run only the comparison kind.
      if (screenStages[0]) assert.equal(screenStages[0].stageId, job.stages.find((stage) => stage.shape === 'screen')?.stageId);
      for (const stage of screenStages.slice(1)) {
        const policy = configs[jobId]![stage.stageId]!.screen!;
        assert.ok(isComparisonPolicy(policy), jobId + '.' + stage.stageId + ' runs a second screen policy that is not the comparison kind');
      }
      assert.ok(traceStages.length <= 1, jobId + ' runs at most one trace');
      if (traceStages[0]) assert.equal(traceStages[0].stageId, job.stages.find((stage) => stage.shape === 'investigate')?.stageId);
    }
  });

  test('a second screen policy that is not the comparison kind is refused', () => {
    // A job runs one screen; a later screen stage may run only the published-list comparison. Two
    // candidate screens are refused by the config schema.
    const two = StageConfigs.safeParse({T02: {...configs.T02, s2: {shape: 'screen', screen: configs.T02!.s1!.screen}}});
    assert.ok(!two.success, 'two candidate screen policies are refused');
    assert.match(two.error.issues[0]!.message, /a job runs one screen/);
  });

  test('the field rules name the fields-recorded criteria the library states', () => {
    for (const jobId of CONFIGURED_JOBS) {
      const job = library.find((entry) => entry.jobId === jobId)!;
      for (const [stageId, config] of Object.entries(configs[jobId]!)) {
        for (const rule of config.fields ?? []) {
          const criterion = job.criteria.find((entry) => entry.id === rule.criterion);
          assert.ok(criterion, jobId + '.' + stageId + ' fills ' + rule.criterion + ', which the library has');
          assert.equal(criterion.check.kind, 'fields-recorded');
          if (criterion.check.kind !== 'fields-recorded') continue;
          assert.equal(rule.subject, criterion.check.subject, rule.criterion + ' names the library\'s subject');
          assert.deepEqual(rule.fills.map((fill) => fill.field).sort(), [...criterion.check.fields].sort(), rule.criterion + ' fills exactly the library\'s fields');
        }
      }
      // Every fields-recorded criterion has a rule somewhere.
      for (const criterion of job.criteria) {
        if (criterion.check.kind !== 'fields-recorded') continue;
        const rules = Object.values(configs[jobId]!).flatMap((config) => config.fields ?? []).filter((rule) => rule.criterion === criterion.id);
        assert.equal(rules.length, 1, jobId + '.' + criterion.id + ' has exactly one field rule');
      }
    }
  });

  test('a screen policy declares every disposition it can give', () => {
    for (const jobId of CONFIGURED_JOBS) {
      for (const [stageId, config] of Object.entries(configs[jobId]!)) {
        if (!config.screen || !isCandidateScreenPolicy(config.screen)) continue;
        const {checks, fallback, cantCheck} = config.screen;
        assert.equal(cantCheck, "can't check", jobId + '.' + stageId + ' leaves an unresolved identity unchecked');
        assert.ok(fallback.length > 0);
        const kinds = checks.map((check) => check.kind);
        assert.equal(new Set(kinds).size, kinds.length, jobId + '.' + stageId + ' lists each check once');
      }
    }
  });
});

describe('what each stage hands over', () => {
  const sender = {criterion: 'c2', recipients: ['the sender'], from: 's1', region: 'ledger', outcomes: ['withhold', "can't check"]};

  test('a part hands over a ledger\'s rows by outcome, or another region whole', () => {
    assert.ok(HandoffPart.safeParse(sender).success);
    assert.ok(HandoffPart.safeParse({criterion: 'c3', recipients: ['both managers', 'the rep'], from: 's1', region: 'timeline'}).success);
    const {outcomes: _outcomes, ...whole} = sender;
    assert.ok(!HandoffPart.safeParse(whole).success, 'a ledger is not handed over whole');
    assert.ok(!HandoffPart.safeParse({...sender, region: 'timeline'}).success, 'only a ledger is selected by outcome');
    assert.ok(!HandoffPart.safeParse({...sender, outcomes: ['Withhold']}).success, 'outcomes are dispositions');
    assert.ok(!HandoffPart.safeParse({...sender, outcomes: ['withhold', 'withhold']}).success);
    assert.ok(!HandoffPart.safeParse({...sender, recipients: ['the sender', 'the sender']}).success);
    assert.ok(!HandoffPart.safeParse({...sender, from: 'T02.s1'}).success, 'a part names a stage by its local id');
  });

  // Review of round 6, P-b: a part naming a region its stage never opens could never be carried
  // out, and the declaration test passed.
  test('a part names a region its stage opens: a screen\'s ledger, an investigation\'s timeline', () => {
    const t02 = (handoffs: unknown[]) => StageConfigs.safeParse({T02: {s1: configs.T02!.s1, s2: {shape: 'screen', handoffs}}});
    assert.ok(t02([sender]).success);
    const timeline = t02([{criterion: 'c2', recipients: ['the sender'], from: 's1', region: 'timeline'}]);
    assert.ok(!timeline.success);
    assert.match(timeline.error.issues[0]!.message, /A timeline comes from a stage with an investigate trace; T02.s1 has none\./);
    const unscreened = t02([{...sender, from: 's2'}]);
    assert.ok(!unscreened.success);
    assert.match(unscreened.error.issues[0]!.message, /A ledger comes from a stage with a screen policy; T02.s2 has none\./);
    const absent = t02([{...sender, from: 's3'}]);
    assert.ok(!absent.success);
    assert.match(absent.error.issues[0]!.message, /T02.s3 has no configuration\./);
    assert.ok(!HandoffPart.safeParse({criterion: 'c3', recipients: ['Sales'], from: 's1', region: 'causes'}).success, 'a part hands over a ledger or a timeline');
  });

  // Phase 2 (ADR 0011): A05 prepares what will change for the owner: the write set its change
  // stage previews at the gate.
  // A change policy per kind, with only run-independent values. A run's rule, field or record
  // comes from its request, material, records or an earlier finding (review r2).
  const CHANGES: Record<string, unknown> = {
    'routing-rule': {
      kind: 'routing-rule', readback: 's2', wayBack: 'inverse-writes',
      controls: [{kind: 'sibling', shares: 'region', field: 'ownerUserId', why: 'Another book in the region must not move.'}, {kind: 'history', field: 'ownerUserId', why: 'A past exception keeps its book.'}],
      rule: {object: 'routing-rule', field: 'condition', table: {columns: {rule: 'rule', field: 'field', value: 'value'}}},
      moves: {object: 'account', field: 'ownerUserId'},
    },
    'dry-run-writes': {
      kind: 'dry-run-writes', readback: 's2', wayBack: 'inverse-writes',
      controls: [{kind: 'same-record', field: 'ownerUserId', why: 'The write leaves the owner as it is.'}],
      dryRun: {columns: {recordId: 'record id', object: 'object', field: 'field', before: 'before', after: 'after'}},
      dependents: 'field-consumers',
      secondWriter: {from: ['field-history', 'transformation']},
    },
    'identity-correction': {
      kind: 'identity-correction', readback: 's3', wayBack: 'inverse-writes',
      controls: [{kind: 'sibling', shares: 'parent', field: 'region', why: 'An unaffected sibling keeps its region.'}],
      event: {column: 'event id'},
      corrected: {object: 'product-event', attributionField: 'attributedAccountId', siteField: 'site', queueField: 'queue'},
    },
    'field-retirement': {
      kind: 'field-retirement', readback: 's3', wayBack: 'inverse-writes',
      controls: [{kind: 'already-intended', why: 'A consumer already on the intended field stays there.'}, {kind: 'field-flag', object: 'account', field: 'lifecycle', why: 'The intended field stays writable.'}],
      oldField: {kind: 'request'}, newFieldFrom: 'intended-field', consumers: ['report', 'dbt'],
    },
  };

  test('a write set comes from a stage that previews one, handed over whole', () => {
    const owner = {criterion: 'c1', recipients: ['the owner'], from: 's1', region: 'write-set'};
    // A05's policy sits on s1, the stage that requests the gate; s2 hands the write set over.
    assert.ok(StageConfigs.safeParse({A05: {s1: {shape: 'change', change: CHANGES['dry-run-writes']}, s2: {shape: 'change', handoffs: [owner]}}}).success);
    // A change-shaped stage with no change policy opens no write set (brief item 2).
    assert.ok(!StageConfigs.safeParse({A05: {s1: {shape: 'change'}, s2: {shape: 'change', handoffs: [owner]}}}).success);
    const screened = StageConfigs.safeParse({T02: {s1: configs.T02!.s1, s2: {shape: 'screen', handoffs: [{...owner, from: 's1'}]}}});
    assert.ok(!screened.success);
    assert.match(screened.error.issues[0]!.message, /a change policy; T02.s1 has none\./);
    assert.ok(!HandoffPart.safeParse({...owner, outcomes: ['send']}).success, 'a write set is handed over whole, not by outcome');
  });

  test('each change kind carries only run-independent values', () => {
    for (const [kind, change] of Object.entries(CHANGES)) {
      assert.ok(StageConfig.safeParse({shape: 'change', change}).success, kind + ' is a valid change policy');
      assert.ok(!StageConfig.safeParse({shape: 'screen', change}).success, kind + ' is refused on a screen stage');
    }
    // A run's rule, field or record value is refused: the config serves every run.
    const withRunValue = {...CHANGES['routing-rule'] as object, rule: {object: 'routing-rule', field: 'condition', after: 'one run\'s rule'}};
    assert.ok(!StageConfig.safeParse({shape: 'change', change: withRunValue}).success);
    const withField = {...CHANGES['field-retirement'] as object, newField: {object: 'account', field: 'lifecycle'}};
    assert.ok(!StageConfig.safeParse({shape: 'change', change: withField}).success);
  });

  test('a readback names a change stage of the same job, at or after the gate', () => {
    const change = CHANGES['identity-correction'];
    assert.ok(StageConfigs.safeParse({A15: {s1: {shape: 'change'}, s2: {shape: 'change', change}, s3: {shape: 'change'}}}).success);
    assert.ok(!StageConfigs.safeParse({A15: {s1: {shape: 'change'}, s2: {shape: 'change', change: {...change as object, readback: 's1'}}}}).success, 'a readback before the gate is refused');
    assert.ok(!StageConfigs.safeParse({A15: {s1: {shape: 'change'}, s2: {shape: 'change', change}, s3: {shape: 'screen'}}}).success, 'a readback that is not a change stage is refused');
    assert.ok(!StageConfigs.safeParse({A15: {s1: {shape: 'change'}, s2: {shape: 'change', change: {...change as object, readback: 's9'}}}}).success, 'a readback with no config is refused');
  });

  test('each change job reads back at or after the gate, and checks its change criteria there (brief item 10)', () => {
    const number = (id: string): number => Number(id.replace(/^s/, ''));
    for (const jobId of CHANGE_JOBS) {
      const job = library.find((entry) => entry.jobId === jobId)!;
      const policyStages = job.stages.filter((stage) => configs[jobId]![stage.stageId]!.change);
      assert.equal(policyStages.length, 1, jobId + ' has exactly one change policy');
      const gateStage = policyStages[0]!.stageId;
      const readback = configs[jobId]![gateStage]!.change!.readback;
      assert.ok(number(readback) >= number(gateStage), jobId + ' reads back at or after the gate');
      for (const stage of job.stages) {
        for (const id of stage.checks) {
          const criterion = job.criteria.find((entry) => entry.id === id)!;
          if (criterion.check.kind === 'readback-matches' || criterion.check.kind === 'controls-unchanged') {
            assert.ok(number(stage.stageId) >= number(readback), jobId + '.' + id + ' is checked at or after the readback');
          }
          if (criterion.check.kind === 'preview-replay-agree') {
            assert.ok(number(stage.stageId) >= number(gateStage), jobId + '.' + id + ' is checked at or after the gate');
          }
        }
      }
    }
  });

  test('a job has one change policy (review M1)', () => {
    const t05 = configs.T05!;
    const parsed = StageConfigs.safeParse({T05: {...t05, s2: {shape: 'change', change: t05.s1!.change}}});
    assert.ok(!parsed.success, 'a second change policy is refused');
    assert.match(parsed.error.issues[0]!.message, /T05\.s1 and T05\.s2|one change/);
  });

  test('the config lists each job\'s stages in the library\'s order', () => {
    for (const jobId of Object.keys(configs)) {
      const job = library.find((entry) => entry.jobId === jobId);
      assert.ok(job, 'the library has ' + jobId);
      assert.deepEqual(Object.keys(configs[jobId]!), job.stages.map((stage) => stage.stageId), jobId + ' lists its stages in the library\'s order');
    }
  });

  test('two parts of a stage never go to the same recipients', () => {
    const pair = {...sender, recipients: ['Field Marketing', 'the regional manager']};
    assert.ok(StageConfig.safeParse({shape: 'screen', handoffs: [pair, {...sender, outcomes: ['send']}]}).success);
    assert.ok(!StageConfig.safeParse({shape: 'screen', handoffs: [pair, {...pair, outcomes: ['send'], recipients: [...pair.recipients].reverse()}]}).success);
  });

  test('an owner-duplicate check names which copy is stale, and no other check does', () => {
    assert.ok(ScreenCheck.safeParse({kind: 'owner-duplicate', disposition: 'reassign', staleCopy: 'owns-fewer-accounts'}).success);
    assert.ok(!ScreenCheck.safeParse({kind: 'owner-duplicate', disposition: 'reassign'}).success);
    assert.ok(!ScreenCheck.safeParse({kind: 'owner-departed', disposition: 'reassign', staleCopy: 'owns-fewer-accounts'}).success);
  });

  test('every hand-off criterion of a built stage is declared, part by part, for exactly its recipients', () => {
    for (const jobId of [...JOBS, ...D3_JOBS]) {
      const job = library.find((entry) => entry.jobId === jobId)!;
      const order = job.stages.map((stage) => stage.stageId);
      for (const stage of job.stages) {
        const name = jobId + '.' + stage.stageId;
        const parts = configs[jobId]![stage.stageId]!.handoffs ?? [];
        for (const part of parts) {
          const criterion = job.criteria.find((entry) => entry.id === part.criterion);
          assert.ok(criterion?.check.kind === 'handoff-prepared', name + ' hands over for ' + part.criterion + ', a hand-off criterion');
          if (criterion?.check.kind !== 'handoff-prepared') continue;
          assert.ok(stage.checks.includes(part.criterion), name + ' checks ' + part.criterion);
          assert.ok(order.indexOf(part.from) >= 0 && order.indexOf(part.from) <= order.indexOf(stage.stageId), name + ' hands over this stage\'s region or an earlier one\'s');
          for (const recipient of part.recipients) assert.ok(criterion.check.recipients.includes(recipient), name + ': ' + recipient + ' is a recipient ' + part.criterion + ' names');
          if (part.outcomes) {
            // A ledger's rows can have only the outcomes its screen gives.
            const screen = configs[jobId]![part.from]!.screen;
            assert.ok(screen, name + ' hands over the rows of a stage that runs a screen');
            if (!screen || !isCandidateScreenPolicy(screen)) continue;
            const gives = new Set([...screen.checks.map((check) => check.disposition), screen.fallback, screen.cantCheck]);
            for (const outcome of part.outcomes) assert.ok(gives.has(outcome), name + ': stage ' + part.from + '\'s screen can give ' + outcome);
          }
        }
        for (const id of stage.checks) {
          const criterion = job.criteria.find((entry) => entry.id === id);
          if (criterion?.check.kind !== 'handoff-prepared') continue;
          const reached = parts.filter((part) => part.criterion === id).flatMap((part) => part.recipients).sort();
          assert.deepEqual(reached, [...criterion.check.recipients].sort(), name + ' declares what ' + id + ' hands over to each of its recipients, once');
        }
      }
    }
  });
});
