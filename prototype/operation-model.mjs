// Operation choosing for the canvas library.
//
// An API description can document many reads; the library needs one. This module
// hands the local model the operator's task and the operations the browser has
// ALREADY accepted, and takes back a single id from that list. The result is
// validated against the list, so the model can never introduce an address, a
// method or an operation the description did not document. The input is
// therefore also the whole authority this module has: it never fetches anything.

export class OperationInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'OperationInputError';
    this.status = 400;
  }
}

export const limits = {
  task: 500,
  operations: 40,
  id: 200,
  description: 200,
  maxTokens: 300
};

function text(value) {
  return typeof value === 'string' ? value : '';
}

function plainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/* The single validator for the POST body and for a direct call. */
export function readOperationRequest(raw) {
  if (!plainObject(raw)) throw new OperationInputError('Send the task and the documented operations as a JSON object.');
  const task = text(raw.task).trim();
  if (!task) throw new OperationInputError('Describe what the operator is trying to read.');
  if (task.length > limits.task) throw new OperationInputError('Keep the task to ' + limits.task + ' characters.');
  if (!Array.isArray(raw.operations) || raw.operations.length === 0) {
    throw new OperationInputError('Supply the documented operations to choose from.');
  }
  if (raw.operations.length > limits.operations) {
    throw new OperationInputError('Choose between at most ' + limits.operations + ' documented operations.');
  }
  const seen = new Set();
  const operations = raw.operations.map((entry, index) => {
    if (!plainObject(entry)) throw new OperationInputError('Operation ' + (index + 1) + ' is not an object.');
    const id = text(entry.id).trim();
    if (!id) throw new OperationInputError('Operation ' + (index + 1) + ' needs an id.');
    if (id.length > limits.id) throw new OperationInputError('Keep each operation id to ' + limits.id + ' characters.');
    if (seen.has(id)) throw new OperationInputError('The operation "' + id + '" was supplied twice.');
    seen.add(id);
    const description = text(entry.description).trim().slice(0, limits.description);
    return { id, description };
  });
  return { task, operations };
}

const schema = {
  type: 'object',
  properties: {
    match: { type: 'boolean' },
    id: { type: 'string' }
  },
  required: ['match', 'id'],
  additionalProperties: false
};

const instructions = `You choose one read operation from a published API description for an operator's task.
You receive the task and a list of operations, each with an exact id. Answer match true and the exact id of the single operation that reads the records the task needs.
Prefer an operation that returns a collection of records when the task asks to list, inspect, compare, summarise, export or review records. Choose an operation that returns one record only when the task names that one record.
If no listed operation can serve the task, answer match false with an empty id. Never invent an id, never choose an operation that changes data, and never choose an operation whose parameters the task does not supply.`;

function readAnswer(response, label) {
  const content = text(response && response.content).trim();
  if (!content) throw new Error(label + ' returned nothing.');
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(label + ' did not return JSON.');
  }
  if (!plainObject(parsed) || typeof parsed.match !== 'boolean' || typeof parsed.id !== 'string') {
    throw new Error(label + ' did not return a match and an id.');
  }
  return { match: parsed.match, id: parsed.match ? parsed.id.trim() : '' };
}

const repair = 'That answer named nothing from the supplied list. Answer again with an id copied exactly from the list, or match false with an empty id if none can serve the task.';

/* chooseOperation({input, call, signal}) -> {id}
 *   id is an operation id from input.operations, or '' when nothing fits.
 *   call is the local model adapter: call.complete({messages, schema, maxTokens}, signal).
 *   A model answer outside the list is corrected once; a second one throws. */
export async function chooseOperation({ input, call, signal }) {
  const request = readOperationRequest(input);
  if (request.operations.length === 1) return { id: request.operations[0].id };
  if (!call || typeof call.complete !== 'function') {
    const error = new Error('The operation chooser needs the local model.');
    error.status = 503;
    throw error;
  }

  const ids = new Set(request.operations.map((operation) => operation.id));
  const messages = [
    { role: 'system', content: instructions },
    { role: 'user', content: JSON.stringify(request) }
  ];
  let answer = readAnswer(await call.complete({ messages, schema, maxTokens: limits.maxTokens }, signal), 'The operation chooser');
  if (answer.id && !ids.has(answer.id)) {
    messages.push({ role: 'assistant', content: JSON.stringify(answer) }, { role: 'user', content: repair });
    answer = readAnswer(await call.complete({ messages, schema, maxTokens: limits.maxTokens }, signal), 'The operation chooser');
  }
  if (answer.id && !ids.has(answer.id)) {
    const error = new Error('The local model named an operation that is not documented: ' + answer.id.slice(0, 120));
    error.status = 502;
    throw error;
  }
  return { id: answer.id };
}
