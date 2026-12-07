# Compose operator interactions around saved work objects

## Context

The workspace already renders model-produced work objects. An operator also needs to compare real reads, follow a selection, change a working assumption, and share only reviewed evidence. A whole new answer for each gesture loses the active revision and its evidence.

## Decision

Attach contextual interactions to a saved object and revision. Explicit selection and source bindings identify the affected records. Keep arithmetic, joins, UI navigation, scenario moves and exposure decisions in application code. Use the existing local model for constrained plans and evidence-dependent decisions. Shared controls use the pinned Vercel Web Components runtime and the same SDK bridge. The agent may invoke only explicitly offered local viewing actions, with scope and state checked again in the browser.

## Consequences

Older records remain readable. Additive interaction metadata carries reviewed choices between reads. A connector rehearsal modifies only the locally saved mapping on explicit apply. A handoff generates a reviewed file. These operations grant no remote write or recipient access.

An alternative was to regenerate a full interface on every turn. That would make local edits, keyboard focus, stable record identity and historical comparisons depend on another successful model response.
