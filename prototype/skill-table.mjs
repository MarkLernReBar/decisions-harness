// Compiles an operator-approved rule into an ordered, explicit decision list.
//
// The compiler reads field labels and the approved rule text only. It never reads a
// record, so no customer data reaches the model. The rule is split into numbered
// clauses here; the model selects clause indices and extracts conditions, and this
// module assembles the ordered list, validates every index, operator, threshold and
// outcome, and evaluates it deterministically. Neither rule text nor cell values are
// ever evaluated as code.
//
// Integration: cache one table per identical ordered header set. For each row call
// evaluateDecisionTable(table, cells); on null, explainDecisionGap(table, cells) gives
// the sentence for "Need evidence". Show the applied clauses in result.notes with
// table.description (or describeDecisionTable(table)), one entry per line:
//
//   notes: [...(notes || []), ...table.description]

const OPERATORS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'missing', 'present']);
const NUMERIC_OPERATORS = new Set(['gt', 'gte', 'lt', 'lte']);
const MATCHES = new Set(['all', 'any']);
const NUMERIC_TEXT = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const BOOLEAN_VALUES = new Map([['yes', true], ['true', true], ['y', true], ['no', false], ['false', false], ['n', false]]);

// A clause that says a named field does not establish the outcome must compile as an
// exclusion, never as a condition. This is the guard against a silently partial hard
// rule; it is structural, not a vocabulary of any particular policy.
const EXCLUSION_CUE = /\b(?:(?:do(?:es)?|did)\s+not|never|don['’]t|doesn['’]t|didn['’]t)\s+(?:establish|establishes|established|evidence|evidences|prove|proves|proven|determine|determines|determined|use|uses|used|count|counts|counted)\b|\b(?:irrelevant|ignored?)\b/i;

// A contrast phrase introduces a remark about a field, not a test on it. Only the
// asserted part of a clause is checked for fields that a rule must actually use.
const CONTRAST = /,?\s*(?:even (?:when|if)|regardless of|although|though)\b/i;

function normalise(text) {
  return String(text).replace(/\u200B|\uFEFF/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

// One clause is one independent instruction. Sentence ends, newlines and
// semicolons all separate clauses; a semicolon inside a quoted phrase does not.
// The split keeps the clause's own words in their original order, so a quote can
// still be traced to the approved text.
function clauses(text) {
  const source = String(text);
  const found = [];
  let current = '';
  let quoted = false;
  const push = () => {
    const clause = current.trim();
    if (clause) found.push(clause);
    current = '';
  };
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"') { quoted = !quoted; current += char; continue; }
    if (!quoted && (char === ';' || char === '\n')) { push(); continue; }
    if (!quoted && /[.!?]/.test(char) && (index + 1 === source.length || /\s/.test(source[index + 1]))) {
      current += char;
      push();
      continue;
    }
    current += char;
  }
  push();
  return found;
}

function asserted(text) {
  const at = String(text).search(CONTRAST);
  return at === -1 ? String(text) : String(text).slice(0, at);
}

// Only the text before an exclusion cue names the field being excluded; the words
// after it name the concept that must not be inferred from that field.
function beforeExclusionCue(text) {
  const match = EXCLUSION_CUE.exec(text);
  return match ? String(text).slice(0, match.index) : String(text);
}

function mentions(text, field) {
  const target = normalise(field);
  if (!target) return false;
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^a-z0-9])' + escaped + '([^a-z0-9]|$)', 'i').test(normalise(text));
}

function strip(value) {
  return String(value ?? '').trim();
}

function parseNumber(text) {
  const compact = strip(text).replace(/[$,\s]/g, '');
  if (!compact || !NUMERIC_TEXT.test(compact)) return null;
  const number = Number(compact);
  return Number.isFinite(number) ? number : null;
}

function booleanValue(text) {
  return BOOLEAN_VALUES.has(normalise(text)) ? BOOLEAN_VALUES.get(normalise(text)) : null;
}

function compare(operator, actual, expected) {
  if (operator === 'gt') return actual > expected;
  if (operator === 'gte') return actual >= expected;
  if (operator === 'lt') return actual < expected;
  return actual <= expected;
}

function invalid(message) {
  throw new Error(message);
}

function escapeLabel(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

function validateSkill(skill) {
  if (!skill || typeof skill !== 'object') invalid('skill must be an object');
  const name = typeof skill.name === 'string' ? skill.name.trim() : '';
  if (!name) invalid('skill.name is required');
  if (name.length > 80) invalid('skill.name must be at most 80 characters');
  const instructions = typeof skill.instructions === 'string' ? skill.instructions.trim() : '';
  if (!instructions) invalid('skill.instructions is required');
  if (instructions.length > 2000) invalid('skill.instructions must be at most 2000 characters');
  if (!Array.isArray(skill.outcomes) || skill.outcomes.length < 2 || skill.outcomes.length > 6) {
    invalid('skill.outcomes must contain 2–6 outcomes');
  }
  const outcomes = skill.outcomes.map((outcome) => (typeof outcome === 'string' ? outcome.trim() : ''));
  if (outcomes.some((outcome) => !outcome)) invalid('skill.outcomes must be non-empty strings');
  if (outcomes.some((outcome) => outcome.length > 60)) invalid('each outcome label must be at most 60 characters');
  if (new Set(outcomes).size !== outcomes.length) invalid('skill.outcomes must be distinct');
  return {name, instructions, outcomes};
}

function validateHeaders(headers) {
  if (!Array.isArray(headers) || !headers.length) invalid('headers must be a non-empty array of field labels');
  if (headers.length > 60) invalid('headers contains too many fields');
  const labels = headers.map((header) => (typeof header === 'string' ? header.trim() : ''));
  if (labels.some((label) => !label)) invalid('every field label must be a non-empty string');
  const seen = new Set();
  for (const label of labels) {
    const key = label.toLowerCase();
    if (seen.has(key)) invalid('Duplicate field label "' + label + '"');
    seen.add(key);
  }
  return labels;
}

function compilationSchema(outcomes, clauseCount) {
  return {
    type: 'object',
    properties: {
      rules: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            clause: {type: 'integer'},
            match: {type: 'string', enum: [...MATCHES]},
            outcome: {type: 'string', enum: outcomes},
            conditions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  field: {type: 'integer'},
                  op: {type: 'string', enum: [...OPERATORS]},
                  value: {type: 'string'}
                },
                required: ['field', 'op', 'value'],
                additionalProperties: false
              }
            }
          },
          required: ['clause', 'match', 'outcome', 'conditions'],
          additionalProperties: false
        }
      },
      exclusions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            clause: {type: 'integer'},
            fields: {type: 'array', items: {type: 'integer'}}
          },
          required: ['clause', 'fields'],
          additionalProperties: false
        }
      },
      unrepresented: {type: 'array', items: {type: 'integer'}}
    },
    required: ['rules', 'exclusions', 'unrepresented'],
    additionalProperties: false
  };
}

function compilationMessages(skill, headers, ruleClauses) {
  const labels = headers.map((header, index) => index + ': ' + header).join('\n');
  const numbered = ruleClauses.map((clause, index) => index + ': ' + clause).join('\n');
  return [
    {
      role: 'system',
      content: [
        'You compile one operator-approved decision rule into explicit decision clauses.',
        'You receive field labels and the rule split into numbered clauses. No records are provided, and you must not assume any.',
        'Select clause indices and extract conditions only. Never write clause text, and never invent a field, threshold or outcome.'
      ].join(' ')
    },
    {
      role: 'user',
      content: [
        'Approved outcome labels, in presentation order (this is NOT precedence): ' + JSON.stringify(skill.outcomes),
        'Field labels (index: label):',
        labels,
        'Numbered clauses. Use the index; the exact text is read from here, so do not repeat it:',
        numbered,
        'Return an ordered rule list {rules, exclusions, unrepresented}.',
        'Each rule is {clause, match, outcome, conditions}:',
        '- clause is an index above. match is "all" (every condition must hold) or "any" (at least one). Use "any" when the clause joins alternatives with "or" ("either A or B", "A or B is missing"); "all" there would be stricter than the operator wrote.',
        '- Order rules by precedence; the first matching rule wins. Put an exception before the rules it overrides.',
        '- A branch stated as "otherwise X" is a separate rule with the conditions still in force. It may reuse the same clause index. Example: "If A is No, Work when B is at least 2, otherwise Hold" becomes two rules: [A eq No and B gte 2 -> Work], [A eq No -> Hold].',
        '- An unconditional fallback ("all other records are Clear") is a rule with an empty conditions list, tied to that clause; it must be the last rule.',
        '- Every clause named in a decision must be used by its conditions. Do not use a field a clause says does not establish the outcome.',
        '- Conditions are {field, op, value}. field is the integer index. eq and neq compare text; gt, gte, lt and lte compare numbers; missing and present test whether the cell is blank.',
        '- Use eq for a stated value. Use neq only when the clause says "not" or "other than"; a yes/no neq is treated as the opposite known boolean, never as an unknown value. Write numeric thresholds as plain numbers ("2"). For missing and present, value is an empty string.',
        '- A blank cell is unknown, never zero. Use missing for "unknown", "missing", "not stated" or "blank".',
        '- exclusions lists {clause, fields} for a clause that says a field does not establish the outcome. Do not also use such a clause in rules.',
        '- unrepresented lists a clause index only when it needs a condition no supplied label can carry.',
        '- Use only the approved outcome labels, exactly as written. The first rule does not have to be the first label.',
        'Every clause index must appear in rules, exclusions or unrepresented.'
      ].join('\n')
    }
  ];
}

function validateCondition(condition, {headers, label}) {
  if (!condition || typeof condition !== 'object') invalid(label + ' was not an object');
  const field = condition.field;
  if (!Number.isInteger(field) || field < 0 || field >= headers.length) {
    invalid(label + ': field index ' + JSON.stringify(field) + ' is outside the ' + headers.length + ' supplied field labels');
  }
  const operator = condition.op;
  if (!OPERATORS.has(operator)) invalid(label + ': operator "' + operator + '" is not supported');
  if (typeof condition.value !== 'string') invalid(label + ': value must be a string');
  const value = condition.value.trim();
  if (NUMERIC_OPERATORS.has(operator)) {
    if (!NUMERIC_TEXT.test(value)) invalid(label + ': threshold "' + value + '" for operator "' + operator + '" is not a number');
  } else if (operator === 'missing' || operator === 'present') {
    if (value !== '') invalid(label + ': operator "' + operator + '" takes no value');
  } else if (!value) {
    invalid(label + ': value for "' + operator + '" must be non-empty text');
  } else if (value.length > 120) {
    invalid(label + ': value is too long to be a field value');
  }
  return {field, op: operator, value: operator === 'missing' || operator === 'present' ? '' : value};
}

// Returns null when a clause genuinely cannot be expressed, or a validated table.
// Rules are kept in model order, which is the evaluation order; every rule's quote is
// the exact clause text retrieved here.
function validateCompilation(payload, {skill, headers}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) invalid('the compilation was not a JSON object');
  if (!Array.isArray(payload.rules)) invalid('the compilation did not include a rules list');
  if (!Array.isArray(payload.exclusions)) invalid('the compilation did not include an exclusions list');
  if (!Array.isArray(payload.unrepresented)) invalid('the compilation did not include an unrepresented list');

  const ruleClauses = clauses(skill.instructions);
  const problems = [];
  const add = (message) => problems.push(message);

  const inRange = (index) => Number.isInteger(index) && index >= 0 && index < ruleClauses.length;
  const unrepresented = [];
  payload.unrepresented.forEach((index, position) => {
    if (!inRange(index)) add('unrepresented entry ' + (position + 1) + ': clause index ' + JSON.stringify(index) + ' is outside the ' + ruleClauses.length + ' approved clauses');
    else if (!unrepresented.includes(index)) unrepresented.push(index);
  });

  const used = new Set();
  const rules = [];
  payload.rules.forEach((rule, index) => {
    const label = 'rule ' + (index + 1);
    if (!rule || typeof rule !== 'object') { add(label + ' was not an object'); return; }
    if (!inRange(rule.clause)) { add(label + ': clause index ' + JSON.stringify(rule.clause) + ' is outside the ' + ruleClauses.length + ' approved clauses'); return; }
    const match = rule.match;
    if (!MATCHES.has(match)) { add(label + ': match "' + match + '" must be "all" or "any"'); return; }
    const outcome = typeof rule.outcome === 'string' ? rule.outcome.trim() : '';
    if (!skill.outcomes.includes(outcome)) { add(label + ': outcome "' + outcome + '" is not one of the approved outcomes'); return; }
    if (!Array.isArray(rule.conditions)) { add(label + ': conditions must be an array'); return; }
    if (rule.conditions.length > 8) { add(label + ': too many conditions'); return; }
    const when = [];
    rule.conditions.forEach((condition, position) => {
      try {
        when.push(validateCondition(condition, {headers, label: label + ' condition ' + (position + 1)}));
      } catch (error) {
        add(error.message);
      }
    });
    if (when.length !== rule.conditions.length) return;
    if (!when.length && match !== 'all') { add(label + ': a fallback with no conditions must use match "all"'); return; }
    for (const condition of when) used.add(condition.field);
    const clauseText = ruleClauses[rule.clause];
    // A numeric comparison such as "two or more" is one predicate.
    const alternatives = clauseText.replace(/\b(?:\d+(?:\.\d+)?%?|zero|one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand)\s+or\s+(?:more|fewer|less|higher|lower)\b(?!\s+than\b)/gi, '');
    if (match === 'all' && when.length > 1 && /\bor\b/i.test(alternatives)) {
      add(label + ': clause ' + rule.clause + ' joins alternatives with "or"; use match "any" or write one rule per alternative');
    }
    if (EXCLUSION_CUE.test(clauseText)) {
      add(label + ': clause ' + rule.clause + ' says a field does not establish the outcome, so it must be an exclusion');
    }
    rules.push({clause: rule.clause, match, outcome, quote: clauseText, when});
  });

  const notUsed = [];
  const excludedClauses = new Set();
  payload.exclusions.forEach((entry, index) => {
    const label = 'exclusion ' + (index + 1);
    if (!entry || typeof entry !== 'object') { add(label + ' was not an object'); return; }
    if (!inRange(entry.clause)) { add(label + ': clause index ' + JSON.stringify(entry.clause) + ' is outside the ' + ruleClauses.length + ' approved clauses'); return; }
    if (!Array.isArray(entry.fields) || !entry.fields.length) { add(label + ': fields must be a non-empty array'); return; }
    const clauseText = ruleClauses[entry.clause];
    for (const field of entry.fields) {
      if (!Number.isInteger(field) || field < 0 || field >= headers.length) {
        add(label + ': field index ' + JSON.stringify(field) + ' is outside the ' + headers.length + ' supplied field labels');
        continue;
      }
      if (used.has(field)) add('"' + headers[field] + '" is both used in a decision rule and declared not to establish the outcome');
      notUsed.push({field, quote: clauseText});
    }
    const excludedClaim = beforeExclusionCue(clauseText);
    headers.forEach((header, field) => {
      if (field === 0) return; // the first column is the record key, not a decision field
      if (!mentions(excludedClaim, header)) return;
      if (!entry.fields.includes(field)) add('the clause "' + clauseText + '" names "' + header + '", so it must be listed in fields');
    });
    excludedClauses.add(entry.clause);
  });

  const representedClauses = new Set([
    ...rules.map((rule) => rule.clause),
    ...excludedClauses,
    ...unrepresented
  ]);
  for (let index = 0; index < ruleClauses.length; index += 1) {
    if (!representedClauses.has(index)) add('clause ' + index + ' ("' + ruleClauses[index] + '") is not represented by any rule, exclusion or unrepresented entry');
  }
  for (const index of unrepresented) {
    if (rules.some((rule) => rule.clause === index)) add('clause ' + index + ' is listed as unrepresented, but a rule uses it');
    if (excludedClauses.has(index)) add('clause ' + index + ' is listed as unrepresented, but an exclusion uses it');
  }
  for (const index of excludedClauses) {
    if (rules.some((rule) => rule.clause === index)) add('clause ' + index + ' is listed as an exclusion, but a rule uses it');
  }

  // "otherwise X" is a branch, not decoration. Every outcome a clause names after
  // "otherwise" must have a rule for that same clause, or the compiled list is
  // missing a disposition the operator wrote.
  for (let index = 0; index < ruleClauses.length; index += 1) {
    if (!rules.some((rule) => rule.clause === index)) continue;
    const text = ruleClauses[index];
    for (const outcome of skill.outcomes) {
      const stated = new RegExp('\\botherwise\\b[^;.!?]{0,60}\\b' + escapeLabel(outcome) + '\\b', 'i');
      if (!stated.test(text)) continue;
      if (rules.some((rule) => rule.clause === index && rule.outcome === outcome)) continue;
      add('clause ' + index + ' states "otherwise ' + outcome + '", but no rule for that clause gives ' + outcome);
    }
  }

  rules.forEach((rule, index) => {
    if (!rule.when.length && index !== rules.length - 1) add('rule ' + (index + 1) + ': a clause with no conditions (fallback) must be the final rule');
    const usedInClause = new Set(rules.filter((item) => item.clause === rule.clause)
      .flatMap((item) => item.when.map((condition) => condition.field)));
    const claim = asserted(rule.quote);
    headers.forEach((header, field) => {
      if (field === 0) return; // the first column is the record key, not a decision field
      if (!mentions(claim, header)) return;
      if (usedInClause.has(field)) return;
      add('the clause "' + rule.quote + '" names "' + header + '", but no rule uses it');
    });
  });

  if (problems.length) invalid(problems.join('; '));
  if (unrepresented.length) return null;
  if (!rules.length) return null;

  const table = {
    version: 1,
    name: skill.name,
    instructions: skill.instructions,
    outcomes: [...skill.outcomes],
    headers: [...headers],
    rules: rules.map(({clause, match, outcome, quote, when}) => ({clause, match, outcome, quote, when})),
    notUsed
  };
  table.description = describeDecisionTable(table);
  return table;
}

export async function compileDecisionTable({skill, headers, call, signal} = {}) {
  const approved = validateSkill(skill);
  const labels = validateHeaders(headers);
  if (!call || typeof call.complete !== 'function') invalid('a model call adapter with complete() is required');

  const ruleClauses = clauses(approved.instructions);
  if (!ruleClauses.length) invalid('skill.instructions must contain at least one clause');
  const messages = compilationMessages(approved, labels, ruleClauses);
  const schema = compilationSchema(approved.outcomes, ruleClauses.length);
  let lastProblem = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), {name: 'AbortError'});
    const {content} = await call.complete({messages, schema, maxTokens: 1200}, signal);

    let payload;
    try {
      payload = JSON.parse(String(content ?? '').trim());
    } catch {
      payload = null;
      lastProblem = 'the compilation was not valid JSON';
    }

    if (payload) {
      try {
        // null and a table are both final answers; a thrown problem is retried once.
        return validateCompilation(payload, {skill: approved, headers: labels});
      } catch (error) {
        lastProblem = error.message;
      }
    }

    if (attempt === 1) {
      messages.push({role: 'assistant', content: String(content ?? '').slice(0, 1800)});
      messages.push({
        role: 'user',
        content: 'That compilation was rejected: ' + lastProblem + '. Return a corrected compilation, same schema. ' +
          'Use only the supplied clause indices, field indices and approved outcome labels, and do not add a rule the clause does not contain.'
      });
    }
  }

  throw new Error('The approved rule could not be compiled: ' + lastProblem + '.');
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

function readTable(table, recordCells) {
  if (!table || typeof table !== 'object' || !Array.isArray(table.headers) || !table.headers.length || !Array.isArray(table.rules)) {
    throw new TypeError('a compiled decision table is required');
  }
  if (!Array.isArray(recordCells)) throw new TypeError('recordCells must be an array of cell strings');
  if (recordCells.length > table.headers.length) {
    throw new Error('the row has more cells than the table has fields (' + recordCells.length + ' > ' + table.headers.length + ')');
  }
  return {headers: table.headers, rules: table.rules};
}

function testCondition(condition, raw) {
  const value = strip(raw);
  const present = value !== '';
  if (condition.op === 'missing') return {ok: !present, value: null};
  if (condition.op === 'present') return {ok: present, value: present ? value : null};
  if (condition.op === 'eq' || condition.op === 'neq') {
    // A yes/no comparison uses closed boolean semantics: only a known boolean can
    // satisfy it, so "Maybe" is unknown rather than silently "not Yes".
    const expectedBoolean = booleanValue(condition.value);
    if (expectedBoolean !== null) {
      const observed = present ? booleanValue(value) : null;
      const ok = observed !== null && (condition.op === 'eq' ? observed === expectedBoolean : observed !== expectedBoolean);
      return {ok, value: present ? value : null};
    }
    const same = present && normalise(value) === normalise(condition.value);
    return {ok: condition.op === 'eq' ? same : present && !same, value: present ? value : null};
  }
  // A blank or unreadable cell is unknown; it is never coerced to zero.
  const actual = parseNumber(value);
  return {
    ok: actual !== null && compare(condition.op, actual, Number(condition.value)),
    value: present ? value : null
  };
}

function matchRule(rule, cells) {
  if (!rule.when.length) return {ok: true, matched: []};
  const matched = [];
  for (const condition of rule.when) {
    const outcome = testCondition(condition, cells[condition.field]);
    if (outcome.ok) {
      matched.push({condition, value: outcome.value});
      if (rule.match === 'any') return {ok: true, matched};
    } else if (rule.match !== 'any') {
      return {ok: false, matched: []};
    }
  }
  return {ok: rule.match === 'all', matched};
}

function evidenceFor(table, matched) {
  return matched.map(({condition, value}) => ({
    column: table.headers[condition.field],
    value,
    op: condition.op,
    expected: condition.op === 'missing' || condition.op === 'present' ? condition.op : condition.value
  }));
}

function thresholdWord(operator) {
  if (operator === 'gt') return 'more than';
  if (operator === 'gte') return 'at least';
  if (operator === 'lt') return 'less than';
  return 'at most';
}

function reasonFor(table, rule, matched) {
  const parts = matched.map(({condition, value}) => {
    const header = table.headers[condition.field];
    if (condition.op === 'missing') return header + ' is missing';
    if (condition.op === 'present') return header + ' is present ("' + value + '")';
    if (condition.op === 'eq') return header + ' is "' + value + '"';
    if (condition.op === 'neq') return header + ' is "' + value + '" (not "' + condition.value + '")';
    return header + ' is ' + value + ' (' + thresholdWord(condition.op) + ' ' + condition.value + ')';
  });
  const clause = rule.when.length ? 'the clause' : 'the fallback clause';
  const listed = parts.length ? parts.join('; ') + ' — ' : 'No earlier clause applied — ';
  return listed + clause + ' "' + rule.quote + '" gives ' + rule.outcome + '.';
}

export function evaluateDecisionTable(table, recordCells) {
  const {headers, rules} = readTable(table, recordCells);
  const cells = headers.map((_, index) => strip(recordCells[index]));

  for (const rule of rules) {
    const result = matchRule(rule, cells);
    if (!result.ok) continue;
    return {
      outcome: rule.outcome,
      reason: reasonFor(table, rule, result.matched),
      evidence: evidenceFor(table, result.matched)
    };
  }
  return null;
}

// Called only after evaluateDecisionTable returned null. Names the fields that are
// missing or unreadable, or the values that no approved clause covers.
export function explainDecisionGap(table, recordCells) {
  const {headers, rules} = readTable(table, recordCells);
  const cells = headers.map((_, index) => strip(recordCells[index]));
  const missing = new Set();
  const unreadable = new Set();
  const unmatched = [];

  for (const rule of rules) {
    for (const condition of rule.when) {
      const outcome = testCondition(condition, cells[condition.field]);
      if (outcome.ok) continue;
      const header = headers[condition.field];
      const cell = cells[condition.field];
      if (!cell) missing.add(header);
      else if (NUMERIC_OPERATORS.has(condition.op) && parseNumber(cell) === null) {
        unreadable.add(header + ' ("' + cell + '") is not a number');
      } else {
        unmatched.push(header + ' is "' + cell + '"');
      }
    }
  }

  const parts = [...missing].map((header) => header + ' is missing').concat([...unreadable]);
  const detail = parts.length ? parts.join('; ') : [...new Set(unmatched)].slice(0, 2).join('; ');
  return 'No approved clause decides this record' + (detail ? ': ' + detail : '') + '.';
}

// ---------------------------------------------------------------------------
// Description
// ---------------------------------------------------------------------------

function conditionText(condition, headers) {
  const header = headers[condition.field];
  if (condition.op === 'eq') return header + ' is "' + condition.value + '"';
  if (condition.op === 'neq') return header + ' is not "' + condition.value + '"';
  if (condition.op === 'gt') return header + ' is ' + thresholdWord('gt') + ' ' + condition.value;
  if (condition.op === 'gte') return header + ' is ' + thresholdWord('gte') + ' ' + condition.value;
  if (condition.op === 'lt') return header + ' is ' + thresholdWord('lt') + ' ' + condition.value;
  if (condition.op === 'lte') return header + ' is ' + thresholdWord('lte') + ' ' + condition.value;
  if (condition.op === 'missing') return header + ' is missing';
  return header + ' is present';
}

// Human-readable, generated from the validated conditions rather than from model
// prose. The order is the evaluation order, so the first line is the first exception.
export function describeDecisionTable(table) {
  if (!table || typeof table !== 'object' || !Array.isArray(table.headers) || !Array.isArray(table.rules)) {
    throw new TypeError('a compiled decision table is required');
  }
  const lines = table.rules.map((rule, index) => {
    let when = 'Fallback';
    if (rule.when.length) {
      const body = rule.when.map((condition) => conditionText(condition, table.headers));
      const joined = rule.match === 'any' ? body.join(' or ') : body.join(' and ');
      when = rule.match === 'any' && body.length > 1 ? 'When any of ' + joined : 'When ' + joined;
    }
    return (index + 1) + '. ' + when + ' → ' + rule.outcome + '. Clause: "' + rule.quote + '"';
  });
  for (const entry of table.notUsed || []) {
    lines.push('Not used — ' + table.headers[entry.field] + ': "' + entry.quote + '"');
  }
  return lines;
}
