// Live steering of one /api/work run.
//
// A run that decides many records can be steered while it is arriving. The server
// offers a short list of controls, each bound to a field that exists in the operator's own
// records (for example the owner column), and a person picks one. The amendment reorders
// only the records that have not started. Records already decided keep their decisions,
// and nothing is restarted: the same run goes on to the remaining records.
//
// Contract
//   const control = new RunControl({emit});       one per /api/work request
//   runs.add(control); ... runs.remove(control)   RunRegistry keyed by sha256(capability)
//   control.bind({keys, owner})                   relational work publishes the plan; emits
//                                                 {type:'run-control', runId, capability, ...}
//   control.pick(pending) -> index                decideRows asks for the next record
//   control.done(index)                           a record finished
//   control.amend(controlId) -> ack               validated amendment; emits {type:'amendment'}
//   control.summary()                             applied amendments, for the final notes
//
// Security. The capability is 256 random bits, issued only in the run-control event on
// the stream of the request that created the run. It is never placed in a URL or a log
// and is stored only as its SHA-256 digest. Lookup is by that digest alone, and the
// amendment must also name the run id the capability was issued for, so a capability
// from one run cannot reach another. An amendment is accepted only for a control the
// server offered, and the field it applies to comes from the server's own column list,
// never from the browser.

import {createHash, randomBytes, randomUUID} from 'node:crypto';

export const CONTROL_UNASSIGNED = 'unassigned-first';
export const CONTROL_RESTORE = 'original-order';

// A column names an owner when its header says so. Exactly one such column is bound; two
// or more (for example "Owner" and "Account manager") are ambiguous, so no owner control
// is offered and the reason is reported instead of picking one.
const OWNER_HEADER = /\b(?:owner|assignee|assigned(?:\s+(?:to|owner|rep|user))?|account\s+manager|sales\s+rep|representative|rep)\b/i;

// A reason that names the ambiguous owner columns quotes the operator's own headers. The
// run-control event caps owner.reason at 600 characters (events.ts), so clip the quoted
// list. The sentence is 'Several columns name an owner (' (31) + the list + '), so none is
// used for steering.' (34), leaving 535 for the list; 400 keeps the wording intact.
const OWNER_REASON_QUOTE = 400;
function clip(text, max) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return value.slice(0, Math.max(0, max - 1)).trimEnd() + '\u2026';
}

export function ownerColumn(headers) {
  const hits = [];
  (Array.isArray(headers) ? headers : []).forEach((header, index) => {
    if (OWNER_HEADER.test(String(header ?? ''))) hits.push(index);
  });
  return {
    column: hits.length === 1 ? hits[0] : -1,
    candidates: hits
  };
}

export class RunControlError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'RunControlError';
    this.status = status;
  }
}

export class RunControl {
  #emit;
  #capability;
  #hash;
  constructor({emit = () => {}} = {}) {
    this.runId = randomUUID();
    this.#capability = randomBytes(32).toString('base64url');
    this.#hash = createHash('sha256').update(this.#capability).digest('hex');
    this.#emit = emit;
    this.closed = false;
    this.bound = false;
    this.keys = [];
    this.owner = null;
    this.offered = [];
    this.rule = null;
    this.sequence = 0;
    this.applied = [];
    this.pending = null;
    this.current = null;
    this.finished = 0;
    this.started = false;
  }

  get digest() {
    return this.#hash;
  }

  // The capability is handed to the one stream that owns the run, and nowhere else.
  bind({keys, owner = null, ambiguous = []}) {
    if (this.bound || this.closed) return;
    this.bound = true;
    this.keys = keys.map(key => String(key));
    this.owner = owner && Array.isArray(owner.values) && owner.values.length === this.keys.length ? owner : null;
    this.pending = this.keys.map((_, index) => index);
    const blank = this.owner ? this.owner.values.filter(value => value === '').length : 0;
    const filled = this.owner ? this.keys.length - blank : 0;
    // A control that cannot change the order is not offered: an owner column where every
    // record is blank, or every record is assigned, has no unassigned record to move.
    this.offered = [];
    if (this.owner && blank > 0 && filled > 0) {
      this.offered.push({id: CONTROL_UNASSIGNED, label: 'Unassigned first', field: this.owner.header, state: 'blank'});
    }
    this.#emit({
      type: 'run-control',
      runId: this.runId,
      capability: this.#capability,
      total: this.keys.length,
      pending: this.keys.length,
      finished: 0,
      owner: this.owner
        ? {field: this.owner.header, blank, filled}
        : {field: null, blank: 0, filled: 0, reason: ambiguous.length > 1
          ? 'Several columns name an owner (' + clip(ambiguous.join(', '), OWNER_REASON_QUOTE) + '), so none is used for steering.'
          : 'No column names an owner, so no owner steering is offered.'},
      controls: this.offered.map(control => ({...control}))
    });
  }

  // Called by decideRows for each next record. Pending records keep their original order
  // unless an amendment is in effect; the chosen record is the one that starts now.
  pick(pending) {
    const list = [...pending];
    const order = this.#order(list);
    const chosen = order[0];
    this.current = chosen;
    this.pending = list.filter(index => index !== chosen);
    this.started = true;
    return chosen;
  }

  done(index) {
    if (index === this.current) this.current = null;
    this.finished += 1;
  }

  // Validated amendment. The control is one this run offered, or the restore control once an
  // amendment has changed the order.
  amend(controlId) {
    if (this.closed) throw new RunControlError('This run has finished, so it can no longer be steered.', 410);
    if (!this.bound) throw new RunControlError('This run is not ready for steering yet.', 409);
    const offered = this.offered.find(control => control.id === controlId);
    const restoring = controlId === CONTROL_RESTORE && this.rule !== null;
    if (!offered && !restoring) throw new RunControlError('This run does not offer that steering control.', 422);
    const remaining = this.pending ?? [];
    if (!remaining.length && this.started) throw new RunControlError('No records are waiting in this run, so nothing can be reordered.', 409);
    const label = restoring ? 'Original order' : offered.label;
    this.rule = restoring ? null : {id: offered.id, field: offered.field, state: offered.state};
    this.sequence += 1;
    const afterRows = this.finished;
    this.applied.push({sequence: this.sequence, control: controlId, label, afterRows});
    const order = this.#order([...remaining]);
    this.#emit({
      type: 'amendment',
      runId: this.runId,
      sequence: this.sequence,
      control: controlId,
      label,
      applied: true,
      finished: afterRows,
      pending: order.length,
      order: order.map(index => ({index, id: this.keys[index]}))
    });
    return {accepted: true, runId: this.runId, sequence: this.sequence, control: controlId, finished: afterRows, pending: order.length};
  }

  summary() {
    return this.applied.map(item => ({...item}));
  }

  close() {
    this.closed = true;
  }

  #order(list) {
    if (!this.rule || !this.owner) return list;
    const wanted = this.rule.state === 'blank' ? value => value === '' : value => value !== '';
    const match = list.filter(index => wanted(this.owner.values[index]));
    const rest = list.filter(index => !wanted(this.owner.values[index]));
    return [...match, ...rest];
  }
}

// Open runs, by digest of their capability. A capability resolves to one run only.
export class RunRegistry {
  #byDigest = new Map();
  add(control) {
    this.#byDigest.set(control.digest, control);
  }
  remove(control) {
    if (this.#byDigest.get(control.digest) === control) this.#byDigest.delete(control.digest);
  }
  find(capability) {
    if (typeof capability !== 'string' || !capability || capability.length > 100) return null;
    const digest = createHash('sha256').update(capability).digest('hex');
    return this.#byDigest.get(digest) ?? null;
  }
  get size() {
    return this.#byDigest.size;
  }
}
