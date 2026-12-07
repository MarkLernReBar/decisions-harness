// The composer: the operator types a request, attaches files, and sends it. It runs on
// @assistant-ui/react's external-store runtime (ADR 0009 names it for the composer and
// attachments): the surface keeps its own state, and the runtime supplies the composer's
// send path, its running state, and the disabled gate while a job runs.
import {useAui, useAuiState} from '@assistant-ui/react';
import type {KeyboardEvent} from 'react';
import {REQUEST_LIMIT} from './attachments.ts';
import type {MaterialInput} from './attachments.ts';

export function Composer({material, attachError, blocked, onAttach, onRemove}: {
  material: readonly MaterialInput[];
  attachError: string | null;
  // True while a choice card is up: no job starts until the operator chooses, so the composer
  // waits and the person answers the card (its "None of these" returns the request here).
  blocked: boolean;
  onAttach: (files: FileList) => void;
  onRemove: (id: string) => void;
}) {
  const aui = useAui();
  const text = useAuiState((s) => s.composer.text);
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const isDisabled = useAuiState((s) => s.thread.isDisabled);
  const canSend = useAuiState((s) => s.composer.canSend);

  const send = () => {
    if (!canSend || isRunning) return;
    aui.composer.send();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  const nearLimit = text.length >= REQUEST_LIMIT - 2000;
  const waitingOnChoice = blocked || isRunning;

  return (
    <section className="card composer" aria-label="New work">
      <p className="k">New work</p>
      <div className="attachments">
        {material.map((item) => (
          <span key={item.id} className="file">
            {item.title}
            <button
              type="button"
              className="file-remove"
              aria-label={'Remove ' + item.title}
              disabled={isDisabled}
              onClick={() => onRemove(item.id)}
            >
              ×
            </button>
          </span>
        ))}
        <label className="attach">
          <input
            type="file"
            multiple
            accept=".csv,.tsv,.txt,.md,.json"
            aria-label="Attach files"
            disabled={isDisabled}
            onChange={(event) => {
              if (event.target.files?.length) onAttach(event.target.files);
              event.target.value = '';
            }}
          />
          Attach files
        </label>
      </div>
      {attachError ? <p className="attach-error" role="alert">{attachError}</p> : null}
      <label className="composer-label" htmlFor="composer-request">Request</label>
      <textarea
        id="composer-request"
        aria-label="Request"
        value={text}
        disabled={isDisabled || blocked}
        maxLength={REQUEST_LIMIT}
        rows={3}
        placeholder="Describe the job. Enter sends; Shift+Enter starts a new line."
        onChange={(event) => aui.composer.setText(event.target.value, {origin: 'user'})}
        onKeyDown={onKeyDown}
      />
      <div className="composer-bar">
        <span className="count" data-near-limit={nearLimit ? 'true' : 'false'}>
          {nearLimit ? `${text.length.toLocaleString()} / ${REQUEST_LIMIT.toLocaleString()} characters` : ''}
        </span>
        <button
          type="button"
          className="primary"
          data-composer="send"
          disabled={!canSend || waitingOnChoice}
          onClick={send}
        >
          {isRunning ? 'Running…' : 'Send'}
        </button>
      </div>
    </section>
  );
}
