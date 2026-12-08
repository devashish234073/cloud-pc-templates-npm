const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const routeState = require('../express-backend/routes/routeState');

function request(server, method, path, body) {
  const address = server.address();
  const payload = body === undefined ? null : JSON.stringify(body);

  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: address.port,
      path,
      method,
      headers: payload ? {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      } : undefined
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed = data;
        try { parsed = data ? JSON.parse(data) : {}; } catch {}
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function startApp() {
  const app = express();
  app.use(express.json());
  app.use('/gemini', require('../express-backend/routes/loginModes/gemini'));
  app.use('/deepseek', require('../express-backend/routes/loginModes/deepseek'));
  app.use('/huggingface', require('../express-backend/routes/loginModes/huggingface'));
  app.use('/sarvam', require('../express-backend/routes/loginModes/sarvam'));
  app.use('/ollama', require('../express-backend/routes/loginModes/ollama'));
  app.use('/ollamaoffline', require('../express-backend/routes/loginModes/ollamaoffline'));

  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

test('all provider routes start disabled and require appropriate credentials', () => {
  const expected = {
    gemini: { name: 'Google Gemini', requiresApiKey: true },
    deepseek: { name: 'DeepSeek', requiresApiKey: true },
    huggingface: { name: 'Hugging Face', requiresApiKey: true },
    sarvam: { name: 'Sarvam', requiresApiKey: true },
    ollama: { name: 'Ollama Cloud', requiresApiKey: true },
    ollamaoffline: { name: 'Ollama Local', requiresApiKey: false }
  };

  for (const [id, details] of Object.entries(expected)) {
    assert.equal(routeState.routes[id].name, details.name);
    assert.equal(routeState.routes[id].enabled, false);
    assert.equal(routeState.routes[id].requiresApiKey, details.requiresApiKey);
  }
});

test('disabled provider routes return 503', async () => {
  for (const id of Object.keys(routeState.routes)) routeState.disable(id);

  const server = await startApp();
  try {
    for (const id of ['gemini', 'deepseek', 'huggingface', 'sarvam', 'ollama', 'ollamaoffline']) {
      const response = await request(server, 'GET', `/${id}/health`);
      assert.equal(response.status, 503);
      assert.equal(response.body.route, id);
    }
  } finally {
    await close(server);
  }
});

test('enabled provider health endpoints return vendor-specific responses', async () => {
  const server = await startApp();
  const expected = {
    gemini: { status: 'UP', vendor: 'gemini' },
    deepseek: { status: 'UP', vendor: 'deepseek' },
    huggingface: { status: 'UP', vendor: 'huggingface' },
    sarvam: { status: 'UP', vendor: 'sarvam' },
    ollama: { status: 'UP', vendor: 'ollama-cloud' }
  };

  try {
    for (const [id, details] of Object.entries(expected)) {
      routeState.enable(id, 'unit-test-key');
      const response = await request(server, 'GET', `/${id}/health`);
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, details);
    }

    routeState.disable('ollamaoffline');
    routeState.enable('ollamaoffline');
    const local = await request(server, 'GET', '/ollamaoffline/health');
    assert.equal(local.status, 200);
    assert.deepEqual(local.body, { status: 'UP', mode: 'ollama-local' });
  } finally {
    for (const id of Object.keys(routeState.routes)) routeState.disable(id);
    await close(server);
  }
});

test('Sarvam route exposes documented model IDs while enabled', async () => {
  routeState.enable('sarvam', 'unit-test-key');
  const server = await startApp();

  try {
    const response = await request(server, 'GET', '/sarvam/v1/models');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.map(model => model.id), ['sarvam-105b', 'sarvam-30b']);
  } finally {
    routeState.disable('sarvam');
    await close(server);
  }
});

test('Ollama web search validates the missing query scenario', async () => {
  routeState.enable('ollama', 'unit-test-key');
  const server = await startApp();

  try {
    const response = await request(server, 'POST', '/ollama/v1/web_search', {});
    assert.equal(response.status, 400);
    assert.equal(response.body.error, "Missing query parameter 'query'");
  } finally {
    routeState.disable('ollama');
    await close(server);
  }
});
