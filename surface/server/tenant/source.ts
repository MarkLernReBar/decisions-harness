// The read interface an engine uses against the synthetic tenant. Every method takes the
// tenant id first and returns nothing for a tenant this source does not hold, so a read can
// never cross tenants.
import type {
  Account, Activity, AlertConfig, AlertLoad, Asset, BuildLog, BusinessHours, CalendarEntry, CallRecording, CapacityPlan,
  CapacityPlanLine, ChannelMessage, CohortMembership, ColleagueQueueItem, Contact, Contract, Enrollment, FieldConsumer, FieldDefinition, FieldHistory,
  FieldMetadata, FieldWriter, FinanceCloseLine, IdentityMap, Incident, InvestigationWorking, Lead, Opportunity,
  ParentTransfer, PriorCohort, ProductEvent, PublishedFigure, RampCurve, Region, RegionCoverage, Requisition, RoutingRule, Ruling, Runbook,
  CampaignMembership, CohortAttainment, DecisionOption, EnrichmentContract, EnrichmentRun, ReportingBooking,
  ScenarioPlacement, Seat, SeatChange, Sequence, SignedDefinition, SignedMeasure, SuppressionList, Tenant, TestResult,
  TransformationLog, User, CheckRun, CoverageRule, ExperimentBrief, PlaybookAreaOwner, PlaybookRule, RepQuota, SessionQuestion, CreditDeal, WorkItem, Contest,
} from './model.ts';

export interface TenantSource {
  readonly tenantId: string;
  // The instant the tenant believes it is; relative windows are measured from it, not the clock.
  asOf(tenantId: string): string | null;
  accounts(tenantId: string): readonly Account[];
  accountById(tenantId: string, id: string): Account | null;
  accountsByDomain(tenantId: string, domain: string): readonly Account[];
  accountsByNormalizedName(tenantId: string, name: string): readonly Account[];
  childrenOf(tenantId: string, parentId: string): readonly Account[];
  parentOf(tenantId: string, accountId: string): Account | null;
  contactById(tenantId: string, id: string): Contact | null;
  contactsOf(tenantId: string, accountId: string): readonly Contact[];
  contactsByEmail(tenantId: string, email: string): readonly Contact[];
  userById(tenantId: string, id: string): User | null;
  usersByRegion(tenantId: string, region: Region): readonly User[];
  // Every user, so a measure can find the person who holds a configured role.
  users(tenantId: string): readonly User[];
  opportunitiesOf(tenantId: string, accountId: string): readonly Opportunity[];
  // Every opportunity, for a define or measure job that reads them rather than one account's deals.
  opportunities(tenantId: string): readonly Opportunity[];
  opportunityById(tenantId: string, id: string): Opportunity | null;
  leadById(tenantId: string, id: string): Lead | null;
  // Every lead, for a job that must find one by the company name its material names.
  leads(tenantId: string): readonly Lead[];
  leadsByDomain(tenantId: string, domain: string): readonly Lead[];
  activitiesOf(tenantId: string, recordId: string): readonly Activity[];
  // Every activity, for a measure that counts a cohort's replies and meetings.
  activities(tenantId: string): readonly Activity[];
  fieldHistoryOf(tenantId: string, recordId: string): readonly FieldHistory[];
  routingRules(tenantId: string): readonly RoutingRule[];
  // Every suppression list, so a check can match the account ids a list names as well as the
  // domains and emails suppressionsMatching covers.
  suppressionLists(tenantId: string): readonly SuppressionList[];
  suppressionsMatching(tenantId: string, input: {domain?: string; email?: string}): readonly SuppressionList[];
  sequences(tenantId: string): readonly Sequence[];
  // Every enrollment, for the sandbox's place lookup.
  enrollments(tenantId: string): readonly Enrollment[];
  enrollmentsOf(tenantId: string, contactId: string): readonly Enrollment[];
  enrollmentsOfAccount(tenantId: string, accountId: string): readonly Enrollment[];
  cohortsContaining(tenantId: string, accountId: string): readonly PriorCohort[];
  // Every prior cohort, for a read that names its cohort (F3: E12's expected members, E07's audience).
  priorCohorts(tenantId: string): readonly PriorCohort[];
  identityFor(tenantId: string, externalId: string): readonly IdentityMap[];
  identityOf(tenantId: string, accountId: string): readonly IdentityMap[];
  // Every identity mapping, for the sandbox's place lookup.
  identityMaps(tenantId: string): readonly IdentityMap[];
  transformations(tenantId: string): readonly TransformationLog[];
  transformationsFor(tenantId: string, externalId: string): readonly TransformationLog[];
  // The field metadata A11 reads and makes read-only, and the consumers it maps.
  fieldMetadata(tenantId: string): readonly FieldMetadata[];
  fieldMetadataOf(tenantId: string, object: string, field: string): FieldMetadata | null;
  fieldConsumers(tenantId: string): readonly FieldConsumer[];
  fieldConsumersOf(tenantId: string, object: string, field: string): readonly FieldConsumer[];
  // The product events A15 traces, and the ones an event id names.
  productEvents(tenantId: string): readonly ProductEvent[];
  productEventsByExternalId(tenantId: string, externalId: string): readonly ProductEvent[];
  // Phase 3: the measure and plan records. Every read is scoped to one tenant.
  financeCloseLines(tenantId: string): readonly FinanceCloseLine[];
  publishedFigures(tenantId: string): readonly PublishedFigure[];
  signedMeasures(tenantId: string): readonly SignedMeasure[];
  rampCurves(tenantId: string): readonly RampCurve[];
  rampCurveById(tenantId: string, id: string): RampCurve | null;
  seats(tenantId: string): readonly Seat[];
  seatById(tenantId: string, id: string): Seat | null;
  requisitions(tenantId: string): readonly Requisition[];
  capacityPlans(tenantId: string): readonly CapacityPlan[];
  capacityPlanLines(tenantId: string, planId?: string): readonly CapacityPlanLine[];
  buildLogs(tenantId: string): readonly BuildLog[];
  regionCoverage(tenantId: string): readonly RegionCoverage[];
  // Batch D2: the enrichment, campaign, ramp-evidence and option records.
  enrichmentRuns(tenantId: string): readonly EnrichmentRun[];
  enrichmentContracts(tenantId: string): readonly EnrichmentContract[];
  campaignMemberships(tenantId: string): readonly CampaignMembership[];
  cohortAttainments(tenantId: string): readonly CohortAttainment[];
  cohortAttainmentById(tenantId: string, id: string): CohortAttainment | null;
  decisionOptions(tenantId: string): readonly DecisionOption[];
  // Wave 2 (W2): the growth team's experiment briefs.
  experimentBriefs(tenantId: string): readonly ExperimentBrief[];
  reportingBookings(tenantId: string): readonly ReportingBooking[];
  // Phase 4 (P4-D): the change jobs' assets and one integration's interrupted work.
  assets(tenantId: string): readonly Asset[];
  // Every asset whose name equals the text exactly. A job that needs one requires exactly one
  // match itself; the source never hides a second record behind a first.
  assetsByName(tenantId: string, name: string): readonly Asset[];
  assetById(tenantId: string, id: string): Asset | null;
  workItems(tenantId: string): readonly WorkItem[];
  workItemsOf(tenantId: string, integrationId: string): readonly WorkItem[];
  contests(tenantId: string): readonly Contest[];
  contestsOf(tenantId: string, accountId: string): readonly Contest[];
  scenario(tenantId: string, jobId: string): ScenarioPlacement | null;
  // Phase 4 records. A definition or ruling is read by id; a check's configuration by id; the
  // hourly loads, incidents and messages by the feed, destination or channel they belong to.
  // Every read is scoped to the tenant and returns nothing for another tenant.
  signedDefinition(tenantId: string, id: string): SignedDefinition | null;
  signedDefinitions(tenantId: string): readonly SignedDefinition[];
  ruling(tenantId: string, id: string): Ruling | null;
  rulings(tenantId: string): readonly Ruling[];
  fieldDefinition(tenantId: string, id: string): FieldDefinition | null;
  fieldDefinitions(tenantId: string): readonly FieldDefinition[];
  fieldWritersOf(tenantId: string, object: string, field: string): readonly FieldWriter[];
  fieldWriters(tenantId: string): readonly FieldWriter[];
  alertConfig(tenantId: string, id: string): AlertConfig | null;
  alertConfigs(tenantId: string): readonly AlertConfig[];
  alertLoadsFor(tenantId: string, destination: string): readonly AlertLoad[];
  incidentsOf(tenantId: string, feed: string): readonly Incident[];
  calendarEntry(tenantId: string, date: string): CalendarEntry | null;
  businessCalendar(tenantId: string): readonly CalendarEntry[];
  // The tenant's opening hours, one record: weekly open and close times in a time zone.
  businessHours(tenantId: string): readonly BusinessHours[];
  runbook(tenantId: string, id: string): Runbook | null;
  runbooksFor(tenantId: string, alertId: string): readonly Runbook[];
  channelMessages(tenantId: string, channel: string): readonly ChannelMessage[];
  // Every queue item in the tenant, so a teaching check can find the case a colleague's queue
  // names without walking every account.
  colleagueQueueItems(tenantId: string): readonly ColleagueQueueItem[];
  channelMessagesAll(tenantId: string): readonly ChannelMessage[];
  messagesAbout(tenantId: string, caseId: string): readonly ChannelMessage[];
  callRecordingsOf(tenantId: string, accountId: string): readonly CallRecording[];
  callRecordingsAll(tenantId: string): readonly CallRecording[];
  cohortMembershipOf(tenantId: string, accountId: string): CohortMembership | null;
  cohortMembershipsAll(tenantId: string): readonly CohortMembership[];
  activitiesAll(tenantId: string): readonly Activity[];
  investigationWorking(tenantId: string, subject: string): readonly InvestigationWorking[];
  investigationWorkingAll(tenantId: string): readonly InvestigationWorking[];
  testResultsFor(tenantId: string, aboutId: string): readonly TestResult[];
  testResultsAll(tenantId: string): readonly TestResult[];
  contractsOf(tenantId: string, accountId: string): readonly Contract[];
  seatChangesOf(tenantId: string, accountId: string): readonly SeatChange[];
  transfersOf(tenantId: string, accountId: string): readonly ParentTransfer[];
  // P4-D D4 records: the playbook rules, the anonymized training deals, and a monitor check's
  // recorded runs and notes. Every read is scoped to one tenant.
  playbookRule(tenantId: string, id: string): PlaybookRule | null;
  playbookRules(tenantId: string): readonly PlaybookRule[];
  // The playbook's area-ownership table, keyed by the area a rule governs (M13).
  playbookAreaOwners(tenantId: string): readonly PlaybookAreaOwner[];
  creditDeal(tenantId: string, id: string): CreditDeal | null;
  creditDeals(tenantId: string): readonly CreditDeal[];
  // A rep's quota record, and the coverage rules for a region (N08).
  // Every quota record the rep holds; a reader that needs one requires exactly one.
  repQuotasFor(tenantId: string, userId: string): readonly RepQuota[];
  repQuotas(tenantId: string): readonly RepQuota[];
  coverageRulesFor(tenantId: string, region: string): readonly CoverageRule[];
  coverageRules(tenantId: string): readonly CoverageRule[];
  checkRunsFor(tenantId: string, checkId: string): readonly CheckRun[];
  sessionQuestion(tenantId: string, id: string): SessionQuestion | null;
  sessionQuestionsAll(tenantId: string): readonly SessionQuestion[];
}

const keyed = <T>(items: readonly T[], key: (item: T) => string): ReadonlyMap<string, readonly T[]> => {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k) ?? [];
    list.push(item);
    map.set(k, list);
  }
  return map;
};

export function createTenantSource(tenant: Tenant): TenantSource {
  const byId = new Map(tenant.accounts.map((account) => [account.id, account]));
  const accountsByDomain = keyed(tenant.accounts, (account) => (account.domain ?? '').toLowerCase());
  const accountsByName = keyed(tenant.accounts, (account) => account.normalizedName);
  const childrenByParent = keyed(tenant.accounts.filter((account) => account.parentId !== null), (account) => account.parentId ?? '');
  const contactsById = new Map(tenant.contacts.map((contact) => [contact.id, contact]));
  const contactsByAccount = keyed(tenant.contacts, (contact) => contact.accountId);
  const contactsByEmail = keyed(tenant.contacts, (contact) => contact.email.toLowerCase());
  const usersById = new Map(tenant.users.map((user) => [user.id, user]));
  const usersByRegion = keyed(tenant.users, (user) => user.region);
  const opportunitiesByAccount = keyed(tenant.opportunities, (opportunity) => opportunity.accountId);
  const opportunitiesById = new Map(tenant.opportunities.map((opportunity) => [opportunity.id, opportunity]));
  const leadsById = new Map(tenant.leads.map((lead) => [lead.id, lead]));
  const leadsByDomain = keyed(tenant.leads.filter((lead) => lead.domain !== null), (lead) => (lead.domain ?? '').toLowerCase());
  const activitiesByRecord = keyed(tenant.activities, (activity) => activity.aboutId);
  const historyByRecord = keyed(tenant.fieldHistory, (history) => history.recordId);
  const enrollmentsByContact = keyed(tenant.enrollments, (enrollment) => enrollment.contactId);
  const enrollmentsByAccount = keyed(tenant.enrollments, (enrollment) => enrollment.accountId);
  const identityByExternal = keyed(tenant.identityMap, (entry) => entry.externalId);
  const transformationsByExternal = keyed(tenant.transformations, (entry) => entry.externalId);
  const identityByAccount = keyed(tenant.identityMap, (entry) => entry.accountId);
  const metadataByField = keyed(tenant.fieldMetadata, (entry) => entry.object + '\u0000' + entry.field);
  const consumersByField = keyed(tenant.fieldConsumers, (entry) => entry.object + '\u0000' + entry.field);
  const productEventsByExternal = keyed(tenant.productEvents, (entry) => entry.externalId);
  const rampCurvesById = new Map(tenant.rampCurves.map((curve) => [curve.id, curve]));
  const seatsById = new Map(tenant.seats.map((seat) => [seat.id, seat]));
  const capacityPlanLinesByPlan = keyed(tenant.capacityPlanLines, (line) => line.planId);
  const scenariosByJob = new Map(tenant.scenarios.map((scenario) => [scenario.jobId, scenario]));
  const cohortAttainmentsById = new Map(tenant.cohortAttainments.map((entry) => [entry.id, entry]));
  const signedDefinitionById = new Map(tenant.signedDefinitions.map((entry) => [entry.id, entry]));
  const rulingById = new Map(tenant.rulings.map((entry) => [entry.id, entry]));
  const fieldDefinitionById = new Map(tenant.fieldDefinitions.map((entry) => [entry.id, entry]));
  const fieldWritersByField = keyed(tenant.fieldWriters, (entry) => entry.object + '\u0000' + entry.field);
  const alertConfigById = new Map(tenant.alertConfigs.map((entry) => [entry.id, entry]));
  const alertLoadsByDestination = keyed(tenant.alertLoads, (entry) => entry.destination);
  const incidentsByFeed = keyed(tenant.incidents, (entry) => entry.feed);
  const calendarByDate = new Map(tenant.businessCalendar.map((entry) => [entry.date, entry]));
  const runbookById = new Map(tenant.runbooks.map((entry) => [entry.id, entry]));
  const runbooksByAlert = keyed(tenant.runbooks.filter((entry) => entry.alertId !== null), (entry) => entry.alertId ?? '');
  const messagesByChannel = keyed(tenant.channelMessages, (entry) => entry.channel);
  const messagesByCase = keyed(tenant.channelMessages.filter((entry) => entry.aboutCaseId !== null), (entry) => entry.aboutCaseId ?? '');
  const callRecordingsByAccount = keyed(tenant.callRecordings, (entry) => entry.accountId);
  const membershipByAccount = new Map(tenant.cohortMemberships.map((entry) => [entry.accountId, entry]));
  const workingBySubject = keyed(tenant.investigationWorking, (entry) => entry.subject);
  const testResultsByAbout = keyed(tenant.testResults.filter((entry) => entry.aboutId !== null), (entry) => entry.aboutId ?? '');
  const contractsByAccount = keyed(tenant.contracts, (entry) => entry.accountId);
  const seatChangesByAccount = keyed(tenant.seatChanges, (entry) => entry.accountId);
  const transfersByAccount = keyed(tenant.parentTransfers, (entry) => entry.accountId);
  const playbookRuleById = new Map(tenant.playbookRules.map((entry) => [entry.id, entry]));
  const playbookAreaOwnersByArea = keyed(tenant.playbookAreaOwners, (entry) => entry.area);
  const creditDealById = new Map(tenant.creditDeals.map((entry) => [entry.id, entry]));
  const repQuotasByUser = keyed(tenant.repQuotas, (entry) => entry.userId);
  const coverageRulesByRegion = keyed(tenant.coverageRules, (entry) => entry.region);
  const checkRunsByCheck = keyed(tenant.checkRuns, (entry) => entry.checkId);
  const sessionQuestionById = new Map(tenant.sessionQuestions.map((entry) => [entry.id, entry]));

  const held = (tenantId: string): boolean => tenantId === tenant.tenantId;

  return {
    tenantId: tenant.tenantId,
    asOf: (tenantId) => (held(tenantId) ? tenant.asOf : null),
    accounts: (tenantId) => (held(tenantId) ? tenant.accounts : []),
    accountById: (tenantId, id) => (held(tenantId) ? byId.get(id) ?? null : null),
    accountsByDomain: (tenantId, domain) => (held(tenantId) ? accountsByDomain.get(domain.toLowerCase()) ?? [] : []),
    accountsByNormalizedName: (tenantId, name) => (held(tenantId) ? accountsByName.get(name) ?? [] : []),
    childrenOf: (tenantId, parentId) => (held(tenantId) ? childrenByParent.get(parentId) ?? [] : []),
    parentOf: (tenantId, accountId) => {
      if (!held(tenantId)) return null;
      const account = byId.get(accountId);
      return account?.parentId ? byId.get(account.parentId) ?? null : null;
    },
    contactById: (tenantId, id) => (held(tenantId) ? contactsById.get(id) ?? null : null),
    contactsOf: (tenantId, accountId) => (held(tenantId) ? contactsByAccount.get(accountId) ?? [] : []),
    contactsByEmail: (tenantId, email) => (held(tenantId) ? contactsByEmail.get(email.toLowerCase()) ?? [] : []),
    userById: (tenantId, id) => (held(tenantId) ? usersById.get(id) ?? null : null),
    usersByRegion: (tenantId, region) => (held(tenantId) ? usersByRegion.get(region) ?? [] : []),
    users: (tenantId) => (held(tenantId) ? tenant.users : []),
    opportunitiesOf: (tenantId, accountId) => (held(tenantId) ? opportunitiesByAccount.get(accountId) ?? [] : []),
    opportunities: (tenantId) => (held(tenantId) ? tenant.opportunities : []),
    opportunityById: (tenantId, id) => (held(tenantId) ? opportunitiesById.get(id) ?? null : null),
    leadById: (tenantId, id) => (held(tenantId) ? leadsById.get(id) ?? null : null),
    leads: (tenantId) => (held(tenantId) ? tenant.leads : []),
    leadsByDomain: (tenantId, domain) => (held(tenantId) ? leadsByDomain.get(domain.toLowerCase()) ?? [] : []),
    activitiesOf: (tenantId, recordId) => (held(tenantId) ? activitiesByRecord.get(recordId) ?? [] : []),
    activities: (tenantId) => (held(tenantId) ? tenant.activities : []),
    fieldHistoryOf: (tenantId, recordId) => (held(tenantId) ? historyByRecord.get(recordId) ?? [] : []),
    routingRules: (tenantId) => (held(tenantId) ? tenant.routingRules : []),
    suppressionLists: (tenantId) => (held(tenantId) ? tenant.suppressionLists : []),
    suppressionsMatching: (tenantId, input) => {
      if (!held(tenantId)) return [];
      const domain = input.domain?.toLowerCase();
      const email = input.email?.toLowerCase();
      return tenant.suppressionLists.filter((list) =>
        (domain !== undefined && list.domains.some((candidate) => candidate.toLowerCase() === domain)) ||
        (email !== undefined && list.emails.some((candidate) => candidate.toLowerCase() === email)));
    },
    sequences: (tenantId) => (held(tenantId) ? tenant.sequences : []),
    enrollments: (tenantId) => (held(tenantId) ? tenant.enrollments : []),
    enrollmentsOf: (tenantId, contactId) => (held(tenantId) ? enrollmentsByContact.get(contactId) ?? [] : []),
    enrollmentsOfAccount: (tenantId, accountId) => (held(tenantId) ? enrollmentsByAccount.get(accountId) ?? [] : []),
    priorCohorts: (tenantId) => (held(tenantId) ? tenant.priorCohorts : []),
    cohortsContaining: (tenantId, accountId) => (held(tenantId) ? tenant.priorCohorts.filter((cohort) => cohort.memberAccountIds.includes(accountId)) : []),
    identityFor: (tenantId, externalId) => (held(tenantId) ? identityByExternal.get(externalId) ?? [] : []),
    identityOf: (tenantId, accountId) => (held(tenantId) ? identityByAccount.get(accountId) ?? [] : []),
    identityMaps: (tenantId) => (held(tenantId) ? tenant.identityMap : []),
    transformations: (tenantId) => (held(tenantId) ? tenant.transformations : []),
    transformationsFor: (tenantId, externalId) => (held(tenantId) ? transformationsByExternal.get(externalId) ?? [] : []),
    fieldMetadata: (tenantId) => (held(tenantId) ? tenant.fieldMetadata : []),
    fieldMetadataOf: (tenantId, object, field) => (held(tenantId) ? metadataByField.get(object + '\u0000' + field)?.[0] ?? null : null),
    fieldConsumers: (tenantId) => (held(tenantId) ? tenant.fieldConsumers : []),
    fieldConsumersOf: (tenantId, object, field) => (held(tenantId) ? consumersByField.get(object + '\u0000' + field) ?? [] : []),
    productEvents: (tenantId) => (held(tenantId) ? tenant.productEvents : []),
    productEventsByExternalId: (tenantId, externalId) => (held(tenantId) ? productEventsByExternal.get(externalId) ?? [] : []),
    financeCloseLines: (tenantId) => (held(tenantId) ? tenant.financeCloseLines : []),
    publishedFigures: (tenantId) => (held(tenantId) ? tenant.publishedFigures : []),
    signedMeasures: (tenantId) => (held(tenantId) ? tenant.signedMeasures : []),
    rampCurves: (tenantId) => (held(tenantId) ? tenant.rampCurves : []),
    rampCurveById: (tenantId, id) => (held(tenantId) ? rampCurvesById.get(id) ?? null : null),
    seats: (tenantId) => (held(tenantId) ? tenant.seats : []),
    seatById: (tenantId, id) => (held(tenantId) ? seatsById.get(id) ?? null : null),
    requisitions: (tenantId) => (held(tenantId) ? tenant.requisitions : []),
    capacityPlans: (tenantId) => (held(tenantId) ? tenant.capacityPlans : []),
    capacityPlanLines: (tenantId, planId) => (held(tenantId) ? (planId === undefined ? tenant.capacityPlanLines : capacityPlanLinesByPlan.get(planId) ?? []) : []),
    buildLogs: (tenantId) => (held(tenantId) ? tenant.buildLogs : []),
    regionCoverage: (tenantId) => (held(tenantId) ? tenant.regionCoverage : []),
    enrichmentRuns: (tenantId) => (held(tenantId) ? tenant.enrichmentRuns : []),
    enrichmentContracts: (tenantId) => (held(tenantId) ? tenant.enrichmentContracts : []),
    campaignMemberships: (tenantId) => (held(tenantId) ? tenant.campaignMemberships : []),
    cohortAttainments: (tenantId) => (held(tenantId) ? tenant.cohortAttainments : []),
    cohortAttainmentById: (tenantId, id) => (held(tenantId) ? cohortAttainmentsById.get(id) ?? null : null),
    decisionOptions: (tenantId) => (held(tenantId) ? tenant.decisionOptions : []),
    experimentBriefs: (tenantId) => (held(tenantId) ? tenant.experimentBriefs : []),
    reportingBookings: (tenantId) => (held(tenantId) ? tenant.reportingBookings : []),
    assets: (tenantId) => (held(tenantId) ? tenant.assets : []),
    assetsByName: (tenantId, name) => (held(tenantId) ? tenant.assets.filter((entry) => entry.name === name) : []),
    assetById: (tenantId, id) => (held(tenantId) ? tenant.assets.find((entry) => entry.id === id) ?? null : null),
    workItems: (tenantId) => (held(tenantId) ? tenant.workItems : []),
    workItemsOf: (tenantId, integrationId) => (held(tenantId) ? tenant.workItems.filter((entry) => entry.integrationId === integrationId) : []),
    contests: (tenantId) => (held(tenantId) ? tenant.contests : []),
    contestsOf: (tenantId, accountId) => (held(tenantId) ? tenant.contests.filter((entry) => entry.accountId === accountId) : []),
    scenario: (tenantId, jobId) => (held(tenantId) ? scenariosByJob.get(jobId) ?? null : null),
    signedDefinition: (tenantId, id) => (held(tenantId) ? signedDefinitionById.get(id) ?? null : null),
    signedDefinitions: (tenantId) => (held(tenantId) ? tenant.signedDefinitions : []),
    ruling: (tenantId, id) => (held(tenantId) ? rulingById.get(id) ?? null : null),
    rulings: (tenantId) => (held(tenantId) ? tenant.rulings : []),
    fieldDefinition: (tenantId, id) => (held(tenantId) ? fieldDefinitionById.get(id) ?? null : null),
    fieldDefinitions: (tenantId) => (held(tenantId) ? tenant.fieldDefinitions : []),
    fieldWritersOf: (tenantId, object, field) => (held(tenantId) ? fieldWritersByField.get(object + '\u0000' + field) ?? [] : []),
    fieldWriters: (tenantId) => (held(tenantId) ? tenant.fieldWriters : []),
    alertConfig: (tenantId, id) => (held(tenantId) ? alertConfigById.get(id) ?? null : null),
    alertConfigs: (tenantId) => (held(tenantId) ? tenant.alertConfigs : []),
    alertLoadsFor: (tenantId, destination) => (held(tenantId) ? alertLoadsByDestination.get(destination) ?? [] : []),
    incidentsOf: (tenantId, feed) => (held(tenantId) ? incidentsByFeed.get(feed) ?? [] : []),
    calendarEntry: (tenantId, date) => (held(tenantId) ? calendarByDate.get(date) ?? null : null),
    businessCalendar: (tenantId) => (held(tenantId) ? tenant.businessCalendar : []),
    businessHours: (tenantId) => (held(tenantId) ? tenant.businessHours : []),
    runbook: (tenantId, id) => (held(tenantId) ? runbookById.get(id) ?? null : null),
    runbooksFor: (tenantId, alertId) => (held(tenantId) ? runbooksByAlert.get(alertId) ?? [] : []),
    channelMessages: (tenantId, channel) => (held(tenantId) ? messagesByChannel.get(channel) ?? [] : []),
    colleagueQueueItems: (tenantId) => (held(tenantId) ? tenant.colleagueQueueItems : []),
    channelMessagesAll: (tenantId) => (held(tenantId) ? tenant.channelMessages : []),
    messagesAbout: (tenantId, caseId) => (held(tenantId) ? messagesByCase.get(caseId) ?? [] : []),
    callRecordingsOf: (tenantId, accountId) => (held(tenantId) ? callRecordingsByAccount.get(accountId) ?? [] : []),
    callRecordingsAll: (tenantId) => (held(tenantId) ? tenant.callRecordings : []),
    cohortMembershipOf: (tenantId, accountId) => (held(tenantId) ? membershipByAccount.get(accountId) ?? null : null),
    cohortMembershipsAll: (tenantId) => (held(tenantId) ? tenant.cohortMemberships : []),
    activitiesAll: (tenantId) => (held(tenantId) ? tenant.activities : []),
    investigationWorking: (tenantId, subject) => (held(tenantId) ? workingBySubject.get(subject) ?? [] : []),
    investigationWorkingAll: (tenantId) => (held(tenantId) ? tenant.investigationWorking : []),
    testResultsFor: (tenantId, aboutId) => (held(tenantId) ? testResultsByAbout.get(aboutId) ?? [] : []),
    testResultsAll: (tenantId) => (held(tenantId) ? tenant.testResults : []),
    contractsOf: (tenantId, accountId) => (held(tenantId) ? contractsByAccount.get(accountId) ?? [] : []),
    seatChangesOf: (tenantId, accountId) => (held(tenantId) ? seatChangesByAccount.get(accountId) ?? [] : []),
    transfersOf: (tenantId, accountId) => (held(tenantId) ? transfersByAccount.get(accountId) ?? [] : []),
    playbookRule: (tenantId, id) => (held(tenantId) ? playbookRuleById.get(id) ?? null : null),
    playbookRules: (tenantId) => (held(tenantId) ? tenant.playbookRules : []),
    playbookAreaOwners: (tenantId) => (held(tenantId) ? tenant.playbookAreaOwners : []),
    creditDeal: (tenantId, id) => (held(tenantId) ? creditDealById.get(id) ?? null : null),
    creditDeals: (tenantId) => (held(tenantId) ? tenant.creditDeals : []),
    repQuotasFor: (tenantId, userId) => (held(tenantId) ? repQuotasByUser.get(userId) ?? [] : []),
    repQuotas: (tenantId) => (held(tenantId) ? tenant.repQuotas : []),
    coverageRulesFor: (tenantId, region) => (held(tenantId) ? coverageRulesByRegion.get(region) ?? [] : []),
    coverageRules: (tenantId) => (held(tenantId) ? tenant.coverageRules : []),
    checkRunsFor: (tenantId, checkId) => (held(tenantId) ? checkRunsByCheck.get(checkId) ?? [] : []),
    sessionQuestion: (tenantId, id) => (held(tenantId) ? sessionQuestionById.get(id) ?? null : null),
    sessionQuestionsAll: (tenantId) => (held(tenantId) ? tenant.sessionQuestions : []),
  };
}
