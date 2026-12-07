// The readback region: what the destination read, in the stage that reads back (A15's
// third stage reads back the corrected site and queue; T06's readback shares the gate's
// stage and shows in the write-set region).
import {useLayoutEffect, useRef} from 'react';
import {enter} from '../motion.ts';
import type {RegionState, StageState} from '../../stream/store.ts';
import {RegionShell} from './RegionShell.tsx';
import {ReadbackOnly} from './WriteSetRegion.tsx';

export function ReadbackRegion({region, gate}: {region: RegionState; gate: RegionState['gate']}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current);
  }, []);
  return (
    <RegionShell region={region}>
      {region.readback ? (
        <ReadbackOnly region={region} gate={gate} />
      ) : (
        <p className="status">Reading the writes back at the destination…</p>
      )}
    </RegionShell>
  );
}
