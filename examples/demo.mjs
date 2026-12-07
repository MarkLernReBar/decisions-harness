#!/usr/bin/env node
/**
 * Offline end-to-end demo for decisions-harness (zero API keys, zero network).
 *
 * Exercises four core ADR guarantees from prototype/:
 *   1. ADR 0012: Deterministic formula recalculation on a live WorkObject when
 *      an operator updates a cell, without evaluating untrusted JavaScript.
 *   2. ADR 0010 / 0013: Source-grounding audit catching fabricated numbers and
 *      inverted comparison directions in model-authored cells.
 *   3. ADR 0013: Deterministic close-date slippage review against stated rules.
 *   4. Premise challenge: transitive muted-source dependency closure.
 */

import assert from 'node:assert/strict';

import {recalculate} from '../prototype/calculations.mjs';
import {mutedClosure} from '../prototype/decision-replay.mjs';
import {checkedRegister} from '../prototype/policy-checks.mjs';
import {auditAuthoredValue, extractNumbers, validateWorkObject} from '../prototype/work-object.mjs';

console.log('=== 1. LIVE WORK OBJECT + FORMULA RECALCULATION (ADR 0012) ===');
const workObject = validateWorkObject({
  title: 'Friday cover check',
  kind: 'cover check',
  fields: ['Site', 'Scheduled', 'Needed', 'Variance'],
  columns: [
    {field: 'Site', kind: 'sourced', basis: ''},
    {field: 'Scheduled', kind: 'sourced', basis: ''},
    {field: 'Needed', kind: 'sourced', basis: ''},
    {field: 'Variance', kind: 'derived', basis: 'Scheduled minus Needed'}
  ],
  rows: [
    {cells: ['Riverside', '9', '6', ''], sources: ['roster']},
    {cells: ['Oakfield', '4', '7', ''], sources: ['roster']},
    {cells: ['Net variance', '', '', ''], sources: ['roster']}
  ],
  formulas: [
    {row: 0, field: 'Variance', op: 'difference', refs: [{row: 0, field: 'Scheduled'}, {row: 0, field: 'Needed'}]},
    {row: 1, field: 'Variance', op: 'difference', refs: [{row: 1, field: 'Scheduled'}, {row: 1, field: 'Needed'}]},
    {row: 2, field: 'Variance', op: 'sum', refs: [{row: 0, field: 'Variance'}, {row: 1, field: 'Variance'}]}
  ],
  notes: [],
  blocks: [{view: 'table', title: 'Cover check', fields: ['Site', 'Scheduled', 'Needed', 'Variance']}]
});

const initial = recalculate(workObject);
assert.equal(initial.rows[0].cells[3], '3');
assert.equal(initial.rows[1].cells[3], '-3');
assert.equal(initial.rows[2].cells[3], '0');
console.log('  Initial recomputed rows:', initial.rows.map((r) => r.cells.join(' | ')));

const edited = structuredClone(workObject);
edited.rows[1].cells[1] = '6'; // Operator adds 2 staff at Oakfield.
const afterEdit = recalculate(edited);
assert.equal(afterEdit.rows[1].cells[3], '-1');
assert.equal(afterEdit.rows[2].cells[3], '2');
console.log('  After Oakfield edit (4 -> 6):', afterEdit.rows.map((r) => r.cells.join(' | ')));

console.log('\n=== 2. AUTHORED-CELL GROUNDING AUDIT (ADR 0010 / 0013) ===');
const rowText = 'Oakfield: 4 scheduled against 7 needed';
const material = {numbers: new Set(extractNumbers(rowText).map((n) => n.key))};
const grounded = auditAuthoredValue({value: '4 scheduled against 7 needed: 3 short', rowText, material});
const hallucinated = auditAuthoredValue({value: '4 scheduled against 7 needed: 5 over', rowText, material});
assert.equal(grounded.problems.length, 0);
assert.ok(hallucinated.problems.length > 0);
console.log('  Grounded claim problems:', grounded.problems.length);
console.log('  Fabricated claim caught:', hallucinated.problems);

console.log('\n=== 3. DETERMINISTIC CLOSE-DATE RULE CHECK (ADR 0013) ===');
const review = checkedRegister(
  [
    {
      lead: 'Pipeline reporting week of 2026-04-06',
      items: [
        {
          key: 'OPP-101',
          source: 'crm',
          text: 'OPP-101 | Northwind Logistics | owner: Dana | previous close: 2026-04-10 | current close: 2026-04-24 | updated on 2026-04-07'
        },
        {
          key: 'OPP-102',
          source: 'crm',
          text: 'OPP-102 | Harbor Mechanical | owner: Lee | previous close: 2026-04-12 | current close: 2026-04-12 | updated on 2026-04-07'
        }
      ]
    }
  ],
  'Which deals slipped this week?'
);
assert.ok(review);
assert.match(review.reply, /Northwind Logistics \(OPP-101\)/);
console.log('  Verdict:', review.reply);

console.log('\n=== 4. PREMISE CHALLENGE CLOSURE ===');
const closed = mutedClosure(
  [
    {id: 'crm_export', title: 'CRM Export', text: 'raw export'},
    {id: 'crm_row_1', parentId: 'crm_export', title: 'Row 1', text: 'excerpt'},
    {id: 'policy_rule', title: 'Rule', text: 'Approved outcomes, in priority order: Exclude, Ready'}
  ],
  ['crm_export']
);
assert.deepEqual([...closed].sort(), ['crm_export', 'crm_row_1']);
console.log('  Muting crm_export transitively mutes:', [...closed].sort().join(', '));

console.log('\nPASS: offline decisions-harness demo verified all 4 invariants.');
