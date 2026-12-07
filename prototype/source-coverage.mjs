// Partial evidence work objects for an incomplete linked read.
//
// The browser sends the request's source material once, in `payload.sources`, each with
// an immutable id, title and text. Connector/skill reads also leave small coverage notes:
//
//   {kind: 'truncated'|'unavailable'|'fields-missing'|'limit',
//    id?: definition id, reason?: string, message: string, repair?: string}
//
// A note says what is missing; it never carries rows, a header or a second copy of the
// source. This module reads those notes, parses the supplied sources with the same
// delimited-table parser the workspace uses, and projects the material that actually
// arrived into one work object that states in its own title and notes that it is partial.
//
// Contract
//   readCoverage(raw) ->
//     {notes, blocking, counts}                the typed boundary: the notes as read, whether
//                                              the report is incomplete, and per-kind counts.
//                                              Every note kind is incomplete, including
//                                              `fields-missing`: a rule can depend on a field a
//                                              record does not carry, so the gap blocks a
//                                              complete result exactly as a missing row does.
//                                              The route decides what to do with it; this
//                                              module never decides whether a skill runs.
//     throws WorkInputError                    a shape this module cannot read is reported, not
//                                              coerced into something that looks complete.
//
//   coverageResult(input, notes) ->
//     null                                     no coverage note at all (the existing path owns
//                                              the request), or no record row is available, so
//                                              the route refuses rather than approving blank.
//     {text, object, citations, inlineSources}  an explicitly partial evidence object: the
//                                              actual rows and cells from the supplied sources,
//                                              each note's exact kind, message and repair hint,
//                                              the source column coverage, the
//                                              included-versus-present counts, and one inline
//                                              snapshot per source.
//
//   input  the parsed POST /api/work body: {prompt, sources, history, previous}
//   notes  the summary notes above, as a list or {notes: [...]}
//
// What this holds, structurally rather than by asking a model:
// - every cell is copied from a supplied source, or is that source's own title;
// - no cell is authored, so no approval, decision or disposition can be asserted that the
//   supplied material does not state;
// - every row cites the immutable source id it came from, and that id is in inlineSources,
//   so saved evidence reopens against its own snapshot and not against a newer one;
// - the whole source text is the inline snapshot even when the object shows fewer rows
//   than the work-object limit allows (limits.rows).
//
// It reads nothing else: no files, no environment, no process credentials, no network.

import {WorkInputError, limits, parseDelimitedTable, validateWorkObject} from './work-object.mjs';

export const coverageLimits = {
  // A note is a UI hint; a request with more than the work object's own note budget is a
  // caller bug, not a more complete answer.
  notes: limits.notes,
  // Prose is shown as exact excerpts, enough to see what a source says. The object is
  // evidence, not a transcript, and the whole text stays available as an inline source.
  excerptChars: 700,
  excerptRows: 20
};

const noteKinds = ['truncated', 'unavailable', 'fields-missing', 'limit'];

const kindLabels = {
  truncated: 'A truncated linked source',
  unavailable: 'An unavailable linked source',
  limit: 'A linked source at its read limit',
  'fields-missing': 'A linked source with missing fields'
};

function clip(text, max) {
  const value = String(text ?? '');
  return value.length <= max ? value : value.slice(0, max);
}

function plural(count, one, many) {
  return count === 1 ? one : many;
}

function at(index, what) {
  return 'Coverage note ' + (index + 1) + ' ' + what;
}

function optionalText(value, label, index) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new WorkInputError(at(index, label) + ' must be text.');
  return value.trim();
}

// ---------------------------------------------------------------------------
// Typed boundary.
// ---------------------------------------------------------------------------

function readNote(entry, index) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new WorkInputError('Coverage note ' + (index + 1) + ' is not a record.');
  }
  if (typeof entry.kind !== 'string' || !noteKinds.includes(entry.kind)) {
    throw new WorkInputError(at(index, 'kind') + ' must be one of ' + noteKinds.join(', ') + '.');
  }
  if (typeof entry.message !== 'string') {
    throw new WorkInputError(at(index, 'message') + ' must be text.');
  }
  const id = optionalText(entry.id, 'id', index);
  if (id.length > 120) throw new WorkInputError(at(index, 'id') + ' is longer than 120 characters.');
  return {
    kind: entry.kind,
    id,
    reason: optionalText(entry.reason, 'reason', index),
    message: entry.message.trim(),
    repair: optionalText(entry.repair, 'repair', index),
    // Every kind is incomplete. A rule may depend on a field a record does not carry, which
    // is as disqualifying as a row that never arrived.
    blocking: true
  };
}

export function readCoverage(raw) {
  let list;
  if (raw == null) list = [];
  else if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'object' && Array.isArray(raw.notes)) list = raw.notes;
  else throw new WorkInputError('Coverage must be a list of notes or {notes: [...]}.');
  if (list.length > coverageLimits.notes) {
    throw new WorkInputError('Coverage carries more than ' + coverageLimits.notes + ' notes.');
  }
  const notes = list.map(readNote);
  const count = (kind) => notes.filter((note) => note.kind === kind).length;
  return {
    notes,
    blocking: notes.some((note) => note.blocking),
    counts: {
      total: notes.length,
      unavailable: count('unavailable'),
      truncated: count('truncated'),
      limit: count('limit'),
      fieldsMissing: count('fields-missing')
    }
  };
}

// ---------------------------------------------------------------------------
// Projection. Actual cells from the supplied sources, nothing authored.
// ---------------------------------------------------------------------------

function suppliedSources(input) {
  if (input == null || typeof input !== 'object') throw new WorkInputError('coverageResult needs the parsed work request.');
  const sources = input.sources == null ? [] : input.sources;
  if (!Array.isArray(sources)) throw new WorkInputError('coverageResult needs input.sources to be a list.');
  const seen = new Set();
  return sources.map((source) => {
    if (source === null || typeof source !== 'object' || typeof source.id !== 'string'
      || typeof source.title !== 'string' || typeof source.text !== 'string') {
      throw new WorkInputError('coverageResult needs each supplied source to carry id, title and text.');
    }
    if (seen.has(source.id)) throw new WorkInputError('Supplied source id “' + source.id + '” is used twice.');
    seen.add(source.id);
    // The workspace keeps only id, title and text on a source, so a memory or note is
    // labelled by its own title. When a caller does pass a kind through, it is kept.
    const kind = typeof source.kind === 'string' && source.kind.trim() ? source.kind.trim().toLowerCase() : '';
    return {id: source.id, kind, title: source.title, text: source.text};
  });
}

function uniqueFieldName(base, taken) {
  const name = clip(base, limits.field).trim() || 'column';
  let candidate = name;
  let suffix = 2;
  while (taken.has(candidate.toLowerCase())) {
    const tail = ' ' + suffix;
    candidate = clip(name, limits.field - tail.length) + tail;
    suffix += 1;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

// A prose source is shown as exact excerpts of its own text, never a rewrite. Each excerpt
// is a contiguous slice of the source, so a reader can find it in the original.
function excerpts(text) {
  const pieces = [];
  let rest = text;
  while (rest.length && pieces.length < coverageLimits.excerptRows) {
    let cut = coverageLimits.excerptChars;
    if (rest.length > cut) {
      const atBreak = rest.lastIndexOf('\n', cut);
      if (atBreak > coverageLimits.excerptChars / 2) cut = atBreak;
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) pieces.push(piece);
    rest = rest.slice(cut);
  }
  return pieces;
}

function provenance(source) {
  return source.kind ? clip(source.title, limits.cell - 20) + ' (' + clip(source.kind, 20) + ')' : clip(source.title, limits.cell);
}

function project(sources) {
  const entries = sources.map((source) => ({source, table: parseDelimitedTable(source)}));
  const recordTables = entries.filter((entry) => entry.table);
  const prose = entries.filter((entry) => !entry.table && entry.source.text.trim());

  // Column names come from the sources in the order they were supplied, merged
  // case-insensitively so two exports that both say "Account" share one field. The two
  // provenance columns are appended after the real ones, so a source column named
  // "Source" keeps its own name and is not confused with the evidence column.
  const taken = new Set();
  const recordFields = [];
  const byHeader = new Map();
  const dropped = [];
  const maxRecordFields = limits.fields - (prose.length ? 2 : 1);
  for (const entry of recordTables) {
    entry.indexes = entry.table.header.map((header) => {
      const key = header.trim().toLowerCase();
      if (!key) return -1;
      if (byHeader.has(key)) return byHeader.get(key);
      if (recordFields.length >= maxRecordFields) return -2;
      const field = uniqueFieldName(header.trim(), taken);
      byHeader.set(key, recordFields.length);
      recordFields.push(field);
      return recordFields.length - 1;
    });
    // A column that does not fit is named in the notes so the loss is visible.
    entry.table.header.forEach((header, position) => {
      if (entry.indexes[position] === -2 && !dropped.includes(header.trim())) dropped.push(header.trim());
    });
  }

  const fields = [...recordFields];
  if (prose.length) fields.push(uniqueFieldName('Source excerpt', taken));
  fields.push(uniqueFieldName('Evidence source', taken));

  const rows = [];
  const inline = [];
  const counts = [];
  let clippedCells = 0;
  let raggedRows = 0;
  let recordRows = 0;
  let excerptRows = 0;
  let suppliedRows = 0;

  const put = (cells, sourceId) => {
    if (rows.length >= limits.rows) return false;
    rows.push({cells, sources: [sourceId]});
    return true;
  };

  for (const entry of recordTables) {
    const source = entry.source;
    inline.push(source);
    suppliedRows += entry.table.rows.length;
    // The shared parser already drops cells beyond the header width; it reports each one,
    // so the loss is named here rather than vanishing with the row.
    raggedRows += entry.table.ragged.length;
    let included = 0;
    let overLimit = 0;
    for (const row of entry.table.rows) {
      const cells = recordFields.map(() => '');
      entry.indexes.forEach((position, column) => {
        if (position < 0) return;
        const value = String(row.cells[column] ?? '');
        if (value.length > limits.cell) clippedCells += 1;
        cells[position] = clip(value, limits.cell);
      });
      if (prose.length) cells.push('');
      cells.push(provenance(source));
      if (!put(cells, source.id)) { overLimit += 1; continue; }
      included += 1;
      recordRows += 1;
    }
    counts.push({source, table: entry.table, supplied: entry.table.rows.length, included, overLimit, prose: false});
  }

  for (const entry of prose) {
    const source = entry.source;
    inline.push(source);
    let included = 0;
    let overLimit = 0;
    for (const piece of excerpts(source.text)) {
      const cells = recordFields.map(() => '');
      cells.push(clip(piece, limits.cell));
      cells.push(provenance(source));
      if (!put(cells, source.id)) { overLimit += 1; continue; }
      included += 1;
      excerptRows += 1;
    }
    counts.push({source, supplied: 0, included, overLimit, prose: true});
  }

  return {fields, rows, inline, counts, clippedCells, raggedRows, dropped, recordRows, excerptRows, suppliedRows};
}

// ---------------------------------------------------------------------------
// Public entry point.
// ---------------------------------------------------------------------------

function noteName(note, sources) {
  const match = note.id ? sources.find((source) => source.id === note.id) : null;
  if (match) return match.title;
  return note.id || kindLabels[note.kind];
}

// A provided message is quoted as it came; a missing full stop is added, an existing one
// is not doubled.
function sentence(message) {
  return /[.!?]$/.test(message) ? message : message + '.';
}

// The exact note kind leads the line, so the route and the reader see the machine value
// rather than a paraphrase of it.
function noteSentence(note, sources) {
  const lead = '[' + note.kind + '] “' + noteName(note, sources) + '”';
  const message = sentence(note.message || 'no message was provided');
  if (note.kind === 'unavailable') return lead + ' could not be read: ' + message + ' Its rows are not in this object.';
  if (note.kind === 'truncated') return lead + ' was truncated: ' + message + ' Only the rows that arrived are shown.';
  if (note.kind === 'limit') return lead + ' reached its read limit: ' + message + ' Only the rows that arrived are shown.';
  return lead + ' does not carry every field the request needs: ' + message + ' Those cells are blank.';
}

function columnCoverage(entries) {
  const parts = [];
  let omitted = 0;
  for (const entry of entries) {
    const piece = clip('“' + entry.source.title + '”: ' + entry.table.header.join(', '), 150);
    if (('Column coverage — ' + [...parts, piece].join('; ')).length > 380) { omitted += 1; continue; }
    parts.push(piece);
  }
  if (!parts.length) return '';
  return 'Column coverage — ' + parts.join('; ') + '.'
    + (omitted ? ' ' + omitted + ' more ' + plural(omitted, 'source is', 'sources are') + ' not listed; each full source is attached.' : '');
}

export function coverageResult(input, rawNotes) {
  const coverage = readCoverage(rawNotes);
  // Existing successes are untouched: a request with no coverage note is owned by the
  // ordinary path. Every note kind blocks, so the route sees one decision point.
  if (!coverage.blocking) return null;

  const sources = suppliedSources(input);
  const projection = project(sources);
  // No record row means there is no independent work to carry. The route refuses the
  // rule rather than running it against a blank report.
  if (!projection.rows.length || !projection.recordRows) return null;

  const notes = [];
  const push = (note) => {
    if (notes.length < limits.notes) notes.push(clip(note, limits.note));
  };

  for (const note of coverage.notes) push(noteSentence(note, sources));
  for (const note of coverage.notes) {
    if (note.repair) push('Suggested repair: ' + sentence(note.repair));
  }

  const includedRows = projection.counts.reduce((total, entry) => total + entry.included, 0);
  if (includedRows < projection.suppliedRows) {
    push('This object holds ' + includedRows + ' of ' + projection.suppliedRows
      + ' rows present in the supplied sources; the ' + limits.rows
      + '-row work-object limit is the reason the rest are not shown, and each full source is attached as evidence.');
  } else {
    push('This object holds all ' + projection.suppliedRows + ' '
      + plural(projection.suppliedRows, 'row', 'rows') + ' present in the supplied sources.');
  }
  // Which source lost rows, not just the total: a second export can arrive with nothing
  // left in the object budget, and the reader needs to know that was the limit and not
  // the read.
  for (const entry of projection.counts) {
    if (entry.prose || entry.included >= entry.supplied) continue;
    push('“' + entry.source.title + '” supplied ' + entry.supplied + ' '
      + plural(entry.supplied, 'row', 'rows') + ' and ' + entry.included + ' '
      + plural(entry.included, 'is', 'are') + ' shown in this object.');
  }
  // What each source actually carried, as its own header names, so a missing field is
  // visible next to the columns that did arrive. The column names are the source's, not the
  // merged field names the object uses.
  const columns = columnCoverage(projection.counts.filter((entry) => !entry.prose));
  if (columns) push(columns);
  if (projection.dropped.length) {
    push('Columns not shown: ' + projection.dropped.map((name) => '“' + name + '”').join(', ') + '.');
  }
  if (projection.raggedRows) {
    push(projection.raggedRows + ' ' + plural(projection.raggedRows, 'row', 'rows')
      + ' had more cells than their column names; the extra cells are not shown and the full source is attached.');
  }
  if (projection.clippedCells) {
    push(projection.clippedCells + ' cell ' + plural(projection.clippedCells, 'value is', 'values are')
      + ' longer than ' + limits.cell + ' characters and are clipped; the full source is attached.');
  }
  if (input && input.previous != null) {
    push('An earlier object was not carried into this partial result; it is rebuilt from the sources supplied with this request.');
  }
  push('Every cell is copied from a supplied source. No approval, decision or disposition is asserted.');

  const object = validateWorkObject({
    title: clip('Partial evidence: ' + coverage.counts.total + ' '
      + plural(coverage.counts.total, 'coverage note blocks', 'coverage notes block')
      + ' a complete result', limits.title),
    kind: 'Partial evidence',
    fields: projection.fields,
    rows: projection.rows,
    notes: [...new Set(notes)].slice(0, limits.notes),
    blocks: [{view: 'table', title: 'Partial evidence', fields: [...projection.fields]}]
  });

  const text = [
    'Partial evidence: this request is not complete.',
    'The object holds ' + includedRows + ' of ' + projection.suppliedRows + ' '
      + plural(projection.suppliedRows, 'row', 'rows') + ' present in the supplied sources'
      + (projection.excerptRows ? ' plus ' + projection.excerptRows + ' ' + plural(projection.excerptRows, 'excerpt', 'excerpts') : '') + '.',
    ...coverage.notes.map((note) => noteSentence(note, sources)),
    'Every cell is copied from a supplied source. No approval, decision or disposition is asserted.'
  ].join(' ');

  const inlineSources = [];
  const seen = new Set();
  for (const source of projection.inline) {
    if (seen.has(source.id)) continue;
    seen.add(source.id);
    inlineSources.push({id: source.id, title: clip(source.title, limits.sourceTitle), text: source.text});
  }

  return {
    text,
    object,
    citations: [...new Set(projection.inline.map((source) => source.id))],
    inlineSources
  };
}
