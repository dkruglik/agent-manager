// The 5xx envelope lets an allow-listed code through with its `id` and `launchCode`; every other
// server failure still reads internal-error and leaks nothing (REQ-8, plan section 2).
//
// Run with: node test/api-errors.test.mjs
import assert from 'node:assert/strict';
import express from 'express';
import { ApiError, apiErrorHandler, asyncHandler, errorEnvelope } from '../src/api-errors.js';
import { nativeFetch } from './native-client.mjs';

const cases = {
  launch: new ApiError(503, 'launch-failed', 'The agent could not be started.', { id: 's-1', path: '/private/x', reason: 'secret' }),
  delegation: new ApiError(503, 'delegation-unavailable', 'Delegation journal unavailable.'),
  outbox: new ApiError(503, 'outbox-unavailable', 'Queued-prompt journal unavailable.'),
  prepare: new ApiError(503, 'prepare-timeout', 'The target could not be inspected in time.', { id: 's-3' }),
  other: new ApiError(503, 'codex-recovery-uncertain', 'private detail', { id: 's-1', launchCode: 'x' }),
  thrown: Object.assign(new Error('/private/path token_fixture'), { code: 'launch-failed', statusCode: 503 }),
  refused: new ApiError(409, 'spawn-failed', 'The first attempt failed.', { id: 's-2', launchCode: 'launch-failed' }),
};
const app = express();
app.use(errorEnvelope);
app.get('/api/:name', asyncHandler(async (req) => { throw cases[req.params.name]; }));
const logged = [];
const consoleError = console.error;
console.error = (...args) => logged.push(args.join(' '));
cases.typed = Object.assign(new TypeError('private_message of the request'), { code: 'EACCES' });
app.get('/api/items/:id', asyncHandler(async () => { throw cases.typed; }));
app.get('/api/direct/other', (_req, res) => res.status(500).json({ error: 'private detail', code: 'internal-error', id: 's-1' }));
app.use(apiErrorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const get = async (name) => {
  const res = await nativeFetch(`http://127.0.0.1:${server.address().port}/api/${name}`);
  // `errorId` is the random id of a 5xx. A 5xx never answers a `requestId`: a caller sends its own.
  const { errorId, requestId, ...body } = await res.json();
  return { status: res.status, body, errorId, requestId };
};
const hidden = { error: 'The request could not be completed. Please try again.', code: 'internal-error' };

try {
  const launch = await get('launch');
  assert.deepEqual([launch.status, launch.body], [503, { error: 'The agent could not be started.', code: 'launch-failed', id: 's-1' }]);
  assert.ok(launch.errorId, 'the failure can still be found in the log'); // not `requestId`: a caller sends its own
  assert.equal(launch.requestId, undefined, 'an allow-listed failure must not answer with a requestId');
  assert.deepEqual((await get('delegation')).body, { error: 'Delegation journal unavailable.', code: 'delegation-unavailable' });
  assert.deepEqual((await get('outbox')).body, { error: 'Queued-prompt journal unavailable.', code: 'outbox-unavailable' });
  assert.deepEqual((await get('prepare')).body, { error: 'The target could not be inspected in time.', code: 'prepare-timeout', id: 's-3' });
  console.log('PASS an allow-listed 5xx keeps its message, code and id, and nothing else of its data');
  for (const name of ['other', 'thrown', 'direct/other']) assert.deepEqual((await get(name)).body, hidden, name);
  console.log('PASS every other 5xx reads internal-error, also a library error that names an allowed code');
  assert.deepEqual((await get('refused')).body,
    { error: 'The first attempt failed.', code: 'spawn-failed', id: 's-2', launchCode: 'launch-failed' });
  console.log('PASS a 4xx carries id and launchCode');
  for (const name of ['launch', 'other', 'thrown', 'direct/other', 'items/secret-id?q=secret-query']) {
    logged.length = 0;
    const res = await get(name);
    assert.match(res.errorId ?? '', /^[0-9a-f-]{36}$/, `${name} answers an errorId`);
    assert.equal(res.requestId, undefined, `${name} answers no requestId`);
    const lines = logged.filter((line) => line.includes(res.errorId));
    assert.equal(lines.length, 1, `${name}: the id is logged once: ${logged.join('\n')}`);
    assert.ok(!/private|secret|token_fixture|could not be/.test(lines[0]), `${name}: ${lines[0]}`);
  }
  logged.length = 0;
  const typed = await get('items/secret-id');
  assert.equal(logged[0], `[api] errorId ${typed.errorId}: 500 EACCES TypeError at GET /api/items/:id`);
  await get('launch');
  assert.match(logged[1], /: 503 launch-failed ApiError at GET \/api\/:name$/);
  assert.equal((await get('refused')).errorId, undefined);
  assert.equal(logged.length, 2, 'a 4xx is not logged');
  console.log('PASS every 5xx names an errorId that the log has, with the route and code and no content');
} finally {
  console.error = consoleError;
  server.close();
}
