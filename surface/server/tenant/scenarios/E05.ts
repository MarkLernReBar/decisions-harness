// E05 · Prove a buying signal works on the phone (Ellis, investigate -> communicate).
//
// The trigger: a new trigger looks promising in the data. The work: inspect the underlying event,
// filing, job posting or source page behind it, put a few examples in front of a rep and ask which
// account they would call first and why. The done-when: a rep can repeat the reason credibly and
// explain why the negative example should be passed over.
//
// s1 inspects the source records behind the new trigger. The top cause cites the source records
// that make the signal real, and the one that makes a negative example.
//
// s2 carries those source records as the facts of the examples it puts in front of a rep, states
// the rule for which account the signal is worth calling, and checks a rep on an unseen case they
// have to pass over. The evidence is prepared for the SDR, and the examples for a rep. Nothing is
// sent.
//
// The awkward records the job's own words imply:
// - the negative example: a source page that looks like the filing beside it and points at a
//   division whose parent already uses the product, so the account must be passed over;
// - a prospect whose name looks like the customer's and is a company of its own, which the rule
//   must still call first;
// - the unseen case the rep classifies: a plant of a live customer with a different status and
//   implementation from every example, so it is unseen rather than one of them.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'E05' as const;

export const request = [
  'The new trigger we wired up looks promising in the data, and I want to know whether it works on',
  'the phone before we test it. Inspect the underlying event, filing, job posting or source page',
  'behind it — the records are all on Marchfield Foods — then put a few examples in front of a rep',
  'and ask which account they would call first and why. One of them is a negative example: the rep',
  'has to be able to say why it should be passed over.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, marcus} = builder.cast();

  // The rule the growth team signs: when a source record is a signal worth a call. The negative
  // example is the case where the account already uses the product, directly or through its parent.
  const rule = builder.signedDefinition({
    id: 'def-e05-buying-signal',
    kind: 'playbook-policy',
    subject: 'the new buying signal',
    words: 'A filing, job posting or source page is a signal worth a call when it points at a company that is not '
      + 'yet a customer, has no live implementation, and whose parent does not already use the product. Pass over '
      + 'an account that already uses the product, directly or through its parent.',
    fields: [
      {field: 'status', label: 'Account status', type: 'text'},
      {field: 'implementation', label: 'Implementation state', type: 'text'},
      {field: 'accountLevel', label: 'Whether the account is a parent or a plant', type: 'text'},
      {field: 'parentLive', label: 'Whether the parent already holds an active contract', type: 'flag'},
    ],
    classes: [
      {
        classId: 'call-first',
        label: 'Call this account first: the signal points at a company that is not yet a customer, is not live, and whose parent does not already use the product.',
        when: {all: [{field: 'status', op: 'ne', value: 'customer'}, {field: 'implementation', op: 'ne', value: 'live'}, {field: 'parentLive', op: 'eq', value: false}]},
      },
      {
        classId: 'pass-over',
        label: 'Pass over this account: it already uses the product, directly or through its parent.',
      },
    ],
    ownerUserId: ellis.id,
    signedByUserId: ellis.id,
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
    signedAt: iso(at(-40, 9)),
  });

  // The company the trigger fired on. Its source records name the three plants the examples are
  // about, and one of them is the negative example.
  const marchfield = builder.account({name: 'Marchfield Foods', domain: 'marchfield.example', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Peterborough', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-300, 9)), createdSource: 'salesforce', doNotContact: false});
  const danecroft = builder.account({name: 'Danecroft Group', domain: 'danecroft.example', parentId: null, status: 'customer', implementation: 'live', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Leeds', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-700, 9)), createdSource: 'salesforce', doNotContact: false});
  builder.contract({accountId: danecroft.id, startsAt: '2026-01-01', endsAt: '2027-01-01', seats: 40, status: 'active', signedAt: iso(at(-600, 9))});

  // The examples: the accounts the source records point at. The first two are signals worth a
  // call; the third is the negative example, a plant of a group that already uses the product.
  const corby = builder.account({name: 'Marchfield Foods — Corby', domain: 'marchfield-corby.example', parentId: marchfield.id, status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Corby', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-120, 9)), createdSource: 'salesforce', doNotContact: false});
  const rugby = builder.account({name: 'Rugby Cold Storage', domain: 'rugbycold.example', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Rugby', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-150, 9)), createdSource: 'salesforce', doNotContact: false});
  const selby = builder.account({name: 'Danecroft Foods — Selby', domain: 'danecroft-selby.example', parentId: danecroft.id, status: 'prospect', implementation: 'not-started', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Selby', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-90, 9)), createdSource: 'salesforce', doNotContact: false});

  // The source records behind the trigger, recorded on the company the trigger fired on and each
  // naming the plant it is about. Two make the signal real; the third is the negative example.
  const filing = placeSource(builder, marchfield.id, 'note', 'salesforce', -21,
    'A planning filing for a cold-store extension at Marchfield Foods — Corby, with a line installation dated March 2027.');
  const posting = placeSource(builder, marchfield.id, 'form-fill', 'marketing', -19,
    'A job posting for a night-shift cold-chain supervisor at Rugby Cold Storage, the posting dated for a December start.');
  const page = placeSource(builder, marchfield.id, 'page-view', 'marketing', -17,
    'A source page for the benchmark at Danecroft Foods — Selby, a plant of Danecroft Group, which already runs the product across the group.');
  // Two more records the inspection read and the cause does not rest on: the rep's own note and the
  // buyer's question that started the job.
  const repNote = placeSource(builder, marchfield.id, 'task', 'salesforce', -6,
    'The rep asked which of the three the trigger points at is worth calling first.');
  const buyer = placeSource(builder, marchfield.id, 'reply', 'salesforce', -3,
    'The buyer at Marchfield Foods asked whether the extension changes their benchmark.');

  // The rep who classifies the unseen case at the check, and their own queue.
  const rep = builder.user({name: 'Nadia Whitfield', email: 'nadia.whitfield@example.test', role: 'sdr', region: 'emea', queue: 'inbound', managerUserId: marcus.id, active: true, departedAt: null});
  // The unseen case: a plant of the live group with a status and implementation no example has, so
  // it is unseen rather than one of them, and the rule makes it a case to pass over.
  const ipswich = builder.account({name: 'Danecroft Foods — Ipswich', domain: 'danecroft-ipswich.example', parentId: danecroft.id, status: 'customer', implementation: 'in-progress', ownerUserId: marcus.id, region: 'emea', billingLocation: {city: 'Ipswich', region: 'emea', country: 'GB'}, plantLocations: [], createdAt: iso(at(-70, 9)), createdSource: 'salesforce', doNotContact: false});
  builder.queueItem({userId: rep.id, caseId: ipswich.id, addedAt: iso(at(-2, 9))});

  const material = [
    {
      id: 'E05-material-sources',
      title: 'buying-signal-sources.md',
      kind: 'file' as const,
      text: 'The source records behind the new trigger (the new buying signal), all recorded on Marchfield Foods. '
        + 'Worked examples, each with its own source record: ' + corby.id + ' (the filing), ' + rugby.id + ' (the job posting), '
        + selby.id + ' (the source page, which is the negative example). Nadia Whitfield holds the next case in her own queue.',
    },
    {
      id: 'E05-material-note',
      title: 'What the SDR needs to judge',
      kind: 'message' as const,
      text: 'The SDR judges whether the evidence is usable in an opening conversation. Ellis decides whether the signal '
        + 'merits a test. Nothing is sent: the evidence is prepared and the examples go to a rep.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: 'Marchfield Foods',
          expectedPath: ['filing', 'job-posting'],
          timeline: [
            {eventId: filing.id, sourceRecordId: filing.id, source: 'salesforce', when: iso(at(-21, 9)), summary: 'The planning filing for the Corby extension.'},
            {eventId: posting.id, sourceRecordId: posting.id, source: 'marketing', when: iso(at(-19, 9)), summary: 'The Rugby job posting for a December start.'},
            {eventId: page.id, sourceRecordId: page.id, source: 'marketing', when: iso(at(-17, 9)), summary: 'The Selby source page, which names a group that already runs the product.'},
            {eventId: repNote.id, sourceRecordId: repNote.id, source: 'salesforce', when: iso(at(-6, 9)), summary: 'The rep asked which of the three to call first.'},
            {eventId: buyer.id, sourceRecordId: buyer.id, source: 'salesforce', when: iso(at(-3, 9)), summary: 'The buyer asked whether the extension changes the benchmark.'},
          ],
          firstDivergence: {
            eventId: page.id,
            step: 'source-page',
            whyFirst: 'Planted with the scenario: the filing and the job posting carry the signal, and the source page is '
              + 'the record that makes the negative example, so it is the first record the expected path does not take.',
            expectedEventIds: [filing.id, posting.id],
          },
          cause: 'The source page names a plant of Danecroft Group, which already runs the product across the group, so '
            + 'the source-page record is the one that makes a negative example; the filing and the job posting before it '
            + 'carry the signal.',
          causeRecordIds: [page.id],
          owner: 'Ellis Park — who decides whether the signal merits a test.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'communicate',
          // Every case classifies as the signed rule gives it, and the case a rep handles at the
          // check is unseen and is a case to pass over.
          cases: [
            {caseId: corby.id, classId: 'call-first'},
            {caseId: rugby.id, classId: 'call-first'},
            {caseId: selby.id, classId: 'pass-over'},
          ],
          teaching: [{caseId: ipswich.id, classId: 'pass-over'}],
          factIds: ['rule', filing.id, posting.id, page.id],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'sources', from: 's1', itemIds: [filing.id, posting.id, page.id]},
    ],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}

// One source record behind the trigger, on the company it fired on, naming the account it is about.
function placeSource(builder: TenantBuilder, aboutId: string, type: 'note' | 'form-fill' | 'page-view' | 'task' | 'reply', system: 'salesforce' | 'marketing', daysAgo: number, detail: string) {
  return builder.activity({aboutId, aboutType: 'account', system, type, whoUserId: builder.cast().ellis.id, whoLabel: 'Ellis Park', when: iso(at(daysAgo, 9)), detail, });
}