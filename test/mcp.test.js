const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { inspectMCPHealth, checkMCPHealth, waitForMCP } = require('../handlers/mcp');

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

test('inspectMCPHealth recognizes the expected MCP server response', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'express-backend' }));
  });
  const port = await listen(app);
  try {
    const result = await inspectMCPHealth(500, port);
    assert.equal(result.state, 'healthy');
  } finally {
    await close(app);
  }
});

test('inspectMCPHealth marks a 200 response from another app as occupied', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'some-other-app' }));
  });
  const port = await listen(app);
  try {
    const result = await inspectMCPHealth(500, port);
    assert.equal(result.state, 'occupied');
  } finally {
    await close(app);
  }
});

test('inspectMCPHealth returns unavailable when nothing is listening', async () => {
  // Use a port with no server — find a free one then immediately close it
  const tmp = http.createServer();
  const port = await listen(tmp);
  await close(tmp);

  const result = await inspectMCPHealth(500, port);
  assert.equal(result.state, 'unavailable');
});

test('inspectMCPHealth returns occupied on timeout', async () => {
  // Server that never responds
  const app = http.createServer(() => {});
  const port = await listen(app);
  try {
    const result = await inspectMCPHealth(100, port);
    assert.equal(result.state, 'occupied');
  } finally {
    await close(app);
  }
});

test('checkMCPHealth returns true when server is healthy', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'express-backend' }));
  });
  const port = await listen(app);
  try {
    assert.equal(await checkMCPHealth(500, port), true);
  } finally {
    await close(app);
  }
});

test('checkMCPHealth returns false when server is occupied', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'other' }));
  });
  const port = await listen(app);
  try {
    assert.equal(await checkMCPHealth(500, port), false);
  } finally {
    await close(app);
  }
});

test('waitForMCP resolves true immediately when server is already healthy', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'express-backend' }));
  });
  const port = await listen(app);
  try {
    assert.equal(await waitForMCP(1000, port), true);
  } finally {
    await close(app);
  }
});

test('waitForMCP resolves false immediately when port is occupied', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'UP', service: 'other' }));
  });
  const port = await listen(app);
  try {
    assert.equal(await waitForMCP(1000, port), false);
  } finally {
    await close(app);
  }
});

test('waitForMCP resolves false after timeout when nothing is listening', async () => {
  const tmp = http.createServer();
  const port = await listen(tmp);
  await close(tmp);

  assert.equal(await waitForMCP(300, port), false);
});
