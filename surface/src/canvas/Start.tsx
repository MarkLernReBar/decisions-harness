// The start view's library (ADR 0018): the jobs the harness can run, by shape, each with the
// moment it is for and what done looks like. A job can fill the composer with its title, or open
// its recorded run when there is one. Nothing starts until the person sends.
import {useLayoutEffect, useRef, useState} from 'react';
import {useAui} from '@assistant-ui/react';
import {LIBRARY, type LibraryEntry} from './library.ts';
import {stageLabel} from './labels.ts';
import {fadeIn} from './motion.ts';

const SHAPES = ['investigate', 'change', 'screen', 'measure', 'plan', 'communicate', 'define', 'monitor'] as const;

export function StartLibrary({recorded}: {recorded: ReadonlySet<string>}) {
  const aui = useAui();
  const [shape, setShape] = useState<string>('all');
  const [open, setOpen] = useState<string | null>(null);
  const jobs = shape === 'all' ? LIBRARY : LIBRARY.filter((job) => job.shapes.includes(shape));
  const use = (job: LibraryEntry) => {
    aui.composer.setText(job.title, {origin: 'user'});
    const field = document.getElementById('composer-request') as HTMLTextAreaElement | null;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  };
  return (
    <section className="library" aria-labelledby="libraryTitle">
      <div className="library-head">
        <h2 className="library-title" id="libraryTitle">Or start from the library</h2>
        <p className="library-lede">{LIBRARY.length} jobs, each with its done-when stated before it runs.</p>
      </div>
      <div className="library-shapes" role="group" aria-label="Filter by shape">
        <button type="button" className="library-shape" aria-pressed={shape === 'all'} onClick={() => setShape('all')}>
          All <span className="library-count">{LIBRARY.length}</span>
        </button>
        {SHAPES.map((name) => (
          <button key={name} type="button" className="library-shape" aria-pressed={shape === name} onClick={() => setShape(name)}>
            {stageLabel(name)} <span className="library-count">{LIBRARY.filter((job) => job.shapes.includes(name)).length}</span>
          </button>
        ))}
      </div>
      <ul className="library-jobs">
        {jobs.map((job) => (
          <LibraryRow
            key={job.jobId}
            job={job}
            open={open === job.jobId}
            recorded={recorded.has(job.jobId)}
            onToggle={() => setOpen((current) => (current === job.jobId ? null : job.jobId))}
            onUse={() => use(job)}
          />
        ))}
      </ul>
    </section>
  );
}

function LibraryRow({job, open, recorded, onToggle, onUse}: {
  job: LibraryEntry;
  open: boolean;
  recorded: boolean;
  onToggle: () => void;
  onUse: () => void;
}) {
  const detail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open && detail.current) fadeIn(detail.current, 180);
  }, [open]);
  return (
    <li className="library-job" data-open={open ? 'true' : 'false'}>
      <button type="button" className="library-row" aria-expanded={open} onClick={onToggle}>
        <span className="library-id">{job.jobId}</span>
        <span className="library-name">{job.title}</span>
        <span className="library-tags">
          {job.shapes.map((name) => <span key={name} className="library-tag">{stageLabel(name)}</span>)}
        </span>
      </button>
      {open ? (
        <div ref={detail} className="library-detail">
          <dl className="library-facts">
            <div>
              <dt>When</dt>
              <dd>{job.triggerText}</dd>
            </div>
            <div>
              <dt>Done when</dt>
              <dd>{job.doneWhenText}</dd>
            </div>
          </dl>
          <div className="library-actions">
            <button type="button" className="primary" onClick={onUse}>Use this request</button>
            {recorded ? <a className="library-replay" href={'?replay=' + job.jobId}>Watch a recorded run</a> : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}
