// The records a change criterion names beyond the asset the change writes (finding F3).
//
// A `readback-matches` criterion such as E12's "for the previously affected cohort" or A09's "for
// the first resumed batch of intended records" is not met by the gate's readback of the one asset
// that was written: that readback proves the asset reads back at its new values, and nothing about
// the records the criterion names. This engine reads those records from the job's sandbox after
// the write, compares them with the values the write set wrote, and decides in code. The stage
// that checks the criterion opens a table of the records it read, with the receipts the criterion
// cites, so the canvas shows them and a wrong write leaves the criterion unmet with the ids at
// fault. No model reads a record, sets a value or decides a verdict.
import type {RecordsReadKind} from '../../src/contracts/stage-config.ts';
import type {Receipt} from '../../src/contracts/stream.ts';
import {WRITABLE_OBJECTS, type WritableObject} from '../sandbox.ts';
import type {TenantSource} from '../tenant/source.ts';
import type {Opportunity} from '../tenant/model.ts';
import type {JobSession} from '../runtime.ts';
import {audienceOf, mayBeContacted, suppressionOf} from './asset-companions.ts';

// The outcome a criterion takes from a read: whether the records agree with the written values,
// the sentence that says why, and the receipts of the records read, faulty ones first.
export interface RecordsReadResult {
  met: boolean;
  note: string;
  receipts: Receipt[];
}

interface ReadRow {
  cells: string[];
  reason?: string;
  receipts: Receipt[];
}

interface ReadTable {
  title: string;
  fields: string[];
  rows: ReadRow[];
}

interface Reading extends RecordsReadResult {
  table: ReadTable | null;
}

// The most receipts a criterion carries, and the most ids a note names before it counts the rest.
const MAX_EVIDENCE = 50;
const NAMED_IDS = 5;

const tenantReceipt = (recordId: string, field?: string): Receipt => ({sourceId: 'tenant', recordId, ...(field ? {field} : {})});

const named = (ids: readonly string[]): string => (ids.length <= NAMED_IDS ? ids.join(', ') : ids.slice(0, NAMED_IDS).join(', ') + ' and ' + (ids.length - NAMED_IDS) + ' more');

const clip = (text: string, max: number): string => (text.length <= max ? text : text.slice(0, max - 1) + '…');

// Receipts in the order given, each record once, the most the criterion carries.
function distinct(receipts: readonly Receipt[]): Receipt[] {
  const seen = new Set<string>();
  const kept: Receipt[] = [];
  for (const receipt of receipts) {
    const key = receipt.sourceId + '\u0000' + (receipt.recordId ?? '') + '\u0000' + (receipt.field ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(receipt);
    if (kept.length === MAX_EVIDENCE) break;
  }
  return kept;
}

// What one read works from: the job's sandbox (the values as they stand after the write) and the
// tenant's records.
interface Reads {
  session: JobSession;
  tenant: TenantSource;
  tenantId: string;
}

const writable = (object: string): object is WritableObject => (WRITABLE_OBJECTS as readonly string[]).includes(object);

// A scalar field of a record as the sandbox holds it now. An object the sandbox cannot hold is
// read from the tenant's own record.
function held(reads: Reads, object: string, record: {id: string} & object, field: string): string | number | boolean | null {
  if (writable(object)) return reads.session.sandbox.read([{object, recordId: record.id, field}])[0]!.value;
  return (record as Record<string, string | number | boolean | null>)[field] ?? null;
}

// An asset as the sandbox holds it after the write.
interface AssetNow {
  id: string;
  name: string;
  kind: string;
  state: string;
  region: string;
  cursor: string | null;
  version: number;
  field: string | null;
  updatedAt: string;
}

function assetNow(reads: Reads, id: string): AssetNow {
  const record = reads.tenant.assets(reads.tenantId).find((entry) => entry.id === id);
  if (!record) throw new Error('The sandbox holds no asset ' + id + '.');
  const at = (field: string) => held(reads, 'asset', record, field);
  return {
    id, name: String(at('name')), kind: String(at('kind')), state: String(at('state')), region: String(at('region')),
    cursor: at('cursor') as string | null, version: Number(at('version')), field: at('field') as string | null, updatedAt: String(at('updatedAt')),
  };
}

// The assets the job's gates wrote, in the order they were written, as they stand now.
function writtenAssets(reads: Reads, kind: string): AssetNow[] {
  const ids: string[] = [];
  for (const gate of reads.session.gates.values()) {
    if (gate.applied === 0) continue;
    for (const write of gate.writeSet.writes) if (write.object === 'asset' && !ids.includes(write.recordId)) ids.push(write.recordId);
  }
  return ids.map((id) => assetNow(reads, id)).filter((asset) => asset.kind === kind);
}

// The facts an asset's record states and the change never writes (when it was paused or approved,
// the cohort it links to), read from the tenant's record.
function staticOf(reads: Reads, id: string) {
  const record = reads.tenant.assets(reads.tenantId).find((entry) => entry.id === id);
  if (!record) throw new Error('The tenant holds no asset ' + id + '.');
  return record;
}

const unmet = (note: string, receipts: readonly Receipt[]): Reading => ({met: false, note: clip(note, 600), receipts: distinct(receipts), table: null});

// ------------------------------------------------------------------------------ E12: the cohort

// The refresh re-checks the cohort it builds (the cohort its record links to by id) from the cursor
// it now holds, walking the members in the order the cohort states. Each member is missing (no
// row), stale (its row was built before the time the cohort says rows must be built after), fresh,
// or duplicated (more than one row, which no check can read as one). The re-check covers every
// member at or after the cursor, so an affected member before it is never re-checked.
function cohortRecheck(reads: Reads): Reading {
  const refreshes = writtenAssets(reads, 'refresh');
  if (!refreshes.length) return unmet('The change wrote no refresh, so no cohort was re-checked.', []);
  const rows: ReadRow[] = [];
  const notes: string[] = [];
  const faults: Receipt[] = [];
  const cited: Receipt[] = [];
  const problems: string[] = [];
  for (const refresh of refreshes) {
    const asset = tenantReceipt(refresh.id);
    cited.push(asset);
    const cohortId = staticOf(reads, refresh.id).cohortId;
    if (cohortId === undefined) { problems.push(refresh.name + ' names no cohort it builds.'); faults.push(asset); continue; }
    const cohort = reads.tenant.priorCohorts(reads.tenantId).find((entry) => entry.id === cohortId);
    if (!cohort) { problems.push(refresh.name + ' builds ' + cohortId + ', which is no cohort record.'); faults.push(asset); continue; }
    cited.push(tenantReceipt(cohort.id));
    if (cohort.freshSince === undefined) { problems.push('The cohort "' + cohort.name + '" states no time its rows must be built after.'); faults.push(tenantReceipt(cohort.id)); continue; }
    if (cohort.walkOrder === undefined) { problems.push('The cohort "' + cohort.name + '" states no order it is walked in.'); faults.push(tenantReceipt(cohort.id)); continue; }
    const freshSince = Date.parse(cohort.freshSince);
    // The one order the cohort can state: its members by account id.
    const members = [...cohort.memberAccountIds].sort();
    const memberships = reads.tenant.cohortMembershipsAll(reads.tenantId).filter((entry) => entry.cohortId === cohort.id);
    const rowsOf = (accountId: string) => memberships.filter((entry) => entry.accountId === accountId);
    const standing = new Map<string, 'missing' | 'stale' | 'fresh' | 'duplicated'>();
    for (const accountId of members) {
      const own = rowsOf(accountId);
      standing.set(accountId, own.length === 0 ? 'missing' : own.length > 1 ? 'duplicated' : Date.parse(own[0]!.builtAt) < freshSince ? 'stale' : 'fresh');
    }
    const duplicated = members.filter((accountId) => standing.get(accountId) === 'duplicated');
    if (duplicated.length) {
      problems.push(duplicated.length + ' member(s) hold more than one row in "' + cohort.name + '": ' + named(duplicated) + '.');
      faults.push(...duplicated.flatMap((accountId) => rowsOf(accountId).map((row) => tenantReceipt(row.id))), ...duplicated.map((accountId) => tenantReceipt(accountId)));
    }
    const cursor = refresh.cursor;
    const atCursor = cursor !== null && members.includes(cursor);
    if (refresh.state !== 'active') problems.push(refresh.name + ' reads back ' + refresh.state + ', so it does not run.');
    if (!atCursor) problems.push(refresh.name + ' re-checks from ' + String(cursor) + ', which is no member of "' + cohort.name + '".');
    const affected = members.filter((accountId) => standing.get(accountId) !== 'fresh');
    const before = atCursor ? affected.filter((accountId) => accountId < cursor!) : affected;
    if (before.length) {
      problems.push(refresh.name + ' re-checks from ' + String(cursor) + ', so ' + before.length + ' affected member(s) before it are never re-checked: '
        + named(before.map((accountId) => accountId + ' (' + standing.get(accountId) + ')')) + '.');
      faults.push(...before.map((accountId) => tenantReceipt(accountId)));
    }
    if (refresh.state !== 'active' || !atCursor) faults.push(asset);
    for (const accountId of members) {
      const account = reads.tenant.accountById(reads.tenantId, accountId);
      const own = rowsOf(accountId);
      const stands = standing.get(accountId)!;
      const covered = atCursor && accountId >= cursor!;
      rows.push({
        cells: [account?.name ?? accountId, accountId, own.length === 0 ? 'no row' : own.length > 1 ? own.length + ' rows' : own[0]!.builtAt, stands, covered ? 'Re-checked from ' + cursor : atCursor ? 'Before the cursor' : 'No cursor in the cohort'],
        reason: stands === 'fresh' ? 'Its row was built after ' + cohort.freshSince + '.' : stands === 'stale' ? 'Its row was built before ' + cohort.freshSince + '.' : stands === 'duplicated' ? 'The CRM holds more than one row for it.' : 'The CRM holds no row for it.',
        receipts: [tenantReceipt(accountId), ...own.map((row) => tenantReceipt(row.id)), tenantReceipt(cohort.id)],
      });
    }
    if (!problems.length) {
      notes.push(refresh.name + ' re-checks "' + cohort.name + '" from ' + cursor + ': ' + affected.length + ' affected member(s) ('
        + named(affected.map((accountId) => accountId + ' ' + standing.get(accountId))) + ') all sit at or after it, and ' + (members.length - affected.length) + ' hold fresh rows.');
    }
    for (const accountId of members) cited.push(tenantReceipt(accountId), ...rowsOf(accountId).map((row) => tenantReceipt(row.id)));
  }
  const table: ReadTable = {title: 'The cohort the refresh re-checks', fields: ['Account', 'Account id', 'Row built', 'Standing', 'Re-check'], rows};
  const receipts = distinct([...faults, ...cited]);
  return problems.length
    ? {met: false, note: clip(problems.join(' '), 600), receipts, table}
    : {met: true, note: clip(notes.join(' '), 600), receipts, table};
}

// ------------------------------------------------------------------------------ A09: the batch

// The closed deals a writer syncs, in the order it walks them: the closed-won deals of its region,
// by when they closed, then by id.
function walkOf(reads: Reads, region: string): Opportunity[] {
  const accountRegion = new Map(reads.tenant.accounts(reads.tenantId).map((account) => [account.id, account.region]));
  const closedAt = (deal: Opportunity): number => Date.parse(String(held(reads, 'opportunity', deal, 'closedAt')));
  return reads.tenant.opportunities(reads.tenantId)
    .filter((deal) => held(reads, 'opportunity', deal, 'stage') === 'closed-won' && held(reads, 'opportunity', deal, 'closedAt') !== null && accountRegion.get(deal.accountId) === region)
    .sort((a, b) => closedAt(a) - closedAt(b) || a.id.localeCompare(b.id));
}

// A writer resumed at its cursor reaches every closed deal of its region from that deal on. The
// deals closed since it was paused (the time its record states it was paused) are the interval it
// must reach once: one it does not reach is missing, and a deal it had already sent before the
// pause that it does reach is sent twice. No record states a batch size, so the read claims every
// deal closed since the pause and nothing about a first batch.
function resumeBatch(reads: Reads): Reading {
  const writers = writtenAssets(reads, 'scheduled-flow');
  if (!writers.length) return unmet('The change wrote no scheduled writer, so no batch was resumed.', []);
  const rows: ReadRow[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  const faults: Receipt[] = [];
  const cited: Receipt[] = [];
  const closed = (deal: Opportunity): string => String(held(reads, 'opportunity', deal, 'closedAt'));
  for (const writer of writers) {
    const asset = tenantReceipt(writer.id);
    cited.push(asset);
    const pausedText = staticOf(reads, writer.id).pausedAt;
    if (pausedText === undefined) { problems.push(writer.name + ' records no time it was paused.'); faults.push(asset); continue; }
    const walk = walkOf(reads, writer.region);
    const pausedAt = Date.parse(pausedText);
    const interval = walk.filter((deal) => Date.parse(closed(deal)) >= pausedAt);
    const sentBefore = walk.filter((deal) => Date.parse(closed(deal)) < pausedAt);
    const at = writer.cursor === null ? -1 : walk.findIndex((deal) => deal.id === writer.cursor);
    if (writer.state !== 'active') { problems.push(writer.name + ' reads back ' + writer.state + ', so it reaches nothing.'); faults.push(asset); }
    if (at < 0) {
      problems.push(writer.name + ' resumes at ' + String(writer.cursor) + ', which is no closed deal in ' + writer.region + '.');
      faults.push(asset);
      rows.push({cells: [writer.name, String(writer.cursor), '', 'Not a closed deal of ' + writer.region, 'Not walked'], reason: 'The cursor names no deal the writer walks.', receipts: [asset]});
      continue;
    }
    const reached = walk.slice(at);
    const reachedIds = new Set(reached.map((deal) => deal.id));
    const missing = interval.filter((deal) => !reachedIds.has(deal.id));
    const twice = reached.filter((deal) => Date.parse(closed(deal)) < pausedAt);
    if (missing.length) problems.push(writer.name + ' resumes at ' + writer.cursor + ' and never reaches ' + missing.length + ' deal(s) closed since the pause: ' + named(missing.map((deal) => deal.id)) + '.');
    if (twice.length) problems.push(writer.name + ' resumes at ' + writer.cursor + ' and reaches ' + twice.length + ' deal(s) it had already sent before the pause: ' + named(twice.map((deal) => deal.id)) + '.');
    faults.push(...missing.map((deal) => tenantReceipt(deal.id)), ...twice.map((deal) => tenantReceipt(deal.id)));
    const shown = [...(sentBefore.length ? [sentBefore.at(-1)!] : []), ...twice.filter((deal) => deal.id !== sentBefore.at(-1)?.id), ...interval].sort((a, b) => walk.indexOf(a) - walk.indexOf(b));
    for (const deal of shown) {
      const sent = Date.parse(closed(deal)) < pausedAt;
      const reachedNow = reachedIds.has(deal.id);
      rows.push({
        cells: [writer.name, deal.id, closed(deal), sent ? 'Sent before the pause' : 'Closed since the pause', reachedNow ? (sent ? 'Reached again' : 'Reached once') : (sent ? 'Not reached' : 'Never reached')],
        reason: sent ? 'It closed before ' + writer.name + ' was paused, so it was already sent.' : 'It closed after ' + writer.name + ' was paused, so the resumed writer must reach it.',
        receipts: [tenantReceipt(deal.id), asset],
      });
      cited.push(tenantReceipt(deal.id));
    }
    if (!missing.length && !twice.length && writer.state === 'active') {
      notes.push(writer.name + ' resumes at ' + writer.cursor + ' and reaches every deal closed since the pause (' + interval.length + '), once each: ' + named(interval.map((deal) => deal.id)) + '.');
    }
  }
  const table: ReadTable = {title: 'Every deal closed since the pause', fields: ['Writer', 'Closed deal', 'Closed', 'Against the pause', 'Resumed writer'], rows};
  const receipts = distinct([...faults, ...cited]);
  return problems.length ? {met: false, note: clip(problems.join(' '), 600), receipts, table} : {met: true, note: clip(notes.join(' '), 600), receipts, table};
}

// ------------------------------------------------------------------------------ M12: the pilot

// The pilot rule is the routing rule that carries the pilot's name, and the pilot routes only while
// the rule is active (the change writes it active through the gate). In the region the pilot now
// holds, every lead the rule matches that arrived since the time the pilot's record states it was
// approved is owned by the person the rule assigns, and that person works in the region.
function pilotBatch(reads: Reads): Reading {
  const pilots = writtenAssets(reads, 'pilot');
  if (!pilots.length) return unmet('The change wrote no pilot, so no first batch was inspected.', []);
  const rows: ReadRow[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  const faults: Receipt[] = [];
  const cited: Receipt[] = [];
  for (const pilot of pilots) {
    const asset = tenantReceipt(pilot.id);
    cited.push(asset);
    if (pilot.state !== 'active') { problems.push(pilot.name + ' reads back ' + pilot.state + ', so it routes nothing.'); faults.push(asset); }
    const rules = reads.tenant.routingRules(reads.tenantId).filter((rule) => rule.name === pilot.name);
    if (rules.length !== 1) { problems.push(pilot.name + ' has ' + rules.length + ' routing rules of its name; the pilot runs one.'); faults.push(asset); continue; }
    const rule = rules[0]!;
    cited.push(tenantReceipt(rule.id));
    if (held(reads, 'routing-rule', rule, 'active') !== true) { problems.push(pilot.name + ' is not active: its rule ' + rule.id + ' still reads inactive, so it routes nothing.'); faults.push(tenantReceipt(rule.id)); }
    const approvedText = staticOf(reads, pilot.id).approvedAt;
    if (approvedText === undefined) { problems.push(pilot.name + ' records no time it was approved.'); faults.push(asset); continue; }
    if (rule.assigns.kind !== 'user' || !rule.match) { problems.push('The rule ' + rule.name + ' assigns no person by a condition the pilot can be held to.'); faults.push(tenantReceipt(rule.id)); continue; }
    const rep = reads.tenant.userById(reads.tenantId, rule.assigns.value);
    if (!rep) { problems.push('The rule ' + rule.name + ' assigns ' + rule.assigns.value + ', who is no user.'); faults.push(tenantReceipt(rule.id)); continue; }
    cited.push(tenantReceipt(rep.id));
    const repHere = rep.region === pilot.region;
    if (!repHere) { problems.push(rep.name + ' (' + rep.id + '), the pilot rep, works in ' + rep.region + ', not in ' + pilot.region + ' where ' + pilot.name + ' now runs.'); faults.push(tenantReceipt(rep.id)); }
    rows.push({
      cells: ['The pilot rule', rule.name + ' — ' + rule.condition, '', rep.name + ' (' + rep.region + ')', repHere ? 'The rep works in ' + pilot.region : 'The rep does not work in ' + pilot.region],
      reason: 'The rule assigns ' + rep.name + '.',
      receipts: [tenantReceipt(rule.id), tenantReceipt(rep.id), asset],
    });
    const matches = (lead: Record<string, unknown>): boolean => rule.match!.every((clause) => lead[clause.field] === clause.value);
    const batch = reads.tenant.leads(reads.tenantId)
      .filter((lead) => lead.region === pilot.region && matches(lead as unknown as Record<string, unknown>) && Date.parse(lead.createdAt) >= Date.parse(approvedText))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
    if (!batch.length) { problems.push('No lead the rule matches arrived in ' + pilot.region + ' since ' + pilot.name + ' was approved, so there is no first batch to inspect.'); faults.push(asset); continue; }
    const off = batch.filter((lead) => lead.ownerUserId !== rep.id);
    for (const lead of batch) {
      const owner = lead.ownerUserId === null ? null : reads.tenant.userById(reads.tenantId, lead.ownerUserId);
      rows.push({
        cells: ['Lead ' + lead.id, lead.company, lead.createdAt, owner ? owner.name + ' (' + owner.region + ')' : 'Nobody', lead.ownerUserId === rep.id ? 'Follows the rule' : 'Does not follow the rule'],
        reason: lead.ownerUserId === rep.id ? 'It is owned by the pilot rep the rule assigns.' : 'The rule assigns it to ' + rep.name + ', and it is owned by ' + (owner ? owner.name : 'nobody') + '.',
        receipts: [tenantReceipt(lead.id), tenantReceipt(rule.id)],
      });
      cited.push(tenantReceipt(lead.id));
    }
    if (off.length) {
      problems.push('In ' + pilot.region + ', ' + off.length + ' of ' + batch.length + ' lead(s) since the approval do not follow ' + rule.name + ' (' + rep.name + ' should own them): ' + named(off.map((lead) => lead.id)) + '.');
      faults.push(...off.map((lead) => tenantReceipt(lead.id)));
    }
    if (!off.length && repHere && pilot.state === 'active' && held(reads, 'routing-rule', rule, 'active') === true) {
      notes.push(rule.name + ' (' + rule.id + ') is active, and in ' + pilot.region + ' all ' + batch.length + ' lead(s) since the approval follow it and are owned by ' + rep.name + ', who works there: ' + named(batch.map((lead) => lead.id)) + '.');
    }
  }
  const table: ReadTable = {title: 'The first batch in the pilot region', fields: ['Record', 'Name', 'Arrived', 'Owner', 'Against the pilot rule'], rows};
  const receipts = distinct([...faults, ...cited]);
  return problems.length ? {met: false, note: clip(problems.join(' '), 600), receipts, table} : {met: true, note: clip(notes.join(' '), 600), receipts, table};
}

// ------------------------------------------------------------------------------ E07: the audience

// The audience the play's record links to by id. A member who may be contacted (the account is not
// marked do-not-contact and sits on no suppression list) holds an active enrollment in the play's
// sequence, because the launch moves it from paused to active; a member who may not holds none.
// The play reads back active, at one version above the approved one, so what is launched enters it
// and the readout can tell which version each received.
function launchAudience(reads: Reads): Reading {
  const plays = writtenAssets(reads, 'scheduled-flow');
  if (!plays.length) return unmet('The change wrote no play, so no intended record was checked.', []);
  const rows: ReadRow[] = [];
  const problems: string[] = [];
  const notes: string[] = [];
  const faults: Receipt[] = [];
  const cited: Receipt[] = [];
  for (const play of plays) {
    const asset = tenantReceipt(play.id);
    cited.push(asset);
    if (play.state !== 'active') { problems.push(play.name + ' reads back ' + play.state + ', so nothing enters it.'); faults.push(asset); }
    // The version each record receives is the version the play now holds. The channel owner signed
    // off the version the approved write set read (its `before`); the launch raises it by one, so
    // the readout can tell the launched version from the approved one.
    const approved = [...reads.session.gates.values()].flatMap((gate) => gate.writeSet.writes).find((write) => write.object === 'asset' && write.recordId === play.id && write.field === 'version');
    if (!approved) { problems.push(play.name + ' was launched without a version the readout can tell from the approved one.'); faults.push(asset); }
    else if (play.version !== Number(approved.before) + 1) { problems.push(play.name + ' reads back version ' + play.version + ', not the one above the approved version ' + String(approved.before) + '.'); faults.push(asset); }
    const found = audienceOf(reads.tenant, reads.tenantId, {name: play.name, cohortId: staticOf(reads, play.id).cohortId});
    if (!found.ok) { problems.push(found.problem); faults.push(asset); continue; }
    const {audience, sequence} = found;
    cited.push(tenantReceipt(audience.id), tenantReceipt(sequence.id));
    const lists = reads.tenant.suppressionLists(reads.tenantId);
    const enrollments = reads.tenant.enrollments(reads.tenantId).filter((entry) => entry.sequenceId === sequence.id);
    const missing: string[] = [];
    const unintended: string[] = [];
    let launched = 0;
    for (const accountId of [...audience.memberAccountIds].sort()) {
      const account = reads.tenant.accountById(reads.tenantId, accountId);
      if (!account) { problems.push('The audience "' + audience.name + '" names ' + accountId + ', which is no account.'); faults.push(tenantReceipt(audience.id)); continue; }
      const list = suppressionOf(lists, accountId);
      const barred = !mayBeContacted(account, held(reads, 'account', account, 'doNotContact') === true, lists);
      const own = enrollments.filter((entry) => entry.accountId === accountId);
      const statusOf = (entry: (typeof own)[number]): string => String(held(reads, 'enrollment', entry, 'status'));
      const live = own.filter((entry) => statusOf(entry) === 'active');
      const standing = live.length ? 'Active in the play' : own.length ? 'Staged, ' + [...new Set(own.map(statusOf))].join('/') : 'Not staged';
      if (!barred && !live.length) { missing.push(accountId); faults.push(...own.map((entry) => tenantReceipt(entry.id))); }
      if (barred && live.length) { unintended.push(accountId); faults.push(...live.map((entry) => tenantReceipt(entry.id))); }
      if (!barred && live.length) launched += 1;
      rows.push({
        cells: [account.name, accountId, barred ? (list ? 'No — on ' + list.name : 'No — do not contact') : 'Yes', standing, 'Version ' + play.version + ', ' + play.state],
        reason: barred ? 'It may not be contacted, so the play must hold no active enrollment for it.' : 'It may be contacted, so the play must hold an active enrollment for it.',
        receipts: [tenantReceipt(accountId), ...own.map((entry) => tenantReceipt(entry.id)), ...(list ? [tenantReceipt(list.id)] : []), tenantReceipt(audience.id), tenantReceipt(sequence.id)],
      });
      cited.push(tenantReceipt(accountId), ...own.map((entry) => tenantReceipt(entry.id)), ...(list ? [tenantReceipt(list.id)] : []));
    }
    if (missing.length) { problems.push(missing.length + ' intended record(s) hold no active enrollment in ' + play.name + ': ' + named(missing) + '.'); faults.push(...missing.map((id) => tenantReceipt(id))); }
    if (unintended.length) { problems.push(unintended.length + ' record(s) that may not be contacted hold an enrollment in ' + play.name + ': ' + named(unintended) + '.'); faults.push(...unintended.map((id) => tenantReceipt(id))); }
    if (!missing.length && !unintended.length && play.state === 'active' && approved && play.version === Number(approved.before) + 1) {
      notes.push(play.name + ' (version ' + play.version + ', active, one above the approved ' + String(approved.before) + ') holds an active enrollment for each of the ' + launched + ' intended record(s) of "' + audience.name + '" and none for the rest.');
    }
  }
  const table: ReadTable = {title: 'The intended records in the play', fields: ['Account', 'Account id', 'May be contacted', 'In the play', 'The play'], rows};
  const receipts = distinct([...faults, ...cited]);
  return problems.length ? {met: false, note: clip(problems.join(' '), 600), receipts, table} : {met: true, note: clip(notes.join(' '), 600), receipts, table};
}

// ----------------------------------------------------------------------------------- the hook

const readingOf = (kind: RecordsReadKind['kind'], reads: Reads): Reading => {
  switch (kind) {
    case 'cohort-recheck': return cohortRecheck(reads);
    case 'resume-batch': return resumeBatch(reads);
    case 'pilot-batch': return pilotBatch(reads);
    case 'launch-audience': return launchAudience(reads);
  }
};

// What each session's stages read, so the criterion that settles after the stage cites the very
// records the stage showed.
const SETTLED = new WeakMap<JobSession, Map<string, RecordsReadResult>>();
const resultKey = (stageId: string, criterionId: string): string => stageId + '\u0000' + criterionId;

// Read the records the stage's criterion names, after the write, and open a table of them with the
// receipts the criterion cites. The table holds what was read, whether or not it agrees: a wrong
// write shows its faulty records, and the criterion is then unmet.
export function runRecordsRead(session: JobSession, stageId: string, read: RecordsReadKind, criterionId: string): void {
  const reading = readingOf(read.kind, {session, tenant: session.deps.tenant, tenantId: session.deps.tenantId});
  const {table, ...result} = reading;
  if (table && table.rows.length) {
    const regionId = stageId + '-records';
    session.write({op: 'region.opened', stageId, region: {regionId, kind: 'table', title: table.title, fields: table.fields, extent: {rows: table.rows.length}}, by: {kind: 'code'}});
    session.write({
      op: 'rows.resolved', regionId,
      rows: table.rows.map((row, index) => ({index, key: table.title + ' ' + (index + 1), cells: row.cells, sources: ['tenant'], reason: row.reason, receipts: row.receipts})),
      processed: table.rows.length, total: table.rows.length, by: {kind: 'code'},
    });
  }
  const settled = SETTLED.get(session) ?? new Map<string, RecordsReadResult>();
  settled.set(resultKey(stageId, criterionId), result);
  SETTLED.set(session, settled);
}

// The read a stage made for a criterion: null when the stage reads none for it, and an unmet
// outcome when it was meant to and did not (the stage stopped before the write was read).
export function recordsReadOf(session: JobSession, stageId: string, criterionId: string, expected: boolean): RecordsReadResult | null {
  if (!expected) return null;
  return SETTLED.get(session)?.get(resultKey(stageId, criterionId)) ?? {met: false, note: 'The records this criterion names were not read.', receipts: []};
}
