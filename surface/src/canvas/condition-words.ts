// Drawing a condition as a person reads it (ADR 0013): the typed field it reads, the comparison
// it makes, and the conditions it joins. The canvas draws the rule here, from the same tree the
// evaluator decides; it never decides a class or a firing itself.
import type {Condition} from '../contracts/predicate.ts';

const OP_WORDS: Record<string, string> = {
  eq: 'is',
  ne: 'is not',
  lt: 'is under',
  lte: 'is at most',
  gt: 'is over',
  gte: 'is at least',
};

// A value as a person reads it: words in quotes, a flag as true or false, a number as itself.
export const valueWords = (value: string | number | boolean): string =>
  typeof value === 'string' ? '"' + value + '"' : String(value);

export type FieldWords = (field: string) => string;

// A condition in words. A joined condition groups its children so "a and (b or c)" reads as the
// tree nests; a lone child is not wrapped.
export function conditionWords(condition: Condition, fieldWords: FieldWords = (field) => field): string {
  const draw = (node: Condition, nested: boolean): string => {
    if ('all' in node) {
      const text = node.all.map((child) => draw(child, true)).join(' and ');
      return nested && node.all.length > 1 ? '(' + text + ')' : text;
    }
    if ('any' in node) {
      const text = node.any.map((child) => draw(child, true)).join(' or ');
      return nested ? '(' + text + ')' : text;
    }
    if ('not' in node) return 'not ' + draw(node.not, true);
    const field = fieldWords(node.field);
    if (node.op === 'present') return field + ' is present';
    if (node.op === 'absent') return field + ' is empty';
    if (node.op === 'in') return field + ' is one of ' + node.values.map(valueWords).join(', ');
    if (node.op === 'not-in') return field + ' is none of ' + node.values.map(valueWords).join(', ');
    const value = 'value' in node ? node.value : undefined;
    return field + ' ' + (OP_WORDS[node.op] ?? node.op) + (value === undefined ? '' : ' ' + valueWords(value));
  };
  return draw(condition, false);
}

// The fields a condition reads, in the order they first appear, so a caller can name them.
export function conditionFieldNames(condition: Condition): string[] {
  const names: string[] = [];
  const visit = (node: Condition): void => {
    if ('all' in node) node.all.forEach(visit);
    else if ('any' in node) node.any.forEach(visit);
    else if ('not' in node) visit(node.not);
    else if (!names.includes(node.field)) names.push(node.field);
  };
  visit(condition);
  return names;
}
