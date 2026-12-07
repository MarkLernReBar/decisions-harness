// The deterministic tenant generator (docs/operator-surface-runtime.md, "The synthetic
// tenant"). buildTenant(seed, tenantId) draws a believable background population from the
// seed, then lets each scenario place its own records into it. The same seed and tenant id
// give byte-identical output.
import {AS_OF, closedAfter, norm, slugify, at, iso, DAY, HOUR} from './scenarios/support.ts';
import {SCENARIOS} from './scenarios/index.ts';
import type {
  Account, Activity, AlertConfig, AlertLoad, Asset, BuildLog, BusinessHours, CalendarEntry, CallRecording, CampaignMembership, CapacityPlan, CapacityPlanLine, ChannelMessage, CheckRun, CohortAttainment,
  CohortMembership, ColleagueQueueItem, Contact, Contract, CoverageRule, CreditDeal, DecisionOption, EnrichmentContract, EnrichmentRun, Enrollment, ExperimentBrief, FieldConsumer, FieldDefinition, FieldHistory, ReportingBooking,
  FieldMetadata, FieldWriter, FinanceCloseLine, IdentityMap, Incident, InvestigationWorking, Lead, Location,
  Opportunity, ParentTransfer, PlaybookAreaOwner, PlaybookRule, PriorCohort, ProductEvent, PublishedFigure, RampCurve, RegionCoverage, RepQuota, Requisition, RoutingRule, Ruling, Runbook,
  ScenarioPlacement, Seat, SeatChange, Sequence, SignedDefinition, SignedMeasure, SuppressionList, Tenant, TestResult,
  TransformationLog, User, SessionQuestion, WorkItem, Contest,
} from './model.ts';

// --------------------------------------------------------------------------------- rng

// A 32-bit string hash, so a string or number seed is accepted.
export function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// mulberry32: a small, fast, seeded generator. Determinism is the point; it is not crypto.
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --------------------------------------------------------------------------------- types

type NewRecord<T> = Omit<T, 'id' | 'tenantId'>;
type Derived<T, K extends keyof T> = Omit<T, 'id' | 'tenantId' | K> & Partial<Pick<T, K>>;

// The scenario cast: the named colleagues every scenario reuses. They are placed once, the
// first time a scenario asks, so one person is one user record across the whole tenant.
export type Cast = {
  marcus: User; elena: User; tobias: User; rafael: User; owen: User; sara: User;
  amara: User; hassan: User; ingrid: User; ellis: User; asha: User;
};

const CAST_SPECS: readonly {
  key: keyof Cast; name: string; role: User['role']; region: User['region'];
  queue?: User['queue']; active?: boolean; departedDays?: number;
}[] = [
  {key: 'marcus', name: 'Marcus Whitfield', role: 'ae', region: 'north-america'},
  {key: 'elena', name: 'Elena Novak', role: 'ae', region: 'emea'},
  {key: 'tobias', name: 'Tobias Hagen', role: 'ae', region: 'north-america', active: false, departedDays: 45},
  {key: 'rafael', name: 'Rafael Duarte', role: 'ae', region: 'emea'},
  {key: 'owen', name: 'Owen Brennan', role: 'ae', region: 'north-america'},
  {key: 'sara', name: 'Sara Okafor', role: 'manager', region: 'north-america'},
  {key: 'amara', name: 'Amara Osei', role: 'manager', region: 'north-america'},
  {key: 'hassan', name: 'Hassan Petrov', role: 'manager', region: 'emea'},
  {key: 'ingrid', name: 'Ingrid Lindqvist', role: 'ae', region: 'emea'},
  {key: 'ellis', name: 'Ellis Park', role: 'ops', region: 'north-america'},
  {key: 'asha', name: 'Asha Benjamin', role: 'ops', region: 'north-america'},
];

// ------------------------------------------------------------------------------- builder

// The builder is how a scenario puts a record into the tenant. It assigns the id and the
// tenantId, so a scenario cannot write into another tenant or pick a colliding id.
export class TenantBuilder {
  readonly tenantId: string;
  private readonly rng: () => number;
  private readonly counters = new Map<string, number>();

  readonly accounts: Account[] = [];
  readonly contacts: Contact[] = [];
  readonly users: User[] = [];
  readonly opportunities: Opportunity[] = [];
  readonly leads: Lead[] = [];
  readonly activities: Activity[] = [];
  readonly history: FieldHistory[] = [];
  readonly routingRules: RoutingRule[] = [];
  readonly suppressionLists: SuppressionList[] = [];
  readonly sequences: Sequence[] = [];
  readonly enrollments: Enrollment[] = [];
  readonly priorCohorts: PriorCohort[] = [];
  readonly identityMaps: IdentityMap[] = [];
  readonly transformations: TransformationLog[] = [];
  readonly fieldMetadataRecords: FieldMetadata[] = [];
  readonly fieldConsumers: FieldConsumer[] = [];
  readonly productEvents: ProductEvent[] = [];
  // Phase 4 collections, placed by the Phase 4 scenarios.
  readonly signedDefinitions: SignedDefinition[] = [];
  readonly rulings: Ruling[] = [];
  readonly fieldDefinitions: FieldDefinition[] = [];
  readonly fieldWriters: FieldWriter[] = [];
  readonly alertConfigs: AlertConfig[] = [];
  readonly alertLoads: AlertLoad[] = [];
  readonly incidents: Incident[] = [];
  readonly businessHours: BusinessHours[] = [];
  readonly businessCalendar: CalendarEntry[] = [];
  readonly runbooks: Runbook[] = [];
  readonly channelMessages: ChannelMessage[] = [];
  readonly colleagueQueueItems: ColleagueQueueItem[] = [];
  readonly callRecordings: CallRecording[] = [];
  readonly cohortMemberships: CohortMembership[] = [];
  readonly investigationWorking: InvestigationWorking[] = [];
  readonly testResults: TestResult[] = [];
  readonly contracts: Contract[] = [];
  readonly seatChanges: SeatChange[] = [];
  readonly parentTransfers: ParentTransfer[] = [];
  readonly financeCloseLines: FinanceCloseLine[] = [];
  readonly publishedFigures: PublishedFigure[] = [];
  readonly signedMeasures: SignedMeasure[] = [];
  readonly rampCurves: RampCurve[] = [];
  readonly seats: Seat[] = [];
  readonly requisitions: Requisition[] = [];
  readonly capacityPlans: CapacityPlan[] = [];
  readonly capacityPlanLines: CapacityPlanLine[] = [];
  readonly buildLogs: BuildLog[] = [];
  readonly regionCoverageRecords: RegionCoverage[] = [];
  // Batch D2's measure records.
  readonly enrichmentRuns: EnrichmentRun[] = [];
  readonly enrichmentContracts: EnrichmentContract[] = [];
  readonly campaignMemberships: CampaignMembership[] = [];
  readonly cohortAttainments: CohortAttainment[] = [];
  readonly decisionOptions: DecisionOption[] = [];
  readonly reportingBookings: ReportingBooking[] = [];
  // P4-D D4 records: the playbook rules, the anonymized training deals, and a check's runs and notes.
  readonly playbookRules: PlaybookRule[] = [];
  readonly playbookAreaOwners: PlaybookAreaOwner[] = [];
  readonly creditDeals: CreditDeal[] = [];
  readonly repQuotas: RepQuota[] = [];
  readonly coverageRules: CoverageRule[] = [];
  readonly checkRuns: CheckRun[] = [];
  readonly sessionQuestions: SessionQuestion[] = [];
  // Phase 4 (P4-D): the change jobs' assets and the interrupted work A10 accounts for.
  readonly assets: Asset[] = [];
  readonly workItems: WorkItem[] = [];
  readonly contests: Contest[] = [];
  readonly experimentBriefs: ExperimentBrief[] = [];
  readonly scenarios: ScenarioPlacement[] = [];

  constructor(tenantId: string, rng: () => number) {
    this.tenantId = tenantId;
    this.rng = rng;
  }

  random(): number {
    return this.rng();
  }

  between(min: number, max: number): number {
    return min + this.rng() * (max - min);
  }

  int(min: number, maxInclusive: number): number {
    return min + Math.floor(this.rng() * (maxInclusive - min + 1));
  }

  pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.rng() * items.length)];
    if (item === undefined) throw new Error('cannot pick from an empty list');
    return item;
  }

  private castValue: Cast | null = null;

  // The shared cast, placed once and reused by every scenario that names these people.
  cast(): Cast {
    if (this.castValue) return this.castValue;
    const made = {} as Record<keyof Cast, User>;
    for (const spec of CAST_SPECS) {
      made[spec.key] = this.user({
        name: spec.name,
        email: spec.name.toLowerCase().replace(/[^a-z]+/g, '.') + '@lindenfold.example',
        role: spec.role,
        region: spec.region,
        queue: spec.queue ?? null,
        managerUserId: null,
        active: spec.active ?? true,
        departedAt: spec.departedDays === undefined ? null : iso(at(-spec.departedDays, 10)),
      });
    }
    made.elena.managerUserId = made.hassan.id;
    made.ingrid.managerUserId = made.hassan.id;
    made.rafael.managerUserId = made.hassan.id;
    made.marcus.managerUserId = made.amara.id;
    made.owen.managerUserId = made.amara.id;
    made.tobias.managerUserId = made.amara.id;
    this.castValue = made as Cast;
    return this.castValue;
  }

  private nextId(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, n);
    return prefix + '-' + String(n).padStart(5, '0');
  }

  user(input: NewRecord<User>): User {
    const record: User = {...input, id: this.nextId('user'), tenantId: this.tenantId};
    this.users.push(record);
    return record;
  }

  account(input: Derived<Account, 'normalizedName'>): Account {
    const {normalizedName, ...rest} = input;
    const record: Account = {...rest, id: this.nextId('acct'), tenantId: this.tenantId, normalizedName: normalizedName ?? norm(rest.name)};
    this.accounts.push(record);
    return record;
  }

  contact(input: Derived<Contact, 'normalizedName'>): Contact {
    const {normalizedName, ...rest} = input;
    const record: Contact = {...rest, id: this.nextId('contact'), tenantId: this.tenantId, normalizedName: normalizedName ?? norm(rest.name)};
    this.contacts.push(record);
    return record;
  }

  opportunity(input: Derived<Opportunity, 'id'>): Opportunity {
    const record: Opportunity = {...input, id: input.id ?? this.nextId('opp'), tenantId: this.tenantId};
    this.opportunities.push(record);
    return record;
  }

  lead(input: Derived<Lead, 'normalizedCompany' | 'id'>): Lead {
    const {normalizedCompany, ...rest} = input;
    const record: Lead = {...rest, id: input.id ?? this.nextId('lead'), tenantId: this.tenantId, normalizedCompany: normalizedCompany ?? norm(rest.company)};
    this.leads.push(record);
    return record;
  }

  activity(input: NewRecord<Activity>): Activity {
    const record: Activity = {...input, id: this.nextId('act'), tenantId: this.tenantId};
    this.activities.push(record);
    return record;
  }

  fieldHistory(input: NewRecord<FieldHistory>): FieldHistory {
    const record: FieldHistory = {...input, id: this.nextId('fh'), tenantId: this.tenantId};
    this.history.push(record);
    return record;
  }

  routingRule(input: Derived<RoutingRule, 'id'>): RoutingRule {
    const record: RoutingRule = {...input, id: input.id ?? this.nextId('rule'), tenantId: this.tenantId};
    this.routingRules.push(record);
    return record;
  }

  suppressionList(input: NewRecord<SuppressionList>): SuppressionList {
    const record: SuppressionList = {...input, id: this.nextId('supp'), tenantId: this.tenantId};
    this.suppressionLists.push(record);
    return record;
  }

  sequence(input: Derived<Sequence, 'id'>): Sequence {
    const record: Sequence = {...input, id: input.id ?? this.nextId('seq'), tenantId: this.tenantId};
    this.sequences.push(record);
    return record;
  }

  enrollment(input: Derived<Enrollment, 'id'>): Enrollment {
    const record: Enrollment = {...input, id: input.id ?? this.nextId('enr'), tenantId: this.tenantId};
    this.enrollments.push(record);
    return record;
  }

  priorCohort(input: Derived<PriorCohort, 'id'>): PriorCohort {
    const record: PriorCohort = {...input, id: input.id ?? this.nextId('cohort'), tenantId: this.tenantId};
    this.priorCohorts.push(record);
    return record;
  }

  identityMap(input: NewRecord<IdentityMap>): IdentityMap {
    const record: IdentityMap = {...input, id: this.nextId('idmap'), tenantId: this.tenantId};
    this.identityMaps.push(record);
    return record;
  }

  transformation(input: NewRecord<TransformationLog>): TransformationLog {
    const record: TransformationLog = {...input, id: this.nextId('tx'), tenantId: this.tenantId};
    this.transformations.push(record);
    return record;
  }

  fieldMetadata(input: NewRecord<FieldMetadata>): FieldMetadata {
    const record: FieldMetadata = {...input, id: this.nextId('fmd'), tenantId: this.tenantId};
    this.fieldMetadataRecords.push(record);
    return record;
  }

  fieldConsumer(input: NewRecord<FieldConsumer>): FieldConsumer {
    const record: FieldConsumer = {...input, id: this.nextId('fc'), tenantId: this.tenantId};
    this.fieldConsumers.push(record);
    return record;
  }

  productEvent(input: NewRecord<ProductEvent>): ProductEvent {
    const record: ProductEvent = {...input, id: this.nextId('pe'), tenantId: this.tenantId};
    this.productEvents.push(record);
    return record;
  }

  signedDefinition(input: Derived<SignedDefinition, 'id'>): SignedDefinition {
    const record: SignedDefinition = {...input, id: input.id ?? this.nextId('def'), tenantId: this.tenantId};
    this.signedDefinitions.push(record);
    return record;
  }

  ruling(input: Derived<Ruling, 'id'>): Ruling {
    const record: Ruling = {...input, id: input.id ?? this.nextId('ruling'), tenantId: this.tenantId};
    this.rulings.push(record);
    return record;
  }

  fieldDefinition(input: Derived<FieldDefinition, 'id'>): FieldDefinition {
    const record: FieldDefinition = {...input, id: input.id ?? this.nextId('fdef'), tenantId: this.tenantId};
    this.fieldDefinitions.push(record);
    return record;
  }

  fieldWriter(input: Derived<FieldWriter, 'id' | 'metadataId'>): FieldWriter {
    // The link to the field-metadata record is resolved when the tenant is assembled, not here: a
    // scenario may place the writer before the metadata record it writes.
    const record: FieldWriter = {...input, id: input.id ?? this.nextId('fwr'), tenantId: this.tenantId, metadataId: null};
    this.fieldWriters.push(record);
    return record;
  }

  alertConfig(input: Derived<AlertConfig, 'id'>): AlertConfig {
    const record: AlertConfig = {...input, id: input.id ?? this.nextId('alert'), tenantId: this.tenantId};
    this.alertConfigs.push(record);
    return record;
  }

  alertLoad(input: Derived<AlertLoad, 'id'>): AlertLoad {
    const record: AlertLoad = {...input, id: input.id ?? this.nextId('load'), tenantId: this.tenantId};
    this.alertLoads.push(record);
    return record;
  }

  incident(input: Derived<Incident, 'id'>): Incident {
    const record: Incident = {...input, id: input.id ?? this.nextId('inc'), tenantId: this.tenantId};
    this.incidents.push(record);
    return record;
  }

  businessHoursRecord(input: Derived<BusinessHours, 'id'>): BusinessHours {
    const record: BusinessHours = {...input, id: input.id ?? this.nextId('hours'), tenantId: this.tenantId};
    this.businessHours.push(record);
    return record;
  }

  calendarEntry(input: Derived<CalendarEntry, 'id'>): CalendarEntry {
    const record: CalendarEntry = {...input, id: input.id ?? this.nextId('cal'), tenantId: this.tenantId};
    this.businessCalendar.push(record);
    return record;
  }

  runbook(input: Derived<Runbook, 'id'>): Runbook {
    const record: Runbook = {...input, id: input.id ?? this.nextId('rb'), tenantId: this.tenantId};
    this.runbooks.push(record);
    return record;
  }

  channelMessage(input: Derived<ChannelMessage, 'id'>): ChannelMessage {
    const record: ChannelMessage = {...input, id: input.id ?? this.nextId('msg'), tenantId: this.tenantId};
    this.channelMessages.push(record);
    return record;
  }

  callRecording(input: Derived<CallRecording, 'id'>): CallRecording {
    const record: CallRecording = {...input, id: input.id ?? this.nextId('call'), tenantId: this.tenantId};
    this.callRecordings.push(record);
    return record;
  }

  queueItem(input: Derived<ColleagueQueueItem, 'id'>): ColleagueQueueItem {
    const record: ColleagueQueueItem = {...input, id: input.id ?? this.nextId('queue'), tenantId: this.tenantId};
    this.colleagueQueueItems.push(record);
    return record;
  }

  cohortMembership(input: Derived<CohortMembership, 'id'>): CohortMembership {
    const record: CohortMembership = {...input, id: input.id ?? this.nextId('mem'), tenantId: this.tenantId};
    this.cohortMemberships.push(record);
    return record;
  }

  workingRecord(input: Derived<InvestigationWorking, 'id'>): InvestigationWorking {
    const record: InvestigationWorking = {...input, id: input.id ?? this.nextId('work'), tenantId: this.tenantId};
    this.investigationWorking.push(record);
    return record;
  }

  testResult(input: Derived<TestResult, 'id'>): TestResult {
    const record: TestResult = {...input, id: input.id ?? this.nextId('test'), tenantId: this.tenantId};
    this.testResults.push(record);
    return record;
  }

  contract(input: Derived<Contract, 'id'>): Contract {
    const record: Contract = {...input, id: input.id ?? this.nextId('ctr'), tenantId: this.tenantId};
    this.contracts.push(record);
    return record;
  }

  seatChange(input: Derived<SeatChange, 'id'>): SeatChange {
    const record: SeatChange = {...input, id: input.id ?? this.nextId('seat'), tenantId: this.tenantId};
    this.seatChanges.push(record);
    return record;
  }

  parentTransfer(input: Derived<ParentTransfer, 'id'>): ParentTransfer {
    const record: ParentTransfer = {...input, id: input.id ?? this.nextId('xfer'), tenantId: this.tenantId};
    this.parentTransfers.push(record);
    return record;
  }

  financeCloseLine(input: Derived<FinanceCloseLine, 'normalizedOpportunityName'>): FinanceCloseLine {
    const {normalizedOpportunityName, ...rest} = input;
    const record: FinanceCloseLine = {...rest, id: this.nextId('fcl'), tenantId: this.tenantId, normalizedOpportunityName: normalizedOpportunityName ?? norm(rest.opportunityName)};
    this.financeCloseLines.push(record);
    return record;
  }

  publishedFigure(input: NewRecord<PublishedFigure>): PublishedFigure {
    const record: PublishedFigure = {...input, id: this.nextId('pub'), tenantId: this.tenantId};
    this.publishedFigures.push(record);
    return record;
  }

  signedMeasure(input: NewRecord<SignedMeasure>): SignedMeasure {
    const record: SignedMeasure = {...input, id: this.nextId('sm'), tenantId: this.tenantId};
    this.signedMeasures.push(record);
    return record;
  }

  rampCurve(input: NewRecord<RampCurve>): RampCurve {
    const record: RampCurve = {...input, id: this.nextId('ramp'), tenantId: this.tenantId};
    this.rampCurves.push(record);
    return record;
  }

  seat(input: NewRecord<Seat>): Seat {
    const record: Seat = {...input, id: this.nextId('seat'), tenantId: this.tenantId};
    this.seats.push(record);
    return record;
  }

  requisition(input: NewRecord<Requisition>): Requisition {
    const record: Requisition = {...input, id: this.nextId('req'), tenantId: this.tenantId};
    this.requisitions.push(record);
    return record;
  }

  capacityPlan(input: NewRecord<CapacityPlan>): CapacityPlan {
    const record: CapacityPlan = {...input, id: this.nextId('cplan'), tenantId: this.tenantId};
    this.capacityPlans.push(record);
    return record;
  }

  capacityPlanLine(input: NewRecord<CapacityPlanLine>): CapacityPlanLine {
    const record: CapacityPlanLine = {...input, id: this.nextId('cpline'), tenantId: this.tenantId};
    this.capacityPlanLines.push(record);
    return record;
  }

  buildLog(input: NewRecord<BuildLog>): BuildLog {
    const record: BuildLog = {...input, id: this.nextId('blog'), tenantId: this.tenantId};
    this.buildLogs.push(record);
    return record;
  }

  regionCoverage(input: NewRecord<RegionCoverage>): RegionCoverage {
    const record: RegionCoverage = {...input, id: this.nextId('rcov'), tenantId: this.tenantId};
    this.regionCoverageRecords.push(record);
    return record;
  }

  enrichmentRun(input: Derived<EnrichmentRun, 'id'>): EnrichmentRun {
    const record: EnrichmentRun = {...input, id: input.id ?? this.nextId('erun'), tenantId: this.tenantId};
    this.enrichmentRuns.push(record);
    return record;
  }

  enrichmentContract(input: Derived<EnrichmentContract, 'id'>): EnrichmentContract {
    const record: EnrichmentContract = {...input, id: input.id ?? this.nextId('econ'), tenantId: this.tenantId};
    this.enrichmentContracts.push(record);
    return record;
  }

  campaignMembership(input: Derived<CampaignMembership, 'id'>): CampaignMembership {
    const record: CampaignMembership = {...input, id: input.id ?? this.nextId('cmem'), tenantId: this.tenantId};
    this.campaignMemberships.push(record);
    return record;
  }

  cohortAttainment(input: Derived<CohortAttainment, 'id'>): CohortAttainment {
    const record: CohortAttainment = {...input, id: input.id ?? this.nextId('catt'), tenantId: this.tenantId};
    this.cohortAttainments.push(record);
    return record;
  }

  experimentBrief(input: NewRecord<ExperimentBrief>): ExperimentBrief {
    const record: ExperimentBrief = {...input, id: this.nextId('brief'), tenantId: this.tenantId};
    this.experimentBriefs.push(record);
    return record;
  }

  decisionOption(input: Derived<DecisionOption, 'id'>): DecisionOption {
    const record: DecisionOption = {...input, id: input.id ?? this.nextId('dopt'), tenantId: this.tenantId};
    this.decisionOptions.push(record);
    return record;
  }

  reportingBooking(input: Derived<ReportingBooking, 'normalizedDealName'>): ReportingBooking {
    const {normalizedDealName, ...rest} = input;
    const record: ReportingBooking = {...rest, id: this.nextId('rbook'), tenantId: this.tenantId, normalizedDealName: normalizedDealName ?? norm(rest.dealName)};
    this.reportingBookings.push(record);
    return record;
  }

  // P4-D D4: a playbook rule, an anonymized training deal, and a check's recorded runs and
  // notes. Each gets an id a receipt can cite.
  playbookRule(input: Derived<PlaybookRule, 'id'>): PlaybookRule {
    const record: PlaybookRule = {...input, id: input.id ?? this.nextId('pb'), tenantId: this.tenantId};
    this.playbookRules.push(record);
    return record;
  }

  playbookAreaOwner(input: Derived<PlaybookAreaOwner, 'id'>): PlaybookAreaOwner {
    const record: PlaybookAreaOwner = {...input, id: input.id ?? this.nextId('pbao'), tenantId: this.tenantId};
    this.playbookAreaOwners.push(record);
    return record;
  }

  creditDeal(input: Derived<CreditDeal, 'id'>): CreditDeal {
    const record: CreditDeal = {...input, id: input.id ?? this.nextId('deal'), tenantId: this.tenantId};
    this.creditDeals.push(record);
    return record;
  }

  repQuota(input: Derived<RepQuota, 'id'>): RepQuota {
    const record: RepQuota = {...input, id: input.id ?? this.nextId('quota'), tenantId: this.tenantId};
    this.repQuotas.push(record);
    return record;
  }

  coverageRule(input: Derived<CoverageRule, 'id'>): CoverageRule {
    const record: CoverageRule = {...input, id: input.id ?? this.nextId('cov'), tenantId: this.tenantId};
    this.coverageRules.push(record);
    return record;
  }

  checkRun(input: Derived<CheckRun, 'id'>): CheckRun {
    const record: CheckRun = {...input, id: input.id ?? this.nextId('run'), tenantId: this.tenantId};
    this.checkRuns.push(record);
    return record;
  }

  sessionQuestion(input: Derived<SessionQuestion, 'id'>): SessionQuestion {
    const record: SessionQuestion = {...input, id: input.id ?? this.nextId('sq'), tenantId: this.tenantId};
    this.sessionQuestions.push(record);
    return record;
  }

  asset(input: NewRecord<Asset>): Asset {
    const record: Asset = {...input, id: this.nextId('asset'), tenantId: this.tenantId};
    this.assets.push(record);
    return record;
  }

  workItem(input: Derived<WorkItem, 'id'>): WorkItem {
    const record: WorkItem = {...input, id: input.id ?? this.nextId('witem'), tenantId: this.tenantId};
    this.workItems.push(record);
    return record;
  }

  contest(input: Derived<Contest, 'id'>): Contest {
    const record: Contest = {...input, id: input.id ?? this.nextId('contest'), tenantId: this.tenantId};
    this.contests.push(record);
    return record;
  }

  place(placement: ScenarioPlacement): void {
    this.scenarios.push(placement);
  }

  tenant(seed: string): Tenant {
    // Resolve each writer's metadataId now that every placement has happened (wave 2, W1): a writer
    // placed before its field-metadata record still gets the link.
    for (const writer of this.fieldWriters) {
      writer.metadataId = this.fieldMetadataRecords.find((entry) => entry.object === writer.object && entry.field === writer.field)?.id ?? null;
    }
    return {
      tenantId: this.tenantId,
      seed,
      asOf: AS_OF,
      accounts: this.accounts,
      contacts: this.contacts,
      users: this.users,
      opportunities: this.opportunities,
      leads: this.leads,
      activities: this.activities,
      fieldHistory: this.history,
      routingRules: this.routingRules,
      suppressionLists: this.suppressionLists,
      sequences: this.sequences,
      enrollments: this.enrollments,
      priorCohorts: this.priorCohorts,
      identityMap: this.identityMaps,
      transformations: this.transformations,
      fieldMetadata: this.fieldMetadataRecords,
      fieldConsumers: this.fieldConsumers,
      productEvents: this.productEvents,
      signedDefinitions: this.signedDefinitions,
      rulings: this.rulings,
      fieldDefinitions: this.fieldDefinitions,
      fieldWriters: this.fieldWriters,
      alertConfigs: this.alertConfigs,
      alertLoads: this.alertLoads,
      incidents: this.incidents,
      businessHours: this.businessHours,
      businessCalendar: this.businessCalendar,
      runbooks: this.runbooks,
      channelMessages: this.channelMessages,
      colleagueQueueItems: this.colleagueQueueItems,
      callRecordings: this.callRecordings,
      cohortMemberships: this.cohortMemberships,
      investigationWorking: this.investigationWorking,
      testResults: this.testResults,
      contracts: this.contracts,
      seatChanges: this.seatChanges,
      parentTransfers: this.parentTransfers,
      financeCloseLines: this.financeCloseLines,
      publishedFigures: this.publishedFigures,
      signedMeasures: this.signedMeasures,
      rampCurves: this.rampCurves,
      seats: this.seats,
      requisitions: this.requisitions,
      capacityPlans: this.capacityPlans,
      capacityPlanLines: this.capacityPlanLines,
      buildLogs: this.buildLogs,
      regionCoverage: this.regionCoverageRecords,
      enrichmentRuns: this.enrichmentRuns,
      enrichmentContracts: this.enrichmentContracts,
      campaignMemberships: this.campaignMemberships,
      cohortAttainments: this.cohortAttainments,
      decisionOptions: this.decisionOptions,
      reportingBookings: this.reportingBookings,
      playbookRules: this.playbookRules,
      playbookAreaOwners: this.playbookAreaOwners,
      creditDeals: this.creditDeals,
      repQuotas: this.repQuotas,
      coverageRules: this.coverageRules,
      checkRuns: this.checkRuns,
      sessionQuestions: this.sessionQuestions,
      assets: this.assets,
      workItems: this.workItems,
      contests: this.contests,
      experimentBriefs: this.experimentBriefs,
      scenarios: this.scenarios,
    };
  }
}

// ------------------------------------------------------------------------- background

const PREFIXES = [
  'Cedar', 'Ironwood', 'Meridian', 'Northgate', 'Vantage', 'Atlas', 'Pioneer', 'Granite', 'Sable', 'Kestrel',
  'Harbor', 'Basalt', 'Copperfield', 'Sundial', 'Westbrook', 'Larkspur', 'Quarry', 'Anvil', 'Bellwether', 'Cobalt',
  'Dunmore', 'Elkhorn', 'Foxglove', 'Gable', 'Hearthstone', 'Indigo', 'Juniper', 'Keystone', 'Lantern', 'Millbrook',
  'Nettle', 'Orchard', 'Prosper', 'Quill', 'Redwood', 'Slate', 'Tinder', 'Upland', 'Verity', 'Wexford',
  'Yardley', 'Zephyr', 'Alder', 'Brindle', 'Cartwright', 'Drayton', 'Everton', 'Fairwind', 'Goldcrest', 'Hawthorn',
  'Irongate', 'Jessup', 'Kelso', 'Lockhart', 'Marlow', 'Norwood', 'Osprey', 'Pemberton', 'Quarryfield', 'Rookwood',
  'Stonebridge', 'Thistle', 'Underwood', 'Vireo', 'Wrenfield', 'Yarrow', 'Zenobia', 'Ashford', 'Bramble', 'Clover',
  'Dellwood', 'Eastgate', 'Fenwick', 'Gladstone', 'Hollowell', 'Ingram', 'Kirkland', 'Loomis', 'Mossvale', 'Netherby',
] as const;

const SUFFIXES = [
  'Manufacturing', 'Industries', 'Works', 'Fabrication', 'Machine', 'Precision', 'Products', 'Systems', 'Dynamics', 'Holdings',
  'Group', 'Components', 'Machining', 'Metals', 'Tooling', 'Engineering', 'Automation', 'Robotics', 'Castings', 'Forgings',
  'Solutions', 'Technologies', 'Equipment', 'Instrumentation', 'Controls', 'Fabricators', 'Millworks', 'Ironworks', 'Steelworks', 'Alloys',
  'Plastics', 'Polymers', 'Coatings', 'Fasteners', 'Bearings', 'Hydraulics', 'Pneumatics', 'Welding', 'Stamping', 'Extrusions',
] as const;

const PEOPLE_FIRST = [
  'Dana', 'Priya', 'Marcus', 'Elena', 'Tobias', 'Ingrid', 'Rafael', 'Yuki', 'Amara', 'Soren',
  'Lena', 'Owen', 'Camila', 'Hassan', 'Freya', 'Diego', 'Noor', 'Callum', 'Sofia', 'Petra',
] as const;
const PEOPLE_LAST = [
  'Reyes', 'Novak', 'Okafor', 'Lindqvist', 'Moreau', 'Tanaka', 'Silva', 'Whitfield', 'Bauer', 'Kowalski',
  'Ferreira', 'Hagen', 'Petrov', 'Iqbal', 'Duarte', 'Alvarez', 'Brennan', 'Schuster', 'Ravel', 'Osei',
] as const;

// Background surnames are disjoint from the scenario cast's, so no generated name or email
// collides with a named person the scenarios reuse.
const BACKGROUND_LAST = [
  'Reyes', 'Moreau', 'Tanaka', 'Silva', 'Bauer', 'Kowalski', 'Ferreira', 'Iqbal', 'Alvarez', 'Schuster',
  'Ravel', 'Marchetti', 'Solberg', 'Redfern', 'Vance', 'Delgado', 'Fontaine', 'Ashworth', 'Lindberg', 'Kowalczyk',
] as const;

const PLACES = {
  'north-america': [
    {city: 'Toledo', region: 'north-america', country: 'United States'},
    {city: 'Green Bay', region: 'north-america', country: 'United States'},
    {city: 'Wichita', region: 'north-america', country: 'United States'},
    {city: 'Hamilton', region: 'north-america', country: 'Canada'},
    {city: 'Monterrey', region: 'north-america', country: 'Mexico'},
  ],
  emea: [
    {city: 'Coventry', region: 'emea', country: 'United Kingdom'},
    {city: 'Bochum', region: 'emea', country: 'Germany'},
    {city: 'Grenoble', region: 'emea', country: 'France'},
    {city: 'Vasteras', region: 'emea', country: 'Sweden'},
    {city: 'Vicenza', region: 'emea', country: 'Italy'},
  ],
  apac: [
    {city: 'Kitakyushu', region: 'apac', country: 'Japan'},
    {city: 'Changwon', region: 'apac', country: 'South Korea'},
    {city: 'Taichung', region: 'apac', country: 'Taiwan'},
    {city: 'Pune', region: 'apac', country: 'India'},
    {city: 'Penang', region: 'apac', country: 'Malaysia'},
  ],
  latam: [
    {city: 'Cordoba', region: 'latam', country: 'Argentina'},
    {city: 'Joinville', region: 'latam', country: 'Brazil'},
    {city: 'Queretaro', region: 'latam', country: 'Mexico'},
    {city: 'Rancagua', region: 'latam', country: 'Chile'},
  ],
} as const;

const TLDS = ['.com', '.net', '.co', '.mfg', '.industries'] as const;

// 40% North America, 30% EMEA, 20% APAC, 10% LATAM.
function regionFor(index: number): keyof typeof PLACES {
  const bucket = index % 10;
  if (bucket <= 3) return 'north-america';
  if (bucket <= 6) return 'emea';
  if (bucket <= 8) return 'apac';
  return 'latam';
}

function pickPlace(region: keyof typeof PLACES): Location {
  const list = PLACES[region];
  const place = list[0];
  if (!place) throw new Error('no place for ' + region);
  return {city: place.city, region: place.region, country: place.country};
}

const DEPARTED_USER_INDEXES = new Set([10, 17, 26, 31, 37]);

function buildUsers(builder: TenantBuilder): User[] {
  const users: User[] = [];
  for (let i = 0; i < 40; i += 1) {
    const first = PEOPLE_FIRST[i % PEOPLE_FIRST.length] ?? 'Dana';
    const last = BACKGROUND_LAST[(i + Math.floor(i / PEOPLE_FIRST.length)) % BACKGROUND_LAST.length] ?? 'Reyes';
    const name = first + ' ' + last;
    let role: User['role'] = 'ae';
    let queue: User['queue'] = null;
    let region: User['region'];
    if (i < 4) {
      role = 'manager';
      region = (['north-america', 'emea', 'apac', 'latam'] as const)[i] ?? 'north-america';
    } else if (i < 8) {
      role = 'ops';
      region = regionFor(i - 4);
    } else if (i < 24) {
      role = 'ae';
      region = regionFor(i - 8);
    } else if (i < 34) {
      role = 'sdr';
      region = regionFor(i - 24);
      queue = (['inbound', 'overflow', 'partner'] as const)[i % 3] ?? 'inbound';
    } else {
      role = 'cs';
      region = regionFor(i - 34);
      queue = 'cs';
    }
    const email = name.toLowerCase().replace(/[^a-z]+/g, '.') + '@lindenfold.example';
    const active = !DEPARTED_USER_INDEXES.has(i);
    const user = builder.user({
      name,
      email,
      role,
      region,
      queue,
      managerUserId: null,
      active,
      departedAt: active ? null : iso(at(-30 - i, 10)),
    });
    users.push(user);
  }
  // Point everyone at a manager in their region; managers report to the first manager.
  const managers = users.filter((user) => user.role === 'manager');
  const firstManagerId = managers[0]?.id ?? null;
  for (const user of users) {
    if (user.role === 'manager') {
      user.managerUserId = user.id === firstManagerId ? null : firstManagerId;
      continue;
    }
    const manager = managers.find((candidate) => candidate.region === user.region) ?? managers[0] ?? null;
    user.managerUserId = manager?.id ?? null;
  }
  return users;
}

function accountStatus(builder: TenantBuilder): Account['status'] {
  const r = builder.random();
  if (r < 0.35) return 'customer';
  if (r < 0.9) return 'prospect';
  return 'former customer';
}

function implementationFor(builder: TenantBuilder, status: Account['status']): Account['implementation'] {
  const r = builder.random();
  if (status === 'customer') {
    if (r < 0.7) return 'live';
    if (r < 0.85) return 'in-progress';
    if (r < 0.95) return 'on-hold';
    return 'not-started';
  }
  if (status === 'prospect') return r < 0.15 ? 'in-progress' : 'not-started';
  return r < 0.2 ? 'on-hold' : 'not-started';
}

function buildBackground(builder: TenantBuilder): void {
  const users = buildUsers(builder);
  const activeByRegion = new Map<string, User[]>();
  for (const user of users) {
    if (!user.active || (user.role !== 'ae' && user.role !== 'manager')) continue;
    const list = activeByRegion.get(user.region) ?? [];
    list.push(user);
    activeByRegion.set(user.region, list);
  }

  const accounts: Account[] = [];
  for (let i = 0; i < 3200; i += 1) {
    const name = (PREFIXES[i % PREFIXES.length] ?? 'Cedar') + ' ' + (SUFFIXES[Math.floor(i / PREFIXES.length) % SUFFIXES.length] ?? 'Manufacturing');
    const region = regionFor(i);
    const status = accountStatus(builder);
    const tld = TLDS[i % TLDS.length] ?? '.com';
    const domain = slugify(name) + tld;
    const regionOwners = activeByRegion.get(region) ?? [];
    const owner = builder.random() < 0.05 ? null : builder.pick(regionOwners);
    const plants = builder.int(1, 3);
    const regionPlaces: Location[] = PLACES[region].map((place) => ({city: place.city, region: place.region, country: place.country}));
    const plantLocations = Array.from({length: plants}, () => builder.pick(regionPlaces));
    const createdDays = -builder.int(60, 1400);
    accounts.push(builder.account({
      name,
      domain,
      parentId: null,
      status,
      implementation: implementationFor(builder, status),
      ownerUserId: owner?.id ?? null,
      region,
      billingLocation: pickPlace(region),
      plantLocations,
      createdAt: iso(at(createdDays, builder.int(0, 8))),
      createdSource: builder.pick(['salesforce', 'import', 'partner', 'marketing'] as const),
      doNotContact: builder.random() < 0.02,
    }));
  }

  // Contacts: two thirds of accounts carry one or two people.
  const contacts: Contact[] = [];
  for (const [index, account] of accounts.entries()) {
    if (index % 3 === 0) continue;
    const many = builder.random() < 0.4 ? 2 : 1;
    for (let c = 0; c < many; c += 1) {
      const person = PEOPLE_FIRST[(index + c) % PEOPLE_FIRST.length] ?? 'Dana';
      const last = PEOPLE_LAST[(index * 3 + c) % PEOPLE_LAST.length] ?? 'Reyes';
      const name = person + ' ' + last;
      contacts.push(builder.contact({
        accountId: account.id,
        name,
        email: person.toLowerCase() + '.' + last.toLowerCase() + '@' + (account.domain ?? 'example.com'),
        title: builder.pick(['Plant Manager', 'Maintenance Lead', 'Procurement Manager', 'Operations Director', 'Controls Engineer'] as const),
        doNotContact: builder.random() < 0.03,
        createdSource: builder.pick(['salesforce', 'marketing', 'import'] as const),
        createdAt: iso(at(-builder.int(5, 1200), builder.int(0, 8))),
      }));
    }
  }

  // Opportunities: about half of customers and a fifth of prospects.
  const openStages = ['prospecting', 'qualification', 'proposal', 'negotiation'] as const;
  for (const [index, account] of accounts.entries()) {
    const chance = account.status === 'customer' ? 0.5 : account.status === 'prospect' ? 0.2 : 0.05;
    if (builder.random() >= chance) continue;
    const count = builder.random() < 0.25 ? 2 : 1;
    for (let o = 0; o < count; o += 1) {
      const open = builder.random() < 0.7;
      const stage = open ? builder.pick(openStages) : (builder.random() < 0.5 ? 'closed-won' : 'closed-lost');
      const createdAt = at(-builder.int(10, 400), builder.int(0, 8));
      builder.opportunity({
        accountId: account.id,
        name: account.name + ' — ' + builder.pick(['Pilot', 'Expansion', 'Renewal', 'Site Rollout', 'New Line'] as const),
        stage,
        open,
        amount: Math.round(builder.between(18_000, 480_000)),
        ownerUserId: account.ownerUserId,
        createdAt: iso(createdAt),
        closeDate: iso(createdAt + builder.int(20, 180) * DAY),
        closedAt: open ? null : iso(closedAfter(createdAt, builder.int(20, 180))),
        source: builder.pick(['salesforce', 'marketing', 'partner'] as const),
      });
    }
    if (index > 500) continue;
  }

  // Leads from the same kind of manufacturers.
  for (let i = 0; i < 700; i += 1) {
    const name = (PREFIXES[(i * 7) % PREFIXES.length] ?? 'Cedar') + ' ' + (SUFFIXES[(i * 3) % SUFFIXES.length] ?? 'Works');
    const region = regionFor(i * 3 + 1);
    const queue = builder.pick(['inbound', 'inbound', 'partner', 'overflow'] as const);
    const regionOwners = activeByRegion.get(region) ?? [];
    const owner = builder.random() < 0.1 ? null : builder.pick(regionOwners);
    const created = at(-builder.int(1, 240), builder.int(0, 8));
    const touched = builder.random() < 0.6;
    builder.lead({
      company: name,
      domain: slugify(name) + '.' + 'com',
      email: 'info@' + slugify(name) + '.com',
      source: builder.pick(['marketing', 'webinar', 'outreach', 'import'] as const),
      queue,
      ownerUserId: owner?.id ?? null,
      region,
      createdAt: iso(created),
      firstTouch: touched ? {at: iso(created + builder.int(1, 60) * HOUR), system: 'outreach', recordId: 'outreach-thread-' + i} : null,
    });
  }

  // Activity: a couple of touches on half the accounts, and some on leads.
  for (const [index, account] of accounts.entries()) {
    if (index % 2 !== 0) continue;
    const count = builder.random() < 0.3 ? 2 : 1;
    for (let a = 0; a < count; a += 1) {
      const when = at(-builder.int(1, 300), builder.int(8, 17));
      builder.activity({
        system: builder.pick(['salesforce', 'outreach', 'marketing'] as const),
        type: builder.pick(['call', 'email', 'meeting', 'note', 'sequence-step'] as const),
        whoUserId: account.ownerUserId,
        whoLabel: 'Lindenfold rep',
        when: iso(when),
        detail: builder.pick(['Checked in on the plant rollout', 'Sent the maintenance benchmark', 'Left a voicemail', 'Logged a discovery call'] as const),
        aboutId: account.id,
        aboutType: 'account',
      });
    }
  }

  // Field history: owner and lifecycle changes an operator would see.
  for (const [index, account] of accounts.entries()) {
    if (index % 8 !== 0) continue;
    const when = at(-builder.int(5, 300), builder.int(8, 17));
    builder.fieldHistory({
      object: 'account',
      recordId: account.id,
      field: 'ownerId',
      oldValue: users[index % users.length]?.id ?? null,
      newValue: account.ownerUserId,
      at: iso(when),
      changedBy: {kind: 'rule', name: 'Territory assignment'},
    });
  }

  // Standing routing rules, each owned by a Revenue Systems engineer.
  const ruleOwners = users.filter((user) => user.role === 'ops');
  if (ruleOwners.length === 0) throw new Error('The background has no Revenue Systems user to own the routing rules.');
  const ruleOwner = (index: number): string => ruleOwners[index % ruleOwners.length]!.id;
  const regions = ['north-america', 'emea', 'apac', 'latam'] as const;
  for (const [index, region] of regions.entries()) {
    builder.routingRule({
      name: 'Inbound to ' + region,
      condition: 'A new lead whose region is ' + region + ' goes to that region\'s inbound queue.',
      fieldsRead: ['region'],
      assigns: {kind: 'queue', value: region + '-inbound'},
      ownerUserId: ruleOwner(index),
      active: true,
    });
  }
  builder.routingRule({
    name: 'Partner-sourced stays with partner team',
    condition: 'A lead sourced by a partner goes to the partner queue.',
    fieldsRead: ['source'],
    assigns: {kind: 'queue', value: 'partner'},
    ownerUserId: ruleOwner(0),
    active: true,
  });

  // Two suppression lists, three sequences and their enrollments.
  builder.suppressionList({
    name: 'Global opt-outs',
    reason: 'The contact asked not to be contacted again.',
    domains: [],
    emails: ['optout@' + (accounts[7]?.domain ?? 'example.com')],
    accountIds: [accounts[9]?.id ?? 'acct-00000'],
    createdAt: iso(at(-200, 9)),
  });
  builder.suppressionList({
    name: 'Competitors and consultants',
    reason: 'Rows on this list must not be worked as prospects.',
    domains: ['meridianconsulting.example', 'cedarspringsadvisory.example'],
    emails: [],
    accountIds: [],
    createdAt: iso(at(-120, 9)),
  });

  const sequences: Sequence[] = [];
  for (const name of ['Inbound plant maintenance', 'Partner introduction', 'Renewal check-in'] as const) {
    sequences.push(builder.sequence({name, steps: builder.int(4, 9), ownerUserId: users[24]?.id ?? null}));
  }
  for (let i = 0; i < 300; i += 1) {
    const contact = contacts[i % contacts.length];
    const account = contact ? accounts.find((candidate) => candidate.id === contact.accountId) : undefined;
    const sequence = sequences[i % sequences.length];
    if (!contact || !account || !sequence) continue;
    const removed = builder.random() < 0.25;
    builder.enrollment({
      sequenceId: sequence.id,
      accountId: account.id,
      contactId: contact.id,
      status: removed ? 'removed' : builder.pick(['active', 'paused', 'completed'] as const),
      enrolledAt: iso(at(-builder.int(10, 200), 10)),
      removedAt: removed ? iso(at(-builder.int(1, 9), 10)) : null,
      removedReason: removed ? 'Closed before the step' : null,
      source: builder.pick(['salesforce', 'outreach'] as const),
    });
  }

  // Prior cohorts from earlier experiments.
  for (let i = 0; i < 3; i += 1) {
    const members = accounts.slice(i * 60, i * 60 + 60).map((account) => account.id);
    builder.priorCohort({
      name: 'Pilot cohort ' + (i + 1),
      createdAt: iso(at(-300 + i * 40, 9)),
      memberAccountIds: members,
      source: 'marketing',
    });
  }

  // Identity map and the transformation log for events entering the CRM.
  for (let i = 0; i < 300; i += 1) {
    const account = accounts[i * 5];
    if (!account) continue;
    builder.identityMap({
      externalId: 'evt-' + String(40000 + i),
      accountId: account.id,
      method: builder.pick(['exact-domain', 'record-id', 'email'] as const),
      mappedAt: iso(at(-builder.int(1, 200), 12)),
      source: builder.pick(['marketing', 'webinar'] as const),
    });
    builder.transformation({
      // A background external id that can never collide with a scenario's named event.
      externalId: 'evt-bg-' + String(10000 + i),
      field: builder.pick(['lifecycle', 'region', 'industry', 'name'] as const),
      step: builder.pick(['region-from-country', 'lifecycle-default', 'company-name-cleanup', 'industry-from-sic'] as const),
      input: builder.pick(['United States', 'DE', 'prospect', 'Acme Mfg. Inc.'] as const),
      output: builder.pick(['north-america', 'emea', 'prospect', 'Acme Manufacturing'] as const),
      at: iso(at(-builder.int(1, 200), 12)),
    });
  }
}

// -------------------------------------------------------------------------------- entry

// A tenant with only the background, no scenario (wave 2, W1). The accounts a scenario places are
// the ones the full tenant holds that this one does not, so a test can hold the placed accounts
// apart from the generated background. A new block (world.ts is append-only).
export function buildBackgroundOnly(seed: string | number, tenantId: string): Tenant {
  const seedText = String(seed);
  const builder = new TenantBuilder(tenantId, mulberry32(hashSeed(seedText)));
  buildBackground(builder);
  return builder.tenant(seedText);
}

// A tenant with the background and only the scenarios named (wave 2, W1). A test can hold one
// batch's placed accounts apart from every other scenario's. A new block.
export function buildTenantWith(seed: string | number, tenantId: string, scenarios: readonly (typeof SCENARIOS)[number][]): Tenant {
  const seedText = String(seed);
  const builder = new TenantBuilder(tenantId, mulberry32(hashSeed(seedText)));
  buildBackground(builder);
  for (const scenario of scenarios) builder.place(scenario.place(builder));
  return builder.tenant(seedText);
}

export function buildTenant(seed: string | number, tenantId: string): Tenant {
  const seedText = String(seed);
  const builder = new TenantBuilder(tenantId, mulberry32(hashSeed(seedText)));
  buildBackground(builder);
  for (const scenario of SCENARIOS) builder.place(scenario.place(builder));
  return builder.tenant(seedText);
}
