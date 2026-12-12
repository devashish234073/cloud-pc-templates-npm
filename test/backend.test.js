const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { inspectBackendHealth } = require('../handlers/backend');

function listen(app) {
  return new Promise((resolve) => {
    app.listen(0, '127.0.0.1', () => resolve(app.address().port));
  });
}

function close(app) {
  return new Promise((resolve, reject) => {
    app.close(error => error ? reject(error) : resolve());
  });
}

test('backend healthcheck recognizes the expected Express response', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'express-backend' }));
  });
  const port = await listen(app);

  try {
    const result = await inspectBackendHealth(500, port);
    assert.equal(result.state, 'healthy');
  } finally {
    await close(app);
  }
});

test('backend healthcheck marks a 200 response from another app as occupied', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'some-other-app' }));
  });
  const port = await listen(app);

  try {
    const result = await inspectBackendHealth(500, port);
    assert.equal(result.state, 'occupied');
  } finally {
    await close(app);
  }
});
