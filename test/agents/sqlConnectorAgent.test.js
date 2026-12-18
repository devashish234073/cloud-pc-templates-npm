'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { handlers } = require('../../express-backend/mcp/sqlConnectorAgent');

test('mysql_health returns status UP', () => {
  const r = handlers.mysql_health();
  assert.equal(r.status, 'UP');
  assert.equal(r.service, 'SQL Connector');
});

test('mysql_insights returns apiHitCounts object', () => {
  const r = handlers.mysql_insights();
  assert.ok(typeof r.apiHitCounts === 'object');
});

test('mysql_query_metrics returns empty metrics when no queries run', async () => {
  const r = await handlers.mysql_query_metrics({});
  assert.ok('totalDistinctQueries' in r || 'metrics' in r);
});

test('mysql_query_metrics filters by query key', async () => {
  const r = await handlers.mysql_query_metrics({ q: 'SELECT 1' });
  assert.ok('totalRuns' in r);
});
