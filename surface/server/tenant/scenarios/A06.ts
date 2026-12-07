// A06 "Maintain replay cases" (ADR 0013). The lead mapping's replay check, the known-good and
// awkward records with their expected outcomes, and the original failure beside the corrected
// outcome. The check fires on the case whose mapping dropped fields and stays quiet on the
// corrected case and on the cases that only look like it.
//
// The awkward records the job's own words imply: a case whose mapping is complete but whose
// input is awkward (it looks like the failure and is not), and the corrected outcome itself,
// which is the expected variation in the replay set.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'A06';

export const request = 'A near miss escaped the existing replay examples. Keep the known-good and awkward records with their expected outcomes, re-run them through the lead mapping replay, and prepare the replay set and the expected destination values for the next engineer.';

// The cases the replay set holds, in the order the records place them, and what really happened
// in each. The check fires when a case's mapping leaves fewer than five *required* fields
// populated; `mappedFields` is the raw count a naive reading would take, which counts an empty
// optional field and so stays quiet on the two awkward cases.
export const A06_CASES: {key: string; requiredFields: number; mappedFields: number; expectedDestination: string; result: 'failure' | 'variation' | 'normal'}[] = [
  {key: 'the dropped lead', requiredFields: 3, mappedFields: 3, expectedDestination: 'the lead was dropped', result: 'failure'},
  {key: 'the corrected lead', requiredFields: 5, mappedFields: 5, expectedDestination: 'the account was created', result: 'variation'},
  {key: 'the empty-phone lead', requiredFields: 4, mappedFields: 5, expectedDestination: 'the lead was dropped', result: 'failure'},
  {key: 'the one-word-company lead', requiredFields: 4, mappedFields: 5, expectedDestination: 'the lead was dropped', result: 'failure'},
  {key: 'the known-good lead', requiredFields: 5, mappedFields: 5, expectedDestination: 'the account was created', result: 'normal'},
];

// Where the check fires, written out as a literal list worked by hand from the cases above: the
// dropped lead and the two awkward cases whose required fields are short.
export const A06_FIRED: boolean[] = [true, false, true, true, false];

export function place(builder: TenantBuilder): ScenarioPlacement {
  const check = builder.alertConfig({
    id: 'lead-mapping-replay',
    subject: 'the lead mapping replay',
    words: 'A replay case whose mapping leaves fewer than five required fields populated is a failure; the corrected outcome and every known-good case stay quiet.',
    measures: [
      {field: 'requiredFields', label: 'Required fields the mapping populated', type: 'number', unit: 'fields'},
      {field: 'mappedFields', label: 'Fields the mapping counted, empty optional fields included', type: 'number', unit: 'fields'},
      {field: 'expectedDestination', label: 'The expected destination record', type: 'text'},
    ],
    fires: {field: 'requiredFields', op: 'lt', value: 5},
    persistence: 1,
    destination: 'lead-mapping',
    ownerUserId: null,
    updatedAt: iso(at(-20, 9)),
  });
  for (const entry of A06_CASES) {
    builder.checkRun({
      checkId: check.id,
      key: entry.key,
      at: null,
      values: [{field: 'requiredFields', value: entry.requiredFields}, {field: 'mappedFields', value: entry.mappedFields}, {field: 'expectedDestination', value: entry.expectedDestination}],
      result: entry.result,
      note: entry.result === 'failure' ? 'The mapping left a required field empty.' : entry.result === 'variation' ? 'The corrected mapping populated all five required fields.' : 'Known-good case: the mapping populated all five required fields.',
      recordedAt: iso(at(-10, 9)),
    });
  }
  return {
    jobId,
    persona: 'Asha',
    request,
    material: [{
      id: 'A06-material-replay',
      title: 'lead-mapping-replay-set.md',
      kind: 'file',
      text: 'Replay set for the lead mapping replay, re-run when the mapping, the schema or the timing changes. Cases: ' + A06_CASES.map((entry) => entry.key).join('; ') + '. Expected destination values: the account was created, except the cases whose mapping dropped a required field, which were dropped.\n',
    }],
    groundTruth: {shape: 'monitor', firings: [...A06_FIRED]},
  };
}
