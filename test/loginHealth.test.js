const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { checkHttpHealth } = require('../handlers/loginHealth');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

test('checkHttpHealth reports a healthy endpoint', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/health' ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(req.url === '/health' ? '{"status":"UP"}' : '{}');
  });
  const port = await listen(server);

  try {
    assert.equal(await checkHttpHealth({ port, healthPath: '/health' }, 1000), true);
    assert.equal(await checkHttpHealth({ port, healthPath: '/missing' }, 1000), false);
  } finally {
    await close(server);
  }
});

test('checkHttpHealth reports unavailable ports', async () => {
  assert.equal(await checkHttpHealth({ port: 1, healthPath: '/health' }, 100), false);
});
