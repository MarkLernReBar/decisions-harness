// Your turn (ADR 0018): what the job waits on the person for, in the job's words, and where the
// controls are. Pure, so the node tests read it as the page does.
import {openRequests, pendingGate, type JobState} from '../stream/store.ts';

export interface TurnItem {
  key: string;
  // What the job waits for, in the job's words.
  text: string;
  // The kind of answer: approve or decline a change, or answer a request.
  verb: string;
  // Where the controls are: the request or the region with the gate.
  selector: string;
}

export const turnItems = (state: JobState): TurnItem[] => {
  // A run that failed or ended takes no answer, so it waits on no one: its gate or request stays
  // drawn where it was, but nothing says it is the person's turn.
  if (state.error !== null || state.ended !== null) return [];
  const items: TurnItem[] = [];
  const gate = pendingGate(state);
  if (gate) {
    const region = state.regions.find((candidate) => candidate.gate === gate);
    const writes = gate.requested.preview.writes.length;
    items.push({
      key: 'gate:' + gate.requested.gateId,
      verb: 'Approve or decline',
      text: `${writes} ${writes === 1 ? 'write' : 'writes'}${region ? ' in ' + region.spec.title : ''}`,
      selector: region ? `[data-region="${region.spec.regionId}"]` : '[data-region]',
    });
  }
  for (const request of openRequests(state)) {
    const criterion = state.criteria.find((candidate) => candidate.id === request.requested.criterionId);
    const kind = request.requested.kind;
    items.push({
      key: 'request:' + request.requested.requestId,
      verb: kind === 'attest' ? 'Confirm' : kind === 'classify' ? 'Classify' : kind === 'scenario' ? 'Adjust' : 'Answer',
      text: criterion?.text ?? request.requested.prompt,
      selector: `[data-request="${request.requested.requestId}"]`,
    });
  }
  return items;
};
