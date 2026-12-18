'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { handlers } = require('../../express-backend/mcp/playwrightAgent');

test('pw_health returns status UP with dependency flags', () => {
  const r = handlers.pw_health();
  assert.equal(r.status, 'UP');
  assert.ok('dependencies' in r);
  assert.ok(typeof r.dependencies.playwright === 'boolean');
  assert.ok(typeof r.dependencies.vm2 === 'boolean');
});

test('pw_insights returns apiHitCounts', () => {
  const r = handlers.pw_insights();
  assert.ok(typeof r.apiHitCounts === 'object');
  assert.ok('pw_execute' in r.apiHitCounts);
});

test('pw_execute throws when code is missing', async () => {
  await assert.rejects(() => handlers.pw_execute({}), /code/);
});
