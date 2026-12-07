// Exports the P4-D batch D4 define, monitor and communicate scenarios, with the acceptance
// harness's own operator answers, for the browser check that runs all 77 jobs later. Each job's
// operator answers only the requests it expects: A06's and N15's attestations, N08's and T11's
// classify requests, and M13/A13/M07 fill every field from the records.
// Run before the browser check: node surface/test/browser/library_d4_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {D4_JOBS, OPERATOR} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (D4_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
    change: null,
    shape: scenario.groundTruth.shape,
  }));
writeFileSync(new URL('./library-d4-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' define, monitor and communicate scenarios (with operator answers) to test/browser/library-d4-scenarios.json');
