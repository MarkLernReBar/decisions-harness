/* Skills client — the private, browser-owned rule store.
 *
 * A skill is a rule the operator approved here: a name, plain-language
 * instructions, and 2–6 ordered outcome labels. It is data. This file
 * validates that data, keeps the browser copy, and reads/writes the small
 * versioned export. It never calls a model, a network service, or eval().
 *
 * Loaded as a classic script before workspace.js; exposes window.SkillsClient.
 */
(function (root) {
  'use strict';

  var NAME_MAX = 80;
  var INSTRUCTIONS_MAX = 2000;
  var OUTCOMES_MIN = 2;
  var OUTCOMES_MAX = 6;
  var OUTCOME_MAX = 60;
  var EXPORT_FORMAT = 'operator-skill';
  var EXPORT_VERSION = 1;
  var MAX_FILE_BYTES = 64 * 1024;

  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  function trim(value) {
    return text(value).replace(/\r\n/g, '\n').trim();
  }

  function newId() {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') {
      return 'skl_' + root.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    }
    return 'skl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  /* Shape a candidate rule without judging it: the review screen shows what
     arrived, including what is wrong, so the operator can correct it. */
  function toReview(raw) {
    var source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    var outcomes = Array.isArray(source.outcomes) ? source.outcomes.map(text) : [];
    return {
      name: text(source.name),
      instructions: text(source.instructions),
      outcomes: outcomes
    };
  }

  /* The single validator for teaching, import and stored data. */
  function readSkill(raw) {
    var candidate = toReview(raw);
    var name = trim(candidate.name);
    var instructions = trim(candidate.instructions);
    var outcomes = candidate.outcomes.map(trim);
    var errors = {};
    var outcomeError = '';

    if (!name) errors.name = 'Give the rule a name.';
    else if (name.length > NAME_MAX) errors.name = 'Use at most ' + NAME_MAX + ' characters for the name.';

    if (!instructions) errors.instructions = 'Describe what the rule should decide.';
    else if (instructions.length > INSTRUCTIONS_MAX) errors.instructions = 'Use at most ' + INSTRUCTIONS_MAX + ' characters for the instructions.';

    if (outcomes.length < OUTCOMES_MIN) {
      outcomeError = 'Add at least ' + OUTCOMES_MIN + ' outcome labels.';
    } else if (outcomes.length > OUTCOMES_MAX) {
      outcomeError = 'Use at most ' + OUTCOMES_MAX + ' outcome labels.';
    } else if (outcomes.some(function (label) { return label === ''; })) {
      /* An empty row is visible in the editor. Saving must not silently drop
         it, or the approved rule would differ from the reviewed one. */
      outcomeError = 'Every outcome label needs text. Remove or fill the empty one.';
    } else if (outcomes.some(function (label) { return label.length > OUTCOME_MAX; })) {
      outcomeError = 'Keep each outcome label to ' + OUTCOME_MAX + ' characters.';
    } else {
      var seen = new Set();
      var duplicate = outcomes.some(function (label) {
        var key = label.toLowerCase();
        if (seen.has(key)) return true;
        seen.add(key);
        return false;
      });
      if (duplicate) outcomeError = 'Outcome labels must be distinct.';
    }
    if (outcomeError) errors.outcomes = outcomeError;

    return {
      ok: !errors.name && !errors.instructions && !errors.outcomes,
      errors: errors,
      skill: { name: name, instructions: instructions, outcomes: outcomes }
    };
  }

  /* Stored skills are minimal: no records, no material, no sample data. */
  function normalizeStoredSkill(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var checked = readSkill(raw);
    if (!checked.ok) return null;
    var now = new Date().toISOString();
    return {
      id: trim(raw.id) || newId(),
      name: checked.skill.name,
      instructions: checked.skill.instructions,
      outcomes: checked.skill.outcomes.slice(),
      requiredConnectorIds: Array.isArray(raw.requiredConnectorIds)
        ? Array.from(new Set(raw.requiredConnectorIds.filter(function (id) { return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id); })))
        : [],
      disabled: raw.disabled === true,
      createdAt: text(raw.createdAt) || now,
      updatedAt: text(raw.updatedAt) || text(raw.createdAt) || now
    };
  }

  /* A saved revision may name the rule that produced it. That link survives
     the rule's later removal, so it carries a copy of the approved wording. */
  function normalizeRevisionSkill(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var checked = readSkill(raw);
    return checked.ok ? checked.skill : null;
  }

  function slug(value) {
    var base = trim(value).toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/g, '');
    return base || 'skill';
  }

  function exportFilename(skill) {
    return slug(skill && skill.name) + '.json';
  }

  function exportDocument(skill) {
    var checked = readSkill(skill);
    if (!checked.ok) throw new Error(checked.errors.name || checked.errors.instructions || checked.errors.outcomes);
    return JSON.stringify({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      skill: checked.skill
    }, null, 2) + '\n';
  }

  /* Reading a file is untrusted input handling: size, JSON, format and
     version are checked, and only the three rule fields are read. */
  function parseExport(source) {
    if (typeof source !== 'string') {
      return { ok: false, message: 'That file could not be read as text.' };
    }
    if (source.length > MAX_FILE_BYTES) {
      return { ok: false, message: 'This file is larger than a skill export.' };
    }
    var data;
    try {
      data = JSON.parse(source);
    } catch (error) {
      return { ok: false, message: 'This file is not an Operator skill export.' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.format !== EXPORT_FORMAT) {
      return { ok: false, message: 'This file is not an Operator skill export.' };
    }
    if (data.version !== EXPORT_VERSION) {
      return { ok: false, message: 'Only version ' + EXPORT_VERSION + ' of the Operator skill export is supported.' };
    }
    if (!data.skill || typeof data.skill !== 'object' || Array.isArray(data.skill)) {
      return { ok: false, message: 'This file is not an Operator skill export.' };
    }
    return { ok: true, skill: toReview(data.skill) };
  }

  var api = {
    NAME_MAX: NAME_MAX,
    INSTRUCTIONS_MAX: INSTRUCTIONS_MAX,
    OUTCOMES_MIN: OUTCOMES_MIN,
    OUTCOMES_MAX: OUTCOMES_MAX,
    OUTCOME_MAX: OUTCOME_MAX,
    EXPORT_FORMAT: EXPORT_FORMAT,
    EXPORT_VERSION: EXPORT_VERSION,
    MAX_FILE_BYTES: MAX_FILE_BYTES,
    toReview: toReview,
    readSkill: readSkill,
    normalizeStoredSkill: normalizeStoredSkill,
    normalizeRevisionSkill: normalizeRevisionSkill,
    slug: slug,
    exportFilename: exportFilename,
    exportDocument: exportDocument,
    parseExport: parseExport,
    newId: newId
  };

  root.SkillsClient = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
