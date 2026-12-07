// The records an asset transition writes beside the asset (round 2 of F3).
//
// A change's words say more than the asset's own state: M12 "activates the pilot", and E07 launches
// a play so "the intended records enter the play". Those are records the asset links to, so the same
// gated action writes them, and the criterion that names them reads them after the write. The records
// are found from the asset's own links (its name, its cohort) and the values written are the ones the
// words call for (active). Nothing here is a value the config or a model states.
import type {AssetCompanion} from '../../src/contracts/stage-config.ts';
import type {Receipt, Write} from '../../src/contracts/stream.ts';
import type {TenantSource} from '../tenant/source.ts';
import type {Account, Asset, PriorCohort, Sequence, SuppressionList} from '../tenant/model.ts';

export interface CompanionTable {
  title: string;
  fields: string[];
  rows: {cells: string[]; sources: string[]; reason?: string; receipts?: Receipt[]}[];
}

export interface CompanionPlan {
  writes: Write[];
  table: CompanionTable;
}

const tenantReceipt = (recordId: string): Receipt => ({sourceId: 'tenant', recordId});

// The audience a play launches to and the sequence it runs, from the records: the cohort the play
// links to by id, and the one sequence that carries the play's name.
export type AudienceLookup = {ok: true; audience: PriorCohort; sequence: Sequence} | {ok: false; problem: string};

export function audienceOf(tenant: TenantSource, tenantId: string, play: {name: string; cohortId?: string | undefined}): AudienceLookup {
  if (play.cohortId === undefined) return {ok: false, problem: play.name + ' names no audience it launches to.'};
  const audience = tenant.priorCohorts(tenantId).find((cohort) => cohort.id === play.cohortId);
  if (!audience) return {ok: false, problem: play.name + ' launches to ' + play.cohortId + ', which is no audience record.'};
  const sequences = tenant.sequences(tenantId).filter((sequence) => sequence.name === play.name);
  if (sequences.length !== 1) return {ok: false, problem: play.name + ' has ' + sequences.length + ' sequences of its name; the play launches one.'};
  return {ok: true, audience, sequence: sequences[0]!};
}

// A member may not be contacted when its account is marked do-not-contact or sits on a suppression
// list. `doNotContact` is the account's mark as the caller reads it (the tenant's, or the sandbox's).
export const suppressionOf = (lists: readonly SuppressionList[], accountId: string): SuppressionList | undefined => lists.find((entry) => entry.accountIds.includes(accountId));

export const mayBeContacted = (account: Account, doNotContact: boolean, lists: readonly SuppressionList[]): boolean => !doNotContact && suppressionOf(lists, account.id) === undefined;

function pilotRule(tenant: TenantSource, tenantId: string, asset: Asset): CompanionPlan {
  const rules = tenant.routingRules(tenantId).filter((rule) => rule.name === asset.name);
  if (rules.length !== 1) throw new Error('The pilot "' + asset.name + '" has ' + rules.length + ' routing rules of its name; the change activates one.');
  const rule = rules[0]!;
  if (rule.active) throw new Error('The routing rule "' + rule.name + '" is already active, so the pilot has nothing to activate.');
  return {
    writes: [{object: 'routing-rule', recordId: rule.id, field: 'active', before: false, after: true}],
    table: {
      title: 'The routing rule the pilot activates',
      fields: ['Rule', 'Field', 'Now', 'Becomes'],
      rows: [{cells: [rule.name, 'active', 'false', 'true'], sources: ['tenant'], reason: 'The pilot routes only while its rule is active.', receipts: [tenantReceipt(rule.id), tenantReceipt(asset.id)]}],
    },
  };
}

function playEnrollments(tenant: TenantSource, tenantId: string, asset: Asset): CompanionPlan {
  const found = audienceOf(tenant, tenantId, asset);
  if (!found.ok) throw new Error(found.problem);
  const {audience, sequence} = found;
  const lists = tenant.suppressionLists(tenantId);
  const writes: Write[] = [];
  const rows: CompanionTable['rows'] = [];
  for (const accountId of [...audience.memberAccountIds].sort()) {
    const account = tenant.accountById(tenantId, accountId);
    if (!account) throw new Error('The audience "' + audience.name + '" names ' + accountId + ', which is no account.');
    if (!mayBeContacted(account, account.doNotContact === true, lists)) continue;
    for (const enrollment of tenant.enrollments(tenantId).filter((entry) => entry.sequenceId === sequence.id && entry.accountId === accountId)) {
      if (enrollment.status !== 'paused') continue;
      writes.push({object: 'enrollment', recordId: enrollment.id, field: 'status', before: 'paused', after: 'active'});
      rows.push({cells: [account.name, enrollment.id, 'paused', 'active'], sources: ['tenant'], reason: 'It may be contacted, so its staged enrollment enters ' + asset.name + '.', receipts: [tenantReceipt(enrollment.id), tenantReceipt(account.id), tenantReceipt(sequence.id)]});
    }
  }
  if (!writes.length) throw new Error('The play "' + asset.name + '" holds no paused enrollment for a member of "' + audience.name + '" who may be contacted, so the launch writes none.');
  return {writes, table: {title: 'The enrollments the launch moves into the play', fields: ['Account', 'Enrollment', 'Now', 'Becomes'], rows}};
}

// The writes and the preview table for one companion kind of one asset.
export function companionPlan(kind: AssetCompanion, tenant: TenantSource, tenantId: string, asset: Asset): CompanionPlan {
  switch (kind) {
    case 'pilot-rule': return pilotRule(tenant, tenantId, asset);
    case 'play-enrollments': return playEnrollments(tenant, tenantId, asset);
  }
}
