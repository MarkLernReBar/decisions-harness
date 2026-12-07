// The attributes that make an element inspectable: its target, who made it, a tab stop and a
// name. Regions spread them onto the element they already draw; no class or existing attribute
// changes.
//
// `by` is the producer of that very item, as the store keeps it: never the region's latest
// producer, which mixes kinds in real streams (a rows.resolved by a decision model, then progress
// by code).
import type {Producer} from '../../contracts/stream.ts';
import {provenanceOf, type Provenance} from '../provenance.ts';
import {encodeTarget, type EvidenceTarget} from './evidence.ts';

export interface EvidenceAttributes {
  'data-evidence': string;
  'data-by'?: Provenance;
  tabIndex: 0;
  'aria-label': string;
}

export function evidenceAttributes(target: EvidenceTarget, label: string, by?: Producer): EvidenceAttributes {
  return {
    'data-evidence': encodeTarget(target),
    ...(by ? {'data-by': provenanceOf(by)} : {}),
    tabIndex: 0,
    'aria-label': label + '. Open evidence',
  };
}
