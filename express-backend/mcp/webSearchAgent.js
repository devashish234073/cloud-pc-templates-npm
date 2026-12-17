'use strict';

const http = require('http');
const registry = require('./agentRegistry');

/* ── API HIT COUNTS ── */
const apiHitCounts = { ws_health: 0, ws_insights: 0, ws_search: 0 };

/* ── HTTP HELPER ── */
function httpRequest(opts, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(opts, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve({ statusCode: res.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ statusCode: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    if (body) req.write(body);
    req.end();
  });
}

/* ── BACKEND DISCOVERY ── */

/**
 * Check if the express-backend on port 3000 is running AND the ollama route is enabled.
 * Returns 'ready' | 'running-but-disabled' | 'down'
 */
async function checkBackend3000() {
  try {
    const result = await httpRequest({
      hostname: 'localhost', port: 3000,
      path: '/api/routes/status', method: 'GET',
      timeout: 1000
    });
    if (result.statusCode !== 200 || typeof result.body !== 'object') return 'down';
    const ollama = result.body?.routes?.ollama;
    if (!ollama) return 'down';
    return ollama.enabled ? 'ready' : 'running-but-disabled';
  } catch {
    return 'down';
  }
}

/**
 * Check if the standalone ollamacloud proxy on port 3004 is reachable.
 */
async function checkProxy3004() {
  try {
    const result = await httpRequest({
      hostname: 'localhost', port: 3004,
      path: '/v1/web_search/health', method: 'GET',
      timeout: 1000
    });
    return result.statusCode === 200;
  } catch {
    return false;
  }
}

/**
 * Run the web search through whichever backend is available.
 * Priority: port 3000 (express-backend with ollama route) > port 3004 (standalone proxy)
 */
async function runSearch(query) {
  const backend3000 = await checkBackend3000();

  if (backend3000 === 'ready') {
    const payload = JSON.stringify({ query });
    const result = await httpRequest({
      hostname: 'localhost', port: 3000,
      path: '/ollama/v1/web_search', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      timeout: 10000
    }, payload);
    if (result.statusCode !== 200) throw new Error(`Backend 3000 search failed with status ${result.statusCode}`);
    return { source: 'express-backend:3000', data: result.body };
  }

  if (backend3000 === 'running-but-disabled') {
    throw new Error(
      'The express-backend is running on port 3000 but the Ollama Cloud route is disabled. ' +
      'Enable it by running: npx cloud-pc-templates ai login loginMode ollamacloud'
    );
  }

  // port 3000 is down — try standalone proxy on 3004
  const proxy3004 = await checkProxy3004();
  if (proxy3004) {
    const payload = JSON.stringify({ query });
    const result = await httpRequest({
      hostname: 'localhost', port: 3004,
      path: '/v1/web_search', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      timeout: 10000
    }, payload);
    if (result.statusCode !== 200) throw new Error(`Proxy 3004 search failed with status ${result.statusCode}`);
    return { source: 'proxy:3004', data: result.body };
  }

  // Neither is available
  throw new Error(
    'No web search backend is available. ' +
    'Start the Ollama Cloud login mode with: npx cloud-pc-templates ai login loginMode ollamacloud — ' +
    'this enables the /ollama/v1/web_search route on port 3000. ' +
    'Alternatively, start the standalone ollamacloud proxy on port 3004.'
  );
}

/* ── HANDLERS ── */

async function wsHealth() {
  apiHitCounts.ws_health++;
  const backend3000 = await checkBackend3000();
  const proxy3004 = await checkProxy3004();
  const ready = backend3000 === 'ready' || proxy3004;
  return {
    status: 'UP',
    version: '1.0',
    type: 'web-search-agent',
    ready,
    backends: {
      expressBacked3000: backend3000,   // 'ready' | 'running-but-disabled' | 'down'
      standaloneProxy3004: proxy3004    // true | false
    },
    activeBackend: backend3000 === 'ready' ? 'express-backend:3000' : proxy3004 ? 'proxy:3004' : null,
    ...(ready ? {} : {
      fix: 'Run: npx cloud-pc-templates ai login loginMode ollamacloud'
    })
  };
}

function wsInsights() {
  return { apiHitCounts };
}

async function wsSearch(args = {}) {
  apiHitCounts.ws_search++;
  const query = args.query || args.q;
  if (!query || typeof query !== 'string') throw new Error('Provide query (the search string)');

  const { source, data } = await runSearch(query);
  const results = data.results || data.data || (Array.isArray(data) ? data : []);

  return {
    query,
    source,
    count: results.length,
    results
  };
}

/* ── AGENT DEFINITION ── */

const webSearchAgent = {
  id: 'web-search',
  name: 'Web Search Agent',
  description: 'Search the web via the Ollama Cloud web_search API. Uses the express-backend on port 3000 when the ollama route is enabled, otherwise falls back to the standalone proxy on port 3004. Provides a clear error if neither is available.',
  enabled: true,
  tools: [
    {
      name: 'ws_health',
      description: 'Health check for the Web Search agent. Reports which backend is active (port 3000 or 3004) and whether web search is ready.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'ws_insights',
      description: 'Return Web Search agent API hit counts.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'ws_search',
      description: 'Search the web using the Ollama Cloud web_search API. Requires the express-backend (port 3000) with the ollama route enabled, or the standalone proxy (port 3004). Returns search results with titles and URLs.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query string' }
        },
        required: ['query'],
        additionalProperties: true
      }
    }
  ]
};

const handlers = {
  ws_health: wsHealth,
  ws_insights: wsInsights,
  ws_search: wsSearch
};

if (!registry.get(webSearchAgent.id)) registry.register(webSearchAgent);

module.exports = { ...webSearchAgent, handlers };
