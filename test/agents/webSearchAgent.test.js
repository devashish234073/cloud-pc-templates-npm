'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { handlers } = require('../../express-backend/mcp/webSearchAgent');

test('ws_insights returns apiHitCounts', () => {
  const r = handlers.ws_insights();
  assert.ok(typeof r.apiHitCounts === 'object');
  assert.ok('ws_search' in r.apiHitCounts);
});

test('ws_health returns status UP with backends info', async () => {
  const r = await handlers.ws_health();
  assert.equal(r.status, 'UP');
  assert.ok('backends' in r);
  assert.ok('ready' in r);
});

test('ws_search throws when query is missing', async () => {
  await assert.rejects(() => handlers.ws_search({}), /query/);
});

test('ws_search throws when no backend is available', async () => {
  // Both port 3000 and 3004 are not running in test env
  await assert.rejects(() => handlers.ws_search({ query: 'test' }), /No web search backend/);
});
