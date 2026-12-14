'use strict';

const registry = require('./agentRegistry');

const sample = {
  id: 'sample-agent',
  name: 'Sample Echo Agent',
  description: 'A built-in sample MCP agent that echoes text and reports the current server time.',
  enabled: true,
  tools: [
    {
      name: 'echo',
      description: 'Echo a message back to the caller.',
      inputSchema: {
        type: 'object',
        properties: { message: { type: 'string', description: 'Text to echo' } },
        required: ['message'],
        additionalProperties: true
      }
    },
    {
      name: 'get_current_time',
      description: 'Get the current ISO-8601 server timestamp.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    }
  ]
};

if (!registry.get(sample.id)) registry.register(sample);

module.exports = sample;
