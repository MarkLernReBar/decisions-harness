// The check region (ADR 0013): what a monitor check watches, its typed measures, the condition it
// fires on, how many observations in a row it waits for, the series it reads and the records the
// rule comes from. A check set again shows both versions. The canvas draws the condition; it
// never decides a firing.
import type {JobState, RegionState} from '../../stream/store.ts';
import {checkForRegion, checkVersionViews} from '../../stream/store.ts';
import type {ObservationSeriesValue} from '../../stream/store.ts';
import {RegionShell} from './RegionShell.tsx';
import {ConditionLine, ReceiptList} from './Phase4Bits.tsx';

export const seriesWords = (series: ObservationSeriesValue): string =>
  series.kind === 'cases'
    ? 'cases, read one at a time'
    : `times ${series.every.count} ${series.every.unit}${series.every.count === 1 ? '' : 's'} apart`;

export function CheckRegion({region, job}: {region: RegionState; job: JobState}) {
  const views = checkForRegion(job, region.spec.regionId);
  return (
    <RegionShell region={region}>
      <div className="phase4-panes">
        {views.map((view) => (
          <article key={view.checkId} className="phase4-pane check" data-check={view.checkId} data-version={view.version}>
            <p className="phase4-subject">{view.subject}</p>
            <p className="phase4-version" data-version={view.version} data-version-count={view.versionCount}>
              Version {view.version} of {view.versionCount}{view.versionCount > 1 ? ' · set again' : ''}
            </p>
            <p className="phase4-k">Measures</p>
            <ul className="phase4-fields">
              {view.measures.map((measure) => (
                <li key={measure.field} className="phase4-field" data-field={measure.field}>
                  <span className="phase4-field-label">{measure.label}</span>
                  <span className="phase4-field-type">{measure.type}{measure.unit ? ' · ' + measure.unit : ''}</span>
                </li>
              ))}
            </ul>
            <p className="phase4-k">Fires on</p>
            <ConditionLine condition={view.fires} fields={view.measures} />
            <p className="check-persistence" data-persistence={view.persistence}>
              Held for {view.persistence} {view.persistence === 1 ? 'observation' : 'observations'} in a row before it fires
            </p>
            <p className="check-series" data-series={view.series.kind}>Reads {seriesWords(view.series)}</p>
            {view.versionCount > 1 ? (
              <div className="check-versions">
                <p className="phase4-k">Both versions</p>
                <ol className="check-version-list">
                  {checkVersionViews(job, view.checkId).map((version) => (
                    <li key={version.version} className="check-version" data-version={version.version}>
                      <p className="check-version-head">Version {version.version} · persistence {version.op.persistence} · {seriesWords(version.op.series)}</p>
                      <ConditionLine condition={version.op.fires} fields={version.op.measures} className="phase4-condition" />
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
            <p className="phase4-k">Where the rule comes from</p>
            <ReceiptList receipts={view.receipts} />
          </article>
        ))}
      </div>
    </RegionShell>
  );
}
