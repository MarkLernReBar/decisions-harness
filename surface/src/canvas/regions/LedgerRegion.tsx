// The ledger: records decided one at a time, each holding its place while the decision
// moves down the list. Waiting slots, the deciding band, the rolling tally equation and
// the Reconciles badge come from the sketch.
import {useEffect, useLayoutEffect, useRef} from 'react';
import {Fragment} from 'react';
import {ledgerRows, outcomeTone, tallyEquation, type ChipTone, type LedgerRowView, type RegionState, type StageState} from '../../stream/store.ts';
import {fadeIn, enterStaggered, stamp} from '../motion.ts';
import {CheckIcon} from '../icons.tsx';
import {RegionShell} from './RegionShell.tsx';
import {RollingNumber} from './RollingNumber.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';
import type {Producer} from '../../contracts/stream.ts';

// A disposition is shown in words: hyphens as spaces, a capital first letter ('can't
// check' -> "Can't check"). The raw disposition stays in a data attribute for the checks.
export const dispositionLabel = (disposition: string): string => {
  const words = disposition.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// A row's element id: unique on the canvas, since one key can appear at two places in a
// region and in two regions. Cited keys link here through the first row that carries them.
export const rowDomId = (regionId: string, place: string): string =>
  'row-' + encodeURIComponent(regionId) + '-' + encodeURIComponent(place);

export function LedgerRegion({region, stageState}: {region: RegionState; stageState: StageState | undefined}) {
  const equation = tallyEquation(region);
  const rows = ledgerRows(region);
  const total = region.total ?? 0;
  const complete = stageState?.outcome === 'complete' || (total > 0 && region.done >= total);
  // The sentence names only the outcomes with rows behind them; the equation keeps every
  // declared outcome, even at zero.
  const nonzero = equation.outcomes.filter((outcome) => outcome.count > 0);
  const status = complete
    ? `Screened ${region.done} of ${total} · ${nonzero.map((outcome) => `${outcome.count} ${dispositionLabel(outcome.label)}`).join(', ')}`
    : `${stageState?.statusText ?? 'Screening'} · ${region.done} of ${total} decided`;
  const reconcilesRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (reconcilesRef.current) fadeIn(reconcilesRef.current);
  }, [complete]);

  return (
    <RegionShell region={region}>
      <p className="status">{status}</p>
      <div className="track">
        <div className="fill" style={{transform: `scaleX(${total ? region.done / total : 0})`}} />
      </div>
      <div className="tally">
        <span><RollingNumber value={equation.supplied} /> supplied</span>
        <span className="eq">=</span>
        {equation.outcomes.map((outcome) => (
          <Fragment key={outcome.label}>
            <span data-tone={outcome.tone}><RollingNumber value={outcome.count} /> {outcome.label}</span>
            <span className="eq">+</span>
          </Fragment>
        ))}
        <span><RollingNumber value={equation.waiting} /> waiting</span>
        {complete && equation.reconciles ? (
          <span ref={reconcilesRef} className="reconciles"><CheckIcon /> Reconciles</span>
        ) : null}
      </div>
      <ol className="rows">
        {rows.map((row) => (
          <LedgerRow
            key={row.place}
            domId={rowDomId(region.spec.regionId, row.place)}
            regionId={region.spec.regionId}
            row={row}
            by={row.resolved ? region.rowBy[region.rows.indexOf(row.resolved)] : undefined}
            tone={outcomeTone(region, row.resolved?.disposition)}
            deciding={row.resolved === null && region.current?.index === row.index}
          />
        ))}
      </ol>
    </RegionShell>
  );
}

function LedgerRow({row, by, domId, regionId, tone, deciding}: {row: LedgerRowView; by: Producer | undefined; domId: string; regionId: string; tone: ChipTone; deciding: boolean}) {
  const itemRef = useRef<HTMLLIElement>(null);
  const chipRef = useRef<HTMLSpanElement>(null);
  const reasonRef = useRef<HTMLSpanElement>(null);
  const chipMounted = useRef(false);
  const resolvedMounted = useRef(false);

  useLayoutEffect(() => {
    if (itemRef.current) enterStaggered(itemRef.current, Math.min(row.index * 12, 240));
  }, []);

  useEffect(() => {
    if (!chipMounted.current) {
      chipMounted.current = true;
      return;
    }
    if (chipRef.current) stamp(chipRef.current);
  }, [tone]);

  const reason = row.resolved?.reason ?? '';
  useEffect(() => {
    if (!resolvedMounted.current) {
      resolvedMounted.current = true;
      return;
    }
    if (reasonRef.current && reason) fadeIn(reasonRef.current);
  }, [reason]);

  return (
    <li
      ref={itemRef}
      className="row"
      id={domId}
      data-row-key={row.key}
      data-deciding={deciding ? 'true' : 'false'}
      // A decided row opens its evidence; a waiting row has none yet.
      {...(row.resolved !== null
        ? evidenceAttributes({kind: 'row', regionId, place: row.place}, (row.cells[0] || row.key) + ', ' + (row.resolved.disposition !== undefined ? dispositionLabel(row.resolved.disposition) : 'decided'), by)
        : {})}
    >
      <span className="name">{row.cells[0] ?? row.key}</span>
      <span className="chip-slot">
        <span ref={chipRef} className="chip" data-tone={tone} data-disposition={row.resolved?.disposition}>
          {row.resolved?.disposition !== undefined ? dispositionLabel(row.resolved.disposition) : 'Waiting'}
        </span>
      </span>
      <span ref={reasonRef} className="reason">{reason}</span>
    </li>
  );
}
