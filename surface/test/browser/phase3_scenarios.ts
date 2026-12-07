// Exports the Phase 3 measure and plan scenarios, with the acceptance harness's own operator
// answers and the input change the browser check plays. Each job's operator answers the requests
// it expects, and a plan job changes the input its truth names.
// Run before the Phase 3 browser check: node surface/test/browser/phase3_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {OPERATOR, PHASE3_JOBS} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (PHASE3_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => {
    const truth = scenario.groundTruth;
    const plan = truth.shape === 'plan' ? truth : truth.shape === 'measure-plan' ? truth.plan : null;
    return {
      jobId: scenario.jobId,
      request: scenario.request,
      material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
      operator: OPERATOR[scenario.jobId],
      change: plan?.change ?? null,
      shape: truth.shape,
    };
  });
writeFileSync(new URL('./phase3-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' measure and plan scenarios (with operator answers and the input change) to test/browser/phase3-scenarios.json');
