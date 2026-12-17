'use strict';

const http = require('http');
const https = require('https');
const registry = require('./agentRegistry');

/* ── CORE HTTP REQUEST EXECUTOR ── */

function makeRequest(opts) {
  return new Promise((resolve, reject) => {
    const targetUrl = opts.url;
    const method = (opts.method || 'GET').toUpperCase();
    const timeoutMs = opts.timeout || 30000;

    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (e) {
      return reject(new Error(`Invalid URL: ${targetUrl}`));
    }

    const isHttps = parsedUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    let bodyBuffer = null;
    const headers = { ...(opts.headers || {}) };

    if (opts.body !== undefined && opts.body !== null) {
      if (typeof opts.body === 'object') {
        bodyBuffer = Buffer.from(JSON.stringify(opts.body), 'utf8');
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      } else {
        bodyBuffer = Buffer.from(String(opts.body), 'utf8');
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'text/plain';
        }
      }
      headers['Content-Length'] = bodyBuffer.length;
    }

    const reqOpts = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method,
      headers
    };

    const startTime = Date.now();

    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const rawText = Buffer.concat(chunks).toString('utf8');
        const elapsed = Date.now() - startTime;

        let parsedBody = rawText;
        let parseError;
        const contentType = (res.headers['content-type'] || '').toLowerCase();

        if (!opts.rawBody && contentType.includes('application/json')) {
          try {
            parsedBody = JSON.parse(rawText);
          } catch (e) {
            parseError = `JSON parse error: ${e.message}`;
            parsedBody = rawText;
          }
        }

        resolve({
          statusCode: res.statusCode,
          statusMessage: res.statusMessage,
          headers: res.headers,
          body: parsedBody,
          rawBody: rawText,
          contentType: res.headers['content-type'] || null,
          elapsedMs: elapsed,
          ...(parseError && { parseError })
        });
      });
      res.on('error', reject);
    });

    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });

    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

/* ── API HIT COUNTS ── */

const apiHitCounts = {
  hc_health: 0, hc_insights: 0, hc_request: 0, hc_batch: 0, hc_probe: 0
};

/* ── HANDLERS ── */

function hcHealth() {
  return { status: 'UP', version: '1.0', type: 'http-connector-agent' };
}

function hcInsights() {
  return { apiHitCounts };
}

async function hcRequest(args = {}) {
  apiHitCounts.hc_request++;
  if (!args.url || typeof args.url !== 'string') {
    throw new Error('Provide url (the target URL to request)');
  }
  const result = await makeRequest(args);
  return {
    message: 'Request completed',
    request: {
      url: args.url,
      method: (args.method || 'GET').toUpperCase(),
      headers: args.headers || {}
    },
    response: result
  };
}

async function hcBatch(args = {}) {
  apiHitCounts.hc_batch++;
  const requests = args.requests;
  if (!Array.isArray(requests) || requests.length === 0) {
    throw new Error('Provide requests (array of request definitions with at least one entry)');
  }
  if (requests.length > 20) {
    throw new Error('Maximum 20 requests per batch');
  }

  const stopOnError = args.stopOnError === true;
  const results = [];
  let aborted = false;

  for (let i = 0; i < requests.length; i++) {
    const reqDef = requests[i];
    if (!reqDef.url) {
      results.push({ index: i, error: 'Missing url in request definition' });
      if (stopOnError) { aborted = true; break; }
      continue;
    }
    try {
      const result = await makeRequest(reqDef);
      results.push({
        index: i,
        request: { url: reqDef.url, method: (reqDef.method || 'GET').toUpperCase() },
        response: result
      });
      if (stopOnError && result.statusCode >= 400) { aborted = true; break; }
    } catch (e) {
      results.push({ index: i, url: reqDef.url, error: e.message });
      if (stopOnError) { aborted = true; break; }
    }
  }

  return {
    message: aborted ? 'Batch aborted on error' : 'Batch completed',
    total: requests.length,
    completed: results.length,
    aborted,
    results
  };
}

async function hcProbe(args = {}) {
  apiHitCounts.hc_probe++;
  const urls = Array.isArray(args.urls) ? args.urls
    : args.url ? [args.url]
    : null;

  if (!urls || urls.length === 0) {
    throw new Error('Provide urls (array of URLs) or url (single URL) to probe');
  }
  if (urls.length > 10) {
    throw new Error('Maximum 10 URLs per probe');
  }

  const timeout = args.timeout || 5000;
  const results = await Promise.all(
    urls.map(async (u) => {
      const start = Date.now();
      try {
        const r = await makeRequest({ url: u, method: 'GET', timeout, rawBody: true });
        return { url: u, reachable: true, statusCode: r.statusCode, elapsedMs: r.elapsedMs };
      } catch (e) {
        return { url: u, reachable: false, error: e.message, elapsedMs: Date.now() - start };
      }
    })
  );

  return {
    message: 'Probe complete',
    results,
    allReachable: results.every(r => r.reachable)
  };
}

/* ── AGENT DEFINITION ── */

const httpConnectorAgent = {
  id: 'http-connector',
  name: 'HTTP Connector Agent',
  description: 'Execute outbound HTTP/HTTPS requests. Supports single requests, sequential batches (up to 20), and reachability probes (up to 10 URLs). Handles JSON and plain-text bodies, custom headers, and configurable timeouts.',
  enabled: true,
  tools: [
    {
      name: 'hc_health',
      description: 'Health check for the HTTP Connector agent.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'hc_insights',
      description: 'Return HTTP Connector API hit counts.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'hc_request',
      description: 'Execute a single HTTP/HTTPS request and return the response with status code, headers, and parsed body.',
      inputSchema: {
        type: 'object',
        properties: {
          url:     { type: 'string',  description: 'Full target URL (required)' },
          method:  { type: 'string',  description: 'HTTP verb: GET, POST, PUT, PATCH, DELETE (default: GET)' },
          headers: { type: 'object',  description: 'Request headers as key-value pairs' },
          body:    {                  description: 'Request body — object is serialised to JSON, string sent as-is' },
          timeout: { type: 'integer', description: 'Timeout in milliseconds (default: 30000)' },
          rawBody: { type: 'boolean', description: 'If true, skip JSON parsing and return raw response string (default: false)' }
        },
        required: ['url'],
        additionalProperties: true
      }
    },
    {
      name: 'hc_batch',
      description: 'Execute up to 20 HTTP requests sequentially and return all responses. Optionally stop on the first error or non-2xx response.',
      inputSchema: {
        type: 'object',
        properties: {
          requests: {
            type: 'array',
            description: 'Array of request definitions, each with the same shape as hc_request (url required)',
            items: { type: 'object' }
          },
          stopOnError: { type: 'boolean', description: 'Abort the batch on the first failure or 4xx/5xx response (default: false)' }
        },
        required: ['requests'],
        additionalProperties: true
      }
    },
    {
      name: 'hc_probe',
      description: 'Quick reachability check for up to 10 URLs. Issues a GET request to each and returns statusCode and elapsedMs without parsing the response body. Useful to poll until a server is up.',
      inputSchema: {
        type: 'object',
        properties: {
          urls:    { type: 'array',   description: 'Array of URLs to probe', items: { type: 'string' } },
          url:     { type: 'string',  description: 'Single URL shorthand (alternative to urls array)' },
          timeout: { type: 'integer', description: 'Timeout per request in milliseconds (default: 5000)' }
        },
        additionalProperties: true
      }
    }
  ]
};

const handlers = {
  hc_health: hcHealth,
  hc_insights: hcInsights,
  hc_request: hcRequest,
  hc_batch: hcBatch,
  hc_probe: hcProbe
};

if (!registry.get(httpConnectorAgent.id)) registry.register(httpConnectorAgent);

module.exports = { ...httpConnectorAgent, handlers };
