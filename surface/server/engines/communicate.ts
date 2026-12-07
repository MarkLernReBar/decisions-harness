// The communicate engine (ADR 0013, round 2). It is driven only by its stage's
// CommunicatePolicy and the tenant. Code settles every fact from its record and decides the
// draft's structure — which facts each sentence rests on, so which fact each version leads with
// (E06's single difference). A generative model writes the words only; the runtime then holds
// every number in a sentence to the facts that sentence cites, and every sentence to the facts it
// cites with the decision model. A sentence the numbers or the model cannot confirm is never
// decided by default: it is rewritten within the policy's bound, then withheld, and the stage
// stops with its reason when a fact the draft must state is gone.
import {numberTokens} from '../../src/contracts/boundary.ts';
import {classify} from '../../src/contracts/predicate.ts';
import type {Facts, FactValue} from '../../src/contracts/predicate.ts';
import type {CommunicatePolicy, DraftRule, FactSource} from '../../src/contracts/stage-config.ts';
import type {Receipt} from '../../src/contracts/stream.ts';
import type {Producer} from '../../src/contracts/stream.ts';
import type {DecisionModel} from '../decisions.ts';
import {checkClaim} from '../decisions.ts';
import type {JobSession} from '../runtime.ts';
import {rulingQuestions} from './define.ts';
import {carriedMembers} from './monitor.ts';
import type {CarriedPart} from '../../src/contracts/stage-config.ts';
import type {TenantSource} from '../tenant/source.ts';
import type {JobMaterial} from './screen.ts';

const CODE: Producer = {kind: 'code'};
const DECISION: Producer = {kind: 'decision', model: 'Qwen3-Reranker-0.6B'};
const DRAFT: Producer = {kind: 'generation', model: 'Qwen3-4B-Instruct-2507', purpose: 'draft'};

// A reason or a title the runtime writes is clipped to the contract's line limit, so a long error
// or a long record field can never fail the schema and take the server down.
const clip = (text: string, limit: number): string => (text.length <= limit ? text : text.slice(0, limit - 1) + '…');

export interface CommunicateResult {
  facts: {factId: string; text: string; receipts: Receipt[]}[];
  drafts: {draftId: string; title: string; audience: string[]; sentences: {text: string; cites: string[]}[]; supported: boolean[]}[];
  // Values code established from the records for a fields-recorded criterion, by finding kind
  // (E06's hypothesis). A finding the records do not hold is absent, so the runtime asks.
  observations: {finding: string; value: string; receipts: Receipt[]}[];
  // M07: the questions the session raised, and what the run worked out for each — the answer the
  // rule gives, or the owner the rule names. The record holds only the question and what it is
  // about; nothing here is read from a stored answer.
  questions?: {questionId: string; question: string; answer: string | null; owner: string | null; receipts: Receipt[]}[];
}

interface Candidate {id: string; record: Record<string, unknown>; subject: string}

// A fact settled from a record: its words, the records it cites, and the record it was read from
// so code can write the draft's title from a field the policy names (R-F15).
interface SettledFact {factId: string; text: string; receipts: Receipt[]; record: Record<string, unknown>}

// The records a fact may come from, each with the subject the request or its material can name.
// A fact cites the record it reads.
const candidatesFor = (collection: string, tenant: TenantSource, tenantId: string, wordsField: string): Candidate[] => {
  void wordsField;
  const accountName = (accountId: string): string => tenant.accountById(tenantId, accountId)?.name ?? '';
  switch (collection) {
    case 'cohort-memberships':
      return tenant.cohortMembershipsAll(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: accountName(record.accountId)}));
    case 'call-recordings':
      return tenant.callRecordingsAll(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: accountName(record.accountId)}));
    case 'activities':
      return tenant.activitiesAll(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: tenant.accountById(tenantId, record.aboutId)?.name ?? record.aboutId}));
    case 'channel-messages':
      return tenant.channelMessagesAll(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: tenant.userById(tenantId, record.authorUserId)?.name ?? record.id}));
    case 'investigation-working':
      return tenant.investigationWorkingAll(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: record.subject}));
    case 'test-results':
      return tenant.testResultsAll(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: record.name}));
    default:
      return [];
  }
};

// A record's words. A record whose words field is missing or empty stops the stage with its
// reason rather than becoming an empty fact (brief rule: no silent fallback).
const wordsOf = (record: Record<string, unknown>, wordsField: string, factId: string): string => {
  const raw = record[wordsField];
  if (raw === undefined || raw === null) throw new Error('The record for fact ' + factId + ' has no ' + wordsField + ' field.');
  const text = String(raw).trim();
  if (!text) throw new Error('The record for fact ' + factId + ' has an empty ' + wordsField + ' field.');
  return text;
};

// One fact, from the one record the request or its material names. A match that is not exactly
// one stops the stage with its reason rather than picking the first.
const readFact = (source: FactSource, tenant: TenantSource, tenantId: string, haystack: string, material: readonly JobMaterial[]): SettledFact => {
  const pick = (records: readonly Candidate[], sourceId: string, wordsField: string, where?: readonly {field: string; value: unknown}[]): SettledFact => {
    // A `where` names the record's own field values, so a collection that holds several records a
    // request names at once still reads exactly one per fact (T17's working records).
    const narrowed = where ? records.filter((record) => where.every((condition) => record.record[condition.field] === condition.value)) : records;
    const matches = narrowed.filter((record) => {
      const subject = record.subject.toLowerCase().trim();
      return (subject.length > 0 && haystack.includes(subject)) || haystack.includes(record.id.toLowerCase());
    });
    if (matches.length !== 1) throw new Error('The fact ' + source.factId + ' names ' + matches.length + ' records; it needs exactly one.');
    return {factId: source.factId, text: wordsOf(matches[0]!.record, wordsField, source.factId), receipts: [{sourceId, recordId: matches[0]!.id}], record: matches[0]!.record};
  };
  if (source.from.kind === 'ruling') {
    if (source.from.collection === 'signed-definitions') return pick(tenant.signedDefinitions(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: record.subject})), 'signed-definitions', source.from.wordsField);
    if (source.from.collection === 'rulings') return pick(tenant.rulings(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: record.subject})), 'rulings', source.from.wordsField);
    return pick(tenant.fieldDefinitions(tenantId).map((record) => ({id: record.id, record: record as unknown as Record<string, unknown>, subject: record.subject})), 'field-definitions', source.from.wordsField);
  }
  if (source.from.kind === 'material') {
    const titleContains = source.from.titleContains.toLowerCase();
    const items = material.filter((item) => item.title.toLowerCase().includes(titleContains));
    if (items.length !== 1) throw new Error('The fact ' + source.factId + ' names ' + items.length + ' attached materials; it needs exactly one.');
    return {factId: source.factId, text: items[0]!.text, receipts: [{sourceId: 'material', recordId: items[0]!.id}], record: {title: items[0]!.title}};
  }
  return pick(candidatesFor(source.from.collection, tenant, tenantId, source.from.wordsField), source.from.collection, source.from.wordsField, source.from.where);
};

const readFacts = (policy: CommunicatePolicy, tenant: TenantSource, tenantId: string, request: string, material: readonly JobMaterial[]): SettledFact[] => {
  const haystack = (request + ' ' + material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
  return policy.facts.map((source) => readFact(source, tenant, tenantId, haystack, material));
};

// The numbers a text states that no fact it cites states. Mirrors the boundary's rule.
const unstatedNumbers = (text: string, cites: readonly string[], byId: ReadonlyMap<string, string>): string[] => {
  const known = new Set(cites.flatMap((id) => numberTokens(byId.get(id) ?? '')));
  return [...new Set(numberTokens(text).filter((token) => !known.has(token)))];
};

interface GeneratedSentence {text: string; cites: string[]}

// The title code writes from a record's field (R-F15): the field's first sentence, clipped to the
// contract's title length, so no title says what its records do not.
const titleOf = (rule: DraftRule, byFact: ReadonlyMap<string, SettledFact>): string => {
  const fact = byFact.get(rule.titleFrom.factId);
  if (!fact) throw new Error('Draft ' + rule.draftId + ' writes its title from fact ' + rule.titleFrom.factId + ', which was not settled.');
  const raw = fact.record[rule.titleFrom.field];
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('The record for fact ' + rule.titleFrom.factId + ' has no ' + rule.titleFrom.field + ' to write the title of draft ' + rule.draftId + ' from.');
  const first = raw.trim().split(/(?<=[.!?])\s+/)[0] ?? raw.trim();
  return clip(first, 300);
};

// A code-written draft (R-F25): its sentences are the cited fact's own sentences, each citing the
// fact, so an investigation's current draft is the record on file rather than new prose.
const codeSentences = (rule: DraftRule, byFact: ReadonlyMap<string, SettledFact>): GeneratedSentence[] => {
  const fact = byFact.get(rule.cites[0]!);
  if (!fact) throw new Error('Draft ' + rule.draftId + ' is written by code from fact ' + rule.cites[0] + ', which was not settled.');
  return fact.text.split(/(?<=[.!?])\s+/).map((text) => ({text: text.trim(), cites: [fact.factId]})).filter((sentence) => sentence.text.length > 0);
};

// The JSON schema for a draft (R-F15): the model writes sentences only. Code writes the title
// from words a record holds, and code decides which fact each sentence states, so the model
// writes words only.
export const draftSchema = (cites: readonly string[]): unknown => ({
  type: 'object',
  properties: {
    sentences: {
      type: 'array', minItems: cites.length, maxItems: cites.length,
      items: {type: 'object', properties: {text: {type: 'string'}}, required: ['text'], additionalProperties: false},
    },
  },
  required: ['sentences'],
  additionalProperties: false,
});

// The prompt carries the settled facts (id and text), the audience and the purpose, and nothing
// else from the records. For a variant it also carries the single difference worth testing. Each
// sentence is told which fact it must state, in order.
export const draftMessages = (rule: DraftRule, cites: readonly string[], audience: readonly string[], byId: ReadonlyMap<string, string>): {role: 'system' | 'user' | 'assistant'; content: string}[] => {
  const facts = cites.map((id, at) => 'Sentence ' + (at + 1) + ' states fact ' + id + ': ' + (byId.get(id) ?? '')).join('\n');
  const difference = rule.difference === undefined ? '' : '\nThe single difference this version tests: ' + rule.difference;
  return [
    {role: 'system', content: 'You write a short message for its audience, one sentence for each fact, in order, using only that fact. Every number you write must come from the fact the sentence is about. Return exactly ' + cites.length + ' sentence(s), each with its text.'},
    {role: 'user', content: 'Audience: ' + audience.join(', ') + '\nPurpose: ' + rule.purpose + difference + '\nFacts:\n' + facts},
  ];
};

// The rewrite prompt: one sentence, the reason it failed, and the fact it must state.
export const rewriteMessages = (sentence: GeneratedSentence, reason: string, byId: ReadonlyMap<string, string>): {role: 'system' | 'user' | 'assistant'; content: string}[] => [
  {role: 'system', content: 'Rewrite the sentence so it uses only numbers that appear in the fact it states, and so the fact supports it. Return one sentence.'},
  {role: 'user', content: 'Sentence: ' + sentence.text + '\nIt failed because ' + reason + '.\nThe fact it must state (' + sentence.cites.join(', ') + '): ' + sentence.cites.map((id) => byId.get(id) ?? '').join(' ')},
];

const readGeneratedDraft = (value: unknown, rule: DraftRule, cites: readonly string[]): {sentences: GeneratedSentence[]} => {
  if (value === null || typeof value !== 'object') throw new Error('The draft model returned no object for draft ' + rule.draftId + '.');
  const input = value as Record<string, unknown>;
  const sentences = input.sentences;
  if (!Array.isArray(sentences)) throw new Error('The draft model returned no sentences for draft ' + rule.draftId + '.');
  if (sentences.length !== cites.length) throw new Error('Draft ' + rule.draftId + ' rests on ' + cites.length + ' fact(s); the model returned ' + sentences.length + ' sentence(s).');
  return {
    // Code decides which fact each sentence states; the model wrote the words.
    sentences: sentences.map((sentence, at) => {
      if (sentence === null || typeof sentence !== 'object') throw new Error('Sentence ' + at + ' of draft ' + rule.draftId + ' is not an object.');
      const entry = sentence as {text?: unknown};
      if (typeof entry.text !== 'string' || !entry.text.trim()) throw new Error('Sentence ' + at + ' of draft ' + rule.draftId + ' has no text.');
      return {text: entry.text.trim(), cites: [cites[at]!]};
    }),
  };
};

const readRewritten = (value: unknown, rule: DraftRule): string => {
  if (value === null || typeof value !== 'object') throw new Error('The rewrite model returned no object for draft ' + rule.draftId + '.');
  const text = (value as {text?: unknown}).text;
  if (typeof text !== 'string' || !text.trim()) throw new Error('The rewrite model returned no sentence for draft ' + rule.draftId + '.');
  return text.trim();
};


const citedFacts = (sentences: readonly GeneratedSentence[]): Set<string> => new Set(sentences.flatMap((sentence) => sentence.cites));

// What a draft may say is fixed by code before the model writes: one sentence per fact the
// policy says the draft rests on, in order, so the lead fact — and E06's single difference — is a
// code decision. The model's returned cites must match.
const requiredSentences = (cites: readonly string[]): GeneratedSentence[] => cites.map((factId) => ({text: '', cites: [factId]}));

// Run one communicate stage. Throws with the reason when the records do not hold a fact, a fact
// the draft must state is withheld, or the model returns nothing usable; the runtime stops the
// job.
export async function runCommunicateStage(session: JobSession, stageId: string, policy: CommunicatePolicy, tenant: TenantSource, tenantId: string, request: string, material: readonly JobMaterial[], model: DecisionModel, generate: RuntimeGenerate, carried: ReadonlyMap<string, CarriedPart> = new Map()): Promise<CommunicateResult> {
  // Every collection the policy names as a source must be read by a fact, so a policy that names
  // where its angle, call language or replies come from actually reads them.
  const required = policy.kind === 'message-variant' ? [policy.reasonsFrom, policy.callsFrom, policy.repliesFrom]
    : policy.kind === 'handoff-package' ? [policy.recordsFrom] : [];
  const used = new Set(policy.facts.flatMap((source) => (source.from.kind === 'record' ? [source.from.collection] : [])));
  const all = policy.kind === 'handoff-package' ? [policy.recordsFrom, policy.testsFrom] : required;
  const undeclared = [...used].filter((collection) => !all.includes(collection as never));
  if (undeclared.length) throw new Error('A fact reads ' + undeclared.join(', ') + ', which the policy does not name as a source.');
  const unused = required.filter((collection) => !used.has(collection));
  if (unused.length) throw new Error('The policy names ' + unused.join(', ') + ' but no fact reads it.');
  const facts = readFacts(policy, tenant, tenantId, request, material);
  // M-F5 / R-F2: a post that teaches the ruling's worked examples carries them as settled facts,
  // one per case the define stage classified, each citing the case's record. The channel is read
  // from the record of the channel the reps' questions are in, never a role string.
  let audience: string[] | null = null;
  if (policy.kind === 'ruling-post' && policy.carryCases) {
    const defines = [...session.defines.values()];
    if (defines.length !== 1) throw new Error('A policy that carries its worked examples needs the job\'s own define stage; the job has ' + defines.length + '.');
    const definition = defines[0]!;
    const labels = new Map(definition.classes.map((rule) => [rule.classId, rule.label]));
    for (const entry of definition.cases) {
      if (facts.some((fact) => fact.factId === entry.caseId)) throw new Error('The fact ' + entry.caseId + ' is already settled.');
      facts.push({factId: entry.caseId, text: entry.label + ' — ' + (labels.get(entry.classId) ?? entry.classId), receipts: entry.receipts, record: {}});
    }
  }
  if (policy.kind === 'ruling-post' && policy.channelFrom) {
    // The same reading the teaching check uses: only the questions about cases this ruling
    // covers, posted after it was decided, so another scenario's question cannot set the channel.
    const defines = [...session.defines.values()];
    if (defines.length !== 1) throw new Error('A policy that reads the ruling\'s channel needs the job\'s own define stage; the job has ' + defines.length + '.');
    const questions = rulingQuestions(defines[0]!, tenant, tenantId);
    const channels = [...new Set(questions.map((question) => question.channel))];
    if (channels.length !== 1) throw new Error('The questions about the ruling are in ' + channels.length + ' channels; a post is published in one.');
    const channel = channels[0]!;
    facts.push({factId: 'channel', text: 'The reps ask about the ruling in the ' + channel + ' channel.', receipts: questions.map((question) => ({sourceId: 'channel-messages', recordId: question.id})).slice(0, 20), record: {}});
    audience = [channel];
  }
  // Wave 2, W4 (E05 and M06): the facts of the examples a rep sees come from a carried part —
  // the source records an investigation's cause cites, or the cases a define stage classified.
  // Each carried item is one example's fact, citing the record it was carried from, so a draft
  // rests on the records themselves and never on a restatement of them.
  if (policy.kind === 'carried-examples' || policy.kind === 'carried-cases') {
    facts.push(...carriedExampleFacts(session, policy, tenant, tenantId, carried));
  }
  const briefRegion = stageId + '-brief';
  const draftRegion = stageId + '-draft';
  // M07: the questions the session raised. Code reads each one from the session's own records —
  // the question, the answer it received or the owner who has the next action, and the next
  // action — and settles one fact per question, citing the question's record. The facts are
  // carried into every draft, as a ruling's worked examples are, so the note states each question.
  const questions: NonNullable<CommunicateResult['questions']> = [];
  if (policy.kind === 'office-hours') {
    const haystack = (request + ' ' + material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
    const inHaystack = (id: string): boolean => {
      const escaped = id.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('(^|[^a-z0-9-])' + escaped + '([^a-z0-9-]|$)').test(haystack);
    };
    const found = tenant.sessionQuestionsAll(tenantId).filter((question) => inHaystack(question.sessionId));
    if (!found.length) throw new Error('No office-hours session the request names holds a question.');
    const sessions = new Set(found.map((question) => question.sessionId));
    if (sessions.size !== 1) throw new Error('The request names questions from ' + sessions.size + ' sessions; a session note covers one.');
    for (const question of found) {
      // Review F1: the record holds only the question and what it is about. The run works it out:
      // it reads the rule the question is about, reads the record's facts by the rule's own fields
      // and classifies them. Exactly one class is an answer (the class's own label); no class is an
      // owner's decision (the person the rule names as its decider).
      const rule = tenant.ruling(tenantId, question.aboutRuleId);
      if (!rule) throw new Error('Question ' + question.id + ' is about rule ' + question.aboutRuleId + ', which is not in the records.');
      const deal = tenant.creditDeal(tenantId, question.aboutRecordId);
      if (!deal) throw new Error('Question ' + question.id + ' is about record ' + question.aboutRecordId + ', which is not in the records.');
      const caseFacts: Record<string, FactValue> = {};
      const receipts: Receipt[] = [{sourceId: 'session-questions', recordId: question.id}];
      for (const field of rule.fields) {
        const raw = (deal as unknown as Record<string, unknown>)[field.field];
        caseFacts[field.field] = raw === undefined || raw === null ? null : field.type === 'date' ? String(raw).slice(0, 10) : typeof raw === 'number' || typeof raw === 'boolean' ? raw : String(raw);
        receipts.push({sourceId: 'credit-deals', recordId: deal.id, field: field.field});
      }
      const classification = classify(rule.classes, caseFacts as Facts);
      let answer: string | null = null;
      let owner: string | null = null;
      if (classification.kind === 'class') {
        const label = rule.classes.find((candidate) => candidate.classId === classification.classId)?.label;
        if (!label) throw new Error('The rule gives ' + classification.classId + ' no label, so question ' + question.id + ' cannot be answered from it.');
        answer = label;
        receipts.push({sourceId: 'rulings', recordId: rule.id, field: 'classes'});
      } else {
        const decider = tenant.userById(tenantId, rule.decidedByUserId);
        if (!decider) throw new Error('The rule ' + rule.id + ' names decider ' + rule.decidedByUserId + ', who is not a user in the tenant.');
        owner = decider.name;
        receipts.push({sourceId: 'rulings', recordId: rule.id, field: 'decidedByUserId'}, {sourceId: 'users', recordId: decider.id});
      }
      const words = answer ?? ('Owner: ' + owner);
      facts.push({factId: question.id, text: question.question + ' — ' + words, receipts, record: {}});
      questions.push({questionId: question.id, question: question.question, answer, owner, receipts});
    }
  }
  session.write({op: 'region.opened', stageId, region: {regionId: briefRegion, kind: 'brief', title: 'What the message may say'}, by: CODE});
  session.write({op: 'region.opened', stageId, region: {regionId: draftRegion, kind: 'draft', title: 'The draft'}, by: CODE});
  // The fact's words and the record it came from stay in memory; the stream carries the words and
  // the records it cites, so code can write a title from a field the record holds (R-F15).
  const settled = facts.map((fact) => ({factId: fact.factId, text: fact.text, receipts: fact.receipts}));
  session.write({op: 'facts.settled', regionId: briefRegion, facts: settled, by: CODE});
  const byId = new Map(facts.map((fact) => [fact.factId, fact.text]));
  const byFact = new Map(facts.map((fact) => [fact.factId, fact]));
  for (const source of policy.facts) if (!byId.has(source.factId)) throw new Error('The fact ' + source.factId + ' was not settled.');
  const drafts: CommunicateResult['drafts'] = [];
  const observations: CommunicateResult['observations'] = [];
  const written = new Map<string, {rule: DraftRule; cites: string[]; sentences: GeneratedSentence[]; title: string}>();
  const carriedFacts = facts.filter((fact) => !policy.facts.some((source) => source.factId === fact.factId));
  for (const rule of policy.drafts) {
    // A carried case or channel fact joins every draft this policy writes, after the facts the
    // draft already names, so the note's sentences cite the examples.
    const carriedIds = carriedFacts.map((fact) => fact.factId).filter((id) => !rule.cites.includes(id));
    const cites = [...rule.cites, ...carriedIds];
    if (rule.audienceFrom && !audience) throw new Error('Draft ' + rule.draftId + ' reads its audience from the later cases, which were not read.');
    const draftAudience = audience ?? rule.audience;
    const required = requiredSentences(cites);
    if (required.length > rule.maxSentences) throw new Error('Draft ' + rule.draftId + ' rests on ' + required.length + ' facts, more than its ' + rule.maxSentences + ' sentences.');
    if (rule.variantOf !== undefined) {
      const base = written.get(rule.variantOf);
      if (!base) throw new Error('Draft ' + rule.draftId + ' is a variant of draft ' + rule.variantOf + ', which was not written before it.');
      const before = new Set(base.cites);
      const after = new Set(cites);
      const onlyBefore = [...before].filter((id) => !after.has(id));
      const onlyAfter = [...after].filter((id) => !before.has(id));
      if (onlyBefore.length !== 1 || onlyAfter.length !== 1) {
        throw new Error('Draft ' + rule.draftId + ' varies from ' + rule.variantOf + ' in ' + (onlyBefore.length + onlyAfter.length) + ' facts; a variant tests exactly one difference.');
      }
    }
    // The title is code's, from a record field the policy names (R-F15); it is held to the
    // numbers of the facts the draft cites, so no title states what its records do not.
    let title = titleOf(rule, byFact);
    // The initial version. A code-written draft (R-F25) is the record's own sentences; otherwise
    // the generative model writes the words, and code has fixed which fact each sentence states.
    let sentences: GeneratedSentence[];
    if (rule.writtenBy === 'code') {
      sentences = codeSentences(rule, byFact);
      if (!sentences.length) throw new Error('Draft ' + rule.draftId + ' is written by code from fact ' + rule.cites[0] + ', which holds no sentence.');
      if (sentences.length > rule.maxSentences) throw new Error('Draft ' + rule.draftId + ' is written by code with ' + sentences.length + ' sentences, more than its ' + rule.maxSentences + '.');
    } else {
      const generated = readGeneratedDraft((await generate({messages: draftMessages(rule, cites, draftAudience, byId), schema: draftSchema(cites), maxTokens: 700})).value, rule, cites);
      sentences = generated.sentences;
      // A carried worked example's sentence is code's, from the fact's own words: the case is
      // classified by code, and a model restating it may invent a date the record does not hold.
      // The model still writes the ruling's translation and the other sentences.
      const carriedSet = new Set(carriedFacts.map((fact) => fact.factId));
      sentences = sentences.map((sentence, at) => (carriedSet.has(cites[at]!) ? {text: byId.get(cites[at]!) ?? sentence.text, cites: [cites[at]!]} : sentence));
    }
    const producer = rule.writtenBy === 'code' ? CODE : DRAFT;
    session.write({op: 'draft.written', regionId: draftRegion, draftId: rule.draftId, title, audience: draftAudience, ...(rule.variantOf ? {variantOf: rule.variantOf} : {}), sentences, by: producer});

    // Hold the draft to its facts. A sentence fails when it cites no fact, states a number no
    // cited fact states, or the facts it cites do not support it. A failing sentence is
    // rewritten, up to the policy's bound. The title is code's, so it is never rewritten.
    for (let round = 0; round <= rule.maxRewrites; round += 1) {
      const failures: {index: number; reason: string}[] = [];
      for (const [index, sentence] of sentences.entries()) {
        if (!sentence.cites.length) {
          failures.push({index, reason: 'it cites no fact'});
          continue;
        }
        const unknown = sentence.cites.filter((id) => !byId.has(id));
        if (unknown.length) throw new Error('Sentence ' + index + ' of draft ' + rule.draftId + ' cites ' + unknown.join(', ') + ', which no settled fact names.');
        const numbers = unstatedNumbers(sentence.text, sentence.cites, byId);
        if (numbers.length) {
          failures.push({index, reason: 'it states ' + numbers.join(', ') + ', which no fact it cites states'});
          continue;
        }
        const decision = await checkClaim(model, sentence.text, sentence.cites.map((id) => byId.get(id) ?? '').join(' '));
        if (decision.supported !== true) {
          failures.push({index, reason: decision.supported === false ? 'the facts it cites do not support it' : 'the facts it cites cannot settle it (score ' + decision.supportScore.toFixed(3) + ')'});
        }
      }
      if (!failures.length) break;
      if (round === rule.maxRewrites) break;
      const rewritten = [...sentences];
      for (const failure of failures) {
        const sentence = sentences[failure.index]!;
        const value = (await generate({messages: rewriteMessages(sentence, failure.reason, byId), schema: {type: 'object', properties: {text: {type: 'string'}}, required: ['text'], additionalProperties: false}, maxTokens: 300})).value;
        rewritten[failure.index] = {text: readRewritten(value, rule), cites: [...sentence.cites]};
      }
      sentences = rewritten;
      session.write({op: 'draft.written', regionId: draftRegion, draftId: rule.draftId, title, audience: draftAudience, ...(rule.variantOf ? {variantOf: rule.variantOf} : {}), sentences, by: producer});
    }
    // R-F22: the decision model's verdict is recorded for every sentence of the version it
    // covers, false included. A sentence still failing is withheld, and the version that held it
    // is checked with that sentence false before the next version is written without it.
    const verdicts = new Map<number, boolean>();
    const withheld = new Set<number>();
    for (const [index, sentence] of sentences.entries()) {
      if (!sentence.cites.length) { withheld.add(index); verdicts.set(index, false); continue; }
      const numbers = unstatedNumbers(sentence.text, sentence.cites, byId);
      if (numbers.length) { withheld.add(index); verdicts.set(index, false); continue; }
      const decision = await checkClaim(model, sentence.text, sentence.cites.map((id) => byId.get(id) ?? '').join(' '));
      if (decision.supported !== true) { withheld.add(index); verdicts.set(index, false); continue; }
      verdicts.set(index, true);
    }
    session.write({op: 'claims.checked', draftId: rule.draftId, sentences: sentences.map((_, index) => ({index, supported: verdicts.get(index) === true})), by: DECISION});
    const final = sentences.filter((_, index) => !withheld.has(index));
    if (!final.length) throw new Error('Draft ' + rule.draftId + ' has no sentence left after its claims were checked; the stage stops rather than write nothing.');
    if (final.length !== sentences.length) {
      session.write({op: 'draft.written', regionId: draftRegion, draftId: rule.draftId, title, audience: draftAudience, ...(rule.variantOf ? {variantOf: rule.variantOf} : {}), sentences: final, by: producer});
      session.write({op: 'claims.checked', draftId: rule.draftId, sentences: final.map((_, index) => ({index, supported: true})), by: DECISION});
    }
    const missing = cites.filter((id) => !citedFacts(final).has(id));
    if (missing.length) throw new Error('Draft ' + rule.draftId + ' must state fact ' + missing.join(', ') + '; it was withheld, so the stage stops.');
    // The title and every audience name are held to the same number rule as a sentence, against
    // the facts the draft as last written cites, so the op the boundary checks is clean.
    const finalCited = [...citedFacts(final)];
    const titleUnstated = unstatedNumbers(title, finalCited, byId);
    if (titleUnstated.length) throw new Error('The title of draft ' + rule.draftId + ' states ' + titleUnstated.join(', ') + ', which no fact the draft cites states; it is never written as it came.');
    const audienceUnstated = draftAudience.flatMap((name) => unstatedNumbers(name, finalCited, byId));
    if (audienceUnstated.length) throw new Error('The audience of draft ' + rule.draftId + ' states ' + audienceUnstated.join(', ') + ', which no fact the draft cites states; it is never written as it came.');
    drafts.push({draftId: rule.draftId, title, audience: [...draftAudience], sentences: final.map((sentence) => ({text: sentence.text, cites: [...sentence.cites]})), supported: final.map(() => true)});
    written.set(rule.draftId, {rule, cites, sentences: final, title});
  }
  const result: CommunicateResult = {facts: settled, drafts, observations, ...(questions.length ? {questions} : {})};
  session.communicates.set(stageId, result);
  return result;
}

export type RuntimeGenerate = (input: {messages: {role: 'system' | 'user' | 'assistant'; content: string}[]; schema: unknown; maxTokens: number}, signal?: AbortSignal) => Promise<{value: unknown; tokens: number}>;

// ------------------------------------------------------- wave 2, W4: the carried examples
//
// The facts of the examples a rep sees (E05 and M06). Each carried item cites exactly one record
// of the population source's object — the source record behind an example, or the record a worked
// example is about — and that record is the item's population member. A fact is the record's own
// words, or, for a worked example, the record's own name beside the class the definition gives it,
// so no model restates a case and no number is invented. The facts join every draft this policy
// writes, after the facts the draft already names.
function carriedExampleFacts(
  session: JobSession,
  policy: Extract<CommunicatePolicy, {kind: 'carried-examples'} | {kind: 'carried-cases'}>,
  tenant: TenantSource,
  tenantId: string,
  carried: ReadonlyMap<string, CarriedPart>,
): SettledFact[] {
  const members = carriedMembers(carried, policy.examples, 'example', tenant, tenantId);
  const labels = new Map<string, string>();
  if (policy.kind === 'carried-cases') {
    const defines = [...session.defines.values()];
    if (defines.length !== 1) throw new Error('A policy that carries its worked examples needs the job\'s own define stage; the job has ' + defines.length + '.');
    for (const rule of defines[0]!.classes) labels.set(rule.classId, rule.label);
  }
  return members.map(({item, record}) => {
    const receipts: Receipt[] = [...item.receipts];
    if (policy.kind === 'carried-examples') {
      const words = String((record as unknown as Record<string, unknown>)[policy.examples.wordsField] ?? '').trim();
      if (!words) throw new Error('The carried example ' + item.itemId + ' has no ' + policy.examples.wordsField + ' to state as a fact.');
      return {factId: item.itemId, text: words, receipts, record: record as unknown as Record<string, unknown>};
    }
    const name = String((record as unknown as Record<string, unknown>).name ?? item.itemId);
    const classId = String(item.value ?? '');
    return {factId: item.itemId, text: name + ' — ' + (labels.get(classId) ?? classId), receipts, record: record as unknown as Record<string, unknown>};
  });
}
