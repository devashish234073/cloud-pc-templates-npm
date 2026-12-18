'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const registry = require('../../express-backend/mcp/agentRegistry');

function reset() { registry.clear(); }

// ── normalizeAgentId ──────────────────────────────────────────────────────────

test('normalizeAgentId lowercases and strips leading/trailing hyphens', () => {
  assert.equal(registry.normalizeAgentId('  My-Agent  '), 'my-agent');
  assert.equal(registry.normalizeAgentId('Hello World!'), 'hello-world');
  assert.equal(registry.normalizeAgentId('-foo-'), 'foo');
});

// ── sanitizeAgent ─────────────────────────────────────────────────────────────

test('sanitizeAgent throws on non-object input', () => {
  assert.throws(() => registry.sanitizeAgent(null), /JSON object/);
});

test('sanitizeAgent throws when id is missing', () => {
  assert.throws(() => registry.sanitizeAgent({ name: 'X' }), /id is required/);
});

test('sanitizeAgent normalizes id and fills defaults', () => {
  const agent = registry.sanitizeAgent({ id: 'My Agent', endpoint: null });
  assert.equal(agent.id, 'my-agent');
  assert.equal(agent.enabled, true);
  assert.deepEqual(agent.tools, []);
});

test('sanitizeAgent validates tool shape', () => {
  assert.throws(
    () => registry.sanitizeAgent({ id: 'a', tools: [{ description: 'no name' }] }),
    /must have a name/
  );
});

// ── register / get / unregister / list / clear ────────────────────────────────

test('register stores agent and get retrieves it', () => {
  reset();
  registry.register({ id: 'test-agent', name: 'Test' });
  assert.equal(registry.get('test-agent').name, 'Test');
});

test('register is idempotent and preserves onboardedAt', () => {
  reset();
  const first = registry.register({ id: 'idem', name: 'First' });
  const second = registry.register({ id: 'idem', name: 'Second' });
  assert.equal(second.onboardedAt, first.onboardedAt);
  assert.equal(registry.get('idem').name, 'Second');
});

test('get returns null for unknown id', () => {
  reset();
  assert.equal(registry.get('nonexistent'), null);
});

test('unregister removes agent and returns it', () => {
  reset();
  registry.register({ id: 'to-remove' });
  const removed = registry.unregister('to-remove');
  assert.equal(removed.id, 'to-remove');
  assert.equal(registry.get('to-remove'), null);
});

test('list returns agents sorted by id', () => {
  reset();
  registry.register({ id: 'zebra' });
  registry.register({ id: 'alpha' });
  const ids = registry.list().map(a => a.id);
  assert.deepEqual(ids, ['alpha', 'zebra']);
});

test('clear empties the registry', () => {
  reset();
  registry.register({ id: 'a' });
  registry.register({ id: 'b' });
  registry.clear();
  assert.equal(registry.list().length, 0);
});
