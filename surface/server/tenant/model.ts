// The synthetic GTM tenant: zod schemas and types for every record a Phase 1 scenario can
// read (docs/operator-surface-runtime.md, "The synthetic tenant"). Every record carries its
// tenantId, and every read an engine makes is scoped to one tenant. Nothing here decides a
// disposition: a scenario derives its ground truth by applying its stage policy to records
// it placed.
import {z} from 'zod';
import {ConditionSchema, FieldSpec, Id, LibraryJobId, Scalar} from '../../src/contracts/stream.ts';
import {PERSONAS} from '../../src/contracts/library.ts';

const count = z.number().int().min(0);
const Iso = z.iso.datetime({offset: true});
// A calendar date as YYYY-MM-DD, the form a definition's fields and a business calendar use.
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A calendar date as YYYY-MM-DD.');
const Email = z.string().regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'An email address.');

export const TenantId = Id;

// ---------------------------------------------------------------------------------- places

export const REGIONS = ['north-america', 'emea', 'apac', 'latam'] as const;
export const Region = z.enum(REGIONS);
export type Region = z.infer<typeof Region>;

export const Location = z.strictObject({
  city: z.string().min(1).max(120),
  region: Region,
  country: z.string().min(2).max(80),
});
export type Location = z.infer<typeof Location>;

// ---------------------------------------------------------------------------------- systems

// The systems an activity or a record comes from. partner and import are creation sources
// that are not themselves activity systems.
export const SYSTEMS = ['salesforce', 'outreach', 'marketing', 'webinar', 'sequencer'] as const;
export const System = z.enum(SYSTEMS);
export type System = z.infer<typeof System>;

export const ORIGIN_SYSTEMS = ['salesforce', 'outreach', 'marketing', 'webinar', 'sequencer', 'partner', 'import'] as const;
export const OriginSystem = z.enum(ORIGIN_SYSTEMS);
export type OriginSystem = z.infer<typeof OriginSystem>;

export const QUEUES = ['inbound', 'partner', 'overflow', 'enterprise', 'renewal', 'cs'] as const;
export const Queue = z.enum(QUEUES);
export type Queue = z.infer<typeof Queue>;

export const USER_ROLES = ['ae', 'sdr', 'cs', 'manager', 'ops'] as const;
export const UserRole = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof UserRole>;

// ---------------------------------------------------------------------------------- users

export const User = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(160),
  email: Email,
  role: UserRole,
  region: Region,
  queue: Queue.nullable(),
  managerUserId: Id.nullable(),
  active: z.boolean(),
  departedAt: Iso.nullable(),
});
export type User = z.infer<typeof User>;

// --------------------------------------------------------------------------------- accounts

export const ACCOUNT_STATUSES = ['customer', 'prospect', 'former customer'] as const;
export const AccountStatus = z.enum(ACCOUNT_STATUSES);
export type AccountStatus = z.infer<typeof AccountStatus>;

export const IMPLEMENTATION_STATES = ['not-started', 'in-progress', 'on-hold', 'live'] as const;
export const ImplementationState = z.enum(IMPLEMENTATION_STATES);
export type ImplementationState = z.infer<typeof ImplementationState>;

export const Account = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  normalizedName: z.string().min(1).max(200),
  domain: z.string().min(1).max(200).nullable(),
  parentId: Id.nullable(),
  status: AccountStatus,
  implementation: ImplementationState,
  ownerUserId: Id.nullable(),
  region: Region,
  billingLocation: Location,
  plantLocations: z.array(Location).max(50),
  createdAt: Iso,
  createdSource: OriginSystem,
  doNotContact: z.boolean(),
  // Wave 2, W1 (E10): the disqualification reason a real CRM keeps on the record as a picklist, so
  // the class a discarded account falls into is the rep's own recorded category, never a code
  // inside prose. Optional, so every earlier scenario keeps exactly its shape.
  disqualificationReason: z.string().min(1).max(120).optional(),
});
export type Account = z.infer<typeof Account>;

// --------------------------------------------------------------------------------- contacts

export const Contact = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  name: z.string().min(1).max(160),
  normalizedName: z.string().min(1).max(160),
  email: Email,
  title: z.string().min(1).max(160),
  doNotContact: z.boolean(),
  createdSource: OriginSystem,
  createdAt: Iso,
});
export type Contact = z.infer<typeof Contact>;

// ---------------------------------------------------------------------------- opportunities

export const OPPORTUNITY_STAGES = ['prospecting', 'qualification', 'proposal', 'negotiation', 'closed-won', 'closed-lost'] as const;
export const OpportunityStage = z.enum(OPPORTUNITY_STAGES);
export type OpportunityStage = z.infer<typeof OpportunityStage>;

export const Opportunity = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  name: z.string().min(1).max(200),
  stage: OpportunityStage,
  open: z.boolean(),
  amount: z.number().finite().min(0),
  ownerUserId: Id.nullable(),
  createdAt: Iso,
  closeDate: Iso,
  closedAt: Iso.nullable(),
  source: OriginSystem,
  // Phase 3: the date the deal last entered its stage, so T09 can trace the total to its
  // construction by date rather than by replaying field history.
  stageChangedAt: Iso.optional(),
  // Phase 3: a difference on this deal that the records themselves state, read by a measure
  // policy's cause or open-question field. Optional, so Phase 1 and 2 placements are unchanged.
  differenceCause: z.string().min(1).max(600).optional(),
  openQuestion: z.string().min(1).max(600).optional(),
  // Phase 4 (N09): the day the deal was booked for commission and whether its commission was
  // already paid, so a ruling about the November split classifies real deals. Optional, so
  // Phase 1 to 3 placements keep exactly their shape.
  commissionCloseDate: Day.optional(),
  commissionPaid: z.boolean().optional(),
});
export type Opportunity = z.infer<typeof Opportunity>;

// ------------------------------------------------------------------------------------ leads

// The first touch as Salesforce records it. It can differ from the Outreach activity that
// actually happened; that gap is the subject of M04.
export const FirstTouch = z.strictObject({
  at: Iso,
  system: System,
  recordId: Id,
});
export type FirstTouch = z.infer<typeof FirstTouch>;

export const Lead = z.strictObject({
  id: Id,
  tenantId: TenantId,
  company: z.string().min(1).max(200),
  normalizedCompany: z.string().min(1).max(200),
  domain: z.string().min(1).max(200).nullable(),
  email: Email,
  source: OriginSystem,
  queue: Queue,
  ownerUserId: Id.nullable(),
  region: Region,
  createdAt: Iso,
  firstTouch: FirstTouch.nullable(),
});
export type Lead = z.infer<typeof Lead>;

// ------------------------------------------------------------------------------- activities

export const ACTIVITY_TYPES = [
  'call', 'email', 'meeting', 'task', 'note', 'stage-change',
  'webinar-registration', 'webinar-attendance', 'form-fill', 'page-view', 'sequence-step', 'reply', 'bounce',
] as const;
export const ActivityType = z.enum(ACTIVITY_TYPES);
export type ActivityType = z.infer<typeof ActivityType>;

export const ActivityAbout = z.enum(['account', 'contact', 'lead', 'opportunity']);
export type ActivityAbout = z.infer<typeof ActivityAbout>;

export const Activity = z.strictObject({
  id: Id,
  tenantId: TenantId,
  system: System,
  type: ActivityType,
  whoUserId: Id.nullable(),
  whoLabel: z.string().min(1).max(160),
  when: Iso,
  detail: z.string().min(1).max(600),
  aboutId: Id,
  aboutType: ActivityAbout,
  // Phase 3 (E08): a reply is human or automatic, so code can tell an out-of-office or a
  // no-reply mailbox from a person; a no-reply mailbox and an auto-submitted header are the
  // two records E08 reads. Optional, so Phase 1 and 2 activities keep exactly their shape.
  replyKind: z.enum(['human', 'automatic']).optional(),
  autoSubmitted: z.boolean().optional(),
  // Phase 3 (E08): a meeting is booked or held.
  meetingOutcome: z.enum(['booked', 'held', 'no-show', 'cancelled']).optional(),
  // Phase 3 (E08): whether this result is one the scorecard can stand behind, and whether the
  // opportunity it is about was already in play before the outreach — the two inflated cases.
  countable: z.boolean().optional(),
  alreadyInPlay: z.boolean().optional(),
});
export type Activity = z.infer<typeof Activity>;

// --------------------------------------------------------------------------- field history

export const ChangedBy = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('user'), userId: Id}),
  z.strictObject({kind: z.literal('integration'), name: z.string().min(1).max(160)}),
  z.strictObject({kind: z.literal('rule'), name: z.string().min(1).max(160)}),
]);
export type ChangedBy = z.infer<typeof ChangedBy>;

export const HISTORY_OBJECTS = ['account', 'contact', 'lead', 'opportunity'] as const;
export const HistoryObject = z.enum(HISTORY_OBJECTS);
export type HistoryObject = z.infer<typeof HistoryObject>;

export const FieldHistory = z.strictObject({
  id: Id,
  tenantId: TenantId,
  object: HistoryObject,
  recordId: Id,
  field: z.string().min(1).max(120),
  oldValue: Scalar,
  newValue: Scalar,
  at: Iso,
  changedBy: ChangedBy,
});
export type FieldHistory = z.infer<typeof FieldHistory>;

// ---------------------------------------------------------------------------- routing rules

export const RoutingAssignment = z.strictObject({
  kind: z.enum(['queue', 'user', 'region-owner']),
  value: z.string().min(1).max(200),
});
export type RoutingAssignment = z.infer<typeof RoutingAssignment>;

export const RoutingRule = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  // The condition in the operator's words; the fields it reads are named so a trace can
  // show which read produced the assignment.
  condition: z.string().min(1).max(600),
  fieldsRead: z.array(z.string().min(1).max(120)).min(1).max(20),
  // The same condition as values code can evaluate: each field and the value it matches. The
  // prose above stays its label. Optional, so the Phase 1 rules keep exactly the shape they
  // had; a change job that evaluates a rule (T05) places rules that carry it.
  match: z.array(z.strictObject({field: z.string().min(1).max(120), value: Scalar})).min(1).max(20).optional(),
  assigns: RoutingAssignment,
  // The person who owns the rule and its fix, so a recurring routing cause has a named owner.
  ownerUserId: Id,
  active: z.boolean(),
  // Wave 2, W1 (E10): the policy set the rule belongs to, so "the other rules in the same set" is
  // a field the records state rather than a scan keyed on a shared owner. Optional, so every
  // earlier scenario keeps exactly its shape.
  policySet: z.string().min(1).max(120).optional(),
});
export type RoutingRule = z.infer<typeof RoutingRule>;

// ----------------------------------------------------------------------- suppression lists

export const SuppressionList = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  reason: z.string().min(1).max(300),
  domains: z.array(z.string().min(1).max(200)).max(500),
  emails: z.array(Email).max(500),
  accountIds: z.array(Id).max(500),
  createdAt: Iso,
});
export type SuppressionList = z.infer<typeof SuppressionList>;

// ------------------------------------------------------------------- sequences, enrollments

export const Sequence = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  steps: count,
  ownerUserId: Id.nullable(),
});
export type Sequence = z.infer<typeof Sequence>;

export const ENROLLMENT_STATUSES = ['active', 'paused', 'completed', 'removed'] as const;
export const Enrollment = z.strictObject({
  id: Id,
  tenantId: TenantId,
  sequenceId: Id,
  accountId: Id,
  contactId: Id,
  status: z.enum(ENROLLMENT_STATUSES),
  enrolledAt: Iso,
  removedAt: Iso.nullable(),
  removedReason: z.string().min(1).max(300).nullable(),
  source: OriginSystem,
});
export type Enrollment = z.infer<typeof Enrollment>;

// -------------------------------------------------------------------------- prior cohorts

export const PriorCohort = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  createdAt: Iso,
  memberAccountIds: z.array(Id).max(3000),
  source: OriginSystem,
  // The time a membership row must have been built after to be current: a row built before it was
  // built under the old definition and is stale. Absent when the cohort states none.
  freshSince: Iso.optional(),
  // The order the cohort's members are walked in, so "from this member on" has one meaning.
  // Absent when the cohort states none.
  walkOrder: z.enum(['account-id']).optional(),
});
export type PriorCohort = z.infer<typeof PriorCohort>;

// --------------------------------------------------------------- identity map, transforms

export const IDENTITY_METHODS = ['exact-domain', 'email', 'record-id', 'normalized-name', 'manual'] as const;
export const IdentityMethod = z.enum(IDENTITY_METHODS);
export type IdentityMethod = z.infer<typeof IdentityMethod>;

export const IdentityMap = z.strictObject({
  id: Id,
  tenantId: TenantId,
  externalId: z.string().min(1).max(200),
  accountId: Id,
  method: IdentityMethod,
  mappedAt: Iso,
  source: System,
});
export type IdentityMap = z.infer<typeof IdentityMap>;

export const TransformationLog = z.strictObject({
  id: Id,
  tenantId: TenantId,
  // The event or record the step transformed, and the field it set, so a trace can link the
  // step to the value on the CRM record rather than only by timing.
  externalId: Id,
  field: z.string().min(1).max(120),
  step: z.string().min(1).max(200),
  input: Scalar,
  output: Scalar,
  at: Iso,
});
export type TransformationLog = z.infer<typeof TransformationLog>;

// ------------------------------------------------------------------------ field metadata

// One field of one object, as the CRM holds it: whether it is read-only, and the field the
// records intend consumers to use instead when this one is redundant. A11 makes the old field
// read-only here before retirement, and its migration is a write to this record's `readOnly`.
export const FieldMetadata = z.strictObject({
  id: Id,
  tenantId: TenantId,
  object: z.string().min(1).max(120),
  field: z.string().min(1).max(120),
  readOnly: z.boolean(),
  // The field a consumer should read instead, when this one is redundant. Null when it stands.
  intendedField: z.string().min(1).max(120).nullable(),
});
export type FieldMetadata = z.infer<typeof FieldMetadata>;

// The consumers that reference a field: reports, flows, integrations and dbt models. A11 maps
// them, moves each to the intended field, and makes the old field read-only before retirement.
// A consumer's `field` is a place A11's migration writes (old -> intended), so the change shows
// which consumers moved.
export const CONSUMER_KINDS = ['report', 'flow', 'integration', 'dbt'] as const;
export const ConsumerKind = z.enum(CONSUMER_KINDS);
export type ConsumerKind = z.infer<typeof ConsumerKind>;

export const FieldConsumer = z.strictObject({
  id: Id,
  tenantId: TenantId,
  kind: ConsumerKind,
  name: z.string().min(1).max(200),
  object: z.string().min(1).max(120),
  // The field this consumer reads. A11 moves it to the intended field.
  field: z.string().min(1).max(120),
  // Who owns the consumer, so the hand-off can name them: CS owns process meaning, Data
  // Engineering owns shared models.
  ownerLabel: z.string().min(1).max(120),
  // Wave 2, W1 (A02): the decision the report, flow, integration or dbt model serves, as its own
  // description would state it. A field serves a request's decision when one of its consumers
  // states that decision. Optional, so every earlier scenario keeps exactly its shape.
  decision: z.string().min(1).max(200).optional(),
});
export type FieldConsumer = z.infer<typeof FieldConsumer>;

// ------------------------------------------------------------------------ product events

// A product event as it was attributed: the event id the material names, the account it was
// attributed to, the plant site it occurred at and the queue it was attributed to. A15 traces
// the event id through the identity map to the account it should sit against, then corrects
// the attribution, the site and the queue on this record.
export const ProductEvent = z.strictObject({
  id: Id,
  tenantId: TenantId,
  // The event id the material and the identity map name, like `evt-77210`.
  externalId: Id,
  // The account it was attributed to, often the parent. A15 corrects this.
  attributedAccountId: Id,
  // What the product system records for the site the event occurred at: the site's external
  // key, not an account. The plant account is derived through the identity map, so tracing the
  // join proves the correction rather than reading the answer off the event.
  siteKey: Id,
  // The site text it was attributed to, and the queue it was attributed to. A15 corrects both
  // from the plant account's own records.
  site: z.string().min(1).max(200),
  queue: z.string().min(1).max(120),
  occurredAt: Iso,
});
export type ProductEvent = z.infer<typeof ProductEvent>;

// ------------------------------------------------- Phase 4: define, monitor, communicate
// The read-only records a Phase 4 job reads: a signed definition or ruling and its owner, the
// records it classifies, a field's writer and consumers, an alert's configuration, hourly
// loads, incidents, a business calendar, call language and prior replies, channel messages,
// and an investigation's working records. Every record carries its dates and an id a receipt
// can cite. Nothing here is a computed result: a case's class, a firing or a fact is derived
// by the engine from these records.

export const DEFINITION_KINDS = ['booking-type', 'commission-split', 'field-meaning', 'playbook-policy', 'glossary-term'] as const;
export const DefinitionKind = z.enum(DEFINITION_KINDS);
export type DefinitionKind = z.infer<typeof DefinitionKind>;

// A class of a definition and the condition a case meets to belong to it. The condition is the
// rule as signed; the class a case falls into is computed from the case's facts, never stored.
export const DefinitionClassRecord = z.strictObject({classId: Id, label: z.string().min(1).max(300), when: ConditionSchema.optional()});
export type DefinitionClassRecord = z.infer<typeof DefinitionClassRecord>;

// A signed definition: what it defines, the fields it reads, its classes, who owns it and when
// it took effect. T03's field meaning, N13's booking type.
export const SignedDefinition = z.strictObject({
  id: Id,
  tenantId: TenantId,
  kind: DefinitionKind,
  subject: z.string().min(1).max(300),
  // The signed words, kept beside the typed classes so a reader can see both.
  words: z.string().min(1).max(20000),
  fields: z.array(FieldSpec).min(1).max(50),
  classes: z.array(DefinitionClassRecord).min(2).max(20),
  ownerUserId: Id,
  signedByUserId: Id.nullable(),
  effectiveFrom: Day,
  effectiveTo: Day.nullable(),
  signedAt: Iso,
});
export type SignedDefinition = z.infer<typeof SignedDefinition>;

// A ruling: which decision it records, who decided, what changes, the dates and records it
// covers, and how already-paid cases are treated (N03, N09).
export const Ruling = z.strictObject({
  id: Id,
  tenantId: TenantId,
  subject: z.string().min(1).max(300),
  words: z.string().min(1).max(20000),
  // The rule as typed fields and classes, the same shape a signed definition carries, so a
  // define job reads a ruling by code exactly as it reads a signed definition.
  fields: z.array(FieldSpec).min(1).max(50),
  classes: z.array(DefinitionClassRecord).min(2).max(20),
  decidedByUserId: Id,
  enforcedByUserId: Id.nullable(),
  effectiveFrom: Day,
  effectiveTo: Day.nullable(),
  coveredFrom: Day,
  coveredTo: Day.nullable(),
  // How cases already paid before the ruling are treated, in the ruling's own words.
  alreadyPaidRule: z.string().min(1).max(1000),
  decidedAt: Iso,
});
export type Ruling = z.infer<typeof Ruling>;

// A field's meaning as proposed or agreed (T03), with the owner who signs it.
export const FieldDefinition = z.strictObject({
  id: Id,
  tenantId: TenantId,
  object: z.string().min(1).max(120),
  field: z.string().min(1).max(120),
  subject: z.string().min(1).max(300),
  words: z.string().min(1).max(20000),
  ownerUserId: Id,
  signedByUserId: Id.nullable(),
  effectiveFrom: Day,
  signedAt: Iso,
});
export type FieldDefinition = z.infer<typeof FieldDefinition>;

// Who writes a field: a rule, an integration or a person. T03 traces how a field is populated.
export const FieldWriter = z.strictObject({
  id: Id,
  tenantId: TenantId,
  object: z.string().min(1).max(120),
  field: z.string().min(1).max(120),
  kind: z.enum(['rule', 'integration', 'user']),
  // The rule, integration or person, by name, and the owner accountable for it.
  name: z.string().min(1).max(200),
  ownerUserId: Id.nullable(),
  writtenAt: Iso,
  // Wave 2, W1 (A02): the field-metadata record this writer writes, when the tenant holds one for
  // the same object and field. Null when it does not.
  metadataId: Id.nullable(),
});
export type FieldWriter = z.infer<typeof FieldWriter>;

// An alert's own configuration: the check as it currently stands. It is the input a monitor
// stage reads, never the adjusted rule.
export const AlertConfig = z.strictObject({
  id: Id,
  tenantId: TenantId,
  subject: z.string().min(1).max(300),
  words: z.string().min(1).max(1000),
  measures: z.array(FieldSpec).min(1).max(20),
  fires: ConditionSchema,
  persistence: z.number().int().min(1).max(50),
  destination: z.string().min(1).max(200),
  ownerUserId: Id.nullable(),
  updatedAt: Iso,
});
export type AlertConfig = z.infer<typeof AlertConfig>;

// One hour of loads into a destination: the counts, the load time and the Snowflake timestamp
// (A01, A08).
export const AlertLoad = z.strictObject({
  id: Id,
  tenantId: TenantId,
  feed: z.string().min(1).max(200),
  destination: z.string().min(1).max(200),
  hour: Iso,
  rows: count,
  loadedAt: Iso.nullable(),
  snowflakeTimestamp: Iso.nullable(),
  source: OriginSystem,
});
export type AlertLoad = z.infer<typeof AlertLoad>;

// A real incident: what failed and who owned the fix. A monitor's failure observation cites one.
export const Incident = z.strictObject({
  id: Id,
  tenantId: TenantId,
  feed: z.string().min(1).max(200),
  startedAt: Iso,
  endedAt: Iso.nullable(),
  kind: z.enum(['outage', 'degradation']),
  summary: z.string().min(1).max(1000),
  ownerUserId: Id.nullable(),
  recordedAt: Iso,
});
export type Incident = z.infer<typeof Incident>;

// The tenant's opening hours, the way a CRM keeps business hours: weekly open and close times in
// a time zone, with holidays from the calendar. An hour is a business hour when it falls inside
// them on a business day (M-F3); the calendar says which days are business days, and this record
// says which hours of one are open.
export const BusinessHours = z.strictObject({
  id: Id,
  tenantId: TenantId,
  // The zone the weekly times are stated in; the loads' own offsets carry the same local time.
  timezone: z.string().min(1).max(100),
  // One entry per day the tenant opens; a weekday not named is closed.
  weekly: z.array(z.strictObject({
    day: z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']),
    opens: z.string().regex(/^\d{2}:\d{2}$/),
    closes: z.string().regex(/^\d{2}:\d{2}$/),
  })).min(1).max(7),
  updatedAt: Iso,
});
export type BusinessHours = z.infer<typeof BusinessHours>;

// A day on the business calendar: a holiday or an ordinary working day. A quiet holiday is an
// expected variation, not a failure.
export const CalendarEntry = z.strictObject({
  id: Id,
  tenantId: TenantId,
  date: Day,
  kind: z.enum(['business', 'holiday', 'weekend']),
  label: z.string().min(1).max(200),
  expectedLoads: z.boolean(),
});
export type CalendarEntry = z.infer<typeof CalendarEntry>;

// An on-call runbook: how a responder tells a real failure from expected quiet. It exists for
// its own reasons; a monitor stage builds its adjusted condition from it, never from a record
// that states the adjusted rule.
export const Runbook = z.strictObject({
  id: Id,
  tenantId: TenantId,
  alertId: Id.nullable(),
  title: z.string().min(1).max(300),
  // The discriminator, in the runbook's own words, and the steps a responder follows.
  discriminator: z.string().min(1).max(2000),
  steps: z.array(z.string().min(1).max(600)).min(1).max(30),
  ownerUserId: Id.nullable(),
  updatedAt: Iso,
});
export type Runbook = z.infer<typeof Runbook>;

// A message in a rep channel, and the case it answers (N09). The answer's class is read from
// the message by the teaching check; nothing stores it.
export const ChannelMessage = z.strictObject({
  id: Id,
  tenantId: TenantId,
  channel: z.string().min(1).max(200),
  authorUserId: Id,
  postedAt: Iso,
  text: z.string().min(1).max(4000),
  // The case the message answers, when it answers one, and the message it replies to.
  aboutCaseId: Id.nullable(),
  inReplyToId: Id.nullable(),
});
export type ChannelMessage = z.infer<typeof ChannelMessage>;

// A record in a colleague's work queue, naming the case they have to classify (N13). The case it
// names is the collection a teaching check reads its unseen case from, so the case is chosen by a
// record rather than by scan order, and no class is stored here.
export const ColleagueQueueItem = z.strictObject({
  id: Id,
  tenantId: TenantId,
  userId: Id,
  caseId: Id,
  addedAt: Iso,
});
export type ColleagueQueueItem = z.infer<typeof ColleagueQueueItem>;

// A recorded call: the actual language used (E06).
export const CallRecording = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  occurredAt: Iso,
  source: System,
  participants: z.array(z.string().min(1).max(160)).min(1).max(20),
  transcript: z.string().min(1).max(20000),
});
export type CallRecording = z.infer<typeof CallRecording>;

// Why an account was included in a cohort: the inclusion reason E06 drafts from.
export const CohortMembership = z.strictObject({
  id: Id,
  tenantId: TenantId,
  cohortId: Id,
  accountId: Id,
  reason: z.string().min(1).max(600),
  builtAt: Iso,
});
export type CohortMembership = z.infer<typeof CohortMembership>;

// An investigation's working records: a claim, a record it rests on, an open question, the next
// permitted action, or private context its owner keeps (T17). `environment` marks sandbox
// against live.
export const InvestigationWorking = z.strictObject({
  id: Id,
  tenantId: TenantId,
  subject: z.string().min(1).max(300),
  kind: z.enum(['claim', 'record', 'open-question', 'next-action', 'context']),
  text: z.string().min(1).max(4000),
  ownerUserId: Id,
  environment: z.enum(['sandbox', 'live']),
  aboutId: Id.nullable(),
  recordedAt: Iso,
});
export type InvestigationWorking = z.infer<typeof InvestigationWorking>;

// A test an investigation ran, and where (T17).
export const TestResult = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(300),
  passed: z.boolean(),
  summary: z.string().min(1).max(2000),
  environment: z.enum(['sandbox', 'live']),
  ranAt: Iso,
  aboutId: Id.nullable(),
});
export type TestResult = z.infer<typeof TestResult>;

// A contract an account holds (N13): its own, and its parent's. Real records, so a booking
// type's `ownContract` and `parentContract` are read, not stored.
export const Contract = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  startsAt: Day,
  endsAt: Day,
  seats: count,
  status: z.enum(['active', 'ended']),
  signedAt: Iso,
});
export type Contract = z.infer<typeof Contract>;

// Seats added to a contract, so `seatsAdded` is computed from a real change record.
export const SeatChange = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  contractId: Id,
  seatsAdded: z.number().int().min(0),
  changedAt: Iso,
  reason: z.string().min(1).max(600),
});
export type SeatChange = z.infer<typeof SeatChange>;

// A plant moving between parents mid-month, so `movedParentMidMonth` is computed.
export const ParentTransfer = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  fromParentId: Id.nullable(),
  toParentId: Id.nullable(),
  movedAt: Iso,
});
export type ParentTransfer = z.infer<typeof ParentTransfer>;
// ------------------------------------------------------------- phase 3: measure records

// The collections a measure or plan policy reads, in the tenant's own words. The copy in
// src/contracts/stage-config.ts keeps the client contract free of a server import;
// test/stage-config.test.ts asserts the two agree. Every record below carries its tenantId
// and an id a receipt can cite, and every collection carries its dates.
export const MEASURE_OBJECTS = [
  'opportunity', 'activity', 'account', 'lead',
  'finance-close-line', 'published-figure', 'signed-measure',
  'seat', 'ramp-curve', 'requisition', 'capacity-plan', 'capacity-plan-line',
  'build-log', 'region-coverage',
  // Batch D2: the enrichment, campaign, ramp-evidence, option and reporting-booking records.
  'enrichment-run', 'enrichment-contract', 'campaign-membership', 'cohort-attainment', 'decision-option', 'reporting-booking', 'call-recording',
  // Wave 2 (W2): the coverage rules a shared European allocation is read from (N14), and the
  // growth team's experiment briefs (E09).
  'coverage-rule', 'experiment-brief',
] as const;
export type MeasureObject = (typeof MEASURE_OBJECTS)[number];

// One line of the controller's close: the booked revenue for a deal, or an item Finance booked
// with no CRM deal. It joins to the CRM by the opportunity id it carries, or by the deal name
// it spells. A line with no matching deal is a difference on its own (N05).
export const FinanceCloseLine = z.strictObject({
  id: Id,
  tenantId: TenantId,
  // The deal name Finance used, and its normalized form for the name join.
  opportunityName: z.string().min(1).max(200),
  normalizedOpportunityName: z.string().min(1).max(200),
  // The CRM opportunity id, when Finance recorded one; null for an unmatched booking.
  opportunityId: Id.nullable(),
  amount: z.number().finite(),
  // The period the line is booked in, and the date Finance recognises it.
  period: z.string().min(1).max(40),
  recognizedAt: Iso,
  // The person who can settle a difference on this line.
  ownerUserId: Id.nullable(),
  // A cause or open question Finance itself recorded, read by a measure policy's fields.
  differenceCause: z.string().min(1).max(600).optional(),
  openQuestion: z.string().min(1).max(600).optional(),
});
export type FinanceCloseLine = z.infer<typeof FinanceCloseLine>;

// A number as it was published on a slide: its stated definition and reporting date, and the
// source query and record population it came from. N02 reproduces it or quantifies the
// difference (ADR 0012).
export const PublishedFigure = z.strictObject({
  id: Id,
  tenantId: TenantId,
  label: z.string().min(1).max(200),
  value: z.number().finite(),
  unit: z.string().min(1).max(40).nullable(),
  // The definition the slide states, and the reporting date it states.
  definition: z.string().min(1).max(600),
  reportingDate: z.iso.date(),
  // The source query the presenter ran, and the population it names.
  sourceQuery: z.string().min(1).max(600),
  population: z.string().min(1).max(300),
  ownerUserId: Id.nullable(),
});
export type PublishedFigure = z.infer<typeof PublishedFigure>;

// The signed measure: the definition Finance owns, over an object and field, as of a date.
export const SignedMeasure = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  definition: z.string().min(1).max(1000),
  // The object and field the measure is defined over, and the date it is defined as of.
  object: z.string().min(1).max(120),
  field: z.string().min(1).max(120),
  reportingDate: z.iso.date(),
  signedByUserId: Id,
  signedAt: Iso,
});
export type SignedMeasure = z.infer<typeof SignedMeasure>;

// A named ramp curve: the capacity at each month's place since the start, starting at month 1.
// A lookup step reads it at a whole-number place, held to the curve's ends.
export const RampCurve = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(160),
  monthly: z.array(z.number().finite().min(0)).min(1).max(36),
});
export type RampCurve = z.infer<typeof RampCurve>;

// A seat against a rep: filled or vacant, with its quota, start date, ramp curve and
// requisition. `occupied` is the brief's hard case: a seat can be assigned to a rep and still
// not occupied (N10: "check that an assigned seat is actually occupied").
export const SEAT_STATUSES = ['filled', 'vacant'] as const;
export const Seat = z.strictObject({
  id: Id,
  tenantId: TenantId,
  userId: Id.nullable(),
  region: Region,
  role: UserRole,
  status: z.enum(SEAT_STATUSES),
  occupied: z.boolean(),
  // Monthly quota at full ramp, or 0 for a vacancy.
  monthlyQuota: z.number().finite().min(0),
  startsAt: Iso,
  rampCurveId: Id.nullable(),
  requisitionId: Id.nullable(),
});
export type Seat = z.infer<typeof Seat>;

// A requisition behind a seat, with its status: an open requisition is capacity the plan may
// not yet count.
export const REQUISITION_STATUSES = ['open', 'approved', 'filled', 'cancelled', 'frozen'] as const;
export const Requisition = z.strictObject({
  id: Id,
  tenantId: TenantId,
  title: z.string().min(1).max(200),
  region: Region,
  status: z.enum(REQUISITION_STATUSES),
  openedAt: Iso,
  // The month the requisition is expected to fill, when the records hold one; a vacancy the
  // plan counts from here (N10). Null when no one has stated one.
  expectedStartAt: Iso.nullable(),
  seatId: Id.nullable(),
});
export type Requisition = z.infer<typeof Requisition>;

// The approved capacity plan the rebuilt model is reconciled to (N10). Its lines carry the
// approved amount for one period and region.
export const CapacityPlan = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  approvedByUserId: Id,
  approvedAt: Iso,
});
export type CapacityPlan = z.infer<typeof CapacityPlan>;

export const CapacityPlanLine = z.strictObject({
  id: Id,
  tenantId: TenantId,
  planId: Id,
  period: z.string().min(1).max(40),
  region: Region,
  amount: z.number().finite().min(0),
  // The seat the line is built from, when it is.
  seatId: Id.nullable(),
  // The status of the plan this line belongs to, so a measure or plan finds the approved plan
  // by its record rather than by a tag. 'approved' is the plan actually approved.
  planStatus: z.enum(['draft', 'approved']),
});
export type CapacityPlanLine = z.infer<typeof CapacityPlanLine>;

// One step of a cohort build: what was built for an account, when, and whether it completed. A
// failed or skipped build is E08's negative case.
export const BUILD_LOG_OUTCOMES = ['built', 'failed', 'skipped'] as const;
export const BuildLog = z.strictObject({
  id: Id,
  tenantId: TenantId,
  cohort: z.string().min(1).max(160),
  accountId: Id,
  step: z.string().min(1).max(200),
  builtAt: Iso,
  outcome: z.enum(BUILD_LOG_OUTCOMES),
  ownerUserId: Id.nullable(),
});
export type BuildLog = z.infer<typeof BuildLog>;

// A region's coverage for one period: its response time, its misroutes and overflow, the work
// it stopped covering, and the capacity it has (M14).
export const RegionCoverage = z.strictObject({
  id: Id,
  tenantId: TenantId,
  region: Region,
  period: z.string().min(1).max(40),
  responseMinutes: z.number().finite().min(0),
  misroutes: count,
  overflow: count,
  uncoveredWork: count,
  capacity: count,
});
export type RegionCoverage = z.infer<typeof RegionCoverage>;

// -------------------------------------------- phase 3 measure records (batch D2)

// One provider enrichment run over an account: the provider, the cohort the run belongs to, the
// method it matched on and the key it matched (the domain or the email), the credits it spent and
// what it cost, and when a job last read what it added. A12 reads the runs to compare volume with
// reliable matches; E13 reads them to attribute spend to a cohort and find the refreshes nothing
// reads. Reliability is not stated here: code derives it from the account the key matches.
export const EnrichmentRun = z.strictObject({
  id: Id,
  tenantId: TenantId,
  provider: z.string().min(1).max(200),
  cohort: z.string().min(1).max(160),
  accountId: Id,
  method: z.enum(['domain', 'email', 'name', 'none']),
  matched: z.boolean(),
  // The key the provider matched on: the domain or the email it believed the account has. A run
  // the provider could not match holds no key, so the export leaves it empty.
  matchKey: z.string().max(200),
  creditsUsed: count,
  costUsd: z.number().finite().min(0),
  refreshedAt: Iso,
  // The last time a job read the fields this run added, or null when nothing ever has: E13's
  // abandoned refresh.
  lastUsedAt: Iso.nullable(),
  // The fields this run added that the account did not already hold: a run that added none adds
  // no coverage to the account.
  addedFields: count,
  // The person who owns the run and settles a difference about it.
  ownerUserId: Id.nullable(),
}).superRefine((run, ctx) => {
  if (run.matched && run.matchKey.length === 0) {
    ctx.addIssue({code: 'custom', path: ['matchKey'], message: 'A matched run states the key it matched on.'});
  }
});
export type EnrichmentRun = z.infer<typeof EnrichmentRun>;

// An enrichment provider's contract usage for one cohort and period: what it committed, what it
// used, and the unit cost of a credit. A12 reads the provider's cost from these.
export const EnrichmentContract = z.strictObject({
  id: Id,
  tenantId: TenantId,
  provider: z.string().min(1).max(200),
  cohort: z.string().min(1).max(160),
  period: z.string().min(1).max(40),
  committedCredits: count,
  usedCredits: count,
  unitCostUsd: z.number().finite().min(0),
  ownerUserId: Id.nullable(),
});
export type EnrichmentContract = z.infer<typeof EnrichmentContract>;

// A line as the deal appears in financial reporting: the deal name Finance used, the period and
// amount it recognised, and the cause or open question it recorded. T13 reconciles the operational
// view against this reporting view, so the two populations are read from their own records.
export const ReportingBooking = z.strictObject({
  id: Id,
  tenantId: TenantId,
  dealName: z.string().min(1).max(200),
  normalizedDealName: z.string().min(1).max(200),
  opportunityId: Id.nullable(),
  amount: z.number().finite(),
  period: z.string().min(1).max(40),
  recognizedAt: Iso,
  ownerUserId: Id.nullable(),
  differenceCause: z.string().min(1).max(600).optional(),
  openQuestion: z.string().min(1).max(600).optional(),
});
export type ReportingBooking = z.infer<typeof ReportingBooking>;

// A campaign membership: the campaign an account was included in, why, and when. T04 joins it to
// the opportunities the account holds, so the contribution figure is built from the records
// rather than from a tag.
export const CampaignMembership = z.strictObject({
  id: Id,
  tenantId: TenantId,
  campaign: z.string().min(1).max(200),
  accountId: Id,
  reason: z.string().min(1).max(600),
  enrolledAt: Iso,
});
export type CampaignMembership = z.infer<typeof CampaignMembership>;

// A prior cohort's observed attainment, by tenure month, with the segment it was drawn from and
// the words a reader checks the assumption against. N11 tests the ramp curve against these.
export const CohortAttainment = z.strictObject({
  id: Id,
  tenantId: TenantId,
  cohort: z.string().min(1).max(200),
  segment: z.string().min(1).max(120),
  // The attained production at each tenure month, starting at month 1.
  monthly: z.array(z.number().finite().min(0)).min(1).max(36),
  // The monthly production at full ramp the cohort was planned on: the quota a ramp assumption
  // is written against, read from the cohort's own record rather than a seat's.
  quotaMonthly: z.number().finite().min(0),
  // Why the curve reads as it does, in the analyst's own words.
  basis: z.string().min(1).max(2000),
  ownerUserId: Id.nullable(),
  measuredAt: Iso,
});
export type CohortAttainment = z.infer<typeof CohortAttainment>;

// A strategic option a leader is deciding between: one segment or coverage option for a period,
// with the pipeline its coverage can absorb and the pipeline it is asked to cover. T12 sizes each
// option from its own pipeline, cycle time, coverage, usage and win rate.
export const DecisionOption = z.strictObject({
  id: Id,
  tenantId: TenantId,
  option: z.string().min(1).max(200),
  period: z.string().min(1).max(40),
  // The pipeline the option's coverage can work, and the pipeline it is asked to cover.
  pipeline: z.number().finite().min(0),
  demand: z.number().finite().min(0),
  cycleDays: z.number().finite().min(0),
  coverage: z.number().finite().min(0),
  usage: z.number().finite().min(0),
  winRate: z.number().finite().min(0),
  costUsd: z.number().finite().min(0),
  ownerUserId: Id.nullable(),
});
export type DecisionOption = z.infer<typeof DecisionOption>;

// ------------------------------------------------- P4-D D4: playbook, deals, checks
//
// The records the D4 define and monitor jobs read. A signed rule (M13's playbook policy, T11's
// glossary term) is a signed definition, and a monitor check's configuration is an alert config;
// each stays in its one collection. The kinds below are the ones a real tenant holds on their own.

// A rule in the operating playbook (M13): what it says, who owns it, when it was last reviewed,
// the recurring exceptions it raises and the people who bypass it. The class the rule falls into
// is computed from these fields by the definition, never stored here.
export const PlaybookRule = z.strictObject({
  id: Id,
  tenantId: TenantId,
  title: z.string().min(1).max(300),
  area: z.enum(['sdr', 'partnerships', 'field-marketing', 'ops']),
  ownerUserId: Id.nullable(),
  lastReviewedAt: Iso,
  reviewBy: Day,
  bypassedCount: count,
  exceptionCount: count,
  note: z.string().min(1).max(600),
});
export type PlaybookRule = z.infer<typeof PlaybookRule>;

// The playbook's area-ownership table: one record per area naming who owns that area's policy
// (M13). It is what names an owner for an open rule whose own record has none.
export const PlaybookAreaOwner = z.strictObject({
  id: Id,
  tenantId: TenantId,
  area: z.enum(['sdr', 'partnerships', 'field-marketing', 'ops']),
  ownerUserId: Id,
  recordedAt: Iso,
});
export type PlaybookAreaOwner = z.infer<typeof PlaybookAreaOwner>;

// The comp system's credit record of a deal: its close date, whether its credit was already paid,
// when it transferred to the rep and which region covers it. N08's anonymized training deals and
// M07's live deals are both read as this record.
export const CreditDeal = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  name: z.string().min(1).max(200),
  closedOn: Day,
  paid: z.boolean(),
  // The date the deal transferred to the new rep, when it did, and the region that covers it.
  transferredOn: Day.nullable(),
  region: z.string().min(1).max(40),
  repUserId: Id,
  note: z.string().min(1).max(600),
});
export type CreditDeal = z.infer<typeof CreditDeal>;

// A rep's quota and ramp record (N08): the period it covers, the rep's start date and the quota.
// The start date is a record's own field, not a date the ruling's words state.
export const RepQuota = z.strictObject({
  id: Id,
  tenantId: TenantId,
  userId: Id,
  startsOn: Day,
  period: z.string().min(1).max(40),
  quota: z.number().finite().min(0),
});
export type RepQuota = z.infer<typeof RepQuota>;

// A coverage rule (N08): which region is covered, by whom, from when. It states who owns a
// region's coverage, so a deal's coverage owner is read from a record.
export const CoverageRule = z.strictObject({
  id: Id,
  tenantId: TenantId,
  region: z.string().min(1).max(40),
  coveredByUserId: Id,
  effectiveFrom: Day,
});
export type CoverageRule = z.infer<typeof CoverageRule>;

// One recorded run of a check: the measures it read, the record it was about, and what really
// happened then — a failure, an expected variation or normal — never where the check fired. A
// time series states the instant it was observed; a replay of cases states none.
export const CheckRun = z.strictObject({
  id: Id,
  tenantId: TenantId,
  checkId: Id,
  key: z.string().min(1).max(120),
  at: Iso.nullable(),
  values: z.array(z.strictObject({field: z.string().min(1).max(120), value: Scalar})).min(1).max(20),
  result: z.enum(['failure', 'variation', 'normal']),
  note: z.string().min(1).max(600),
  recordedAt: Iso,
});
export type CheckRun = z.infer<typeof CheckRun>;

// One question the field raised in an office-hours session, and the record and rule it is about
// (M07). A session log holds the question, who asked it and when, and what it is about; the answer
// or the owner and the next action are what the run works out, never stored here.
export const SessionQuestion = z.strictObject({
  id: Id,
  tenantId: TenantId,
  sessionId: Id,
  askedByUserId: Id,
  askedAt: Iso,
  question: z.string().min(1).max(1000),
  aboutRecordId: Id,
  aboutRuleId: Id,
});
export type SessionQuestion = z.infer<typeof SessionQuestion>;

// --------------------------------------------- phase 4 (P4-D): the change jobs' assets
// A surface, job or integration an operator changes: a scheduled flow, a refresh, a report, a
// dashboard, a signal, a pilot or a service credential. A change job reads its state, its
// cursor, its version and its replacement from the records and writes the change back through
// the sandbox. Every field is one a real tenant holds, and none holds the change's result.
export const ASSET_KINDS = ['scheduled-flow', 'refresh', 'report', 'dashboard', 'signal', 'pilot', 'credential'] as const;
export const AssetKind = z.enum(ASSET_KINDS);
export type AssetKind = z.infer<typeof AssetKind>;

export const ASSET_STATES = ['active', 'paused', 'failed', 'degraded', 'draft', 'retired'] as const;
export const AssetState = z.enum(ASSET_STATES);
export type AssetState = z.infer<typeof AssetState>;

export const Asset = z.strictObject({
  id: Id,
  tenantId: TenantId,
  name: z.string().min(1).max(200),
  kind: AssetKind,
  state: AssetState,
  // What the asset does, in its own words.
  description: z.string().min(1).max(600),
  system: z.string().min(1).max(80),
  region: Region,
  ownerUserId: Id.nullable(),
  // The record the asset processes next: a freeze's resume boundary.
  cursor: z.string().min(1).max(200).nullable(),
  // The version of the asset's own code or rule, so a repair is visible.
  version: z.number().int().min(0),
  // The asset that survives (T10: the replacement for a retired surface).
  replacementId: Id.nullable(),
  // The field the asset writes, when it writes one (A14: the isolated output).
  field: z.string().min(1).max(120).nullable(),
  updatedAt: Iso,
  // When the asset was paused: a resume reads the interval since from this, and from nothing else.
  // Absent on an asset that was never paused. `updatedAt` is any update, so it is not this.
  pausedAt: Iso.optional(),
  // When the asset's change was approved to run (a pilot's go-ahead): what "since the approval"
  // reads. Absent on an asset no one approved.
  approvedAt: Iso.optional(),
  // The prior cohort the asset builds (a refresh) or launches to (a play), by id: the link is a
  // record fact, never a name matched against `field`.
  cohortId: Id.optional(),
});
export type Asset = z.infer<typeof Asset>;

// One item of work a failed integration interrupted (A10): the record it was writing, the error
// it failed with and when, and its state. It holds no disposition or evidence: the recovery this
// job performs establishes those from its own write, its readback and the failure record.
export const WORK_ITEM_STATES = ['pending', 'replayed', 'skipped'] as const;
export const WorkItem = z.strictObject({
  id: Id,
  tenantId: TenantId,
  integrationId: Id,
  name: z.string().min(1).max(200),
  // The record the write was for when the credential failed.
  recordId: Id,
  state: z.enum(WORK_ITEM_STATES),
  // The error the write failed with, and when it failed.
  error: z.string().min(1).max(600),
  failedAt: Iso,
});
export type WorkItem = z.infer<typeof WorkItem>;

// Wave 2, W1 (M09): a regional owner's contest of a territory move, as a real CRM holds it: the
// account it names and the region the move would send it to, with the owner who contests it. A note
// that names no move is not a contest.
export const Contest = z.strictObject({
  id: Id,
  tenantId: TenantId,
  accountId: Id,
  requestedRegion: Region,
  ownerUserId: Id,
  reason: z.string().min(1).max(600),
  recordedAt: Iso,
});
export type Contest = z.infer<typeof Contest>;

// ------------------------------------------------------------------------- ground truth

export const DISPOSITIONS = [
  'send', 'workable', 'hold', 'withhold', 'exclude', 'reassign', 'escalate', "can't check",
  'customer', 'not-a-customer', 'missed-work', 'missing-activity', 'wrong-queue',
  // Wave 2, W1: A03's run records, and M09's territory request and published-list comparison.
  'missing-write', 'duplicate-task', 'correct', 'approved', 'contested',
  'matches', 'discrepancy-explained', 'discrepancy-unexplained',
  // A02's field, view and report requests.
  'small-change', 'source-repair', 'workable-alternative', 'duplicate-retire', 'inactive',
] as const;
export const Disposition = z.enum(DISPOSITIONS);
export type Disposition = z.infer<typeof Disposition>;

// The record-derived facts a screen check can fire on. Each job uses the subset its stage
// policy names; a candidate's checks are computed from the records it cites, not typed.
export const SCREEN_CHECK_KINDS = [
  'exact-domain-match', 'uncertain-name-match', 'uncertain-location-match', 'shared-name',
  'subsidiary-of-customer', 'no-account-found', 'missing-domain', 'missing-location', 'ambiguous-name',
  'customer', 'open-implementation', 'open-opportunity', 'recent-touch', 'do-not-contact', 'suppression',
  'owner-departed', 'owner-unowned', 'owner-wrong-region', 'owner-duplicate', 'named-book-conflict',
  'prior-cohort-membership', 'second-contact-reentry', 'no-conflict', 'checked-nonmatch',
  'resolved-by-name',
  // Lead candidates: the checks a stale-work screen fires on the lead itself (M04, M08).
  'untouched', 'missing-writeback', 'wrong-queue', 'misrouted',
  // Wave 2 receiving screens (ADR 0015): a row read against a carried rule or parent, and a rep
  // read against the rollup (N01).
  'matched-by-carried-rule', 'sibling-of-carried-parent', 'similar-name-to-carried-parent',
  'unlinked-plant', 'absent-from-rollup',
  // Wave 2, W4 (N07 "Find structural errors in the commercial model"): the five structural errors
  // the partner's words name, and the row whose record the tenant no longer holds. The two lists
  // must agree (test/stage-config.test.ts).
  'unmapped-rep', 'orphan-plant', 'duplicate-expansion', 'ownerless-territory', 'vacant-seat-carrying-quota',
  'no-record-found',
] as const;
export const ScreenCheckKind = z.enum(SCREEN_CHECK_KINDS);
export type ScreenCheckKind = z.infer<typeof ScreenCheckKind>;

export const ScreenCandidateTruth = z.strictObject({
  candidateId: Id,
  subject: z.string().min(1).max(300),
  disposition: Disposition,
  checks: z.array(ScreenCheckKind).max(12),
  reason: z.string().min(1).max(600),
  decidingRecordIds: z.array(Id).max(20),
});
export type ScreenCandidateTruth = z.infer<typeof ScreenCandidateTruth>;

export const ScreenGroundTruth = z.strictObject({
  shape: z.literal('screen'),
  // The checks in order, each with the disposition it gives, in the operator's words.
  policy: z.array(z.string().min(1).max(300)).min(1).max(40),
  candidates: z.array(ScreenCandidateTruth).min(1).max(80),
}).superRefine((truth, ctx) => {
  const seen = new Set<string>();
  truth.candidates.forEach((candidate, index) => {
    if (seen.has(candidate.candidateId)) {
      ctx.addIssue({code: 'custom', path: ['candidates', index, 'candidateId'], message: 'Duplicate candidate ' + candidate.candidateId + '.'});
    }
    seen.add(candidate.candidateId);
  });
});

export type ScreenGroundTruth = z.infer<typeof ScreenGroundTruth>;

export const TimelineStep = z.strictObject({
  eventId: Id,
  sourceRecordId: Id,
  source: z.string().min(1).max(80),
  when: Iso,
  summary: z.string().min(1).max(300),
});
export type TimelineStep = z.infer<typeof TimelineStep>;

export const ExceptionTruth = z.strictObject({
  exceptionId: Id,
  subject: z.string().min(1).max(300),
  cause: z.string().min(1).max(300),
  owner: z.string().min(1).max(120),
  decidingRecordIds: z.array(Id).min(1).max(20),
  // The outcome the scenario planted for this exception's row, so a screen row can be compared
  // with it (M04 gives each exception its own cause, so its own disposition).
  disposition: Disposition,
});
export type ExceptionTruth = z.infer<typeof ExceptionTruth>;

export const InvestigateGroundTruth = z.strictObject({
  shape: z.literal('investigate'),
  subject: z.string().min(1).max(300),
  // The steps a correct record goes through, in order, e.g. created -> routed -> owned -> touched.
  expectedPath: z.array(z.string().min(1).max(120)).min(2).max(12),
  timeline: z.array(TimelineStep).min(5).max(40),
  firstDivergence: z.strictObject({
    eventId: Id,
    step: z.string().min(1).max(120),
    whyFirst: z.string().min(1).max(600),
    expectedEventIds: z.array(Id).max(20),
  }),
  cause: z.string().min(1).max(600),
  // The records the planted cause rests on, so the engine's cause can be compared structurally.
  causeRecordIds: z.array(Id).min(1).max(20),
  // The outcome the scenario planted for the marker row itself (M04/M08, whose investigation is
  // preceded by a screen). Absent for a job with no screen.
  markerDisposition: Disposition.optional(),
  owner: z.string().min(1).max(120),
  // M04 and M08 screen after investigating: each exception with its cause and owner.
  exceptions: z.array(ExceptionTruth).max(40),
});
export type InvestigateGroundTruth = z.infer<typeof InvestigateGroundTruth>;

// A change job's truth: the writes the policy previews and the places outside the write set it
// must leave as they are, read by the scenario from the records it placed. The acceptance
// compares the gate's preview and controls with this.
export const ChangeGroundTruth = z.strictObject({
  shape: z.literal('change'),
  writes: z.array(z.strictObject({recordId: Id, object: z.string().min(1).max(120), field: z.string().min(1).max(120), before: Scalar, after: Scalar})).min(1).max(500),
  controls: z.array(z.strictObject({recordId: Id, object: z.string().min(1).max(120), field: z.string().min(1).max(120)})).min(1).max(500),
  // The records a `readback-matches` criterion names beyond the asset the change writes (F3): the
  // records the stage that checks it must list, and the criterion must cite, by local criterion id.
  // Optional: a change job whose criterion names only the written asset states none.
  reads: z.array(z.strictObject({criterionId: Id, recordIds: z.array(Id).min(1).max(100)})).max(4).optional(),
});
export type ChangeGroundTruth = z.infer<typeof ChangeGroundTruth>;

// A Phase 4 job's truth, written by hand from the records the scenario placed: each case's
// class, the unseen case's class and who answered it, where the check fires, and the facts a
// draft may say (by id). The acceptance compares the stream with it.
export const Phase4GroundTruth = z.strictObject({
  shape: z.enum(['define', 'monitor', 'communicate']),
  cases: z.array(z.strictObject({caseId: Id, classId: Id})).max(200).optional(),
  teaching: z.array(z.strictObject({caseId: Id, classId: Id})).max(50).optional(),
  firings: z.array(z.boolean()).max(1000).optional(),
  factIds: z.array(Id).max(200).optional(),
  // R-F6: the repeated confusion the job answered — the cases the same wrong answer was given
  // on and the message that gave it — and the case that became the revised worked example.
  confusion: z.array(z.strictObject({caseId: Id, answerClassId: Id, messageId: Id})).max(20).optional(),
  revisedExample: Id.optional(),
  // The rows a define stage writes to a table region, as the scenario placed them (N03's ruling
  // terms, T03's consumers): each row's key, its cells and the records its receipts cite.
  rows: z.array(z.strictObject({
    regionId: z.string().min(1).max(200),
    key: z.string().min(1).max(200),
    cells: z.array(z.string().min(1).max(20000)).min(1).max(12),
    receipts: z.array(z.strictObject({sourceId: z.string().min(1).max(120), recordId: z.string().min(1).max(200), field: z.string().min(1).max(120).optional()})).min(1).max(20),
  })).max(100).optional(),
  // The values a stage establishes from the records for a fields-recorded criterion, by field
  // (M13's branch and deletion list, A13's branch and evidence, M07's answers). A value an
  // operator answers is not truth and is not listed here.
  fields: z.array(z.strictObject({field: z.string().min(1).max(120), value: z.string().min(1).max(2000)})).max(12).optional(),
});
export type Phase4GroundTruth = z.infer<typeof Phase4GroundTruth>;

// A measure job's truth: every figure's value as the scenario placed it, the reconciliation's
// differences with their amounts, kinds, causes or questions and owners, and the fields the
// stage records. Written by hand from the placements, never by calling the engine.
export const MeasureTruthDifference = z.strictObject({
  differenceId: Id,
  amount: z.number().finite(),
  kind: z.enum(['data-error', 'definition', 'movement']).optional(),
  // One of cause or openQuestion, whichever the engine is held to.
  cause: z.string().min(1).max(600).optional(),
  openQuestion: z.string().min(1).max(600).optional(),
  owner: z.string().min(1).max(200),
});
export type MeasureTruthDifference = z.infer<typeof MeasureTruthDifference>;

export const MeasureGroundTruth = z.strictObject({
  shape: z.literal('measure'),
  // Every figure the stage settles, by key, at the value the placement gives it.
  figures: z.array(z.strictObject({key: Id, value: z.number().finite()})).min(1).max(12),
  reconciliation: z.strictObject({
    reconciliationId: Id,
    left: Id,
    right: Id,
    differences: z.array(MeasureTruthDifference).max(200),
  }).optional(),
  // The values the stage records for its fields-recorded criteria, by field.
  fields: z.array(z.strictObject({field: z.string().min(1).max(120), value: z.string().min(1).max(600)})).max(12).optional(),
});
export type MeasureGroundTruth = z.infer<typeof MeasureGroundTruth>;

// A plan job's truth: the input a person changes, and every step's value in both cases and the
// gap after the change. Written by hand from the placements.
export const PlanGroundTruth = z.strictObject({
  shape: z.literal('plan'),
  scenarioId: Id,
  // The input the operator changes, and the values the truth expects after the change.
  change: z.strictObject({stepId: Id, baseline: z.number().finite().optional(), scenario: z.number().finite().optional()}),
  // Every step's values after the change, by step id.
  steps: z.array(z.strictObject({stepId: Id, baseline: z.number().finite(), scenario: z.number().finite(), gap: z.number().finite()})).min(1).max(1000),
  fields: z.array(z.strictObject({field: z.string().min(1).max(120), value: z.string().min(1).max(600)})).max(12).optional(),
});
export type PlanGroundTruth = z.infer<typeof PlanGroundTruth>;

// A job that both measures and plans (N10): the measure truth for its measure stage and the plan
// truth for its plan stage.
export const MeasurePlanGroundTruth = z.strictObject({
  shape: z.literal('measure-plan'),
  measure: MeasureGroundTruth,
  plan: PlanGroundTruth,
});
export type MeasurePlanGroundTruth = z.infer<typeof MeasurePlanGroundTruth>;

// A job of several shapes has one truth per stage (ADR 0015). Each stage's truth is the
// single-shape truth that stage's shape already has, written by hand from the placements; a
// stage that runs no engine and only records what earlier stages established states the fields
// it records instead. The carries hold the items each part takes, by id. Nothing here is
// computed by calling an engine.
export const StageTruth = z.discriminatedUnion('shape', [ScreenGroundTruth, InvestigateGroundTruth, ChangeGroundTruth, Phase4GroundTruth, MeasureGroundTruth, PlanGroundTruth]);
export type StageTruth = z.infer<typeof StageTruth>;

export const StagedGroundTruth = z.strictObject({
  shape: z.literal('staged'),
  stages: z.array(z.strictObject({
    stageId: Id,
    // The stage's own result, when the stage runs an engine.
    truth: StageTruth.optional(),
    // The values the stage records from the records for its fields-recorded criteria. A value
    // the operator supplies is the operator's answer, not truth, and is not listed.
    fields: z.array(z.strictObject({field: z.string().min(1).max(120), value: z.string().min(1).max(2000)})).max(12).optional(),
  }).refine((stage) => stage.truth !== undefined || (stage.fields?.length ?? 0) > 0, 'A stage truth states its result or the fields it records.')).min(2).max(4),
  carries: z.array(z.strictObject({to: Id, as: Id, from: Id, itemIds: z.array(z.string().min(1).max(300)).min(1).max(500)})).max(8),
}).superRefine((truth, ctx) => {
  const seen = new Set<string>();
  for (const [index, carry] of truth.carries.entries()) {
    const key = carry.to + '\u0000' + carry.as;
    if (seen.has(key)) ctx.addIssue({code: 'custom', path: ['carries', index, 'as'], message: 'Stage ' + carry.to + ' is given part ' + carry.as + ' twice.'});
    seen.add(key);
  }
});
export type StagedGroundTruth = z.infer<typeof StagedGroundTruth>;

export const GroundTruth = z.discriminatedUnion('shape', [ScreenGroundTruth, InvestigateGroundTruth, ChangeGroundTruth, Phase4GroundTruth, MeasureGroundTruth, PlanGroundTruth, MeasurePlanGroundTruth, StagedGroundTruth]);
export type GroundTruth = z.infer<typeof GroundTruth>;

// ---------------------------------------------- wave 2 (W2): the experiment brief (E09)
//
// The growth team's own brief for a play: what the play is called, the metric it is judged on,
// the bar it must clear and the cost above which the review stops funding it, with the owner who
// set them, the approver and the date the play started. No field of the brief names a call: the
// call is the job's to make from these numbers, never a record's to state.
export const ExperimentBrief = z.strictObject({
  id: Id,
  tenantId: TenantId,
  // The play the brief judges.
  name: z.string().min(1).max(200),
  // The metric it is judged on, in the growth team's own words.
  metric: z.string().min(1).max(200),
  // The bar the play must clear, and the cost above which the review stops funding it.
  targetCostUsd: z.number().finite().min(0),
  stopsAboveCostUsd: z.number().finite().min(0),
  // Who set the bars, who approved them, and when the play started.
  ownerUserId: Id,
  approvedByUserId: Id,
  startedAt: Iso,
});
export type ExperimentBrief = z.infer<typeof ExperimentBrief>;

// ------------------------------------------------------------------------------ scenarios

export const MATERIAL_KINDS = ['file', 'paste', 'message', 'report', 'record'] as const;
export const Material = z.strictObject({
  id: Id,
  title: z.string().min(1).max(300),
  kind: z.enum(MATERIAL_KINDS),
  text: z.string().min(1).max(20000),
});
export type Material = z.infer<typeof Material>;

export const ScenarioPlacement = z.strictObject({
  jobId: LibraryJobId,
  persona: z.enum(PERSONAS),
  request: z.string().min(1).max(20000),
  material: z.array(Material).min(1).max(10),
  groundTruth: GroundTruth,
});
export type ScenarioPlacement = z.infer<typeof ScenarioPlacement>;

// ---------------------------------------------------------------------------------- tenant

export const Tenant = z.strictObject({
  tenantId: TenantId,
  seed: z.string().min(1).max(120),
  // The instant the tenant believes it is, so every relative window is read from the data
  // rather than from the clock of whoever runs the job.
  asOf: Iso,
  accounts: z.array(Account),
  contacts: z.array(Contact),
  users: z.array(User),
  opportunities: z.array(Opportunity),
  leads: z.array(Lead),
  activities: z.array(Activity),
  fieldHistory: z.array(FieldHistory),
  routingRules: z.array(RoutingRule),
  suppressionLists: z.array(SuppressionList),
  sequences: z.array(Sequence),
  enrollments: z.array(Enrollment),
  priorCohorts: z.array(PriorCohort),
  identityMap: z.array(IdentityMap),
  transformations: z.array(TransformationLog),
  fieldMetadata: z.array(FieldMetadata),
  fieldConsumers: z.array(FieldConsumer),
  productEvents: z.array(ProductEvent),
  // Phase 4 records, each read-only and cited by a receipt.
  signedDefinitions: z.array(SignedDefinition),
  rulings: z.array(Ruling),
  fieldDefinitions: z.array(FieldDefinition),
  fieldWriters: z.array(FieldWriter),
  alertConfigs: z.array(AlertConfig),
  alertLoads: z.array(AlertLoad),
  incidents: z.array(Incident),
  businessHours: z.array(BusinessHours),
  businessCalendar: z.array(CalendarEntry),
  runbooks: z.array(Runbook),
  channelMessages: z.array(ChannelMessage),
  colleagueQueueItems: z.array(ColleagueQueueItem),
  callRecordings: z.array(CallRecording),
  cohortMemberships: z.array(CohortMembership),
  investigationWorking: z.array(InvestigationWorking),
  testResults: z.array(TestResult),
  contracts: z.array(Contract),
  seatChanges: z.array(SeatChange),
  parentTransfers: z.array(ParentTransfer),
  // Phase 3 measure and plan records (ADR 0012). Every one is read-only to the runtime; a
  // scenario places them, and an engine reads them through the scoped source.
  financeCloseLines: z.array(FinanceCloseLine),
  publishedFigures: z.array(PublishedFigure),
  signedMeasures: z.array(SignedMeasure),
  rampCurves: z.array(RampCurve),
  seats: z.array(Seat),
  requisitions: z.array(Requisition),
  capacityPlans: z.array(CapacityPlan),
  capacityPlanLines: z.array(CapacityPlanLine),
  buildLogs: z.array(BuildLog),
  regionCoverage: z.array(RegionCoverage),
  // Batch D2's measure records (ADR 0012), read-only to the runtime.
  enrichmentRuns: z.array(EnrichmentRun),
  enrichmentContracts: z.array(EnrichmentContract),
  campaignMemberships: z.array(CampaignMembership),
  cohortAttainments: z.array(CohortAttainment),
  decisionOptions: z.array(DecisionOption),
  reportingBookings: z.array(ReportingBooking),
  // P4-D D4 records. A signed rule and a check's configuration stay in signedDefinitions and
  // alertConfigs; these are the kinds a real tenant holds on their own.
  playbookRules: z.array(PlaybookRule),
  playbookAreaOwners: z.array(PlaybookAreaOwner),
  creditDeals: z.array(CreditDeal),
  repQuotas: z.array(RepQuota),
  coverageRules: z.array(CoverageRule),
  checkRuns: z.array(CheckRun),
  sessionQuestions: z.array(SessionQuestion),
  // Phase 4 (P4-D): the change jobs' assets and one integration's interrupted work.
  assets: z.array(Asset),
  workItems: z.array(WorkItem),
  contests: z.array(Contest),
  // Wave 2 (W2): the growth team's experiment briefs.
  experimentBriefs: z.array(ExperimentBrief),
  scenarios: z.array(ScenarioPlacement),
});
export type Tenant = z.infer<typeof Tenant>;
