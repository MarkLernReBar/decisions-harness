// Who contacts the buyer next (M11, review M5). The decision is code's, from the records the
// earlier trace read, by the rule the stage's config states; it goes into a region of its own,
// and the buyer's hand-off carries that region, never the internal timeline. When the records do
// not settle it, the operator is asked with every candidate the records name and the records each
// rests on. Nothing is sent: the item is prepared only.
import type {HandoffPart, NextContactPolicy} from '../../src/contracts/stage-config.ts';
import type {Criterion, Producer, Receipt} from '../../src/contracts/stream.ts';
import type {Activity} from '../tenant/model.ts';
import type {TenantSource} from '../tenant/source.ts';
import type {TraceResult} from './investigate.ts';
import type {JobSession} from '../runtime.ts';

const CODE: Producer = {kind: 'code'};

// One person the records name as a possible next contact, with the recorded contacts that rest on.
export interface ContactCandidate {
  userId: string;
  name: string;
  active: boolean;
  isOwner: boolean;
  contacts: {eventId: string; when: string; type: string}[];
}

export type NextContactDecision =
  | {status: 'decided'; contact: ContactCandidate}
  // The records leave it open; `why` says so in words, and the candidates are whoever the records name.
  | {status: 'open'; why: string; candidates: ContactCandidate[]};

const day = (when: string): string => when.slice(0, 10);

// The rule `owner-with-recorded-contact`: the account's owner is the next contact when the owner is
// active and every recorded contact (an event of the policy's step) is the owner's own.
export function decideNextContact(policy: NextContactPolicy, trace: TraceResult, tenant: TenantSource, tenantId: string): NextContactDecision {
  if (trace.subject.kind !== 'account') throw new Error('The next contact is decided for an account; the trace follows a ' + trace.subject.kind + '.');
  const account = tenant.accountById(tenantId, trace.subject.id);
  if (!account) throw new Error('The trace subject ' + trace.subject.name + ' is not an account the tenant holds.');
  const activities = new Map<string, Activity>(tenant.activitiesOf(tenantId, account.id).map((activity) => [activity.id, activity]));
  const contactEvents = trace.events.filter((event) => event.step === policy.contactStep);
  const byUser = new Map<string, ContactCandidate>();
  const unattributed: string[] = [];
  const candidateOf = (userId: string): ContactCandidate | null => {
    const known = byUser.get(userId);
    if (known) return known;
    const user = tenant.userById(tenantId, userId);
    if (!user) return null;
    const made: ContactCandidate = {userId, name: user.name, active: user.active, isOwner: account.ownerUserId === userId, contacts: []};
    byUser.set(userId, made);
    return made;
  };
  for (const event of contactEvents) {
    const activity = activities.get(event.eventId);
    const who = activity?.whoUserId ? candidateOf(activity.whoUserId) : null;
    if (!activity || !who) {
      unattributed.push(event.eventId);
      continue;
    }
    who.contacts.push({eventId: event.eventId, when: event.when, type: activity.type});
  }
  const owner = account.ownerUserId ? candidateOf(account.ownerUserId) : null;
  const named = [...byUser.values()].filter((candidate) => candidate.active);
  const decided = owner !== null && owner.active && owner.contacts.length > 0 && named.length === 1 && named[0] === owner && unattributed.length === 0
    && [...byUser.values()].every((candidate) => candidate === owner || candidate.contacts.length === 0);
  if (decided) return {status: 'decided', contact: owner};
  const why = contactEvents.length === 0
    ? 'No ' + policy.contactStep + ' record is on the timeline.'
    : unattributed.length
      ? 'The ' + policy.contactStep + ' record ' + unattributed.join(', ') + ' names no user.'
      : owner === null
        ? account.name + ' has no owner on the record.'
        : !owner.active
          ? 'The owner ' + owner.name + ' has departed.'
          : owner.contacts.length === 0
            ? 'The owner ' + owner.name + ' made none of the recorded contacts.'
            : 'More than one person made a recorded contact.';
  // Candidates: every active person the records name — whoever contacted, and the owner.
  const candidates = [...byUser.values()].filter((candidate) => candidate.active);
  return {status: 'open', why, candidates};
}

// What the contact does next, from the records alone: follow up on the last recorded contact.
// The words carry the type and date of that contact and nothing of the timeline's other events.
function nextStepOf(candidate: ContactCandidate): string {
  const last = [...candidate.contacts].sort((a, b) => Date.parse(a.when) - Date.parse(b.when)).at(-1);
  return last
    ? 'Follow up on the ' + last.type + ' of ' + day(last.when) + '.'
    : 'Make the first contact; no contact of theirs is recorded.';
}

const receiptsOf = (candidate: ContactCandidate): Receipt[] => [
  ...candidate.contacts.map((contact) => ({sourceId: 'tenant', recordId: contact.eventId} as Receipt)),
  {sourceId: 'tenant', recordId: candidate.userId},
];

const safeId = (value: string): string => value.replace(/[^A-Za-z0-9._:-]/g, '-');
const clip = (text: string, max = 600): string => (text.length > max ? text.slice(0, max - 1) + '…' : text);
export const squeeze = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

// What an operator's answer names. An answer is a person only when it equals, whole, one person's
// full name or user id, ignoring case and spacing. A sentence that holds a name is not an answer.
export type NamedUser = {kind: 'one'; person: {userId: string; name: string}} | {kind: 'none'} | {kind: 'many'};
export function exactUser(answer: string, pool: readonly {userId: string; name: string}[]): NamedUser {
  const wanted = squeeze(answer);
  const found = new Map<string, {userId: string; name: string}>();
  if (wanted) for (const person of pool) if (squeeze(person.name) === wanted || squeeze(person.userId) === wanted) found.set(person.userId, person);
  if (found.size === 1) return {kind: 'one', person: [...found.values()][0]!};
  return found.size === 0 ? {kind: 'none'} : {kind: 'many'};
}

// The stage: decide, ask when the records leave it open, and open the one region the buyer's
// hand-off carries. The ask is one request for values, made for the hand-off criterion that
// carries the region (ADR 0010: a value asked of a person arrives only as fields.recorded naming
// its request). The answer counts only when it names exactly one candidate; otherwise the operator
// is asked again, with the reason. The statement c4 attests is asked after the hand-off, as always.
export async function runNextContactStage(session: JobSession, stage: {stageId: string; checks: readonly string[]}, policy: NextContactPolicy, handoffs: readonly HandoffPart[], criteria: readonly Criterion[]): Promise<void> {
  const {deps} = session;
  const job = stage.stageId.slice(0, stage.stageId.indexOf('.'));
  const trace = session.traces.get(job + '.' + policy.from);
  if (!trace) throw new Error('Stage ' + stage.stageId + ' decides the next contact from the trace of ' + job + '.' + policy.from + ', which ran none.');
  const decision = decideNextContact(policy, trace, deps.tenant, deps.tenantId);
  let contact: ContactCandidate;
  let basis: string;
  let reason: string;
  if (decision.status === 'decided') {
    contact = decision.contact;
    basis = contact.name + ' owns ' + trace.subject.name + ' and made every recorded contact.';
    reason = 'The owner made every recorded contact.';
  } else {
    const parts = handoffs.filter((part) => part.region === 'table');
    const carrying = stage.checks.map((id) => criteria.find((entry) => entry.id === id))
      .filter((entry): entry is Criterion => entry !== undefined && entry.check.kind === 'handoff-prepared' && parts.some((part) => job + '.' + part.criterion === entry.id));
    if (carrying.length !== 1) throw new Error('Stage ' + stage.stageId + ' leaves the next contact open and has ' + carrying.length + ' hand-off criteria that carry its table; it needs exactly one to ask through.');
    const criterion = carrying[0]!;
    const candidates = decision.candidates;
    const pool = candidates.length
      ? candidates.map((candidate) => ({userId: candidate.userId, name: candidate.name}))
      : deps.tenant.users(deps.tenantId).filter((user) => user.active).map((user) => ({userId: user.id, name: user.name}));
    const listed = candidates.map((candidate) => candidate.name + ' (' + candidate.userId + '; ' + (candidate.contacts.length
      ? candidate.contacts.map((entry) => entry.type + ' ' + day(entry.when) + ', ' + entry.eventId).join('; ')
      : 'no recorded contact') + (candidate.isOwner ? '; the owner' : '') + ')').join(', ');
    const base = 'The records do not settle who contacts ' + trace.subject.name + ' next: ' + decision.why + ' '
      + (candidates.length ? 'Candidates: ' + listed + '. Answer with one candidate\'s full name or user id.' : 'The records name no active candidate. Answer with the full name or user id of one active user.');
    let problem = '';
    let chosen: {userId: string; name: string} | null = null;
    for (let attempt = 1; chosen === null; attempt += 1) {
      const requestId = 'fields-' + safeId(criterion.id) + '-contact' + (attempt === 1 ? '' : '-' + attempt);
      session.write({op: 'input.requested', requestId, stageId: stage.stageId, criterionId: criterion.id, kind: 'fields', prompt: clip(problem + base), fields: [policy.field], by: CODE});
      const written = await session.awaitAnswer(requestId, {kind: 'fields', criterionId: criterion.id, fields: [policy.field]});
      if (session.stopped()) return;
      const said = written.op === 'fields.recorded' ? (written.values.find((value) => value.field === policy.field)?.value ?? '') : '';
      const named = exactUser(said, pool);
      if (named.kind === 'one') chosen = named.person;
      else {
        const who = candidates.map((candidate) => candidate.name + ' (' + candidate.userId + ')').join(', ');
        problem = '"' + clip(said, 120) + '" ' + (candidates.length
          ? (named.kind === 'many' ? 'names more than one of: ' : 'names none of: ') + who + '. '
          : 'is not the full name or id of exactly one active user. ');
      }
    }
    const listedNames = candidates.map((candidate) => candidate.name);
    contact = candidates.find((candidate) => candidate.userId === chosen!.userId) ?? {userId: chosen.userId, name: chosen.name, active: true, isOwner: false, contacts: []};
    basis = candidates.length
      ? 'Chosen by the operator from ' + listedNames.join(' and ') + '; the records left it open: ' + decision.why
      : 'The records named no candidate; the operator named ' + contact.name + '.';
    reason = candidates.length
      ? 'The records left it open (' + decision.why + ') and the operator chose ' + contact.name + ' from ' + listedNames.join(' and ') + '.'
      : 'The records named no candidate (' + decision.why + ') and the operator named ' + contact.name + ', an active user.';
  }
  // The id a table hand-off part names: the stage, then the region's kind.
  const regionId = stage.stageId + '-table';
  const fields = ['Next contact', 'Next step', 'Basis'];
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId, kind: 'table', title: policy.title, fields, extent: {rows: 1}}, by: CODE});
  session.write({
    op: 'rows.resolved', regionId,
    rows: [{index: 0, key: trace.subject.name, cells: [contact.name, nextStepOf(contact), clip(basis, 2000)], sources: ['tenant'], reason: clip(reason), receipts: receiptsOf(contact)}],
    processed: 1, total: 1, by: CODE,
  });
}
