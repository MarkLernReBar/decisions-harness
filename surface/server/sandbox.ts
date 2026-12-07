// The local CRM sandbox: an in-process, copy-on-write copy of the synthetic tenant behind a
// typed write API (ADR 0011, "Writes go only to the local CRM sandbox"). One sandbox per job
// run. It returns the values it reads and its own change log, and it never writes the base
// tenant. The change engine previews a write set, replays it on a copy, gates the exact
// action, applies it here and reads it back.
//
// Part 1 of the slice declares the interface; the implementation lands with the engine.
import {placeKey, placeWords, type FieldPlace, type ReadValue, type WriteSet} from '../src/contracts/stream.ts';
import type {TenantSource} from './tenant/source.ts';
import type {Account, Asset, Enrollment, FieldConsumer, FieldMetadata, FieldWriter, IdentityMap, Opportunity, ProductEvent, RoutingRule, WorkItem} from './tenant/model.ts';

// The value a place holds: the contract's Scalar, as a type.
type ScalarValue = string | number | boolean | null;

// The objects the four Phase 2 jobs write. A place on any other object is not writable, and
// `apply` refuses a set that names one. The engine never invents a place: it reads each value
// from the tenant first, so a place it writes is one the records already hold.
//
//   account         T05 moves the records a routing rule assigns; A05's dry run writes records
//   routing-rule    T05 ships the rule's condition
//   enrollment      A05's dry run removes or keeps enrollments
//   identity-map    A15 re-joins an event id to the account it should sit against
//   product-event   A15 corrects the attribution, the site and the queue
//   field-metadata  A11 makes the old field read-only
//   field-consumer  A11 moves a report, flow, integration or dbt model to the intended field
export const WRITABLE_OBJECTS = ['account', 'routing-rule', 'enrollment', 'identity-map', 'field-metadata', 'field-consumer', 'product-event',
  // Phase 4 (P4-D): the change jobs' assets and the interrupted work A10 accounts for.
  'asset', 'work-item',
  // Wave 2, W1: M10 routes the covered records to the covering person, and A02 repairs a field's
  // writer through its metadata link.
  'opportunity', 'field-writer'] as const;
export type WritableObject = (typeof WRITABLE_OBJECTS)[number];

// What `apply` did: the count of writes applied, or the reason it refused the whole set.
export type ApplyResult = {applied: number} | {refused: string};

export interface Sandbox {
  readonly tenantId: string;
  // The read-only tenant this sandbox overlays. A place no write changed reads from it.
  readonly source: TenantSource;
  // The value at each place, as the sandbox holds it now, after every write applied to it.
  // Throws when the tenant does not hold a place (an unknown object, record or field): reading
  // it as null would say the place exists and is empty, a different fact. The error names the
  // first place the tenant does not hold.
  read(places: readonly FieldPlace[]): ReadValue[];
  // Apply the whole set, or none of it. The set is refused when any write's `before` is not
  // the value the sandbox holds at that place, or the place is not writable (its object is not
  // a WRITABLE_OBJECT, or the record or field is not one the tenant holds). A refused set
  // changes nothing, and its reason names the first place that failed. Every place applied is
  // appended to the change log, in order, once.
  apply(writeSet: WriteSet): ApplyResult;
  // Every place this sandbox changed, in the order it changed them. The writes themselves,
  // and nothing else: the sandbox is code, so it runs no trigger that could write without
  // logging. A readback's `changed` is this list, so a change outside the write set is visible
  // as a place the gate did not preview.
  changeLog(): readonly FieldPlace[];
  // A copy that shares nothing with this sandbox: applying to the copy never touches this one,
  // and the copy's change log starts empty. The replay gets its own copy.
  copy(): Sandbox;
}

// A record the sandbox can read and write, by its object name. Each object's records carry an
// `id`; the fields a place names are the record's own scalar fields.
type WritableRecord = {id: string} & Record<string, unknown>;

const recordsFor = (source: TenantSource, tenantId: string, object: string): readonly WritableRecord[] => {
  switch (object) {
    case 'account': return source.accounts(tenantId) as readonly Account[];
    case 'routing-rule': return source.routingRules(tenantId) as readonly RoutingRule[];
    case 'enrollment': return source.enrollments(tenantId) as readonly Enrollment[];
    case 'identity-map': return source.identityMaps(tenantId) as readonly IdentityMap[];
    case 'product-event': return source.productEvents(tenantId) as readonly ProductEvent[];
    case 'field-metadata': return source.fieldMetadata(tenantId) as readonly FieldMetadata[];
    case 'field-consumer': return source.fieldConsumers(tenantId) as readonly FieldConsumer[];
    case 'asset': return source.assets(tenantId) as readonly Asset[];
    case 'work-item': return source.workItems(tenantId) as readonly WorkItem[];
    case 'opportunity': return source.opportunities(tenantId) as readonly Opportunity[];
    case 'field-writer': return source.fieldWriters(tenantId) as readonly FieldWriter[];
    default: return [];
  }
};

// The value at a place, when the record holds the field as a scalar. A field that holds an
// object (an account's billing location) is not a place a write set can name.
const heldValue = (record: WritableRecord | undefined, field: string): {ok: true; value: ScalarValue} | {ok: false} => {
  if (!record || !(field in record)) return {ok: false};
  const value = record[field];
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return {ok: true, value};
  return {ok: false};
};

// The copy-on-write sandbox. It overlays a TenantSource with the values writes have set; the
// source itself is never touched.
export function createSandbox(source: TenantSource, tenantId: string): Sandbox {
  return sandboxOver(source, tenantId, new Map<string, ScalarValue>(), []);
}

function sandboxOver(source: TenantSource, tenantId: string, overlay: Map<string, ScalarValue>, log: FieldPlace[]): Sandbox {
  const recordAt = (place: FieldPlace): WritableRecord | undefined =>
    recordsFor(source, tenantId, place.object).find((record) => record.id === place.recordId);

  // The value at a place now: the overlay's when a write set it, else the record's own. Throws
  // when the tenant does not hold the place.
  const valueAt = (place: FieldPlace): ScalarValue => {
    const written = overlay.get(placeKey(place));
    if (written !== undefined) return written;
    const held = heldValue(recordAt(place), place.field);
    if (!held.ok) throw new Error('The sandbox does not hold ' + placeWords(place) + '.');
    return held.value;
  };

  return {
    tenantId,
    source,
    read(places) {
      return places.map((place) => ({...place, value: valueAt(place)}));
    },
    apply(writeSet) {
      // Check every write before applying any, so the set is applied whole or not at all.
      for (const write of writeSet.writes) {
        const held = heldValue(recordAt(write), write.field);
        if (!held.ok) return {refused: 'The sandbox cannot write ' + placeWords(write) + '.'};
        const current = valueAt(write);
        if (current !== write.before) {
          return {refused: 'The value at ' + placeWords(write) + ' is ' + JSON.stringify(current) + ', not ' + JSON.stringify(write.before) + ' as the preview read it.'};
        }
      }
      for (const write of writeSet.writes) {
        overlay.set(placeKey(write), write.after);
        log.push({recordId: write.recordId, object: write.object, field: write.field});
      }
      return {applied: writeSet.writes.length};
    },
    changeLog() {
      return [...log];
    },
    copy() {
      // The overlay carries over, so a copy sees the writes already applied; the change log
      // starts empty, so a replay's `changed` is exactly the replay's own writes.
      return sandboxOver(source, tenantId, new Map(overlay), []);
    },
  };
}
