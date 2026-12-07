// Exact field-dependency handoff for a supplied inventory.
//
// The caller passes the output of keyedRegister, a plain set of records, or a
// source whose consumers are stated as ordinary sentences, plus the operator's
// request. When the request is about one field's dependencies this returns the
// same shape checkedRegister returns, and null otherwise so composeSmall's
// general path owns every other request.
//
// Two source forms are read:
// - rows: pipe-delimited records, usually keyed ("TOK-901 | Route Planner | ...")
// - sentences: one consumer per sentence or line, each carrying an explicit
//   owner and a read statement ("Welcome flow reads onboarding_code, owner CS Ops.")
//
// Field names are recognised by shape, not by a list: dotted paths
// (Order.Channel_Code) and snake_case (onboarding_code) resolve, qualified or
// unqualified. A bare single word and camelCase are deliberately not treated as
// fields, because both appear as ordinary prose far more often than as columns.
//
// Rules enforced here rather than asked of a model:
// - one row per supplied consumer, never dropped
// - every field named by a consumer's read statement is kept (a consumer can
//   read two fields)
// - "No" needs an exclusive read statement ("reads X only", "reads nothing");
//   a missing, absent-inspection or partial read list stays Unknown
// - owners and the exact original sentence are copied from the inventory, never
//   invented, so the reviewer can check each row against its source
// - a recorded read is not a recorded impact: the impact column repeats an
//   explicit impact statement or says the impact is unverified
// - no approval, safety or retirement decision is asserted

const FIELD_TOKEN = /(?<![@\w.])(?:[A-Za-z][A-Za-z0-9]*(?:[._][A-Za-z0-9]+)+)/g;
// Two-part tokens ending in a document suffix or a host suffix are prose, not fields.
const PROSE_SUFFIX = new Set([
  'mjs', 'cjs', 'js', 'jsx', 'ts', 'tsx', 'json', 'jsonl', 'csv', 'tsv', 'md', 'txt', 'py',
  'html', 'css', 'yml', 'yaml', 'toml', 'sql', 'png', 'jpg', 'pdf', 'sh',
  'com', 'org', 'net', 'io', 'co', 'ai', 'dev', 'app', 'gov', 'edu', 'us', 'uk'
]);
const ABBREVIATION = new Set(['e.g', 'i.e', 'vs', 'etc', 'a.m', 'p.m', 'u.s', 'u.k', 'n.a']);
// "maps" is a read statement for an integration consumer ("Partner bridge maps
// onboarding_code to partner_id"); "mapping" as a noun is not, so an
// uninspected mapping stays an absent inspection rather than a read.
const READ_VERB = /\b(?:reads?|uses?|references?|depends?\s+on|consumes?|queries|maps?)\b/i;
const READS_NOTHING = /\b(?:reads?|uses?|references?|depends?\s+on|consumes?|queries)\s+(?:nothing|no\s+(?:other\s+)?fields?|none)\b/i;
const EXCLUSIVE = /\b(?:only|exclusively|solely)\b/i;
// Absence of inspection is its own statement: "no inspected mapping yet",
// "no mapping inspected", "not traced". It is not a negative read.
const INSPECT = '(?:inspect\\w*|verif\\w*|check\\w*|review\\w*|confirm\\w*|audit\\w*|trace\\w*|mapp?\\w*|document\\w*)';
const ABSENT_INSPECTION = new RegExp(
  '\\b(?:no|not|never|without|none)\\b[^.;]{0,40}?\\b' + INSPECT +
  '|\\b' + INSPECT + '\\b[^.;]{0,20}?\\b(?:not|never|pending|missing|absent)\\b',
  'i'
);
const UNKNOWN = new RegExp(
  ABSENT_INSPECTION.source +
  '|\\b(?:not|never)\\s+(?:been\\s+)?(?:inspected|verified|checked|reviewed|confirmed|audited|traced)\\b' +
  '|\\bno\\s+(?:log\\s+|read\\s+|record\\s+|system\\s+)?access\\b' +
  '|\\bunknown\\b|\\bunverified\\b|\\binaccessible\\b|\\bunavailable\\b' +
  '|\\bcannot\\s+(?:be\\s+)?(?:inspect|verify|check|confirm|trace)',
  'i'
);
const NO_APPROVAL = /\bno\s+(?:retirement|change|migration|removal|decommission)\b[^.;]{0,40}?\b(?:approved|authori[sz]ed)\b|\b(?:not|never)\s+(?:approved|authori[sz]ed)\b|\bno\s+approval\b/i;
// Operational impact is its own statement. A read is evidence that a consumer
// touches the field, never that it breaks or survives a change; only an explicit
// impact sentence (or an explicit impact value) is reported as one.
const IMPACT_BREAK = /\b(?:breaks?\b(?!\s+down)|broken\b|fails?\b|failure\b|outage\b|stops?\s+working\b|no\s+longer\s+works?\b|would\s+(?:break|fail)\b)/i;
const IMPACT_NONE = /\b(?:unaffected|no\s+(?:operational\s+)?impact\b(?!\s+(?:assessment|analysis|review|statement|record|study|documentation))|not\s+affected|no\s+effect\b(?!\s+(?:assessment|analysis|review|statement|record))|no\s+change\s+(?:is\s+)?needed|continues?\s+to\s+work|keeps?\s+working|no\s+(?:disruption|downtime|breakage))\b/i;
const IMPACT_NEGATED_BREAK = /\b(?:does\s+not|doesn't|will\s+not|won't|never|no\s+longer)\s+break\b/i;
const IMPACT_UNKNOWN = /\bimpact\b[^.;]{0,40}?\b(?:unknown|unverified|unclear|not\s+(?:stated|assessed|verified|determined|recorded|known))\b|\b(?:unknown|unverified)\s+impact\b/i;
const FIELD_WORD = /\b(?:fields?|schema|column|columns|attribute|dependenc(?:y|ies)|dependency)\b/i;
const RETIRE = /\b(?:retir\w*|deprecat\w*|sunset\w*|decommission\w*|migrat\w*|remov\w*)\b/i;
// Verb forms only, so a row like "migration script" is not read as a change statement.
const CHANGE_VERB = /\b(?:retir(?:e|es|ed|ing)|deprecat(?:e|es|ed|ing)|sunset(?:s|ting)?|decommission(?:s|ed|ing)?|migrat(?:e|es|ed|ing)|remov(?:e|es|ed|ing)|chang(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|drop(?:s|ped|ping)?)\b/gi;
const DEPEND = /\b(?:depend\w*|impact\w*|break\w*|affect\w*|handoff|hand[ -]off|consum\w*)\b/i;
const REFERENCE = /\b(?:references?|referenced\s+by)\b/i;
const READ_ASK = /\breads?\b|\bread\s+by\b/i;

const unique = (values) => [...new Set(values)];
const same = (left, right) => left.toLowerCase() === right.toLowerCase();
// "onboarding_code" and "Order.onboarding_code" name the same leaf under
// different qualifiers. Treating that as a match is safer than calling it a
// clean non-read, but it is never promoted to a confirmed read.
const leafOf = (name) => String(name ?? '').split('.').pop().toLowerCase();
const qualified = (name) => String(name ?? '').includes('.');
const sameField = (left, right) => same(left, right) || (qualified(left) !== qualified(right) && leafOf(left) === leafOf(right));

// Field names by shape: dotted, snake_case or lowerCamel. Single-letter chains
// (U.S), abbreviations (e.g), file names and host names are not field paths.
function fieldTokens(value) {
  const raw = [...String(value ?? '').matchAll(FIELD_TOKEN)].map((match) => match[0]);
  return unique(raw).filter((token) => {
    if (token.length > 96) return false;
    const parts = token.split(/[._]/);
    if (parts.some((part) => !part)) return false;
    if (parts.every((part) => part.length === 1)) return false;
    if (ABBREVIATION.has(token.toLowerCase())) return false;
    if (parts.length === 2 && PROSE_SUFFIX.has(parts[1].toLowerCase())) return false;
    return true;
  });
}

function joinAnd(list) {
  if (list.length <= 1) return list[0] || '';
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
}

function keyOf(value) {
  return String(value ?? '').match(/\b[A-Za-z][A-Za-z0-9_-]{0,22}-\d{1,12}\b/)?.[0] ?? '';
}

// A sentence inventory states one consumer per sentence or line. A consumer is
// recognised by an explicit owner statement plus a read or absent-inspection
// statement, so prose without an owner never becomes a row.
const OWNER_WORD = /\bowner\b/i;

function sentenceUnits(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n+|\s*[•·]\s*|(?<=[.!?])\s+(?=[A-Z0-9"“'(\[])/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function consumerUnits(value) {
  return sentenceUnits(value).filter((sentence) => {
    if (!OWNER_WORD.test(sentence)) return false;
    const owner = ownerOf({}, sentence, []);
    if (!owner || owner === 'Not stated') return false;
    return READ_VERB.test(sentence) || READS_NOTHING.test(sentence) || ABSENT_INSPECTION.test(sentence);
  });
}

// The read statement inside a sentence, so a field mentioned in another clause
// is not counted as a read.
function readClause(text) {
  const source = String(text ?? '');
  const match = READ_VERB.exec(source) || READS_NOTHING.exec(source);
  if (!match) return '';
  const rest = source.slice(match.index);
  const cut = rest.search(/[;]|\bowner\b\s*[:=]?/i);
  return (cut >= 0 ? rest.slice(0, cut) : rest).replace(/[\s,;:.]+$/, '').trim();
}

// The consumer's name is the text before its first clause marker, without a
// leading label ("Here is the inventory: Welcome flow") or a negated predicate
// ("Partner bridge has no inspected mapping").
const AUXILIARY = /\s+\b(?:has|have|had|is|are|was|were|be|been|being|with|without|remains?|stays?|and|but|also)$/i;

function subjectOf(text) {
  const source = String(text ?? '');
  const marks = [];
  for (const pattern of [READ_VERB, /\bowner\b/i, ABSENT_INSPECTION]) {
    const match = source.match(pattern);
    if (match) marks.push(match.index);
  }
  const cut = marks.length ? Math.min(...marks) : source.length;
  let subject = source.slice(0, cut);
  const colon = subject.lastIndexOf(':');
  if (colon >= 0) subject = subject.slice(colon + 1);
  subject = subject.replace(/[\s,;:.–—\-(\[]+$/, '').replace(/^(?:and|also|then|but)\s+/i, '');
  let previous;
  do {
    previous = subject;
    subject = subject.replace(AUXILIARY, '');
  } while (subject && subject !== previous);
  return subject.trim().slice(0, 120);
}

function toList(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return value.flatMap((entry) => (typeof entry === 'string' ? entry.split(/[,;]/) : []));
  if (typeof value === 'string') return value.split(/[,;]/).map((entry) => entry.trim()).filter(Boolean);
  return [];
}

// ---------------------------------------------------------------------------
// Input: keyedRegister output, register objects, or a plain set of records.
// ---------------------------------------------------------------------------

function buildText(entry) {
  const parts = [
    entry.name ?? entry.title ?? entry.artifact,
    entry.type ?? entry.kind ?? entry.system,
    entry.owner ? 'owner ' + entry.owner : '',
    entry.reads ? 'reads ' + toList(entry.reads).join(', ') : '',
    entry.notes ?? entry.note ?? entry.status
  ];
  return parts.filter((part) => typeof part === 'string' && part.trim()).map((part) => part.trim()).join(' | ');
}

function normaliseItem(entry, fallbackSource) {
  if (typeof entry === 'string') {
    const text = entry.trim();
    return {key: keyOf(text), text, source: fallbackSource, owner: undefined, reads: undefined};
  }
  if (!entry || typeof entry !== 'object') return {key: '', text: '', source: fallbackSource};
  const text = String(entry.text ?? entry.row ?? buildText(entry) ?? '').trim();
  return {
    key: String(entry.key ?? entry.id ?? keyOf(text) ?? '').trim(),
    text: text || String(entry.key ?? entry.id ?? ''),
    source: entry.source ?? entry.sourceId ?? entry.sources ?? fallbackSource,
    owner: entry.owner,
    reads: entry.reads,
    impact: entry.impact
  };
}

function readRegisters(input) {
  if (input == null) return [];
  const entries = Array.isArray(input) ? input : [input];
  const registers = [];
  let loose = null;
  for (const entry of entries) {
    if (entry == null) continue;
    const isRegister = typeof entry === 'object' && (Array.isArray(entry.items) || Array.isArray(entry.records));
    if (isRegister) {
      const source = entry.source ?? entry.id;
      const lead = String(entry.lead ?? '').trim();
      const items = (entry.items || entry.records).map((item) => normaliseItem(item, source));
      registers.push({lead, source, items});
    } else {
      // A source whose consumers are stated as sentences expands into one unit
      // per consumer, keeping each exact sentence and the source it came from.
      const object = typeof entry === 'object' && entry != null;
      const sourceLike = object && entry.key == null && typeof entry.text === 'string';
      const declaredSource = object ? (entry.source ?? entry.sourceId) : undefined;
      // A source object identifies itself by id; a plain record only by its own
      // declared source, so one record's id never becomes another's citation.
      const unitSource = declaredSource ?? (object ? entry.id : undefined) ?? loose?.source;
      // Pipe material keeps its row parsing; only pipe-free prose is read as
      // sentences, so a pipe table is never half-parsed.
      const units = sourceLike && !entry.text.includes('|') ? consumerUnits(entry.text) : [];
      if (units.length >= 2) {
        registers.push({
          lead: '',
          source: unitSource,
          items: units.map((text) => ({key: '', text, source: unitSource, form: 'sentence'}))
        });
        continue;
      }
      if (!loose) {
        loose = {lead: '', source: declaredSource, items: []};
        registers.push(loose);
      }
      loose.items.push(normaliseItem(entry, loose.source));
    }
  }
  return registers
    .map((register) => ({...register, items: register.items.filter((item) => item.text && (item.key || item.form === 'sentence'))}))
    .filter((register) => register.items.length);
}

function looksLikeInventory(items) {
  if (items.length < 2) return false;
  const structured = items.filter((item) => {
    // A sentence unit already passed the consumer test: explicit owner plus a
    // read or absent-inspection statement. It counts even when its read names
    // no recognisable field ("reads nothing").
    if (item.form === 'sentence') return true;
    const pipes = (item.text.match(/\|/g) || []).length;
    return pipes >= 2 || (fieldTokens(item.text).length > 0 && /owner|reads?|depend/i.test(item.text));
  });
  return structured.length >= 2 && structured.length * 2 >= items.length;
}

// ---------------------------------------------------------------------------
// Intent and target: one field, named by the task or the inventory.
// ---------------------------------------------------------------------------

function namesTarget(task, target) {
  return fieldTokens(task).some((field) => sameField(field, target));
}

function dependencyTask(task, target) {
  const text = String(task ?? '');
  if (!text.trim()) return false;
  const named = namesTarget(text, target);
  const retire = RETIRE.test(text) && (named || FIELD_WORD.test(text));
  const depend = DEPEND.test(text);
  const reference = REFERENCE.test(text);
  const reads = READ_ASK.test(text) && (named || FIELD_WORD.test(text));
  return retire || depend || reference || reads;
}

function escapePattern(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The keyedRegister contract says a record starts at its key. Everything before
// the first such key is the operator's intent, not row evidence.
function intentPrefix(task, items) {
  const text = String(task ?? '');
  const keys = unique(items.map((item) => item.key).filter(Boolean)).map(escapePattern);
  if (!keys.length) return text;
  // Match keyedRegister: with pipe records, only a key opening a pipe row starts a record.
  const pipe = new RegExp('(?<![A-Za-z0-9_-])(?:' + keys.join('|') + ')(?=\\s*\\|)', 'g');
  const pipeMatch = pipe.exec(text);
  if (pipeMatch) return text.slice(0, pipeMatch.index);
  let cut = text.length;
  for (const key of keys) {
    const pattern = new RegExp('(?<![A-Za-z0-9_-])' + key + '(?=\\s*[|:,]|\\s+[A-Z][a-z])');
    const match = pattern.exec(text);
    if (match && match.index < cut) cut = match.index;
  }
  return text.slice(0, cut);
}

// The field named in the change clause: "retiring Opportunity.Legacy_Status".
// Two fields in one clause is ambiguous, so the caller falls back rather than guess.
function fieldAfterChangeVerb(text, resolve) {
  const source = String(text ?? '');
  let found = null;
  for (const match of source.matchAll(CHANGE_VERB)) {
    const clause = source.slice(match.index + match[0].length).split(/(?:[;|\n]|\.(?=\s|$))\s*/)[0];
    const fields = unique(fieldTokens(clause).map(resolve).filter(Boolean));
    if (!fields.length) continue;
    if (fields.length > 1) return null;
    if (found && !same(found, fields[0])) return null;
    found = fields[0];
  }
  return found;
}

export function readTargetField(task, registers, items, options = {}) {
  const rows = items ?? (registers || []).flatMap((register) => register.items || []);
  const material = unique([
    ...(registers || []).map((register) => register.lead || ''),
    ...rows.map((item) => item.text || '')
  ].flatMap(fieldTokens));
  if (!material.length) return null;
  const resolve = (field) => {
    const exact = material.find((known) => same(known, field));
    if (exact) return exact;
    const near = material.filter((known) => sameField(known, field));
    return near.length === 1 ? near[0] : null;
  };

  const requested = fieldTokens(options.targetField);
  if (requested.length) return requested.map(resolve).find(Boolean) || null;

  // A request can carry its own inventory. Only the text before the first
  // record key is intent; the dotted names after it belong to the rows.
  const intent = intentPrefix(task, rows);
  const stated = fieldAfterChangeVerb(intent, resolve);
  if (stated) return stated;
  const intentFields = unique(fieldTokens(intent).map(resolve).filter(Boolean));
  if (intentFields.length === 1) return intentFields[0];
  if (intentFields.length > 1) return null;

  // A packet written rows-first still states the change in the request.
  const trailing = fieldAfterChangeVerb(task, resolve);
  if (trailing) return trailing;

  const fields = unique(fieldTokens(task));
  const unresolved = fields.filter((field) => !resolve(field));
  if (unresolved.length) return null; // the task names a field this inventory does not have
  const resolved = unique(fields.map(resolve).filter(Boolean));
  if (resolved.length === 1) return resolved[0];
  if (resolved.length > 1) return null;

  const leads = unique((registers || []).flatMap((register) => fieldTokens(register.lead || '')));
  if (leads.length === 1) return leads[0];
  return material.length === 1 ? material[0] : null;
}

// ---------------------------------------------------------------------------
// Row extraction.
// ---------------------------------------------------------------------------

function rowCells(item) {
  let body = String(item.text ?? '').trim();
  const key = String(item.key ?? '');
  if (key && body.startsWith(key)) body = body.slice(key.length);
  body = body.replace(/^\s*[|:;,]\s*/, '');
  const cells = body.split('|')
    .map((part) => part.trim().replace(/^[.;]\s*/, '').replace(/[.;]\s*$/, '').trim())
    .filter(Boolean);
  return cells.length ? cells : body.trim() ? [body.trim()] : [];
}

function isClause(cell) {
  return /^\s*owner\b/i.test(cell) || READ_VERB.test(cell) || READS_NOTHING.test(cell) || UNKNOWN.test(cell);
}

function cleanOwner(value) {
  return String(value ?? '')
    .replace(/^owner\s*[:=]?\s*/i, '')
    .split(/\.\s+(?=(?:reads?|uses?|references?|depends?\s+on|dependency|no\b|not\b))/i)[0]
    // A trailing clause ("owner Platform, per the sample") is not part of the name.
    .split(/,\s+(?=[a-z])/)[0]
    .replace(/\s+/g, ' ')
    .replace(/[.;,\s]+$/, '')
    .trim()
    .slice(0, 120);
}

function ownerOf(item, text, cells) {
  if (item.owner != null && String(item.owner).trim()) return cleanOwner(item.owner);
  const cell = cells.find((entry) => /^\s*owner\b/i.test(entry));
  const match = String(cell || text).match(/\bowner\b\s*[:=]?\s*(.+)$/i);
  const owner = match ? cleanOwner(match[1]) : '';
  return owner || 'Not stated';
}

function unknownReason(cells, text) {
  const cell = cells.find((entry) => UNKNOWN.test(entry));
  const source = cell || String(text).split(/\.\s+/).find((part) => UNKNOWN.test(part)) || '';
  const sentence = String(source).split(/\.\s+/).find((part) => UNKNOWN.test(part)) || String(source);
  return sentence
    .replace(/\s+/g, ' ')
    .replace(/[.;\s]+$/, '')
    .slice(0, 200) || 'the record does not establish a read';
}

function classify(item, target) {
  const text = item.text;
  const sentence = item.form === 'sentence';
  const cells = sentence ? [] : rowCells(item);
  const readText = sentence
    ? readClause(text)
    : cells.filter((cell) => READ_VERB.test(cell) || READS_NOTHING.test(cell)).join(' ');
  const declared = toList(item.reads).flatMap(fieldTokens);
  const claimed = unique([...declared, ...fieldTokens(readText)]);
  const seesTarget = claimed.some((field) => same(field, target));
  // The target named under a different qualifier: neither a confirmed read nor
  // a clean non-read, so it stays Unknown and the spelling stays visible.
  const alias = claimed.find((field) => !same(field, target) && sameField(field, target));
  const uncertain = UNKNOWN.test(text);
  const readsNothing = READS_NOTHING.test(readText || text);
  const exclusive = EXCLUSIVE.test(readText) || readsNothing;

  let reads;
  if (seesTarget) reads = 'Yes';
  else if (alias) reads = 'Unknown';
  else if (exclusive && !uncertain) reads = 'No';
  else reads = 'Unknown';

  const otherFields = claimed.filter((field) => !same(field, target));
  // Only a positive read statement names an additional field. A stray dotted
  // token elsewhere in the row is not evidence of a read.
  const alsoReads = reads === 'Unknown'
    ? (otherFields.length ? otherFields.join(', ') : 'Not established')
    : (otherFields.length ? otherFields.join(', ') + (exclusive ? ' (only)' : '') : 'None stated.');

  let reason = '';
  if (reads === 'Unknown') {
    if (uncertain) reason = unknownReason(cells, text);
    else if (alias) reason = 'it reads ' + alias + ', which may be ' + target + ' under another qualifier';
    else if (otherFields.length) reason = 'it reads ' + joinAnd(otherFields) + ' but the list is not stated as complete';
    else reason = 'the row does not record a read';
  }

  const content = cells.filter((cell) => !isClause(cell));
  const name = sentence ? subjectOf(text) : String(content[0] ?? '').slice(0, 120).trim();
  const type = sentence ? 'Not stated' : (String(content[1] ?? 'Not stated').slice(0, 120).trim() || 'Not stated');
  const display = item.key
    ? (name && name !== item.key ? item.key + ' · ' + name : item.key)
    : (name || 'Unnamed consumer');
  const owner = ownerOf(item, text, cells);
  const sourceRow = text.length > 1000 ? text.slice(0, 999) + '…' : text;
  const impact = impactOf(item, text, reads);

  return {
    key: item.key,
    name,
    owner,
    type,
    reads,
    impact,
    alsoReads,
    otherFields,
    only: exclusive,
    reason,
    display,
    sourceRow,
    sources: unique((Array.isArray(item.source) ? item.source : item.source == null ? [] : [item.source]).map(String))
  };
}

function reference(row) {
  const id = row.key || row.name || 'consumer';
  return row.owner && row.owner !== 'Not stated' ? id + ' (' + row.owner + ')' : id;
}

// The recorded impact, or the absence of one. Reads decide the read column only.
function impactOf(item, text, reads) {
  const declared = String(item.impact ?? '').trim();
  if (declared) {
    if (IMPACT_NONE.test(declared) || IMPACT_NEGATED_BREAK.test(declared)) return 'Unaffected';
    if (IMPACT_BREAK.test(declared)) return 'Breaks';
    if (IMPACT_UNKNOWN.test(declared)) return 'Impact unverified';
  }
  if (IMPACT_NONE.test(text) || IMPACT_NEGATED_BREAK.test(text)) return 'Unaffected';
  if (IMPACT_UNKNOWN.test(text)) return 'Impact unverified';
  if (IMPACT_BREAK.test(text)) return 'Breaks';
  if (reads === 'Yes') return 'Direct dependency; impact unverified';
  if (reads === 'No') return 'No direct read recorded';
  return 'Unknown';
}

function readPhrase(row, target) {
  if (row.reads === 'Yes') return 'reads ' + joinAnd([target, ...row.otherFields]);
  const tail = row.otherFields.length
    ? '; it reads ' + joinAnd(row.otherFields) + (row.only ? ' only' : '')
    : '';
  return 'does not read ' + target + tail;
}

function impactPhrase(row) {
  if (row.impact === 'Breaks') return ' and breaks if it is retired';
  if (row.impact === 'Unaffected') return ' and is stated as unaffected';
  if (row.impact === 'Impact unverified') return '; its impact is recorded as unverified';
  return '; impact not stated';
}

function buildReply(reviewed, target, materialText) {
  const direct = reviewed.filter((row) => row.reads === 'Yes');
  const clear = reviewed.filter((row) => row.reads === 'No');
  const unknown = reviewed.filter((row) => row.reads === 'Unknown');
  const parts = [];

  const known = [...direct, ...clear];
  if (known.length) {
    parts.push(known.map((row) => reference(row) + ' ' + readPhrase(row, target) + impactPhrase(row)).join('. ') + '.');
  } else {
    parts.push('No row confirms a read of ' + target + '.');
  }

  if (unknown.length) {
    parts.push('Not established: ' + unknown.map(reference).join(', ') + '. ' +
      (unknown.length === 1 ? 'Its dependency remains' : 'Their dependencies remain') + ' unknown.');
  }

  if (NO_APPROVAL.test(materialText)) parts.push('The supplied material states that no retirement is approved.');
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Public entry point.
// ---------------------------------------------------------------------------

export function fieldInventory(input, task, options = {}) {
  const registers = readRegisters(input);
  if (!registers.length) return null;
  const items = registers.flatMap((register) => register.items);
  if (items.length > 100) return null;
  if (!looksLikeInventory(items)) return null;

  const target = readTargetField(task, registers, items, options);
  if (!target) return null;
  if (!dependencyTask(task, target)) return null;

  const reviewed = items.map((item) => classify(item, target));
  const readHeader = 'Reads ' + target;
  const fields = [
    'Dependency',
    'Type',
    readHeader.length <= 60 ? readHeader : 'Reads target field',
    'Also reads',
    'If retired',
    'Owner',
    'Reviewer correction',
    'Source row'
  ];

  const rows = reviewed.map((row) => ({
    cells: [
      row.display,
      row.type,
      row.reads,
      row.alsoReads,
      row.impact,
      row.owner,
      '',
      row.sourceRow
    ],
    sources: row.sources
  }));

  const notes = reviewed
    .filter((row) => row.reads === 'Unknown')
    .map((row) => (reference(row) + ' — ' + row.reason + '. Confirm its reads before changing ' + target + '.').slice(0, 400));
  if (!namesTarget(task, target)) {
    notes.push(('Target field ' + target + ' came from the supplied inventory, not the request.').slice(0, 400));
  }
  notes.push('Scope is the supplied inventory only; dependencies outside it were not assessed.');

  const materialText = [task, ...registers.map((register) => register.lead || ''), ...items.map((item) => item.text)].join('\n');

  return {
    targetField: target,
    fields,
    rows,
    // The supplied consumers in source order, so a caller can cite each row's
    // own sentence without re-parsing the material.
    units: items.map((item) => ({key: item.key, text: item.text, source: item.source})),
    reply: buildReply(reviewed, target, materialText),
    notes,
    blocks: [{view: 'table', title: 'Field dependency handoff', fields: [...fields]}]
  };
}
