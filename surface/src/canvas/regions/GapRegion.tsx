// The gap region: the gap at every period — the scenario less the baseline, signed and
// coloured for lost versus regained — with the quarter totals where the series lays them
// out. After a recalculation the changed values roll (ADR 0008) and the periods that moved
// are marked. The canvas shows the values the stream holds; it computes nothing.
import {movedSteps, scenarioOfStage, scenarioValues, type JobState, type RegionState} from '../../stream/store.ts';
import {formatNumber, formatSigned} from '../labels.ts';
import {RegionShell} from './RegionShell.tsx';
import {RollingValue} from './Construction.tsx';

export function GapRegion({state, region}: {state: JobState; region: RegionState}) {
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
  const moved = movedSteps(scenario);
  return (
    <RegionShell region={region}>
      {moved.size > 0 ? (
        <p className="gap-moved-note" data-moved-count={moved.size}>
          A change recalculated the scenario; the periods that moved are marked.
        </p>
      ) : null}
      {scenario.series.map((series) => (
        <GapTable key={series.seriesId} series={series} byId={byId} moved={moved} />
      ))}
    </RegionShell>
  );
}

function GapTable({series, byId, moved}: {
  series: {seriesId: string; label: string; unit?: string; points: ReadonlyArray<{period: string; stepId: string}>};
  byId: Map<string, {baseline: number; scenario: number; gap: number}>;
  moved: Set<string>;
}) {
  const points = series.points
    .map((point) => ({period: point.period, values: byId.get(point.stepId)}))
    .filter((point): point is {period: string; values: {baseline: number; scenario: number; gap: number}} => point.values !== undefined);
  if (!points.length) return null;
  const lost = points.filter((point) => point.values.gap < 0).length;
  const regained = points.filter((point) => point.values.gap > 0).length;
  return (
    <section className="gap-block" data-gap-series={series.seriesId} data-lost={lost} data-regained={regained}>
      <p className="series-title">
        {series.label}
        {series.unit ? <span className="series-unit"> · {series.unit}</span> : null}
      </p>
      <div className="tablewrap">
        <table className="table gap-table">
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">Gap</th>
              <th scope="col">Direction</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => {
              const direction = point.values.gap < 0 ? 'lost' : point.values.gap > 0 ? 'regained' : 'unchanged';
              const didMove = moved.has(series.points.find((candidate) => candidate.period === point.period)?.stepId ?? '');
              return (
                <tr key={point.period} data-period={point.period} data-direction={direction} data-moved={didMove ? 'true' : 'false'}>
                  <td>{point.period}{didMove ? <span className="moved-chip">Moved</span> : null}</td>
                  <td className="num gap-value" data-gap={point.values.gap} data-direction={direction}>
                    <RollingValue text={formatSigned(point.values.gap)} />
                  </td>
                  <td className={'gap-direction'} data-direction={direction}>
                    {direction === 'lost' ? formatNumber(-point.values.gap) + ' lost'
                      : direction === 'regained' ? formatNumber(point.values.gap) + ' regained'
                      : 'unchanged'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
