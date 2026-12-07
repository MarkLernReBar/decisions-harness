// The cockpit's library index (src/canvas/library-index.json) is the library's own titles and
// sentences: regenerating it from library/jobs.json gives the committed file exactly.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {libraryIndex} from '../scripts/write-library-index.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the library index matches library/jobs.json', () => {
  const committed = JSON.parse(read('../src/canvas/library-index.json'));
  const fresh = libraryIndex(read('../library/jobs.json'));
  assert.equal(fresh.length, 77);
  assert.deepEqual(committed, fresh);
});

test('the index fails when a title drifts from the library', () => {
  const committed = JSON.parse(read('../src/canvas/library-index.json')) as Array<{jobId: string; title: string}>;
  const drifted = committed.map((entry) => (entry.jobId === 'T07' ? {...entry, title: entry.title + ' (old)'} : entry));
  assert.notDeepEqual(drifted, libraryIndex(read('../library/jobs.json')));
});
