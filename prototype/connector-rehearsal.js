/* Connector rehearsal — try a mapping change against saved work before saving it.
 *
 * The operator points at a mapped field of a saved source, replaces or removes
 * it, and sees which recorded readers of that field break:
 *
 *   - object columns the source was copied into (from a revision's column basis),
 *   - formulas over those columns (replayed arithmetically on fresh rows),
 *   - recorded join plans (an "Applied join" source names tables, keys and
 *     copied columns; the rehearsal replays the join against a fresh snapshot),
 *   - approved skills (an explicit source link, or a field name in the rule text).
 *
 * Anything the index cannot attribute is reported as unknown, never guessed:
 * same-named fields across distinct sources, decided or narrative columns,
 * revisions saved without column metadata, sources with ambiguous names.
 *
 * The candidate is rehearsed on a read-only fetch (no write, no stored rows
 * reused) with type and identity checks: a replacement key whose values repeat
 * is rejected even when its label looks right. Nothing is saved until the
 * operator explicitly stages and then applies the mapping, and the saved
 * mapping stays untouched until that apply.
 *
 * Registration (host contract): window.CanvasInteractions.register({
 *   id: 'connector-rehearsal', title, available(ctx), render(ctx, container) }).
 * The source editor raises document CustomEvent 'canvas-rehearsal-request'
 * {detail:{connectorId}}; the host wires it to this surface and may pass
 * ctx.rehearsalConnectorId to preselect it.
 *
 * Loaded as a classic script; also exports CommonJS for node tests.
 */
(function (root) {
  'use strict';

  var FEATURE_ID = 'connector-rehearsal';
  var REPLAY_ROWS = 5;

  /* ------------------------------------------------------------------ util */

  function text(value) { return typeof value === 'string' ? value : ''; }
  function trim(value) { return text(value).replace(/\r\n/g, '\n').trim(); }
  function ci(value) { return trim(value).toLowerCase(); }
  function nowIso() { return new Date().toISOString(); }
  function isAbort(error) {
    return Boolean(error) && (error.name === 'AbortError' || error.code === 20);
  }
  function escapeRegExp(value) {
    return text(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  /* A field mention must be a whole term, not a substring of another word. */
  function mentionsTerm(haystack, term) {
    var needle = trim(term);
    if (!needle || needle.length < 3) return false;
    return new RegExp('(^|[^\\p{L}\\p{N}_])' + escapeRegExp(needle) + '($|[^\\p{L}\\p{N}_])', 'iu')
      .test(String(haystack || ''));
  }

  /* ------------------------------------------------------- parsed join plan
     The text is what relational work writes into the "Applied join" source.
     Anything this parser cannot read stays unknown; it never becomes a guess. */

  function parseJoinPlan(body) {
    var input = text(body);
    if (!input) return null;
    var primary = /^One row per ([^,]+), from “(.+)”, one row per (.+)\.$/m.exec(input);
    var related = [];
    var relatedPattern = /^“(.+?)” joins on (.+) as (lookup|collection)\.$/gm;
    var match;
    while ((match = relatedPattern.exec(input)) !== null) {
      related.push({ title: match[1], key: match[2], role: match[3] });
    }
    var copied = [];
    var copiedLine = /^Copied as supplied: (.+)$/m.exec(input);
    if (copiedLine) {
      copiedLine[1].replace(/\.$/, '').split(/,\s(?![^()]*\))/).forEach(function (item) {
        var entry = /^(.*) \((.*)\)$/.exec(item.trim());
        if (entry) copied.push({ label: entry[1].trim(), table: entry[2].trim() });
      });
    }
    var decided = [];
    var decidedLine = /^Decided per row, from the joined record and your own criteria: (.+)$/m.exec(input);
    if (decidedLine) {
      (decidedLine[1].match(/“(.+?)”/g) || []).forEach(function (label) {
        decided.push(label.slice(1, -1));
      });
    }
    return {
      entity: primary ? trim(primary[1]) : '',
      primaryTitle: primary ? trim(primary[2]) : '',
      primaryKey: primary ? trim(primary[3]) : '',
      related: related,
      copied: copied,
      decided: decided,
      parsed: Boolean(primary)
    };
  }

  /* Copied-column basis text: `copied from "<source title>" · <header label>`. */
  var BASIS_COPIED = /^copied from “(.+)” · (.+)$/;

  /* --------------------------------------------------------- connectors */

  /* The shape the feature needs from ctx.readConnections(). Tolerates a promise,
     a bare array or a {connectors:[…]} wrapper; drops entries that are not
     usable saved sources. */
  function normalizeConnections(raw) {
    var list = Array.isArray(raw) ? raw
      : raw && Array.isArray(raw.connectors) ? raw.connectors
      : raw && Array.isArray(raw.sources) ? raw.sources : [];
    return list.map(function (entry) {
      if (!entry || typeof entry !== 'object') return null;
      var id = trim(entry.id);
      var name = trim(entry.name);
      var key = trim(entry.key);
      var fields = [];
      var seen = new Set();
      (Array.isArray(entry.fields) ? entry.fields : []).forEach(function (field) {
        if (!field || typeof field !== 'object') return;
        var source = trim(field.source);
        var label = trim(field.label) || source;
        if (!source || seen.has(ci(source))) return;
        seen.add(ci(source));
        fields.push({ source: source, label: label });
      });
      if (!id || !name || !key || !fields.length) return null;
      return {
        id: id, name: name, key: key, fields: fields,
        kind: entry.kind === 'file' ? 'file' : 'connector',
        disabled: entry.disabled === true,
        url: text(entry.url),
        provenance: entry.provenance || null
      };
    }).filter(Boolean);
  }

  /* Exactly one mapped field named `label`, matched case-insensitively. A
     mapping that names a label twice cannot be attributed, and the index says
     so instead of picking one. */
  function fieldByLabel(connector, label) {
    var want = ci(label);
    var found = null;
    var ambiguous = false;
    connector.fields.forEach(function (field) {
      if (ci(field.label) === want) {
        if (found) ambiguous = true;
        else found = field;
      }
    });
    return ambiguous ? { ambiguous: true } : found;
  }

  function keyLabelOf(connector) {
    var found = null;
    var ambiguous = false;
    connector.fields.forEach(function (field) {
      if (ci(field.source) === ci(connector.key)) {
        if (found) ambiguous = true;
        else found = field;
      }
    });
    return found && !ambiguous ? found.label : connector.key;
  }

  /* ------------------------------------------------------------- readers */

  /* Who reads each source's mapped fields, as recorded in saved work.
     Output per connector: {readers:[…], unknowns:[…]} plus record-level
     unknowns and formulas attributed through the column basis. */
  function indexReaders(input) {
    var connectors = normalizeConnections(input && input.connectors);
    var records = Array.isArray(input && input.records) ? input.records : [];
    var skills = Array.isArray(input && input.skills) ? input.skills : [];
    var byId = new Map();
    connectors.forEach(function (connector) {
      byId.set(connector.id, { connector: connector, readers: [], unknowns: [] });
    });
    var unknowns = [];

    function push(connectorId, reader) {
      var entry = byId.get(connectorId);
      if (entry) entry.readers.push(reader);
    }

    /* Attribution of a revision source to a saved connector: capabilityId when
       the host records it; otherwise the built title prefix, only while the
       connector name is unique. Anything else stays unattributed. */
    function attribute(source, claimedTitles) {
      if (!source) return null;
      var capabilityId = trim(source.capabilityId);
      if (capabilityId && byId.has(capabilityId)) return capabilityId;
      var title = text(source.title);
      var candidates = [];
      connectors.forEach(function (connector) {
        if (title === connector.name || title.indexOf(connector.name + ' · ') === 0) {
          candidates.push(connector.id);
        }
      });
      if (candidates.length === 1 && !claimedTitles.has(title)) return candidates[0];
      return null;
    }

    records.forEach(function (record) {
      if (!record || !Array.isArray(record.revisions)) return;
      record.revisions.forEach(function (rev, revIndex) {
        if (!rev || !rev.object || !Array.isArray(rev.object.fields)) return;
        var ref = {
          recordId: text(record.id), recordName: text(record.name) || text(record.id),
          revAt: text(rev.at) || 'revision ' + (revIndex + 1)
        };
        var sources = Array.isArray(rev.sources) ? rev.sources : [];
        var claimedTitles = new Set();
        sources.forEach(function (source) {
          if (source && trim(source.capabilityId)) claimedTitles.add(text(source.title));
        });
        var object = rev.object;
        var objectFields = object.fields;
        var columns = Array.isArray(object.columns) ? object.columns : null;

        /* Which connector supplied each object field, from the column basis.
           Formulas and other name-based readers attribute through this map. */
        var fieldOwner = new Map();
        if (!columns) {
          unknowns.push(Object.assign({
            kind: 'columns',
            reason: 'this revision was saved without column metadata, so its field readers could not be inspected'
          }, ref));
        } else {
          columns.forEach(function (column) {
            if (!column || typeof column !== 'object') return;
            var name = text(column.field);
            var copied = BASIS_COPIED.exec(text(column.basis));
            if (!copied) {
              /* Decided and narrative columns come from a model reading of the
                 records; a later mapping change can change them, but the
                 rehearsal cannot replay a model decision. */
              unknowns.push(Object.assign({
                kind: 'column',
                column: name,
                columnKind: text(column.kind) || 'sourced',
                reason: 'column “' + name + '” is ' +
                  (text(column.kind) === 'derived' ? 'decided per row by the model' : 'not recorded as copied') +
                  ', so a mapping change cannot be replayed for it'
              }, ref));
              return;
            }
            var owner = null;
            var ambiguous = false;
            sources.forEach(function (source) {
              if (source && text(source.title) === copied[1]) {
                var attributed = attribute(source, claimedTitles);
                if (attributed) {
                  if (owner && owner !== attributed) ambiguous = true;
                  else if (!owner) owner = attributed;
                }
              }
            });
            if (!owner || ambiguous) {
              unknowns.push(Object.assign({
                kind: 'column', column: name,
                reason: 'column “' + name + '” was copied from “' + copied[1] +
                  '”, which no single saved source can be attributed to'
              }, ref));
              return;
            }
            var connector = byId.get(owner).connector;
            var field = fieldByLabel(connector, copied[2]);
            if (!field || field.ambiguous) {
              unknowns.push(Object.assign({
                kind: 'column', column: name, connectorId: owner,
                reason: 'the copied header “' + copied[2] + '” does not name exactly one mapped field of “' +
                  connector.name + '”'
              }, ref));
              return;
            }
            fieldOwner.set(ci(name), { connectorId: owner, field: field });
            push(owner, Object.assign({
              kind: 'column', column: name, label: field.label, source: field.source
            }, ref));
          });
        }

        /* Formulas: attributed through the columns their inputs were copied
           from. A formula reading fields of two sources is a reader of both. */
        var formulas = Array.isArray(object.formulas) ? object.formulas : [];
        formulas.forEach(function (formula) {
          if (!formula || typeof formula !== 'object') return;
          var reader = Object.assign({
            kind: 'formula',
            target: { row: formula.row, field: text(formula.field) },
            op: text(formula.op),
            refs: (Array.isArray(formula.refs) ? formula.refs : []).map(function (refEntry) {
              return { row: refEntry && refEntry.row, field: text(refEntry && refEntry.field) };
            })
          }, ref);
          var owners = new Set();
          var unattributed = [];
          reader.refs.forEach(function (refEntry) {
            var owner = fieldOwner.get(ci(refEntry.field));
            if (owner) owners.add(owner.connectorId);
            else unattributed.push(refEntry.field);
          });
          if (!owners.size) {
            unknowns.push(Object.assign({
              kind: 'formula', formula: reader.target.field,
              reason: 'formula “' + reader.target.field + '” reads ' +
                unattributed.map(function (field) { return '“' + field + '”'; }).join(', ') +
                ', which no saved source can be attributed to'
            }, ref));
            return;
          }
          owners.forEach(function (owner) { push(owner, reader); });
          unattributed.forEach(function (field) {
            unknowns.push(Object.assign({
              kind: 'formula-input', formula: reader.target.field,
              reason: 'formula “' + reader.target.field + '” also reads “' + field +
                '”, which no saved source can be attributed to; that input is not replayed'
            }, ref));
          });
        });

        /* The recorded join plan: tables, keys and copied columns by name. */
        sources.forEach(function (source) {
          if (!source || text(source.title).indexOf('Applied join · ') !== 0) return;
          readJoinPlan(source, ref);
        });

        /* A skill copy attached to a revision that names a field by text. */
        if (rev.skill && typeof rev.skill === 'object') {
          skillMentions(rev.skill, function (mentioned, term, via) {
            push(mentioned.id, Object.assign({
              kind: 'skill-history', skillName: text(rev.skill.name), label: term, via: via
            }, ref));
          });
        }

        function resolveTable(title) {
          var owner = null;
          var ambiguous = false;
          sources.forEach(function (candidateSource) {
            if (candidateSource && text(candidateSource.title) === title) {
              var attributed = attribute(candidateSource, claimedTitles);
              if (attributed) {
                if (owner && owner !== attributed) ambiguous = true;
                else if (!owner) owner = attributed;
              }
            }
          });
          return { owner: owner, ambiguous: ambiguous };
        }

        function joinReader(ownerResult, column, role) {
          if (!ownerResult.owner || ownerResult.ambiguous) {
            unknowns.push(Object.assign({
              kind: 'join', role: role, column: column,
              reason: 'the join matches “' + column + '” on a table that no single saved source can be attributed to'
            }, ref));
            return;
          }
          var connector = byId.get(ownerResult.owner).connector;
          var field = fieldByLabel(connector, column);
          if (!field || field.ambiguous) {
            unknowns.push(Object.assign({
              kind: 'join', role: role, column: column, connectorId: ownerResult.owner,
              reason: 'the join matches “' + column + '”, which is not exactly one mapped field of “' +
                connector.name + '”'
            }, ref));
            return;
          }
          push(ownerResult.owner, Object.assign({
            kind: 'join', role: role, column: column, label: field.label, source: field.source
          }, ref));
        }

        function readJoinPlan(joinSource, joinRef) {
          var plan = parseJoinPlan(joinSource.text);
          if (!plan || !plan.parsed) {
            unknowns.push(Object.assign({
              kind: 'join',
              reason: 'an applied join was recorded, but its plan text could not be read'
            }, joinRef));
            return;
          }
          joinReader(resolveTable(plan.primaryTitle), plan.primaryKey, 'primary');
          plan.related.forEach(function (entry) {
            joinReader(resolveTable(entry.title), entry.key, entry.role);
          });
          plan.copied.forEach(function (item) {
            var ownerResult = resolveTable(item.table);
            if (!ownerResult.owner || ownerResult.ambiguous) {
              unknowns.push(Object.assign({
                kind: 'join-copy', label: item.label,
                reason: 'the join copies “' + item.label + '” from “' + item.table +
                  '”, which no single saved source can be attributed to'
              }, joinRef));
              return;
            }
            var connector = byId.get(ownerResult.owner).connector;
            var field = fieldByLabel(connector, item.label);
            if (!field || field.ambiguous) {
              unknowns.push(Object.assign({
                kind: 'join-copy', label: item.label, connectorId: ownerResult.owner,
                reason: 'the join copies header “' + item.label + '”, which is not exactly one mapped field of “' +
                  connector.name + '”'
              }, joinRef));
              return;
            }
            push(ownerResult.owner, Object.assign({
              kind: 'join-copy', label: field.label, source: field.source
            }, joinRef));
          });
          if (plan.decided.length) {
            unknowns.push(Object.assign({
              kind: 'decided', labels: plan.decided,
              reason: 'the join decided ' + plan.decided.map(function (label) { return '“' + label + '”'; }).join(', ') +
                ' per row from the records; the rehearsal cannot replay a model decision'
            }, joinRef));
          }
        }
      });
    });

    /* Approved skills: an explicit source link, plus field names in the rule
       text. A mention is reported as what it is: recorded wording, not a
       structural dependency. */
    skills.forEach(function (skill) {
      if (!skill || typeof skill !== 'object') return;
      var links = Array.isArray(skill.requiredConnectorIds) ? skill.requiredConnectorIds
        : Array.isArray(skill.connectorIds) ? skill.connectorIds : [];
      links.forEach(function (id) {
        if (byId.has(id)) {
          push(id, {
            kind: 'skill', skillId: trim(skill.id), skillName: text(skill.name),
            via: 'linked source', disabled: skill.disabled === true
          });
        } else {
          unknowns.push({
            kind: 'skill-link', skillId: trim(skill.id), skillName: text(skill.name),
            reason: 'an approved rule links to source ' + id + ', which is not a saved source this browser holds'
          });
        }
      });
      connectors.forEach(function (connector) {
        skillMentions(skill, function (mentioned, term, via) {
          push(mentioned.id, {
            kind: 'skill-mention', skillId: trim(skill.id), skillName: text(skill.name),
            label: term, via: via, disabled: skill.disabled === true
          });
        });
      });
    });

    function skillMentions(skillBody, onMention) {
      var body = text(skillBody.instructions) + '\n' + text(skillBody.name);
      connectors.forEach(function (connector) {
        var seen = new Set();
        connector.fields.forEach(function (field) {
          [field.label, field.source].forEach(function (term) {
            var key = ci(term);
            if (seen.has(key)) return;
            if (mentionsTerm(body, term)) {
              seen.add(key);
              onMention(connector, term, 'names “' + term + '” in the rule text');
            }
          });
        });
      });
    }

    return { connectors: connectors, byId: byId, unknowns: unknowns };
  }

  /* ---------------------------------------------------------------- diff */

  /* diffMappings(current, candidate) →
     {removed:[field], added:[field], relabeled:[{source,from,to}],
      rekeyed:{from,to,renamedLabel?}|null, unchanged:boolean} */
  function diffMappings(current, candidate) {
    var candidateBySource = new Map();
    (candidate.fields || []).forEach(function (field) {
      candidateBySource.set(ci(field.source), field);
    });
    var currentBySource = new Map();
    (current.fields || []).forEach(function (field) {
      currentBySource.set(ci(field.source), field);
    });
    var removed = [];
    var relabeled = [];
    current.fields.forEach(function (field) {
      var next = candidateBySource.get(ci(field.source));
      if (!next) { removed.push(field); return; }
      if (ci(next.label) !== ci(field.label)) {
        relabeled.push({ source: field.source, from: field.label, to: next.label });
      }
    });
    var added = (candidate.fields || []).filter(function (field) {
      return !currentBySource.has(ci(field.source));
    });
    var rekeyed = null;
    var currentKeyField = currentBySource.get(ci(current.key));
    var candidateKeyField = candidateBySource.get(ci(candidate.key));
    if (ci(candidate.key) !== ci(current.key)) {
      rekeyed = {
        from: current.key, to: candidate.key,
        keyLabelFrom: currentKeyField ? currentKeyField.label : current.key,
        keyLabelTo: candidateKeyField ? candidateKeyField.label : candidate.key
      };
    } else if (currentKeyField && candidateKeyField && ci(currentKeyField.label) !== ci(candidateKeyField.label)) {
      rekeyed = {
        from: current.key, to: candidate.key,
        renamedLabel: candidateKeyField.label,
        keyLabelFrom: currentKeyField.label, keyLabelTo: candidateKeyField.label
      };
    }
    var unchanged = !removed.length && !added.length && !relabeled.length && !rekeyed;
    return { removed: removed, added: added, relabeled: relabeled, rekeyed: rekeyed, unchanged: unchanged };
  }

  /* The fields a candidate touches: sources and labels that saved readers may
     name. A renamed key counts too: join recipes match the header, not the id. */
  function affectedOf(diff) {
    var affected = new Set();
    diff.removed.forEach(function (field) {
      affected.add(ci(field.source));
      affected.add(ci(field.label));
    });
    diff.relabeled.forEach(function (entry) {
      affected.add(ci(entry.from));
      affected.add(ci(entry.to));
    });
    if (diff.rekeyed) {
      affected.add(ci(diff.rekeyed.from));
      affected.add(ci(diff.rekeyed.to));
      /* The identity is read by its header name: a renamed key column breaks
         every reader that matches the old header, even with the same source. */
      if (diff.rekeyed.keyLabelFrom) affected.add(ci(diff.rekeyed.keyLabelFrom));
      if (diff.rekeyed.keyLabelTo) affected.add(ci(diff.rekeyed.keyLabelTo));
    }
    return affected;
  }

  function readerAffected(reader, affected) {
    if (reader.kind === 'formula') {
      return reader.refs.some(function (ref) { return affected.has(ci(ref.field)); });
    }
    var label = reader.label !== undefined ? reader.label : reader.column;
    return affected.has(ci(label)) || affected.has(ci(reader.source || ''));
  }

  /* -------------------------------------------------------- type checks
     The numeric shapes calculations.mjs parses: plain decimals, thousands
     separators, a currency symbol, or a percent suffix. Kept here so the type
     check and the arithmetic replay agree; the tests cross-check the two. */

  var CELL_PATTERN = new RegExp(
    '^([+-])?\\s*([$€£¥])?\\s*([+-])?\\s*' +
    '((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)\\s*(%)?$'
  );

  function parseCellValue(raw) {
    var cell = trim(raw).replace(/\u00a0/g, ' ');
    if (!cell) return null;
    var match = CELL_PATTERN.exec(cell);
    if (!match) return null;
    var firstSign = match[1] || '';
    var symbol = match[2] || '';
    var secondSign = match[3] || '';
    var body = match[4];
    var percent = match[5] || '';
    if (symbol && percent) return null;
    if (firstSign && secondSign && firstSign !== secondSign) return null;
    var sign = secondSign || firstSign;
    var number = Number(body.replace(/,/g, ''));
    if (!Number.isFinite(number)) return null;
    var fraction = body.indexOf('.') === -1 ? 0 : body.split('.')[1].length;
    return { value: sign === '-' ? -number : number, unit: symbol || (percent ? '%' : ''), decimals: fraction };
  }

  function formatResult(value, unit, decimals) {
    if (!Number.isFinite(value)) return '';
    var negative = value < 0;
    var magnitude = Math.abs(value);
    var money = Boolean(unit) && unit !== '%';
    var digits;
    if (money) {
      var cents = Math.round(magnitude * 100) / 100;
      digits = Number.isInteger(cents) ? String(cents) : cents.toFixed(2);
    } else {
      var places = Math.min(6, Math.max(0, decimals));
      digits = places === 0 ? String(Math.round(magnitude))
        : magnitude.toFixed(places).replace(/0+$/, '').replace(/\.$/, '');
      if (!digits) digits = '0';
    }
    if (unit === '%') return (negative ? '-' : '') + digits + '%';
    return (negative ? '-' : '') + (unit || '') + digits;
  }

  /* ---------------------------------------------------------------- replay */

  /* replayChange(job) → {results:[{reader, verdict, detail, examples}], …}.
     job: {object, diff, affected, readers, rows, fields, currentKeySource,
     keyLabel}. The object's identity column aligns each saved row with a fresh
     snapshot row by the key value it was built from. */
  function replayChange(job) {
    var object = job.object;
    var diff = job.diff;
    var affected = job.affected;
    var readers = job.readers || [];
    var rows = job.rows || [];
    var fields = job.fields || [];
    var objectFields = Array.isArray(object.fields) ? object.fields : [];
    var objectRows = Array.isArray(object.rows) ? object.rows : [];
    var keyLabel = job.keyLabel;

    var identityIndex = -1;
    objectFields.forEach(function (name, index) {
      if (identityIndex === -1 && ci(name) === ci(keyLabel)) identityIndex = index;
    });

    var results = readers.map(replayReader);
    return { results: results, identityIndex: identityIndex };

    function freshRowOf(objectRow) {
      if (identityIndex === -1 || !objectRow) return null;
      var want = trim(objectRow.cells[identityIndex]);
      if (!want) return null;
      for (var i = 0; i < rows.length; i += 1) {
        if (trim(rows[i][job.currentKeySource]) === want) return rows[i];
      }
      return null;
    }

    function candidateFieldFor(label) {
      var want = ci(label);
      var found = null;
      var ambiguous = false;
      ((diff && diff.effectiveFields) || []).forEach(function (field) {
        if (ci(field.label) === want) {
          if (found) ambiguous = true;
          else found = field;
        }
      });
      return ambiguous ? { ambiguous: true } : found;
    }

    function replayReader(reader) {
      switch (reader.kind) {
        case 'column': return columnResult(reader, reader.column);
        case 'join-copy': return columnResult(reader, reader.label);
        case 'join': return joinResult(reader);
        case 'formula': return formulaResult(reader);
        case 'skill': case 'skill-mention': case 'skill-history':
          return {
            reader: reader, verdict: 'unknown',
            detail: '“' + reader.skillName + '” is an approved rule; a model decides it, so the rehearsal cannot replay it. Run the rule on the candidate rows to know.'
          };
        default:
          return { reader: reader, verdict: 'unknown', detail: 'this reader kind is not replayable.' };
      }
    }

    function columnResult(reader, label) {
      var target = candidateFieldFor(label);
      if (!target) {
        return {
          reader: reader, verdict: 'fail',
          detail: 'the candidate mapping no longer produces “' + label + '”, so ' +
            describeReaderTarget(reader) + ' loses its input.',
          examples: []
        };
      }
      if (target.ambiguous) {
        return { reader: reader, verdict: 'unknown', detail: 'the mapping names “' + label + '” twice, so the replay cannot tell which column it reads.', examples: [] };
      }
      if (fields.length && fields.indexOf(target.source) === -1) {
        return {
          reader: reader, verdict: 'fail',
          detail: 'the replacement field “' + target.source + '” is not in the current records.',
          examples: []
        };
      }
      var cellIndex = objectFields.indexOf(label);
      var examples = [];
      var changed = 0;
      var checked = 0;
      for (var i = 0; i < objectRows.length; i += 1) {
        var fresh = freshRowOf(objectRows[i]);
        if (!fresh) continue;
        checked += 1;
        var before = cellIndex >= 0 ? trim(objectRows[i].cells[cellIndex]) : '';
        var after = trim(fresh[target.source]);
        if (after !== before && examples.length < REPLAY_ROWS) {
          changed += 1;
          examples.push('row “' + (trim(objectRows[i].cells[identityIndex]) || i + 1) + '”: ' + label + ' ' +
            (before ? '“' + before + '”' : '(blank)') + ' → ' + (after ? '“' + after + '”' : '(blank)'));
        } else if (after !== before) {
          changed += 1;
        }
      }
      if (!checked) {
        return { reader: reader, verdict: 'unknown', detail: 'no replayed row could be matched by identity.', examples: [] };
      }
      if (changed) {
        return { reader: reader, verdict: 'pass', detail: changed + ' of ' + checked +
          ' replayed rows read a different value; the reader still resolves.', examples: examples };
      }
      return { reader: reader, verdict: 'pass', detail: 'every replayed row reads the same value.', examples: [] };
    }

    /* A recorded join is replayed as a recipe: the fresh rows must still carry
       the key the plan matches on, and the object's entities must still be
       found on the side of the join this table feeds. */
    function joinResult(reader) {
      var labelUsed = reader.role === 'primary' ? keyLabel : reader.label;
      var keyField = candidateFieldFor(labelUsed);
      if (!keyField) {
        return {
          reader: reader, verdict: 'fail',
          detail: 'the recorded join matches “' + labelUsed + '”, which the candidate mapping no longer produces.',
          examples: []
        };
      }
      if (keyField.ambiguous) {
        return { reader: reader, verdict: 'unknown', detail: 'the mapping names “' + labelUsed + '” twice, so the join key is ambiguous.', examples: [] };
      }
      if (fields.length && fields.indexOf(keyField.source) === -1) {
        return {
          reader: reader, verdict: 'fail',
          detail: 'the join key “' + keyField.source + '” is not in the current records.',
          examples: []
        };
      }
      var freshKeys = new Set();
      rows.forEach(function (row) {
        var value = trim(row[keyField.source]);
        if (value) freshKeys.add(value);
      });
      var examples = [];
      var lost = 0;
      var total = 0;
      for (var i = 0; i < objectRows.length; i += 1) {
        var want = trim(objectRows[i].cells[identityIndex]);
        if (!want) continue;
        total += 1;
        if (!freshKeys.has(want)) {
          lost += 1;
          if (examples.length < REPLAY_ROWS) {
            examples.push('entity “' + want + '” has no fresh row with “' + keyField.source + '” = “' + want + '”.');
          }
        }
      }
      if (!total) {
        return { reader: reader, verdict: 'unknown', detail: 'no recorded entity could be checked against the fresh rows.', examples: [] };
      }
      if (lost) {
        return { reader: reader, verdict: 'fail', detail: lost + ' of ' + total +
          ' recorded entities would not join under the candidate mapping.', examples: examples };
      }
      return { reader: reader, verdict: 'pass', detail: 'all ' + total +
        ' recorded entities still join on “' + labelUsed + '”.', examples: [] };
    }

    function formulaResult(reader) {
      if (!readerAffected(reader, affected)) {
        return { reader: reader, verdict: 'pass', detail: 'reads fields the candidate does not touch.', examples: [] };
      }
      var target = objectRows[reader.target && reader.target.row];
      if (!target) {
        return { reader: reader, verdict: 'unknown', detail: 'the formula’s target row is not in this object.', examples: [] };
      }
      var inputs = [];
      var blocked = null;
      for (var i = 0; i < reader.refs.length; i += 1) {
        var ref = reader.refs[i];
        var refRow = objectRows[ref.row];
        var refIndex = objectFields.indexOf(ref.field);
        var before = refRow && refIndex >= 0 ? trim(refRow.cells[refIndex]) : '';
        var value = before;
        if (affected.has(ci(ref.field))) {
          var fresh = freshRowOf(refRow);
          var mapped = fresh ? candidateFieldFor(ref.field) : null;
          if (!mapped) {
            blocked = blocked || 'the candidate mapping no longer produces “' + ref.field + '”, so the formula loses an input.';
            value = '';
          } else if (mapped.ambiguous) {
            blocked = blocked || 'the candidate mapping names “' + ref.field + '” twice, so the formula’s input is ambiguous.';
            value = '';
          } else if (fresh && fields.indexOf(mapped.source) !== -1) {
            value = trim(fresh[mapped.source]);
          }
        }
        var parsed = parseCellValue(value);
        if (!parsed) {
          blocked = blocked || ('input “' + ref.field + '” reads ' +
            (value ? '“' + value + '”' : '(blank)') + ', which is not a number this formula can use.');
          inputs.push(null);
        } else {
          inputs.push(parsed);
        }
      }
      if (blocked) {
        return { reader: reader, verdict: 'fail', detail: blocked, examples: [] };
      }
      var computed;
      if (reader.op === 'difference') {
        computed = formatResult(inputs[0].value - inputs[1].value,
          inputs[0].unit || inputs[1].unit, Math.max(inputs[0].decimals, inputs[1].decimals));
      } else if (reader.op === 'sum') {
        var total = 0;
        for (var j = 0; j < inputs.length; j += 1) total += inputs[j].value;
        computed = formatResult(total, inputs[0].unit, inputs[0].decimals);
      } else {
        return { reader: reader, verdict: 'unknown', detail: 'the formula’s operation is not replayable.', examples: [] };
      }
      var targetIndex = objectFields.indexOf(reader.target.field);
      var current = targetIndex >= 0 ? trim(target.cells[targetIndex]) : '';
      return {
        reader: reader, verdict: 'pass',
        detail: computed === current
          ? 'recomputed from the candidate rows: the cell keeps its value.'
          : 'recomputed from the candidate rows: the cell would read differently.',
        examples: ['row ' + ((reader.target.row || 0) + 1) + ' “' + reader.target.field + '”: ' +
          (current ? '“' + current + '”' : '(blank)') + ' → ' + (computed ? '“' + computed + '”' : '(blank)')]
      };
    }
  }

  function describeReaderTarget(reader) {
    if (reader.kind === 'join') return 'the recorded join';
    if (reader.kind === 'join-copy') return 'the recorded join copy';
    if (reader.kind === 'column') return 'column “' + reader.column + '”';
    return 'this reader';
  }

  /* Exact mapping compare, used to detect that a staged mapping was rehearsed
     against the definition that is still saved. Case-insensitive on names,
     order-sensitive on fields: order is what a run's columns are read in. */
  function mappingsEqual(left, right) {
    if (!left || !right) return false;
    if (ci(left.key) !== ci(right.key)) return false;
    var a = left.fields || [];
    var b = right.fields || [];
    if (a.length !== b.length) return false;
    return a.every(function (field, index) {
      return ci(field.source) === ci(b[index].source) && ci(field.label) === ci(b[index].label);
    });
  }

  function verdictOf(results) {
    if (results.some(function (result) { return result.verdict === 'fail'; })) return 'fail';
    if (results.some(function (result) { return result.verdict === 'unknown'; })) return 'unknown';
    return 'pass';
  }

  /* ------------------------------------------------------------ core face */

  var core = {
    FEATURE_ID: FEATURE_ID,
    normalizeConnections: normalizeConnections,
    parseJoinPlan: parseJoinPlan,
    indexReaders: indexReaders,
    diffMappings: diffMappings,
    affectedOf: affectedOf,
    readerAffected: readerAffected,
    mappingsEqual: mappingsEqual,
    parseCellValue: parseCellValue,
    formatResult: formatResult,
    replayChange: replayChange,
    verdictOf: verdictOf,
    keyLabelOf: keyLabelOf,
    mentionsTerm: mentionsTerm
  };

  /* ----------------------------------------------------------------- UI */

  function mount(ctx, container, deps) {
    if (!container || typeof container.appendChild !== 'function') return null;
    var d = deps || {};
    var listConnections = d.listConnections || function () { return []; };
    var readSnapshot = d.readSnapshot || function () {
      return Promise.reject(new Error('no snapshot reader is wired.'));
    };
    var rehearseMapping = d.rehearseMapping || function () {
      return Promise.reject(new Error('no rehearsal read is wired.'));
    };

    var state = {
      connections: [], index: null, connector: null,
      snapshot: null, receipt: null, verdict: null,
      lastResult: null, local: {}
    };

    var panel = document.createElement('div');
    panel.className = 'cr-panel';
    container.appendChild(panel);

    function h(tag, className, content) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      (Array.isArray(content) ? content : content ? [content] : []).forEach(function (child) {
        if (child === null || child === undefined) return;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      });
      return node;
    }
    function label(forId, textContent) {
      var node = h('label', 'cr-label', textContent);
      node.setAttribute('for', forId);
      return node;
    }
    function option(value, textContent, selected) {
      var node = document.createElement('option');
      node.value = value;
      node.textContent = textContent;
      if (selected) node.selected = true;
      return node;
    }
    function select(id, className, options, onchange) {
      var node = document.createElement('select');
      if (id) node.id = id;
      if (className) node.className = className;
      options.forEach(function (entry) { node.appendChild(entry); });
      if (onchange) node.addEventListener('change', onchange);
      return node;
    }
    function button(id, className, textContent, onclick) {
      var node = document.createElement('button');
      node.type = 'button';
      if (id) node.id = id;
      if (className) node.className = className;
      node.textContent = textContent;
      if (onclick) node.addEventListener('click', onclick);
      return node;
    }

    var statusNode = h('p', 'cr-status');
    statusNode.setAttribute('role', 'status');
    statusNode.setAttribute('aria-live', 'polite');
    function say(message, tone) {
      statusNode.textContent = message;
      statusNode.className = 'cr-status' + (tone ? ' cr-' + tone : '');
    }

    var sourceSelect = select('cr-source', 'cr-control', [], function () {
      resetCandidate();
      pickConnector(sourceSelect.value);
      if (state.connector) fetchSnapshot();
    });
    var receiptNode = h('p', 'cr-receipt');
    receiptNode.hidden = true;
    var keySelect = select('cr-key', 'cr-control', [], function () {
      say('Identity set to “' + keySourceLabel() + '”. Rehearse to check it.');
    });
    var keyHint = h('span', 'cr-hint', 'the field every row is one of; joins match on it');
    var fieldsNode = h('div', 'cr-fields');
    var treeSection = h('div', 'cr-tree-section');
    var unknownsNode = h('div', 'cr-unknowns');
    var resultsNode = h('div', 'cr-results');
    var actionsNode = h('div', 'cr-actions');

    var fetchButton = button('cr-fetch', 'cr-button', 'Read snapshot (read-only)', fetchSnapshot);
    var rehearseButton = button('cr-rehearse', 'cr-button cr-primary', 'Rehearse change', runRehearsal);
    var stageButton = button('cr-stage', 'cr-button', 'Stage mapping', stageMapping);
    var applyButton = button('cr-apply', 'cr-button', 'Apply staged mapping…', applyStaged);
    stageButton.disabled = true;
    applyButton.disabled = true;

    panel.appendChild(h('p', 'cr-title', 'Rehearse a connector change'));
    panel.appendChild(h('div', 'cr-row', [label('cr-source', 'Source'), sourceSelect]));
    panel.appendChild(statusNode);
    panel.appendChild(receiptNode);
    panel.appendChild(h('div', 'cr-row cr-key-row', [label('cr-key', 'Identity field'), keySelect, keyHint]));
    panel.appendChild(fieldsNode);
    panel.appendChild(treeSection);
    panel.appendChild(unknownsNode);
    panel.appendChild(h('div', 'cr-actions', [fetchButton, rehearseButton, stageButton, applyButton]));
    panel.appendChild(resultsNode);

    /* Per-field pending action: {action:'keep'|'remove'|'replace'|'rename',
       toSource?, toLabel?}. Kept in memory only; the staged mapping is the
       durable record. */
    var pending = new Map();

    function resetCandidate() {
      pending = new Map();
      state.snapshot = null;
      state.receipt = null;
      state.verdict = null;
      state.lastResult = null;
      receiptNode.hidden = true;
      resultsNode.textContent = '';
      stageButton.disabled = true;
    }

    Promise.resolve(listConnections()).then(function (raw) {
      state.connections = core.normalizeConnections(raw).filter(function (entry) { return !entry.disabled; });
      state.index = indexReaders({
        connectors: state.connections,
        records: ctx && Array.isArray(ctx.records) ? ctx.records : [],
        skills: ctx && Array.isArray(ctx.skills) ? ctx.skills : []
      });
      if (!state.connections.length) {
        say('No enabled saved source can be rehearsed yet. Add one in Sources and memory.');
        sourceSelect.appendChild(option('', 'No enabled saved source'));
        return;
      }
      state.connections.forEach(function (connector) {
        sourceSelect.appendChild(option(connector.id, connector.name));
      });
      var preselect = trim(d.preselectId);
      if (preselect && state.connections.some(function (entry) { return entry.id === preselect; })) {
        sourceSelect.value = preselect;
      }
      pickConnector(sourceSelect.value);
      readSnapshot(state.connector.id, {}).then(applySnapshot).catch(function (error) {
        if (isAbort(error)) return;
        say('The read-only snapshot failed: ' + failureText(error), 'warn');
      });
    }).catch(function (error) {
      say('Saved sources could not be listed: ' + failureText(error), 'warn');
    });

    function failureText(error) {
      return (error && error.message) || 'unknown failure.';
    }

    function pickConnector(id) {
      state.connector = state.connections.find(function (entry) { return entry.id === id; }) || null;
      renderKeyRow();
      renderFields();
      renderTree();
      renderUnknowns();
      renderResults(null);
      if (!state.connector) return;
      var entry = state.index && state.index.byId.get(state.connector.id);
      var readerCount = entry ? entry.readers.length : 0;
      var unknownCount = entry ? entry.unknowns.length : 0;
      say(state.connector.name + ': ' + readerCount + ' recorded reader' + (readerCount === 1 ? '' : 's') +
        (unknownCount ? ', ' + unknownCount + ' uninspected' : '') + '. Reading a snapshot…');
    }

    function applySnapshot(result) {
      if (!result || result.ok !== true) {
        say('The read-only snapshot was refused: ' +
          ((result && result.message) || 'unknown refusal.'), 'warn');
        return;
      }
      state.snapshot = result;
      state.receipt = result && result.source ? result.source.readReceipt : null;
      receiptNode.hidden = !state.receipt;
      if (state.receipt) {
        receiptNode.className = 'cr-receipt' + (state.receipt.complete ? '' : ' cr-warn');
        receiptNode.textContent = 'Snapshot ' + state.receipt.observedAt + ': ' + state.receipt.shown +
          ' of ' + state.receipt.total + ' rows read; identity “' + state.receipt.keyField + '”' +
          (state.receipt.complete ? '; every mapped field present.' : '; incomplete read (see notes).');
        if (result.notes && result.notes.length) {
          receiptNode.appendChild(document.createElement('br'));
          receiptNode.appendChild(h('span', 'cr-notes',
            result.notes.map(function (note) { return note.message; }).join(' ')));
        }
      }
      renderKeyRow();
      renderFields();
      if (state.receipt && !state.receipt.complete) {
        say('The snapshot read is incomplete; the rehearsal replays what this read actually returned.');
      } else if (state.receipt) {
        say('Snapshot read: ' + state.receipt.shown + ' rows. Pick a field and rehearse a change.');
      }
    }

    function fetchSnapshot() {
      if (!state.connector) return;
      say('Reading ' + state.connector.name + ' (read-only)…');
      readSnapshot(state.connector.id, {}).then(function (result) {
        applySnapshot(result);
        if (state.receipt) say('Snapshot read: ' + state.receipt.shown + ' rows.');
      }).catch(function (error) {
        if (isAbort(error)) return;
        say('The read-only snapshot failed: ' + failureText(error), 'warn');
      });
    }

    function candidateFields() {
      if (!state.connector) return [];
      return state.connector.fields.map(function (field) {
        var action = pending.get(ci(field.source)) || { action: 'keep' };
        if (action.action === 'remove') return null;
        if (action.action === 'replace') {
          return action.toSource ? { source: action.toSource, label: field.label } : null;
        }
        if (action.action === 'rename') {
          var renamed = trim(action.toLabel);
          return renamed ? { source: field.source, label: renamed } : { source: field.source, label: field.label };
        }
        return { source: field.source, label: field.label };
      }).filter(Boolean);
    }

    function keySource() {
      return keySelect.value || (state.connector && state.connector.key) || '';
    }

    function keySourceLabel() {
      var field = candidateFields().find(function (entry) {
        return ci(entry.source) === ci(keySource());
      });
      return field ? field.label : keySource();
    }

    function effectiveMapping() {
      var fields = candidateFields();
      return { key: keySource(), fields: fields };
    }

    function runRehearsal() {
      if (!state.connector) return;
      var candidate = effectiveMapping();
      if (!candidate.fields.some(function (field) { return ci(field.source) === ci(candidate.key); })) {
        say('The identity source “' + candidate.key + '” is not among the mapped fields. Map it or choose another identity first.', 'warn');
        return;
      }
      var current = { key: state.connector.key, fields: state.connector.fields.slice() };
      var diff = core.diffMappings(current, candidate);
      diff.effectiveFields = candidate.fields;
      if (diff.unchanged) {
        say('The candidate mapping is the saved one — nothing to rehearse.');
        return;
      }
      if (!state.snapshot) {
        say('Read a snapshot first: the rehearsal replays live records, never stored ones.', 'warn');
        return;
      }
      say('Rehearsing ' + state.connector.name + '…');
      rehearseButton.disabled = true;
      rehearseMapping(state.connector.id, candidate, {}).then(function (result) {
        rehearseButton.disabled = false;
        finishRehearsal(candidate, diff, result);
      }).catch(function (error) {
        rehearseButton.disabled = false;
        if (isAbort(error)) return;
        say('The rehearsal read failed: ' + failureText(error), 'warn');
      });
    }

    function finishRehearsal(candidate, diff, result) {
      var snapshotRows = (result && result.rows) || [];
      var availableFields = (result && result.fields) || [];
      var profiles = (result && result.profiles) || {};
      var entry = state.index && state.index.byId.get(state.connector.id);
      var affected = core.affectedOf(diff);

      var results = [];
      (result && result.checks || []).forEach(function (check) {
        results.push({
          reader: { kind: 'check' }, verdict: check.verdict, detail: check.detail, examples: []
        });
      });
      /* Type consistency: a column that was numeric in every recorded row must
         not start reading text, and a fully filled column must not go blank.
         The library measured this over every row of the fresh read. */
      Object.keys(profiles).forEach(function (source) {
        var profile = profiles[source];
        if (!profile || !profile.before || !profile.after) return;
        if (profile.before.other === 0 && profile.before.numeric > 0 && profile.after.other > 0) {
          results.push({
            reader: { kind: 'check' }, verdict: 'fail',
            detail: '“' + source + '” was numeric in every recorded row; the candidate reads text in ' +
              profile.after.other + ' of ' + profile.after.total + ' rows.', examples: []
          });
        } else if (profile.before.empty === 0 && profile.before.total > 0 && profile.after.empty > 0) {
          results.push({
            reader: { kind: 'check' }, verdict: 'unknown',
            detail: '“' + source + '” was filled in every recorded row; the candidate leaves ' +
              profile.after.empty + ' of ' + profile.after.total + ' rows blank.', examples: []
          });
        }
      });

      var allReaders = entry ? entry.readers : [];
      var affectedReaders = allReaders.filter(function (reader) {
        return core.readerAffected(reader, affected);
      });
      /* An untouched formula is shown passing, so the operator sees which
         calculations survive the change instead of guessing from absence. */
      var untouchedFormulas = allReaders.filter(function (reader) {
        return reader.kind === 'formula' && !core.readerAffected(reader, affected);
      });
      var replay = core.replayChange({
        object: ctxObject(), diff: diff, affected: affected,
        readers: affectedReaders.concat(untouchedFormulas),
        rows: snapshotRows, fields: availableFields,
        currentKeySource: state.connector.key,
        keyLabel: state.receipt ? state.receipt.keyField : core.keyLabelOf(state.connector)
      });
      results = results.concat(replay.results);

      var verdict = core.verdictOf(results);
      state.verdict = verdict;
      state.lastResult = { candidate: candidate, diff: diff, verdict: verdict, results: results };
      renderResults({ verdict: verdict, results: results });
      stageButton.disabled = verdict === 'fail';
      say(verdict === 'fail'
        ? 'The rehearsal failed. Fix the failing readers or choose another field; nothing was saved.'
        : verdict === 'unknown'
          ? 'The replayable checks passed; some readers stay unknown. Stage to keep the candidate.'
          : 'The rehearsal passed. Stage the mapping, then apply it explicitly.');
    }

    function ctxObject() {
      return ctx && ctx.object && typeof ctx.object === 'object' ? ctx.object : { fields: [], rows: [] };
    }

    function stageMapping() {
      if (!state.lastResult || !state.connector) return;
      var store = interactionStore();
      store.staged = store.staged && typeof store.staged === 'object' ? store.staged : {};
      store.staged[state.connector.id] = {
        mapping: state.lastResult.candidate,
        /* What this candidate was rehearsed against. Apply refuses if the
           saved definition has since changed, so an older stage can never
           overwrite a newer config. */
        baseMapping: {
          key: state.connector.key,
          fields: state.connector.fields.map(function (field) {
            return { source: field.source, label: field.label };
          })
        },
        stagedAt: nowIso(),
        verdict: state.lastResult.verdict,
        receipt: state.receipt ? {
          keyField: state.receipt.keyField, complete: state.receipt.complete,
          shown: state.receipt.shown, total: state.receipt.total, observedAt: state.receipt.observedAt
        } : null
      };
      if (ctx && typeof ctx.persist === 'function') ctx.persist();
      stageButton.disabled = true;
      applyButton.disabled = false;
      say('Staged for ' + state.connector.name + '. The saved mapping is untouched until you apply it.' +
        (ctx && ctx.record ? '' : ' (No open record to keep it on: this stage lives in this surface only.)'));
    }

    function savedMappingNow(connectorId) {
      if (!ctx || typeof ctx.readConnections !== 'function') return null;
      try {
        var found = core.normalizeConnections(ctx.readConnections()).find(function (entry) {
          return entry.id === connectorId;
        });
        if (!found) return null;
        return {
          key: found.key,
          fields: found.fields.map(function (field) {
            return { source: field.source, label: field.label };
          })
        };
      } catch (error) {
        return null;
      }
    }

    function applyStaged() {
      if (!state.connector) return;
      var store = interactionStore();
      var staged = store.staged && store.staged[state.connector.id];
      if (!staged) {
        say('Nothing staged for this source. Rehearse and stage a mapping first.', 'warn');
        return;
      }
      /* Staleness: the stage was rehearsed against a definition that may no
         longer be the saved one. Applying it would overwrite a newer config
         with an older decision, so it is refused and the stage is marked. */
      var current = savedMappingNow(state.connector.id);
      if (!current || !core.mappingsEqual(current, staged.baseMapping)) {
        staged.stale = true;
        if (ctx && typeof ctx.persist === 'function') ctx.persist();
        say('The saved mapping changed after this was rehearsed, so the stage is stale. Rehearse again before applying; nothing was saved.', 'warn');
        applyButton.disabled = true;
        return;
      }
      if (!ctx || typeof ctx.saveConnectionMapping !== 'function') {
        say('Applying needs the host’s saveConnectionMapping; it is not wired in this surface.', 'warn');
        return;
      }
      Promise.resolve(ctx.saveConnectionMapping(state.connector.id, staged.mapping)).then(function (result) {
        /* The host checks ok too; this surface never presents a refused save
           as applied. */
        if (!result || result.ok !== true) {
          say('The staged mapping was not applied: ' +
            ((result && result.message) || 'the save was refused.'), 'warn');
          return;
        }
        store.applied = store.applied && typeof store.applied === 'object' ? store.applied : {};
        /* The applied record carries the actual receipt and verdict of the
           rehearsal it was accepted on, so an operator reopening this record
           later can see on what read the change was made. */
        store.applied[state.connector.id] = {
          mapping: staged.mapping,
          baseMapping: staged.baseMapping,
          stagedAt: staged.stagedAt,
          verdict: staged.verdict,
          receipt: staged.receipt || null,
          appliedAt: nowIso()
        };
        delete store.staged[state.connector.id];
        if (ctx && typeof ctx.persist === 'function') ctx.persist();
        say('Applied: “' + state.connector.name + '” now maps the staged fields. Saved results are unchanged.');
        applyButton.disabled = true;
        if (ctx && typeof ctx.refresh === 'function') ctx.refresh();
      }).catch(function (error) {
        say('The staged mapping was not applied: ' + failureText(error), 'warn');
      });
    }

    /* Durable staging lives on the record, additive under record.interactions;
       without a record (or before the host preserves the key) it stays in
       memory for this surface only. */
    function interactionStore() {
      var record = ctx && ctx.record;
      if (record && typeof record === 'object') {
        record.interactions = record.interactions && typeof record.interactions === 'object'
          ? record.interactions : {};
        record.interactions[FEATURE_ID] = record.interactions[FEATURE_ID] &&
          typeof record.interactions[FEATURE_ID] === 'object' ? record.interactions[FEATURE_ID] : {};
        return record.interactions[FEATURE_ID];
      }
      return state.local;
    }

    function hasStaged() {
      var store = interactionStore();
      return Boolean(store.staged && store.staged[state.connector ? state.connector.id : '']);
    }

    /* ------------------------------------------------------------ rendering */

    function renderKeyRow() {
      keySelect.textContent = '';
      if (!state.connector) {
        keySelect.disabled = true;
        keySelect.appendChild(option('', '—'));
        return;
      }
      keySelect.disabled = false;
      var used = new Set();
      state.connector.fields.forEach(function (field) {
        if (used.has(ci(field.label))) return;
        used.add(ci(field.label));
        keySelect.appendChild(option(field.source, field.label,
          ci(field.source) === ci(state.connector.key)));
      });
      applyButton.disabled = !hasStaged();
    }

    function renderFields() {
      fieldsNode.textContent = '';
      if (!state.connector) return;
      var entry = state.index && state.index.byId.get(state.connector.id);
      var readers = entry ? entry.readers : [];
      /* Source-level readers (an approved rule linked to the whole source) sit
         above the field rows: they are not about one column. */
      var sourceReaders = readers.filter(function (reader) { return reader.kind === 'skill'; });
      if (sourceReaders.length) {
        fieldsNode.appendChild(h('ul', 'cr-readers cr-source-readers', sourceReaders.map(function (reader) {
          return h('li', 'cr-reader cr-reader-skill', describeReader(reader));
        })));
      }
      state.connector.fields.forEach(function (field) {
        var row = h('div', 'cr-field');
        var name = h('span', 'cr-field-name', field.label);
        name.title = 'source column: ' + field.source;
        row.appendChild(name);
        var renameInput = document.createElement('input');
        renameInput.type = 'text';
        renameInput.className = 'cr-control cr-rename';
        renameInput.value = field.label;
        renameInput.setAttribute('aria-label', 'New name for ' + field.label);
        renameInput.hidden = true;
        renameInput.addEventListener('input', function () {
          var action = pending.get(ci(field.source));
          if (action && action.action === 'rename') action.toLabel = renameInput.value;
        });
        var actionSelect = select(null, 'cr-control cr-action', [
          option('keep', 'Keep', true),
          option('remove', 'Remove'),
          option('replace', 'Replace with…'),
          option('rename', 'Rename…')
        ], function () {
          pending.set(ci(field.source), actionSelect.value === 'keep'
            ? { action: 'keep' }
            : { action: actionSelect.value,
                toSource: replacementSelect.value || null,
                toLabel: renameInput.value });
          replacementSelect.hidden = actionSelect.value !== 'replace';
          renameInput.hidden = actionSelect.value !== 'rename';
          if (actionSelect.value === 'replace' && !state.snapshot) {
            say('Read a snapshot first to see the fields the source currently returns.', 'warn');
          }
        });
        var replacementSelect = select(null, 'cr-control cr-replacement', replacementOptions(), function () {
          var action = pending.get(ci(field.source));
          if (action && action.action === 'replace') action.toSource = replacementSelect.value || null;
        });
        replacementSelect.hidden = true;
        row.appendChild(actionSelect);
        row.appendChild(replacementSelect);
        row.appendChild(renameInput);
        row.appendChild(h('ul', 'cr-readers', readersForField(field, readers).map(function (reader) {
          return h('li', 'cr-reader cr-reader-' + reader.kind, describeReader(reader));
        })));
        fieldsNode.appendChild(row);
      });
    }

    function replacementOptions() {
      var snapshotFields = state.snapshot && state.snapshot.fields ? state.snapshot.fields : null;
      if (!snapshotFields) return [option('', 'read a snapshot first')];
      var mapped = new Set(state.connector.fields.map(function (field) { return ci(field.source); }));
      var list = [option('', 'choose a field')];
      snapshotFields.forEach(function (name) {
        if (mapped.has(ci(name))) return;
        list.push(option(name, name));
      });
      if (list.length === 1) list.push(option('', 'every field is already mapped'));
      return list;
    }

    function readersForField(field, readers) {
      var labels = new Set([ci(field.label), ci(field.source)]);
      var own = readers.filter(function (reader) {
        if (reader.kind === 'formula') return false;
        var label = reader.label !== undefined ? reader.label : reader.column;
        return labels.has(ci(label)) || labels.has(ci(reader.source || ''));
      });
      if (ci(field.source) === ci(state.connector.key)) {
        own.unshift({ kind: 'identity' });
      }
      return own;
    }

    function describeReader(reader) {
      if (reader.kind === 'identity') {
        return 'identity field — every run reads it first, and recorded joins match on it';
      }
      var where = reader.recordName ? ' — ' + reader.recordName + ' · ' + reader.revAt : '';
      switch (reader.kind) {
        case 'column': return 'column “' + reader.column + '” was copied from this source' + where;
        case 'join': return 'a recorded join matches “' + reader.column + '” (' + reader.role + ')' + where;
        case 'join-copy': return 'a recorded join copies “' + reader.label + '”' + where;
        case 'formula': return 'formula “' + reader.target.field + '” reads “' + reader.refs.map(function (r) { return r.field; }).join('”, “') + '”' + where;
        case 'skill': return 'approved rule ' + reader.skillName + ' links this source' + (reader.disabled ? ' (turned off)' : '') + where;
        case 'skill-mention': return 'approved rule ' + reader.skillName + ' names “' + reader.label + '” in its text' + where;
        case 'skill-history': return 'a saved result of ' + reader.skillName + ' names “' + reader.label + '”' + where;
        default: return reader.kind;
      }
    }

    /* ------------------------------------------------------------ tree

       The dependency tree is a real ARIA tree: roving tabindex, arrow-key
       navigation, Enter to expand or select, and aria-selected/aria-expanded
       state an operator (or a test) can read back. Built here rather than
       assumed from the host, because it is this feature's own surface. */
    /* The dependency tree: the SDK's real ui-tree Web Component when the
       served bundle registers it (beta.23 @ui-sdk/web/tree), with the ARIA
       tree below as the fallback only when the vendor element is genuinely
       missing. Both carry the same labels, traversal and selection readback. */
    function renderTree() {
      treeSection.textContent = '';
      if (!state.connector || !state.index) return;
      var vendor = root.customElements && typeof root.customElements.get === 'function'
        ? root.customElements.get('ui-tree') : null;
      if (vendor) renderVendorTree();
      else renderAriaTree();
    }

    function treeData() {
      var entry = state.index.byId.get(state.connector.id);
      var readers = entry ? entry.readers : [];
      var groups = [];
      var valueLabels = new Map();
      var counter = 0;
      state.connector.fields.forEach(function (field) {
        var own = readersForField(field, readers);
        var isIdentity = ci(field.source) === ci(state.connector.key);
        var fieldLabel = field.label + (isIdentity ? ' (identity field)' : '');
        var fieldDetail = 'source column: ' + field.source;
        var children = own.map(function (reader) {
          counter += 1;
          var value = 'reader:' + counter;
          valueLabels.set(value, describeReader(reader));
          return { value: value, label: describeReader(reader) };
        });
        var value = 'field:' + field.source;
        valueLabels.set(value, fieldLabel + ' — ' + fieldDetail);
        groups.push({ value: value, label: fieldLabel, detail: fieldDetail, children: children });
      });
      var unknownItems = [];
      (entry ? entry.unknowns : []).forEach(function (unknown) {
        unknownItems.push(unknown.reason);
      });
      state.index.unknowns.forEach(function (unknown) {
        unknownItems.push(
          (unknown.recordName ? unknown.recordName + ' · ' + unknown.revAt + ': ' : '') + unknown.reason);
      });
      if (unknownItems.length) {
        var children = unknownItems.map(function (reason) {
          counter += 1;
          var value = 'reader:' + counter;
          valueLabels.set(value, reason);
          return { value: value, label: reason };
        });
        groups.push({ value: 'unknown', label: 'Uninspected readers',
          detail: 'shown as unknown, never guessed', children: children });
      }
      return { groups: groups, valueLabels: valueLabels };
    }

    function renderVendorTree() {
      var data = treeData();
      var tree = document.createElement('ui-tree');
      tree.setAttribute('aria-label', 'Known readers of ' + state.connector.name);
      state.treeElement = tree;
      state.treeValues = data.valueLabels;

      function item(node) {
        var element = document.createElement('ui-tree-item');
        element.setAttribute('value', node.value);
        var label = document.createElement('ui-tree-item-label');
        label.textContent = node.label;
        element.appendChild(label);
        if (node.children && node.children.length) {
          var group = document.createElement('ui-tree-group');
          node.children.forEach(function (child) { group.appendChild(item(child)); });
          element.appendChild(group);
        }
        return element;
      }
      data.groups.forEach(function (group) { tree.appendChild(item(group)); });

      var readSelection = function () {
        var value = null;
        try { value = tree.value; } catch (error) { value = null; }
        if (value === undefined || value === null || (Array.isArray(value) && !value.length)) {
          var selected = tree.querySelector('ui-tree-item[data-selected]');
          value = selected ? selected.getAttribute('value') : null;
        }
        if (value && data.valueLabels.get(String(value))) {
          say('Selected: ' + data.valueLabels.get(String(value)));
        }
      };
      tree.addEventListener('valuechange', readSelection);
      tree.addEventListener('click', function () { setTimeout(readSelection, 0); });

      treeSection.appendChild(h('p', 'cr-tree-hint',
        'Arrow keys move and expand; Enter selects a reader.'));
      treeSection.appendChild(tree);
    }

    function renderAriaTree() {
      var data = treeData();
      var entry = state.index.byId.get(state.connector.id);
      var readers = entry ? entry.readers : [];
      var tree = h('div', 'cr-tree');
      tree.setAttribute('role', 'tree');
      tree.setAttribute('aria-label', 'Known readers of ' + state.connector.name);

      var expanded = new Set();
      var selected = null;

      function visibleItems() {
        var items = [];
        var walker = function (element) {
          Array.prototype.forEach.call(element.childNodes, function (child) {
            if (child.nodeType !== 1 || child.getAttribute('role') !== 'treeitem') return;
            items.push(child);
            var group = child.querySelector(':scope > [role=group]');
            if (group && !group.hidden) walker(group);
          });
        };
        walker(tree);
        return items;
      }

      function focusItem(node) {
        visibleItems().forEach(function (item) { item.tabIndex = -1; });
        node.tabIndex = 0;
        node.focus();
      }

      function setExpanded(node, value) {
        var group = node.querySelector(':scope > [role=group]');
        if (!group) return;
        group.hidden = !value;
        node.setAttribute('aria-expanded', value ? 'true' : 'false');
        var id = node.dataset.nodeId;
        if (value) expanded.add(id); else expanded.delete(id);
      }

      function toggle(node) {
        var group = node.querySelector(':scope > [role=group]');
        if (!group) return;
        setExpanded(node, group.hidden);
      }

      function selectLeaf(node) {
        if (node.getAttribute('aria-selected') === null) { toggle(node); return; }
        if (selected && selected !== node) selected.setAttribute('aria-selected', 'false');
        selected = node;
        node.setAttribute('aria-selected', 'true');
        say('Selected: ' + node.textContent);
      }

      function parentOf(node) {
        var parent = node.parentElement;
        while (parent && parent !== tree) {
          if (parent.getAttribute && parent.getAttribute('role') === 'treeitem') return parent;
          parent = parent.parentElement;
        }
        return null;
      }

      tree.addEventListener('keydown', function (event) {
        var items = visibleItems();
        var index = items.indexOf(root.document.activeElement);
        var node = index >= 0 ? items[index] : null;
        var stop = function () { event.preventDefault(); };
        if (event.key === 'ArrowDown' && index < items.length - 1) {
          stop(); focusItem(items[index + 1]);
        } else if (event.key === 'ArrowUp' && index > 0) {
          stop(); focusItem(items[index - 1]);
        } else if (event.key === 'Home' && items.length) {
          stop(); focusItem(items[0]);
        } else if (event.key === 'End' && items.length) {
          stop(); focusItem(items[items.length - 1]);
        } else if (node && event.key === 'ArrowRight') {
          var group = node.querySelector(':scope > [role=group]');
          if (!group) return;
          stop();
          if (group.hidden) { setExpanded(node, true); }
          focusItem(group.querySelector('[role=treeitem]') || node);
        } else if (node && event.key === 'ArrowLeft') {
          var own = node.querySelector(':scope > [role=group]');
          if (own && !own.hidden) { stop(); setExpanded(node, false); return; }
          var parent = parentOf(node);
          if (parent) { stop(); focusItem(parent); }
        } else if (node && (event.key === 'Enter' || event.key === ' ')) {
          stop();
          selectLeaf(node);
        }
      });
      tree.addEventListener('click', function (event) {
        var item = event.target && event.target.closest ? event.target.closest('[role=treeitem]') : null;
        if (!item || !tree.contains(item)) return;
        selectLeaf(item);
      });

      var counter = 0;
      function makeNode(label, detail, children, level) {
        counter += 1;
        var node = h('div', 'cr-tree-node');
        node.setAttribute('role', 'treeitem');
        node.dataset.nodeId = 'cr-node-' + counter;
        node.tabIndex = -1;
        node.setAttribute('aria-level', String(level || 1));
        node.appendChild(h('span', 'cr-tree-label', label));
        if (detail) node.appendChild(h('span', 'cr-tree-detail', ' ' + detail));
        if (children && children.length) {
          node.setAttribute('aria-expanded', 'false');
          var group = h('div', 'cr-tree-group');
          group.setAttribute('role', 'group');
          group.setAttribute('aria-label', label);
          group.hidden = true;
          children.forEach(function (child) { group.appendChild(child); });
          node.appendChild(group);
        } else {
          node.setAttribute('aria-selected', 'false');
        }
        return node;
      }

      function leaf(label, level) { return makeNode(label, '', null, level); }

      state.connector.fields.forEach(function (field) {
        var own = readersForField(field, readers);
        var isIdentity = ci(field.source) === ci(state.connector.key);
        tree.appendChild(makeNode(
          field.label + (isIdentity ? ' (identity field)' : ''),
          'source column: ' + field.source,
          own.map(function (reader) { return leaf(describeReader(reader), 2); }),
          1));
      });
      var unknownItems = [];
      (entry ? entry.unknowns : []).forEach(function (unknown) {
        unknownItems.push(leaf(unknown.reason, 2));
      });
      state.index.unknowns.forEach(function (unknown) {
        unknownItems.push(leaf(
          (unknown.recordName ? unknown.recordName + ' · ' + unknown.revAt + ': ' : '') + unknown.reason, 2));
      });
      if (unknownItems.length) {
        tree.appendChild(makeNode('Uninspected readers', 'shown as unknown, never guessed', unknownItems, 1));
      }
      var first = tree.querySelector('[role=treeitem]');
      if (first) first.tabIndex = 0;
      treeSection.appendChild(h('p', 'cr-tree-hint',
        'Arrow keys move and expand; Enter opens a branch or selects a reader.'));
      treeSection.appendChild(tree);
    }

    function renderUnknowns() {
      unknownsNode.textContent = '';
      if (!state.index) return;
      var entry = state.index.byId.get(state.connector ? state.connector.id : '');
      var items = [];
      (entry ? entry.unknowns : []).forEach(function (unknown) {
        items.push(unknown.reason);
      });
      /* Formulas that read no attributed source are record-level unknowns. */
      state.index.unknowns.forEach(function (unknown) {
        if (unknown.connectorId && state.connector &&
            unknown.connectorId === state.connector.id) {
          items.push(unknown.recordName + ' · ' + unknown.revAt + ': ' + unknown.reason);
        } else if (!unknown.connectorId) {
          items.push(unknown.recordName + ' · ' + unknown.revAt + ': ' + unknown.reason);
        }
      });
      if (!items.length) return;
      var box = h('details', 'cr-unknown-box');
      box.appendChild(h('summary', 'cr-unknown-summary',
        items.length + ' uninspected reader' + (items.length === 1 ? '' : 's') + ' — shown as unknown, never guessed'));
      box.appendChild(h('ul', 'cr-unknown-list', items.map(function (item) {
        return h('li', null, item);
      })));
      unknownsNode.appendChild(box);
    }

    function renderResults(outcome) {
      resultsNode.textContent = '';
      if (!outcome) return;
      resultsNode.appendChild(h('p', 'cr-verdict cr-verdict-' + outcome.verdict,
        outcome.verdict === 'fail' ? 'Rehearsal failed'
          : outcome.verdict === 'unknown' ? 'Rehearsal passed with unknowns'
          : 'Rehearsal passed'));
      var list = h('ul', 'cr-result-list');
      outcome.results.forEach(function (result) {
        var item = h('li', 'cr-result cr-result-' + result.verdict, [
          h('strong', null, result.verdict.toUpperCase() + ' — ' + describeResultReader(result.reader)),
          h('span', null, ' ' + result.detail)
        ]);
        if (result.examples && result.examples.length) {
          item.appendChild(h('ul', 'cr-examples', result.examples.map(function (line) {
            return h('li', null, line);
          })));
        }
        list.appendChild(item);
      });
      if (!outcome.results.length) {
        list.appendChild(h('li', 'cr-result cr-result-pass',
          'No recorded reader is affected by this change.'));
      }
      resultsNode.appendChild(list);
    }

    function describeResultReader(reader) {
      if (!reader) return 'the candidate mapping';
      switch (reader.kind) {
        case 'check': return 'candidate check';
        case 'identity': return 'identity field';
        case 'column': return 'column “' + reader.column + '”';
        case 'join': return 'recorded join (' + reader.role + ' key “' + reader.column + '”)';
        case 'join-copy': return 'recorded join copy “' + reader.label + '”';
        case 'formula': return 'formula “' + (reader.target ? reader.target.field : '?') + '”';
        case 'skill': case 'skill-mention': case 'skill-history': return reader.skillName || 'approved rule';
        default: return 'reader';
      }
    }

    return {
      panel: panel,
      state: state,
      selectConnector: function (id) { sourceSelect.value = id; resetCandidate(); pickConnector(id); },
      effectiveMapping: effectiveMapping,
      rehearse: runRehearsal,
      /* Selection readback for the dependency tree, whichever implementation
         is serving it: {vendor, value, label}. */
      treeSelection: function () {
        if (state.treeElement) {
          var value = null;
          try { value = state.treeElement.value; } catch (error) { value = null; }
          if (value === undefined || value === null || (Array.isArray(value) && !value.length)) {
            var vendorSelected = state.treeElement.querySelector('ui-tree-item[data-selected]');
            value = vendorSelected ? vendorSelected.getAttribute('value') : null;
          }
          return {
            vendor: true, value: value || null,
            label: value ? (state.treeValues.get(String(value)) || null) : null
          };
        }
        var selected = panel.querySelector('.cr-tree [role=treeitem][aria-selected="true"]');
        return { vendor: false, value: null, label: selected ? selected.textContent : null };
      }
    };
  }

  /* ------------------------------------------- source-editor open path

     The Rehearse affordance in the source editor raises
     'canvas-rehearsal-request'. This feature owns the listener: it opens an
     accessible dialog surface even when no work object is open, with the
     context it can assemble — the host's current context when the shared
     registry exposes one, otherwise the saved definitions, saved records and
     skills from this browser's own workspace storage, and the library's
     explicit apply as the save path. The host never needs a second listener. */

  var WORKSPACE_KEY = 'workspace.v1';

  function readHostWorkspace() {
    try {
      var raw = root.localStorage ? root.localStorage.getItem(WORKSPACE_KEY) : null;
      var data = raw ? JSON.parse(raw) : null;
      if (!data || typeof data !== 'object' || data.version !== 1) {
        return { records: [], skills: [] };
      }
      return {
        records: Array.isArray(data.records) ? data.records : [],
        skills: Array.isArray(data.skills) ? data.skills : []
      };
    } catch (error) {
      return { records: [], skills: [] };
    }
  }

  function hostContext(preselectId) {
    var api = root.CanvasInteractions;
    var ctx = null;
    if (api && typeof api.current === 'function') {
      try { ctx = api.current(); } catch (error) { ctx = null; }
    }
    if (!ctx || typeof ctx !== 'object') ctx = {};
    if (typeof ctx.readConnections !== 'function') {
      ctx.readConnections = function () {
        var library = root.CanvasLibrary;
        var read = library && library.core && library.core.readLibrary;
        try {
          return read ? read(root.localStorage).connectors : [];
        } catch (error) {
          return [];
        }
      };
    }
    if (!Array.isArray(ctx.records) || !Array.isArray(ctx.skills)) {
      var host = readHostWorkspace();
      if (!Array.isArray(ctx.records)) ctx.records = host.records;
      if (!Array.isArray(ctx.skills)) ctx.skills = host.skills;
    }
    if (typeof ctx.saveConnectionMapping !== 'function') {
      ctx.saveConnectionMapping = function (id, mapping) {
        var library = root.CanvasLibrary;
        if (!library || typeof library.saveConnectionMapping !== 'function') {
          return { ok: false, reason: 'unwired', message: 'saveConnectionMapping is not wired.' };
        }
        return library.saveConnectionMapping(id, mapping);
      };
    }
    if (preselectId) ctx.rehearsalConnectorId = preselectId;
    return ctx;
  }

  function browserDeps(ctx) {
    return {
      listConnections: function () { return ctx.readConnections(); },
      readSnapshot: function (id, options) {
        var library = root.CanvasLibrary;
        if (!library || typeof library.readConnectorSnapshot !== 'function') {
          return Promise.reject(new Error('CanvasLibrary.readConnectorSnapshot is not wired.'));
        }
        return library.readConnectorSnapshot(id, options || {});
      },
      rehearseMapping: function (id, candidate, options) {
        var library = root.CanvasLibrary;
        if (!library || typeof library.rehearseConnectorMapping !== 'function') {
          return Promise.reject(new Error('CanvasLibrary.rehearseConnectorMapping is not wired.'));
        }
        return library.rehearseConnectorMapping(id, candidate, options || {});
      },
      preselectId: ctx.rehearsalConnectorId
    };
  }

  var openDialog = null;
  var listenerInstalled = false;

  function createDialog() {
    var doc = root.document;
    if (!doc || !doc.body) return null;
    var backdrop = doc.createElement('div');
    backdrop.className = 'cr-dialog-backdrop';
    var dialog = doc.createElement('div');
    dialog.className = 'cr-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Rehearse a connector change');
    var container = doc.createElement('div');
    var close = doc.createElement('button');
    close.type = 'button';
    close.className = 'cr-button cr-dialog-close';
    close.textContent = 'Close';
    close.setAttribute('aria-label', 'Close the rehearsal surface');
    dialog.appendChild(container);
    dialog.appendChild(close);
    backdrop.appendChild(dialog);
    doc.body.appendChild(backdrop);
    var opener = doc.activeElement;
    function closeDialog() {
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
      doc.removeEventListener('keydown', onKey, true);
      openDialog = null;
      if (opener && typeof opener.focus === 'function') opener.focus();
    }
    function onKey(event) {
      if (event.key === 'Escape') { event.stopPropagation(); closeDialog(); }
    }
    close.addEventListener('click', closeDialog);
    doc.addEventListener('keydown', onKey, true);
    close.focus();
    return { backdrop: backdrop, dialog: dialog, container: container, close: closeDialog };
  }

  function openSurface(preselectId) {
    var doc = root.document;
    if (!doc) return null;
    if (!openDialog) openDialog = createDialog();
    if (!openDialog) return null;
    openDialog.container.textContent = '';
    var ctx = hostContext(preselectId);
    var handle = mount(ctx, openDialog.container, browserDeps(ctx));
    openDialog.handle = handle;
    openDialog.ctx = ctx;
    return handle;
  }

  function installListener() {
    var doc = root.document;
    if (!doc || listenerInstalled) return;
    listenerInstalled = true;
    doc.addEventListener('canvas-rehearsal-request', function (event) {
      openSurface(event && event.detail && event.detail.connectorId);
    });
  }

  /* ---------------------------------------------------------- registration */

  var registered = false;

  function registerInteraction() {
    if (registered) return false;
    var api = root.CanvasInteractions;
    if (!api || typeof api.register !== 'function') return false;
    api.register({
      id: FEATURE_ID,
      title: 'Rehearse a connector change',
      available: function (ctx) {
        return Boolean(ctx) && typeof ctx.readConnections === 'function';
      },
      render: function (ctx, container) {
        return mount(ctx, container, browserDeps(ctx || {}));
      }
    });
    registered = true;
    return true;
  }

  root.CanvasRehearsal = {
    FEATURE_ID: FEATURE_ID,
    core: core,
    mount: mount,
    register: registerInteraction,
    openSurface: openSurface,
    hostContext: hostContext
  };
  /* Boot order puts sdk.js and the shared registry ahead of this script, so
     the registry is already present here — register on load, like the other
     feature modules, and listen for the source-editor affordance. A later
     CanvasRehearsal.register() call is a no-op. */
  registerInteraction();
  installListener();
  if (typeof module === 'object' && module.exports) module.exports = root.CanvasRehearsal;
})(typeof window !== 'undefined' ? window : globalThis);
