// Writes the sample job stream as NDJSON for the canvas's development replay.
// Run: node scripts/write-sample-stream.ts
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {sampleStream} from '../test/fixtures/sample-stream.ts';

export const SAMPLE_STREAM_PATH = fileURLToPath(new URL('../fixtures/streams/sample-t02-t06.ndjson', import.meta.url));
export const sampleStreamText = (): string => sampleStream().map((op) => JSON.stringify(op)).join('\n') + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(SAMPLE_STREAM_PATH, sampleStreamText());
