// Exports the Phase 2 change scenarios, with the acceptance harness's own operator answers and
// the gate decision the browser check plays: each gate is approved (the canvas checks the
// preview is the truth first) and each job is run again and declined.
// Run before the Phase 2 browser check: node surface/test/browser/phase2_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {CHANGE_JOBS, OPERATOR} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (CHANGE_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
    gate: 'approved',
  }));
writeFileSync(new URL('./phase2-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' change scenarios (with operator answers and the gate decision) to test/browser/phase2-scenarios.json');
