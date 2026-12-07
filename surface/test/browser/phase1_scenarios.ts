// Exports the Phase 1 tenant's scenarios, with the acceptance harness's own operator
// answers, so the browser acceptance types each request, attaches its material and
// answers through the canvas with the values the harness expects. Run before
// phase1_check.py: node surface/test/browser/phase1_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {OPERATOR} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
// Exactly the eight Phase 1 jobs; the four change scenarios are the Phase 2 browser check's.
const PHASE1_JOBS = ['T02', 'T08', 'M01', 'E03', 'T01', 'A04', 'M04', 'M08'];
const scenarios = tenant.scenarios.filter((scenario) => PHASE1_JOBS.includes(scenario.jobId)).map((scenario) => ({
  jobId: scenario.jobId,
  request: scenario.request,
  material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
  operator: OPERATOR[scenario.jobId],
}));
writeFileSync(new URL('./phase1-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' scenarios (with operator answers) to test/browser/phase1-scenarios.json');
