# The synthetic GTM tenant

One deterministic tenant serves every Phase 1 scenario (`docs/operator-surface-runtime.md`,
"The synthetic tenant"). `buildTenant(seed, tenantId)` in `world.ts` draws a background
population from the seed — 3,200 accounts, contacts, opportunities and activity — then places
each scenario's records into it. The same seed and tenant id give byte-identical output; a
different seed gives a different background. `model.ts` holds the zod schemas and their
inferred types; `source.ts` is the typed read interface (`TenantSource`), whose every method
takes a tenant id first and returns nothing for a tenant it does not hold. The tenant carries
one clock: `Tenant.asOf` (the exported `AS_OF`), and every relative window and every relative
date in material is measured from it, never from the machine's clock. The named colleagues the
scenarios share — Marcus, Elena, Tobias, Sara, Asha and the rest — are placed once as a cast
and reused, so one person is one user record. A scenario derives its ground truth by applying
its stage policy to records it placed, so the truth cannot drift from the data. `../test/tenant.test.ts` checks determinism, validation, tenant scoping, that
every cited record exists, and that each job's named hard cases are present.

**T02 · Screen a list before outreach (Tess).** The campaign owner is loading a 20-row webinar
follow-up list. The material is the CSV plus her message. The exact domain matches
(T02-01, -03, -07, -13, -17) sit beside uncertain name and location matches (T02-02
"Meridianvale Works" against "Meridianvale Group", same city; T02-14 "Ironbrook Works" named
after "Ironbrook Holdings"). T02-08 has a blank domain and matches no account, so its truth is
*can't check*; T02-20's blank domain matches two accounts named "Ingramvale Fabrication", and
T02-12's owner is departed.

**T08 · Answer a rep during a live call (Tess).** A rep is on a call while a customer names the
group's other plants. "Pinehurst Manufacturing" is the name of two accounts (T08-03), so it is
unresolved; "Bellhaven Plant" is a business unit of the customer Ravenswood Fabrication
(T08-02), so it is a customer through the parent link; "Kestrelford Instruments" is a checked
non-match beside "Ironridge Systems", which has no field the check can use (T08-04, -05);
T08-14 is a blank-domain name.

**M01 · Find records that have no workable owner (Mateo).** The material is the morning
Salesforce report. It carries an unowned record (M01-01), a departed owner (M01-02), an owner
in the wrong region (M01-03), a duplicate account sharing a domain (M01-04/-05), a duplicate
owner (M01-19: the account points at the legacy copy of Marcus Whitfield while the active
person is a different record with its own email), and a child whose owner sits on a different
regional book from its parent (M01-07, -17), which escalates. The remaining flagged records
resolve back to a reachable owner and are workable.

**E03 · Apply eligibility and suppressions (Ellis).** A cohort is about to reach the SDRs. The
list is checked against a suppression list by domain and by email, an account do-not-contact
flag, open opportunities and prior cohort membership. The hard case is re-entry: an account
already excluded is offered again under a second contact (E03-04, -17) and stays excluded.
E03-10 has no domain, so the rules cannot run.

**T01 · Explain a collision between account owners (Tess).** Two reps touch Aldermere
Fabrication. The timeline runs created → routed → owned, then diverges when a new plant is
routed by the parent's billing location and picks up a second owner; the routing rule and the
plant record decide it, and the rule owner is named.

**A04 · Explain a single surprising CRM value (Asha).** An account shows lifecycle *customer*.
The timeline diverts when the `lifecycle-default` transform runs before the identity map
resolves the event, so a default for an unknown identity lands on the account; the transform,
the identity mapping and the field-history write are the deciding records.

**M04 · Investigate missed first-touch targets (Mateo).** A standup shows stale inbound leads.
The representative lead's timeline diverges when the overflow sheet re-queues it after it was
owned, pushing the first touch past the target. Three exceptions carry their own causes and
owners: genuinely untouched work, activity that never wrote back to Salesforce, and a lead
routed to the wrong queue.

**M08 · Check the first follow-up after an event (Mateo).** Field Marketing handed an attendee
list to the regional teams. The timeline diverges when the handoff routes on corporate billing
location instead of plant location (the expected `plant-checked` step never happens). Three
attendees are listed as exceptions: a Coventry plant routed to North America, a correctly
routed plant with no touch, and a Grenoble plant misrouted on a shared corporate domain.

**Monitor records (A01, A08).** An alert's own configuration (`alertConfigs`) is the check as it
stands; its hourly loads (`alertLoads`) carry the count, the load time and the Snowflake
timestamp. An `incident` labels the hours it covers a failure: with no `endedAt` it is still
failing and its hours run to the tenant's clock (`asOf`), and an hour covered by two incidents
stops the stage rather than take the first. The business `businessCalendar` says which days are
working days and which are expected quiet, and the single `businessHours` record (`hours-lindenfold`,
placed with A08) holds the tenant's weekly open and close times. An hour is a business hour when
it falls inside them on a business day; a day with no calendar entry has no business-hours value,
and the stage stops rather than record a value no record states. A `runbook` exists for its own
reasons and is not a source of an adjusted rule.

**A01 · Detect a feed that went quiet (Asha).** The SDR queue feed's hourly loads over a company
closure (2026-10-28) and an outage from 20:00 that day to noon the next business day. The alert
fires on an empty hour inside the opening hours, so it fires at 09:00, 10:00 and 11:00 on the
business day; the closure's empty hours are expected variation. The interruption's branch and
evidence are filled by code from the records: the feed resumed at noon with the load times and
counts around it. **A08 · Make operational alerts actionable (Asha).** The lead feed's current
check pages on every empty hour — 27 times over the holiday and the real outage. Code compares
those pages against the incident and the calendar (marking each page real or noise on the stream),
derives the adjusted condition (the alert's condition plus the business-hours condition) and the
smallest persistence that catches the outage and silences the noise, and replays it; the adjusted
check fires at 09:00, 10:00 and 11:00 on the working day.

## Phase 4: a signed rule is stored twice

A signed definition (`SignedDefinition`) and a ruling (`Ruling`) hold their rule twice, and the
record says so: once as `words`, the signed prose a person reads and signs, and once as `fields`
and `classes`, the typed fields and the condition of each class in the form a CRM's own rule
engine stores beside the signed words. The runtime classifies a case by the typed conditions
(`src/contracts/predicate.ts`), and `words` is what a reader checks the typed rule against. The
prose is not compiled at run time: the scenario that places the record writes both halves, and
each scenario's truth is worked by hand from the words, never by re-running the engine's rule.
`test/tenant.test.ts` holds every class condition's literal value — a date, a number, a status —
to the record's own words, so the two halves cannot drift apart.

A rule never names the records it is read against. Each define job's cases are the records the
request's material names by id, or the records a colleague's queue names, so a case is scoped by
what it is rather than by a list planted in the rule. N03's ruling also holds its terms as
typed fields (`decidedByUserId`, `decidedAt`, `effectiveFrom/To`, `coveredFrom/To`,
`alreadyPaidRule`), which the define stage copies into a table beside the signed words.
