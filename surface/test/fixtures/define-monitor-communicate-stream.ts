// Four complete job streams for Phase 4, on the library's own programs (ADR 0013). N13 maps a
// signed definition to fields, classifies a worked case for each class, and checks a colleague
// on an unseen case through a classify request. N09 sets a ruling, drafts it for reps, reads the
// answers later cases received from the records, finds the same wrong answer twice, revises its
// examples and checks a colleague again on an unseen case. A08 replays an alert that paged on a
// holiday and overnight, hour by hour, then the adjusted check that fires on the outage only. E06
// drafts a message and one variant from settled facts, checks every sentence and hands the copy
// over without sending it.
// Classes and firings are worked out here by hand, not with the contract's evaluator, so the
// tests check the evaluator against them.
import {libraryProgram} from '../../src/contracts/library.ts';
import type {Condition, Facts} from '../../src/contracts/predicate.ts';
import type {CoreOp, Producer, Receipt} from '../../src/contracts/stream.ts';
import {library, producers} from './sample-stream.ts';

const fromLibrary = (jobId: string) => libraryProgram(library.find((entry) => entry.jobId === jobId)!);
const drafter: Producer = {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'draft'};
const crm = (recordId: string, field?: string): Receipt => ({sourceId: 'crm', recordId, ...(field ? {field} : {})});
const eq = (field: string, value: string | number | boolean): Condition => ({field, op: 'eq', value});

// ------------------------------------------------------------------------------------ N13

export const n13Ids = {
  stages: {define: 'N13.s1', teach: 'N13.s2'},
  criteria: {classified: 'N13.cases-classified', teaching: 'N13.c1', claims: 'N13.claims-receipted', sent: 'N13.nothing-sent'},
  regions: {definition: 'booking-type-definition', cases: 'worked-cases', brief: 'brief', draft: 'examples-draft', teaching: 'teaching'},
  definition: 'booking-type',
  draft: 'worked-cases-note',
  request: 'ask-classify',
} as const;

export const n13Fields = [
  {field: 'accountLevel', label: 'Account level (parent or plant)', type: 'text'},
  {field: 'ownContract', label: 'The account has an active contract of its own', type: 'flag'},
  {field: 'parentContract', label: 'Its parent has an active contract', type: 'flag'},
  {field: 'seatsAdded', label: 'Seats added', type: 'number'},
  {field: 'transferredMidMonth', label: 'Moved between parents mid-month', type: 'flag'},
] as const;

export const n13Classes = [
  {classId: 'renewal', label: 'Renewal: the account renews its own contract with no seats added',
    when: {all: [eq('ownContract', true), eq('seatsAdded', 0), eq('transferredMidMonth', false)]}},
  {classId: 'expansion', label: 'Expansion: seats added to a contract, or a plant\'s first contract under its parent\'s',
    when: {all: [eq('transferredMidMonth', false), {any: [
      {all: [eq('ownContract', true), {field: 'seatsAdded', op: 'gt', value: 0}]},
      {all: [eq('accountLevel', 'plant'), eq('ownContract', false), eq('parentContract', true)]},
    ]}]}},
  {classId: 'new-logo', label: 'New logo: neither the account nor its parent has a contract',
    when: {all: [eq('ownContract', false), eq('parentContract', false), eq('transferredMidMonth', false)]}},
  {classId: 'controller-review', label: 'Held for the controller: moved between parents mid-month, or no rule above takes it'},
] as const satisfies ReadonlyArray<{classId: string; label: string; when?: Condition}>;

// What N13's cases must cover, in its own words: "parent versus plant, renewal versus expansion
// and a mid-month transfer". The classes cover renewal and expansion.
export const n13Covers = [
  {name: 'a parent account', when: eq('accountLevel', 'parent')},
  {name: 'a plant', when: eq('accountLevel', 'plant')},
  {name: 'a mid-month transfer', when: eq('transferredMidMonth', true)},
] as const satisfies ReadonlyArray<{name: string; when: Condition}>;

const facts = (accountLevel: string, ownContract: boolean, parentContract: boolean, seatsAdded: number, transferredMidMonth: boolean): Facts =>
  ({accountLevel, ownContract, parentContract, seatsAdded, transferredMidMonth});

// One worked case for each class, each the class worked out by hand from the definition.
export const n13Cases = () => [
  {caseId: 'harbor', label: 'Harbor Freight renews with no seats added', facts: facts('parent', true, false, 0, false), receipts: [crm('opp-n13-harbor')], classId: 'renewal'},
  {caseId: 'cobalt', label: 'Cobalt adds 25 seats', facts: facts('parent', true, false, 25, false), receipts: [crm('opp-n13-cobalt')], classId: 'expansion'},
  {caseId: 'tulsa', label: 'Cobalt Plant Tulsa\'s first contract, under Cobalt\'s', facts: facts('plant', false, true, 10, false), receipts: [crm('opp-n13-tulsa'), crm('acc-cobalt')], classId: 'expansion'},
  {caseId: 'alder', label: 'Alder Foods, with no contract anywhere', facts: facts('parent', false, false, 40, false), receipts: [crm('opp-n13-alder')], classId: 'new-logo'},
  {caseId: 'reno', label: 'Dunmore Plant Reno moved parents mid-month', facts: facts('plant', true, true, 0, true), receipts: [crm('opp-n13-reno'), crm('acc-dunmore-reno', 'parentId')], classId: 'controller-review'},
];

// The case the colleague has not seen: a plant's first contract under a parent's, as Tulsa's.
export const n13Unseen = () => ({caseId: 'birch', label: 'Birch Mills Plant Ogden, 5 seats', facts: facts('plant', false, true, 5, false), receipts: [crm('opp-n13-birch'), crm('acc-birch-mills')]});

export const n13Facts = () => [
  {factId: 'rule-plant', text: 'The signed definition counts a plant\'s first contract as an expansion when its parent has an active contract.', receipts: [{sourceId: 'signed-definitions', recordId: 'booking-type', excerpt: 'A plant contracting under an active parent agreement is an expansion of the parent.'}]},
  {factId: 'tulsa-seats', text: 'Cobalt Plant Tulsa added 10 seats under Cobalt\'s active contract.', receipts: [crm('opp-n13-tulsa', 'seats')]},
  {factId: 'reno-move', text: 'Dunmore Plant Reno moved to a new parent on 2026-11-14.', receipts: [crm('acc-dunmore-reno', 'parentId')]},
];

export const n13Sentences = () => [
  {text: 'A plant\'s first contract counts as an expansion when its parent has an active contract.', cites: ['rule-plant']},
  {text: 'Cobalt Plant Tulsa is the worked example: 10 seats under Cobalt\'s contract.', cites: ['tulsa-seats']},
  {text: 'Dunmore Plant Reno moved parents on 2026-11-14, so the controller decides it.', cites: ['reno-move']},
];
// Every sentence is a claim, and each is supported by the facts it cites.
export const n13Claims = () => n13Sentences().map((_sentence, index) => ({index, supported: true}));

export function n13Stream(): CoreOp[] {
  const {extraction, decision, code, operator} = producers;
  const n13 = fromLibrary('N13');
  const {stages, criteria, regions} = n13Ids;
  const unseen = n13Unseen();
  return [
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-n13-0001', tenantId: 'tenant-sample', trigger: 'request',
        request: 'Turn the signed booking-type definition into cases Data and Salesforce can implement: parent versus plant, renewal versus expansion, and the Reno transfer.',
        material: [{id: 'signed-definitions', title: 'booking-type-definition-signed.pdf', kind: 'file'}],
        libraryJob: 'N13',
        doneWhen: n13.criteria,
      },
      by: extraction,
    },
    {op: 'program.set', program: {programId: 'program-n13', source: 'library', libraryJob: 'N13', stages: n13.stages}, reason: 'Matches library job N13, turn a definition into implementable cases.', by: decision},
    {op: 'stage.started', stageId: stages.define, status: 'Mapping the signed definition to 5 fields and classifying 5 cases', by: code},
    {op: 'region.opened', stageId: stages.define, region: {regionId: regions.definition, kind: 'definition', title: 'Booking type, as signed'}, by: code},
    {op: 'region.opened', stageId: stages.define, region: {regionId: regions.cases, kind: 'cases', title: 'Worked cases'}, by: code},
    {
      op: 'definition.set', regionId: regions.definition, definitionId: n13Ids.definition, subject: 'The booking type of a closed opportunity',
      fields: [...n13Fields], classes: [...n13Classes], covers: [...n13Covers],
      receipts: [{sourceId: 'signed-definitions', recordId: 'booking-type', excerpt: 'Signed by Rina, controller, 2026-11-20.'}],
      by: extraction,
    },
    {op: 'cases.classified', regionId: regions.cases, definitionId: n13Ids.definition, cases: n13Cases(), by: code},
    {op: 'criterion.checked', criterionId: criteria.classified, met: true, evidence: [{sourceId: 'crm'}], note: 'Five cases: each of the four classes, a parent, a plant and the mid-month transfer, each on a record of its own; each class recomputes from its facts.', by: code},
    {op: 'stage.ended', stageId: stages.define, outcome: 'complete', by: code},
    {op: 'stage.started', stageId: stages.teach, status: 'Writing the worked cases up and checking a colleague on an unseen case', by: code},
    {op: 'region.opened', stageId: stages.teach, region: {regionId: regions.brief, kind: 'brief', title: 'What the note may say'}, by: code},
    {op: 'region.opened', stageId: stages.teach, region: {regionId: regions.draft, kind: 'draft', title: 'Worked cases for Data and Salesforce'}, by: code},
    {op: 'region.opened', stageId: stages.teach, region: {regionId: regions.teaching, kind: 'teaching-check', title: 'An unseen case'}, by: code},
    {op: 'facts.settled', regionId: regions.brief, facts: n13Facts(), by: code},
    {op: 'draft.written', regionId: regions.draft, draftId: n13Ids.draft, title: 'Worked cases for the booking type', audience: ['Data and Salesforce owners'], sentences: n13Sentences(), by: drafter},
    {op: 'claims.checked', draftId: n13Ids.draft, sentences: n13Claims(), by: decision},
    {op: 'input.requested', requestId: n13Ids.request, stageId: stages.teach, criterionId: criteria.teaching, kind: 'classify', prompt: 'Using the worked cases, which booking type is this deal?', definitionId: n13Ids.definition, case: unseen, by: code},
    {op: 'fields.recorded', stageId: stages.teach, subject: unseen.caseId, values: [{field: 'class', value: 'expansion', receipts: []}], requestId: n13Ids.request, by: operator},
    {op: 'teaching.checked', regionId: regions.teaching, definitionId: n13Ids.definition, cases: [{...unseen, classId: 'expansion', answer: {classId: 'expansion', requestId: n13Ids.request}}], by: code},
    {op: 'criterion.checked', criterionId: criteria.teaching, met: true, evidence: [crm('opp-n13-birch')], note: 'Classified Birch Mills Plant Ogden as an expansion, as the definition does.', by: code},
    {op: 'criterion.checked', criterionId: criteria.claims, met: true, evidence: [{sourceId: 'signed-definitions'}, {sourceId: 'crm'}], note: 'Three claims, each citing a fact, each supported; every number is in a cited fact.', by: code},
    {op: 'criterion.checked', criterionId: criteria.sent, met: true, evidence: [], note: 'The note is prepared; nothing was sent or published.', by: code},
    {op: 'stage.ended', stageId: stages.teach, outcome: 'complete', by: code},
    {op: 'job.ended', outcome: 'done', criteria: Object.values(criteria).map((criterionId) => ({criterionId, met: true})), by: code},
  ];
}

// ------------------------------------------------------------------------------------ N09

export const n09Ids = {
  stages: {draft: 'N09.s1', watch: 'N09.s2'},
  criteria: {teaching: 'N09.c1', branch: 'N09.c2', claims: 'N09.claims-receipted', sent: 'N09.nothing-sent'},
  regions: {
    definition: 'ruling', cases: 'ruling-examples', brief: 'ruling-facts', draft: 'rep-post', teaching: 'later-cases',
    revisedCases: 'revised-examples', revisedBrief: 'revised-facts', revisedDraft: 'rep-post-revised', recheck: 'recheck',
  },
  definition: 'split-ruling',
  draft: 'rep-post',
  revisedDraft: 'rep-post-revised',
  request: 'ask-classify',
} as const;

// The case no example and no fact has shown, which the operator classifies as a colleague would
// once the examples are revised: closed before November and not yet paid, as Crane was.
export const n09Unseen = () => ({caseId: 'fern', label: 'Fern Analytics, closed 2026-10-27, not yet paid', facts: {closeDate: '2026-10-27', paid: false}, receipts: [crm('opp-n09-fern')]});

export function n09Stream(): CoreOp[] {
  const {extraction, decision, code, operator} = producers;
  const n09 = fromLibrary('N09');
  const {stages, criteria, regions} = n09Ids;
  const ruling: Receipt = {sourceId: 'ruling', recordId: 'ruling-2026-11', excerpt: 'Effective 2026-11-01. Deals closed earlier and already paid keep the old split.'};
  const unpaid: Receipt = {sourceId: 'ruling', recordId: 'ruling-2026-11', excerpt: 'Deals closed earlier and not yet paid are recalculated at the new split.'};
  const slack = (recordId: string): Receipt => ({sourceId: 'slack', recordId});
  const unseen = n09Unseen();
  return [
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-n09-0001', tenantId: 'tenant-sample', trigger: 'request',
        request: 'Publish the November commission split ruling where reps work, with examples, and watch the next questions.',
        material: [{id: 'ruling', title: 'commission-ruling-nov.pdf', kind: 'file'}],
        libraryJob: 'N09',
        doneWhen: n09.criteria,
      },
      by: extraction,
    },
    {op: 'program.set', program: {programId: 'program-n09', source: 'library', libraryJob: 'N09', stages: n09.stages}, reason: 'Matches library job N09, publish a ruling where reps work.', by: decision},
    {op: 'stage.started', stageId: stages.draft, status: 'Reading the ruling and drafting the rep post', by: code},
    {op: 'region.opened', stageId: stages.draft, region: {regionId: regions.definition, kind: 'definition', title: 'The ruling'}, by: code},
    {op: 'region.opened', stageId: stages.draft, region: {regionId: regions.cases, kind: 'cases', title: 'The worked example'}, by: code},
    {op: 'region.opened', stageId: stages.draft, region: {regionId: regions.brief, kind: 'brief', title: 'What the post may say'}, by: code},
    {op: 'region.opened', stageId: stages.draft, region: {regionId: regions.draft, kind: 'draft', title: 'Post for the rep channel'}, by: code},
    {
      op: 'definition.set', regionId: regions.definition, definitionId: n09Ids.definition, subject: 'The commission split on a deal closed around the November change',
      fields: [{field: 'closeDate', label: 'Close date', type: 'date'}, {field: 'paid', label: 'Commission already paid', type: 'flag'}],
      classes: [
        {classId: 'new-split', label: 'New split: closed on or after 2026-11-01', when: {field: 'closeDate', op: 'gte', value: '2026-11-01'}},
        {classId: 'kept', label: 'Old split kept: closed before November and already paid', when: {all: [{field: 'closeDate', op: 'lt', value: '2026-11-01'}, eq('paid', true)]}},
        {classId: 'recalculated', label: 'Recalculated at the new split: closed before November and not yet paid'},
      ],
      receipts: [ruling],
      by: extraction,
    },
    // The agreed example the later cases are read against: closed before November and already
    // paid, so it keeps the old split.
    {
      op: 'cases.classified', regionId: regions.cases, definitionId: n09Ids.definition, cases: [
        {caseId: 'acme', label: 'Acme renewal, closed 2026-10-28 and paid 2026-11-05', facts: {closeDate: '2026-10-28', paid: true}, receipts: [crm('opp-n09-acme', 'closeDate'), {sourceId: 'payroll', recordId: 'pay-7781'}], classId: 'kept'},
      ],
      by: code,
    },
    {
      op: 'facts.settled', regionId: regions.brief, facts: [
        {factId: 'effective', text: 'The new split applies to deals closed on or after 2026-11-01.', receipts: [ruling]},
        {factId: 'paid-kept', text: 'Deals closed before November that were already paid keep the old split.', receipts: [ruling]},
        {factId: 'acme', text: 'Acme\'s renewal closed on 2026-10-28 and was paid on 2026-11-05, so it keeps the old split.', receipts: [crm('opp-n09-acme', 'closeDate'), {sourceId: 'payroll', recordId: 'pay-7781'}]},
      ],
      by: code,
    },
    {
      op: 'draft.written', regionId: regions.draft, draftId: n09Ids.draft, title: 'The November commission split', audience: ['reps'],
      sentences: [
        {text: 'From 2026-11-01, every deal you close earns the new split.', cites: ['effective']},
        {text: 'If your deal closed before November and you were already paid, nothing changes.', cites: ['paid-kept']},
        {text: 'Example: Acme\'s renewal closed on 2026-10-28, was paid on 2026-11-05, and keeps the old split.', cites: ['acme']},
      ],
      by: drafter,
    },
    {op: 'claims.checked', draftId: n09Ids.draft, sentences: [{index: 0, supported: true}, {index: 1, supported: true}, {index: 2, supported: true}], by: decision},
    {op: 'stage.ended', stageId: stages.draft, outcome: 'complete', by: code},
    {op: 'stage.started', stageId: stages.watch, status: 'Reading the next questions in the rep channel and the answers they got', by: code},
    {op: 'region.opened', stageId: stages.watch, region: {regionId: regions.teaching, kind: 'teaching-check', title: 'The next cases'}, by: code},
    // The answers the next three cases got in the channel. Bolt's is the ruling's; Crane and Dove,
    // both closed before November and not yet paid, were each answered as keeping the old split.
    {
      op: 'teaching.checked', regionId: regions.teaching, definitionId: n09Ids.definition, cases: [
        {caseId: 'bolt', label: 'Bolt Freight renewal, closed 2026-11-03', facts: {closeDate: '2026-11-03', paid: false}, receipts: [crm('opp-n09-bolt')], classId: 'new-split',
          answer: {classId: 'new-split', answeredBy: 'Lena Park, sales manager', receipts: [slack('msg-201')]}},
        {caseId: 'crane', label: 'Crane Supply, closed 2026-10-20, not yet paid', facts: {closeDate: '2026-10-20', paid: false}, receipts: [crm('opp-n09-crane')], classId: 'recalculated',
          answer: {classId: 'kept', answeredBy: 'Omar Haddad, sales manager', receipts: [slack('msg-214')]}},
        {caseId: 'dove', label: 'Dove Logistics, closed 2026-10-14, not yet paid', facts: {closeDate: '2026-10-14', paid: false}, receipts: [crm('opp-n09-dove')], classId: 'recalculated',
          answer: {classId: 'kept', answeredBy: 'Dana Whitfield, sales manager', receipts: [slack('msg-219')]}},
      ],
      by: decision,
    },
    // The same wrong answer twice is a repeated confusion, so the job revises its examples with
    // one of those deals, as the ruling classifies it, and prepares the post again.
    {op: 'region.opened', stageId: stages.watch, region: {regionId: regions.revisedCases, kind: 'cases', title: 'The revised example'}, by: code},
    {op: 'region.opened', stageId: stages.watch, region: {regionId: regions.revisedBrief, kind: 'brief', title: 'What the revised post may say'}, by: code},
    {op: 'region.opened', stageId: stages.watch, region: {regionId: regions.revisedDraft, kind: 'draft', title: 'Revised post for the rep channel'}, by: code},
    {
      op: 'cases.classified', regionId: regions.revisedCases, definitionId: n09Ids.definition, cases: [
        {caseId: 'crane', label: 'Crane Supply, closed 2026-10-20, not yet paid', facts: {closeDate: '2026-10-20', paid: false}, receipts: [crm('opp-n09-crane', 'closeDate')], classId: 'recalculated'},
      ],
      by: code,
    },
    {
      op: 'facts.settled', regionId: regions.revisedBrief, facts: [
        {factId: 'unpaid-recalculated', text: 'Deals closed before November that were not yet paid are recalculated at the new split.', receipts: [unpaid]},
        {factId: 'crane', text: 'Crane Supply closed on 2026-10-20 and was not yet paid, so it is recalculated at the new split.', receipts: [crm('opp-n09-crane', 'closeDate')]},
      ],
      by: code,
    },
    {
      op: 'draft.written', regionId: regions.revisedDraft, draftId: n09Ids.revisedDraft, title: 'The November commission split: deals not yet paid', audience: ['reps'],
      sentences: [
        {text: 'If your deal closed before November and you have not been paid yet, it is recalculated at the new split.', cites: ['unpaid-recalculated']},
        {text: 'Example: Crane Supply closed on 2026-10-20, was not yet paid, and is recalculated at the new split.', cites: ['crane']},
      ],
      by: drafter,
    },
    {op: 'claims.checked', draftId: n09Ids.revisedDraft, sentences: [{index: 0, supported: true}, {index: 1, supported: true}], by: decision},
    // A check after the revision, on a case no example and no fact has shown: the operator answers
    // as a colleague reading the revised post would.
    {op: 'region.opened', stageId: stages.watch, region: {regionId: regions.recheck, kind: 'teaching-check', title: 'An unseen case, after the revised post'}, by: code},
    {op: 'input.requested', requestId: n09Ids.request, stageId: stages.watch, criterionId: criteria.teaching, kind: 'classify', prompt: 'Using the revised post, which split does this deal get?', definitionId: n09Ids.definition, case: unseen, by: code},
    {op: 'fields.recorded', stageId: stages.watch, subject: unseen.caseId, values: [{field: 'class', value: 'recalculated', receipts: []}], requestId: n09Ids.request, by: operator},
    {op: 'teaching.checked', regionId: regions.recheck, definitionId: n09Ids.definition, cases: [{...unseen, classId: 'recalculated', answer: {classId: 'recalculated', requestId: n09Ids.request}}], by: code},
    {
      op: 'fields.recorded', stageId: stages.watch, subject: 'the ruling', values: [
        {field: 'revised examples or escalation', value: 'Revised examples: Crane Supply, closed before November and not yet paid, is now the worked example of a recalculated deal.', receipts: [slack('msg-214'), slack('msg-219'), crm('opp-n09-crane', 'closeDate')]},
        {field: 'the repeated confusion it answers', value: 'Unpaid deals closed before November were answered as keeping the old split, twice: Crane Supply and Dove Logistics.', receipts: [slack('msg-214'), slack('msg-219')]},
      ],
      by: code,
    },
    {op: 'criterion.checked', criterionId: criteria.teaching, met: true, evidence: [crm('opp-n09-fern')], note: 'After the revised example, the colleague classified Fern Analytics, unseen, as recalculated, as the ruling does.', by: code},
    {op: 'criterion.checked', criterionId: criteria.branch, met: true, evidence: [slack('msg-214'), slack('msg-219')], note: 'Revised examples: the same wrong answer was given on two unpaid deals closed before November.', by: code},
    {op: 'criterion.checked', criterionId: criteria.claims, met: true, evidence: [{sourceId: 'ruling'}, {sourceId: 'crm'}], by: code},
    {op: 'criterion.checked', criterionId: criteria.sent, met: true, evidence: [], note: 'Both posts are prepared; nothing was published.', by: code},
    {op: 'stage.ended', stageId: stages.watch, outcome: 'complete', by: code},
    {op: 'job.ended', outcome: 'done', criteria: Object.values(criteria).map((criterionId) => ({criterionId, met: true})), by: code},
  ];
}

// ------------------------------------------------------------------------------------ A08

export const a08Ids = {
  stages: {history: 'A08.s1', adjust: 'A08.s2'},
  criteria: {fires: 'A08.c1', quiet: 'A08.c2'},
  regions: {current: 'current-alert', currentHistory: 'current-history', adjusted: 'adjusted-alert', adjustedHistory: 'adjusted-history'},
  check: 'lead-feed',
} as const;

export const a08Measures = [
  {field: 'rows', label: 'Rows loaded in the hour', type: 'number', unit: 'rows'},
  {field: 'businessHours', label: 'During business hours', type: 'flag'},
] as const;

const holiday: Receipt = {sourceId: 'holiday-calendar', recordId: '2026-11-26', excerpt: 'Thanksgiving: offices closed, no inbound leads expected.'};
const overnight: Receipt = {sourceId: 'business-calendar', recordId: 'hours-weekday', excerpt: 'Business hours 09:00-17:00 Eastern, Monday to Friday.'};
const incident: Receipt = {sourceId: 'incidents', recordId: 'INC-412', excerpt: 'Upstream lead feed stopped 09:00-12:00 on Friday 27 November; fixed by restarting the connector.'};

// The replay reads hours: one observation every hour, nights included, each at its instant.
export const hourly = {kind: 'times', every: {count: 1, unit: 'hour'}} as const;

type Truth = 'normal' | 'variation' | 'failure';
const hour = (key: string, rows: number, businessHours: boolean, truth: Truth = 'normal', truthReceipts: Receipt[] = []) => ({key, rows, businessHours, truth, truthReceipts});
// Twenty-nine hours of loads, from 08:00 on Thanksgiving to noon on Friday, with what really
// happened in each. Business hours are 09:00-17:00 on a weekday that is not a holiday. Two hours
// on the holiday and four overnight load nothing, as expected; the feed stopped from 09:00 to
// noon on Friday.
export const a08Hours = [
  hour('2026-11-26T08:00', 6, false),
  hour('2026-11-26T09:00', 9, false),
  hour('2026-11-26T10:00', 0, false, 'variation', [holiday]),
  hour('2026-11-26T11:00', 0, false, 'variation', [holiday]),
  hour('2026-11-26T12:00', 5, false),
  hour('2026-11-26T13:00', 4, false),
  hour('2026-11-26T14:00', 6, false),
  hour('2026-11-26T15:00', 3, false),
  hour('2026-11-26T16:00', 2, false),
  hour('2026-11-26T17:00', 4, false),
  hour('2026-11-26T18:00', 3, false),
  hour('2026-11-26T19:00', 2, false),
  hour('2026-11-26T20:00', 2, false),
  hour('2026-11-26T21:00', 1, false),
  hour('2026-11-26T22:00', 1, false),
  hour('2026-11-26T23:00', 1, false),
  hour('2026-11-27T00:00', 1, false),
  hour('2026-11-27T01:00', 0, false, 'variation', [overnight]),
  hour('2026-11-27T02:00', 0, false, 'variation', [overnight]),
  hour('2026-11-27T03:00', 0, false, 'variation', [overnight]),
  hour('2026-11-27T04:00', 0, false, 'variation', [overnight]),
  hour('2026-11-27T05:00', 1, false),
  hour('2026-11-27T06:00', 3, false),
  hour('2026-11-27T07:00', 8, false),
  hour('2026-11-27T08:00', 21, false),
  hour('2026-11-27T09:00', 0, true, 'failure', [incident]),
  hour('2026-11-27T10:00', 0, true, 'failure', [incident]),
  hour('2026-11-27T11:00', 0, true, 'failure', [incident]),
  hour('2026-11-27T12:00', 140, true),
];

// The current alert fires on any hour with no rows: the holiday hours (2, 3), the four quiet
// hours overnight (17-20) and the outage (25-27) alike.
export const CURRENT_FIRED = a08Hours.map((_hour, at) => [2, 3, 17, 18, 19, 20, 25, 26, 27].includes(at));
// The adjusted check needs two empty business hours in a row: the outage's 09:00 is its first,
// so it fires at 10:00 and 11:00 (26, 27), and stays quiet on the holiday and overnight.
export const ADJUSTED_FIRED = a08Hours.map((_hour, at) => [26, 27].includes(at));

export const a08Observations = (fired: readonly boolean[]) => a08Hours.map((entry, at) => ({
  key: entry.key,
  at: entry.key + '-05:00',
  values: {rows: entry.rows, businessHours: entry.businessHours},
  receipts: [{sourceId: 'snowflake-load-log', recordId: 'lead-feed:' + entry.key, field: 'rows'}],
  truth: entry.truth,
  truthReceipts: [...entry.truthReceipts],
  fired: fired[at]!,
}));

export const ADJUSTED_FIRES: Condition = {all: [eq('rows', 0), eq('businessHours', true)]};

export function a08Stream(): CoreOp[] {
  const {extraction, decision, code} = producers;
  const a08 = fromLibrary('A08');
  const {stages, criteria, regions} = a08Ids;
  return [
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-a08-0001', tenantId: 'tenant-sample', trigger: 'alert',
        request: 'The lead-feed alert paged on-call on Thanksgiving and overnight, as well as for the real outage on Friday morning. Make it fire on outages only.',
        material: [{id: 'alert-history', title: 'lead-feed-alerts-nov.csv', kind: 'file', rows: 29}],
        libraryJob: 'A08',
        doneWhen: a08.criteria,
      },
      by: extraction,
    },
    {op: 'program.set', program: {programId: 'program-a08', source: 'library', libraryJob: 'A08', stages: a08.stages}, reason: 'Matches library job A08, make operational alerts actionable.', by: decision},
    {op: 'stage.started', stageId: stages.history, status: 'Replaying the current alert over 29 hours of loads', by: code},
    {op: 'region.opened', stageId: stages.history, region: {regionId: regions.current, kind: 'check', title: 'The alert as it is'}, by: code},
    {op: 'region.opened', stageId: stages.history, region: {regionId: regions.currentHistory, kind: 'alert-history', title: 'Where it fired'}, by: code},
    {
      op: 'check.set', regionId: regions.current, checkId: a08Ids.check, subject: 'Rows loaded into the lead table each hour',
      measures: [...a08Measures], fires: eq('rows', 0), persistence: 1, series: hourly,
      receipts: [{sourceId: 'alert-config', recordId: 'lead-feed-alert', field: 'condition', excerpt: 'rows_loaded == 0'}],
      by: extraction,
    },
    {op: 'check.replayed', regionId: regions.currentHistory, checkId: a08Ids.check, observations: a08Observations(CURRENT_FIRED), by: code},
    {op: 'stage.ended', stageId: stages.history, outcome: 'complete', by: code},
    {op: 'stage.started', stageId: stages.adjust, status: 'Requiring business hours and two empty hours in a row, and replaying', by: code},
    {op: 'region.opened', stageId: stages.adjust, region: {regionId: regions.adjusted, kind: 'check', title: 'The adjusted check'}, by: code},
    {op: 'region.opened', stageId: stages.adjust, region: {regionId: regions.adjustedHistory, kind: 'alert-history', title: 'Where it fires now'}, by: code},
    {
      op: 'check.set', regionId: regions.adjusted, checkId: a08Ids.check, subject: 'Rows loaded into the lead table each hour',
      measures: [...a08Measures], fires: ADJUSTED_FIRES, persistence: 2, series: hourly,
      receipts: [incident, holiday, overnight],
      by: code,
    },
    {op: 'check.replayed', regionId: regions.adjustedHistory, checkId: a08Ids.check, observations: a08Observations(ADJUSTED_FIRED), by: code},
    {op: 'criterion.checked', criterionId: criteria.fires, met: true, evidence: [incident], note: 'Fires at 10:00 and 11:00 on Nov 27, inside the outage.', by: code},
    {op: 'criterion.checked', criterionId: criteria.quiet, met: true, evidence: [holiday, overnight], note: 'Quiet through the Thanksgiving hours, the night and every normal hour.', by: code},
    {op: 'stage.ended', stageId: stages.adjust, outcome: 'complete', by: code},
    {op: 'job.ended', outcome: 'done', criteria: Object.values(criteria).map((criterionId) => ({criterionId, met: true})), by: code},
  ];
}

// ------------------------------------------------------------------------------------ E06

export const e06Ids = {
  stages: {draft: 'E06.s1', clear: 'E06.s2'},
  criteria: {hypothesis: 'E06.c1', handoff: 'E06.c2', cleared: 'E06.c3', claims: 'E06.claims-receipted', sent: 'E06.nothing-sent'},
  regions: {brief: 'angle-facts', drafts: 'versions'},
  drafts: {a: 'version-a', b: 'version-b'},
  request: 'ask-cleared',
} as const;

export const e06Facts = () => [
  {factId: 'usage-drop', text: 'Harbor Freight was included because its usage fell 30% in October.', receipts: [{sourceId: 'build-log', recordId: 'inc-harbor', field: 'reason'}]},
  {factId: 'call-finance', text: 'On the October 14 call, their ops lead said renewals stall when finance is not in the room.', receipts: [{sourceId: 'gong', recordId: 'call-1014', excerpt: 'Honestly these stall unless finance is in the room.'}]},
  {factId: 'asked-review', text: 'Their last reply asked for a usage review before renewal.', receipts: [{sourceId: 'outreach', recordId: 'reply-881'}]},
];
// Every sentence is a claim on the facts it cites. An ask no fact settles, such as a time to
// meet, is left out of the draft rather than written uncited.
export const e06SentencesA = () => [
  {text: 'Usage at Harbor Freight fell 30% in October.', cites: ['usage-drop']},
  {text: 'You asked for a usage review before renewal.', cites: ['asked-review']},
];
export const e06SentencesB = () => [
  {text: 'On the October 14 call, your ops lead said renewals stall without finance in the room.', cites: ['call-finance']},
  {text: 'Shall we bring your finance lead to the usage review you asked for?', cites: ['call-finance', 'asked-review']},
];
const allClaims = (count: number) => Array.from({length: count}, (_, index) => ({index, supported: true}));

export function e06Stream(): CoreOp[] {
  const {extraction, decision, code, operator} = producers;
  const e06 = fromLibrary('E06');
  const {stages, criteria, regions, drafts} = e06Ids;
  return [
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-e06-0001', tenantId: 'tenant-sample', trigger: 'list',
        request: 'Draft Priya\'s follow-up to Harbor Freight from the renewal-risk build, and one variant worth testing.',
        material: [{id: 'build-log', title: 'renewal-risk-build-nov.csv', kind: 'file', rows: 1}],
        libraryJob: 'E06',
        doneWhen: e06.criteria,
      },
      by: extraction,
    },
    {op: 'program.set', program: {programId: 'program-e06', source: 'library', libraryJob: 'E06', stages: e06.stages}, reason: 'Matches library job E06, draft a message and a useful variant.', by: decision},
    {op: 'stage.started', stageId: stages.draft, status: 'Reading the inclusion reason, the call and the last reply', by: code},
    {op: 'region.opened', stageId: stages.draft, region: {regionId: regions.brief, kind: 'brief', title: 'What the message may say'}, by: code},
    {op: 'region.opened', stageId: stages.draft, region: {regionId: regions.drafts, kind: 'draft', title: 'Two versions'}, by: code},
    {op: 'facts.settled', regionId: regions.brief, facts: e06Facts(), by: code},
    {op: 'draft.written', regionId: regions.drafts, draftId: drafts.a, title: 'Usage review before renewal', audience: ['the rep'], sentences: e06SentencesA(), by: drafter},
    {op: 'draft.written', regionId: regions.drafts, draftId: drafts.b, title: 'Bring finance to the review', audience: ['the rep'], variantOf: drafts.a, sentences: e06SentencesB(), by: drafter},
    {
      op: 'fields.recorded', stageId: stages.draft, subject: 'each message version', values: [
        {field: 'hypothesis', value: 'Version A leads with the usage drop; version B with what their ops lead said on the call. The test: which angle gets a reply.', receipts: [{sourceId: 'build-log', recordId: 'inc-harbor'}, {sourceId: 'gong', recordId: 'call-1014'}]},
      ],
      by: decision,
    },
    {op: 'criterion.checked', criterionId: criteria.hypothesis, met: true, evidence: [{sourceId: 'build-log'}, {sourceId: 'gong'}], by: code},
    {op: 'stage.ended', stageId: stages.draft, outcome: 'complete', by: code},
    {op: 'stage.started', stageId: stages.clear, status: 'Checking every claim and preparing the copy for the rep', by: code},
    {op: 'claims.checked', draftId: drafts.a, sentences: allClaims(e06SentencesA().length), by: decision},
    {op: 'claims.checked', draftId: drafts.b, sentences: allClaims(e06SentencesB().length), by: decision},
    {op: 'handoff.prepared', handoffId: 'copy-for-rep', stageId: stages.clear, recipients: ['the rep'], summary: 'Both versions and the difference they test, for the sending owner to clear.', regionId: regions.drafts, by: code},
    {op: 'criterion.checked', criterionId: criteria.handoff, met: true, evidence: [], by: code},
    {op: 'input.requested', requestId: e06Ids.request, stageId: stages.clear, criterionId: criteria.cleared, kind: 'attest', prompt: 'Has the sending owner cleared this copy, and does the rep have it?', by: code},
    {op: 'criterion.checked', criterionId: criteria.cleared, met: true, evidence: [], note: 'Cleared by Sam, the channel owner.', requestId: e06Ids.request, by: operator},
    {op: 'criterion.checked', criterionId: criteria.claims, met: true, evidence: [{sourceId: 'build-log'}, {sourceId: 'gong'}, {sourceId: 'outreach'}], by: code},
    {op: 'criterion.checked', criterionId: criteria.sent, met: true, evidence: [], note: 'Prepared for the rep; nothing was sent.', by: code},
    {op: 'stage.ended', stageId: stages.clear, outcome: 'complete', by: code},
    {op: 'job.ended', outcome: 'done', criteria: Object.values(criteria).map((criterionId) => ({criterionId, met: true})), by: code},
  ];
}
