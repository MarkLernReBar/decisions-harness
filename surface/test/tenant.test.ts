// The synthetic tenant and its eight scenarios (docs/operator-surface-runtime.md). These
// tests check the properties the engines will rely on: determinism, validation, tenant
// scoping, and a ground truth whose records all exist and whose hard cases are present.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {regionOwnerRulesFor} from '../server/engines/screen.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {Tenant} from '../server/tenant/model.ts';
import type {InvestigateGroundTruth, ScreenGroundTruth, ScreenCheckKind, Tenant as TenantType} from '../server/tenant/model.ts';
import {AS_OF, DAY} from '../server/tenant/scenarios/support.ts';
import * as T14 from '../server/tenant/scenarios/T14.ts';
import * as M10 from '../server/tenant/scenarios/M10.ts';
import * as A03 from '../server/tenant/scenarios/A03.ts';
import * as A02 from '../server/tenant/scenarios/A02.ts';
import * as M09 from '../server/tenant/scenarios/M09.ts';
import * as T16 from '../server/tenant/scenarios/T16.ts';
import * as E10 from '../server/tenant/scenarios/E10.ts';
import {SCENARIOS} from '../server/tenant/scenarios/index.ts';
import {buildBackgroundOnly, buildTenant, buildTenantWith, TenantBuilder} from '../server/tenant/world.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import type {Condition} from '../src/contracts/predicate.ts';

const SEED = 'phase-1';
const OTHER_SEED = 'phase-1-other-seed';

const tenant = buildTenant(SEED, 'tenant-a');
const tenantRepeat = buildTenant(SEED, 'tenant-a');
const tenantOtherSeed = buildTenant(OTHER_SEED, 'tenant-a');
const tenantB = buildTenant(SEED, 'tenant-b');

const scenarioOf = (jobId: string) => {
  const scenario = tenant.scenarios.find((candidate) => candidate.jobId === jobId);
  assert.ok(scenario, 'the tenant places scenario ' + jobId);
  return scenario;
};

const screenOf = (jobId: string): ScreenGroundTruth => {
  const truth = scenarioOf(jobId).groundTruth;
  assert.equal(truth.shape, 'screen');
  return truth as ScreenGroundTruth;
};

const investigateOf = (jobId: string): InvestigateGroundTruth => {
  const truth = scenarioOf(jobId).groundTruth;
  assert.equal(truth.shape, 'investigate');
  return truth as InvestigateGroundTruth;
};

const withCheck = (truth: ScreenGroundTruth, kind: ScreenCheckKind) =>
  truth.candidates.find((candidate) => candidate.checks.includes(kind));

const allRecordIds = (t: TenantType): Set<string> => {
  const ids = new Set<string>();
  // Every collection the tenant holds, so a truth may cite any kind of record a scenario places.
  for (const [name, collection] of Object.entries(t)) {
    if (name === 'scenarios' || !Array.isArray(collection)) continue;
    for (const record of collection as {id?: unknown}[]) if (typeof record.id === 'string') ids.add(record.id);
  }
  return ids;
};

describe('the synthetic tenant', () => {
  test('the four change scenarios do not change the eight Phase 1 scenarios (brief item 9)', () => {
    // The baseline is the tenant built with only the eight Phase 1 scenarios; appending the
    // change scenarios must leave the eight's truth and records exactly as they were.
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/phase1-tenant.json', import.meta.url), 'utf8')) as {scenarios: unknown[]; counts: Record<string, number>; hashes: Record<string, string>};
    const built = buildTenant(SEED, 'tenant-a') as unknown as Record<string, unknown[]>;
    assert.deepEqual(built.scenarios!.slice(0, fixture.scenarios.length), fixture.scenarios, 'the eight scenarios are unchanged');
    for (const [name, count] of Object.entries(fixture.counts)) {
      const hash = createHash('sha256').update(JSON.stringify((built[name] ?? []).slice(0, count))).digest('hex');
      assert.equal(hash, fixture.hashes[name], name + ' prefix is unchanged');
    }
  });

  test('the same seed and tenant id give byte-identical output', () => {
    assert.equal(JSON.stringify(tenantRepeat), JSON.stringify(tenant));
  });

  test('a different seed changes the background population', () => {
    assert.notEqual(JSON.stringify(tenantOtherSeed.accounts), JSON.stringify(tenant.accounts));
    assert.equal(tenantOtherSeed.accounts.length, tenant.accounts.length);
  });

  test('the background is believable: at least 3,000 accounts and 40 users across 4 regions', () => {
    assert.ok(tenant.accounts.length >= 3000, 'accounts ' + tenant.accounts.length);
    assert.ok(tenant.users.length >= 40, 'users ' + tenant.users.length);
    const regions = new Set(tenant.users.map((user) => user.region));
    assert.deepEqual([...regions].sort(), ['apac', 'emea', 'latam', 'north-america']);
  });

  test('every record validates against its schema', () => {
    const parsed = Tenant.safeParse(tenant);
    assert.equal(parsed.success, true, parsed.success ? '' : JSON.stringify(parsed.error.issues.slice(0, 5)));
  });

  // R-F7: a signed rule is stored twice — the signed words and the typed classes the runtime
  // classifies by. Every literal value in a class or situation condition (a date, a number, a
  // status) appears in the record's own words, so the two halves cannot drift apart. A boolean is
  // prose in the words ("already paid"), so it is read from the condition, not spelled there.
  test('every class and situation condition reads a value that appears in the rule record\'s words', () => {
    const leaves = (condition: Condition): (string | number)[] => {
      const node = condition as {all?: Condition[]; any?: Condition[]; not?: Condition; value?: unknown};
      if (node.all) return node.all.flatMap(leaves);
      if (node.any) return node.any.flatMap(leaves);
      if (node.not) return leaves(node.not);
      if (typeof node.value === 'string' || typeof node.value === 'number') return [node.value];
      return [];
    };
    const normalized = (text: string) => text.toLowerCase().replace(/[_,]/g, ' ').replace(/\s+/g, ' ').trim();
    const records = [...tenant.signedDefinitions, ...tenant.rulings];
    for (const record of records) {
      const words = normalized(record.words);
      for (const rule of record.classes) {
        if (!rule.when) continue;
        for (const value of leaves(rule.when)) {
          const spelling = normalized(String(value));
          assert.ok(words.includes(spelling), record.id + ' class ' + rule.classId + ' reads ' + spelling + ', which its words do not state: ' + record.words);
        }
      }
    }
    // Every situation a stage config asks a definition's cases to cover reads the same record.
    const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
    for (const stages of Object.values(configs)) {
      for (const stage of Object.values(stages)) {
        const policy = stage.define;
        if (!policy || !('covers' in policy) || !policy.covers || !policy.covers.length) continue;
        const record = records.find((candidate) => candidate.id.endsWith(policy.definitionId) || candidate.subject.toLowerCase().includes(policy.definitionId));
        if (!record) continue;
        const words = normalized(record.words);
        for (const situation of policy.covers) for (const value of leaves(situation.when)) {
          assert.ok(words.includes(normalized(String(value))), record.id + ' situation ' + situation.name + ' reads ' + value + ', which its words do not state.');
        }
      }
    }
  });

  test('no read crosses tenants', () => {
    const source = createTenantSource(tenant);
    const account = tenant.accounts[0];
    assert.ok(account);
    assert.equal(source.accountById(tenantB.tenantId, account.id), null);
    assert.equal(source.accountsByDomain(tenantB.tenantId, account.domain ?? '').length, 0);
    assert.equal(source.accountsByNormalizedName('no-such-tenant', account.normalizedName).length, 0);
    assert.deepEqual(source.routingRules('no-such-tenant'), []);
    assert.equal(source.scenario(tenantB.tenantId, 'T02'), null);
    // The same read inside the tenant still works.
    assert.ok(source.accountById(tenant.tenantId, account.id));
    if (account.domain) assert.equal(source.accountsByDomain(tenant.tenantId, account.domain)[0]?.id, account.id);
  });

  test('every scenario is a built job, with material and a request', () => {
    assert.deepEqual(tenant.scenarios.map((scenario) => scenario.jobId), ['T02', 'T08', 'M01', 'E03', 'T01', 'A04', 'M04', 'M08', 'T05', 'A05', 'A15', 'A11', 'T09', 'N02', 'N05', 'E08', 'N04', 'N10', 'M14', 'N13', 'A08', 'A01', 'T03', 'N03', 'E06', 'T17', 'N09', 'M03', 'T15', 'E11', 'M05', 'M11', 'T07', 'A12', 'N11', 'T12', 'E13', 'T04', 'T13', 'N12', 'M13', 'A13', 'A06', 'M07', 'N08', 'T11', 'N15', 'A09', 'T10', 'A10', 'E12', 'E07', 'A14', 'M12', 'T06', 'E04', 'E15', 'N01', 'M02', 'N06', 'T14', 'M10', 'A03', 'A02', 'M09', 'T16', 'E10', 'E01', 'E14', 'E09', 'E02', 'E16', 'N14', 'N07', 'A07', 'E05', 'M06']);
    for (const scenario of tenant.scenarios) {
      assert.ok(scenario.request.length > 40, scenario.jobId + ' request');
      assert.ok(scenario.material.length >= 1, scenario.jobId + ' material');
      assert.ok(scenario.material.every((entry) => entry.text.length > 0));
    }
  });

  test('the five Phase 4 scenarios are pinned: their truths and the records they place', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/phase4-tenant.json', import.meta.url), 'utf8')) as {
      truths: Record<string, string>;
      full: Record<string, {count: number; hash: string}>;
      tails: Record<string, {from: number; count: number; hash: string}>;
    };
    const built = buildTenant(SEED, 'tenant-a') as unknown as Record<string, unknown[]> & {scenarios: {jobId: string; groundTruth: unknown}[]};
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const truths = new Map(built.scenarios.slice(19).map((scenario) => [scenario.jobId, hash(scenario.groundTruth)]));
    for (const [jobId, expected] of Object.entries(fixture.truths)) assert.equal(truths.get(jobId), expected, jobId + ' truth is pinned');
    // Collections only the Phase 4 scenarios use are pinned as a prefix: the collection holds at
    // least the pinned records, and its first `count` are the pinned ones. A later batch appends
    // records of its own without moving a pinned value; editing a pinned record still fails.
    for (const [name, pin] of Object.entries(fixture.full)) {
      const list = built[name] ?? [];
      assert.ok(list.length >= pin.count, name + ' holds at least ' + pin.count + ' records, not ' + list.length);
      assert.equal(hash(list.slice(0, pin.count)), pin.hash, name + ' prefix is pinned');
    }
    // Collections the background, earlier phases or the communicate scenarios also use are
    // pinned as the five's own records: from where they begin, for as many as they place.
    for (const [name, pin] of Object.entries(fixture.tails)) {
      const list = (built[name] ?? []).slice(pin.from, pin.from + pin.count);
      assert.equal(list.length, pin.count, name + ' tail count');
      assert.equal(hash(list), pin.hash, name + ' scenario records are pinned');
    }
  });

  test('the seven Phase 3 scenarios are pinned: their truths and the records they place', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/phase3-tenant.json', import.meta.url), 'utf8')) as {
      truths: Record<string, string>;
      full: Record<string, {count: number; hash: string}>;
      tails: Record<string, {from: number; count: number; hash: string}>;
    };
    const built = buildTenant(SEED, 'tenant-a') as unknown as Record<string, unknown[]>;
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const scenarios = (built.scenarios ?? []) as unknown as {jobId: string; groundTruth: unknown}[];
    const truths = new Map(scenarios.slice(12).map((scenario) => [scenario.jobId, hash(scenario.groundTruth)]));
    for (const [jobId, expected] of Object.entries(fixture.truths)) assert.equal(truths.get(jobId), expected, jobId + ' truth is pinned');
    // The Phase 3 collections are pinned as a prefix, as the Phase 4 ones are: a later batch
    // appends records of its own without moving a pinned value.
    for (const [name, pin] of Object.entries(fixture.full)) {
      const list = built[name] ?? [];
      assert.ok(list.length >= pin.count, name + ' holds at least ' + pin.count + ' records, not ' + list.length);
      assert.equal(hash(list.slice(0, pin.count)), pin.hash, name + ' prefix is pinned');
    }
    for (const [name, pin] of Object.entries(fixture.tails)) {
      // The pinned tail is the Phase 3 records themselves; scenarios appended after them (the
      // P4-D batches) are not part of this pin.
      const list = (built[name] ?? []).slice(pin.from, pin.from + pin.count);
      assert.equal(list.length, pin.count, name + ' tail count');
      assert.equal(hash(list), pin.hash, name + ' scenario records are pinned');
    }
  });

  test('the three Phase 4 communicate scenarios are pinned: their truths and the records they place', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/phase4-communicate-tenant.json', import.meta.url), 'utf8')) as {
      truths: Record<string, string>;
      tails: Record<string, {from: number; count: number; hash: string}>;
    };
    const built = buildTenant(SEED, 'tenant-a') as unknown as Record<string, unknown[]>;
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const scenarios = (built.scenarios ?? []) as unknown as {jobId: string; groundTruth: unknown}[];
    const truths = new Map(scenarios.slice(21).map((scenario) => [scenario.jobId, hash(scenario.groundTruth)]));
    for (const [jobId, expected] of Object.entries(fixture.truths)) assert.equal(truths.get(jobId), expected, jobId + ' truth is pinned');
    for (const [name, pin] of Object.entries(fixture.tails)) {
      const list = (built[name] ?? []).slice(pin.from, pin.from + pin.count);
      assert.equal(list.length, pin.count, name + ' tail count');
      assert.equal(hash(list), pin.hash, name + ' scenario records are pinned');
    }
  });
});

describe('the tenant holds no record of a time after its clock', () => {
  test('a closed opportunity closes after it opened and no later than the tenant\'s instant', () => {
    const late = tenant.opportunities.filter((opportunity) => opportunity.closedAt !== null
      && (opportunity.closedAt > AS_OF || opportunity.closedAt < opportunity.createdAt));
    assert.deepEqual(late.map((opportunity) => opportunity.id + ' ' + opportunity.createdAt + ' -> ' + opportunity.closedAt), []);
  });
});

describe('scenario ground truths', () => {
  const ids = allRecordIds(tenant);

  test('every record a ground truth cites exists in the tenant', () => {
    for (const scenario of tenant.scenarios) {
      const truth = scenario.groundTruth;
      if (truth.shape === 'screen') {
        for (const candidate of truth.candidates) {
          for (const id of candidate.decidingRecordIds) assert.ok(ids.has(id), scenario.jobId + ' ' + candidate.candidateId + ' cites ' + id);
        }
      } else if (truth.shape === 'investigate') {
        const eventIds = new Set(truth.timeline.map((event) => event.eventId));
        for (const event of truth.timeline) assert.ok(ids.has(event.sourceRecordId), scenario.jobId + ' timeline source ' + event.sourceRecordId);
        assert.ok(eventIds.has(truth.firstDivergence.eventId), scenario.jobId + ' divergence is on the timeline');
        for (const id of truth.firstDivergence.expectedEventIds) assert.ok(eventIds.has(id), scenario.jobId + ' expected event ' + id);
        for (const exception of truth.exceptions) {
          for (const id of exception.decidingRecordIds) assert.ok(ids.has(id), scenario.jobId + ' ' + exception.exceptionId + ' cites ' + id);
        }
      } else if (truth.shape === 'change') {
        // A change truth: every write and control names a record the tenant holds.
        for (const write of truth.writes) assert.ok(ids.has(write.recordId), scenario.jobId + ' write cites ' + write.recordId);
        for (const control of truth.controls) assert.ok(ids.has(control.recordId), scenario.jobId + ' control cites ' + control.recordId);
      } else if (truth.shape === 'measure' || truth.shape === 'plan' || truth.shape === 'measure-plan') {
        // A measure or plan truth: the figures, differences and steps are compared with the
        // run's own operations by the Phase 3 acceptance, not by record ids here.
        assert.ok(truth.shape === 'measure' || truth.shape === 'plan' || truth.shape === 'measure-plan');
      } else if (truth.shape === 'staged') {
        // A staged truth holds one truth per stage (ADR 0015): every record those name is a
        // record the tenant holds.
        for (const stage of truth.stages) {
          const inner = stage.truth;
          if (!inner) continue;
          const of = (what: string) => scenario.jobId + ' ' + stage.stageId + ' ' + what;
          if (inner.shape === 'screen') {
            for (const candidate of inner.candidates) {
              for (const id of candidate.decidingRecordIds) assert.ok(ids.has(id), of(candidate.candidateId + ' cites ' + id));
            }
          }
          if (inner.shape === 'investigate') {
            for (const event of inner.timeline) assert.ok(ids.has(event.sourceRecordId), of('timeline source ' + event.sourceRecordId));
            for (const id of inner.causeRecordIds) assert.ok(ids.has(id), of('the cause cites ' + id));
            for (const exception of inner.exceptions) {
              for (const id of exception.decidingRecordIds) assert.ok(ids.has(id), of(exception.exceptionId + ' cites ' + id));
            }
          }
          if (inner.shape === 'change') {
            for (const write of inner.writes) assert.ok(ids.has(write.recordId), of('write cites ' + write.recordId));
            for (const control of inner.controls) assert.ok(ids.has(control.recordId), of('control cites ' + control.recordId));
          }
        }
      } else {
        // A Phase 4 truth: every case it names is a record the tenant holds. A staged truth is
        // read stage by stage and holds its cases in its own stages (ADR 0015).
        const phase4 = truth as {cases?: {caseId: string}[]; teaching?: {caseId: string}[]};
        for (const entry of phase4.cases ?? []) assert.ok(ids.has(entry.caseId), scenario.jobId + ' case ' + entry.caseId + ' is a record');
        for (const entry of phase4.teaching ?? []) assert.ok(ids.has(entry.caseId), scenario.jobId + ' taught case ' + entry.caseId + ' is a record');
      }
    }
  });

  test('every screen candidate has exactly one expected disposition and one material row', () => {
    for (const scenario of tenant.scenarios) {
      const truth = scenario.groundTruth;
      if (truth.shape !== 'screen') continue;
      const candidateIds = truth.candidates.map((candidate) => candidate.candidateId);
      assert.equal(new Set(candidateIds).size, candidateIds.length, scenario.jobId + ' candidate ids are unique');
      for (const candidate of truth.candidates) {
        assert.ok(candidate.disposition.length > 0);
        assert.ok(candidate.reason.length > 0, candidate.candidateId + ' has a reason');
      }
      const list = scenario.material[0];
      assert.ok(list);
      const rows = list.text.trim().split('\n').length - 1;
      assert.equal(rows, truth.candidates.length, scenario.jobId + ' material rows match candidates');
    }
  });

  test('T02 has an exact domain match, an uncertain name/location match, a blank-domain can\'t-check and a departed owner', () => {
    const truth = screenOf('T02');
    const exact = withCheck(truth, 'exact-domain-match');
    assert.ok(exact && exact.disposition === 'withhold', 'an exact domain match is withheld');
    const cited = [...exact.decidingRecordIds].map((id) => tenant.accounts.find((account) => account.id === id)).filter((account) => account !== undefined);
    assert.ok(cited.some((account) => account.status === 'customer'), 'the match is a customer record');

    const uncertain = withCheck(truth, 'uncertain-name-match');
    assert.ok(uncertain && uncertain.disposition === "can't check", 'an uncertain name match is can\'t check');
    const location = withCheck(truth, 'uncertain-location-match');
    assert.ok(location, 'an uncertain location match is present');

    const missing = withCheck(truth, 'missing-domain');
    assert.ok(missing && missing.disposition === "can't check", 'a blank domain is can\'t check');

    const departed = withCheck(truth, 'owner-departed');
    assert.ok(departed && departed.disposition === 'reassign', 'a departed owner is reassigned');
    const rep = tenant.users.find((user) => departed.decidingRecordIds.includes(user.id));
    assert.ok(rep && rep.active === false, 'the cited owner has departed');

    assert.ok(withCheck(truth, 'ambiguous-name'), 'a name two accounts share is present');
  });

  test('T08 has a shared name, a subsidiary of a customer, a checked non-match beside an unresolved identity and a missing field', () => {
    const truth = screenOf('T08');
    const shared = withCheck(truth, 'shared-name');
    assert.ok(shared && shared.disposition === "can't check", 'a shared name is can\'t check');
    const sharedRecords = [...shared.decidingRecordIds].map((id) => tenant.accounts.find((account) => account.id === id)).filter((account) => account !== undefined);
    assert.ok(sharedRecords.length >= 1);
    const name = sharedRecords[0]?.normalizedName;
    assert.ok(name && tenant.accounts.filter((account) => account.normalizedName === name).length >= 2, 'the cited name really is shared');

    const subsidiary = withCheck(truth, 'subsidiary-of-customer');
    assert.ok(subsidiary && subsidiary.disposition === 'customer', 'a business unit of a customer is a customer');
    const parent = tenant.accounts.find((account) => subsidiary.decidingRecordIds.includes(account.id) && account.status === 'customer');
    assert.ok(parent, 'the parent account is cited');

    const nonmatch = withCheck(truth, 'checked-nonmatch');
    assert.ok(nonmatch && nonmatch.disposition === 'not-a-customer', 'a checked non-match is present');
    assert.ok(truth.candidates.some((candidate) => candidate.disposition === "can't check"), 'an unresolved identity sits beside it');
    assert.ok(withCheck(truth, 'missing-domain'), 'a name with no field the check can use is present');
  });

  test('M01 has unowned, departed, wrong-region, duplicate and named-book-conflict cases', () => {
    const truth = screenOf('M01');
    const unowned = withCheck(truth, 'owner-unowned');
    assert.ok(unowned && unowned.disposition === 'reassign');
    assert.ok(unowned.decidingRecordIds.some((id) => tenant.accounts.find((account) => account.id === id)?.ownerUserId === null), 'the cited account has no owner');

    const departed = withCheck(truth, 'owner-departed');
    assert.ok(departed);
    assert.ok(departed.decidingRecordIds.some((id) => tenant.users.find((user) => user.id === id)?.active === false), 'the cited owner departed');

    const wrongRegion = withCheck(truth, 'owner-wrong-region');
    assert.ok(wrongRegion);
    const wrongRegionAccount = tenant.accounts.find((account) => account.name === wrongRegion.subject);
    const wrongRegionOwner = tenant.users.find((user) => wrongRegion.decidingRecordIds.includes(user.id));
    assert.ok(wrongRegionAccount && wrongRegionOwner && wrongRegionOwner.region !== wrongRegionAccount.region, 'the owner is outside the account region');

    const duplicate = withCheck(truth, 'owner-duplicate');
    assert.ok(duplicate && duplicate.decidingRecordIds.length >= 1);
    assert.ok(duplicate.decidingRecordIds.some((id) => {
      const twin = tenant.accounts.find((account) => account.id === id);
      return twin !== undefined && twin.domain !== null && tenant.accounts.filter((account) => account.domain === twin.domain).length > 1;
    }), 'the duplicate really shares a domain');

    const conflict = withCheck(truth, 'named-book-conflict');
    assert.ok(conflict && conflict.disposition === 'escalate', 'a parent/child split escalates');
    const conflictAccount = tenant.accounts.find((account) => account.name === conflict.subject);
    const citedParent = tenant.accounts.find((account) => conflict.decidingRecordIds.includes(account.id));
    assert.ok(conflictAccount && conflictAccount.parentId !== null && citedParent?.id === conflictAccount.parentId, 'the parent link is cited');

    // The one deliberate duplicate owner: a candidate whose cited record is a user with a twin.
    const duplicateOwner = truth.candidates.find((candidate) => candidate.checks.includes('owner-duplicate') && candidate.decidingRecordIds.some((id) => tenant.users.some((user) => user.id === id)));
    assert.ok(duplicateOwner, 'a duplicate owner is flagged');
    const ownerTwin = tenant.users.find((user) => duplicateOwner.decidingRecordIds.includes(user.id));
    assert.ok(ownerTwin && tenant.users.filter((user) => user.name === ownerTwin.name && user.id !== ownerTwin.id).length === 1, 'the owner has exactly one same-named twin');
  });

  test('E03 has suppression, do-not-contact, a second-contact re-entry, holds and an unknown input', () => {
    const truth = screenOf('E03');
    assert.ok(withCheck(truth, 'suppression'), 'a suppressed row is present');
    assert.ok(withCheck(truth, 'do-not-contact'), 'a do-not-contact row is present');
    assert.ok(withCheck(truth, 'open-opportunity')?.disposition === 'hold', 'an open opportunity holds');
    assert.ok(withCheck(truth, 'prior-cohort-membership')?.disposition === 'hold', 'prior cohort membership holds');

    const reentry = withCheck(truth, 'second-contact-reentry');
    assert.ok(reentry && reentry.disposition === 'exclude', 'an excluded account re-entering through a second contact stays excluded');
    const reentryAccount = reentry.decidingRecordIds
      .map((id) => tenant.contacts.find((contact) => contact.id === id))
      .find((contact) => contact !== undefined);
    assert.ok(reentryAccount, 'the second contact is cited');
    assert.ok(tenant.contacts.filter((contact) => contact.accountId === reentryAccount.accountId).length >= 2, 'the account really has more than one contact');

    const missing = withCheck(truth, 'missing-domain');
    assert.ok(missing && missing.disposition === "can't check", 'an unknown input is flagged');
  });

  test('T01 names the first divergence on the rubric timeline with a cause and an owner', () => {
    const truth = investigateOf('T01');
    assert.deepEqual(truth.expectedPath, ['created', 'routed', 'owned', 'touched']);
    assert.equal(truth.firstDivergence.eventId, 'T01-e4');
    assert.equal(truth.firstDivergence.expectedEventIds.length, 3);
    assert.ok(truth.timeline.length >= 5);
    assert.ok(truth.cause.length > 20 && truth.owner.length > 5);
    const [first, second] = truth.timeline;
    assert.ok(first && second);
    assert.ok(first.when <= second.when, 'the timeline is in order');
  });

  test('A04 finds the transformation that ran before identity mapping', () => {
    const truth = investigateOf('A04');
    assert.equal(truth.firstDivergence.eventId, 'A04-e2');
    assert.equal(truth.firstDivergence.step, 'identity-mapped');
    assert.ok(truth.cause.includes('identity'), 'the cause names identity mapping');
  });

  test('the tenant has a clock and T02\'s 30-day window is measured from it', () => {
    assert.equal(tenant.asOf, AS_OF);
    const source = createTenantSource(tenant);
    assert.equal(source.asOf(tenant.tenantId), tenant.asOf);
    assert.equal(source.asOf('no-such-tenant'), null);
    const asOf = Date.parse(tenant.asOf);

    const recent = withCheck(screenOf('T02'), 'recent-touch');
    assert.ok(recent && recent.disposition === 'hold', 'a touch 12 days before asOf holds the row');
    const recentAccount = tenant.accounts.find((account) => account.name === recent.subject);
    assert.ok(recentAccount);
    const recentTouches = tenant.activities.filter((activity) => activity.aboutId === recentAccount.id).map((activity) => Date.parse(activity.when));
    assert.ok(recentTouches.some((when) => asOf - when > 0 && asOf - when <= 30 * DAY), 'the touch is inside the 30-day window');

    const stale = screenOf('T02').candidates.find((candidate) => candidate.subject === 'Stonebrook Fabrication');
    assert.ok(stale && !stale.checks.includes('recent-touch') && stale.disposition === 'send', 'a touch 200 days before asOf does not hold the row');
    const staleAccount = tenant.accounts.find((account) => account.name === 'Stonebrook Fabrication');
    assert.ok(staleAccount);
    const staleTouches = tenant.activities.filter((activity) => activity.aboutId === staleAccount.id).map((activity) => Date.parse(activity.when));
    assert.ok(staleTouches.length >= 1 && staleTouches.every((when) => asOf - when > 30 * DAY), 'the touch is outside the window');
  });

  test('every transformation says what it transformed, and A04\'s is found by its external id', () => {
    for (const entry of tenant.transformations) {
      assert.ok(entry.externalId.length > 0, 'a transformation names its event');
      assert.ok(entry.field.length > 0, 'a transformation names the field it set');
    }
    const source = createTenantSource(tenant);
    const found = source.transformationsFor(tenant.tenantId, 'evt-77210');
    assert.equal(found.length, 1, 'evt-77210 links to exactly one transformation');
    assert.equal(found[0]?.field, 'lifecycle');
    assert.equal(found[0]?.id, investigateOf('A04').timeline[1]?.sourceRecordId, 'the found transformation is A04\'s divergent step');
    assert.equal(source.transformationsFor('no-such-tenant', 'evt-77210').length, 0);
    assert.equal(source.transformationsFor(tenant.tenantId, 'evt-bg-10000').length, 1, 'background ids do not collide with the scenario event');
  });

  test('every routing rule has an owner who is a user, and T01\'s divergence rule names its owner', () => {
    const userIds = new Set(tenant.users.map((user) => user.id));
    for (const rule of tenant.routingRules) assert.ok(userIds.has(rule.ownerUserId), rule.name + ' owns by a user in the tenant');
    const truth = investigateOf('T01');
    const rule = tenant.routingRules.find((candidate) => truth.cause.includes(candidate.name));
    assert.ok(rule, 'T01 names the rule in its cause');
    const owner = tenant.users.find((user) => user.id === rule.ownerUserId);
    assert.ok(owner && truth.owner.startsWith(owner.name), 'the truth owner text starts from the rule owner');
  });

  test('every unowned account falls under at most one region-owner routing rule', () => {
    // The screen's unowned check (M01, T07) cites the rule that assigns the account and stops
    // when two apply, so the tenant must place no account that two active rules both cover.
    const source = createTenantSource(tenant);
    const unowned = tenant.accounts.filter((account) => account.ownerUserId === null);
    for (const account of unowned) {
      const names = regionOwnerRulesFor(source, tenant.tenantId, account).map((rule) => rule.name);
      assert.ok(names.length <= 1, account.name + ' falls under ' + names.join(', '));
    }
    const ruleOf = (name: string) => regionOwnerRulesFor(source, tenant.tenantId, unowned.find((account) => account.name === name)!).map((rule) => rule.name);
    assert.deepEqual(ruleOf('Cedarline Works'), ['APAC coverage owner'], 'T07\'s unowned account');
  });

  test('user names and emails are unique except M01\'s one deliberate duplicate owner', () => {
    const names = new Map<string, number>();
    const emails = new Map<string, number>();
    for (const user of tenant.users) {
      names.set(user.name, (names.get(user.name) ?? 0) + 1);
      emails.set(user.email, (emails.get(user.email) ?? 0) + 1);
    }
    assert.deepEqual([...names.entries()].filter(([, count]) => count > 1), [['Marcus Whitfield', 2]]);
    assert.deepEqual([...emails.entries()].filter(([, count]) => count > 1), [], 'every email is unique');
    const duplicateName = tenant.users.filter((user) => user.name === 'Marcus Whitfield');
    assert.equal(new Set(duplicateName.map((user) => user.email)).size, duplicateName.length, 'the duplicate has its own email');
  });

  test('M04 and M08 list each exception with a cause and an owner', () => {
    for (const jobId of ['M04', 'M08'] as const) {
      const truth = investigateOf(jobId);
      assert.ok(truth.exceptions.length >= 3, jobId + ' exceptions');
      for (const exception of truth.exceptions) {
        assert.ok(exception.cause.length > 10, exception.exceptionId + ' cause');
        assert.ok(exception.owner.length > 3, exception.exceptionId + ' owner');
        assert.ok(exception.decidingRecordIds.length >= 1);
      }
    }
    assert.equal(investigateOf('M04').firstDivergence.eventId, 'M04-e4');
    assert.ok(investigateOf('M08').expectedPath.includes('plant-checked'));
    assert.equal(investigateOf('M08').firstDivergence.eventId, 'M08-e3');
  });
});

// The shape a staged truth gives a stage is the shape its config runs (ADR 0015, section 3).
// It is a function so a changed truth can be held to it as well as the tenant's own.
export const stagedShapeFault = (
  jobId: string,
  stageId: string,
  truth: {shape: string} | undefined,
  config: {shape: string} | undefined,
): string | null => {
  if (!config) return jobId + '.' + stageId + ' has no configuration';
  if (!truth) return null;
  return truth.shape === config.shape
    ? null
    : jobId + '.' + stageId + ' gives its ' + truth.shape + ' truth to a stage that runs ' + config.shape;
};

describe('a staged truth is held to its job (ADR 0015)', () => {
  const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
  const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));

  for (const scenario of tenant.scenarios) {
    const truth = scenario.groundTruth;
    if (truth.shape !== 'staged') continue;

    test(scenario.jobId + ' states one truth per stage, in the library\'s order', () => {
      const job = library.find((entry) => entry.jobId === scenario.jobId);
      assert.ok(job, 'the library has ' + scenario.jobId);
      assert.deepEqual(truth.stages.map((stage) => stage.stageId), job.stages.map((stage) => stage.stageId));
    });

    test(scenario.jobId + ' gives each stage the shape its config runs', () => {
      for (const stage of truth.stages) {
        const config = configs[scenario.jobId]?.[stage.stageId];
        assert.ok(config, scenario.jobId + '.' + stage.stageId + ' has a configuration');
        assert.equal(stagedShapeFault(scenario.jobId, stage.stageId, stage.truth, config), null);
      }
    });

    test(scenario.jobId + ' refuses a truth of another shape', () => {
      // A define truth given to a stage that runs something else is refused, whatever that
      // stage runs: the check compares the two shapes, it never echoes the config's own.
      const define = {shape: 'define', cases: [{caseId: 'case-1', classId: 'expansion'}]};
      for (const stage of truth.stages) {
        const config = configs[scenario.jobId]?.[stage.stageId];
        assert.ok(config, scenario.jobId + '.' + stage.stageId + ' has a configuration');
        if (config.shape === 'define') continue;
        assert.match(stagedShapeFault(scenario.jobId, stage.stageId, define, config) ?? '', /gives its define truth to a stage that runs /);
      }
    });

    test(scenario.jobId + '\'s carries are exactly its configs\' carry parts, each from an earlier stage', () => {
      const declared: {to: string; as: string; from: string}[] = [];
      for (const [stageId, config] of Object.entries(configs[scenario.jobId] ?? {})) {
        for (const part of config.carry ?? []) declared.push({to: stageId, as: part.as, from: part.from});
      }
      const key = (entry: {to: string; as: string; from: string}) => entry.to + '\u0000' + entry.as + '\u0000' + entry.from;
      assert.deepEqual(truth.carries.map(key).sort(), declared.map(key).sort());
      for (const carry of truth.carries) {
        const from = Number(carry.from.replace(/^s/, ''));
        const to = Number(carry.to.replace(/^s/, ''));
        assert.ok(from < to, carry.to + ' carries from ' + carry.from + ', an earlier stage');
        assert.ok(carry.itemIds.length > 0, carry.to + '.' + carry.as + ' names the items it took');
      }
    });
  }
});

describe('the accounts a scenario places', () => {
  test('no two share a name or a domain, except M01\'s deliberate duplicate', () => {
    // The background generator makes its own duplicate names and the `shared.example` domain, so
    // this holds only the accounts a scenario places: the ones the full tenant holds that a
    // background-only build does not.
    // Every scenario-placed account, compared pairwise by name and by domain. The pairs that exist
    // today are listed, with the scenarios that place them; a new pair fails. `deliberate` marks a
    // pair a scenario places on purpose; the rest are inherited and are the integrator's call.
    const background = buildBackgroundOnly(SEED, 'tenant-a');
    const backgroundIds = new Set(background.accounts.map((entry) => entry.id));
    checkPlacedPairs(buildTenant(SEED, 'tenant-a').accounts.filter((entry) => !backgroundIds.has(entry.id)));
  });

  test('a third account under an allowed name fails the pair check', () => {
    const background = buildBackgroundOnly(SEED, 'tenant-a');
    const backgroundIds = new Set(background.accounts.map((entry) => entry.id));
    const placed = buildTenant(SEED, 'tenant-a').accounts.filter((entry) => !backgroundIds.has(entry.id));
    // A third account under an allowlisted name: the count pin refuses it.
    assert.throws(() => checkPlacedPairs([...placed, {...placed[0]!, id: 'acct-third', name: 'Grayling Precision', domain: 'third.example'}]), /Grayling Precision is exempted at 2 account\(s\)/);
  });
});

// The scenario-placed accounts' exempted pairs, with the scenarios that place each and whether the
// pair is deliberate or inherited. Each entry pins its count, so a third account under an allowed
// name fails; a new name or domain fails; an entry that no longer names a pair fails.
function checkPlacedPairs(placed: readonly {id: string; name: string; domain: string | null}[]): void {
  {
    const ALLOWED: {value: string; kind: 'name' | 'domain'; count: number; scenarios: string[]; why: string}[] = [
      {value: 'Ironbrook Holdings', kind: 'name', count: 2, scenarios: ['T02'], why: 'deliberate: T02\'s shared-name pair'},
      {value: 'Ingramvale Fabrication', kind: 'name', count: 2, scenarios: ['T02'], why: 'deliberate: T02\'s shared-name pair'},
      {value: 'Pinehurst Manufacturing', kind: 'name', count: 2, scenarios: ['T08'], why: 'deliberate: T08\'s shared-name pair'},
      {value: 'Foxbriar Industries', kind: 'name', count: 2, scenarios: ['M01'], why: 'deliberate: M01\'s duplicate-owner pair'},
      {value: 'foxbriarindustries.com', kind: 'domain', count: 2, scenarios: ['M01'], why: 'deliberate: M01\'s shared domain'},
      {value: 'Quarrymoor Services', kind: 'name', count: 2, scenarios: ['T06'], why: 'deliberate: T06\'s two same-named accounts, the can\'t-check case'},
      {value: 'Cedarline Works', kind: 'name', count: 2, scenarios: ['T07', 'T09'], why: 'inherited: T07 and T09 each place one'},
      {value: 'shared.example', kind: 'domain', count: 2, scenarios: ['A12'], why: 'inherited: A12 places two'},
      {value: 'Grayling Precision', kind: 'name', count: 2, scenarios: ['M04', 'T07'], why: 'inherited: M04 and T07 each place one'},
      {value: 'Harbor Freight', kind: 'name', count: 2, scenarios: ['N05', 'N13'], why: 'inherited: N05 and N13 each place one'},
      {value: 'Alder Foods', kind: 'name', count: 2, scenarios: ['N05', 'N13'], why: 'inherited: N05 and N13 each place one'},
      {value: 'Harborline Fabrication', kind: 'name', count: 2, scenarios: ['E06', 'N12'], why: 'inherited: E06 and N12 each place one'},
      // Wave 2, W2: the two same-named pairs a screen cannot settle, and E02's deduplicated pair.
      {value: 'Quarrymoor Foods', kind: 'name', count: 2, scenarios: ['E01'], why: 'deliberate: E01\'s two same-named accounts, the can\'t-check case'},
      {value: 'Ridgeline Snacks', kind: 'name', count: 2, scenarios: ['E16'], why: 'deliberate: E16\'s two same-named accounts, the can\'t-check case'},
      {value: 'ridgewaycoldstores.example', kind: 'domain', count: 2, scenarios: ['E02'], why: 'deliberate: E02\'s shared domain, the deduplication it screens'},
    ];
    const byName = new Map<string, number>();
    const byDomain = new Map<string, number>();
    for (const account of placed) {
      byName.set(account.name, (byName.get(account.name) ?? 0) + 1);
      if (account.domain) byDomain.set(account.domain, (byDomain.get(account.domain) ?? 0) + 1);
    }
    const dupNames = [...byName].filter(([, count]) => count > 1).map(([name]) => name);
    const dupDomains = [...byDomain].filter(([, count]) => count > 1).map(([domain]) => domain);
    const allowedNames = new Set(ALLOWED.filter((entry) => entry.kind === 'name').map((entry) => entry.value));
    const allowedDomains = new Set(ALLOWED.filter((entry) => entry.kind === 'domain').map((entry) => entry.value));
    assert.deepEqual(dupNames.filter((name) => !allowedNames.has(name)), [], 'a placed-account name pair that is not in the allowlist');
    assert.deepEqual(dupDomains.filter((domain) => !allowedDomains.has(domain)), [], 'a placed-account domain pair that is not in the allowlist');
    // Each entry pins the count it exempts, so a third account under an allowed name fails, and
    // the allowlist does not go stale the other way: every entry still names a pair.
    for (const entry of ALLOWED) {
      const count = entry.kind === 'name' ? byName.get(entry.value) : byDomain.get(entry.value);
      assert.equal(count, entry.count, entry.value + ' is exempted at ' + entry.count + ' account(s) and the tenant holds ' + String(count ?? 0));
    }
  }
}

describe('a field writer\'s metadata link', () => {
  test('a writer placed before its metadata record gets the link when the tenant is assembled', () => {
    const builder = new TenantBuilder('tenant-a', () => 0.5);
    const writer = builder.fieldWriter({object: 'account', field: 'segment', kind: 'integration', name: 'Late writer', ownerUserId: null, writtenAt: '2026-11-01T09:00:00.000Z'});
    const metadata = builder.fieldMetadata({object: 'account', field: 'segment', readOnly: false, intendedField: null});
    const tenant = builder.tenant('seed');
    assert.equal(tenant.fieldWriters.find((entry) => entry.id === writer.id)!.metadataId, metadata.id);
  });
});
