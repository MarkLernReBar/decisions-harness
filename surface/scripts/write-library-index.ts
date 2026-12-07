// Writes src/canvas/library-index.json: each library job's id, title, persona, shapes, trigger and
// done-when sentence. The cockpit titles a job by its library title and lists the library on its
// start view (ADR 0018) without loading the whole library into the page. Run:
//   node scripts/write-library-index.ts
// test/library-index.test.ts fails when the file no longer matches library/jobs.json.
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {JobLibrary} from '../src/contracts/library.ts';

export interface LibraryIndexEntry {
  jobId: string;
  title: string;
  persona: string;
  shapes: string[];
  triggerText: string;
  doneWhenText: string;
}

export const libraryIndex = (jobsJson: string): LibraryIndexEntry[] =>
  JobLibrary.parse(JSON.parse(jobsJson)).map((job) => ({
    jobId: job.jobId,
    title: job.title,
    persona: job.persona,
    shapes: [...job.shapes],
    triggerText: job.triggerText,
    doneWhenText: job.doneWhenText,
  }));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const jobs = readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8');
  const target = new URL('../src/canvas/library-index.json', import.meta.url);
  writeFileSync(target, JSON.stringify(libraryIndex(jobs), null, 1) + '\n');
  console.log('wrote', fileURLToPath(target));
}
