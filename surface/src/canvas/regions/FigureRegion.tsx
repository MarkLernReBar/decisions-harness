// The figure region: a number a person can follow down its construction, step by step, to
// the records each input cites (ADR 0012). A figure that re-settles rolls to its new value.
import {figuresOfRegion, type FigureState, type JobState, type RegionState} from '../../stream/store.ts';
import {formatNumber} from '../labels.ts';
import {RegionShell} from './RegionShell.tsx';
import {ConstructionDisclosure, RollingValue} from './Construction.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';

export function FigureRegion({state, region}: {state: JobState; region: RegionState}) {
  const figures = figuresOfRegion(state, region.spec.regionId);
  return (
    <RegionShell region={region}>
      {figures.length === 0 ? <p className="region-notice">No figure settled here yet.</p> : null}
      <div className="figures">
        {figures.map((figure) => <FigureCard key={figure.key} figure={figure} />)}
      </div>
    </RegionShell>
  );
}

export function FigureCard({figure}: {figure: FigureState}) {
  return (
    <section
      className="figure"
      data-figure={figure.key}
      {...evidenceAttributes({kind: 'figure', key: figure.key}, figure.label + ': ' + formatNumber(figure.value) + (figure.unit ? ' ' + figure.unit : ''), figure.by)}
    >
      <div className="figure-head">
        <span className="figure-label">{figure.label}</span>
        <span className="figure-asof">{figure.asOf ? 'as of ' + figure.asOf : null}</span>
      </div>
      <p className="figure-value">
        <RollingValue className="figure-amount" text={formatNumber(figure.value)} />
        {figure.unit ? <span className="figure-unit"> {figure.unit}</span> : null}
      </p>
      {figure.previousValue !== null ? (
        <p className="figure-rolled">
          Was {formatNumber(figure.previousValue)}. The figure rolled to its new value.
        </p>
      ) : null}
      <ConstructionDisclosure steps={figure.construction} defaultOpen={false} />
    </section>
  );
}
