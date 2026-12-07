// The construction of a figure or of a difference: the steps a number is built from, each
// with its operation, the steps it reads, its value, and — for inputs — the records it cites
// (ADR 0012). A construction a person can open: long ones start collapsed, with the count
// visible either way.
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Step} from '../../contracts/stream.ts';
import {fadeIn, roll} from '../motion.ts';
import {formatNumber} from '../labels.ts';

export function RollingValue({text, className}: {text: string; className?: string}) {
  const ref = useRef<HTMLSpanElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (ref.current) roll(ref.current);
  }, [text]);
  return <span ref={ref} className={className}>{text}</span>;
}

export function ConstructionDisclosure({steps, title, defaultOpen}: {
  steps: readonly Step[];
  title?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? steps.length <= 6);
  return (
    <div className="construction" data-steps={steps.length}>
      <button type="button" className="construction-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {title ?? 'Construction'} · {steps.length} {steps.length === 1 ? 'step' : 'steps'}
      </button>
      {open ? <ConstructionTable steps={steps} /> : null}
    </div>
  );
}

export function ConstructionTable({steps}: {steps: readonly Step[]}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) fadeIn(ref.current, 200);
  }, []);
  return (
    <div ref={ref} className="construction-table-wrap">
      <table className="table construction-table">
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Operation</th>
            <th scope="col">Reads</th>
            <th scope="col" className="construction-value-head">Value</th>
            <th scope="col">Records</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step) => (
            <tr key={step.stepId} data-step={step.stepId} data-op={step.op}>
              <td>
                <span className="construction-label">{step.label}</span>
                <span className="construction-id">{step.stepId}</span>
              </td>
              <td>{step.op}</td>
              <td className="construction-reads">{step.inputs.length ? step.inputs.join(', ') : '—'}</td>
              <td className="construction-value">{formatNumber(step.value)}</td>
              <td className="construction-records">
                {step.receipts.length
                  ? step.receipts.map((receipt, index) => (
                    <span key={index} className="construction-record">
                      {receipt.sourceId}
                      {receipt.recordId ? ' · ' + receipt.recordId : ''}
                      {receipt.field ? ' · ' + receipt.field : ''}
                    </span>
                  ))
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}