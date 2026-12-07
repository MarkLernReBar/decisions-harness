// The scenario-series region: the two cases by period for each series, drawn as two lines
// per series in a small chart the project's own SVG renders — no new dependency — with the
// same values in a table underneath for a screen reader (ADR 0012).
import {scenarioOfStage, scenarioValues, type JobState, type RegionState, type Series} from '../../stream/store.ts';
import {formatNumber} from '../labels.ts';
import {RegionShell} from './RegionShell.tsx';

export function ScenarioSeriesRegion({state, region}: {state: JobState; region: RegionState}) {
  const scenario = scenarioOfStage(state, region.stageId);
  if (!scenario) {
    return (
      <RegionShell region={region}>
        <p className="region-notice">No scenario was set in this stage yet.</p>
      </RegionShell>
    );
  }
  const values = scenarioValues(scenario);
  const byId = new Map(values.map((value) => [value.stepId, value] as const));
  return (
    <RegionShell region={region}>
      <div className="series-legend">
        <span className="series-key baseline"><span className="series-swatch baseline" /> {scenario.baselineLabel}</span>
        <span className="series-key scenario"><span className="series-swatch scenario" /> {scenario.scenarioLabel}</span>
      </div>
      {scenario.series.map((series) => (
        <SeriesBlock key={series.seriesId} series={series} byId={byId}
          baselineLabel={scenario.baselineLabel} scenarioLabel={scenario.scenarioLabel} />
      ))}
    </RegionShell>
  );
}

function SeriesBlock({series, byId, baselineLabel, scenarioLabel}: {
  series: Series;
  byId: Map<string, {baseline: number; scenario: number; gap: number}>;
  baselineLabel: string;
  scenarioLabel: string;
}) {
  const points = series.points
    .map((point) => ({period: point.period, values: byId.get(point.stepId)}))
    .filter((point): point is {period: string; values: {baseline: number; scenario: number; gap: number}} => point.values !== undefined);
  if (!points.length) return null;
  const width = 320;
  const height = 110;
  const pad = 8;
  const lowest = Math.min(...points.map((point) => Math.min(point.values.baseline, point.values.scenario)));
  const highest = Math.max(...points.map((point) => Math.max(point.values.baseline, point.values.scenario)));
  const span = highest - lowest || 1;
  const x = (at: number) => points.length === 1 ? width / 2 : pad + (at / (points.length - 1)) * (width - 2 * pad);
  const y = (value: number) => pad + (1 - (value - lowest) / span) * (height - 2 * pad);
  const line = (of: 'baseline' | 'scenario') =>
    points.map((point, at) => (at === 0 ? '' : ' ') + x(at) + ',' + y(point.values[of])).join('');
  return (
    <section className="series-block" data-series={series.seriesId}>
      <p className="series-title">
        {series.label}
        {series.unit ? <span className="series-unit"> · {series.unit}</span> : null}
      </p>
      <svg className="series-chart" viewBox={`0 0 ${width} ${height}`} role="img"
        aria-label={`${series.label}: ${baselineLabel} against ${scenarioLabel}, by period. The same values are in the table below.`}>
        <polyline className="series-line baseline" points={line('baseline')} />
        <polyline className="series-line scenario" points={line('scenario')} />
        {points.map((point, at) => (
          <g key={point.period}>
            <circle className="series-dot baseline" cx={x(at)} cy={y(point.values.baseline)} r="2.4" />
            <circle className="series-dot scenario" cx={x(at)} cy={y(point.values.scenario)} r="2.4" />
          </g>
        ))}
      </svg>
      <div className="tablewrap">
        <table className="table series-table">
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">{baselineLabel}</th>
              <th scope="col">{scenarioLabel}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.period}>
                <td>{point.period}</td>
                <td className="num">{formatNumber(point.values.baseline)}</td>
                <td className="num">{formatNumber(point.values.scenario)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
