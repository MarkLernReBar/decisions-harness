# decisions-harness

**ADR-backed operator agent workspace architecture with live source-backed artifacts, step-by-step execution rewind, decision-model-gated intake clarification, and operator-taught skills.**

`decisions-harness` specifies and verifies a typed workspace for operations teams across 19 Architecture Decision Records (`docs/adr/`), a zero-dependency Node prototype (`prototype/`), and a React 19 and TypeScript operator client (`surface/`) backed by 2,357 offline automated tests on Node 24+.

[![CI](https://github.com/MarkLernReBar/decisions-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/MarkLernReBar/decisions-harness/actions/workflows/ci.yml)
![Node 24+](https://img.shields.io/badge/node-24%2B-blue)
![Tests: 2,357 passed](https://img.shields.io/badge/tests-2357%20passed-brightgreen)
![ADRs: 19](https://img.shields.io/badge/ADRs-19-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

## Why standard approaches break

| Operator UX failure | Stateless chat-box copilots | What decisions-harness specifies and proves |
| --- | --- | --- |
| Ungrounded summaries and hallucinated citations | Ask a generative model to summarize records directly. Outputs drop rows, invent missing dates, and fabricate claims without row-level provenance. | Separates deterministic checks, extraction, and decision models from prose rendering (ADR 0004, ADR 0010, ADR 0013). Every cell and finding carries exact source excerpts, stated criteria, and explicit missing-record or blank-value distinctions. |
| Ambiguous requests executed silently against the wrong workflow | Guess the user's intent on an underspecified prompt and run an irreversible workflow without asking. | Gates intake on a decision-model separation check (ADR 0014). When competing jobs cannot be separated cleanly, the workspace asks one targeted clarification question instead of guessing. |
| Unverified external writes and opaque run history | Execute CRM updates inside a chat turn and scroll past intermediate state in a flat feed, leaving operators unable to audit what happened before a write. | Enforces explicit stage-named change gates with local CRM sandbox readback verification (ADR 0006, ADR 0011, ADR 0016). Renders the job as a cockpit with a live event ledger (ADR 0008, ADR 0018) and lets operators rewind to inspect exact run state at any step (ADR 0019). |
| Ephemeral chat text instead of editable live work objects | Return static Markdown tables that go stale the moment source data changes or an operator edits one assumption. | Produces validated work objects (`prototype/work-object.mjs`) with live source links, recomputed formulas from construction (ADR 0012), change inspection across snapshots, cohort edge analysis, and explicit carry-forward across multi-stage jobs (ADR 0015). |
| Repeated manual corrections lost between sessions | Reset operator judgment on every new thread, forcing teams to re-explain criteria and formatting rules daily. | Turns completed work and accepted corrections into inspectable, exportable operator skills and bounded local tools (ADR 0002, ADR 0003) that run against new exports without executing untrusted model code. |

## Verify in 30 seconds

Run the offline prototype suite with zero external packages, then install `surface/` dependencies and run the TypeScript check and full offline test suite:

```bash
git clone https://github.com/MarkLernReBar/decisions-harness.git
cd decisions-harness

# 1. Zero-dependency prototype unit tests (47 test files)
npm run test:prototype

# 2. Install typed surface dependencies and run full offline verification
npm --prefix surface ci
npm test
```

Captured output from `npm test`:

```text
> decisions-harness@0.1.0 test
> npm run test:prototype && npm run test:surface

> decisions-harness@0.1.0 test:prototype
> node scripts/run-prototype-tests.mjs
ℹ tests 1015
ℹ pass 985
ℹ fail 0
ℹ skipped 30
ℹ duration_ms 1026.555583

> decisions-harness@0.1.0 test:surface
> npm --prefix surface run typecheck && npm --prefix surface test

> typecheck
> tsc --noEmit -p .

> test
> node --test --test-reporter=spec "test/**/*.test.ts"
ℹ tests 1372
ℹ pass 1372
ℹ fail 0
ℹ skipped 0
ℹ duration_ms 7183.887458
```

The 30 skipped cases inside `npm run test:prototype` are opt-in local-model acceptance checks gated behind environment variables (`FIRST_TURN_LIVE=1`, `SKILL_TABLE_LIVE=1`, `ROW_DECISION_LIVE=1`, `CONNECTOR_DISPLAY_LIVE=1`, `ALLOCATION_LIVE=1`, `CANVAS_API_LIVE=1`, `CAPABILITY_LIVE=1`, `SDK_LIVE=1`). All 985 offline prototype tests and all 1,372 typed surface tests run deterministically with zero API keys and zero network access.

### Local interactive workspaces

Start either workspace locally on Node 24+:

```bash
# Prototype workspace with local CRM sandbox (downloads local llama.cpp + GGUF on first start)
npm start
# Optional live-server integration checks while the local workspace is running:
npm run test:live

# Typed React 19 + TypeScript cockpit dev server
npm --prefix surface run dev
```

## Architecture

One typed operation stream connects intake routing, multi-stage execution, gated external writes, readback checks, cockpit rendering, step-by-step rewind, and reusable operator skills.

```mermaid
flowchart LR
    REQ["Operator request +<br/>CSV, notes, or CRM read"] --> INT["Decision-model intake gate<br/>ADR 0014"]
    INT -->|Ambiguous| ASK["Clarification prompt<br/>no silent guess"]
    INT -->|Separated job| STG["Staged execution + carry-forward<br/>ADR 0012, 0013, 0015"]
    STG --> GATE["Change gate + CRM readback<br/>ADR 0006, 0011, 0016"]
    GATE --> STREAM["Typed operation stream<br/>surface/src/legacy/events.ts"]
    STREAM --> COCKPIT["Job cockpit + live ledger<br/>ADR 0008, 0009, 0018"]
    STREAM --> REWIND["Step-by-step rewind<br/>ADR 0019"]
    COCKPIT --> SKILLS["Operator-taught skills and tools<br/>ADR 0002, 0003, 0007"]
```

## Architecture decision records

Every design boundary is documented in `docs/adr/` and exercised by automated checks in `prototype/` and `surface/`:

| ADR | Title | Core architectural rule |
| --- | --- | --- |
| [0001](docs/adr/0001-use-vercel-ui-sdk.md) | Use Vercel UI SDK for the workspace and agent-created artifacts | Standardize workspace components and agent-created artifacts on one inspectable UI SDK without executing model-emitted code. |
| [0002](docs/adr/0002-learn-skills-and-preferences.md) | Learn skills and preferences from operator work | Capture completed runs, evidence requirements, and operator corrections as reusable skills and scoped preferences. |
| [0003](docs/adr/0003-let-skills-create-tools.md) | Let skills create and reuse tools | Allow skills to author bounded local tools, run them in isolation within existing permissions, and verify outputs against sources before reuse. |
| [0004](docs/adr/0004-select-models-on-operator-tasks.md) | Select models on operator tasks | Complete core operator journeys with frontier generative models disabled by routing classification and extraction to decision models. |
| [0005](docs/adr/0005-build-connectors-and-extend-primitives.md) | Build connectors and extend the workspace vocabulary | Let operators connect unfamiliar exports or OpenAPI endpoints and map incoming records to extensible workspace types. |
| [0006](docs/adr/0006-test-private-reads-with-a-local-crm.md) | Test private reads with a local CRM | Exercise authenticated reads, day-two snapshot drift, and grant revocation against an ephemeral loopback CRM sandbox. |
| [0007](docs/adr/0007-operator-interactions.md) | Compose operator interactions around saved work objects | Attach change inspection, reconciliation, linked selection, cohort edges, and audience briefs directly to saved work objects. |
| [0008](docs/adr/0008-live-ledger-motion.md) | Show live work as a ledger with one-shot, event-driven motion | Render in-flight row decisions as a live ledger with immediate state commits, one-shot event transitions, and reduced-motion compliance. |
| [0009](docs/adr/0009-one-surface-for-every-operator-job.md) | Build one surface for every operator job | Unify all operator jobs onto one React 19 and TypeScript client (`surface/`) backed by a typed operation stream contract. |
| [0010](docs/adr/0010-state-what-a-check-proves.md) | State what a criterion's check proves | Require every criterion check to declare the exact evidence invariant it establishes rather than hiding behind a pass label. |
| [0011](docs/adr/0011-check-changes-from-the-values-read.md) | Check a change from the values it read | Verify external writes by reading back target values and confirming control records stayed untouched. |
| [0012](docs/adr/0012-recompute-measures-and-plans-from-their-construction.md) | Recompute measures and plans from their construction | Recompute derived totals, differences, and plans deterministically from their structured construction instead of trusting prose arithmetic. |
| [0013](docs/adr/0013-classify-fire-and-cite-by-stated-rules.md) | Classify, fire and cite by stated rules | Evaluate classification, alert firing, and citations strictly against explicit operator rules and observed record values. |
| [0014](docs/adr/0014-intake-asks-when-the-decision-model-cannot-separate-jobs.md) | Ask the operator when the decision model cannot separate the jobs | Require intake to pause and ask the operator when the decision model cannot separate candidate job types. |
| [0015](docs/adr/0015-a-later-stage-carries-an-earlier-stage-result.md) | A later stage works on what an earlier stage settled | Pass structured results explicitly from earlier stages into downstream stages and enforce stage-truth consistency. |
| [0016](docs/adr/0016-change-gate-stage.md) | A change policy names the stage that requests its gate | Bind every gated write policy to the exact stage authorized to request operator approval. |
| [0017](docs/adr/0017-a-trace-walk-ends-where-the-path-does.md) | A trace walk ends where the path does, and says only what the records show | Stop causal trace walks at the boundary of observed records and forbid extrapolating beyond recorded evidence. |
| [0018](docs/adr/0018-the-canvas-is-a-job-cockpit.md) | The canvas is a job cockpit, not a feed | Present contract criteria, live work, evidence inspection, and verification proof in a structured cockpit layout rather than a chat log. |
| [0019](docs/adr/0019-rewind-shows-the-run-as-it-stood-at-any-step.md) | Rewind shows the run as it stood at any step | Reconstruct the exact cockpit state, evidence, and active holds at any prior step in the operation stream. |

## Repository layout

| Path | Contents |
| --- | --- |
| `GLOSSARY.md` | Shared domain vocabulary for operators, live artifacts, revisions, skills, connectors, decision-led runs, and mixed runs. |
| `docs/adr/` | The 19 accepted Architecture Decision Records (`0001` through `0019`). |
| `docs/` | Operator workspace design specs, runtime stream contract, skill workflow guide, and synthetic design-partner job catalogs (`docs/design-partners/`). |
| `prototype/` | Zero-dependency Node workspace implementation, work-object validator (`work-object.mjs`), local CRM sandbox, operator interaction modules, and 47 offline unit test suites. |
| `surface/` | Typed React 19 and TypeScript operator client, server engines, legacy stream adapter, 77-job library fixtures, and 1,372 offline tests. |
| `scripts/` | Deterministic offline test runner (`run-prototype-tests.mjs`). |

<!-- PORTFOLIO_STACK_START -->
## Part of the Proof-Carrying Agents stack

Every repository under [`MarkLernReBar`](https://github.com/MarkLernReBar) replaces an agent guess with a mechanical proof.

| Layer | Repository | Mechanical guarantee |
| --- | --- | --- |
| Perception and decisions | [`decision-spec`](https://github.com/MarkLernReBar/decision-spec) | Selection over generation makes hallucinated citations unrepresentable |
| Perception and decisions | [`evidence-web`](https://github.com/MarkLernReBar/evidence-web) | Per-hop DNS pinning and structural CAPTCHA guards block SSRF and fake empty results |
| Perception and decisions | [`mail-oracle`](https://github.com/MarkLernReBar/mail-oracle) | RFC 1035 DNS topology and a 4-tier colleague lattice replace blind email guessing |
| Perception and decisions | [`measured-osint-skills`](https://github.com/MarkLernReBar/measured-osint-skills) | Holdout-measured OSINT playbooks backed by stdlib identity and write guards |
| Tools, streams, and effects | [`mcp-grant-proxy`](https://github.com/MarkLernReBar/mcp-grant-proxy) | Zero raw API keys inside the agent process via single-use HMAC-SHA256 grants |
| Tools, streams, and effects | [`agui-replay-ledger`](https://github.com/MarkLernReBar/agui-replay-ledger) | Crash-safe, tenant-isolated, hash-chained AG-UI stream replay in one SQLite file |
| Tools, streams, and effects | [`django-tenant-outbox`](https://github.com/MarkLernReBar/django-tenant-outbox) | Pre-effect authority checks and two-phase effect-once idempotency prevent double-charges |
| Tools, streams, and effects | [`durable-agent-kernel`](https://github.com/MarkLernReBar/durable-agent-kernel) | Fencing-token leases, lane circuit breakers, phase reconciliation, and readback-verified release replace brittle cron loops |
| Operator workspaces | [`decisions-harness`](https://github.com/MarkLernReBar/decisions-harness) (this repo) | ADR-backed operator workspace with live source-backed artifacts, step-by-step rewind, and decision-model-gated intake |
| Evals and governance | [`agent-behavior-eval`](https://github.com/MarkLernReBar/agent-behavior-eval) | Paired A/B workspaces, negative controls, and null-replay calibration expose fake eval wins |
| Evals and governance | [`arch-check`](https://github.com/MarkLernReBar/arch-check) | AST import boundaries and repo-verified YAML claims block architecture drift in CI |
| Fleet operations | [`survive-cap`](https://github.com/MarkLernReBar/survive-cap) | Kaplan-Meier survival curves and SHA-256 snapshot seals stop 2.4x queue overbooking |
| Fleet operations | [`bb-change-gate`](https://github.com/MarkLernReBar/bb-change-gate) | Zero-LLM `flock` SHA-256 gate skips unchanged cron ticks at $0 |
<!-- PORTFOLIO_STACK_END -->

## License

MIT. See [LICENSE](LICENSE).
