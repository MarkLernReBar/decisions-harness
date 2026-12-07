// The consumers (define) and next-batch (monitor) regions carry status and payloads today: the
// stage's status text, the region's progress, and any rows resolved into it. A row with a
// disposition shows it as a chip; a plain payload row (a consumer, nothing to decide) shows its
// cells. They use the shared renderers — the region shell, the status line and the ledger row
// view — so they read like the rest of the canvas without inventing an operation the stream does
// not carry.
import {ledgerRows, outcomeTone, type RegionState, type StageState} from '../../stream/store.ts';
import {dispositionLabel} from './LedgerRegion.tsx';
import {RegionShell} from './RegionShell.tsx';
import {RollingNumber} from './RollingNumber.tsx';

export function StatusRegion({region, stageState}: {region: RegionState; stageState: StageState | undefined}) {
  const rows = ledgerRows(region);
  const status = stageState?.statusText ?? null;
  return (
    <RegionShell region={region}>
      {status || region.total !== null ? (
        <p className="status">
          {status ?? 'Working'}
          {region.total !== null ? <> · <RollingNumber value={region.done} /> of {region.total}{region.unit ? ' ' + region.unit : ''}</> : null}
        </p>
      ) : null}
      <ol className="rows">
        {rows.map((row) => {
          const disposition = row.resolved?.disposition;
          return (
            <li key={row.place} className="row" data-row-key={row.key} data-disposition={disposition ?? ''}>
              <span className="name">{row.cells[0] ?? row.key}</span>
              <span className="chip-slot">
                {disposition === undefined
                  ? null
                  : <span className="chip" data-tone={outcomeTone(region, disposition)} data-disposition={disposition}>{dispositionLabel(disposition)}</span>}
              </span>
              <span className="reason">{row.cells.slice(1).join(' · ')}</span>
            </li>
          );
        })}
      </ol>
      {rows.length === 0 ? (
        <p className="region-notice">
          This region holds no payloads in this stream yet. It opens with its title and fills as the
          stream resolves rows into it.
        </p>
      ) : null}
    </RegionShell>
  );
}
