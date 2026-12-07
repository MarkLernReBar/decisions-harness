// The table region: rows copied from a source, columns from the region's fields, each row
// carrying the sources it came from. The change jobs use it for dependencies: consumers,
// dependent users, second writers, affected IDs, records that would move.
import {useLayoutEffect, useRef} from 'react';
import {ledgerRows, type RegionState, type StageState} from '../../stream/store.ts';
import {enterStaggered} from '../motion.ts';
import {RegionShell} from './RegionShell.tsx';

export function TableRegion({region, stageState}: {region: RegionState; stageState: StageState | undefined}) {
  const status = stageState?.statusText ?? null;
  // The rows a table shows are the region's rows.resolved cells; ledgerRows orders them
  // by the index they were resolved at.
  const rows = ledgerRows(region);
  const fields = region.spec.kind === 'table' ? region.spec.fields : [];
  return (
    <RegionShell region={region}>
      {status ? <p className="status">{status} · {rows.length} of {region.total ?? rows.length} rows</p> : null}
      <div className="tablewrap">
        <table className="table" data-rows={rows.length}>
          <thead>
            <tr>{fields.map((field) => <th key={field}>{field}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <TableRow key={row.index} index={row.index} cells={row.cells} sources={row.resolved?.sources ?? []} fieldsCount={fields.length} />
            ))}
          </tbody>
        </table>
      </div>
    </RegionShell>
  );
}

function TableRow({index, cells, sources, fieldsCount}: {
  index: number;
  cells: string[];
  sources: string[];
  fieldsCount: number;
}) {
  const ref = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enterStaggered(ref.current, Math.min(index * 12, 240));
  }, []);
  return (
    <tr ref={ref} data-row-key={cells[0] ?? ''} data-index={index}>
      {Array.from({length: Math.max(fieldsCount, cells.length)}, (_, column) => (
        <td key={column}>{cells[column] ?? ''}</td>
      ))}
      {sources.length ? (
        <td className="table-sources">{sources.join(', ')}</td>
      ) : null}
    </tr>
  );
}
