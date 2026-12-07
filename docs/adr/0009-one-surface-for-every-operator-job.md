# Build one surface for every operator job

Status: accepted, 2026-12-05. Mark chose the React and TypeScript stack and approved the plan. Specification: [One surface for every operator job](../universal-operator-surface.md).

## Context

The workspace answers one request with one work object, and contextual interactions attach to that object ([ADR 0007](0007-operator-interactions.md)). The design partners' 77 jobs do not fit one object. Classified by the shape of their work, all 77 fall into eight shapes: screen, investigate, measure, plan, define, change, monitor and communicate. 24 of them split between two or three shapes, and many end in a step of another kind: a write, a correction sent to the people who received a wrong answer, a check of the next batch ([operator-job-shapes.csv](../design-partners/operator-job-shapes.csv)).

## Decision

- The job is the unit of work. Intake extracts a job frame with its done-when criteria. A decision model maps the frame to a program of shape stages from a job library. When no program fits, the small open model proposes one, the harness verifies each operation ([ADR 0004](0004-select-models-on-operator-tasks.md)), and the operator confirms it before it runs.
- The canvas is assembled from typed regions, with one vocabulary per shape, opened and filled by a typed stream of operations. Regions are saved with the job's revision. A later turn adds or amends stages; the surface is never regenerated.
- Every operation names its producer. A generative model may write prose fields and propose programs. It may not set a disposition, a number, a write or a criterion result. A contract test enforces this.
- Writes and publishing pass a gate bound to the exact action, with its preview, replay and way back. The approval is checked again before the action runs, and the result is read back from the destination.
- A job is done only when its done-when criteria are checked true. Stopped, failed and refused are named states that keep the partial work.
- Motion follows [ADR 0008](0008-live-ledger-motion.md) unchanged. The harness reports progress as events, so that every movement on screen corresponds to work.
- Stack: React and TypeScript (Vite) in `surface/`, with assistant-ui for the composer and conversation and UI SDK's React bindings (`@ui-sdk/react`) where a behavior is needed. The stream contract is zod schemas in `surface/src/contracts/`, validated by the harness before it writes a line and by the surface before it applies one. The harness stays in `live.mjs`; the job runtime is TypeScript that Node runs directly, loaded by `live.mjs`.

## Consequences

- One surface carries all 77 jobs. Adding a job means adding a library program and its fixtures, not a screen.
- The generation rule bounds model cost and latency, and runs are decision-led by default.
- The current workspace stays as the reference until the new surface passes the same journeys. Its browser suites are rewritten for the new surface.
- A new region kind needs review, as a new component does now.
- Every job needs fixtures with a known done-when outcome before its phase can be accepted.

## Alternatives

- **One purpose-built tool per job.** That is 77 screens with no composition across shapes. Rejected.
- **Generate the interface for each request with the model.** Rejected for the reasons in ADR 0007, and because it would put the generative model in charge of what the operator sees and relies on.
- **Chat with tool cards only.** A job needs a lasting surface with several regions, which a message thread does not keep. Rejected; the conversation remains beside the canvas.
- **More block kinds on the work object.** A work object cannot express stages, gates or done-when criteria. Rejected.
- **Extend the vanilla workspace instead of moving to React and TypeScript.** It keeps the current tests but gives no static types at the stream boundary and cannot use assistant-ui. Rejected on 2026-12-05.
