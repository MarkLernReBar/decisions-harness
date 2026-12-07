// Exports the wave 2, batch W4 scenarios, with the acceptance harness's own operator answers: N07
// and A07 ask the operator for nothing, E05 attests and its rep classifies the unseen case, and
// M06's rep handles the fresh case.
// Run before the browser check: node surface/test/browser/library_w4_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {OPERATOR, W4_JOBS} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (W4_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
    gate: 'none',
  }));
writeFileSync(new URL('./library-w4-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' wave 2 W4 scenarios (with the operator answers) to test/browser/library-w4-scenarios.json');
