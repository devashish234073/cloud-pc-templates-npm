'use strict';

const fs = require('fs');
const path = require('path');

const registryPath = path.join(__dirname, '..', '..', '.agents', 'registry.json');
const agents = new Map();

function normalizeAgentId(value) {
  return String(value || '').trim().toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function readPersisted() {
  try {
    if (!fs.existsSync(registryPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn(`Could not read MCP agent registry: ${error.message}`);
    return [];
  }
}

function persist() {
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  fs.writeFileSync(registryPath, JSON.stringify([...agents.values()], null, 2));
}

function sanitizeAgent(input) {
  if (!input || typeof input !== 'object') throw new Error('Agent definition must be a JSON object');
  const id = normalizeAgentId(input.id);
  if (!id) throw new Error('Agent id is required');
  if (input.name !== undefined && typeof input.name !== 'string') throw new Error('Agent name must be a string');
  if (input.description !== undefined && typeof input.description !== 'string') throw new Error('Agent description must be a string');
  if (input.endpoint != null && typeof input.endpoint !== 'string') throw new Error('Agent endpoint must be a string or null');

  const tools = Array.isArray(input.tools)
    ? input.tools.map((tool, index) => {
        if (!tool || typeof tool !== 'object' || !tool.name) throw new Error(`Tool ${index + 1} must have a name`);
        return {
          name: String(tool.name),
          description: typeof tool.description === 'string' ? tool.description : `Tool ${tool.name}`,
          inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object'
            ? tool.inputSchema
            : { type: 'object', additionalProperties: true }
        };
      })
    : [];

  return {
    id,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : id,
    description: typeof input.description === 'string' ? input.description : '',
    endpoint: typeof input.endpoint === 'string' ? input.endpoint : null,
    enabled: input.enabled !== false,
    tools,
    onboardedAt: input.onboardedAt || new Date().toISOString()
  };
}

function register(input) {
  const agent = sanitizeAgent(input);
  const existing = agents.get(agent.id);
  if (existing) agent.onboardedAt = existing.onboardedAt;
  agents.set(agent.id, agent);
  persist();
  return agent;
}

function unregister(id) {
  const normalized = normalizeAgentId(id);
  const removed = agents.get(normalized) || null;
  agents.delete(normalized);
  persist();
  return removed;
}

function get(id) {
  return agents.get(normalizeAgentId(id)) || null;
}

function list() {
  return [...agents.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function clear() {
  agents.clear();
  persist();
}

async function call(agentId, toolName, args = {}) {
  const agent = get(agentId);
  if (!agent) throw new Error(`Unknown agent: ${agentId}`);
  if (!agent.enabled) throw new Error(`Agent is disabled: ${agentId}`);

  if (agent.endpoint) {
    const response = await fetch(agent.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: toolName, arguments: args, agentId })
    });
    const text = await response.text();
    let body;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!response.ok) {
      throw new Error(typeof body === 'object' && body?.error ? body.error : `Agent returned HTTP ${response.status}`);
    }
    return body;
  }

  if (agentId === 'sql-connector') {
    const sqlAgent = require('./sqlConnectorAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'sql-connector' || normalizedName === 'call_sql_connector' || normalizedName === 'agent_sql_connector') {
      return agent;
    }
    if (normalizedName.startsWith('sql-connector.')) normalizedName = normalizedName.slice('sql-connector.'.length);
    if (normalizedName.startsWith('sql_connector_')) normalizedName = normalizedName.slice('sql_connector_'.length);
    normalizedName = normalizedName.replace(/-/g, '_');

    const handler = sqlAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'git-explorer') {
    const gitAgent = require('./gitExplorerAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'git-explorer' || normalizedName === 'call_git_explorer' || normalizedName === 'agent_git_explorer') {
      return agent;
    }
    if (normalizedName.startsWith('git-explorer.')) normalizedName = normalizedName.slice('git-explorer.'.length);
    if (normalizedName.startsWith('git_explorer_')) normalizedName = normalizedName.slice('git_explorer_'.length);
    normalizedName = normalizedName.replace(/-/g, '_');

    // MCP aliases retain camel-cased names from the original REST API.
    const aliasMap = {
      git_filesByExtension: 'git_files_by_extension',
      git_findByName: 'git_find_by_name',
      git_findByPartialName: 'git_find_by_partial_name',
      git_readFiles: 'git_read_files',
      git_writeFile: 'git_write_file',
      git_deleteFile: 'git_delete_file',
      git_createDir: 'git_create_dir',
      git_renameFile: 'git_rename_file',
      git_remoteUrl: 'git_remote_url'
    };
    normalizedName = aliasMap[normalizedName] || normalizedName;

    const handler = gitAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'cve-search') {
    const cveAgent = require('./cveSearchAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'cve-search' || normalizedName === 'call_cve_search' || normalizedName === 'agent_cve_search') return agent;
    if (normalizedName.startsWith('cve-search.')) normalizedName = normalizedName.slice('cve-search.'.length);
    if (normalizedName.startsWith('cve_search_')) normalizedName = normalizedName.slice('cve_search_'.length);
    const handler = cveAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'java-maven-spring') {
    const javaAgent = require('./javaMavenAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'java-maven-spring' || normalizedName === 'call_java_maven_spring' || normalizedName === 'agent_java_maven_spring') {
      return agent;
    }
    if (normalizedName.startsWith('java-maven-spring.')) normalizedName = normalizedName.slice('java-maven-spring.'.length);
    if (normalizedName.startsWith('java_maven_spring_')) normalizedName = normalizedName.slice('java_maven_spring_'.length);
    const handler = javaAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'angular-agent') {
    const ngAgent = require('./angularAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'angular-agent' || normalizedName === 'call_angular_maven_spring' || normalizedName === 'agent_angular_maven_spring') return agent;
    if (normalizedName.startsWith('angular-agent.')) normalizedName = normalizedName.slice('angular-agent.'.length);
    if (normalizedName.startsWith('angular_maven_spring_')) normalizedName = normalizedName.slice('angular_maven_spring_'.length);
    const handler = ngAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'web-search') {
    const wsAgent = require('./webSearchAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'web-search' || normalizedName === 'call_web_search' || normalizedName === 'agent_web_search') return agent;
    if (normalizedName.startsWith('web-search.')) normalizedName = normalizedName.slice('web-search.'.length);
    if (normalizedName.startsWith('web_search_')) normalizedName = normalizedName.slice('web_search_'.length);
    const handler = wsAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'playwright') {
    const pwAgent = require('./playwrightAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'playwright' || normalizedName === 'call_playwright' || normalizedName === 'agent_playwright') return agent;
    if (normalizedName.startsWith('playwright.')) normalizedName = normalizedName.slice('playwright.'.length);
    if (normalizedName.startsWith('playwright_')) normalizedName = normalizedName.slice('playwright_'.length);
    const handler = pwAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'node-connector') {
    const nodeAgent = require('./nodeConnectorAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'node-connector' || normalizedName === 'call_node_connector' || normalizedName === 'agent_node_connector') return agent;
    if (normalizedName.startsWith('node-connector.')) normalizedName = normalizedName.slice('node-connector.'.length);
    if (normalizedName.startsWith('node_connector_')) normalizedName = normalizedName.slice('node_connector_'.length);
    const handler = nodeAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'http-connector') {
    const hcAgent = require('./httpConnectorAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'http-connector' || normalizedName === 'call_http_connector' || normalizedName === 'agent_http_connector') return agent;
    if (normalizedName.startsWith('http-connector.')) normalizedName = normalizedName.slice('http-connector.'.length);
    if (normalizedName.startsWith('http_connector_')) normalizedName = normalizedName.slice('http_connector_'.length);
    const handler = hcAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agentId === 'file-explorer') {
    const feAgent = require('./fileExplorerAgent');
    let normalizedName = toolName;
    if (normalizedName === 'run' || normalizedName === 'file-explorer' || normalizedName === 'call_file_explorer' || normalizedName === 'agent_file_explorer') return agent;
    if (normalizedName.startsWith('file-explorer.')) normalizedName = normalizedName.slice('file-explorer.'.length);
    if (normalizedName.startsWith('file_explorer_')) normalizedName = normalizedName.slice('file_explorer_'.length);
    const handler = feAgent.handlers[normalizedName];
    if (handler) return handler(args);
    if (normalizedName === 'agent-info') return agent;
  }

  if (agent.handler && typeof agent.handler !== 'function') {
    throw new Error('In-memory agent handlers are not supported after registry persistence');
  }

  return { agentId, tool: toolName, arguments: args, result: 'No agent endpoint configured' };
}

for (const persisted of readPersisted()) {
  try { register(persisted); } catch (error) { console.warn(error.message); }
}

module.exports = { normalizeAgentId, sanitizeAgent, register, unregister, get, list, call, clear, registryPath };
