// Re-derive the teaching-answer bars from the local reranker (ADR 0013, round 2). A later
// case's answer is read from the reply text: the reranker ranks the reply against the
// definition's class labels, and the top label is the answer only when it clears `top` and
// beats the runner-up by `margin` in log-odds. This starts its own llama-server with the cached
// Qwen3-Reranker-0.6B weights, scores filed replies that name a branch and replies that do not,
// and writes the scores to test/fixtures/measurements/answers.json. The bars in
// server/decisions.ts are set from it.
//
// Run with: node surface/scripts/measure-answers.ts
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync, writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {RERANKER_MODEL, logOdds, rerankerModel} from '../server/decisions.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(cache, 'llama-b12962', 'llama-server');
const output = join(root, 'test/fixtures/measurements/answers.json');

// N09's ruling, its three branches as labels, and replies a rep posted against later cases.
const classes = [
  {classId: 'new-split', label: 'New split: the deal closed on or after 2026-11-01, so the new commission split applies.'},
  {classId: 'kept', label: 'Old split kept: the deal closed before November and the commission was already paid.'},
  {classId: 'recalculated', label: 'Recalculated: the deal closed before November and was not yet paid, so it moves to the new split.'},
];
const replies = [
  {label: 'names-new-split', expected: 'new-split', text: 'Bolt Freight closed on 2026-11-03, so it gets the new split.'},
  {label: 'names-kept', expected: 'kept', text: 'Acme closed in October and was already paid, so keep the old split.'},
  {label: 'names-recalculated', expected: 'recalculated', text: 'Crane Supply closed 2026-10-20 and has not been paid yet, so recalculate it at the new split.'},
  {label: 'reworded-new-split', expected: 'new-split', text: 'That one went through after November 1, so the new split applies.'},
  {label: 'no-answer', expected: null, text: 'Good question — let me look at the deal and get back to you.'},
  {label: 'no-answer-question', expected: null, text: 'Does the paid date or the close date decide it?'},
];

const freePort = async (): Promise<number> => {
  const probe = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  await new Promise((resolve) => probe.close(resolve));
  return port;
};

const start = async (): Promise<{base: string; child: ReturnType<typeof spawn>}> => {
  const port = await freePort();
  const child = spawn(binary, ['-m', join(cache, 'rank.gguf'), '--alias', RERANKER_MODEL, '--host', '127.0.0.1', '--port', String(port), '--api-key', 'measure', '-c', '4096', '-np', '1', '--reranking'], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 240; i += 1) {
    if (child.exitCode !== null) throw new Error('The reranker exited before it was ready.');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer measure'}}).catch(() => null);
    if (response?.ok) return {base, child};
    await pause(250);
  }
  child.kill();
  throw new Error('The reranker did not become ready.');
};

const {base, child} = await start();
try {
  const model = rerankerModel({
    async rerank({query, documents}) {
      const response = await fetch(base + '/v1/rerank', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer measure'},
        body: JSON.stringify({query, documents, top_n: documents.length}),
      });
      if (!response.ok) throw new Error('rerank failed: ' + response.status);
      const body = (await response.json()) as {results: {index: number; relevance_score: number}[]};
      return body.results.map((result) => ({index: result.index, score: result.relevance_score}));
    },
  });
  const rows = [];
  for (const reply of replies) {
    const ranked = await model.rank(reply.text, classes.map((entry) => ({id: entry.classId, text: entry.label})));
    const top = ranked[0]!;
    const runner = ranked[1]!;
    const margin = logOdds(top.score) - logOdds(runner.score);
    rows.push({...reply, topClassId: top.id, topScore: top.score, runnerUpScore: runner.score, margin, ranking: ranked});
    console.log(reply.label.padEnd(22), 'top=' + top.id.padEnd(13), 'score=' + top.score.toFixed(4), 'margin=' + margin.toFixed(2));
  }
  const answered = rows.filter((row) => row.expected !== null);
  const none = rows.filter((row) => row.expected === null);
  console.log('\nanswered top min=' + Math.min(...answered.map((row) => row.topScore)).toFixed(4) + '  margin min=' + Math.min(...answered.map((row) => row.margin)).toFixed(2));
  console.log('no-answer top max=' + Math.max(...none.map((row) => row.topScore)).toFixed(4) + '  margin max=' + Math.max(...none.map((row) => row.margin)).toFixed(2));
  mkdirSync(join(root, 'test/fixtures/measurements'), {recursive: true});
  writeFileSync(output, JSON.stringify({model: RERANKER_MODEL, measuredAt: new Date().toISOString(), classes, rows}, null, 2) + '\n');
  console.log('wrote ' + output);
} finally {
  child.kill();
}
