// The Phase 3 canvas fixtures (ADR 0012): what the generator builds is what sits in
// fixtures/streams/, and each passes the boundary check, so the development replay and
// canvas_check draw streams that hold.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {checkStream} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {canvasFixtures} from '../scripts/write-canvas-streams.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const file = (name: string): string => readFileSync(new URL('../fixtures/streams/' + name + '.ndjson', import.meta.url), 'utf8');

test('the canvas fixtures are the generator\'s output, and every one passes the boundary check', () => {
  const fixtures = canvasFixtures();
  assert.ok(Object.keys(fixtures).length >= 6, 'the generator writes the measure and plan fixtures and their variants');
  for (const [name, ops] of Object.entries(fixtures)) {
    assert.equal(file(name), ops.map((op) => JSON.stringify(op)).join('\n') + '\n', 'run node scripts/write-canvas-streams.ts');
    const violations = checkStream(ops, {library, stageConfigs});
    assert.deepEqual(violations, [], name + ': ' + violations.map((violation) => violation.rule + ': ' + violation.message).join('; '));
  }
});
