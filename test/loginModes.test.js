const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getLoginModes,
  getLoginMode,
  getEndpoint
} = require('../handlers/loginModes');

test('login modes include every documented provider including Gemini', () => {
  const modes = getLoginModes().map(mode => mode.mode);
  assert.deepEqual(modes, ['huggingface', 'ollamacloud', 'ollamalocal', 'deepseek', 'sarvam', 'gemini']);
});

test('fallback endpoints match README paths and ports', () => {
  const expected = {
    huggingface: 3003,
    ollamacloud: 3004,
    ollamalocal: 3005,
    deepseek: 3006,
    sarvam: 3007,
    gemini: 3008
  };

  for (const [mode, port] of Object.entries(expected)) {
    const loginMode = getLoginMode(mode);
    assert.ok(loginMode);
    assert.equal(loginMode.port, port);
    assert.equal(getEndpoint(loginMode, 'modelsPath'), `http://localhost:${port}/v1/models`);
    assert.equal(getEndpoint(loginMode, 'chatPath'), `http://localhost:${port}/v1/chat/completions`);
  }
});
