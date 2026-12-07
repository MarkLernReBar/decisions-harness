# Surface

The typed operator surface: the stream contract, the job library, the generation-boundary
rules, and the Phase 0 adapter that converts a recorded `POST /api/work` stream to the
typed operation stream and back.

## Run it in the repository layout

This package is run with **`surface/` beside `prototype/` and `docs/`**, as it is in this
repository. It is not a standalone npm package, for two reasons:

- `src/legacy/events.ts` imports `../../../prototype/work-object.mjs`, the producer's own
  `validateWorkObject`. That import is deliberate: the canonical work object has one source
  of truth, and the adapter requires an answer's `object` to be exactly what that function
  returns rather than mirroring the shape here. TypeScript is set to `allowJs` so the
  import type-checks.
- `test/library.test.ts` reads `../../docs/design-partners/*.csv`, the design partners' job
  data the library is built from.

Copying `surface/` alone and running `npm ci && npm test` fails with
`ERR_MODULE_NOT_FOUND` for the missing `prototype/` (and `docs/`) sibling. Keep the layout
intact, or run the tests from a checkout that has both.

## Run the tests

```sh
cd surface
npm ci
npm test          # node --test over test/**/*.test.ts
npm run typecheck # tsc --noEmit -p .
```

Node 24 or newer runs the `.ts` files directly (type stripping); this repository uses Node
v26. The only runtime dependency is `zod`, plus `@assistant-ui/react` (pinned 0.15.38) for the
composer: ADR 0009 names it for the composer and attachments, it supports React 19, and
`useExternalStoreRuntime` lets the surface keep its own state.

`test/legacy-adapter.test.ts` reads every recorded stream under
`test/fixtures/legacy-streams/` (with `INDEX.md` naming each one's origin) and checks that
each line is a legacy event, that it converts to a valid operation, that it round-trips
exactly both ways, and that `classifyRun` agrees with the table in
`test/fixtures/legacy-corpus.ts`.
