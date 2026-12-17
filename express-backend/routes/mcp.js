'use strict';

const express = require('express');
const { randomUUID } = require('crypto');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');

require('../mcp/sqlConnectorAgent');
require('../mcp/gitExplorerAgent');
require('../mcp/javaMavenAgent');
require('../mcp/cveSearchAgent');
require('../mcp/fileExplorerAgent');
require('../mcp/httpConnectorAgent');
require('../mcp/nodeConnectorAgent');
require('../mcp/playwrightAgent');
require('../mcp/webSearchAgent');
require('../mcp/angularAgent');
const registry = require('../mcp/agentRegistry');
const mcpLogger = require('./mcpLogger');

mcpLogger.initialize();

const router = express.Router();

// sessionId -> { server, transport, tools: Map, resources: Map }
// One McpServer per session: McpServer/Protocol binds to a single transport.
const sessions = new Map();

// ---------- schema helpers ----------

function jsonSchemaToZod(property = {}) {
  if (property.enum) return z.enum(property.enum);

  switch (property.type) {
    case 'string': {
      let schema = z.string();
      if (property.minLength) schema = schema.min(property.minLength);
      if (property.maxLength) schema = schema.max(property.maxLength);
      return property.pattern ? schema.regex(new RegExp(property.pattern)) : schema;
    }
    case 'number': return z.number();
    case 'integer': return z.number().int();
    case 'boolean': return z.boolean();
    case 'array': return z.array(jsonSchemaToZod(property.items));
    case 'object': {
      const shape = {};
      for (const [key, value] of Object.entries(property.properties || {})) {
        shape[key] = jsonSchemaToZod(value);
      }
      const schema = z.object(shape);
      return property.additionalProperties === false ? schema.strict() : schema.passthrough();
    }
    default:
      return z.unknown();
  }
}

function toolInputShape(inputSchema) {
  if (!inputSchema || typeof inputSchema !== 'object') {
    return { prompt: z.string().optional(), message: z.string().optional(), arguments: z.record(z.string(), z.unknown()).optional() };
  }

  const shape = {};
  const required = new Set(inputSchema.required || []);
  for (const [name, property] of Object.entries(inputSchema.properties || {})) {
    let schema = jsonSchemaToZod(property);
    if (!required.has(name)) schema = schema.optional();
    shape[name] = schema;
  }

  return shape;
}

// Tool names must match ^[a-zA-Z0-9_-]{1,64}$ for most LLM APIs.
function sanitizeName(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

const RUN_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    prompt: { type: 'string', description: 'Task or prompt for the agent' },
    message: { type: 'string', description: 'Message for the agent' },
    arguments: { type: 'object', description: 'Additional agent arguments' }
  },
  additionalProperties: true
};

async function callTool(agentId, toolName, args) {
  const callId = randomUUID().slice(0, 8);
  const startedAt = Date.now();
  mcpLogger.append(`Call[${callId}] agent=${agentId} tool=${toolName}`, args);
  try {
    const result = await registry.call(agentId, toolName, args);
    mcpLogger.append(`Result[${callId}] agent=${agentId} tool=${toolName} durationMs=${Date.now() - startedAt}`, result);
    return {
      content: [{
        type: 'text',
        text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
      }]
    };
  } catch (error) {
    mcpLogger.append(`Error[${callId}] agent=${agentId} tool=${toolName} durationMs=${Date.now() - startedAt}`, { error: error.message });
    return {
      isError: true,
      content: [{ type: 'text', text: error.message }]
    };
  }
}

// ---------- desired state (computed once per sync, applied to every session) ----------

function buildDesiredTools() {
  const desired = new Map();

  const add = (name, spec) => {
    const existing = desired.get(name);
    if (existing) {
      if (existing.agentId !== spec.agentId || existing.toolName !== spec.toolName) {
        console.warn(`[mcp] tool name collision "${name}": keeping ${existing.agentId}/${existing.toolName}, skipping ${spec.agentId}/${spec.toolName}`);
      }
      return;
    }
    desired.set(name, { ...spec, sig: JSON.stringify([spec.title, spec.description, spec.inputSchema]) });
  };

  for (const agent of registry.list()) {
    if (!agent.enabled) continue;

    const safeId = sanitizeName(agent.id);
    const aliases = [
      safeId,
      `call_${safeId.replace(/-/g, '_')}`,
      `agent_${safeId.replace(/-/g, '_')}`
    ];

    for (const name of aliases) {
      add(sanitizeName(name), {
        agentId: agent.id,
        toolName: 'run',
        title: agent.name,
        description: `${agent.description || agent.name} (agent: ${agent.id})`,
        inputSchema: RUN_INPUT_SCHEMA
      });
    }

    for (const tool of agent.tools || []) {
      const names = [tool.name, `${safeId}_${tool.name}`];
      for (const name of names) {
        add(sanitizeName(name), {
          agentId: agent.id,
          toolName: tool.name,
          title: tool.name,
          description: `${tool.description || tool.name} (agent: ${agent.id})`,
          inputSchema: tool.inputSchema
        });
      }
    }
  }

  return desired;
}

function buildDesiredResources() {
  const desired = new Map();

  for (const agent of registry.list()) {
    if (!agent.enabled) continue;
    const uri = `agent://${agent.id}/profile`;
    desired.set(uri, {
      agentId: agent.id,
      name: agent.name,
      description: agent.description,
      sig: JSON.stringify([agent.name, agent.description])
    });
  }

  return desired;
}

// Make `store` (name -> { sig, handle }) match `desired`.
// Re-registers when the signature changed, so PUT /agents/:id refreshes schemas.
function reconcile(store, desired, register) {
  for (const [key, spec] of desired) {
    const current = store.get(key);
    if (current && current.sig === spec.sig) continue;
    if (current) current.handle.remove();
    store.set(key, { sig: spec.sig, handle: register(key, spec) });
  }

  for (const [key, current] of store) {
    if (!desired.has(key)) {
      current.handle.remove();
      store.delete(key);
    }
  }
}

function applyTools(session, desired) {
  reconcile(session.tools, desired, (name, spec) => session.server.registerTool(name, {
    title: spec.title,
    description: spec.description,
    inputSchema: toolInputShape(spec.inputSchema)
  }, args => callTool(spec.agentId, spec.toolName, args)));
}

function applyResources(session, desired) {
  reconcile(session.resources, desired, (uri, spec) => session.server.registerResource(
    spec.name,
    uri,
    { description: spec.description, mimeType: 'application/json' },
    async () => {
      // Read live registry state instead of a snapshot captured at registration.
      const agent = registry.get(spec.agentId) || { id: spec.agentId };
      return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(agent, null, 2) }] };
    }
  ));
}

function syncSession(session, desiredTools = buildDesiredTools(), desiredResources = buildDesiredResources()) {
  applyTools(session, desiredTools);
  applyResources(session, desiredResources);
}

// Push registry changes to every live session.
function syncAll() {
  const desiredTools = buildDesiredTools();
  const desiredResources = buildDesiredResources();
  for (const [id, session] of sessions) {
    try {
      syncSession(session, desiredTools, desiredResources);
    } catch (error) {
      console.error(`[mcp] sync failed for session ${id}: ${error.message}`);
    }
  }
}

// ---------- session factory ----------

function createSession() {
  const server = new McpServer({
    name: 'cloud-pc-templates-mcp',
    version: '1.0.0'
  });

  server.registerPrompt('list-agents', {
    title: 'List agents',
    description: 'List all onboarded MCP agents'
  }, async () => ({
    messages: [{
      role: 'user',
      content: { type: 'text', text: `Available agents: ${JSON.stringify(registry.list())}` }
    }]
  }));

  const session = { server, transport: null, tools: new Map(), resources: new Map() };

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: randomUUID,
    onsessioninitialized: (id) => {
      sessions.set(id, session);
      // Catch registry changes that landed between creation and initialization.
      try { syncSession(session); } catch (error) { console.error(`[mcp] sync failed for session ${id}: ${error.message}`); }
    }
  });
  // Set before connect(): Protocol chains its own cleanup onto this handler.
  transport.onclose = () => {
    if (transport.sessionId) sessions.delete(transport.sessionId);
  };

  session.transport = transport;
  syncSession(session);
  return session;
}

function jsonRpcError(res, status, message) {
  return res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

function handleErrors(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      console.error(`[mcp] ${req.method} ${req.originalUrl} failed: ${error.stack || error.message}`);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      }
    }
  };
}

// ---------- MCP endpoint ----------

router.post('/', handleErrors(async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];

  if (sessionId) {
    const session = sessions.get(sessionId);
    if (!session) return jsonRpcError(res, 404, 'Session not found');
    return session.transport.handleRequest(req, res, req.body);
  }

  if (!isInitializeRequest(req.body)) {
    return jsonRpcError(res, 400, 'Bad Request: no session ID and not an initialize request');
  }

  const session = createSession();
  await session.server.connect(session.transport);
  await session.transport.handleRequest(req, res, req.body);
}));

router.get('/', handleErrors(async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];

  if (!sessionId) {
    return res.json({
      name: 'cloud-pc-templates-mcp',
      protocol: 'model-context-protocol',
      transport: 'streamable-http',
      endpoint: '/mcp',
      health: '/mcp/health',
      agents: '/mcp/agents'
    });
  }

  const session = sessions.get(sessionId);
  if (!session) return jsonRpcError(res, 404, 'Session not found');
  await session.transport.handleRequest(req, res);
}));

router.delete('/', handleErrors(async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  const session = sessionId && sessions.get(sessionId);
  if (!session) return jsonRpcError(res, 404, 'Session not found');
  await session.transport.handleRequest(req, res);
}));

router.get('/health', (req, res) => res.json({
  status: 'UP',
  protocol: 'model-context-protocol',
  endpoint: '/mcp',
  sessions: sessions.size
}));

// ---------- agent management ----------

router.get('/agents', (req, res) => res.json({ agents: registry.list() }));

router.post('/agents', (req, res) => {
  try {
    const agent = registry.register(req.body.agent || req.body);
    syncAll();
    res.status(201).json({ ok: true, agent });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

router.post('/agents/register', (req, res) => {
  try {
    const agent = registry.register(req.body.agent || req.body);
    syncAll();
    res.status(201).json({ ok: true, agent });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

router.put('/agents/:id', (req, res) => {
  try {
    const id = registry.normalizeAgentId(req.params.id);
    const existing = registry.get(id);
    if (!existing) return res.status(404).json({ ok: false, error: 'Unknown agent' });

    const agent = registry.register({ ...existing, ...(req.body.agent || req.body), id });
    syncAll();
    res.json({ ok: true, agent });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

router.get('/agents/:id', (req, res) => {
  const agent = registry.get(req.params.id);
  if (!agent) return res.status(404).json({ error: 'Unknown agent' });
  res.json({ agent });
});

router.delete('/agents/:id', (req, res) => {
  const removed = registry.unregister(req.params.id);
  if (!removed) return res.status(404).json({ ok: false, error: 'Unknown agent' });
  syncAll();
  res.json({ ok: true, agent: removed });
});

// ---------- log ----------

router.get('/log', (req, res) => {
  res.type('text/plain').send(mcpLogger.read());
});

router.delete('/log', (req, res) => {
  mcpLogger.clear();
  res.json({ ok: true, message: 'MCP agent log cleared.' });
});

module.exports = router;