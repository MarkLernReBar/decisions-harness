// Re-derive the communicate measurement's counts from the raw rows, rather than trusting the
// summary the measuring run wrote. It reads test/fixtures/measurements/communicate.json and
// rebuilds, per draft, the versions, the rewrites used, the final sentences, the sentences whose
// numbers failed, the sentences whose claims failed, and whether the final version is supported —
// then compares them with the reports the fixture carries.
//
// Run with: node surface/scripts/communicate-counts.ts
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

interface Row {job: string; draftId: string; version: number; sentence: number; text: string; cites: string[]; failedNumbers: string[]; supportScore: number | null; supported: boolean | null; rewrite: boolean}
interface Report {job: string; draftId: string; versions: number; rewrites: number; sentences: number; failedNumbers: number; failedClaims: number; finalSupported: boolean}

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = JSON.parse(readFileSync(join(root, 'test/fixtures/measurements/communicate.json'), 'utf8')) as {reports: Report[]; rows: Row[]};

const derived = new Map<string, Report>();
for (const row of fixture.rows) {
  const key = row.job + '\u0000' + row.draftId;
  const report = derived.get(key) ?? {job: row.job, draftId: row.draftId, versions: 0, rewrites: 0, sentences: 0, failedNumbers: 0, failedClaims: 0, finalSupported: true};
  report.versions = Math.max(report.versions, row.version + 1);
  report.rewrites = Math.max(report.rewrites, row.version);
  if (row.version === Math.max(...fixture.rows.filter((entry) => entry.job === row.job && entry.draftId === row.draftId).map((entry) => entry.version))) {
    report.sentences += 1;
    if (row.failedNumbers.length) report.failedNumbers += 1;
    if (row.supported !== true) report.failedClaims += 1;
    if (row.failedNumbers.length || row.supported !== true) report.finalSupported = false;
  }
  derived.set(key, report);
}

const expected = new Map(fixture.reports.map((report) => [report.job + '\u0000' + report.draftId, report]));
let mismatch = 0;
console.log(['job', 'draft', 'versions', 'rewrites', 'sentences', 'failedNumbers', 'failedClaims', 'finalSupported'].join('  '));
for (const [key, report] of derived) {
  const want = expected.get(key)!;
  const same = report.versions === want.versions && report.rewrites === want.rewrites && report.sentences === want.sentences && report.failedNumbers === want.failedNumbers && report.failedClaims === want.failedClaims && report.finalSupported === want.finalSupported;
  if (!same) mismatch += 1;
  console.log([report.job, report.draftId, report.versions, report.rewrites, report.sentences, report.failedNumbers, report.failedClaims, report.finalSupported].join('  '), same ? '' : ' (the fixture reports ' + JSON.stringify(want) + ')');
}
if (mismatch) {
  console.error('\n' + mismatch + ' draft(s) disagree with the fixture report.');
  process.exitCode = 1;
} else {
  console.log('\nEvery draft re-derives its counts from the rows. Rewrites used: ' + [...derived.values()].map((report) => report.draftId + ' ' + report.rewrites + '/' + 'maxRewrites').join(', ') + '.');
}
