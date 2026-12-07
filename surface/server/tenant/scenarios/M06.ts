// M06 · Keep a handoff rule usable (Mateo, define -> communicate).
//
// The trigger: the same exception happens twice. The work: write the short rule, two worked
// examples and the name of the exception owner, and try it on a case where the usual handoff is
// unclear. The done-when: a rep handles a fresh case correctly without first asking Mateo.
//
// s1 defines the short rule and its two worked examples from the records: the signed handoff rule
// names the exception owner in its own words, and every case classifies as the definition states.
//
// s2 carries the worked examples into the post and checks a rep on a fresh case the examples do not
// show — the case where the usual handoff is unclear, which the rule sends to the exception owner.
// Every claim carries a receipt. Nothing is sent.
//
// The awkward records the job's own words imply:
// - the case where the usual handoff is unclear: a plant whose parent does not use the product, so
//   the handoff the rule is written for does not apply and the exception owner decides;
// - the standalone account that looks like a plant book and is not, so the rule keeps it with the
//   exception owner rather than handing it over;
// - the fresh case a rep handles at the check, whose status differs from every worked example, so
//   it is unseen rather than one of them.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'M06' as const;

export const request = [
  'The same handoff exception has happened twice this quarter. Write the short rule with two worked',
  'examples and the name of the exception owner, then try it on a case where the usual handoff is',
  'unclear, so a rep can handle the next one without coming to me first.',
].join(' ');

export const M06_FIELDS = [
  {field: 'accountLevel', label: 'Whether the account is a parent or a plant', type: 'text' as const},
  {field: 'parentLive', label: 'Whether the parent already holds an active contract', type: 'flag' as const},
  {field: 'status', label: 'Account status', type: 'text' as const},
];
const eq = (field: string, value: string | number | boolean) => ({field, op: 'eq' as const, value});
export const M06_CLASSES = [
  {
    classId: 'handoff',
    label: 'Hand it to the partner team: the renewal is on a plant whose parent already holds an active contract.',
    when: {all: [eq('accountLevel', 'plant'), eq('parentLive', true)]},
  },
  {
    classId: 'exception',
    label: 'Send it to the exception owner, Amara Osei, who decides the handoff.',
  },
];

export function place(builder: TenantBuilder): ScenarioPlacement {
  // Amara Osei is the exception owner the rule names; Mateo owns the playbook and asks the
  // question, and needs no user record of his own for it.
  const {amara} = builder.cast();
  const mateo = amara;

  // The rule as signed. Its words name the exception owner, which is what the job is for.
  const rule = builder.signedDefinition({
    id: 'def-m06-handoff',
    kind: 'playbook-policy',
    subject: 'the renewal handoff rule',
    words: 'A renewal on a plant whose parent already holds an active contract is handed to the partner team. Every '
      + 'other renewal is an exception: Amara Osei owns the exceptions and decides the handoff.',
    fields: [...M06_FIELDS],
    classes: [...M06_CLASSES],
    ownerUserId: mateo.id,
    signedByUserId: mateo.id,
    effectiveFrom: '2026-09-01',
    effectiveTo: null,
    signedAt: iso(at(-45, 9)),
  });

  // The parent whose plants are handed over: a live customer with an active contract.
  const parent = builder.account({name: 'Halvern Group', domain: 'halvern.example', parentId: null, status: 'customer', implementation: 'live', ownerUserId: mateo.id, region: 'emea', billingLocation: {city: 'Bristol', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-800, 9)), createdSource: 'salesforce', doNotContact: false});
  builder.contract({accountId: parent.id, startsAt: '2026-01-01', endsAt: '2027-01-01', seats: 60, status: 'active', signedAt: iso(at(-650, 9))});

  // The two worked examples, one per class: a plant of a live customer, and a company of its own.
  const plant = builder.account({name: 'Halvern Group — Swindon', domain: 'halvern-swindon.example', parentId: parent.id, status: 'prospect', implementation: 'not-started', ownerUserId: mateo.id, region: 'emea', billingLocation: {city: 'Swindon', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-200, 9)), createdSource: 'salesforce', doNotContact: false});
  const ownBook = builder.account({name: 'Trentham Cold Storage', domain: 'trentham.example', parentId: null, status: 'customer', implementation: 'live', ownerUserId: mateo.id, region: 'emea', billingLocation: {city: 'Stoke', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-260, 9)), createdSource: 'salesforce', doNotContact: false});

  // The rep who handles the fresh case, and the case itself: a plant of a parent whose contract has
  // ended, so the usual handoff does not apply and the exception owner decides. The parent still
  // reads like the one the rule is written for, which is what makes the case unclear.
  const dormant = builder.account({name: 'Wolverhampton Cold Stores', domain: 'wolverhampton.example', parentId: null, status: 'customer', implementation: 'live', ownerUserId: mateo.id, region: 'emea', billingLocation: {city: 'Wolverhampton', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-760, 9)), createdSource: 'salesforce', doNotContact: false});
  builder.contract({accountId: dormant.id, startsAt: '2024-01-01', endsAt: '2026-01-01', seats: 20, status: 'ended', signedAt: iso(at(-900, 9))});
  const rep = builder.user({name: 'Ivo Sandberg', email: 'ivo.sandberg@example.test', role: 'sdr', region: 'emea', queue: 'partner', managerUserId: amara.id, active: true, departedAt: null});
  const unclear = builder.account({name: 'Pelsall Fabrication', domain: 'pelsall.example', parentId: dormant.id, status: 'prospect', implementation: 'on-hold', ownerUserId: mateo.id, region: 'emea', billingLocation: {city: 'Walsall', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-80, 9)), createdSource: 'salesforce', doNotContact: false});
  builder.queueItem({userId: rep.id, caseId: unclear.id, addedAt: iso(at(-1, 9))});

  const material = [
    {
      id: 'M06-material-rule',
      title: 'the-renewal-handoff-rule.md',
      kind: 'file' as const,
      text: 'The renewal handoff rule (the renewal handoff rule), as signed. Worked examples: ' + plant.id + ' and '
        + ownBook.id + '. Ivo Sandberg has the next renewal in his own queue, where the usual handoff is unclear.',
    },
    {
      id: 'M06-material-note',
      title: 'What the reps asked for',
      kind: 'message' as const,
      text: 'Give the rule to SDRs, field reps or the partner team. Seek the policy owner\'s ruling when meaning changes. '
        + 'The rule names who owns the exceptions, so a rep does not have to ask Mateo first.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'define',
          // Every case classifies as the definition states: the plant of the live customer is
          // handed over, and the company of its own goes to the exception owner.
          cases: [
            {caseId: plant.id, classId: 'handoff'},
            {caseId: ownBook.id, classId: 'exception'},
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'communicate',
          // The case a rep handles is unseen: it is a plant whose parent holds no active contract,
          // so the usual handoff does not apply and the rule sends it to the exception owner.
          teaching: [{caseId: unclear.id, classId: 'exception'}],
          factIds: ['rule', plant.id, ownBook.id],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'examples', from: 's1', itemIds: [plant.id, ownBook.id]},
    ],
  };

  return {jobId, persona: 'Mateo', request, material, groundTruth: truth};
}