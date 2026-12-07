// First-policy intake: an approved policy pasted with its packet is decided by the
// canonical rule engine, before general composition can invent the values that decide
// it. This module has no evaluator of its own: it decides only whether a request is an
// explicit stated policy over a delimited packet, keeps the operator's own policy text
// and labels, and then returns runSkill's result unchanged.
//
// Contract
//   await applyStatedPolicy({input, call, emit, signal}) ->
//     null                                      not an explicit stated-policy run; the caller
//                                               continues exactly as before
//     {text, object, citations, inlineSources, appliedSkill}
//                                               runSkill's own result, with the prompt-derived
//                                               parent source(s) added so row evidence reopens.
//                                               Its text is already the grouped worklist
//                                               (each outcome with its accounts), so the handoff
//                                               the operator asked for needs no extra line.
//     {text, object: null, citations: [], inlineSources: [], inputRequest: false}
//                                               the policy is explicit but its disposition labels
//                                               cannot be read from the operator's words; the text
//                                               quotes them and asks. Nothing is run or saved.
//
//   input  the parsed POST /api/work body: {prompt, sources, history, previous}
//   call   the same structured-inference adapter runSkill uses
//   emit   status sink only. Never the terminal event, never a skill proposal.
//   signal the request's AbortSignal; an aborted request throws instead of answering.
//   run    the executor: canonical runSkill. A test may inject a recorder here to
//          assert what this module hands over and what it passes back; production
//          always leaves it out.
//
// Labels come from the operator's own clauses ("work …", "hold …", "send … for review").
// Only when that reads fewer than two labels does one bounded selection call run, and
// every label or clause it returns must appear verbatim in the operator's message, or it
// is dropped. The policy instructions are never model-authored. Decisions, precedence,
// blank-cell handling and thresholds belong to runSkill and skill-table.mjs; this module
// does not rewrite a row, guess a field, or interpret a cell.
//
// Nothing from the conversation is used: the policy and the packet are the whole input.

import {runSkill} from './skills.mjs';
import {extractInlineSources, limits, normaliseForMatch, parseDelimitedTable} from './work-object.mjs';

const DISPOSITION = {
  work: 'Work', hold: 'Hold', review: 'Review', approve: 'Approve', reject: 'Reject',
  decline: 'Decline', exclude: 'Exclude', include: 'Include', escalate: 'Escalate', skip: 'Skip',
  defer: 'Defer', deprioritize: 'Deprioritize', prioritize: 'Prioritize', flag: 'Flag',
  block: 'Block', pause: 'Pause', monitor: 'Monitor', watch: 'Watch', archive: 'Archive',
  close: 'Close', qualify: 'Qualify', disqualify: 'Disqualify', triage: 'Triage', park: 'Park'
};
const ROUTING = new Set(['send', 'route', 'hand', 'forward', 'refer', 'pass', 'move']);
const ROUTING_TARGET = {review: 'Review', approval: 'Approval', 'sign-off': 'Sign-off',
  escalation: 'Escalation', 'follow-up': 'Follow-up', triage: 'Triage', audit: 'Audit'};
const POLICY_CUE = /\b(?:approved|policy|policies|criteria|eligibility|exclusions?|dispositions?)\b/i;

const selectSchema = {
  type: 'object',
  properties: {
    labels: {type: 'array', maxItems: 6, items: {type: 'string'}},
    clauses: {type: 'array', maxItems: 6, items: {type: 'string'}}
  },
  required: ['labels', 'clauses'],
  additionalProperties: false
};
const INSTRUCTION_LIMIT = 2000;

const selectSystem = [
  'You read one operator message and select the decision labels it already states.',
  'Copy each label and each clause exactly from the message; never invent, rename, reorder or summarize.',
  'labels: 2 to 6 short labels the operator uses for what to do with a record, most actionable first.',
  'clauses: the operator\'s own sentences that state the rule, copied verbatim.',
  'Return an empty list when the message states no decision labels.'
].join(' ');

export async function applyStatedPolicy({input, call, emit = () => {}, signal, run = runSkill} = {}) {
  if (signal?.aborted) throw cancelled();
  if (!usable(input)) return null;
  const packet = packetOf(input);
  if (!packet) return null;

  const policy = policyOf(packet.instructions);
  let labels = policy.labels;
  let instructions = policy.instructions;
  if (labels.length < 2) {
    // A passive or loosely worded policy ("incomplete records go to review") is still
    // explicit. One bounded selection call, verified against the operator's text.
    if (!POLICY_CUE.test(packet.instructions)) return null;
    const selected = await select({call, text: packet.instructions, signal});
    labels = selected.labels;
    if (instructions.length < 24 && selected.clauses.length) instructions = selected.clauses.join(' ');
  }
  if (!labels.length) return null;
  if (labels.length < 2) return ask(policy, packet.instructions, labels);
  if (instructions.length < 24) {
    return notice('The rule itself was not readable from the message, so nothing was run. State the policy in one '
      + 'sentence and send it again. Nothing was run and nothing was saved.');
  }
  if (instructions.length > INSTRUCTION_LIMIT) {
    return notice('Your policy is longer than ' + INSTRUCTION_LIMIT
      + ' characters, and one run applies at most that. Shorten it and send it again. Nothing was run and nothing was saved.');
  }

  emit({type: 'status', message: 'Reading the stated policy…'});
  // The exact definition runSkill validates and runs is returned with the result, so the
  // operator can review and reuse what already decided these rows. Nothing is saved here.
  const skill = {name: clip(labels.join(' / ') + ' policy', 80), instructions, outcomes: labels};
  const result = await run({
    input: {prompt: input.prompt, sources: packet.sources, history: [], previous: null},
    skill, call, emit, signal
  });
  return {...attach(result, packet), appliedSkill: skill};
}

// ---------------------------------------------------------------------------
// Eligibility and sources.
// ---------------------------------------------------------------------------

function usable(input) {
  if (!input || typeof input !== 'object') return false;
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > limits.prompt) return false;
  if (input.previous != null) return false;
  if (input.sources == null) return true;
  return Array.isArray(input.sources) && input.sources.every((source) => source
    && typeof source.id === 'string' && typeof source.title === 'string' && typeof source.text === 'string');
}

// Rows come only from a delimited export or paste, parsed by the shared parser, so a
// cell keeps its boundaries and dates. Prose is ordinary composition's job.
function packetOf(input) {
  const attached = (input.sources || [])
    .map((source) => ({source, table: parseDelimitedTable(source)}))
    .filter((entry) => entry.table && entry.table.rows.length);
  if (attached.length) return {sources: attached.map((entry) => entry.source), inline: [], instructions: input.prompt};

  const taken = new Set((input.sources || []).map((source) => source.id));
  const inline = [];
  const tables = [];
  const seen = new Set();
  for (const block of pastedBlocks(input.prompt)) {
    if (seen.has(block.text)) continue;
    seen.add(block.text);
    const id = nextId(taken);
    taken.add(id);
    // The block is kept whole: the shared parser is what turns it into cells.
    inline.push({id, title: clip(block.title, limits.sourceTitle), text: block.text});
    tables.push(block.table);
  }
  if (!inline.length) return null;
  let instructions = input.prompt;
  for (const source of inline) instructions = instructions.replace(source.text, '\n');
  return {sources: inline, inline, instructions};
}

function pastedBlocks(prompt) {
  const blocks = [];
  for (const block of extractInlineSources(prompt)) {
    const region = delimitedRegion(block.text);
    if (region) blocks.push({text: region.text, title: block.title, table: region.table});
  }
  // An intro line above the header makes the extractor decline the block; the shared
  // parser still reads the rows from the first line that starts a table.
  for (const paragraph of prompt.split(/\n\s*\n/)) {
    const region = delimitedRegion(paragraph);
    if (region) blocks.push({text: region.text, title: introTitle(paragraph, region), table: region.table});
  }
  return blocks;
}

function delimitedRegion(text) {
  const lines = String(text ?? '').split('\n');
  for (let start = 0; start < lines.length; start += 1) {
    const candidate = lines.slice(start).join('\n').trim();
    if (!candidate) continue;
    const table = parseDelimitedTable({id: 'block', title: 'block', text: candidate});
    if (!table || !table.rows.length || table.header.length < 2) continue;
    if (table.header.some((label) => label.length > 60 || /[.!?]$/.test(label))) continue;
    return {text: candidate, table};
  }
  return null;
}

function introTitle(paragraph, region) {
  const at = paragraph.indexOf(region.text);
  const before = (at > 0 ? paragraph.slice(0, at) : '').split('\n').map((line) => line.trim()).filter(Boolean);
  const lead = before.at(-1) || '';
  return lead.length <= limits.sourceTitle && /:$/.test(lead) && !/\d/.test(lead)
    ? lead.replace(/:$/, '').trim() : 'Pasted in the message';
}

function nextId(taken) {
  for (let index = 1; index < 50; index += 1) {
    const id = index === 1 ? 'message' : 'message-' + index;
    if (!taken.has(id)) return id;
  }
  return 'message-1';
}

// ---------------------------------------------------------------------------
// The policy: the whole paragraph the operator wrote, minus the request around it.
// ---------------------------------------------------------------------------

// A sentence that asks the assistant for something is the request, not the rule.
const REQUEST = /^(?:(?:for|to|as|in)\b[^,.]{0,40},\s*)?(?:please\s+)?(?:give|send|get|show|make|build|create|write|draft|turn|produce|export|reply|tell|list|return|use|apply|i\s+(?:need|want)|we\s+(?:need|want)|can\s+you|could\s+you|would\s+you)\b/i;
// "Send … for review" is a disposition, not a request: a routing target keeps it.
const ROUTES = /\b(?:for|to)\s+(?:a\s+|an\s+|the\s+)?(?:review|approval|sign-off|escalation|follow-up|triage|audit)\b/i;
// "Triage this packet … applied in this order" frames the task around the rules; the
// verb there names the job, not an outcome. Rule clauses below it are the policy.
const PACKET_OBJECT = /\b(?:this|these|that|those|the following|my|our)\s+(?:[A-Za-z0-9_-]+\s+){0,3}(?:packet|export|list|rows?|table|cohort|file|records?|accounts?|spreadsheet|csv|batch)\b/i;
const FRAMING = /\b(?:using|per|according to|applied|apply|triage|process|decide|sort|rank|work through|review)\b/i;
const ORDER_CLAUSE = /\b(?:applied\s+)?in this order\b|\bfollowing order\b/i;
const LABELLED_RULE = /^\s*(?:rule|step|policy|clause|branch)\s+[A-Z0-9]+\s*[:：]/i;
// "Trial export:" introduces the packet; it is not a clause.
const PACKET_LABEL = /^[^:]{1,60}:$/;

// Every sentence that states a rule is kept verbatim, including an exception that
// does not start with a verb ("Otherwise Review if …"). Nothing is dropped for its
// shape, so a policy cannot lose a branch on the way to the engine.
function policyOf(text) {
  const sentences = splitSentences(text).filter((sentence) => !isFraming(sentence) && !PACKET_LABEL.test(sentence));
  const instructions = sentences.join(' ');
  // Explicit "Rule A:/Rule B:" clauses carry the policy; a label word anywhere else in
  // the message (including the framing sentence) does not become an outcome.
  const labelled = sentences.filter((sentence) => LABELLED_RULE.test(sentence));
  const labels = labelsOf((labelled.length ? labelled : sentences).join(' '));
  const clauses = (labels.length
    ? sentences.find((sentence) => new RegExp('\\b' + labels[0] + '\\b', 'i').test(sentence))
    : '') || sentences[0] || '';
  return {instructions, labels, sentences, clauses};
}

function isFraming(sentence) {
  if (REQUEST.test(sentence) && !ROUTES.test(sentence)) return true;
  return PACKET_OBJECT.test(sentence) && (FRAMING.test(sentence) || ORDER_CLAUSE.test(sentence));
}

function splitSentences(text) {
  return String(text).split(/\n+/).flatMap((line) => line.split(/(?<=[.!?;])\s+/))
    .map((sentence) => sentence.trim()).filter(Boolean);
}

// Labels are the operator's own decision words, in the order they appear anywhere in
// the policy: a branch stated as "otherwise Hold" names Hold just as plainly as an
// opening "Hold …" does.
function labelsOf(text) {
  const labels = [];
  for (const match of String(text).matchAll(/[A-Za-z][A-Za-z-]*/g)) {
    const label = DISPOSITION[match[0].toLowerCase()] || ROUTING_TARGET[match[0].toLowerCase()];
    if (!label || labels.some((seen) => seen.toLowerCase() === label.toLowerCase())) continue;
    labels.push(label);
    if (labels.length === 6) break;
  }
  return labels;
}

async function select({call, text, signal}) {
  if (signal?.aborted) throw cancelled();
  const message = await call.complete({
    messages: [{role: 'system', content: selectSystem}, {role: 'user', content: text}],
    schema: selectSchema,
    maxTokens: 240
  }, signal);
  let raw;
  try { raw = JSON.parse(message?.content); } catch { return {labels: [], clauses: []}; }
  const verbatim = (value) => typeof value === 'string' && value.trim().length >= 2
    && normaliseForMatch(text).includes(normaliseForMatch(value));
  const labels = [];
  for (const value of Array.isArray(raw?.labels) ? raw.labels : []) {
    const label = value.trim().replace(/[.;,]+$/, '');
    if (!verbatim(label) || label.length > 60) continue;
    if (labels.some((existing) => existing.toLowerCase() === label.toLowerCase())) continue;
    labels.push(label);
  }
  const clauses = (Array.isArray(raw?.clauses) ? raw.clauses : [])
    .filter(verbatim).sort((left, right) => text.indexOf(left) - text.indexOf(right));
  return {labels: labels.slice(0, 6), clauses};
}

// ---------------------------------------------------------------------------
// The result: runSkill's own rows and text, with the material it read.
// ---------------------------------------------------------------------------

// The reply is runSkill's own grouped worklist (each outcome with its accounts), so a
// person can paste it as the handoff they asked for. This module adds no text of its
// own and never repeats the request.
function attach(result, packet) {
  const known = new Set(result.inlineSources.map((source) => source.id));
  const parents = packet.inline.filter((source) => !known.has(source.id));
  return {
    ...result,
    citations: [...new Set([...result.citations, ...parents.map((source) => source.id)])],
    inlineSources: [...parents, ...result.inlineSources]
  };
}

// A policy this run cannot label is a question for the operator, never a guess: the
// reply quotes their own clause and states that nothing ran.
function ask(policy, text, labels = policy.labels) {
  const quoted = clip((policy.clauses || policy.sentences[0] || text || '').replace(/[.;]+$/, ''), 200);
  const head = labels.length === 1
    ? 'Your policy names one outcome (“' + labels[0] + '”), in the words “' + quoted + '”.'
    : 'This reads as an approved policy, but its outcome labels are not in the message.';
  return notice(head + ' A run needs at least two outcome labels, and I will not invent one. Add the label you use '
    + 'for every other case, in your own words, and send it again. Nothing was run and nothing was saved.');
}

function notice(text) {
  return {text, object: null, citations: [], inlineSources: [], inputRequest: false};
}

function cancelled() {
  const error = new Error('The request was cancelled.');
  error.name = 'AbortError';
  return error;
}

function clip(text, max) {
  const value = typeof text === 'string' ? text : '';
  if (value.length <= max) return value;
  const window = value.slice(0, max);
  const at = Math.max(window.lastIndexOf(' '), window.lastIndexOf('\n'));
  return (at > max * 0.6 ? window.slice(0, at) : window).trim();
}
