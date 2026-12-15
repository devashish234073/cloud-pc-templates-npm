'use strict';

const express = require('express');
const { randomUUID } = require('crypto');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

require('../mcp/sqlConnectorAgent');
require('../mcp/gitExplorerAgent');
require('../mcp/javaMavenAgent');
require('../mcp/cveSearchAgent');
const registry = require('../mcp/agentRegistry');

const router = express.Router();
const registeredTools = new Map();
const registeredResources = new Map();

const mcpServer = new McpServer({
  name: 'cloud-pc-templates-mcp',
  version: '1.0.0'
});

const transport = new StreamableHTTPServerTransport({
  sessionIdGenerator: randomUUID
});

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

async function callTool(agentId, toolName, args) {
  try {
    const result = await registry.call(agentId, toolName, args);
    return {
      content: [{
        type: 'text',
        text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
      }]
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: 'text', text: error.message }]
    };
  }
}

function syncAgentTools() {
  const desiredNames = new Set();

  for (const agent of registry.list()) {
    if (!agent.enabled) continue;

    const aliases = [
      agent.id,
      `call_${agent.id.replace(/-/g, '_')}`,
      `agent_${agent.id.replace(/-/g, '_')}`
    ];

    for (const name of aliases) {
      desiredNames.add(name);
      if (registeredTools.has(name)) continue;

      registeredTools.set(name, mcpServer.registerTool(name, {
        title: agent.name,
        description: `${agent.description || agent.name} (agent: ${agent.id})`,
        inputSchema: toolInputShape({
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'Task or prompt for the agent' },
            message: { type: 'string', description: 'Message for the agent' },
            arguments: { type: 'object', description: 'Additional agent arguments' }
          },
          additionalProperties: true
        })
      }, args => callTool(agent.id, 'run', args)));
    }

    for (const tool of agent.tools || []) {
      const names = [tool.name, `${agent.id}.${tool.name}`, `${agent.id}_${tool.name}`];
      for (const name of names) {
        desiredNames.add(name);
        if (registeredTools.has(name)) continue;

        registeredTools.set(name, mcpServer.registerTool(name, {
          title: tool.name,
          description: `${tool.description || tool.name} (agent: ${agent.id})`,
          inputSchema: toolInputShape(tool.inputSchema)
        }, args => callTool(agent.id, tool.name, args)));
      }
    }
  }

  for (const [name, registered] of registeredTools) {
    if (!desiredNames.has(name)) {
      registered.remove();
      registeredTools.delete(name);
    }
  }
}

function syncAgentResources() {
  const desiredUris = new Set();

  for (const agent of registry.list()) {
    if (!agent.enabled) continue;
    const uri = `agent://${agent.id}/profile`;
    desiredUris.add(uri);

    if (registeredResources.has(uri)) continue;
    registeredResources.set(uri, mcpServer.registerResource(
      agent.name,
      uri,
      {
        description: agent.description,
        mimeType: 'application/json'
      },
      async () => ({
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(agent, null, 2) }]
      })
    ));
  }

  for (const [uri, registered] of registeredResources) {
    if (!desiredUris.has(uri)) {
      registered.remove();
      registeredResources.delete(uri);
    }
  }
}

mcpServer.registerPrompt('list-agents', {
  title: 'List agents',
  description: 'List all onboarded MCP agents'
}, async () => ({
  messages: [{
    role: 'user',
    content: { type: 'text', text: `Available agents: ${JSON.stringify(registry.list())}` }
  }]
}));

syncAgentTools();
syncAgentResources();

mcpServer.connect(transport).catch(error => {
  console.error(`Failed to start MCP server: ${error.message}`);
});

router.get('/', (req, res) => res.json({
  name: 'cloud-pc-templates-mcp',
  protocol: 'model-context-protocol',
  transport: 'streamable-http',
  endpoint: '/mcp',
  health: '/mcp/health',
  agents: '/mcp/agents'
}));

router.get('/health', (req, res) => res.json({
  status: 'UP',
  protocol: 'model-context-protocol',
  endpoint: '/mcp'
}));

router.get('/agents', (req, res) => res.json({ agents: registry.list() }));

router.post('/agents', (req, res) => {
  try {
    const agent = registry.register(req.body.agent || req.body);
    syncAgentTools();
    syncAgentResources();
    res.status(req.body.agent || req.body.id ? 201 : 400).json({ ok: true, agent });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

router.post('/agents/register', (req, res) => {
  try {
    const agent = registry.register(req.body.agent || req.body);
    syncAgentTools();
    syncAgentResources();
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
    syncAgentTools();
    syncAgentResources();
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
  syncAgentTools();
  syncAgentResources();
  res.json({ ok: true, agent: removed });
});

module.exports = router;
