# A trace walk ends where the path does, and says only what the records show

Status: accepted, 2026-12-06, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). It settles findings H1–H3, M1–M3 and L1–L3 of the D3 review, and rests on [ADR 0010](0010-state-what-a-check-proves.md) and [ADR 0015](0015-a-later-stage-carries-an-earlier-stage-result.md). Code: `surface/server/engines/investigate.ts` (`investigateTrace`, `causeOf`, `traceFieldValue`); contract: `surface/src/contracts/stage-config.ts` (`InvestigateTrace.offPath`, the `work` part of a trace-finding fill).

## Context

`investigateTrace` serves 18 stage configs. The review found it saying more, and less, than the records show:

- Once every expected step had been met, `expected[cursor] ?? event.step` made each later event its own "expected step", so a path that finished cleanly was reported as diverged.
- A path whose records ended early marked no divergence at all, so the run reported no finding while the step the job exists to find had not happened.
- A cause said an expected step "never happened" without looking at the events after the divergence, although T15's log and M11's registration did come later.
- Three field values asserted a verdict no code computed: M05 listed notes and page views as "leads worked", T15 could only say "Overturned", and E11 called a comparison invalid without reading it.
- A subject was the first of several matches, and a rule was the first rule with a name two rules share.

## Decision

1. **A complete path ends the walk.** Once the last expected step is met in order, later events are not divergences. The one exception is declared in the config: `offPath` names steps that leave a complete path (E05's source page). Its divergence step is the event's own step.
2. **A path that stops short is marked on the last event read**, with the step expected next and the note "no event of that step follows this event". The divergence carries `kind`: `mismatch`, `stalled` or `off-path`.
3. **"Never happened" is said only when no later event has the step.** When one does, the cause says it happened later, at that event, after the diverging one, and cites both.
4. **A value states what the records support.** Only events of the config's work step are work (`work.step`, which a stage's config must place with one of its own step matchers). The assumption verdict comes from the order of the stated steps: Confirmed when each came before the next, Overturned when a pair is reversed or when a step the config places and the process does not state (T15's email) falls between two stated ones. A repeat of a stated step, or a record the config does not place, between two stated steps is cited and decides nothing. A stated step with no record gives no verdict. A comparison is called invalid only when the readout's own comparison line is over the sent while some bounced. Figures that do not reconcile are a mismatch, not a verdict. When the records do not establish a value, the operator's question says what is missing or what disagrees (`traceFieldGap`).
5. **A subject and a rule are one record or a stop.** More than one match stops the trace with the count. A rule the record names only by name is narrowed, when several share it, to those whose stated `match` values held on the changed record. A value is read from the record only if its field has no later change in the field history; a rule that names a field that changed since stays a candidate.

## Consequences

- Recorded streams of the jobs whose cause named a later step change wording and cite one more record (T01, M04, T15, M11); E11 and M05 cite one more record; E05's divergence note and cause are reworded.
- A config that wants a divergence after a complete path must say so with `offPath`. Without it, the same events end the trace with no divergence and no cause, and a job whose `cause-cited` check needs one fails honestly.
- Two rules with the same name and no distinguishing stated values stop a trace whose divergence they made. The tenant holds one such pair ("Inbound to North America", rule-00010 and rule-00014); no job's divergence is made by it. "Plant routing by billing location" (rule-00008 and rule-00012) is told apart by rule-00012's stated values.

## Alternatives considered

- Keep treating an event after a complete path as a divergence at its own step. Rejected: it reports a clean path as diverged and states a cause that denies the event.
- Add the rule id to the field-history record. Rejected for now: it changes the tenant model and every scenario that writes a rule-made change, for a case the stated `match` values settle.
- Derive E05's divergence from its expected path by adding a third step. Rejected: there is no record that step could match.
