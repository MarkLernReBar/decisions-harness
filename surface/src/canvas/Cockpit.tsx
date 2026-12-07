// The cockpit shell (ADR 0018, surface/DESIGN.md): the top bar, the phone summary, Your turn,
// and the stage sections the work column groups its flow into. The regions, hand-offs and
// requests draw themselves; this file only places them.
import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {criteriaStatus, findRegion, recordedViews, type FlowEntry, type JobState} from '../stream/store.ts';
import {turnItems} from './turn.ts';
import {stageDisplayState, stageLabel, jobStateLine} from './labels.ts';
import {CheckIcon, CrossIcon} from './icons.tsx';
import {fadeIn} from './motion.ts';
import {titleOf} from './Header.tsx';
import {StageTitle} from './stageTitle.ts';

// ------------------------------------------------------------------------------ theme

export type ThemeChoice = 'system' | 'light' | 'dark';
const THEMES: readonly ThemeChoice[] = ['system', 'light', 'dark'];

// The theme follows the device until the person picks one, and the pick lasts while the page is
// open. Nothing is kept in the browser's storage: the canvas keeps nothing there
// (test/canvas-motion.test.ts).
export function useTheme(): [ThemeChoice, () => void] {
  const [theme, setTheme] = useState<ThemeChoice>('system');
  const next = () => setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]!);
  return [theme, next];
}

function ThemeIcon({theme}: {theme: ThemeChoice}) {
  if (theme === 'light') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (theme === 'dark') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 2.4a5.6 5.6 0 0 1 0 11.2Z" fill="currentColor" />
    </svg>
  );
}

// ------------------------------------------------------------------------------ top bar

export function TopBar({state, where, theme, onTheme, tools, rewound = false}: {
  state: JobState;
  // The page shows an earlier step (ADR 0019): what the run waited for then cannot be answered.
  rewound?: boolean;
  // "Live", or "Replay · T07" — what this page is showing.
  where: string;
  theme: ThemeChoice;
  onTheme: () => void;
  tools?: ReactNode;
}) {
  const status = criteriaStatus(state);
  const met = status.filter((entry) => entry.met === true).length;
  const line = jobStateLine(state);
  const turn = turnItems(state);
  const waiting = turn.length;
  const first = turn[0];
  const themeWord = theme === 'system' ? 'Theme follows the device' : theme === 'light' ? 'Light theme' : 'Dark theme';
  return (
    <header className="topbar">
      <span className="brand">
        <svg className="brand-mark" viewBox="0 0 20 20" aria-hidden="true">
          <rect x="1.5" y="1.5" width="17" height="17" rx="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M6 10.4 8.7 13 14 7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="brand-word">Operator</span>
      </span>
      <span className="topbar-where">{where}</span>
      {state.frame ? (
        <span className="topbar-job" aria-hidden="true">
          <span className="topbar-title">{titleOf(state)}</span>
          <span className="topbar-state" data-tone={line.tone ?? undefined}>{line.text}</span>
          <span className="topbar-met">{met} of {status.length} met</span>
        </span>
      ) : null}
      <span className="topbar-tools">
        {first && !rewound ? (
          <button type="button" className="topbar-turn" data-jump="topbar" onClick={() => jumpTo(first.selector)}>
            <span className="pmark" data-p="you" aria-hidden="true" />
            Your turn{waiting > 1 ? ' · ' + waiting : ''}
          </button>
        ) : null}
        {tools}
        <button type="button" className="icon-button" data-theme-toggle onClick={onTheme} aria-label={themeWord + '. Change theme'} title={themeWord}>
          <ThemeIcon theme={theme} />
        </button>
      </span>
    </header>
  );
}

// ------------------------------------------------------------------------------ Your turn

// Moves the person to the controls the job waits on and puts focus on the first of them. The
// controls themselves stay where they are, with their evidence (DESIGN.md "Your turn").
export const jumpTo = (selector: string): void => {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({behavior: reduced ? 'auto' : 'smooth', block: 'center'});
  const control = target.querySelector<HTMLElement>('textarea, input, button:not(:disabled)');
  (control ?? target).focus({preventScroll: true});
};

export function YourTurn({state, rewound = false}: {state: JobState; rewound?: boolean}) {
  const items = turnItems(state);
  const ref = useRef<HTMLElement>(null);
  const shown = items.length > 0;
  useLayoutEffect(() => {
    if (shown && ref.current) fadeIn(ref.current, 220);
  }, [shown]);
  useEffect(() => {
    // Rewound, the list is what the run waited for then; Y does not jump into the past.
    if (!shown || rewound) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'y' && event.key !== 'Y') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const typing = (event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]');
      if (typing) return;
      event.preventDefault();
      jumpTo(items[0]!.selector);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  if (!shown) return null;
  return (
    <section ref={ref} className="yourturn" aria-label="Your turn">
      <p className="yourturn-head">
        <span className="pmark" data-p="you" aria-hidden="true" />
        Your turn
        <kbd className="key" aria-hidden="true">Y</kbd>
      </p>
      <ul className="yourturn-list">
        {items.map((item) => (
          <li key={item.key}>
            <button type="button" className="yourturn-item" data-jump={item.key} onClick={() => jumpTo(item.selector)}>
              <span className="yourturn-verb">{item.verb}</span>
              <span className="yourturn-text">{item.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------------------ stage sections

// The stage a flow entry belongs to, when the stream says.
const stageOfEntry = (state: JobState, entry: FlowEntry): string | null => {
  switch (entry.kind) {
    case 'region':
      return findRegion(state, entry.regionId)?.stageId ?? null;
    case 'handoff':
      return state.handoffs.find((handoff) => handoff.handoffId === entry.handoffId)?.stageId ?? null;
    case 'request':
      return state.requests.find((request) => request.requested.requestId === entry.requestId)?.requested.stageId ?? null;
    case 'recorded':
      return recordedViews(state)[entry.index]?.stageId ?? null;
  }
};

export interface FlowRun {
  stageId: string | null;
  // The second and later runs of one stage (the flow came back to it after another stage).
  continued: boolean;
  entries: Array<{entry: FlowEntry; index: number}>;
}

// Consecutive flow entries of one stage form a section. The flow's own order is kept exactly,
// so a stage the flow returns to gets a second, "continued" section rather than a reorder.
export const flowRuns = (state: JobState): FlowRun[] => {
  const runs: FlowRun[] = [];
  const seen = new Set<string | null>();
  state.flow.forEach((entry, index) => {
    const stageId = stageOfEntry(state, entry) ?? runs.at(-1)?.stageId ?? null;
    const last = runs.at(-1);
    if (last && last.stageId === stageId) {
      last.entries.push({entry, index});
      return;
    }
    runs.push({stageId, continued: seen.has(stageId), entries: [{entry, index}]});
    seen.add(stageId);
  });
  return runs;
};

export function StageSection({state, run, children}: {state: JobState; run: FlowRun; children: ReactNode}) {
  const index = run.stageId === null ? -1 : state.stages.findIndex((stage) => stage.stageId === run.stageId);
  const stage = index >= 0 ? state.stages[index] : undefined;
  const display = stage ? stageDisplayState(state.stageState[stage.stageId]) : 'active';
  return (
    <section className="stage-section" data-section-stage={run.stageId ?? ''} data-section-state={display} aria-label={stage ? stage.title : 'Work'}>
      {stage ? (
        <header className="stage-head">
          <span className="stage-num" aria-hidden="true">{index + 1}</span>
          <h3 className="stage-name">
            {stage.title}
            {run.continued ? <span className="stage-continued"> · continued</span> : null}
          </h3>
          <span className="stage-shape">{stageLabel(stage.shape)}</span>
          <span className="stage-status" data-state={display}>
            <span className="stage-status-mark" aria-hidden="true">
              {display === 'done' ? <CheckIcon /> : display === 'failed' || display === 'stopped' ? <CrossIcon /> : null}
            </span>
            {display === 'active' ? 'Running' : display === 'done' ? 'Done' : display === 'stopped' ? 'Stopped' : display === 'failed' ? 'Failed' : 'Waiting'}
          </span>
        </header>
      ) : null}
      <div className="stage-body">
        <StageTitle value={stage?.title ?? null}>{children}</StageTitle>
      </div>
    </section>
  );
}
