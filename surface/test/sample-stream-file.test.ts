import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {SAMPLE_STREAM_PATH, sampleStreamText} from '../scripts/write-sample-stream.ts';

test('the replay file is the sample stream, unchanged', () => {
  assert.equal(readFileSync(SAMPLE_STREAM_PATH, 'utf8'), sampleStreamText(), 'run node scripts/write-sample-stream.ts');
});
