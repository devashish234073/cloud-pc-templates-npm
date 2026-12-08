const test = require('node:test');
const assert = require('node:assert/strict');

const { parseModels } = require('../handlers/chat');

test('parseModels extracts model IDs from OpenAI-compatible data array', () => {
  assert.deepEqual(parseModels({ data: [{ id: 'qwen3:0.6b' }, { id: 'gemini-2.5-flash' }, null] }), ['qwen3:0.6b', 'gemini-2.5-flash']);
});

test('parseModels safely handles missing or malformed responses', () => {
  assert.deepEqual(parseModels(null), []);
  assert.deepEqual(parseModels({}), []);
  assert.deepEqual(parseModels({ data: 'not-an-array' }), []);
});

test('ai chat lists all login modes', () => {
  const { getLoginModes } = require('../handlers/loginModes');
  assert.equal(getLoginModes().length, 6);
});
