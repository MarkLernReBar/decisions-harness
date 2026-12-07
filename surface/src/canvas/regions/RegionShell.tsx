// Shared region shell: the card, its title and the by-line naming who made what it shows (each
// item's own producer, not the last operation's). A region opens at its final size, so nothing
// below it moves as it fills. A title that only repeats its stage's heading is kept for the
// region's name but not drawn twice.
import {useContext, useLayoutEffect, useRef, type ReactNode} from 'react';
import {regionMakers, type RegionState} from '../../stream/store.ts';
import {producerLabel} from '../labels.ts';
import {enter} from '../motion.ts';
import {StageTitle} from '../stageTitle.ts';
import {JobView} from '../jobView.ts';

const same = (a: string, b: string | null): boolean => b !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

export function RegionShell({region, children}: {region: RegionState; children: ReactNode}) {
  const ref = useRef<HTMLElement>(null);
  const stageTitle = useContext(StageTitle);
  const repeat = same(region.spec.title, stageTitle);
  // Under its stage's heading (h3) a region's title is one level lower.
  const Title = stageTitle === null ? 'h3' : 'h4';
  const state = useContext(JobView);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current);
  }, []);
  if (state === null) throw new Error('a region is drawn outside the job view (JobView)');
  return (
    <section
      ref={ref}
      className="card region"
      id={`region-${region.spec.regionId}`}
      data-region={region.spec.regionId}
      data-region-kind={region.spec.kind}
    >
      <div className="region-head" data-repeat={repeat ? 'true' : undefined}>
        <Title className={repeat ? 'region-title sr' : 'region-title'}>{region.spec.title}</Title>
        <span className="by">{regionMakers(state, region).map(producerLabel).join(' + ')}</span>
      </div>
      {children}
    </section>
  );
}
