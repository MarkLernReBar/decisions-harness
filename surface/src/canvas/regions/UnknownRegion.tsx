// A region kind this canvas has no component for stays visible and names itself; it
// never renders nothing.
import type {RegionState} from '../../stream/store.ts';
import {RegionShell} from './RegionShell.tsx';

export function UnknownRegion({region}: {region: RegionState}) {
  return (
    <RegionShell region={region}>
      <p className="region-notice">
        No component for region kind “{region.spec.kind}” yet. The region stays open with its title — it never renders
        nothing.
      </p>
    </RegionShell>
  );
}
