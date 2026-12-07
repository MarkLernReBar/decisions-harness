import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {CHECKED_BY, SHAPES, type CheckKind, type Criterion} from '../src/contracts/stream.ts';
import {JOBS_CSV, JOBS_PATH, SHAPE_DONE, SHAPES_CSV, buildLibrary, parseCsv, readAuthored, type AuthoredJob} from '../scripts/build-library.ts';

const jobs = buildLibrary();
const jobsCsv = parseCsv(readFileSync(JOBS_CSV, 'utf8'));
const shapesCsv = parseCsv(readFileSync(SHAPES_CSV, 'utf8'));
const shapeRowById = new Map(shapesCsv.rows.map((row) => [row['job_id']!, row]));

// The words a criterion uses to name its check: what the check proves, in its own terms
// (stream.ts, CriterionCheck). A text without them claims something its check does not test.
const NAMES_ITS_CHECK: Record<Exclude<CheckKind, 'fields-recorded' | 'handoff-prepared' | 'operator-attests'>, RegExp[]> = {
  'counts-reconcile': [/reconcile/i],
  'rows-reasoned': [/reason/i, /receipt/i],
  'cause-cited': [/cites/i],
  'figure-recomputes': [/recompute/i],
  'differences-owned': [/difference/i, /owner/i],
  'scenario-recalculates': [/recalculate/i],
  'cases-classified': [/classif/i],
  'preview-replay-agree': [/preview/i, /replay/i],
  'readback-matches': [/readback/i],
  'controls-unchanged': [/unchanged/i],
  'exact-action-approved': [/approv/i],
  'fires-on-failure': [/fires/i, /failure/i],
  'quiet-on-variation': [/quiet/i, /variation/i],
  'claims-receipted': [/claim/i, /receipt/i],
  'nothing-sent': [/\b(nothing|no)\b/i, /\b(sent|published)\b/i],
  'teaching-check': [/unseen case/i, /classif/i],
};

// Why a criterion's text does not state what its check proves, or null when it does.
const unstated = (criterion: Criterion): string | null => {
  const {check, text} = criterion;
  const lower = text.toLowerCase();
  switch (check.kind) {
    case 'operator-attests':
      return text === check.statement ? null : 'says something other than what a person attests: ' + check.statement;
    case 'handoff-prepared': {
      const missing = check.recipients.filter((recipient) => !lower.includes(recipient.toLowerCase()));
      return /prepared for/i.test(text) && !missing.length ? null : 'does not say it is prepared for ' + check.recipients.join(', ');
    }
    case 'fields-recorded': {
      const missing = [check.subject, ...check.fields].filter((name) => !lower.includes(name.toLowerCase()));
      return /\brecorded\b/i.test(text) && !missing.length ? null : 'does not say ' + check.fields.join(', ') + ' of ' + check.subject + ' are recorded';
    }
    default:
      return NAMES_ITS_CHECK[check.kind].every((pattern) => pattern.test(text)) ? null : 'does not name its ' + check.kind + ' check';
  }
};

describe('job library', () => {
  test('jobs.json equals a fresh build', () => {
    assert.deepEqual(JSON.parse(readFileSync(JOBS_PATH, 'utf8')), buildLibrary());
  });

  test('it holds exactly the 77 CSV job ids', () => {
    assert.equal(jobs.length, 77);
    assert.deepEqual(new Set(jobs.map((job) => job.jobId)), new Set(jobsCsv.rows.map((row) => row['Job ID']!)));
  });

  test('every verbatim field equals the CSV', () => {
    for (const job of jobs) {
      const row = jobsCsv.rows.find((candidate) => candidate['Job ID'] === job.jobId)!;
      const shapeRow = shapeRowById.get(job.jobId)!;
      const mainShape = shapeRow['shape']!;
      const involved = shapeRow['shapes_involved']!.split(' + ');
      assert.equal(job.persona, row['Persona']!.split(' ')[0], job.jobId + ' persona');
      assert.equal(job.title, row['Job to be done'], job.jobId + ' title');
      assert.equal(job.triggerText, row['Trigger'], job.jobId + ' triggerText');
      assert.equal(job.workText, row['Work and evidence'], job.jobId + ' workText');
      assert.equal(job.handoffText, row['Handoff and authority'], job.jobId + ' handoffText');
      assert.equal(job.doneWhenText, row['Done when'], job.jobId + ' doneWhenText');
      assert.deepEqual(job.shapes, [mainShape, ...involved.filter((shape) => shape !== mainShape)], job.jobId + ' shapes');
      assert.equal(job.classification, shapeRow['classifier'], job.jobId + ' classification');
    }
  });

  test("every job's stages include its main shape", () => {
    for (const job of jobs) {
      assert.ok(job.stages.some((stage) => stage.shape === job.shapes[0]), job.jobId + ' has no ' + job.shapes[0] + ' stage');
    }
  });

  test('every shape and every check kind but operator-attests is used at least once', () => {
    const stageShapes = new Set(jobs.flatMap((job) => job.stages.map((stage) => stage.shape)));
    const usedShapes = new Set([...stageShapes, ...jobs.flatMap((job) => job.criteria.map((criterion) => criterion.shape))]);
    for (const shape of SHAPES) assert.ok(usedShapes.has(shape), 'No job uses the ' + shape + ' shape.');
    const usedKinds = new Set<string>(jobs.flatMap((job) => job.criteria.map((criterion) => criterion.check.kind)));
    for (const kind of Object.keys(CHECKED_BY)) {
      if (kind === 'operator-attests') continue;
      assert.ok(usedKinds.has(kind), 'No criterion uses ' + kind + '.');
    }
    assert.ok(usedKinds.has('operator-attests'), 'operator-attests is used somewhere');
  });

  test("every shape a program runs brings its shape's done-when checks, run by a stage of that shape", () => {
    for (const job of jobs) {
      for (const shape of new Set(job.stages.map((stage) => stage.shape))) {
        for (const {kind} of SHAPE_DONE[shape]) {
          const criterion = job.criteria.find((candidate) => candidate.check.kind === kind);
          assert.ok(criterion, job.jobId + ' runs a ' + shape + ' stage without a ' + kind + ' criterion');
          const stage = job.stages.find((candidate) => candidate.checks.includes(criterion.id));
          assert.equal(stage?.shape, shape, job.jobId + ' ' + criterion.id + ' is checked by a ' + shape + ' stage');
        }
      }
    }
  });

  // The canvas shows a criterion's basis: a check the build adds for a shape must never read as
  // the partner's words.
  test("a shape's own check is labelled as the shape's, in the shape's words", () => {
    for (const job of jobs) {
      for (const criterion of job.criteria.filter((candidate) => candidate.basis === 'shape')) {
        const own = SHAPE_DONE[criterion.shape].find((entry) => entry.kind === criterion.check.kind);
        assert.ok(own, job.jobId + '.' + criterion.id + ' is not a ' + criterion.shape + ' check');
        assert.equal(criterion.text, own.text, job.jobId + '.' + criterion.id);
        assert.equal(criterion.id, criterion.check.kind, job.jobId + '.' + criterion.id);
      }
    }
  });

  // Regression: splitting a done-when sentence into criteria left clauses such as "what could
  // not be checked" and "without Asha narrating it", which the canvas shows as a checklist.
  test('every criterion reads as a sentence of its own', () => {
    for (const job of jobs) {
      for (const criterion of job.criteria) {
        assert.match(criterion.text, /^[A-Z0-9].*[.?!]$/s, job.jobId + '.' + criterion.id + ' is a fragment: ' + criterion.text);
      }
    }
  });

  test('every job keeps at least one criterion code checks', () => {
    for (const job of jobs) {
      const checkedByCode = job.criteria.filter((criterion) => (CHECKED_BY[criterion.check.kind] as readonly string[]).includes('code'));
      assert.ok(checkedByCode.length >= 1, job.jobId + ' is checkable only by a person');
    }
  });

  // Regression (library confirmation, Q4): a shape's own checks sat on its last stage even when
  // that stage only documents or verifies the work.
  test('a shape\'s own checks sit on the stage authored to carry them, else on its last stage', () => {
    const authored = readAuthored();
    const a03 = authored.find((job) => job.jobId === 'A03')!;
    const changeStages = a03.stages.filter((stage) => stage.shape === 'change').map((stage) => stage.stageId);
    assert.ok(changeStages.length >= 2, 'A03 runs two change stages');
    const marking = (marked: readonly string[]): AuthoredJob[] => authored.map((job) => (job.jobId === 'A03'
      ? {...job, stages: job.stages.map((stage) => (marked.includes(stage.stageId) ? {...stage, shapeChecks: true as const} : stage))}
      : job));
    const [first, last] = [changeStages[0]!, changeStages.at(-1)!];
    const built = buildLibrary(marking([first])).find((job) => job.jobId === 'A03')!;
    const checksOf = (stageId: string) => built.stages.find((stage) => stage.stageId === stageId)!.checks;
    assert.ok(checksOf(first).includes('preview-replay-agree') && checksOf(first).includes('exact-action-approved'));
    assert.ok(!checksOf(last).includes('preview-replay-agree') && !checksOf(last).includes('exact-action-approved'));
    assert.ok(built.stages.every((stage) => !('shapeChecks' in stage)), 'the marker stays in authored.json');
    assert.throws(() => buildLibrary(marking([first, last])), /A03: two change stages carry the shape's own checks/);
  });

  // Regression (library review Q5): a verbatim field added to authored.json passed every test.
  test('authored.json carries only judgment, and the build refuses anything else in it', () => {
    const authored = readAuthored();
    assert.equal(authored.length, jobs.length);
    const change = (edit: (job: AuthoredJob) => object): AuthoredJob[] =>
      authored.map((job) => (job.jobId === 'T02' ? edit(job) : job)) as AuthoredJob[];
    assert.throws(() => buildLibrary(change((job) => ({...job, doneWhenText: 'Counts reconcile.'}))), /T02: authored\.json may not carry doneWhenText/);
    assert.throws(() => buildLibrary(change((job) => ({...job, criteria: job.criteria.map((criterion, at) => (at === 0 ? {...criterion, basis: 'shape'} : criterion))}))),
      /T02\.c1: authored\.json may not carry basis/);
    assert.throws(() => buildLibrary(change((job) => ({...job, shapeNote: 'The program runs the classifier\'s shapes.'}))), /T02: a shapeNote, but the program matches the classifier/);
    assert.throws(() => buildLibrary(change((job) => ({...job, criteria: job.criteria.map((criterion, at) => (at === 0 ? {...criterion, clause: 'Counts reconcile to the CRM'} : criterion))}))),
      /c1's clause is not in the partner's .{0,2}Done when.{0,2}: Counts reconcile to the CRM/);
  });
});

// Two done-when anchors that the partner's text joins with "or" alone: a disjunction split into
// criteria that must all pass.
const splitDisjunctions = (job: {doneWhenText: string; anchors: ReadonlyArray<{from: string; clause: string}>}): string[] => {
  const placed = job.anchors
    .filter((anchor) => anchor.from === 'doneWhen')
    .map((anchor) => ({clause: anchor.clause, start: job.doneWhenText.indexOf(anchor.clause)}))
    .filter((anchor) => anchor.start >= 0)
    .sort((a, b) => a.start - b.start);
  const split: string[] = [];
  for (let index = 1; index < placed.length; index += 1) {
    const before = placed[index - 1]!;
    const after = placed[index]!;
    const between = job.doneWhenText.slice(before.start + before.clause.length, after.start);
    if (between.toLowerCase().replace(/[^a-z]+/g, ' ').trim() === 'or') split.push(before.clause + ' | ' + after.clause);
  }
  return split;
};

describe('criteria in the partner\'s terms (ADR 0010)', () => {
  // Each partner criterion stands for a verbatim clause (the contract checks that). Here: no
  // clause of the done-when is left without a criterion.
  test('every clause of a done-when is some criterion\'s anchor', () => {
    for (const job of jobs) {
      let rest = job.doneWhenText;
      for (const anchor of job.anchors) if (anchor.from === 'doneWhen') rest = rest.split(anchor.clause).join(' ');
      const unanchored = (rest.toLowerCase().match(/[a-z0-9']+/g) ?? []).filter((word) => !['and', 'or', 'but', 'so', 'then'].includes(word));
      assert.deepEqual(unanchored, [], job.jobId + ' leaves "' + rest.replace(/\s+/g, ' ').trim() + '" without a criterion');
    }
  });

  // Regression (library review Q5): "Counts reconcile to the supplied list." rewritten as "The
  // sender is happy." passed every test.
  test('every criterion states what its check proves', () => {
    for (const job of jobs) {
      for (const criterion of job.criteria.filter((candidate) => candidate.basis === 'partner')) {
        const why = unstated(criterion);
        assert.equal(why, null, job.jobId + '.' + criterion.id + ' "' + criterion.text + '" ' + why);
      }
    }
    const reworded = {...jobs.find((job) => job.jobId === 'T02')!.criteria[0]!, text: 'The sender is happy.'};
    assert.notEqual(unstated(reworded), null);
  });

  // Regression (contract review round 3): a disjunction stays one criterion, passable on either
  // branch. "A or B" split into one criterion per branch would require both branches.
  test('a done-when joined by "or" stays one criterion', () => {
    for (const job of jobs) assert.deepEqual(splitDisjunctions(job), [], job.jobId + ' splits a disjunction into criteria that must all pass');
    const m09 = jobs.find((job) => job.jobId === 'M09')!;
    const split = {...m09, anchors: [
      {criterionId: 'c1', from: 'doneWhen', clause: 'The published list matches the approved changes'},
      {criterionId: 'c3', from: 'doneWhen', clause: 'each discrepancy is explained'},
    ]};
    assert.deepEqual(splitDisjunctions(split), ['The published list matches the approved changes | each discrepancy is explained']);
  });

  // A person knows, receives or acknowledges only what was prepared for them: an attestation
  // follows a hand-off in the same stage.
  test('a person attests only to what a hand-off in the same stage prepared', () => {
    for (const job of jobs) {
      for (const criterion of job.criteria.filter((candidate) => candidate.check.kind === 'operator-attests')) {
        const stage = job.stages.find((candidate) => candidate.checks.includes(criterion.id))!;
        const handoff = stage.checks.some((id) => job.criteria.find((candidate) => candidate.id === id)?.check.kind === 'handoff-prepared');
        assert.ok(handoff, job.jobId + '.' + criterion.id + ' is attested in stage ' + stage.stageId + ', which prepares no hand-off');
      }
    }
  });

  // Regression (confirmation review Q5): the same-stage hand-off may be about somebody else
  // entirely (a rep attesting beside a hand-off to the SDR). The attestation answers that
  // hand-off, so its statement names one of its recipients.
  // A statement names a recipient when it holds the recipient's words whole, without its article:
  // "the next engineer" is not named by "next engineering", nor "CS" by "CSM".
  const namesRecipient = (statement: string, recipient: string): boolean => {
    const words = recipient.replace(/^(the|a|an) /i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?<![\\p{L}\\p{N}])' + words + '(?![\\p{L}\\p{N}])', 'iu').test(statement);
  };

  test('a recipient is named only as whole words', () => {
    assert.equal(namesRecipient('The next engineer can reproduce the failure.', 'the next engineer'), true);
    assert.equal(namesRecipient('The next engineering contractor can reproduce the failure.', 'the next engineer'), false);
    assert.equal(namesRecipient('CS actually learns of promises in time.', 'CS'), true);
    assert.equal(namesRecipient('The CSM has the trace.', 'CS'), false);
  });

  test('an attestation names a recipient of the hand-off in its stage', () => {
    const offhand: string[] = [];
    for (const job of jobs) {
      for (const criterion of job.criteria) {
        if (criterion.check.kind !== 'operator-attests') continue;
        const stage = job.stages.find((candidate) => candidate.checks.includes(criterion.id))!;
        const recipients = job.criteria
          .filter((candidate) => stage.checks.includes(candidate.id))
          .flatMap((candidate) => (candidate.check.kind === 'handoff-prepared' ? candidate.check.recipients : []));
        const statement = criterion.check.statement;
        if (!recipients.some((recipient) => namesRecipient(statement, recipient))) {
          offhand.push(job.jobId + '.' + criterion.id + ' attests "' + criterion.check.statement + '" beside a hand-off for ' + recipients.join(', '));
        }
      }
    }
    assert.deepEqual(offhand, []);
  });
});

// Library round 4 (Phase 2): a change criterion speaks for what the destination shows after
// its write. A readback cannot see a week that has not happened, and a replay is not the
// destination.
describe('change criteria are checked where the destination can show them', () => {
  const job = (id: string) => jobs.find((candidate) => candidate.jobId === id)!;
  const stageIndex = (id: string, criterionId: string) => job(id).stages.findIndex((stage) => stage.checks.includes(criterionId));

  test('T05 records what the first live week showed, after the write is read back', () => {
    const c2 = job('T05').criteria.find((criterion) => criterion.id === 'c2')!;
    assert.equal(c2.check.kind, 'fields-recorded', 'a person records the first live week; no readback can see it');
    assert.ok(stageIndex('T05', 'c2') > stageIndex('T05', 'readback-matches'), 'the first live week comes after the readback');
    assert.ok(stageIndex('T05', 'readback-matches') > stageIndex('T05', 'c1'), 'the readback comes after the preview and replay');
  });

  test('A15 checks its controls where it reads back the corrected site and queue', () => {
    assert.equal(stageIndex('A15', 'c2'), stageIndex('A15', 'c1'));
    assert.ok(stageIndex('A15', 'c2') > stageIndex('A15', 'preview-replay-agree'), 'not at the replay');
  });

  // The rule behind T05.c2 (library r4 confirm, Q4): a change criterion about a later period
  // (a week, a cohort, a readout) is recorded when it comes; no replay or readback can see it.
  test('a change criterion about a later period is recorded, never replayed or read back', () => {
    const later = /\b(first live|next|later|weeks?|months?|quarters?)\b/i;
    const valueChecks = new Set<CheckKind>(['preview-replay-agree', 'readback-matches', 'controls-unchanged']);
    const authoredClause = new Map(readAuthored().flatMap((authoredJob) => authoredJob.criteria
      .map((criterion) => [authoredJob.jobId + '.' + criterion.id, criterion.clause ?? ''] as const)));
    const aboutLater = jobs.flatMap((job) => job.criteria
      .filter((criterion) => criterion.shape === 'change'
        && (later.test(criterion.text) || later.test(authoredClause.get(job.jobId + '.' + criterion.id) ?? '')))
      .map((criterion) => ({id: job.jobId + '.' + criterion.id, kind: criterion.check.kind})));
    assert.ok(['T05.c2', 'E07.c2', 'E10.c2'].every((id) => aboutLater.some((entry) => entry.id === id)), 'the rule has its cases: ' + aboutLater.map((entry) => entry.id).join(', '));
    assert.ok(later.test("The first live week's destination readback matches the write set for the expected work."), 'round 3\'s T05.c2 is caught');
    assert.deepEqual(aboutLater.filter((entry) => valueChecks.has(entry.kind)), []);
  });
});
