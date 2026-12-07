// Exports the P4 wave-2 W3 scenarios, with the acceptance harness's own operator answers, for the
// browser check that runs all the library jobs later. These jobs ask only for attestations and
// fields, and gate nothing.
// Run before the browser check: node surface/test/browser/library_w3_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {OPERATOR, W3_JOBS} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (W3_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
  }));
writeFileSync(new URL('./library-w3-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' P4 wave-2 W3 scenarios (with operator answers) to test/browser/library-w3-scenarios.json');
