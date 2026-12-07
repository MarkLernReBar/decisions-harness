// Who made a value, as the cockpit draws it (ADR 0018). The five producer kinds of the stream
// contract map to the five words the canvas has always shown (labels.ts producerLabel): decided,
// read, computed, written, you. Each has a hue and a shape (tokens.css `.pmark`).
import type {Producer} from '../contracts/stream.ts';

export const PROVENANCES = ['computed', 'read', 'decided', 'written', 'you'] as const;
export type Provenance = (typeof PROVENANCES)[number];

export const provenanceOf = (by: Pick<Producer, 'kind'>): Provenance => {
  switch (by.kind) {
    case 'decision':
      return 'decided';
    case 'extraction':
      return 'read';
    case 'generation':
      return 'written';
    case 'operator':
      return 'you';
    case 'code':
      return 'computed';
  }
};

// What each word stands for, said once where the legend is drawn.
export const PROVENANCE_MEANING: Record<Provenance, string> = {
  computed: 'code computed, joined, wrote or read back',
  read: 'an extraction model copied it from the material',
  decided: 'a decision model chose among stated options',
  written: 'a generative model wrote the words',
  you: 'you confirmed, approved, declined or answered',
};
