const test = require('node:test');
const assert = require('node:assert/strict');

const routeState = require('../express-backend/routes/routeState');

test('Gemini route starts disabled and requires an API key', () => {
  assert.equal(routeState.routes.gemini.name, 'Google Gemini');
  assert.equal(routeState.routes.gemini.enabled, false);
  assert.equal(routeState.routes.gemini.requiresApiKey, true);
});

test('enable and disable Gemini route state', () => {
  const enabled = routeState.enable('gemini', 'unit-test-key');
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.apiKey, 'unit-test-key');

  const disabled = routeState.disable('gemini');
  assert.equal(disabled.enabled, false);
});

test('API-key route rejects enablement without a key', () => {
  routeState.disable('gemini');
  routeState.routes.gemini.apiKey = null;
  assert.throws(() => routeState.enable('gemini'), /API key is required/);
});

test('route status reports Gemini configuration', () => {
  routeState.enable('gemini', 'status-test-key');
  const status = routeState.getStatus('gemini');
  assert.deepEqual(status, {
    id: 'gemini',
    name: 'Google Gemini',
    enabled: true,
    requiresApiKey: true,
    apiKeyConfigured: true
  });
  routeState.disable('gemini');
});
