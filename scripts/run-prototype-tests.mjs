import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';

// Exclude prototype/live.test.mjs which requires a running local inference server (npm run test:live).
const files = readdirSync('prototype')
  .filter((name) => name.endsWith('.test.mjs') && name !== 'live.test.mjs')
  .sort()
  .map((name) => join('prototype', name));

const result = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
  env: process.env
});

process.exit(result.status ?? 1);
