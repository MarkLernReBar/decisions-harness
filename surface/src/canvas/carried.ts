// The words for a part a stage carried (ADR 0015). They come from the part's own take and items
// and nothing else: the take gives the kind, the count is the items' count, and the source is
// named by its stage title, as the canvas names stages. A take whose words would need something
// the op does not carry shows the count and the source alone.
import type {CarriedPartState} from '../stream/store.ts';
import {dispositionLabel} from './regions/LedgerRegion.tsx';

// "a or b or c", and "a and b and c", each with the separators a person reads.
const orList = (items: readonly string[]): string => {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return items[0] + ' or ' + items[1];
  return items.slice(0, -1).join(', ') + ' or ' + items[items.length - 1];
};
const andList = (items: readonly string[]): string => {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return items[0] + ' and ' + items[1];
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
};
const noun = (count: number, one: string, many: string): string => (count === 1 ? one : many);

export function carriedWords(part: CarriedPartState, source: string): string {
  const count = part.items.length;
  switch (part.take.kind) {
    case 'rows':
      return 'Took ' + count + ' ' + noun(count, 'row', 'rows') + ' marked '
        + orList(part.take.dispositions.map(dispositionLabel)) + ' by ' + source;
    case 'cases':
      return 'Took ' + count + ' ' + noun(count, 'case', 'cases') + ' classed ' + orList(part.take.classes) + ' by ' + source;
    case 'cause':
      return 'Took the ' + count + ' ' + noun(count, part.take.object, part.take.object + 's')
        + ' the top cause in ' + source + ' cites';
    case 'figures':
      return 'Took ' + andList(part.take.keys) + ' from ' + source;
    case 'steps':
      return 'Took ' + count + ' ' + noun(count, 'plan step', 'plan steps') + ' from ' + source;
    case 'writes':
      return 'Took ' + count + ' confirmed ' + noun(count, 'write', 'writes') + ' from ' + source;
    case 'readback':
      return 'Took ' + count + ' ' + noun(count, 'value', 'values') + ' read back by ' + source;
  }
}
