// First-turn intake: one bounded, local decision taken before a cold-start request
// reaches the ordinary composer.
//
// Contract
//   await firstTurn({input, call, signal, emit, sampleJobs}) ->
//     null                     continue ordinary inference (composeSmall / createWorkObject)
//     {text, object:null, citations:[], inlineSources:[], inputRequest:true}
//                              the answer needs business records that were not supplied;
//                              the text says what to paste. The parent keeps the pending
//                              request and runs it once the material is attached.
//     {text, object:null, citations:[], inlineSources:[], inputRequest:false}
//                              grounded help about this workspace and its sample jobs
//
//   input   the parsed POST /api/work body: {prompt, sources, history, previous}
//   call    local structured inference for intake and, when requested, a paragraph of advice
//   signal  AbortSignal from the request
//   emit    status sink; one status event is emitted before the model call
//   sampleJobs  optional override of the sample-button titles named in a sample reply
//
// The model decides one of four needs. Two checks it cannot invent its way past tighten
// that decision: an inline claim needs material actually present in the request, and a
// claim to need records is dropped when the request already carries its own figures.
// Nothing here makes a network call of its own, and every returned sentence is fixed
// text — nothing the classifier wrote is copied into a reply.
//
// A failed classifier is never treated as "carry on": a dead model propagates at once,
// an unreadable answer gets one repair attempt, then propagates. Continuing there is
// exactly how unsourced business records get composed.
//
// Out of scope by design: attached sources, a previous object, or rows pasted into the
// message go straight to the ordinary paths, which already extract and ground them.
import {normaliseForMatch} from './work-object.mjs';

// The worked samples the first screen ships, under its "Try with sample data" group.
export const SAMPLE_JOBS = ['Triage inbound leads', 'Model a delayed hire', 'Draft a launch brief'];

const helpTopics = ['capabilities', 'sample', 'data-boundary'];

// Asked for in operator terms, per kind of record the request needs.
const material = {
  deals: ['deals', 'the deal or account name, previous and current close dates, and when each change was recorded'],
  leads: ['leads', 'the company, contact, source and the date each lead came in'],
  renewals: ['renewals', 'the account, renewal date, amount and owner'],
  hires: ['headcount', 'the role, planned and revised start dates, and the monthly capacity'],
  briefs: ['notes or briefs', 'the note, brief or call record behind it, with the people, dates and decisions it carries'],
  other: ['business records', 'the rows this is about, with their names, dates and amounts']
};

const schema = {
  type: 'object',
  properties: {
    need: {type: 'string', enum: ['inline', 'request', 'help', 'general']},
    kind: {type: 'string', enum: Object.keys(material)},
    facts: {type: 'array', maxItems: 4, items: {type: 'string'}},
    helpTopic: {type: 'string', enum: helpTopics}
  },
  required: ['need', 'kind', 'facts', 'helpTopic'],
  additionalProperties: false
};

const instructions = [
  'You decide what one request from a workspace operator needs, before any answer is written.',
  'This intake runs when the request has no source records. Operators can attach or paste records, or connect a supported source. Do not assume the current request has any business records it does not contain.',
  'Choose exactly one need:',
  'inline — the request itself already states the values, rows or note the answer rests on. Amounts, dates or lines written into the request are inline material even when a table, comparison or memo about them is requested.',
  'request — answering needs business records (deals, accounts, opportunities, tickets, invoices, people, dates) that the request does not contain.',
  'help — the request asks about this workspace itself: what it can do, how to use it, which sample to try, or what happens to data the operator shares. help is never about the operator\'s own work.',
  'general — the request is conceptual ("what is a slipped deal?"), hypothetical, a creative draft, a blank template or structure, general knowledge, or explicitly not about our records.',
  'A company, person, column, identifier or time window named inside a question is not a fact. "Which of our deals slipped this week?" names no deals. Only text that states a value or an event supplies a fact.',
  'help is only for questions about the workspace itself: "what can I do here", "how do I use this", "which sample should I try", "where does my data go".',
  'A request that refers to material it has not supplied ("the note from Tuesday", "my leads", "last quarter") needs request, not help and not an invented draft. A memo, brief, email, plan or handoff about the operator\'s own work is request when its facts are not in the request.',
  'kind: for need request, the records it needs: deals, leads, renewals, hires, briefs, or other.',
  'facts: copy up to 4 short passages from the request exactly as written that an answer would rely on. Never add a name, number or value that is not in the request. Use an empty list when the request states nothing.',
  'helpTopic: when need is help, capabilities, sample or data-boundary; otherwise capabilities.',
  'Return JSON only.'
].join('\n');

function statesDatum(text) {
  return /\b(?:was|were|is due|owns|signed|approved|confirmed|moved (?:from|to|on)|planned at|came in at|costs?|spent)\b/i.test(text)
    || /(?:^|[;\n])\s*[\w -]+:\s*[$€£]?\d/m.test(text);
}

function statesSeveralAmounts(text) {
  const amounts = text.match(/[$€£]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:%|k\b|usd|eur|gbp)/gi) || [];
  return statesDatum(text) && new Set(amounts.map(amount => amount.replace(/\s+/g, '').toLowerCase())).size >= 2;
}

function hasPastedRows(text) {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  return ['|', '\t', ','].some(separator => {
    const widths = lines.map(line => line.split(separator).map(cell => cell.trim()).filter(Boolean).length);
    return widths.some((width, index) => width >= (separator === ',' ? 3 : 2) && widths[index + 1] === width);
  });
}

function requestReply(kind) {
  const [noun, fields] = material[kind] || material.other;
  return 'This request has no source records for ' + noun + '. Paste ' + fields
    + ', and it will build this from those rows.';
}

function helpReply(helpTopic, sampleJobs) {
  const jobs = (Array.isArray(sampleJobs) ? sampleJobs : []).filter(Boolean);
  const list = !jobs.length ? 'its worked jobs'
    : jobs.length === 1 ? jobs[0]
      : jobs.slice(0, -1).join(', ') + ' or ' + jobs.at(-1);
  if (helpTopic === 'sample') {
    return 'Use Try with sample data at the top of the screen: ' + list + '. Each runs a worked job you can edit, trace each '
      + 'line to its record and export, and Attach or Paste adds your own material.';
  }
  if (helpTopic === 'data-boundary') {
    return 'Your models run locally and approved connections read from the source you choose, while attachments and results stay in your '
      + 'browser workspace. To try it before using company records, use Try with sample data — ' + list + '.';
  }
  return 'The models run locally on records you Attach or Paste or read through Connections & memory. Try with sample data has worked jobs — ' + list
    + '.';
}

// A dead model is propagated at once; an unreadable answer gets one repair attempt.
async function classify(prompt, {call, signal, emit}) {
  if (signal?.aborted) throw Error('The request was cancelled.');
  emit({type: 'status', message: 'Checking what this request needs…'});
  const messages = [{role: 'system', content: instructions}, {role: 'user', content: prompt}];
  let failure;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response;
    try {
      response = await call.complete({messages, schema, maxTokens: 240}, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw Error('The intake check could not run. ' + (error?.message || ''));
    }
    let decision = null;
    try {
      decision = JSON.parse(response?.content);
    } catch {
      decision = null;
    }
    if (decision && schema.properties.need.enum.includes(decision.need) && Array.isArray(decision.facts)) {
      return decision;
    }
    failure = Error('The intake decision did not match its schema.');
    messages.push({role: 'user', content: 'Return only the JSON object with need, kind, facts and helpTopic. No prose.'});
  }
  throw Error('The intake check could not decide this request. ' + (failure?.message || ''));
}

function isAdviceQuestion(prompt) {
  if (/\b(?:here|this (?:workspace|app|tool)|(?:make|give|build|create|write|draft|show) (?:me |us )?(?:an? |the )?(?:table|brief|template|diagram|plan|memo|list|schema))\b/i.test(prompt)) return false;
  return /\b(?:how (?:should|would|can) (?:I|we) (?:model|structure|design|attribute|represent)|how should .+ be (?:modeled|modelled|structured)|what signals? would (?:tell|indicate|suggest))\b/i.test(prompt);
}

async function answerAdvice(prompt, call, signal, emit) {
  emit({type: 'status', message: 'Working through your question…'});
  const {content} = await call.complete({
    messages: [
      {role:'system', content:'Answer the operational design question directly in a short paragraph. Offer advice, using only the described situation for facts. Separate what is known from what should be verified. Do not make up records, quantities, sources or policies.'},
      {role:'user', content:prompt}
    ],
    schema:{type:'object',properties:{answer:{type:'string'}},required:['answer'],additionalProperties:false},
    maxTokens:320
  }, signal);
  const answer = JSON.parse(content).answer;
  if (typeof answer !== 'string' || !answer.trim()) throw Error('The local model returned no advice.');
  return {text:answer.trim(), object:null, citations:[], inlineSources:[], inputRequest:false};
}
export function decideNeed(prompt, decision) {
  const facts = (Array.isArray(decision.facts) ? decision.facts : [])
    .filter((fact) => typeof fact === 'string' && fact.trim().length >= 2)
    .map((fact) => fact.trim());
  if (['help', 'inline', 'general'].includes(decision.need) && isAdviceQuestion(prompt)) return 'advice';
  if (decision.need === 'inline') {
    if (!statesDatum(prompt) && !hasPastedRows(prompt)) return 'request';
    const located = facts.filter((fact) => normaliseForMatch(prompt).includes(normaliseForMatch(fact)));
    if (facts.length && !located.length) return 'request';
    return 'inline';
  }
  return decision.need;
}

export async function firstTurn({input, call, signal, emit = () => {}, sampleJobs = SAMPLE_JOBS}) {
  const prompt = typeof input?.prompt === 'string' ? input.prompt : '';
  if (!prompt.trim()) return null;
  if (input.sources?.length || input.previous) return null;
  if (hasPastedRows(prompt)) return null;

  const decision = await classify(prompt, {call, signal, emit});
  const need = decideNeed(prompt, decision);
  if (need === 'advice') return answerAdvice(prompt, call, signal, emit);
  if (need === 'inline' || need === 'general') return null;
  if (need === 'request' && statesSeveralAmounts(prompt)) return null;
  const result = {object: null, citations: [], inlineSources: []};
  if (need === 'help') {
    const helpTopic = helpTopics.includes(decision.helpTopic) ? decision.helpTopic : 'capabilities';
    return {...result, text: helpReply(helpTopic, sampleJobs), inputRequest: false};
  }
  return {...result, text: requestReply(decision.kind), inputRequest: true};
}
