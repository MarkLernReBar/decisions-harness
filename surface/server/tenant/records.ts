// The object -> collection lookup every carried population resolves through (ADR 0015, "one
// rule for the records"). A population source names the object it works on, and each carried
// item must cite exactly one record of that object among its receipts. Which object a record
// belongs to is settled here, by looking the record up in that object's collection: an id is
// never parsed to guess its type. The wave-2 batches add their objects to this one switch.
import type {TenantSource} from './source.ts';

// A tenant record as a place can name it: an id and its scalar fields.
export type TenantRecord = {id: string} & Record<string, unknown>;

// The record of `object` with this id, or null when the object has no such record. An object
// this module does not know throws rather than reporting a record as absent.
export function recordOfObject(source: TenantSource, tenantId: string, object: string, recordId: string): TenantRecord | null {
  const found = (records: readonly TenantRecord[]): TenantRecord | null => records.find((record) => record.id === recordId) ?? null;
  switch (object) {
    case 'account': return found(source.accounts(tenantId) as readonly TenantRecord[]);
    case 'contact': return source.contactById(tenantId, recordId) as TenantRecord | null;
    case 'lead': return source.leadById(tenantId, recordId) as TenantRecord | null;
    case 'opportunity': return source.opportunityById(tenantId, recordId) as TenantRecord | null;
    case 'activity': return found(source.activities(tenantId) as readonly TenantRecord[]);
    case 'user': return source.userById(tenantId, recordId) as TenantRecord | null;
    case 'enrollment': return found(source.enrollments(tenantId) as readonly TenantRecord[]);
    case 'sequence': return found(source.sequences(tenantId) as readonly TenantRecord[]);
    case 'routing-rule': return found(source.routingRules(tenantId) as readonly TenantRecord[]);
    case 'suppression-list': return found(source.suppressionLists(tenantId) as readonly TenantRecord[]);
    case 'identity-map': return found(source.identityMaps(tenantId) as readonly TenantRecord[]);
    case 'product-event': return found(source.productEvents(tenantId) as readonly TenantRecord[]);
    case 'field-metadata': return found(source.fieldMetadata(tenantId) as readonly TenantRecord[]);
    case 'field-consumer': return found(source.fieldConsumers(tenantId) as readonly TenantRecord[]);
    case 'field-writer': return found(source.fieldWriters(tenantId) as readonly TenantRecord[]);
    // Wave 2 (W2): the records a carried enrichment row and a shared allocation cite.
    case 'enrichment-run': return found(source.enrichmentRuns(tenantId) as readonly TenantRecord[]);
    case 'coverage-rule': return found(source.coverageRules(tenantId) as readonly TenantRecord[]);
    // Wave 2 (W2): the growth team's experiment briefs.
    case 'experiment-brief': return found(source.experimentBriefs(tenantId) as readonly TenantRecord[]);
    // Wave 2, W4: the records a reconciliation row is about, the row itself, the feed a queue
    // watch replays, and the records that show a fix is already approved.
    case 'seat': return source.seatById(tenantId, recordId) as TenantRecord | null;
    case 'check-run': return found(source.alertConfigs(tenantId).flatMap((config) => source.checkRunsFor(tenantId, config.id)) as readonly TenantRecord[]);
    case 'alert-config': return source.alertConfig(tenantId, recordId) as TenantRecord | null;
    case 'requisition': return found(source.requisitions(tenantId) as readonly TenantRecord[]);
    case 'rep-quota': return found(source.repQuotas(tenantId) as readonly TenantRecord[]);
    default: throw new Error('The tenant has no collection for the object ' + object + '.');
  }
}

// Every record of `object`, for a population the records enumerate rather than look up.
export function recordsOfObject(source: TenantSource, tenantId: string, object: string): readonly TenantRecord[] {
  switch (object) {
    case 'account': return source.accounts(tenantId) as readonly TenantRecord[];
    case 'lead': return source.leads(tenantId) as readonly TenantRecord[];
    case 'opportunity': return source.opportunities(tenantId) as readonly TenantRecord[];
    case 'activity': return source.activities(tenantId) as readonly TenantRecord[];
    case 'user': return source.users(tenantId) as readonly TenantRecord[];
    case 'enrollment': return source.enrollments(tenantId) as readonly TenantRecord[];
    case 'sequence': return source.sequences(tenantId) as readonly TenantRecord[];
    case 'routing-rule': return source.routingRules(tenantId) as readonly TenantRecord[];
    case 'suppression-list': return source.suppressionLists(tenantId) as readonly TenantRecord[];
    case 'identity-map': return source.identityMaps(tenantId) as readonly TenantRecord[];
    case 'product-event': return source.productEvents(tenantId) as readonly TenantRecord[];
    case 'field-metadata': return source.fieldMetadata(tenantId) as readonly TenantRecord[];
    case 'field-consumer': return source.fieldConsumers(tenantId) as readonly TenantRecord[];
    case 'field-writer': return source.fieldWriters(tenantId) as readonly TenantRecord[];
    // Wave 2 (W2): the records a carried enrichment row and a shared allocation cite.
    case 'enrichment-run': return source.enrichmentRuns(tenantId) as readonly TenantRecord[];
    case 'coverage-rule': return source.coverageRules(tenantId) as readonly TenantRecord[];
    // Wave 2 (W2): the growth team's experiment briefs.
    case 'experiment-brief': return source.experimentBriefs(tenantId) as readonly TenantRecord[];
    // Wave 2, W4: the records a cause may cite beside its divergence event.
    case 'seat': return source.seats(tenantId) as readonly TenantRecord[];
    case 'check-run': return source.alertConfigs(tenantId).flatMap((config) => source.checkRunsFor(tenantId, config.id)) as readonly TenantRecord[];
    case 'alert-config': return source.alertConfigs(tenantId) as readonly TenantRecord[];
    case 'requisition': return source.requisitions(tenantId) as readonly TenantRecord[];
    case 'rep-quota': return source.repQuotas(tenantId) as readonly TenantRecord[];
    default: throw new Error('The tenant has no collection for the object ' + object + '.');
  }
}
// --------------------------------------------------------------------------- wave 2 (W2)
//
// The objects a wave-2 carried population resolves through (ADR 0015). Each carried item cites
// exactly one record of the object its population source names, and that record is the item's
// member of the population.
