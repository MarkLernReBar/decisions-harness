// The scenario-inputs region: the inputs both cases take, each with its baseline and scenario
// values, the ones that differ marked, and the constants shown but never editable. While the
// job holds an open scenario request, the inputs are editable; sending posts exactly the
// person's change through the live client — the canvas computes nothing (ADR 0012).
import {useState} from 'react';
import {scenarioOfStage, scenarioValues, type JobState, type RegionState} from '../../stream/store.ts';
import {formatNumber} from '../labels.ts';
import {RegionShell} from './RegionShell.tsx';

export interface ScenarioChangeBody {
  stepId: string;
  baseline?: number;
  scenario?: number;
}

export function ScenarioInputsRegion({state, region, editable, answering, answerErrors, onChange}: {
  state: JobState;
  region: RegionState;
  // Editing is a live-run affordance: the runtime recalculates what a change starts.
  editable: boolean;
  // The answer-flight and refusal flags, keyed like every other answer: 'request:<id>'.
  answering: Record<string, boolean>;
  answerErrors: Record<string, string>;
  onChange: (requestId: string, scenarioId: string, body: ScenarioChangeBody) => void;
}) {
  const scenario = scenarioOfStage(state, region.stageId);
  if (!scenario) {
    return (
      <RegionShell region={region}>
        <p className="region-notice">No scenario was set in this stage yet.</p>
      </RegionShell>
    );
  }
  const values = scenarioValues(scenario);
  const byId = new Map(values.map((value) => [value.stepId, value] as const));
  const inputs = scenario.steps.filter((step) => step.op === 'input');
  const constants = scenario.steps.filter((step) => step.op === 'constant');
  const request = state.requests.find((candidate) =>
    candidate.requested.kind === 'scenario'
    && candidate.requested.scenarioId === scenario.scenarioId
    && candidate.answer === null);
  const canEdit = editable && request !== undefined && !state.error && !state.ended;
  const pending = request !== undefined && answering['request:' + request.requested.requestId] === true;
  const answerError = request !== undefined ? answerErrors['request:' + request.requested.requestId] ?? null : null;

  return (
    <RegionShell region={region}>
      <p className="scenario-cases">
        {scenario.baselineLabel} <span className="eq">against</span> {scenario.scenarioLabel}
      </p>
      {canEdit && request ? (
        <p className="scenario-editable-note">Change a value and send it; code recalculates both cases and the gap.</p>
      ) : null}
      <ul className="scenario-inputs" data-scenario={scenario.scenarioId}>
        {inputs.map((step) => (
          <InputRow
            key={step.stepId}
            stepId={step.stepId}
            label={step.label}
            baseline={byId.get(step.stepId)!.baseline}
            scenario={byId.get(step.stepId)!.scenario}
            editable={canEdit}
            pending={pending}
            requestId={request?.requested.requestId ?? ''}
            scenarioId={scenario.scenarioId}
            onChange={onChange}
          />
        ))}
      </ul>
      {answerError ? <p className="request-refused" role="alert">{answerError}</p> : null}
      <ConstantsLine constants={constants.map((step) => [step.stepId, byId.get(step.stepId)!.baseline] as const)} />
    </RegionShell>
  );
}

function InputRow({stepId, label, baseline, scenario, editable, pending, requestId, scenarioId, onChange}: {
  stepId: string;
  label: string;
  baseline: number;
  scenario: number;
  editable: boolean;
  pending: boolean;
  requestId: string;
  scenarioId: string;
  onChange: (requestId: string, scenarioId: string, body: ScenarioChangeBody) => void;
}) {
  const [baselineText, setBaselineText] = useState<string | null>(null);
  const [scenarioText, setScenarioText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const differs = baseline !== scenario;
  const entered = (text: string | null, current: number): number | undefined => {
    if (text === null || text.trim() === '') return undefined;
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) throw new Error('“' + text.trim() + '” is not a number.');
    if (parsed === current) return undefined;
    return parsed;
  };
  const send = () => {
    setError(null);
    let newBaseline: number | undefined;
    let newScenario: number | undefined;
    try {
      newBaseline = entered(baselineText, baseline);
      newScenario = entered(scenarioText, scenario);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    if (newBaseline === undefined && newScenario === undefined) {
      setError('No value changed yet.');
      return;
    }
    onChange(requestId, scenarioId, {stepId, ...(newBaseline !== undefined ? {baseline: newBaseline} : {}), ...(newScenario !== undefined ? {scenario: newScenario} : {})});
  };
  return (
    <li className="scenario-input" data-step={stepId} data-differs={differs ? 'true' : 'false'}>
      <span className="scenario-input-label">{label}</span>
      {differs ? <span className="difference-kind" data-kind-chip="differs">Differs</span> : null}
      <div className="scenario-input-values">
        <label className="scenario-case">
          <span>Baseline</span>
          {editable ? (
            <input
              type="text"
              inputMode="decimal"
              data-case="baseline"
              disabled={pending}
              aria-label={label + ', baseline'}
              placeholder={formatNumber(baseline)}
              value={baselineText ?? ''}
              onChange={(event) => setBaselineText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') send();
              }}
            />
          ) : (
            <span className="scenario-value" data-case="baseline">{formatNumber(baseline)}</span>
          )}
        </label>
        <label className="scenario-case">
          <span>Scenario</span>
          {editable ? (
            <input
              type="text"
              inputMode="decimal"
              data-case="scenario"
              disabled={pending}
              aria-label={label + ', scenario'}
              placeholder={formatNumber(scenario)}
              value={scenarioText ?? ''}
              onChange={(event) => setScenarioText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') send();
              }}
            />
          ) : (
            <span className="scenario-value" data-case="scenario">{formatNumber(scenario)}</span>
          )}
        </label>
        {editable ? (
          <button type="button" className="primary scenario-send" data-send={stepId} disabled={pending} onClick={send}>
            Send
          </button>
        ) : null}
      </div>
      {error ? <p className="scenario-input-error" role="alert">{error}</p> : null}
    </li>
  );
}

function ConstantsLine({constants}: {constants: readonly (readonly [string, number])[]}) {
  const [open, setOpen] = useState(false);
  if (!constants.length) return null;
  return (
    <div className="scenario-constants" data-constants={constants.length}>
      <button type="button" className="construction-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Constants, the same in both cases · {constants.length}
      </button>
      {open ? (
        <p className="scenario-constants-list">
          {constants.map(([stepId, value], index) => (
            <span key={stepId}>{index > 0 ? ' · ' : ''}{stepId} {formatNumber(value)}</span>
          ))}
        </p>
      ) : null}
    </div>
  );
}
