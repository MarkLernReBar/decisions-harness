// The alert-history region (ADR 0013): a replay in series order, one row per observation, with
// its instant, its measures, what really happened then (a failure, an expected variation or
// normal, with the record that says so) and whether the check fires. Each failure is marked as
// one run. Each region shows its own stage's replay; where the job set the check again, the
// later region adds one comparison of the hours the two versions disagree on, so a person can
// read where one fires and the other stays quiet without scrolling sideways. A replay that
// arrives rolls in with the ADR 0008 motion.
import {useLayoutEffect, useRef} from 'react';
import type {AlertHistoryView, JobState, RegionState, ReplayState} from '../../stream/store.ts';
import {alertHistoryView, checkView, comparisonReplay, replaysInRegion} from '../../stream/store.ts';
import {firingWords} from '../labels.ts';
import {enterStaggered} from '../motion.ts';
import {RegionShell} from './RegionShell.tsx';
import type {Receipt} from '../../contracts/stream.ts';

export function AlertHistoryRegion({region, job}: {region: RegionState; job: JobState}) {
  // Every replay that arrived in this region is drawn, in stream order.
  const replays = replaysInRegion(job, region.spec.regionId);
  // What each page was sits under the replay of the check's current version in this region.
  const carrier = comparisonReplay(job, region.spec.regionId);
  return (
    <RegionShell region={region}>
      {replays.length
        ? replays.map((own, index) => {
          const view = alertHistoryView(job, region.spec.regionId, own);
          return view
            ? <AlertHistoryBody key={region.spec.regionId + ':' + index + ':' + own.op.observations.length} job={job} view={view} own={own} rows={own === carrier ? region.rows : []} />
            : null;
        })
        : <p className="region-notice">No replay of the check has arrived in this region yet.</p>}
    </RegionShell>
  );
}

function AlertHistoryBody({job, view, own, rows}: {job: JobState; view: AlertHistoryView; own: ReplayState; rows: RegionState['rows']}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enterStaggered(ref.current, 0);
  }, []);
  const check = checkView(job, view.checkId);
  const fields = check?.measures ?? [];
  const runByKey = new Map(view.observations.map((observation) => [observation.key, observation.run]));
  const sameCheck = job.replays.filter((entry) => entry.op.checkId === own.op.checkId);
  const latestVersion = Math.max(...sameCheck.map((entry) => entry.checkVersion));
  const earlier = own.checkVersion === latestVersion ? sameCheck.find((entry) => entry.checkVersion !== own.checkVersion) ?? null : null;
  return (
    <div ref={ref} className="phase4-panes alert-history" data-check={view.checkId} data-observations={own.op.observations.length} data-version={own.checkVersion}>
      <ol className="alert-firings">
        {view.firings.map((firing) => (
          <li key={firing.version} className="alert-firing" data-version={firing.version} data-fires-in-every-run={firing.firesInEveryRun === null ? 'unknown' : firing.firesInEveryRun ? 'true' : 'false'} data-replayed={firing.replayed ? 'true' : 'false'} data-fires-outside={firing.firesOutside.length}>
            {firingWords(firing)}
          </li>
        ))}
      </ol>
      <p className="alert-caption">Version {own.checkVersion} over {own.op.observations.length} observations</p>
      <OwnTable observations={own.op.observations} fields={fields} runByKey={runByKey} version={own.checkVersion} />
      {rows.length ? <ComparisonDispositions rows={rows} /> : null}
      {earlier ? (
        <ComparisonTable own={own} earlier={earlier} fields={fields} />
      ) : null}
    </div>
  );
}

function OwnTable({observations, fields, runByKey, version}: {
  observations: ReplayState['op']['observations'];
  fields: ReadonlyArray<{field: string; label: string}>;
  runByKey: Map<string, number | null>;
  version: number;
}) {
  return (
    <div className="alert-tablewrap">
      <table className="alert-table">
        <thead>
          <tr>
            <th>When</th>
            {fields.map((field) => <th key={field.field}>{field.label}</th>)}
            <th>Happened</th>
            <th>Fires</th>
          </tr>
        </thead>
        <tbody>
          {observations.map((observation, index) => {
            const run = runByKey.get(observation.key) ?? null;
            const previous = index > 0 ? runByKey.get(observations[index - 1]!.key) ?? null : null;
            const startsRun = run !== null && run !== previous;
            return (
              <OwnRow
                key={observation.key}
                observation={observation}
                fields={fields}
                version={version}
                startsRun={startsRun}
                run={run}
                index={index}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function OwnRow({observation, fields, version, startsRun, run, index}: {
  observation: ReplayState['op']['observations'][number];
  fields: ReadonlyArray<{field: string; label: string}>;
  version: number;
  startsRun: boolean;
  run: number | null;
  index: number;
}) {
  const ref = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enterStaggered(ref.current, Math.min(index * 6, 240));
  }, [index]);
  const columns = fields.length + 3;
  return (
    <>
      {startsRun ? (
        <tr className="alert-run-head" data-run={run}>
          <td colSpan={columns}>Failure run {run! + 1}</td>
        </tr>
      ) : null}
      <tr
        ref={ref}
        className="alert-row"
        data-observation={observation.key}
        data-truth={observation.truth}
        data-run={run ?? ''}
        data-version={version}
        data-fires={observation.fired ? 'fires' : 'quiet'}
      >
        <td className="alert-at" title={observation.at ?? observation.key}>{shortInstant(observation.at ?? observation.key)}</td>
        {fields.map((field) => <td key={field.field} className="alert-measure">{renderMeasure(observation.values[field.field])}</td>)}
        <td className="alert-truth" data-truth={observation.truth}>
          <span className="alert-truth-label">{observation.truth}</span>
          <TruthRecord receipts={observation.truthReceipts} />
        </td>
        <td className="alert-fired" data-fired={observation.fired ? 'true' : 'false'}>{observation.fired ? 'fires' : 'quiet'}</td>
      </tr>
    </>
  );
}

// The one place the two versions are compared: only the observations where they disagree, so
// the hours one fires and the other does not can be read directly, without a sideways scroll.
function ComparisonTable({own, earlier, fields}: {
  own: ReplayState;
  earlier: ReplayState;
  fields: ReadonlyArray<{field: string; label: string}>;
}) {
  const ownByKey = new Map(own.op.observations.map((observation) => [observation.key, observation]));
  const earlierByKey = new Map(earlier.op.observations.map((observation) => [observation.key, observation]));
  const differing = own.op.observations.filter((observation) => {
    const other = earlierByKey.get(observation.key);
    return other !== undefined && other.fired !== observation.fired;
  });
  return (
    <div className="alert-compare">
      <p className="phase4-k">Where the two versions differ ({differing.length} of {own.op.observations.length} observations)</p>
      {differing.length === 0
        ? <p className="alert-caption">The two versions fire on the same hours.</p>
        : (
          <div className="alert-tablewrap">
            <table className="alert-table alert-compare-table" data-compare={`${earlier.checkVersion}:${own.checkVersion}`}>
              <thead>
                <tr>
                  <th>When</th>
                  <th>v{earlier.checkVersion} fires</th>
                  <th>v{own.checkVersion} fires</th>
                  <th>Happened</th>
                </tr>
              </thead>
              <tbody>
                {differing.map((observation) => {
                  const other = earlierByKey.get(observation.key)!;
                  return (
                    <tr key={observation.key} className="alert-row" data-observation={observation.key} data-truth={observation.truth}
                      data-earlier={other.fired ? 'fires' : 'quiet'} data-latest={observation.fired ? 'fires' : 'quiet'}>
                      <td className="alert-at" title={observation.at ?? observation.key}>{shortInstant(observation.at ?? observation.key)}</td>
                      <td className="alert-fired" data-fired={other.fired ? 'true' : 'false'}>{other.fired ? 'fires' : 'quiet'}</td>
                      <td className="alert-fired" data-fired={observation.fired ? 'true' : 'false'}>{observation.fired ? 'fires' : 'quiet'}</td>
                      <td className="alert-truth" data-truth={observation.truth}>
                        <span className="alert-truth-label">{observation.truth}</span>
                        <TruthRecord receipts={observation.truthReceipts} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
    </div>
  );
}

// The comparison rows the runtime resolves for the current check: what each page the check fires
// really was — real, inside an incident and citing it; noise, citing the calendar entry or the
// opening hours that make it expected; or unexplained, a page inside the opening hours outside
// every incident that no record accounts for, and so citing nothing. The disposition is shown
// whether or not a record backs it.
function ComparisonDispositions({rows}: {rows: RegionState['rows']}) {
  return (
    <div className="alert-comparison">
      <p className="phase4-k">What each page was ({rows.length} pages)</p>
      <div className="alert-tablewrap">
        <table className="alert-table alert-dispositions-table">
          <thead>
            <tr>
              <th>When</th>
              <th>What it was</th>
              <th>Why</th>
              <th>Record</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={(row.index ?? 0) + ':' + (row.key ?? '')} className="alert-comparison-row" data-observation={row.key ?? ''} data-disposition={row.disposition ?? ''} data-records={(row.receipts ?? []).length}>
                <td className="alert-at" title={row.key ?? ''}>{shortInstant(row.key ?? '')}</td>
                <td className="alert-disposition" data-disposition={row.disposition ?? ''}>{dispositionWords(row.disposition)}</td>
                <td className="alert-why">{row.reason ?? ''}</td>
                <td className="alert-record">
                  {row.receipts?.length ? <TruthRecord receipts={row.receipts} /> : <span className="alert-no-record">no record</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const dispositionWords = (disposition: string | undefined): string => {
  if (!disposition) return 'not decided';
  const words = disposition.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// A record kept on one line: the source and record as the summary, the excerpt when opened. A
// long excerpt never inflates its row.
function TruthRecord({receipts}: {receipts: readonly Receipt[]}) {
  if (!receipts.length) return null;
  const first = receipts[0]!;
  return (
    <details className="truth-record" data-record={first.recordId ?? first.sourceId}>
      <summary>{first.sourceId}{first.recordId ? ' · ' + first.recordId : ''}</summary>
      <ul className="truth-record-body">
        {receipts.map((receipt, index) => (
          <li key={index}>
            <span className="truth-record-source">{receipt.sourceId}{receipt.recordId ? ' · ' + receipt.recordId : ''}{receipt.field ? ' · ' + receipt.field : ''}</span>
            {receipt.excerpt ? <span className="truth-record-excerpt">“{receipt.excerpt}”</span> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

const shortInstant = (at: string): string => {
  const match = /^\d{4}-(\d{2}-\d{2})T(\d{2}:\d{2})/.exec(at);
  return match ? match[1] + ' ' + match[2] : at;
};

const renderMeasure = (value: string | number | boolean | null | undefined): string => {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
};
