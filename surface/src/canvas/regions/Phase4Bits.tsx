// Shared bits of the Phase 4 regions: a receipt (the record a value comes from), the facts of a
// case or observation by field, and the condition a field map draws. They show what the stream
// carries and never decide anything.
import type {Receipt} from '../../contracts/stream.ts';
import type {Condition, Facts, FieldType} from '../../contracts/predicate.ts';
import {conditionWords, type FieldWords} from '../condition-words.ts';

export function ReceiptList({receipts, className}: {receipts: readonly Receipt[]; className?: string}) {
  if (!receipts.length) return null;
  return (
    <ul className={className ?? 'phase4-receipts'}>
      {receipts.map((receipt, index) => (
        <li key={(receipt.sourceId ?? '') + ':' + (receipt.recordId ?? '') + ':' + index} className="phase4-receipt">
          <span className="phase4-receipt-source">{receipt.sourceId}</span>
          {receipt.recordId ? <span className="phase4-receipt-record">{receipt.recordId}</span> : null}
          {receipt.field ? <span className="phase4-receipt-field">{receipt.field}</span> : null}
          {receipt.excerpt ? <span className="phase4-receipt-excerpt">“{receipt.excerpt}”</span> : null}
        </li>
      ))}
    </ul>
  );
}

// The facts of one case or observation, by field, with each field's type.
export function FactsByField({facts, fields}: {facts: Facts; fields: ReadonlyArray<{field: string; label: string; type: FieldType; unit?: string}>}) {
  const known = new Set(fields.map((field) => field.field));
  const extra = Object.keys(facts).filter((field) => !known.has(field));
  return (
    <dl className="phase4-facts">
      {fields.map((field) => (
        <div key={field.field} className="phase4-fact" data-field={field.field}>
          <dt>{field.label}</dt>
          <dd>{renderValue(facts[field.field], field.type)}{field.unit ? ' ' + field.unit : ''}</dd>
        </div>
      ))}
      {extra.map((field) => (
        <div key={field} className="phase4-fact" data-field={field}>
          <dt>{field}</dt>
          <dd>{renderValue(facts[field], 'text')}</dd>
        </div>
      ))}
    </dl>
  );
}

const renderValue = (value: Facts[string] | undefined, type: FieldType): string => {
  if (value === undefined || value === null || value === '') return '—';
  if (type === 'flag') return value === true ? 'yes' : 'no';
  return String(value);
};

// A condition drawn in words, with the labels its own fields carry.
export function ConditionLine({condition, fields, className}: {condition: Condition; fields: ReadonlyArray<{field: string; label: string}>; className?: string}) {
  const labelOf: FieldWords = (field) => fields.find((candidate) => candidate.field === field)?.label ?? field;
  return <p className={className ?? 'phase4-condition'}>{conditionWords(condition, labelOf)}</p>;
}
