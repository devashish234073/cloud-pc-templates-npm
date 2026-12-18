'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { handlers } = require('../../express-backend/mcp/httpConnectorAgent');

function listen(app) {
  return new Promise(resolve => app.listen(0, '127.0.0.1', () => resolve(app.address().port)));
}
function close(app) {
  return new Promise((resolve, reject) => app.close(e => e ? reject(e) : resolve()));
}

test('hc_health returns status UP', () => {
  assert.equal(handlers.hc_health().status, 'UP');
});

test('hc_insights returns apiHitCounts', () => {
  assert.ok(typeof handlers.hc_insights().apiHitCounts === 'object');
});

test('hc_request throws when url is missing', async () => {
  await assert.rejects(() => handlers.hc_request({}), /url/);
});

test('hc_request fetches a real local server', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const port = await listen(app);
  try {
    const r = await handlers.hc_request({ url: `http://127.0.0.1:${port}/` });
    assert.equal(r.response.statusCode, 200);
    assert.equal(r.response.body.ok, true);
  } finally {
    await close(app);
  }
});

test('hc_batch throws when requests array is empty', async () => {
  await assert.rejects(() => handlers.hc_batch({ requests: [] }), /requests/);
});

test('hc_batch throws when more than 20 requests', async () => {
  const requests = Array.from({ length: 21 }, (_, i) => ({ url: `http://x.invalid/${i}` }));
  await assert.rejects(() => handlers.hc_batch({ requests }), /20/);
});

test('hc_batch runs multiple requests sequentially', async () => {
  const app = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ path: req.url }));
  });
  const port = await listen(app);
  try {
    const r = await handlers.hc_batch({
      requests: [
        { url: `http://127.0.0.1:${port}/a` },
        { url: `http://127.0.0.1:${port}/b` }
      ]
    });
    assert.equal(r.completed, 2);
    assert.equal(r.aborted, false);
  } finally {
    await close(app);
  }
});

test('hc_probe throws when no urls provided', async () => {
  await assert.rejects(() => handlers.hc_probe({}), /urls/);
});

test('hc_probe throws when more than 10 urls', async () => {
  const urls = Array.from({ length: 11 }, (_, i) => `http://x.invalid/${i}`);
  await assert.rejects(() => handlers.hc_probe({ urls }), /10/);
});

test('hc_probe reports reachable for a live server', async () => {
  const app = http.createServer((req, res) => { res.writeHead(200); res.end(); });
  const port = await listen(app);
  try {
    const r = await handlers.hc_probe({ url: `http://127.0.0.1:${port}/` });
    assert.equal(r.results[0].reachable, true);
    assert.equal(r.allReachable, true);
  } finally {
    await close(app);
  }
});
