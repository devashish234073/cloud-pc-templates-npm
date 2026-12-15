'use strict';

const https = require('https');
const registry = require('./agentRegistry');

/* ── RATE LIMITER (NVD: 5 req / 30s) ── */
class RateLimiter {
  constructor(requestsPerWindow = 5, windowMs = 30000) {
    this.requestsPerWindow = requestsPerWindow;
    this.windowMs = windowMs;
    this.timestamps = [];
  }
  async waitIfNeeded() {
    const now = Date.now();
    this.timestamps = this.timestamps.filter(ts => now - ts < this.windowMs);
    if (this.timestamps.length >= this.requestsPerWindow) {
      const waitTime = this.windowMs - (now - this.timestamps[0]);
      if (waitTime > 0) {
        await new Promise(resolve => setTimeout(resolve, waitTime));
        return this.waitIfNeeded();
      }
    }
    this.timestamps.push(Date.now());
  }
}

const rateLimiter = new RateLimiter();

/* ── CACHE (5 min TTL) ── */
const cveCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

function getCached(cveId) {
  const entry = cveCache.get(cveId);
  if (entry && (Date.now() - entry.timestamp) < CACHE_TTL_MS) return entry.data;
  return null;
}

function setCache(cveId, data) {
  cveCache.set(cveId, { data: JSON.parse(JSON.stringify(data)), timestamp: Date.now() });
}

/* ── NVD FETCH ── */
function fetchFromNVD(cveId) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      `https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${cveId.toUpperCase()}`,
      { headers: { 'User-Agent': 'CVE-Search-Agent/1.0', 'Accept': 'application/json' }, timeout: 30000 },
      (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode === 200) {
            try { resolve(JSON.parse(data)); } catch (e) { reject(new Error(`Failed to parse JSON: ${e.message}`)); }
          } else if (res.statusCode === 403) {
            reject(new Error('Rate limited by NVD. Please wait 30 seconds and try again.'));
          } else if (res.statusCode === 404) {
            reject(new Error(`CVE ${cveId} not found in NVD database`));
          } else {
            reject(new Error(`NVD API returned HTTP ${res.statusCode}`));
          }
        });
      }
    );
    req.on('error', err => reject(new Error(`Request failed: ${err.message}`)));
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout after 30 seconds')); });
  });
}

/* ── CVE PARSER ── */
function parseCVEData(cveData) {
  if (!cveData.vulnerabilities || !cveData.vulnerabilities.length) return null;
  const vuln = cveData.vulnerabilities[0].cve;

  const cvssMetrics = { cvssV31: null, cvssV30: null, cvssV2: null };
  if (vuln.metrics) {
    if (vuln.metrics.cvssMetricV31 && vuln.metrics.cvssMetricV31.length) {
      const m = vuln.metrics.cvssMetricV31[0];
      cvssMetrics.cvssV31 = { score: m.cvssData.baseScore, severity: m.cvssData.baseSeverity, vectorString: m.cvssData.vectorString, exploitabilityScore: m.exploitabilityScore, impactScore: m.impactScore };
    }
    if (vuln.metrics.cvssMetricV30 && vuln.metrics.cvssMetricV30.length) {
      const m = vuln.metrics.cvssMetricV30[0];
      cvssMetrics.cvssV30 = { score: m.cvssData.baseScore, severity: m.cvssData.baseSeverity, vectorString: m.cvssData.vectorString };
    }
    if (vuln.metrics.cvssMetricV2 && vuln.metrics.cvssMetricV2.length) {
      const m = vuln.metrics.cvssMetricV2[0];
      cvssMetrics.cvssV2 = { score: m.cvssData.baseScore, severity: m.baseSeverity, vectorString: m.cvssData.vectorString };
    }
  }

  const primary = cvssMetrics.cvssV31 || cvssMetrics.cvssV30 || cvssMetrics.cvssV2 || {};

  const description = vuln.descriptions
    ? ((vuln.descriptions.find(d => d.lang === 'en') || vuln.descriptions[0]) || {}).value || ''
    : '';

  const weaknesses = [];
  for (const w of vuln.weaknesses || [])
    for (const d of w.description)
      if (d.lang === 'en') weaknesses.push(d.value);

  const affectedSoftware = [];
  for (const config of vuln.configurations || [])
    for (const node of config.nodes || [])
      for (const cpe of node.cpeMatch || [])
        if (cpe.vulnerable) {
          const parts = cpe.criteria.split(':');
          const entry = { vendor: parts[3] || 'unknown', product: parts[4] || 'unknown', version: parts[5] || 'any', criteria: cpe.criteria };
          if (cpe.versionEndIncluding) entry.versionEndIncluding = cpe.versionEndIncluding;
          if (cpe.versionEndExcluding) entry.versionEndExcluding = cpe.versionEndExcluding;
          if (cpe.versionStartIncluding) entry.versionStartIncluding = cpe.versionStartIncluding;
          if (cpe.versionStartExcluding) entry.versionStartExcluding = cpe.versionStartExcluding;
          affectedSoftware.push(entry);
        }

  const references = (vuln.references || []).map(r => ({ url: r.url, tags: r.tags || [] }));

  return {
    id: vuln.id,
    published: vuln.published,
    lastModified: vuln.lastModified,
    status: vuln.vulnStatus || 'UNKNOWN',
    description,
    cvssMetrics,
    primaryScore: primary.score || null,
    primarySeverity: primary.severity || null,
    primaryVector: primary.vectorString || null,
    weaknesses,
    affectedSoftware,
    references,
    sourceIdentifier: vuln.sourceIdentifier
  };
}

/* ── API HIT COUNTS ── */
const apiHitCounts = { cve_search: 0, cve_recent: 0, cve_status: 0, cve_clear_cache: 0 };

/* ── HANDLERS ── */
function cveHealth() {
  return { status: 'UP', version: '1.0', type: 'cve-search-agent', cacheSize: cveCache.size, rateLimit: '5 requests per 30 seconds', noApiKeyRequired: true };
}

async function cveSearch(args = {}) {
  apiHitCounts.cve_search++;
  const cveId = args.cveId || args.cve_id;
  if (!cveId) throw new Error('Provide cveId (e.g. CVE-2021-44228)');
  if (!/^CVE-\d{4}-\d{4,}$/i.test(cveId)) throw new Error(`Invalid CVE ID format: ${cveId}. Expected CVE-YYYY-NNNNN`);
  const normalized = cveId.toUpperCase();
  const cached = getCached(normalized);
  if (cached) return { success: true, cached: true, data: cached };
  await rateLimiter.waitIfNeeded();
  const raw = await fetchFromNVD(normalized);
  const parsed = parseCVEData(raw);
  if (!parsed) throw new Error(`CVE ${normalized} not found`);
  setCache(normalized, parsed);
  return { success: true, cached: false, data: parsed };
}

function cveRecent(args = {}) {
  apiHitCounts.cve_recent++;
  const limit = Math.min(parseInt(args.limit) || 10, 50);
  const entries = Array.from(cveCache.entries()).sort((a, b) => b[1].timestamp - a[1].timestamp).slice(0, limit);
  return {
    success: true,
    count: entries.length,
    recentSearches: entries.map(([id, entry]) => ({
      cveId: id,
      timestamp: new Date(entry.timestamp).toISOString(),
      summary: { score: entry.data.primaryScore, severity: entry.data.primarySeverity, description: entry.data.description.substring(0, 200) }
    }))
  };
}

function cveStatus() {
  apiHitCounts.cve_status++;
  return {
    status: 'operational',
    type: 'cve-search-agent',
    version: '1.0',
    cacheStats: { size: cveCache.size, maxAge: `${CACHE_TTL_MS / 1000} seconds`, entries: Array.from(cveCache.keys()) },
    rateLimiter: { requestsPerWindow: 5, windowMs: 30000, currentPending: rateLimiter.timestamps.length },
    apiInfo: { provider: 'NIST NVD', url: 'https://nvd.nist.gov/developers/vulnerabilities', requiresApiKey: false }
  };
}

function cveClearCache() {
  apiHitCounts.cve_clear_cache++;
  const size = cveCache.size;
  cveCache.clear();
  return { success: true, message: 'Cache cleared', clearedEntries: size };
}

/* ── AGENT DEFINITION ── */
const cveSearchAgent = {
  id: 'cve-search',
  name: 'CVE Search Agent',
  description: 'Search CVE vulnerabilities from the NIST NVD database. No API key required. Includes rate limiting and 5-minute caching.',
  enabled: true,
  tools: [
    { name: 'cve_health', description: 'Health check for the CVE Search agent.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'cve_insights', description: 'Return CVE Search API hit counts.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'cve_search', description: 'Search for a CVE by ID (e.g. CVE-2021-44228). Fetches from NIST NVD with caching and rate limiting.', inputSchema: { type: 'object', properties: { cveId: { type: 'string', description: 'CVE ID in format CVE-YYYY-NNNNN' } }, required: ['cveId'], additionalProperties: true } },
    { name: 'cve_recent', description: 'List recently searched CVEs from the in-memory cache.', inputSchema: { type: 'object', properties: { limit: { type: 'integer', description: 'Max results to return (default 10, max 50)' } }, additionalProperties: true } },
    { name: 'cve_status', description: 'Get agent status, cache stats, and rate limiter info.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'cve_clear_cache', description: 'Clear the in-memory CVE cache.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
  ]
};

const handlers = {
  cve_health: cveHealth,
  cve_insights: () => ({ apiHitCounts }),
  cve_search: cveSearch,
  cve_recent: cveRecent,
  cve_status: cveStatus,
  cve_clear_cache: cveClearCache
};

if (!registry.get(cveSearchAgent.id)) registry.register(cveSearchAgent);

module.exports = { ...cveSearchAgent, handlers };
