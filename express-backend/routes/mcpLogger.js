'use strict';

const fs = require('fs');
const path = require('path');

const logFile = path.join(__dirname, '..', 'public', 'mcp-agent.log');

function initialize() {
  if (!fs.existsSync(logFile)) fs.writeFileSync(logFile, '', { encoding: 'utf8' });
}

function formatDateTime(date = new Date()) {
  return date.toISOString().replace('T', ' ').replace('Z', ' UTC');
}

function formatPayload(value) {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

function append(label, value) {
  const line = `[${formatDateTime()}] ${label} ${formatPayload(value)}\n`;
  fs.appendFile(logFile, line, error => {
    if (error) console.error('Could not write MCP agent log:', error.message);
  });
}

function read() {
  return fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
}

function clear() {
  fs.writeFileSync(logFile, '', { encoding: 'utf8' });
}

module.exports = { initialize, append, read, clear, logFile };
