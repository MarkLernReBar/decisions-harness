// Private ephemeral listener for the layout-learning integration test.
//
// Run: node prototype/layout-learning.integration.server.mjs [prototype-dir]
//
// It serves the candidate workspace on an ephemeral loopback port and stubs the two
// model endpoints with an adapter that throws and prints GEN-INVOKED. The integration
// test only makes view-only turns on already saved records, which view-object.mjs
// resolves from the prompt and the object's own headers, so any generation attempt is
// a test failure rather than a silent pass.
import {createServer} from 'node:http';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const prototypeDir = resolve(process.argv[2] || here);
const {requestListener} = await import(pathToFileURL(join(prototypeDir, 'live.mjs')).href);

function refuse(step) {
  return async () => {
    process.stdout.write('GEN-INVOKED ' + step + '\n');
    throw new Error('The integration test forbids generation (' + step + ' was called).');
  };
}

const state = {
  // The listener refuses POSTs until the models are "ready". No model process exists
  // here: this flag only opens the routes; the adapter below is never satisfied.
  ready: {rank: {}, answer: {}},
  call: {complete: refuse('complete'), rerank: refuse('rerank')},
  // Filled in after listen, before the browser is allowed to connect.
  authority: null,
  stepTimeoutMs: 10000
};

const server = createServer(requestListener(state));
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  state.authority = '127.0.0.1:' + port;
  process.stdout.write('PORT ' + port + '\n');
});
server.on('error', error => {
  process.stderr.write('listener error: ' + error.message + '\n');
  process.exit(1);
});

function stop() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
