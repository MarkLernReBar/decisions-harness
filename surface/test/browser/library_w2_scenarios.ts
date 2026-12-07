// Exports the wave 2, W2 scenarios, with the acceptance harness's own operator answers, for the
// browser check that runs all 77 jobs later. No job of this batch gates, so each scenario carries
// only the answers the operator gives: the attestations a person makes and the one input they
// change on a plan.
// Run before the browser check: node surface/test/browser/library_w2_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {W2_JOBS, OPERATOR} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (W2_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
  }));
writeFileSync(new URL('./library-w2-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' wave 2 W2 scenarios (with operator answers) to test/browser/library-w2-scenarios.json');
