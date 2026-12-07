// Helpers the scenario modules use to derive a ground truth from the records they placed,
// rather than typing an answer by hand. Nothing here reads a tenant: a scenario computes a
// truth from the records it just created and hands both to the builder.
import type {TenantBuilder} from '../world.ts';
import type {
  Account, Activity, Contact, Disposition, ExceptionTruth, InvestigateGroundTruth, Lead, Location,
  Opportunity, ScreenCandidateTruth, ScreenCheckKind, TimelineStep, User,
} from '../model.ts';


// ------------------------------------------------------------------------------- names

// A company name reduced to the words that survive: case, punctuation and the legal tails
// that two records spell differently are removed.
export function norm(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|inc|llc|ltd|co|corp|corporation|company|group|holdings|holdings?)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// ------------------------------------------------------------------------------- time

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

// The one instant the tenant believes it is. Every scenario date is an offset from it and
// every relative window is measured from it, so a job never reads the wall clock. It is the
// constant buildTenant writes to Tenant.asOf.
export const AS_OF_MS = Date.UTC(2026, 10, 2, 9, 0, 0); // 2026-11-02T09:00:00.000Z
export const AS_OF = new Date(AS_OF_MS).toISOString();
export const EPOCH = AS_OF_MS;

export function at(dayOffset: number, hourOffset = 0): number {
  return AS_OF_MS + dayOffset * DAY + hourOffset * HOUR;
}

// When a closed deal closed: `days` after it opened, folded back inside the whole days between
// its opening and the tenant's instant, so no record closes after the tenant's clock.
export function closedAfter(createdMs: number, days: number): number {
  const room = Math.max(0, Math.floor((AS_OF_MS - createdMs) / DAY) - 1);
  return createdMs + (days <= room ? days : room === 0 ? 0 : 1 + (days % room)) * DAY;
}

// Whole days between a placed date and the tenant's instant, for material that states an age.
export function daysAgo(dateIso: string): number {
  return Math.round((AS_OF_MS - Date.parse(dateIso)) / DAY);
}

// -------------------------------------------------------------------------------- csv

// A quoted CSV, so a company name with a comma stays one cell.
export function csvText(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const cell = (value: string) => (/[",\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value);
  return [headers, ...rows].map((row) => row.map(cell).join(',')).join('\n') + '\n';
}

// ------------------------------------------------------------------------ screen truth

// recordId is the record that made the check fire; it is null when the check fired on the
// absence of a record (a missing field), so a ground truth never cites a record that is not
// in the tenant.
export type FiredCheck = {kind: ScreenCheckKind; recordId: string | null; because: string};
export type PolicyRule = {kind: ScreenCheckKind; disposition: Disposition};

// The first policy rule that fires gives the disposition; when none fires the fallback does.
// The reason names the checks that decided it and the ids of every record consulted.
export function screenTruth(input: {
  candidateId: string;
  subject: string;
  policy: readonly PolicyRule[];
  fallback: Disposition;
  fallbackReason: string;
  fired: readonly FiredCheck[];
}): ScreenCandidateTruth {
  const rule = input.policy.find((candidate) => input.fired.some((check) => check.kind === candidate.kind));
  const disposition = rule?.disposition ?? input.fallback;
  // The reason names the winning rule's checks; when no policy rule owns the disposition it
  // names the checks that fired anyway, so a can't-check row is never left without a reason.
  const winning = input.fired.filter((check) => check.kind === rule?.kind).map((check) => check.because).join(' ');
  const anyReason = input.fired.map((check) => check.because).join(' ');
  const deciding = unique(input.fired.map((check) => check.recordId).filter((id): id is string => id !== null));
  return {
    candidateId: input.candidateId,
    subject: input.subject,
    disposition,
    checks: unique(input.fired.map((check) => check.kind)),
    reason: (winning || anyReason || input.fallbackReason).trim(),
    decidingRecordIds: deciding,
  };
}

export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

// ------------------------------------------------------------------- investigate truth

// One event as placed. eventId is the timeline's own id (usually the activity or history
// record), sourceRecordId is the record downstream of it that the operator can open.
export type PlacedEvent = {
  eventId: string;
  sourceRecordId: string;
  source: string;
  when: string;
  step: string;
  summary: string;
};

export function sortEvents(events: readonly PlacedEvent[]): PlacedEvent[] {
  return [...events].sort((a, b) => a.when.localeCompare(b.when) || a.eventId.localeCompare(b.eventId));
}

export function timelineOf(events: readonly PlacedEvent[]): TimelineStep[] {
  return sortEvents(events).map((event) => ({
    eventId: event.eventId,
    sourceRecordId: event.sourceRecordId,
    source: event.source,
    when: event.when,
    summary: event.summary,
  }));
}

export type Marker = {cause: string; owner: string; decidingRecordIds: readonly string[]; disposition?: Disposition};

// --------------------------------------------------------------- placement shortcuts

// Scenarios place records through these, so every record gets the fields the schema requires
// without each scenario repeating the defaults a real tenant would already carry.

export function placeUser(builder: TenantBuilder, input: {
  name: string; role: User['role']; region: User['region']; queue?: User['queue'];
  managerUserId?: string | null; active?: boolean; departedAt?: string | null; email?: string;
}): User {
  return builder.user({
    name: input.name,
    email: input.email ?? input.name.toLowerCase().replace(/[^a-z]+/g, '.') + '@lindenfold.example',
    role: input.role,
    region: input.region,
    queue: input.queue ?? null,
    managerUserId: input.managerUserId ?? null,
    active: input.active ?? true,
    departedAt: input.departedAt ?? null,
  });
}

export function placeAccount(builder: TenantBuilder, input: {
  name: string; domain?: string | null; parentId?: string | null; status?: Account['status'];
  implementation?: Account['implementation']; ownerUserId?: string | null; region?: Account['region'];
  billing?: Location; plants?: Location[]; createdAt?: string; createdSource?: Account['createdSource'];
  doNotContact?: boolean;
}): Account {
  return builder.account({
    name: input.name,
    domain: input.domain === undefined ? null : input.domain,
    parentId: input.parentId ?? null,
    status: input.status ?? 'prospect',
    implementation: input.implementation ?? 'not-started',
    ownerUserId: input.ownerUserId ?? null,
    region: input.region ?? 'north-america',
    billingLocation: input.billing ?? {city: 'Toledo', region: 'north-america', country: 'United States'},
    plantLocations: input.plants ?? [],
    createdAt: input.createdAt ?? iso(at(-400, 9)),
    createdSource: input.createdSource ?? 'salesforce',
    doNotContact: input.doNotContact ?? false,
  });
}

export function placeContact(builder: TenantBuilder, input: {
  accountId: string; name: string; email: string; title?: string; doNotContact?: boolean;
  createdAt?: string;
}): Contact {
  return builder.contact({
    accountId: input.accountId,
    name: input.name,
    email: input.email,
    title: input.title ?? 'Plant Manager',
    doNotContact: input.doNotContact ?? false,
    createdSource: 'salesforce',
    createdAt: input.createdAt ?? iso(at(-120, 9)),
  });
}

export function placeOpportunity(builder: TenantBuilder, input: {
  accountId: string; name: string; stage: Opportunity['stage']; amount?: number; ownerUserId?: string | null;
  createdAt?: string;
}): Opportunity {
  const open = input.stage !== 'closed-won' && input.stage !== 'closed-lost';
  const createdAt = input.createdAt ?? iso(at(-60, 9));
  return builder.opportunity({
    accountId: input.accountId,
    name: input.name,
    stage: input.stage,
    open,
    amount: input.amount ?? 120_000,
    ownerUserId: input.ownerUserId ?? null,
    createdAt,
    closeDate: iso(at(60, 9)),
    closedAt: open ? null : iso(closedAfter(Date.parse(createdAt), 30)),
    source: 'salesforce',
  });
}

export function placeActivity(builder: TenantBuilder, input: {
  aboutId: string; aboutType: Activity['aboutType']; system: Activity['system']; type: Activity['type'];
  when: string; detail: string; whoUserId?: string | null; whoLabel?: string;
}): Activity {
  return builder.activity({
    system: input.system,
    type: input.type,
    whoUserId: input.whoUserId ?? null,
    whoLabel: input.whoLabel ?? 'Lindenfold rep',
    when: input.when,
    detail: input.detail,
    aboutId: input.aboutId,
    aboutType: input.aboutType,
  });
}

export function placeLead(builder: TenantBuilder, input: {
  company: string; domain?: string | null; email?: string; source?: Lead['source']; queue: Lead['queue'];
  ownerUserId?: string | null; region?: Lead['region']; createdAt: string; firstTouch?: Lead['firstTouch'];
}): Lead {
  const slug = slugify(input.company);
  return builder.lead({
    company: input.company,
    domain: input.domain === undefined ? slug + '.com' : input.domain,
    email: input.email ?? 'info@' + slug + '.com',
    source: input.source ?? 'marketing',
    queue: input.queue,
    ownerUserId: input.ownerUserId ?? null,
    region: input.region ?? 'north-america',
    createdAt: input.createdAt,
    firstTouch: input.firstTouch ?? null,
  });
}

// The ground truth records the divergence the scenario *planted* when it was built, not a walk
// the engine also runs (brief B4). `expectedEventIds` is the events before the planted one in
// time order, a positional fact, not a step comparison.
export function investigateTruth(input: {
  subject: string;
  expectedPath: readonly string[];
  events: readonly PlacedEvent[];
  divergence: {eventId: string; step: string};
  marker: Marker;
  exceptions?: readonly ExceptionTruth[];
}): InvestigateGroundTruth {
  const sorted = sortEvents(input.events);
  const at = sorted.findIndex((event) => event.eventId === input.divergence.eventId);
  if (at === -1) throw new Error('the planted divergence ' + input.divergence.eventId + ' is not on the timeline for ' + input.subject);
  return {
    shape: 'investigate',
    subject: input.subject,
    expectedPath: [...input.expectedPath],
    timeline: timelineOf(input.events),
    firstDivergence: {
      eventId: input.divergence.eventId,
      step: input.divergence.step,
      whyFirst: 'Planted with the scenario; the ' + at + ' event(s) before it are in order.',
      expectedEventIds: sorted.slice(0, at).map((event) => event.eventId),
    },
    cause: input.marker.cause,
    causeRecordIds: [...input.marker.decidingRecordIds],
    ...(input.marker.disposition ? {markerDisposition: input.marker.disposition} : {}),
    owner: input.marker.owner,
    exceptions: [...(input.exceptions ?? [])],
  };
}
