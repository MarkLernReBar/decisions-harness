// The choice card: when the decision model cannot tell the nearest library jobs apart, the
// person who asked can. The card shows the request, why intake asks (with the scores), one
// button per candidate and "None of these". Picking a candidate re-posts the request with
// `chosenFrom`; "None of these" starts nothing and puts the request back in the composer
// (docs/operator-surface-runtime.md, "How a job runs", step 1).
import {useAui} from '@assistant-ui/react';
import {useEffect, useRef} from 'react';
import type {IntakeChoice} from '../contracts/intake.ts';
import {fadeIn} from '../canvas/motion.ts';

export function ChoiceCard({choice, busy, onChoose, onNone}: {
  choice: IntakeChoice;
  busy: boolean;
  onChoose: (jobId: string) => void | Promise<void>;
  onNone: () => void;
}) {
  const aui = useAui();
  const card = useRef<HTMLElement>(null);
  // The card is a change the person caused; it fades in once, and reduced motion keeps only
  // that 150 ms opacity change (ADR 0008).
  useEffect(() => {
    if (card.current) fadeIn(card.current, 200);
  }, []);

  const none = () => {
    // The request goes back into the composer, so the person can edit or send it again.
    aui.composer.setText(choice.request, {origin: 'user'});
    onNone();
  };

  return (
    <section className="card choice-card" aria-label="Choose the library job" data-choice-card ref={card}>
      <p className="k">Which job?</p>
      <p className="req choice-request">{choice.request}</p>
      <p className="choice-reason">{choice.reason}</p>
      <div className="choice-actions">
        {choice.candidates.map((candidate, index) => (
          <button
            key={candidate.jobId}
            type="button"
            className="choice-candidate"
            data-choice={candidate.jobId}
            disabled={busy}
            autoFocus={index === 0}
            onClick={() => void onChoose(candidate.jobId)}
          >
            <span className="choice-title">{candidate.title}</span>
            <span className="choice-trigger">{candidate.triggerText}</span>
          </button>
        ))}
        <button type="button" className="choice-none" data-choice="none" disabled={busy} onClick={none}>
          None of these
        </button>
      </div>
      <p className="replay-note choice-note">No job starts until you choose.</p>
    </section>
  );
}
