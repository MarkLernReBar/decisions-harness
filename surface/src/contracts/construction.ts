// How a number is built from the records, step by step, so that code can recompute it
// (docs/adr/0012-recompute-measures-and-scenarios.md). A construction is a list of steps in
// order. Each step names an operation and the earlier steps it reads. A figure, the amount of a
// reconciliation's difference and each case of a scenario are constructions, and this one
// evaluator recomputes all of them: in the runtime that writes the stream and in the boundary
// check. Values are JavaScript numbers; two values are the same when they differ by no more than
// adding in another order would explain.

export const STEP_OPS = ['input', 'constant', 'sum', 'difference', 'product', 'ratio', 'count', 'min', 'max', 'lookup'] as const;
export type StepOp = (typeof STEP_OPS)[number];

// What each operation computes from the steps it reads, in the order it names them.
//   input       a value read from the records; it reads no step and cites its records
//   constant    a stated number the records do not hold, such as a month's place in the year
//   sum         all of them added; nothing to add is 0
//   difference  the first less the second
//   product     all of them multiplied
//   ratio       the first divided by the second, which is not 0
//   count       how many records it reads: every step it reads is an input
//   min, max    the least or the greatest
//   lookup      a table: the first step is a whole-number index into the rest, held to the
//               table's ends, so a ramp curve can start at 0 and stay at its last value
const READS: Record<StepOp, readonly [number, number]> = {
  input: [0, 0], constant: [0, 0], sum: [0, Infinity], difference: [2, 2], product: [1, Infinity],
  ratio: [2, 2], count: [0, Infinity], min: [1, Infinity], max: [1, Infinity], lookup: [2, Infinity],
};

// Adding up to 500 values in another order moves a sum by about 500 × 2⁻⁵² of its size, near
// 10⁻¹³; 10⁻¹² leaves room for that and nothing more: a unit at a trillion.
export const sameNumber = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));

const plural = (n: number, word: string): string => n + ' ' + word + (n === 1 ? '' : 's');

// The value of a step that reads other steps, from their values, or why it has none.
export function evaluateStep(op: Exclude<StepOp, 'input' | 'constant'>, values: readonly number[]): {value: number} | {error: string} {
  switch (op) {
    case 'sum': return {value: values.reduce((total, value) => total + value, 0)};
    case 'difference': return {value: values[0]! - values[1]!};
    case 'product': return {value: values.reduce((total, value) => total * value, 1)};
    case 'ratio': return values[1] === 0 ? {error: 'it divides by zero'} : {value: values[0]! / values[1]!};
    case 'count': return {value: values.length};
    case 'min': return {value: Math.min(...values)};
    case 'max': return {value: Math.max(...values)};
    case 'lookup': {
      const [index, ...table] = values;
      if (!Number.isInteger(index)) return {error: 'its index ' + index + ' is not a whole number'};
      return {value: table[Math.min(Math.max(index!, 0), table.length - 1)]!};
    }
  }
}

export interface StepShape {
  stepId: string;
  op: StepOp;
  inputs: readonly string[];
  receipts: readonly unknown[];
}

export interface ConstructionIssue {
  // The step's place in the construction.
  at: number;
  message: string;
}

// What is wrong with a construction as stated: each step is judged on the values its inputs
// state, so a wrong step is named once rather than again at every step that reads it. `valueOf`
// reads a step's stated value in one case; a figure has one case and a scenario two.
export function constructionIssues<S extends StepShape>(steps: readonly S[], valueOf: (step: S) => number): ConstructionIssue[] {
  const issues: ConstructionIssue[] = [];
  const stated = new Map<string, number>();
  const opOf = new Map<string, StepOp>();
  steps.forEach((step, at) => {
    const issue = (message: string) => issues.push({at, message: 'Step ' + step.stepId + ' ' + message});
    if (stated.has(step.stepId)) {
      issue('is defined twice; each step has its own id.');
      return;
    }
    const value = valueOf(step);
    // Judged on the steps before it; only then can later steps read it.
    judge(step, value, issue);
    stated.set(step.stepId, value);
    opOf.set(step.stepId, step.op);
  });
  return issues;

  function judge(step: S, value: number, issue: (message: string) => void): void {
    const [least, most] = READS[step.op];
    if (step.inputs.length < least || step.inputs.length > most) {
      const wants = least === most ? plural(least, 'step') : most === Infinity ? 'at least ' + plural(least, 'step') : least + ' to ' + most + ' steps';
      const a = step.op === 'input' ? 'an ' : 'a ';
      issue('is ' + a + step.op + ' of ' + plural(step.inputs.length, 'step') + '; ' + a + step.op + ' reads ' + wants + '.');
      return;
    }
    if (step.op === 'input') {
      if (!step.receipts.length) issue('is an input with no receipt; a value read from the records cites them.');
      return;
    }
    if (step.op === 'constant') return;
    const unknown = step.inputs.filter((id) => !stated.has(id));
    if (unknown.length) {
      issue('reads ' + unknown.join(', ') + ', which no earlier step is; a step reads only the steps before it.');
      return;
    }
    if (step.op === 'count') {
      const notRecords = step.inputs.filter((id) => opOf.get(id) !== 'input');
      if (notRecords.length) {
        issue('counts ' + notRecords.join(', ') + ', which ' + (notRecords.length === 1 ? 'is not an input' : 'are not inputs') + '; a count counts the records it reads.');
        return;
      }
    }
    const result = evaluateStep(step.op, step.inputs.map((id) => stated.get(id)!));
    if ('error' in result) issue('cannot be computed: ' + result.error + '.');
    else if (!sameNumber(result.value, value)) issue('is stated as ' + value + ', but its ' + step.op + ' of ' + step.inputs.join(', ') + ' is ' + result.value + '.');
  }
}

// Every step's value, computed from the values its leaves (inputs and constants) take: what a
// recalculation must show after a leaf changes. It assumes a construction without issues.
export function evaluateConstruction<S extends StepShape>(steps: readonly S[], leafValue: (step: S) => number): Map<string, number> | {error: string} {
  const values = new Map<string, number>();
  for (const step of steps) {
    if (step.op === 'input' || step.op === 'constant') {
      values.set(step.stepId, leafValue(step));
      continue;
    }
    const result = evaluateStep(step.op, step.inputs.map((id) => values.get(id) ?? NaN));
    if ('error' in result) return {error: 'step ' + step.stepId + ' cannot be computed: ' + result.error};
    values.set(step.stepId, result.value);
  }
  return values;
}

// Whether a value read from the records reaches a step, directly or through the steps it reads:
// a number built only from constants restates a number rather than building it from the records.
export function reachesInput<S extends StepShape>(steps: readonly S[], stepId: string): boolean {
  const reaches = new Map<string, boolean>();
  for (const step of steps) reaches.set(step.stepId, step.op === 'input' || step.inputs.some((id) => reaches.get(id) === true));
  return reaches.get(stepId) === true;
}

// The steps a step feeds, directly or through others: whether changing it can move them.
export function feeds<S extends StepShape>(steps: readonly S[], from: string): Set<string> {
  const reached = new Set<string>([from]);
  for (const step of steps) {
    if (step.inputs.some((id) => reached.has(id))) reached.add(step.stepId);
  }
  reached.delete(from);
  return reached;
}
