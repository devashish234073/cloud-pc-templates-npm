'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { handlers } = require('../../express-backend/mcp/cveSearchAgent');

test('cve_health returns status UP', () => {
  const r = handlers.cve_health();
  assert.equal(r.status, 'UP');
  assert.equal(r.noApiKeyRequired, true);
});

test('cve_insights returns apiHitCounts', () => {
  const r = handlers.cve_insights();
  assert.ok(typeof r.apiHitCounts === 'object');
});

test('cve_status returns operational status with cache stats', () => {
  const r = handlers.cve_status();
  assert.equal(r.status, 'operational');
  assert.ok('cacheStats' in r);
  assert.ok('rateLimiter' in r);
});

test('cve_clear_cache returns success', () => {
  const r = handlers.cve_clear_cache();
  assert.equal(r.success, true);
});

test('cve_recent returns empty list when cache is empty', () => {
  handlers.cve_clear_cache();
  const r = handlers.cve_recent({});
  assert.equal(r.success, true);
  assert.equal(r.count, 0);
});

test('cve_search throws on missing cveId', async () => {
  await assert.rejects(() => handlers.cve_search({}), /cveId/);
});

test('cve_search throws on invalid CVE format', async () => {
  await assert.rejects(() => handlers.cve_search({ cveId: 'INVALID' }), /Invalid CVE ID/);
});
