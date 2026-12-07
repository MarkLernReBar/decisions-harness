// Exports the P4-D batch D3 investigate and screen scenarios, with the acceptance harness's own
// operator answers, for the browser check that runs all 77 jobs later. Each job's operator
// answers only the requests it expects; these jobs' fields come from the records.
// Run before the browser check: node surface/test/browser/library_d3_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {D3_JOBS, OPERATOR} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (D3_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
    change: null,
    shape: scenario.groundTruth.shape,
  }));
writeFileSync(new URL('./library-d3-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' investigate and screen scenarios (with operator answers) to test/browser/library-d3-scenarios.json');
