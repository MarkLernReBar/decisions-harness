// The job library as the cockpit shows it: each job's title, persona, shapes, trigger and
// done-when sentence, from src/canvas/library-index.json (written by
// scripts/write-library-index.ts and held to library/jobs.json by test/library-index.test.ts).
import {z} from 'zod';
import indexText from './library-index.json?raw';

const LibraryIndexEntry = z.strictObject({
  jobId: z.string().min(1),
  title: z.string().min(1),
  persona: z.string().min(1),
  shapes: z.array(z.string().min(1)).min(1),
  triggerText: z.string().min(1),
  doneWhenText: z.string().min(1),
});
export type LibraryEntry = z.infer<typeof LibraryIndexEntry>;

export const LIBRARY: readonly LibraryEntry[] = z.array(LibraryIndexEntry).parse(JSON.parse(indexText));
const byId = new Map(LIBRARY.map((entry) => [entry.jobId, entry]));

export const libraryEntry = (jobId: string | undefined): LibraryEntry | null =>
  jobId === undefined ? null : byId.get(jobId) ?? null;
