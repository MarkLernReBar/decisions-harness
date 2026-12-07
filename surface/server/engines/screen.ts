// The screen engine (docs/operator-surface-runtime.md, "Stage configuration" and "Who does
// what"). It is driven only by its stage's ScreenPolicy and the tenant: code joins first, and
// the decision model only to rule a near name *out*, below its lower bar. It never decides a
// disposition with a generative model, and identity is settled by code alone — an exact key, or
// names identical after normalization. A shared leading word is can't check, both records named.
import {parseDelimitedTable, parseRecords} from '../../../prototype/work-object.mjs';
import type {CandidateScreenPolicy, CandidateSource, CarriedPart, ComparisonPolicy, FieldRequestPolicy, RunSplitPolicy, ScreenCheck, ScreenCheckKind, ScreenExceptions, ScreenPolicy, TerritoryRequestPolicy} from '../../src/contracts/stage-config.ts';
import {isComparisonPolicy, isFieldRequestPolicy, isRunSplitPolicy, isTerritoryRequestPolicy} from '../../src/contracts/stage-config.ts';
import {DISPOSITION_TONE} from '../../src/contracts/stage-config.ts';
import type {Producer, Receipt} from '../../src/contracts/stream.ts';
import type {Account, Activity, Lead, RoutingRule, User} from '../tenant/model.ts';
import {recordOfObject, type TenantRecord} from '../tenant/records.ts';
import {norm} from '../tenant/scenarios/support.ts';
import {recordsOfObject} from '../tenant/records.ts';
import type {TenantSource} from '../tenant/source.ts';
import {sameCompany, type DecisionModel} from '../decisions.ts';

const CODE: Producer = {kind: 'code'};

export interface JobMaterial {
  id: string;
  title: string;
  text: string;
}

// The prototype's table parser, typed for the surface.
export interface ParsedTable {
  header: string[];
  delimiter: string;
  rows: {cells: string[]; line: number}[];
}
export const parseTable = (item: JobMaterial): ParsedTable | null => parseDelimitedTable(item) as ParsedTable | null;


// A candidate row: every data record the material holds, a blank one included.
export interface CandidateRecord {
  cells: string[];
  line: number;
  blank: boolean;
}

// decidedBy names the decision model when the check is its ruling, not code's.
export type FiredCheck = {kind: ScreenCheckKind; recordId: string | null; because: string; receipt?: Receipt; decidedBy?: Producer};

export interface ScreenRow {
  index: number;
  key: string;
  cells: string[];
  sources: string[];
  disposition: string;
  reason: string;
  receipts: Receipt[];
  // Who decided the row: the decision model when its ruling decided the outcome, otherwise code.
  by: Producer;
  checks: ScreenCheckKind[];
  decidingRecordIds: string[];
  // How the row's identity resolved, for the acceptance's accounting.
  identity: 'settled' | 'unresolved' | 'no-account';
}

export interface ScreenStageResult {
  rows: ScreenRow[];
  materialId: string;
  total: number;
  fields: string[];
  outcomes: {label: string; tone: 'clear' | 'hold' | 'unknown'}[];
  tally: {outcome: string; count: number}[];
}

export interface ScreenStageInput {
  policy: ScreenPolicy;
  material: readonly JobMaterial[];
  tenant: TenantSource;
  tenantId: string;
  model: DecisionModel;
  signal?: AbortSignal;
  // The parts the runtime carried into this stage (ADR 0015). A policy whose `carried` names a
  // parameter reads only that part, and stops when its count is not what the policy states.
  carried?: ReadonlyMap<string, CarriedPart>;
}

// ------------------------------------------------------------------------- candidate table

interface CandidateTable {
  materialId: string;
  header: string[];
  records: CandidateRecord[];
  at: Map<string, number>;
}

const wantedColumns = (source: CandidateSource): string[] => {
  const {columns} = source;
  const names = [columns.name, columns.domain, columns.city, columns.contact, columns.email, columns.owner, columns.flag, columns.record];
  if (source.kind === 'material-table' && source.locations) names.push(source.locations.plant, source.locations.billing);
  return names.filter((name): name is string => typeof name === 'string');
};

export function selectCandidateTable(material: readonly JobMaterial[], source: CandidateSource): CandidateTable {
  const wanted = wantedColumns(source).map((name) => name.toLowerCase());
  for (const item of material) {
    const table = parseTable(item);
    if (!table) continue;
    const at = new Map<string, number>();
    table.header.forEach((name, index) => at.set(name.trim().toLowerCase(), index));
    if (!wanted.every((name) => at.has(name))) continue;
    // The ledger's total is every record the material holds, a blank record included; the
    // header is the first record with content.
    const all = parseRecords(item.text.replace(/^\uFEFF/, ''), table.delimiter);
    const headerAt = all.findIndex((record) => record.cells.some((cell) => cell.trim()));
    const records = all.slice(headerAt + 1).map((record): CandidateRecord => {
      const cells = record.cells.map((cell) => cell.trim());
      while (cells.length < table.header.length) cells.push('');
      return {cells: cells.slice(0, table.header.length), line: record.line, blank: !record.cells.some((cell) => cell.trim())};
    });
    return {materialId: item.id, header: table.header, records, at};
  }
  throw new Error('No attached table has the columns ' + wantedColumns(source).join(', ') + ' the ' + source.record + ' screen needs.');
}

const cell = (table: CandidateTable, row: {cells: string[]}, column: string | undefined): string => {
  if (column === undefined) return '';
  const index = table.at.get(column.toLowerCase());
  return index === undefined ? '' : (row.cells[index] ?? '').trim();
};

// ----------------------------------------------------------------------------- identity

interface IdentityResult {
  status: ScreenRow['identity'];
  account: Account | null;
  lead: Lead | null;
  // A rep candidate (N01): the user record the row is about, when the candidates are reps.
  user: User | null;
  checks: FiredCheck[];
  records: string[];
}

const settled = (account: Account | null, lead: Lead | null, checks: FiredCheck[]): IdentityResult => ({
  status: 'settled', account, lead, user: null, checks, records: checks.flatMap((check) => (check.recordId ? [check.recordId] : [])),
});

const settledUser = (user: User, checks: FiredCheck[]): IdentityResult => ({
  status: 'settled', account: null, lead: null, user, checks, records: checks.flatMap((check) => (check.recordId ? [check.recordId] : [])),
});

const unresolved = (checks: FiredCheck[]): IdentityResult => ({status: 'unresolved', account: null, lead: null, user: null, checks, records: checks.flatMap((check) => (check.recordId ? [check.recordId] : []))});

const noAccount = (checks: FiredCheck[]): IdentityResult => ({status: 'no-account', account: null, lead: null, user: null, checks, records: []});

const nearName = (accounts: readonly Account[], name: string): Account | undefined => {
  const wanted = norm(name).split(' ')[0] ?? '';
  if (!wanted) return undefined;
  return accounts.find((account) => account.normalizedName !== norm(name) && account.normalizedName.split(' ')[0] === wanted);
};

const matchLead = (leads: readonly Lead[], name: string, by: 'name' | 'contains'): Lead | undefined => {
  const wanted = norm(name);
  if (!wanted) return undefined;
  if (by === 'contains') return leads.find((lead) => lead.normalizedCompany.includes(wanted));
  return leads.find((lead) => lead.normalizedCompany === wanted);
};

// Resolve a candidate row's identity, using code joins first and the decision model only for a
// near name that no exact key settles.
async function resolveIdentity(input: CandidateScreenInput, source: CandidateSource, table: CandidateTable, row: {cells: string[]}): Promise<IdentityResult> {
  const {tenant, tenantId, model, signal} = input;
  const name = cell(table, row, source.columns.name);
  const domain = cell(table, row, source.columns.domain).toLowerCase();
  const city = cell(table, row, source.columns.city);
  const ownerName = cell(table, row, source.columns.owner);

  // A rep candidate (N01): identity is settled by name against the user records alone. A name
  // that matches no user is unresolved (the rollup cannot be checked for them), never a clear.
  if (source.record === 'user') {
    for (const key of input.policy.identity.keys) {
      if (key.kind !== 'name' || !name) continue;
      const wanted = norm(name);
      if (!wanted) continue;
      const exact = tenant.users(tenantId).filter((user) => norm(user.name) === wanted);
      if (exact.length === 1 && exact[0]) return settledUser(exact[0], [{kind: key.check, recordId: exact[0].id, because: name + ' resolves to the rep ' + exact[0].name + '.'}]);
      if (exact.length > 1) return unresolved([{kind: key.multiple ?? input.policy.identity.noMatch, recordId: null, because: name + ' is the name of ' + exact.length + ' user records.'}]);
    }
    return unresolved([{kind: input.policy.identity.noMatch, recordId: null, because: 'No user record matches ' + (name || 'the row') + '.'}]);
  }

  if (source.record === 'lead') {
    for (const key of input.policy.identity.keys) {
      if (key.kind !== 'name') continue;
      const lead = matchLead(tenant.leads(tenantId), name, key.by);
      if (lead) return settled(null, lead, [{kind: key.check, recordId: lead.id, because: name + ' is the lead ' + lead.company + '.'}]);
    }
    return noAccount([{kind: input.policy.identity.noMatch, recordId: null, because: 'No lead matches ' + name + '.'}]);
  }

  for (const key of input.policy.identity.keys) {
    if (key.kind === 'domain') {
      if (!domain) continue;
      const matches = tenant.accountsByDomain(tenantId, domain);
      if (matches.length === 1 && matches[0]) {
        const account = matches[0];
        return settled(account, null, [{kind: key.check, recordId: account.id, because: name + ' matches ' + account.name + ' on the exact domain ' + domain + '.'}]);
      }
      if (matches.length > 1) {
        // A shared domain is the finding itself (a duplicate record); the row is still
        // identified, and the owner column picks which of the records the report means.
        const account = pickByOwner(matches, ownerName, tenant, tenantId) ?? matches[0]!;
        const checks: FiredCheck[] = [{kind: key.check, recordId: account.id, because: name + ' shares the domain ' + domain + ' with ' + (matches.length - 1) + ' other record(s).'}];
        if (key.multiple) checks.push({kind: key.multiple, recordId: account.id, because: name + ' appears ' + matches.length + ' times on the domain ' + domain + '.'});
        return settled(account, null, checks);
      }
      continue;
    }
    if (key.kind === 'name') {
      if (!name) continue;
      const exact = key.by === 'contains'
        ? tenant.accounts(tenantId).filter((account) => account.normalizedName.includes(norm(name)))
        : tenant.accountsByNormalizedName(tenantId, norm(name));
      if (exact.length === 1 && exact[0]) {
        const account = exact[0];
        return settled(account, null, [{kind: key.check, recordId: account.id, because: name + ' resolves to ' + account.name + ' by name.'}]);
      }
      if (exact.length > 1) {
        const first = exact[0]!;
        const checks: FiredCheck[] = key.multiple ? [{kind: key.multiple, recordId: first.id, because: name + ' is the name of ' + exact.length + ' accounts and the row has no key to tell them apart.'}] : [];
        return unresolved(checks);
      }
      const near = nearName(tenant.accounts(tenantId), name);
      if (near) {
        const decision = await sameCompany(model, name, near.name, signal);
        // Identity is settled by code, never by the model (review M-E, A6): a shared leading
        // word is not a match. The model may only rule a pair out, below its lower bar.
        const receipt: Receipt = {
          sourceId: decision.model,
          recordId: near.id,
          excerpt: 'score ' + decision.score.toFixed(4) + ': ' + (decision.verdict === 'different' ? 'the records are not the same company' : 'the model could not settle the pair'),
        };
        if (decision.verdict === 'different') {
          return noAccount([{kind: input.policy.identity.noMatch, recordId: near.id, because: name + ' is not ' + near.name + ' (the decision model scored ' + decision.score.toFixed(4) + ', below the bar).', receipt,
            decidedBy: {kind: 'decision', model: decision.model}}]);
        }
        const checks: FiredCheck[] = [{kind: key.near.check, recordId: near.id, because: name + ' might be ' + near.name + ', but the model could not settle it (scored ' + decision.score.toFixed(4) + ' above the bar).', receipt}];
        if (key.near.corroborate && city && near.billingLocation.city.toLowerCase() === city.toLowerCase()) {
          checks.push({kind: key.near.corroborate.check, recordId: near.id, because: 'Both records list ' + city + '.'});
        }
        return unresolved(checks);
      }
      continue;
    }
  }
  // No key settled. A row with no domain to try is unresolvable; a row whose domain matched
  // nothing is a checked non-match.
  if (!domain) return unresolved([{kind: input.policy.identity.absent, recordId: null, because: 'The row has no domain and no account name matched, so the check cannot run.'}]);
  return noAccount([{kind: input.policy.identity.noMatch, recordId: null, because: 'A search on ' + domain + ' and on the name found no account.'}]);
}

function pickByOwner(matches: readonly Account[], ownerName: string, tenant: TenantSource, tenantId: string): Account | undefined {
  if (!ownerName) return undefined;
  return matches.find((account) => {
    const owner = account.ownerUserId ? tenant.userById(tenantId, account.ownerUserId) : null;
    return owner !== null && owner.name === ownerName;
  });
}

// -------------------------------------------------------------------------- policy checks

const latestTouch = (activities: readonly Activity[]): number | undefined => {
  let latest: number | undefined;
  for (const activity of activities) {
    const when = Date.parse(activity.when);
    if (latest === undefined || when > latest) latest = when;
  }
  return latest;
};

const ownerOf = (tenant: TenantSource, tenantId: string, account: Account): User | null =>
  account.ownerUserId ? tenant.userById(tenantId, account.ownerUserId) : null;

// The one carried parameter a policy names, with its member record resolved from the object it
// is. The policy states how many items the part must hold, and the stage stops on any other
// count: a part of two rules, or none, never lets the first win (ADR 0015).
function carriedParameter(input: CandidateScreenInput): {part: CarriedPart; record: TenantRecord} {
  const declared = input.policy.carried;
  if (!declared) throw new Error('The screen policy reads a carried parameter and declares none.');
  const part = input.carried?.get(declared.parameter.part);
  if (!part) throw new Error('The stage carried no part ' + declared.parameter.part + ', so the screen has no parameter to read.');
  if (part.items.length !== declared.parameter.count) {
    throw new Error('The stage carried ' + part.items.length + ' item(s) as ' + part.as + '; the policy says ' + declared.parameter.count + '.');
  }
  const item = part.items[0]!;
  const object = declared.parameter.object;
  const record = recordOfObject(input.tenant, input.tenantId, object, item.itemId);
  if (!record) throw new Error('Carried ' + part.as + ' ' + item.itemId + ' is not a ' + object + ' record.');
  return {part, record};
}

// The carried rule, resolved from the tenant by the item's record id and held to its name: the
// carried rule's name must identify exactly one routing-rule record, or the stage stops rather
// than reading a same-named rule the job never established.
export function carriedRoutingRule(input: CandidateScreenInput): RoutingRule {
  const {record} = carriedParameter(input);
  const named = input.tenant.routingRules(input.tenantId).filter((rule) => rule.name === String(record.name));
  if (named.length !== 1) throw new Error('The carried rule "' + String(record.name) + '" matches ' + named.length + ' routing-rule records; exactly one must.');
  return named[0]!;
}

// Whether an account meets a routing rule's own match values: the evidence the rule matched on,
// compared on the account's own fields. A rule with no match values matches nothing.
export function ruleMatchHolds(account: Account, match: RoutingRule['match']): boolean {
  if (!match || !match.length) return false;
  return match.every((entry) => String((account as unknown as Record<string, unknown>)[entry.field] ?? '') === String(entry.value ?? ''));
}

// Whether a policy check fires on a resolved account, and why.
function accountCheck(input: CandidateScreenInput, check: ScreenCheck, table: CandidateTable, row: {cells: string[]}, account: Account): FiredCheck | null {
  const {tenant, tenantId, policy} = input;
  const source = policy.candidates;
  const asOf = tenant.asOf(tenantId);
  switch (check.kind) {
    case 'customer':
      return account.status === 'customer' ? {kind: check.kind, recordId: account.id, because: account.name + ' is an existing customer.'} : null;
    case 'open-implementation':
      return account.implementation === 'in-progress' || account.implementation === 'on-hold'
        ? {kind: check.kind, recordId: account.id, because: account.name + ' has an implementation ' + account.implementation + '.'} : null;
    case 'open-opportunity': {
      const opportunity = tenant.opportunitiesOf(tenantId, account.id).find((entry) => entry.open);
      return opportunity ? {kind: check.kind, recordId: opportunity.id, because: 'An opportunity for ' + account.name + ' is still open.'} : null;
    }
    case 'recent-touch': {
      if (check.withinDays === undefined || asOf === null) return null;
      const when = latestTouch(tenant.activitiesOf(tenantId, account.id));
      if (when === undefined) return null;
      const days = (Date.parse(asOf) - when) / 86_400_000;
      return days <= check.withinDays ? {kind: check.kind, recordId: account.id, because: account.name + ' was touched in the last ' + check.withinDays + ' days.'} : null;
    }
    case 'do-not-contact':
      return account.doNotContact ? {kind: check.kind, recordId: account.id, because: account.name + ' carries a do-not-contact flag.'} : null;
    case 'suppression': {
      // The account-id match needs the account; the domain and email matches are keyed by the
      // row and run before the identity gate (see rowCheck).
      const matches = check.match ?? ['domain', 'email'];
      if (!matches.includes('account')) return null;
      const list = tenant.suppressionLists(tenantId).find((entry) => entry.accountIds.includes(account.id));
      return list ? {kind: check.kind, recordId: list.id, because: account.name + ' is on the suppression list "' + list.name + '".'} : null;
    }
    case 'owner-unowned': {
      if (account.ownerUserId) return null;
      // Exactly the rule that assigns the account, never the first of several (rule 3).
      const rules = regionOwnerRulesFor(tenant, tenantId, account);
      if (rules.length > 1) throw new Error(account.name + ' falls under ' + rules.length + ' region-owner routing rules (' + rules.map((candidate) => '"' + candidate.name + '"').join(', ') + '), so the screen cannot say which one assigns it.');
      const rule = rules[0];
      const because = account.name + ' has no owner on the record.' + (rule ? ' The routing rule "' + rule.name + '" assigns it.' : '');
      return {kind: check.kind, recordId: rule ? rule.id : account.id, because};
    }
    case 'owner-departed': {
      const owner = ownerOf(tenant, tenantId, account);
      return owner && !owner.active ? {kind: check.kind, recordId: owner.id, because: 'The owner ' + owner.name + ' has departed and cannot work the row.'} : null;
    }
    case 'owner-wrong-region': {
      const owner = ownerOf(tenant, tenantId, account);
      return owner && owner.region !== account.region ? {kind: check.kind, recordId: owner.id, because: owner.name + ' works ' + owner.region + ' but ' + account.name + ' is in ' + account.region + '.'} : null;
    }
    case 'owner-duplicate': {
      const duplicate = tenant.accounts(tenantId).find((candidate) => candidate.id !== account.id && candidate.domain !== null && candidate.domain === account.domain);
      if (duplicate) return {kind: check.kind, recordId: duplicate.id, because: account.name + ' shares the domain ' + String(account.domain) + ' with ' + duplicate.name + '.'};
      const owner = ownerOf(tenant, tenantId, account);
      if (owner) {
        const twin = tenantUsers(tenant, tenantId).find((candidate) => candidate.id !== owner.id && candidate.name === owner.name);
        // Which of two same-named owner records is the stale copy is declared by the check
        // (M01's config names it); the partner's row gives no basis for the choice, so it is
        // written where a review can see it rather than left to the engine.
        if (check.staleCopy === 'owns-fewer-accounts' && twin && ownedAccounts(tenant, tenantId, twin.id) > ownedAccounts(tenant, tenantId, owner.id)) {
          return {kind: check.kind, recordId: owner.id, because: owner.name + ' exists as two owner records (' + owner.email + ' and ' + twin.email + '), and ' + account.name + ' points at the stale copy.'};
        }
      }
      return null;
    }
    case 'named-book-conflict': {
      const parent = account.parentId ? tenant.parentOf(tenantId, account.id) : null;
      if (!parent || parent.ownerUserId === account.ownerUserId) return null;
      const parentOwner = ownerOf(tenant, tenantId, parent);
      const owner = ownerOf(tenant, tenantId, account);
      if (!parentOwner || !owner || parentOwner.region === owner.region) return null;
      return {kind: check.kind, recordId: parent.id, because: account.name + ' sits under ' + parent.name + ', whose owner ' + parentOwner.name + ' is on a different regional book from ' + owner.name + '.'};
    }
    case 'subsidiary-of-customer': {
      const parent = account.parentId ? tenant.parentOf(tenantId, account.id) : null;
      return parent && parent.status === 'customer' ? {kind: check.kind, recordId: parent.id, because: account.name + ' is a plant of ' + parent.name + ', an existing customer.'} : null;
    }
    case 'prior-cohort-membership': {
      const cohort = tenant.cohortsContaining(tenantId, account.id)[0];
      return cohort ? {kind: check.kind, recordId: cohort.id, because: account.name + ' was in the prior cohort "' + cohort.name + '".'} : null;
    }
    case 'second-contact-reentry': {
      const email = cell(table, row, source.columns.email).toLowerCase();
      const removed = tenant.enrollmentsOfAccount(tenantId, account.id).filter((enrollment) => enrollment.status === 'removed');
      if (!removed.length) return null;
      const removedEmails = removed.flatMap((enrollment) => {
        const contact = tenant.contactById(tenantId, enrollment.contactId);
        return contact ? [contact.email.toLowerCase()] : [];
      });
      if (!removedEmails.length || (email && removedEmails.includes(email))) return null;
      const contact = tenant.contactsOf(tenantId, account.id).find((candidate) => candidate.email.toLowerCase() === email);
      return {kind: check.kind, recordId: contact ? contact.id : account.id, because: (contact ? contact.name : 'This contact') + ' is a second contact at ' + account.name + ', which was already excluded.'};
    }
    case 'no-conflict': {
      const owner = ownerOf(tenant, tenantId, account);
      return owner && owner.active && owner.region === account.region ? {kind: check.kind, recordId: owner.id, because: owner.name + ' is active and inside ' + account.region + '.'} : null;
    }
    // E04: the carried rule is the rule that made the error, and a row is affected when it meets
    // the rule's own match values — the evidence it matched on — not merely when some rule with
    // the same name touched it. The rule's name must identify exactly one routing-rule record, and
    // a row with more than one matching change stops the stage rather than taking the first.
    case 'matched-by-carried-rule': {
      const rule = carriedRoutingRule(input);
      const histories = tenant.fieldHistoryOf(tenantId, account.id).filter((entry) => entry.changedBy.kind === 'rule' && entry.changedBy.name === rule.name);
      if (histories.length > 1) throw new Error('The account ' + account.name + ' has ' + histories.length + ' changes made by the rule "' + rule.name + '"; the screen cannot say which one matched it.');
      if (!ruleMatchHolds(account, rule.match)) return null;
      const evidence = (rule.match ?? []).map((entry) => entry.field + ' = ' + String(entry.value)).join(', ');
      return {
        kind: check.kind,
        recordId: histories[0]?.id ?? account.id,
        because: account.name + ' meets the rule "' + rule.name + '" (' + (evidence || 'no match values') + '), the rule that made the error.',
      };
    }
    // E15: a plant the records link under the carried parent, a similar name with no link, and
    // a site named with no proven link at all. Each is read from the account's own parent link.
    case 'sibling-of-carried-parent': {
      const {record: parent} = carriedParameter(input);
      return account.parentId === parent.id
        ? {kind: check.kind, recordId: account.id, because: account.name + ' sits under ' + String(parent.name) + ' on the record.'}
        : null;
    }
    case 'similar-name-to-carried-parent': {
      const {record: parent} = carriedParameter(input);
      const wanted = norm(String(parent.name)).split(' ')[0] ?? '';
      return wanted && account.parentId === null && account.normalizedName.split(' ')[0] === wanted
        ? {kind: check.kind, recordId: account.id, because: account.name + ' shares the leading word "' + wanted + '" with ' + String(parent.name) + ' and no record links it.'}
        : null;
    }
    case 'unlinked-plant': {
      const {record: parent} = carriedParameter(input);
      return account.parentId !== null && account.parentId !== parent.id
        ? {kind: check.kind, recordId: account.id, because: account.name + ' is linked to another account (' + (input.tenant.accountById(input.tenantId, account.parentId)?.name ?? account.parentId) + '), not to ' + String(parent.name) + '.'}
        : null;
    }
    default:
      return null;
  }
}

// Whether a policy check fires on a resolved rep (N01): a rep is in the rollup when an open
// opportunity is owned by them, and missing with the reason the records give when none is.
function userCheck(input: ScreenStageInput, check: ScreenCheck, user: User): FiredCheck | null {
  switch (check.kind) {
    case 'absent-from-rollup': {
      const open = input.tenant.opportunities(input.tenantId).filter((opportunity) => opportunity.ownerUserId === user.id && opportunity.open);
      if (open.length) return null;
      const because = user.active
        ? user.name + ' owns no open opportunity, so they do not appear in the rollup.'
        : user.name + ' owns no open opportunity and their user record is inactive.';
      return {kind: check.kind, recordId: user.id, because};
    }
    default:
      return null;
  }
}

const ownerRegion = (tenant: TenantSource, tenantId: string, userId: string): string | null => tenant.userById(tenantId, userId)?.region ?? null;

// The active region-owner rules that apply to an account. A rule that carries its condition as
// values (`match`) applies where every value holds on the account; a rule that states its
// condition only in words applies by its owner's region, as the Phase 1 rules are read.
export const regionOwnerRulesFor = (tenant: TenantSource, tenantId: string, account: Account): RoutingRule[] =>
  tenant.routingRules(tenantId).filter((rule) => rule.active && rule.assigns.kind === 'region-owner' && (rule.match
    ? rule.match.every((entry) => ((account as unknown as Record<string, unknown>)[entry.field] ?? null) === (entry.value ?? null))
    : ownerRegion(tenant, tenantId, rule.ownerUserId) === account.region));

const ownedAccounts = (tenant: TenantSource, tenantId: string, userId: string): number =>
  tenant.accounts(tenantId).filter((account) => account.ownerUserId === userId).length;

const tenantUsers = (tenant: TenantSource, tenantId: string): readonly User[] => {
  // The source has no users() read; the owners a job consults are reached through the accounts.
  const seen = new Map<string, User>();
  for (const account of tenant.accounts(tenantId)) {
    const owner = account.ownerUserId ? tenant.userById(tenantId, account.ownerUserId) : null;
    if (owner) seen.set(owner.id, owner);
  }
  for (const account of tenant.accounts(tenantId)) {
    const parent = account.parentId ? tenant.parentOf(tenantId, account.id) : null;
    const owner = parent?.ownerUserId ? tenant.userById(tenantId, parent.ownerUserId) : null;
    if (owner) seen.set(owner.id, owner);
  }
  return [...seen.values()];
};

// A policy check keyed by the row's own domain or email, run before the identity gate: a
// suppressed company with no CRM account is still excluded (review L6).
function rowCheck(input: CandidateScreenInput, check: ScreenCheck, table: CandidateTable, row: {cells: string[]}): FiredCheck | null {
  if (check.kind !== 'suppression') return null;
  const source = input.policy.candidates;
  const matches = check.match ?? ['domain', 'email'];
  if (!matches.some((key) => key !== 'account')) return null;
  const domain = cell(table, row, source.columns.domain).toLowerCase();
  const email = cell(table, row, source.columns.email).toLowerCase();
  const list = input.tenant.suppressionsMatching(input.tenantId, {...(domain ? {domain} : {}), ...(email ? {email} : {})})[0];
  if (!list) return null;
  const what = domain && list.domains.some((entry) => entry.toLowerCase() === domain) ? domain : email;
  return {kind: check.kind, recordId: list.id, because: what + ' is on the suppression list "' + list.name + '".'};
}

// Whether a policy check fires on a resolved lead.
function leadCheck(input: CandidateScreenInput, check: ScreenCheck, table: CandidateTable, row: {cells: string[]}, lead: Lead): FiredCheck | null {
  const {tenant, tenantId, policy} = input;
  const source = policy.candidates;
  const activities = tenant.activitiesOf(tenantId, lead.id);
  switch (check.kind) {
    case 'untouched':
      return activities.length === 0 ? {kind: check.kind, recordId: lead.id, because: lead.company + ' has no activity of any kind; it was never worked.'} : null;
    case 'missing-writeback':
      return activities.length > 0 && lead.firstTouch === null
        ? {kind: check.kind, recordId: lead.id, because: 'Activity was recorded for ' + lead.company + ' but the CRM first touch is empty.'} : null;
    case 'wrong-queue': {
      const changes = tenant.fieldHistoryOf(tenantId, lead.id).filter((entry) => entry.field === 'queue');
      const latest = changes.at(-1);
      if (!latest) return null;
      const expected = lead.region + '-inbound';
      return String(latest.newValue) !== expected
        ? {kind: check.kind, recordId: latest.id, because: 'The queue change sent ' + lead.company + ' to ' + String(latest.newValue) + ' instead of ' + expected + '.'} : null;
    }
    case 'misrouted': {
      const locations = source.kind === 'material-table' ? source.locations : undefined;
      if (!locations) return null;
      const plant = cell(table, row, locations.plant);
      const billing = cell(table, row, locations.billing);
      return plant && billing && plant !== billing
        ? {kind: check.kind, recordId: lead.id, because: 'The handoff routed on ' + billing + ' but the plant is in ' + plant + '.'} : null;
    }
    default:
      return null;
  }
}

// --------------------------------------------------------------------------------- rows

// ADR 0015's own example: a screen whose candidates are the union of the accounts the records
// link to the carried item and the rows the material names. The material rows are resolved first,
// so a record both sets name is one candidate, not two: the dedup is by record, never by position.
async function withLinkedChildren(input: CandidateScreenInput, source: Extract<CandidateSource, {kind: 'children-and-material'}>): Promise<CandidateTable> {
  const base = selectCandidateTable(input.material, source);
  const {record} = carriedParameter(input);
  const parentId = String(record.id);
  const existing = new Set<string>();
  for (const raw of base.records) {
    if (raw.blank) continue;
    const identity = await resolveIdentity(input, source, base, raw);
    if (identity.account) existing.add(identity.account.id);
  }
  const records = [...base.records];
  const nameAt = base.at.get(source.columns.name.toLowerCase())!;
  const domainAt = source.columns.domain ? base.at.get(source.columns.domain.toLowerCase()) : undefined;
  let line = 1_000_000;
  for (const child of input.tenant.childrenOf(input.tenantId, parentId)) {
    if (existing.has(child.id)) continue;
    const cells = base.header.map(() => '');
    cells[nameAt] = child.name;
    if (domainAt !== undefined && child.domain !== null) cells[domainAt] = child.domain;
    records.push({cells, line: line++, blank: false});
    existing.add(child.id);
  }
  return {...base, records};
}

export type CandidateScreenInput = Omit<ScreenStageInput, 'policy'> & {policy: CandidateScreenPolicy};
async function candidateScreenRows(input: CandidateScreenInput): Promise<ScreenStageResult> {
  const {policy} = input;
  const source = policy.candidates;
  // A carried parameter is checked once, before any row is read, so a part of the wrong count
  // stops the stage with its reason rather than deciding every row from the first item.
  if (policy.carried) carriedParameter(input);
  const table = source.kind === 'children-and-material' ? await withLinkedChildren(input, source) : selectCandidateTable(input.material, policy.candidates);
  const columns = [source.columns.name, source.columns.domain, source.columns.city, source.columns.contact, source.columns.email, source.columns.owner, source.columns.flag, source.columns.record]
    .filter((name): name is string => typeof name === 'string');
  const fields = [...columns, 'Disposition', 'Reason'];

  // A ledger key must be unique (a hand-off counts the rows it selects): a name that appears
  // more than once takes its line with it, so two records are two rows.
  const nameCount = new Map<string, number>();
  for (const record of table.records) {
    if (record.blank) continue;
    const value = cell(table, record, source.columns.name);
    nameCount.set(value, (nameCount.get(value) ?? 0) + 1);
  }
  const keyOf = (name: string, line: number): string => ((nameCount.get(name) ?? 0) > 1 ? name + ' (line ' + line + ')' : name);

  const rows: ScreenRow[] = [];
  for (const [index, raw] of table.records.entries()) {
    const name = cell(table, raw, source.columns.name);
    // A blank record is a row, can't check, with the line as its reason: it is counted, never
    // dropped (review H2).
    if (raw.blank) {
      const reason = 'The record is empty (line ' + raw.line + ').';
      rows.push({
        index,
        key: '(empty record, line ' + raw.line + ')',
        cells: [...columns.map(() => ''), policy.cantCheck, reason],
        sources: [table.materialId],
        disposition: policy.cantCheck,
        reason,
        receipts: [{sourceId: table.materialId, recordId: table.materialId + '#' + raw.line, excerpt: 'empty record'}],
        by: CODE,
        checks: [],
        decidingRecordIds: [],
        identity: 'unresolved',
      });
      continue;
    }
    const identity = await resolveIdentity(input, source, table, raw);
    const fired: FiredCheck[] = [];
    // A check keyed by the row itself runs whatever the identity gate decides.
    for (const check of policy.checks) {
      const hit = rowCheck(input, check, table, raw);
      if (hit) fired.push(hit);
    }
    // Wave 2, W4 (N07): the checks a reconciliation screen fires on the record its row is about.
    for (const check of policy.checks) {
      const hit = structuralCheck(input, check, table, raw);
      if (hit) fired.push(hit);
    }
    if (identity.account) {
      for (const check of policy.checks) {
        const hit = accountCheck(input, check, table, raw, identity.account);
        if (hit) fired.push(hit);
      }
    } else if (identity.lead) {
      for (const check of policy.checks) {
        const hit = leadCheck(input, check, table, raw, identity.lead);
        if (hit) fired.push(hit);
      }
    } else if (identity.user) {
      for (const check of policy.checks) {
        const hit = userCheck(input, check, identity.user);
        if (hit) fired.push(hit);
      }
    }
    const all = [...identity.checks, ...fired];
    // The first policy check that fired decides the disposition; an unresolved identity with no
    // policy rule is can't check, and a settled one with no rule takes the fallback.
    const rule = policy.checks.find((check) => all.some((hit) => hit.kind === check.kind));
    const disposition = rule?.disposition ?? (identity.status === 'unresolved' ? policy.cantCheck : policy.fallback);
    const deciding = rule ? all.filter((hit) => hit.kind === rule.kind) : all;
    const because = deciding.map((hit) => hit.because).filter(Boolean).join(' ');
    const reason = (because || (identity.status === 'unresolved'
      ? (source.record === 'user' ? 'The row could not be resolved to one rep.' : 'The row could not be resolved to one account.')
      : (source.record === 'user' ? 'The rep appears in the rollup.' : 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.'))).trim();
    const decidingRecordIds = [...new Set(all.flatMap((hit) => (hit.recordId ? [hit.recordId] : [])))];
    // The record the row is about in the tenant, when the candidate list names it: the row's
    // own enrollment in the sequence it went out on. A later stage works on exactly that record
    // (ADR 0015), so the row cites it beside the records the checks fired on.
    const about = cell(table, raw, source.columns.record);
    const receipts: Receipt[] = [
      {sourceId: table.materialId, recordId: table.materialId + '#' + raw.line, excerpt: name},
      ...(about ? [{sourceId: 'tenant', recordId: about} as Receipt] : []),
      ...decidingRecordIds.map((recordId) => ({sourceId: 'tenant', recordId})),
      // A comparison the decision model made is receipted with the model and its score (L2).
      ...all.flatMap((hit) => (hit.receipt ? [hit.receipt] : [])),
    ];
    rows.push({
      index,
      key: keyOf(name, raw.line),
      cells: [...columns.map((column) => cell(table, raw, column)), disposition, reason],
      sources: [table.materialId, 'tenant'],
      disposition,
      reason,
      receipts,
      by: deciding.find((hit) => hit.decidedBy)?.decidedBy ?? CODE,
      checks: [...new Set(all.map((hit) => hit.kind))],
      decidingRecordIds,
      identity: identity.status,
    });
  }

  // The outcomes the ledger can tally, in policy order, each with its tone.
  const labels: string[] = [];
  for (const check of policy.checks) if (!labels.includes(check.disposition)) labels.push(check.disposition);
  for (const label of [policy.fallback, policy.cantCheck]) if (!labels.includes(label)) labels.push(label);
  const outcomes = labels.map((label) => ({label, tone: DISPOSITION_TONE[label as keyof typeof DISPOSITION_TONE]}));
  const tally = outcomes.map((outcome) => ({outcome: outcome.label, count: rows.filter((row) => row.disposition === outcome.label).length})).filter((entry) => entry.count > 0);
  // The ledger's total is every record the material holds; the rows are one per record.
  return {rows, materialId: table.materialId, total: table.records.length, fields, outcomes, tally};
}

// ------------------------------------------------------------------- field facts (P4-D D3)

// A fact the ledger's own rows establish, for a job whose criteria name it: the rows the same
// matching error could affect, and the relationships that still need verification.
export type ScreenFieldFinding = 'affected-rows' | 'unverified-links';

export function screenFieldValue(finding: ScreenFieldFinding, screen: ScreenStageResult, tenant: TenantSource, tenantId: string, sample: ReadonlySet<string> = new Set()): {value: string; receipts: Receipt[]} | null {
  // E04: the other rows the same matching error could affect, read off the rows the carried rule
  // matched but excluding the rows the investigation already covered (the records its own timeline
  // cites). Every affected row is a receipt, so the value rests on the ledger's own rows.
  if (finding === 'affected-rows') {
    const affected = screen.rows.filter((candidate) => candidate.checks.includes('matched-by-carried-rule')
      && !candidate.decidingRecordIds.some((recordId) => sample.has(recordId)));
    const receipts: Receipt[] = affected.flatMap((candidate) => candidate.receipts.filter((receipt) => receipt.sourceId === 'tenant'));
    if (!affected.length) return null;
    return {value: affected.length + ' other row(s) the same error could affect: ' + affected.map((candidate) => candidate.key).join(', ') + '.', receipts};
  }
  // E15: the relationships that still need verification, read off the rows with no proven link.
  const unverified = screen.rows.filter((candidate) => candidate.checks.includes('unlinked-plant') || candidate.checks.includes('similar-name-to-carried-parent'));
  const receipts: Receipt[] = unverified.flatMap((candidate) => candidate.receipts.filter((receipt) => receipt.sourceId === 'tenant'));
  if (!unverified.length) return null;
  return {value: unverified.map((candidate) => candidate.key + ' — ' + candidate.reason).join(' '), receipts};
}

// ----------------------------------------------------------- exceptions: a person for each row (T07)
//
// The rows a stage's `exceptions` rule names get a person and a next action, each read from that
// row's own records (review M4). The rule says which dispositions are consequential and which
// recurs, with the line of the material that says it recurs. Code never infers a recurrence from
// a check's name, and never invents a person: a row whose records name none is returned open, with
// the people its own records name, for the runtime to ask the operator about.

export interface ExceptionEntry {
  row: ScreenRow;
  // The material line the recurrence rests on, when this row's disposition recurs and the line is
  // in the material.
  recurrence: {line: string; receipts: Receipt[]} | null;
  // Who the records name for the row; null when they name no one.
  person: {name: string; value: string; receipts: Receipt[]} | null;
  // When person is null: the people the row's own records name, each with why.
  options: {userId: string; name: string; why: string}[];
  // The next action, worded from the row's check and the records it cites.
  action: {value: string; receipts: Receipt[]};
}

export interface ExceptionsReading {
  entries: ExceptionEntry[];
  // The rows the rule does not cover, each with its outcome.
  left: ScreenRow[];
  // True when the rule names a recurring disposition, a row has it, and no material states it.
  recurrenceNotStated: boolean;
  // The screen's own row receipts, for a record that there is no exception to assign.
  screenReceipts: Receipt[];
}

const squeeze = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();
const clipText = (text: string, max: number): string => (text.length > max ? text.slice(0, max - 1) + '…' : text);

export function screenExceptions(screen: ScreenStageResult, rule: ScreenExceptions, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): ExceptionsReading {
  const rules = tenant.routingRules(tenantId);
  // The material line that states the recurrence, exactly as the operator's own material holds it.
  const wanted = squeeze(rule.recurring.line);
  const stating = material.filter((item) => squeeze(item.text).includes(wanted));
  const recurrenceReceipts: Receipt[] = stating.map((item) => ({sourceId: item.id, recordId: item.id, excerpt: clipText(rule.recurring.line, 300)}));
  const covered = screen.rows.filter((row) => rule.consequential.includes(row.disposition as ScreenExceptions['consequential'][number]));
  const entries = covered.map((row): ExceptionEntry => {
    const accounts = [...new Set(row.decidingRecordIds)].flatMap((recordId) => {
      const account = tenant.accountById(tenantId, recordId);
      return account ? [account] : [];
    });
    const account = accounts.length === 1 ? accounts[0]! : null;
    const kind = row.checks.find((check) => check === 'owner-unowned' || check === 'owner-departed' || check === 'owner-wrong-region');
    const owner = account?.ownerUserId ? tenant.userById(tenantId, account.ownerUserId) : null;
    // The rule that assigns the row's account: the one the row itself cites, or the one
    // region-owner rule that covers its region. Several, or none, name no one.
    const cited = rules.filter((candidate) => candidate.assigns.kind === 'region-owner' && row.decidingRecordIds.includes(candidate.id));
    const covering = account ? regionOwnerRulesFor(tenant, tenantId, account) : [];
    const assigning = cited.length === 1 ? cited[0]! : cited.length === 0 && covering.length === 1 ? covering[0]! : null;
    const ruleOwner = assigning ? tenant.userById(tenantId, assigning.ownerUserId) : null;
    const reachable = ruleOwner !== null && ruleOwner.active ? ruleOwner : null;
    const recurs = row.disposition === rule.recurring.disposition && row.checks.includes(rule.recurring.check);
    const recurrence = recurs && stating.length ? {line: rule.recurring.line, receipts: recurrenceReceipts} : null;
    const personOf = assigning && reachable
      ? {
        name: reachable.name,
        value: row.key + ' — ' + reachable.name + ', owner of the routing rule "' + assigning.name + '".',
        receipts: [{sourceId: 'tenant', recordId: assigning.id, field: 'ownerUserId'}, {sourceId: 'tenant', recordId: reachable.id}] as Receipt[],
      }
      : null;
    // The people the row's own records name: its current owner and that owner's manager, and the
    // owners of the several rules that could assign it.
    const options: {userId: string; name: string; why: string}[] = [];
    if (!personOf) {
      if (owner) options.push({userId: owner.id, name: owner.name, why: 'the account\'s owner' + (owner.active ? '' : ', departed')});
      const manager = owner?.managerUserId ? tenant.userById(tenantId, owner.managerUserId) : null;
      if (manager && owner) options.push({userId: manager.id, name: manager.name, why: 'manager of ' + owner.name});
      for (const candidate of cited.length > 1 ? cited : covering.length > 1 ? covering : []) {
        const candidateOwner = tenant.userById(tenantId, candidate.ownerUserId);
        if (candidateOwner) options.push({userId: candidateOwner.id, name: candidateOwner.name, why: 'owner of the routing rule "' + candidate.name + '"'});
      }
    }
    const rowReceipts = row.receipts.filter((receipt) => receipt.sourceId === 'tenant' || receipt.sourceId === screen.materialId);
    const ruleReceipts: Receipt[] = assigning ? [{sourceId: 'tenant', recordId: assigning.id}] : [];
    let value: string;
    if (kind === 'owner-unowned') {
      value = row.key + ' — Fix the routing rule' + (assigning ? ' "' + assigning.name + '"' : '') + ': it leaves unowned records' + (account ? ' in ' + account.region : '') + (reachable ? ', the region ' + reachable.name + ' covers' : '') + '.';
    } else if (kind === 'owner-departed' && owner) {
      value = row.key + ' — Reassign it from ' + owner.name + ', who has departed' + (assigning ? ', under the routing rule "' + assigning.name + '"' : '') + '.';
    } else if (kind === 'owner-wrong-region' && owner && account) {
      value = row.key + ' — Reassign it from ' + owner.name + ', who works ' + owner.region + ' while the account is in ' + account.region + (assigning ? ', under the routing rule "' + assigning.name + '"' : '') + '.';
    } else {
      value = row.key + ' — Resolve the ' + row.disposition + ': ' + row.reason;
    }
    if (recurrence) value += ' The material says: "' + recurrence.line + '".';
    return {
      row, recurrence, person: personOf, options,
      action: {value: clipText(value, 600), receipts: [...rowReceipts, ...ruleReceipts, ...(recurrence?.receipts ?? [])].slice(0, 20)},
    };
  });
  const recurrenceNotStated = entries.some((entry) => entry.row.disposition === rule.recurring.disposition && entry.row.checks.includes(rule.recurring.check)) && stating.length === 0;
  return {
    entries,
    left: screen.rows.filter((row) => !covered.includes(row)),
    recurrenceNotStated,
    screenReceipts: screen.rows.flatMap((row) => row.receipts.filter((receipt) => receipt.sourceId === screen.materialId).slice(0, 1)).slice(0, 20),
  };
}

// ------------------------------------------------------------------ new screen kinds (wave 2, W1)
//
// The screen policy is a union: the candidate-row screen above, and the kinds below. `screenRows`
// narrows and delegates, so every existing config is still the candidate screen.

// A table found by the columns the policy names, as selectCandidateTable finds a candidate list.
function tableWithColumns(material: readonly JobMaterial[], columns: readonly string[]): {materialId: string; header: string[]; records: CandidateRecord[]; at: Map<string, number>} {
  const wanted = columns.map((column) => column.toLowerCase());
  for (const item of material) {
    const table = parseTable(item);
    if (!table) continue;
    const at = new Map<string, number>();
    table.header.forEach((name, index) => at.set(name.trim().toLowerCase(), index));
    if (!wanted.every((name) => at.has(name))) continue;
    const all = parseRecords(item.text.replace(/^\uFEFF/, ''), table.delimiter);
    const headerAt = all.findIndex((record) => record.cells.some((cell) => cell.trim()));
    const records = all.slice(headerAt + 1).map((record): CandidateRecord => {
      const cells = record.cells.map((cell) => cell.trim());
      while (cells.length < table.header.length) cells.push('');
      return {cells: cells.slice(0, table.header.length), line: record.line, blank: !record.cells.some((cell) => cell.trim())};
    });
    return {materialId: item.id, header: table.header, records, at};
  }
  throw new Error('No attached table has the columns ' + columns.join(', ') + '.');
}

const cellOf = (table: {at: Map<string, number>}, row: {cells: string[]}, column: string | undefined): string => {
  if (column === undefined) return '';
  const index = table.at.get(column.toLowerCase());
  return index === undefined ? '' : (row.cells[index] ?? '').trim();
};

const tallyOf = (rows: readonly ScreenRow[]): {outcome: string; count: number}[] => {
  const labels = [...new Set(rows.map((row) => row.disposition))];
  return labels.map((outcome) => ({outcome, count: rows.filter((row) => row.disposition === outcome).length})).filter((entry) => entry.count > 0);
};

const outcomesOf = (rows: readonly ScreenRow[]): {label: string; tone: 'clear' | 'hold' | 'unknown'}[] =>
  [...new Set(rows.map((row) => row.disposition))].map((label) => ({label, tone: DISPOSITION_TONE[label as keyof typeof DISPOSITION_TONE]}));

// A03: split the run's target records into missing, duplicate and correct. A missing row is a
// record the run's log says it wrote and the record does not hold; a duplicate row is a record with
// two tasks under the same key. The row cites the record the run wrote, the log entry and the tasks.
function runSplitRows(input: ScreenStageInput, policy: RunSplitPolicy): ScreenStageResult {
  const {tenant, tenantId} = input;
  const columns = [policy.columns.name, policy.columns.domain, policy.columns.record].filter((name): name is string => typeof name === 'string');
  const table = tableWithColumns(input.material, columns);
  const rows: ScreenRow[] = [];
  for (const [index, raw] of table.records.entries()) {
    const name = cellOf(table, raw, policy.columns.name);
    const recordId = cellOf(table, raw, policy.columns.record);
    const account = recordId ? tenant.accountById(tenantId, recordId) : null;
    if (raw.blank || !account) {
      const reason = raw.blank ? 'The record is empty (line ' + raw.line + ').' : 'The run names ' + recordId + ', which is not a record the tenant holds.';
      rows.push({index, key: name || '(empty record, line ' + raw.line + ')', cells: [...columns.map((column) => cellOf(table, raw, column)), policy.cantCheck, reason], sources: [table.materialId], disposition: policy.cantCheck, reason, receipts: [{sourceId: table.materialId, recordId: table.materialId + '#' + raw.line, excerpt: name}], by: CODE, checks: [], decidingRecordIds: [], identity: 'unresolved'});
      continue;
    }
    // The write the run meant to make and did not land: a log entry for this record's own id whose
    // output is not the value the record now holds. Exactly one, or the row is not a missing one;
    // more than one leaves two writes unaccounted for, so the stage stops rather than mislabelling
    // the record correct.
    const logs = tenant.transformationsFor(tenantId, account.id).filter((entry) => entry.field === policy.field && String((account as unknown as Record<string, unknown>)[entry.field] ?? '') !== String(entry.output ?? ''));
    if (logs.length > 1) throw new Error('The record ' + account.name + ' has ' + logs.length + ' writes the run meant to make and did not land; exactly one is required.');
    // The tasks of this record: the only key the records support is the record the write was for.
    // A duplicate is exactly two tasks; more stops the stage, as the repair's own rule does.
    const tasks = tenant.workItems(tenantId).filter((entry) => entry.recordId === account.id);
    if (tasks.length > 2) throw new Error('The record ' + account.name + ' has ' + tasks.length + ' tasks; the duplicate pair is exactly two.');
    const decided = logs.length === 1 ? 'missing' : tasks.length === 2 ? 'duplicate' : 'correct';
    const disposition = decided === 'missing' ? policy.missing : decided === 'duplicate' ? policy.duplicate : policy.correct;
    const receipts: Receipt[] = [{sourceId: 'tenant', recordId: account.id}, ...logs.map((entry) => ({sourceId: 'tenant', recordId: entry.id})), ...tasks.map((entry) => ({sourceId: 'tenant', recordId: entry.id}))];
    const reason = decided === 'missing'
      ? 'The run meant to set ' + policy.field + ' to ' + String(logs[0]!.output) + ', and the record does not hold it.'
      : decided === 'duplicate'
        ? account.name + ' has ' + tasks.length + ' tasks for the same record: ' + tasks.map((entry) => entry.name + ' (' + entry.id + ')').join(', ') + '.'
        : account.name + ' holds the value the run wrote and has one task.';
    rows.push({index, key: name, cells: [...columns.map((column) => cellOf(table, raw, column)), disposition, reason], sources: [table.materialId, 'tenant'], disposition, reason, receipts, by: CODE, checks: [], decidingRecordIds: receipts.map((receipt) => receipt.recordId!).filter(Boolean), identity: 'settled'});
  }
  return {rows, materialId: table.materialId, total: table.records.length, fields: [...columns, 'Disposition', 'Reason'], outcomes: outcomesOf(rows), tally: tallyOf(rows)};
}

// M09: compare the published list with the request. The published list is the change stage's
// readback, by place; a row matches, is a discrepancy the account's contest explains, or is one it
// does not.
function comparisonRows(input: ScreenStageInput, policy: ComparisonPolicy): ScreenStageResult {
  const {tenant, tenantId} = input;
  const columns = [policy.columns.name, policy.columns.region, policy.columns.owner, policy.columns.record];
  const table = tableWithColumns(input.material, columns);
  // The published list is the stage's own carried `published` part: the places the change stage's
  // last readback read, write places and control places alike (ADR 0015). The comparison never
  // re-reads the records.
  const part = input.carried?.get('published');
  if (!part) throw new Error('The comparison carried no published part.');
  const published = new Map(part.items.map((item) => {
    const [object, recordId, ...rest] = item.itemId.split(':');
    return [recordId + '\u0000' + rest.join(':'), item.value];
  }));
  const rows: ScreenRow[] = [];
  for (const [index, raw] of table.records.entries()) {
    const name = cellOf(table, raw, policy.columns.name);
    const recordId = cellOf(table, raw, policy.columns.record);
    const account = recordId ? tenant.accountById(tenantId, recordId) : null;
    if (raw.blank || !account) {
      const reason = raw.blank ? 'The record is empty (line ' + raw.line + ').' : 'The request names ' + recordId + ', which is not a record the tenant holds.';
      rows.push({index, key: name || '(empty record, line ' + raw.line + ')', cells: [...columns.map((column) => cellOf(table, raw, column)), policy.cantCheck, reason], sources: [table.materialId], disposition: policy.cantCheck, reason, receipts: [{sourceId: table.materialId, recordId: table.materialId + '#' + raw.line, excerpt: name}], by: CODE, checks: [], decidingRecordIds: [], identity: 'unresolved'});
      continue;
    }
    const wantedRegion = cellOf(table, raw, policy.columns.region);
    const wantedOwner = cellOf(table, raw, policy.columns.owner);
    const publishedRegion = String(published.get(account.id + '\u0000' + policy.published.region) ?? '');
    const publishedOwnerId = String(published.get(account.id + '\u0000' + policy.published.owner) ?? '');
    const publishedOwner = publishedOwnerId ? tenant.userById(tenantId, publishedOwnerId)?.name ?? publishedOwnerId : '';
    const matches = publishedRegion === wantedRegion && publishedOwner === wantedOwner;
    // The contest names the account and the requested region; exactly one, or none.
    const contests = tenant.contestsOf(tenantId, account.id).filter((entry) => entry.requestedRegion === wantedRegion);
    if (contests.length > 1) throw new Error('The account ' + account.name + ' has ' + contests.length + ' contests of the move to ' + wantedRegion + '; exactly one is required.');
    const contest = contests[0] ?? null;
    // A contest explains a discrepancy only when its owner is the account's regional owner.
    const contestOwner = contest ? tenant.userById(tenantId, contest.ownerUserId) : null;
    const explains = contest !== null && contestOwner !== null && contestOwner.region === account.region;
    const disposition = matches ? policy.matches : explains ? policy.explained : policy.unexplained;
    const reason = matches
      ? 'The published list shows ' + publishedRegion + ' under ' + publishedOwner + ', as the request asked.'
      : explains && contestOwner
        ? 'The published list shows ' + publishedRegion + ' under ' + publishedOwner + '; the contest by ' + contestOwner.name + ' explains it.'
        : 'The published list shows ' + publishedRegion + ' under ' + publishedOwner + ', and no contest explains it.';
    // The row cites the carried items it read — the account's published places — beside the record
    // it is about and the contest that explains a discrepancy.
    const places: Receipt[] = part.items
      .filter((item) => item.itemId.split(':')[1] === account.id)
      .map((item) => ({sourceId: 'crm-sandbox', recordId: item.itemId}));
    const receipts: Receipt[] = [{sourceId: 'tenant', recordId: account.id}, ...places, ...(explains && contest && contestOwner ? [{sourceId: 'tenant', recordId: contest.id}, {sourceId: 'tenant', recordId: contestOwner.id}] : [])];
    rows.push({index, key: name, cells: [...columns.map((column) => cellOf(table, raw, column)), disposition, reason], sources: [table.materialId, 'tenant'], disposition, reason, receipts, by: CODE, checks: [], decidingRecordIds: receipts.map((receipt) => receipt.recordId!).filter(Boolean), identity: 'settled'});
  }
  return {rows, materialId: table.materialId, total: table.records.length, fields: [...columns, 'Disposition', 'Reason'], outcomes: outcomesOf(rows), tally: tallyOf(rows)};
}

// The screen engine's entry: the candidate-row screen, or one of the new kinds.
export async function screenRows(input: ScreenStageInput): Promise<ScreenStageResult> {
  if (isRunSplitPolicy(input.policy)) return runSplitRows(input, input.policy);
  if (isFieldRequestPolicy(input.policy)) return fieldRequestRows(input, input.policy);
  if (isTerritoryRequestPolicy(input.policy)) return territoryRequestRows(input, input.policy);
  if (isComparisonPolicy(input.policy)) return comparisonRows(input, input.policy);
  return candidateScreenRows({...input, policy: input.policy});
}

// A02: triage requests for fields, views and reports. Each request row is about one field's metadata
// record; the disposition is decided from the records the field touches — its intended field, a
// field that already points to it, and its writers.
function fieldRequestRows(input: ScreenStageInput, policy: FieldRequestPolicy): ScreenStageResult {
  const {tenant, tenantId} = input;
  const columns = [policy.columns.request, policy.columns.record, policy.columns.field, policy.columns.decision];
  const table = tableWithColumns(input.material, columns);
  const rows: ScreenRow[] = [];
  const servesDecision = (object: string, field: string, decision: string) =>
    tenant.fieldConsumersOf(tenantId, object, field).find((consumer) => consumer.decision !== undefined && consumer.decision.toLowerCase() === decision.toLowerCase()) ?? null;
  for (const [index, raw] of table.records.entries()) {
    const request = cellOf(table, raw, policy.columns.request);
    const fieldId = cellOf(table, raw, policy.columns.field);
    const metadata = fieldId ? tenant.fieldMetadata(tenantId).find((entry) => entry.id === fieldId) ?? null : null;
    if (raw.blank || !metadata) {
      const reason = raw.blank ? 'The request is empty (line ' + raw.line + ').' : 'The request names ' + fieldId + ', which is not a field-metadata record.';
      rows.push({index, key: request || '(empty record, line ' + raw.line + ')', cells: [...columns.map((column) => cellOf(table, raw, column)), policy.cantCheck, reason], sources: [table.materialId], disposition: policy.cantCheck, reason, receipts: [{sourceId: table.materialId, recordId: table.materialId + '#' + raw.line, excerpt: request}], by: CODE, checks: [], decidingRecordIds: [], identity: 'unresolved'});
      continue;
    }
    const object = String((metadata as unknown as Record<string, unknown>)[policy.metadata.object] ?? '');
    const field = String((metadata as unknown as Record<string, unknown>)[policy.metadata.field] ?? '');
    const decision = cellOf(table, raw, policy.columns.decision);
    const intended = (metadata as unknown as Record<string, unknown>)[policy.metadata.intendedField];
    const consumer = servesDecision(object, field, decision);
    const departed = tenant.fieldWritersOf(tenantId, object, field).find((entry) => entry.ownerUserId !== null && tenant.userById(tenantId, entry.ownerUserId)?.active === false) ?? null;
    let decided: 'retire' | 'repair' | 'small' | 'alternative' | 'cantCheck';
    let reason: string;
    let receipts: Receipt[];
    if (intended !== null && intended !== undefined) {
      // 1. Superseded.
      decided = 'retire';
      receipts = [{sourceId: 'tenant', recordId: metadata.id}];
      reason = object + '.' + field + ' is superseded: its metadata intends ' + String(intended) + ' instead, so it is retired.';
    } else if (consumer) {
      // 2-3. The requested field serves the decision.
      if (departed) {
        const owner = tenant.userById(tenantId, departed.ownerUserId!);
        const manager = owner?.managerUserId ? tenant.userById(tenantId, owner.managerUserId) : null;
        if (!owner || !manager || !manager.active) {
          // The manager must be active; otherwise the row is can't check, naming both.
          decided = 'cantCheck';
          receipts = [{sourceId: 'tenant', recordId: metadata.id}, {sourceId: 'tenant', recordId: departed.id}];
          reason = object + '.' + field + ' is written by ' + departed.name + ', whose owner ' + (owner?.name ?? String(departed.ownerUserId)) + ' has departed, and the manager ' + (manager ? manager.name : '(none)') + ' is not active; the source cannot be repaired.';
        } else {
          decided = 'repair';
          receipts = [{sourceId: 'tenant', recordId: metadata.id}, {sourceId: 'tenant', recordId: consumer.id}, {sourceId: 'tenant', recordId: departed.id}, {sourceId: 'tenant', recordId: manager.id}];
          reason = object + '.' + field + ' serves ' + decision + ' and is written by ' + departed.name + ', whose owner ' + owner.name + ' has departed; the source is repaired to ' + manager.name + '.';
        }
      } else {
        decided = 'small';
        receipts = [{sourceId: 'tenant', recordId: metadata.id}, {sourceId: 'tenant', recordId: consumer.id}];
        reason = object + '.' + field + ' serves ' + decision + ' and a small change makes it writable.';
      }
    } else {
      // 4. Another field's consumer states the decision.
      const alternatives = tenant.fieldMetadata(tenantId).flatMap((candidate) => {
        if (candidate.id === metadata.id) return [];
        const other = servesDecision(String(candidate.object ?? ''), String(candidate.field ?? ''), decision);
        return other ? [{metadata: candidate, consumer: other}] : [];
      });
      if (alternatives.length >= 1) {
        // 4. One or more other fields' consumers state the decision: the row is a workable
        // alternative, citing every such field's metadata record and its consumer.
        decided = 'alternative';
        receipts = alternatives.flatMap((alt) => [{sourceId: 'tenant', recordId: alt.metadata.id}, {sourceId: 'tenant', recordId: alt.consumer.id}]);
        const names = alternatives.map((alt) => String(alt.metadata.field));
        const list = names.length === 1 ? names[0]! : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]!;
        reason = object + '.' + field + ' does not serve ' + decision + '; ' + list + ' already serve' + (names.length === 1 ? 's' : '') + ' ' + decision + '; the requester can use ' + (names.length === 1 ? 'it' : names.length === 2 ? 'either' : 'any of them') + '.';
      } else {
        // 5. No field's consumer states the decision.
        decided = 'cantCheck';
        receipts = [{sourceId: 'tenant', recordId: metadata.id}];
        reason = 'no field\'s consumer serves ' + decision + '; a field with a new meaning is the business owner\'s decision';
      }
    }
    const disposition = decided === 'retire' ? policy.retire : decided === 'repair' ? policy.repair : decided === 'small' ? policy.small : decided === 'alternative' ? policy.alternative : policy.cantCheck;
    rows.push({index, key: request, cells: [...columns.map((column) => cellOf(table, raw, column)), disposition, reason], sources: [table.materialId, 'tenant'], disposition, reason, receipts, by: CODE, checks: [], decidingRecordIds: receipts.map((receipt) => receipt.recordId!).filter(Boolean), identity: 'settled'});
  }
  return {rows, materialId: table.materialId, total: table.records.length, fields: [...columns, 'Disposition', 'Reason'], outcomes: outcomesOf(rows), tally: tallyOf(rows)};
}

// M09: screen the row-level territory request — the additions, moves and inactive accounts, each
// with its reason. A regional owner's contest holds a move back; an account the request cannot
// resolve is can't check.
function territoryRequestRows(input: ScreenStageInput, policy: TerritoryRequestPolicy): ScreenStageResult {
  const {tenant, tenantId} = input;
  const columns = [policy.columns.name, policy.columns.domain, policy.columns.record, policy.columns.region, policy.columns.owner].filter((name): name is string => typeof name === 'string');
  const table = tableWithColumns(input.material, columns);
  const rows: ScreenRow[] = [];
  for (const [index, raw] of table.records.entries()) {
    const name = cellOf(table, raw, policy.columns.name);
    const recordId = cellOf(table, raw, policy.columns.record);
    const account = recordId ? tenant.accountById(tenantId, recordId) : null;
    if (raw.blank || !account) {
      const reason = raw.blank ? 'The record is empty (line ' + raw.line + ').' : 'The request names ' + recordId + ', which is not an account the tenant holds.';
      rows.push({index, key: name || '(empty record, line ' + raw.line + ')', cells: [...columns.map((column) => cellOf(table, raw, column)), policy.cantCheck, reason], sources: [table.materialId], disposition: policy.cantCheck, reason, receipts: [{sourceId: table.materialId, recordId: table.materialId + '#' + raw.line, excerpt: name}], by: CODE, checks: [], decidingRecordIds: [], identity: 'unresolved'});
      continue;
    }
    const requestedRegion = cellOf(table, raw, policy.columns.region);
    // The contest names the account and the requested region as fields. Exactly one, or the row
    // stops; a note that names no move is not a contest.
    const contests = tenant.contestsOf(tenantId, account.id).filter((entry) => entry.requestedRegion === requestedRegion);
    if (contests.length > 1) throw new Error('The account ' + account.name + ' has ' + contests.length + ' contests of the move to ' + requestedRegion + '; exactly one is required.');
    const contest = contests[0] ?? null;
    // A contest counts only when its owner is the account's regional owner; anyone else's contests
    // nothing.
    const contestOwner = contest ? tenant.userById(tenantId, contest.ownerUserId) : null;
    const regional = contestOwner !== null && contestOwner.region === account.region;
    const contested = contest !== null && regional && requestedRegion !== '' && requestedRegion !== account.region;
    // An inactive account is listed, not moved: the job's words name it beside the additions and
    // moves, and its row takes the policy's own disposition.
    const disposition = account.status === 'former customer' ? policy.inactive : contested ? policy.contested : policy.approved;
    const receipts: Receipt[] = [{sourceId: 'tenant', recordId: account.id}, ...(contested && contest && contestOwner ? [{sourceId: 'tenant', recordId: contest.id}, {sourceId: 'tenant', recordId: contestOwner.id}] : [])];
    const owner = contested && contestOwner ? contestOwner.name : 'the regional owner';
    const reason = contested
      ? account.name + ' is moving from ' + account.region + ' to ' + requestedRegion + ', and ' + owner + ' contests the move.'
      : account.name + ' moves to ' + requestedRegion + ' under ' + cellOf(table, raw, policy.columns.owner) + '.'
        + (contest && !regional ? ' A contest by ' + (contestOwner?.name ?? contest.ownerUserId) + ' does not count: they are not the account\'s regional owner.' : '');
    rows.push({index, key: name, cells: [...columns.map((column) => cellOf(table, raw, column)), disposition, reason], sources: [table.materialId, 'tenant'], disposition, reason, receipts, by: CODE, checks: [], decidingRecordIds: receipts.map((receipt) => receipt.recordId!).filter(Boolean), identity: 'settled'});
  }
  return {rows, materialId: table.materialId, total: table.records.length, fields: [...columns, 'Disposition', 'Reason'], outcomes: outcomesOf(rows), tally: tallyOf(rows)};
}

// ------------------------------------------------------- wave 2, W4: reconciliation rows (N07)
//
// The checks a screen fires on the record its row is about. N07 screens a period's reconciliation:
// each row names the reconciliation's own row record, and that record names the record a correction
// request would be raised against. A check fires when that record confirms the error the row is
// filed under; when it does not, the row is not an error; and when the record is gone from the
// tenant, `no-record-found` fires and the row is can't check. Nothing here reads the row's own
// claim as its answer: every check holds the record up against it.
const STRUCTURAL_CHECKS = new Set<ScreenCheckKind>([
  'unmapped-rep', 'orphan-plant', 'duplicate-expansion', 'ownerless-territory', 'vacant-seat-carrying-quota', 'no-record-found',
]);

// One value the reconciliation row recorded, as words. A value it does not state is empty.
const runValue = (run: Record<string, unknown>, field: string): string => {
  const values = Array.isArray(run.values) ? (run.values as {field: string; value: unknown}[]) : [];
  const entry = values.find((candidate) => candidate.field === field);
  return entry === undefined || entry.value === null || entry.value === undefined ? '' : String(entry.value);
};

// The record the row's reconciliation entry is about: the id it names among its recorded values.
// A row that names none is not a record-level correction request, so the check that says so fires.
const aboutRecord = (run: Record<string, unknown>): string => runValue(run, 'record');

export function structuralCheck(input: CandidateScreenInput, check: ScreenCheck, table: CandidateTable, row: {cells: string[]}): FiredCheck | null {
  if (!STRUCTURAL_CHECKS.has(check.kind)) return null;
  const {tenant, tenantId} = input;
  const source = input.policy.candidates;
  const named = cell(table, row, source.columns.record);
  if (!named) {
    return check.kind === 'no-record-found'
      ? {kind: check.kind, recordId: null, because: 'The row names no reconciliation record to raise a correction request from.'}
      : null;
  }
  const entry = recordsOfObject(tenant, tenantId, 'check-run').find((record) => record.id === named);
  if (!entry) {
    return check.kind === 'no-record-found'
      ? {kind: check.kind, recordId: null, because: 'The reconciliation record ' + named + ' is not in the tenant.'}
      : null;
  }
  const run = entry as unknown as Record<string, unknown>;
  const recordId = aboutRecord(run);
  // The record a correction request would be raised against, among the records these errors are
  // about. A record the tenant does not hold is the row the check cannot read, whatever the row is
  // filed under.
  const structural = recordId
    ? tenant.seatById(tenantId, recordId) ?? tenant.userById(tenantId, recordId) ?? tenant.accountById(tenantId, recordId) ?? tenant.opportunityById(tenantId, recordId) ?? tenant.routingRules(tenantId).find((candidate) => candidate.id === recordId) ?? null
    : null;
  const gone = (): FiredCheck | null => (check.kind === 'no-record-found'
    ? {kind: check.kind, recordId: entry.id, because: 'The reconciliation row names record ' + (recordId || '(none)') + ', which the tenant does not hold.'}
    : null);
  if (!structural) return gone();
  switch (check.kind) {
    case 'no-record-found':
      return null;
    case 'unmapped-rep': {
      const rep = tenant.userById(tenantId, recordId);
      if (!rep) return null;
      const mapped = tenant.repQuotasFor(tenantId, rep.id);
      return mapped.length === 0
        ? {kind: check.kind, recordId: rep.id, because: rep.name + ' has no quota mapping record, so the rep is unmapped.'}
        : null;
    }
    case 'orphan-plant': {
      const account = tenant.accountById(tenantId, recordId);
      if (!account) return null;
      const parent = account.parentId ? tenant.parentOf(tenantId, account.id) : null;
      return account.parentId !== null && parent === null
        ? {kind: check.kind, recordId: account.id, because: account.name + ' is a plant of ' + account.parentId + ', which the tenant does not hold.'}
        : null;
    }
    case 'duplicate-expansion': {
      const opportunity = tenant.opportunityById(tenantId, recordId);
      if (!opportunity) return null;
      const twin = tenant.opportunitiesOf(tenantId, opportunity.accountId).find((candidate) => candidate.id !== opportunity.id && candidate.open && norm(candidate.name) === norm(opportunity.name));
      return twin
        ? {kind: check.kind, recordId: twin.id, because: opportunity.name + ' is booked twice: ' + twin.id + ' is an open expansion under the same name.'}
        : null;
    }
    case 'ownerless-territory': {
      const rule = tenant.routingRules(tenantId).find((candidate) => candidate.id === recordId);
      if (!rule) return null;
      const owner = tenant.userById(tenantId, rule.ownerUserId);
      return owner === null || !owner.active
        ? {kind: check.kind, recordId: rule.id, because: 'The rule "' + rule.name + '" names no reachable owner, so the territory is ownerless.'}
        : null;
    }
    case 'vacant-seat-carrying-quota': {
      const seat = tenant.seatById(tenantId, recordId);
      if (!seat) return null;
      return seat.status === 'vacant' && seat.monthlyQuota > 0
        ? {kind: check.kind, recordId: seat.id, because: 'The seat is ' + seat.status + ' and still carries a monthly quota of ' + seat.monthlyQuota + '.'}
        : null;
    }
    default:
      return null;
  }
}
