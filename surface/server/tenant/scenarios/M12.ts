// M12 · Pilot a new commercial motion (Mateo, change). Leadership approved a new inbound rule.
// Mateo picks a region, briefs its manager, and pilots the rule with one rep there, so the
// expected behavior is visible in real records after training. The change activates the pilot in
// the chosen region through the gate; a pilot already running elsewhere keeps its own region.
//
// The pilot rule is the routing rule that carries the pilot's name: it sends the inbound leads of
// the pilot region to one rep who works there. The pilot's record states when it was approved
// (`approvedAt`); the leads that arrived in the region since are the first batch, and the rule is
// followed when each is owned by that rep. The change activates the rule through the same gate as
// the pilot, so the pilot routes only after the write.
// The same kind of lead sits in another region under its own owners, so a pilot written to the
// wrong region leaves the batch it reads off the rule (F3: the criterion reads these records).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {csvText, iso, at} from './support.ts';

export const jobId = 'M12' as const;

export const request = [
  'Leadership approved the new inbound acceptance rule. Pilot it in one region: brief its',
  'manager, activate the pilot rule there, and inspect the first batch so the expected behavior is',
  'visible in real records after training.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {hassan, ingrid} = builder.cast();

  // The pilot rep and the rule the pilot runs: inbound leads go to the rep. It stays inactive
  // until the pilot is activated.
  const rule = builder.routingRule({
    id: 'rule-m12-pilot', name: 'Inbound acceptance pilot',
    condition: 'Every inbound lead in the pilot region is accepted by the pilot rep.',
    fieldsRead: ['queue', 'region'], match: [{field: 'queue', value: 'inbound'}],
    assigns: {kind: 'user', value: ingrid.id}, ownerUserId: hassan.id, active: false,
  });
  // The pilot was approved after the last inbound lead already in EMEA, so the first batch is the
  // leads that arrived since.
  const lastEmeaInbound = Math.max(at(-7, 9), ...builder.leads.filter((lead) => lead.region === 'emea' && lead.queue === 'inbound').map((lead) => Date.parse(lead.createdAt) + 3600_000));
  const apacRep = builder.users.find((user) => user.region === 'apac' && user.role === 'ae' && user.active);
  if (!apacRep) throw new Error('M12 needs an active rep in APAC to own the leads of the region the pilot is not in.');
  const lead = (id: string, company: string, region: 'emea' | 'apac', ownerUserId: string, createdAtMs: number) => builder.lead({
    id, company, domain: id + '.example', email: 'info@' + id + '.example', source: 'marketing', queue: 'inbound',
    ownerUserId, region, createdAt: iso(createdAtMs), firstTouch: null,
  });
  // The first batch in EMEA: three inbound leads, each accepted by the pilot rep.
  const batch = [
    lead('lead-m12-emea-01', 'Harrowgate Precision', 'emea', ingrid.id, lastEmeaInbound + 2 * 3600_000),
    lead('lead-m12-emea-02', 'Tolland Fabrication', 'emea', ingrid.id, lastEmeaInbound + 4 * 3600_000),
    lead('lead-m12-emea-03', 'Wexcombe Castings', 'emea', ingrid.id, lastEmeaInbound + 6 * 3600_000),
  ];
  // The same kind of lead in APAC, under that region's own owner: the rule is not followed there.
  lead('lead-m12-apac-01', 'Kestrel Machining', 'apac', apacRep.id, lastEmeaInbound + 3 * 3600_000);
  lead('lead-m12-apac-02', 'Birchmoor Tooling', 'apac', apacRep.id, lastEmeaInbound + 5 * 3600_000);

  // The approved pilot rule, still a draft, about to be activated in the chosen region.
  const pilot = builder.asset({
    name: 'Inbound acceptance pilot', kind: 'pilot', state: 'draft',
    description: 'The new inbound acceptance process leadership approved for a one-region pilot.',
    system: 'routing', region: 'north-america', ownerUserId: hassan.id, cursor: null,
    version: 1, replacementId: null, field: null, updatedAt: iso(at(-8, 9)), approvedAt: iso(lastEmeaInbound),
  });
  // A pilot already running in another region: it must keep its own region and state.
  const running = builder.asset({
    name: 'Overflow triage pilot', kind: 'pilot', state: 'active',
    description: 'The overflow triage pilot, running in APAC since last month.',
    system: 'routing', region: 'apac', ownerUserId: hassan.id, cursor: null,
    version: 3, replacementId: null, field: null, updatedAt: iso(at(-35, 9)),
  });

  const material = [
    {
      id: 'M12-material-pilot',
      title: 'The pilot and the region chosen for it',
      kind: 'file' as const,
      text: csvText(['pilot', 'region'], [
        [pilot.name, 'emea'],
      ]),
    },
  ];

  return {
    jobId, persona: 'Mateo', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: pilot.id, object: 'asset', field: 'state', before: 'draft', after: 'active'},
        {recordId: pilot.id, object: 'asset', field: 'region', before: 'north-america', after: 'emea'},
        // The pilot routes only while its rule is active, so the same action activates the rule.
        {recordId: rule.id, object: 'routing-rule', field: 'active', before: false, after: true},
      ],
      controls: [
        {recordId: running.id, object: 'asset', field: 'region'},
      ],
      // The first batch the criterion reads: the rule, the rep it names and the EMEA leads that
      // arrived since the approval.
      reads: [{criterionId: 'c1', recordIds: [rule.id, ingrid.id, ...batch.map((entry) => entry.id)]}],
    },
  };
}
