// Every Phase 1 scenario, in the order buildTenant places them. The order is fixed so the
// generated tenant is byte-identical for a seed.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import * as T02 from './T02.ts';
import * as T08 from './T08.ts';
import * as M01 from './M01.ts';
import * as E03 from './E03.ts';
import * as T01 from './T01.ts';
import * as A04 from './A04.ts';
import * as M04 from './M04.ts';
import * as M08 from './M08.ts';
import * as T05 from './T05.ts';
import * as A05 from './A05.ts';
import * as A15 from './A15.ts';
import * as A11 from './A11.ts';
import * as T09 from './T09.ts';
import * as N02 from './N02.ts';
import * as N05 from './N05.ts';
import * as E08 from './E08.ts';
import * as N04 from './N04.ts';
import * as N10 from './N10.ts';
import * as M14 from './M14.ts';
import * as N13 from './N13.ts';
import * as A08 from './A08.ts';
import * as A01 from './A01.ts';
import * as T03 from './T03.ts';
import * as N03 from './N03.ts';
import * as E06 from './E06.ts';
import * as T17 from './T17.ts';
import * as N09 from './N09.ts';
import * as M03 from './M03.ts';
import * as T15 from './T15.ts';
import * as E11 from './E11.ts';
import * as M05 from './M05.ts';
import * as M11 from './M11.ts';
import * as T07 from './T07.ts';
// Batch D2's measure and plan scenarios, appended after the four built phases so the earlier
// tenant is unchanged.
import * as A12 from './A12.ts';
import * as N11 from './N11.ts';
import * as T12 from './T12.ts';
import * as E13 from './E13.ts';
import * as T04 from './T04.ts';
import * as T13 from './T13.ts';
import * as N12 from './N12.ts';
// P4-D batch D4's define, monitor and communicate scenarios, appended after D2's.
import * as M13 from './M13.ts';
import * as A13 from './A13.ts';
import * as A06 from './A06.ts';
import * as M07 from './M07.ts';
import * as N08 from './N08.ts';
import * as T11 from './T11.ts';
import * as N15 from './N15.ts';
// P4-D batch D1's change scenarios, appended after D4's.
import * as A09 from './A09.ts';
import * as T10 from './T10.ts';
import * as A10 from './A10.ts';
import * as E12 from './E12.ts';
import * as E07 from './E07.ts';
import * as A14 from './A14.ts';
import * as M12 from './M12.ts';
// Wave 2, W0: the pilot for ADR 0015, a job of three shapes joined by what a later stage carries.
import * as T06 from './T06.ts';
// Wave 2, W3: the investigate-and-screen and screen-and-define jobs, joined by a carried part.
import * as E04 from './E04.ts';
import * as E15 from './E15.ts';
import * as N01 from './N01.ts';
import * as M02 from './M02.ts';
import * as N06 from './N06.ts';
// Wave 2, W1: the carry jobs. T14 first, appended after T06 so no earlier tenant moves.
import * as T14 from './T14.ts';
import * as M10 from './M10.ts';
import * as A03 from './A03.ts';
import * as A02 from './A02.ts';
import * as M09 from './M09.ts';
import * as T16 from './T16.ts';
import * as E10 from './E10.ts';
// Wave 2, W2: six library jobs whose stages carry what an earlier stage settled.
import * as E01 from './E01.ts';
import * as E14 from './E14.ts';
import * as E09 from './E09.ts';
import * as E02 from './E02.ts';
import * as E16 from './E16.ts';
import * as N14 from './N14.ts';
// Wave 2, W4: the four jobs whose stages end in a monitor or a communicate.
import * as N07 from './N07.ts';
import * as A07 from './A07.ts';
import * as E05 from './E05.ts';
import * as M06 from './M06.ts';

export type ScenarioModule = {
  jobId: string;
  request: string;
  // Places the scenario's records into the tenant and returns {jobId, request, material, groundTruth}.
  place: (builder: TenantBuilder) => ScenarioPlacement;
};

// The eight Phase 1 scenarios, then the four Phase 2 change jobs, then the seven Phase 3 measure
// and plan jobs, then the Phase 4 define, monitor and communicate jobs, then the P4-D batches;
// the order is fixed so the generated tenant is byte-identical for a seed. Each batch is appended
// after the jobs before it, so no earlier scenario's records, truth or pin move.
export const SCENARIOS: readonly ScenarioModule[] = [T02, T08, M01, E03, T01, A04, M04, M08, T05, A05, A15, A11, T09, N02, N05, E08, N04, N10, M14, N13, A08, A01, T03, N03, E06, T17, N09, M03, T15, E11, M05, M11, T07, A12, N11, T12, E13, T04, T13, N12, M13, A13, A06, M07, N08, T11, N15, A09, T10, A10, E12, E07, A14, M12, T06, E04, E15, N01, M02, N06, T14, M10, A03, A02, M09, T16, E10, E01, E14, E09, E02, E16, N14, N07, A07, E05, M06];
