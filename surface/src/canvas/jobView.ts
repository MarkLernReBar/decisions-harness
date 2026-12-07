// The job state the page draws: the run now, or the step rewound to (ADR 0019). A region's header
// reads it to name who made what the region shows, which the stream keeps beyond the region itself.
import {createContext} from 'react';
import type {JobState} from '../stream/store.ts';

export const JobView = createContext<JobState | null>(null);
