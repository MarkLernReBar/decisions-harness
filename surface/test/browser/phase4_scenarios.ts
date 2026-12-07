// Exports the eight Phase 4 define, monitor and communicate scenarios, with the acceptance
// harness's own operator answers. Each job's operator answers the requests it expects: N13's
// colleague classifies the unseen case, and the jobs that ask for an attestation get one.
// Run before the Phase 4 browser check: node surface/test/browser/phase4_scenarios.ts
import {writeFileSync} from 'node:fs';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {OPERATOR, PHASE4_JOBS} from '../acceptance/harness.ts';

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenarios = tenant.scenarios
  .filter((scenario) => (PHASE4_JOBS as readonly string[]).includes(scenario.jobId))
  .map((scenario) => ({
    jobId: scenario.jobId,
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    operator: OPERATOR[scenario.jobId],
    shape: scenario.groundTruth.shape,
  }));
writeFileSync(new URL('./phase4-scenarios.json', import.meta.url), JSON.stringify(scenarios, null, 2) + '\n');
console.log('wrote ' + scenarios.length + ' define, monitor and communicate scenarios (with operator answers) to test/browser/phase4-scenarios.json');
