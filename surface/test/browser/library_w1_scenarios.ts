// Exports the wave-2 W1 scenarios, with the acceptance harness's own operator answers and the gate
// decision the browser check plays: each gate is approved (the canvas checks the preview is the truth
// first) and each job is run again and declined.
// Run before the browser check: node surface/test/browser/library_w1_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {OPERATOR, W1_JOBS} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (W1_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
    gate: 'approved',
  }));
writeFileSync(new URL('./library-w1-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' wave-2 W1 carry scenarios (with operator answers and the gate decision) to test/browser/library-w1-scenarios.json');
