const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// --- stub fetchFromGithub before requiring agents ---
const github = require('../handlers/github');
let registryFile;

function setRegistry(data) {
  fs.writeFileSync(registryFile, JSON.stringify(data));
}

// capture console output
function capture(fn) {
  const lines = [];
  const orig = { log: console.log, error: console.error };
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));
  return fn().finally(() => {
    console.log = orig.log;
    console.error = orig.error;
  }).then(() => lines);
}

test.before(() => {
  registryFile = path.join(os.tmpdir(), `agents-registry-${process.pid}.json`);
  setRegistry([]);
  github.fetchFromGithub = async (key) => {
    if (key === 'agents:registry') return registryFile;
    throw new Error(`Unexpected key: ${key}`);
  };
});

test.after(() => {
  try { fs.unlinkSync(registryFile); } catch {}
});

// Re-require after stub is in place
const { listAgents, getAgentDetails } = require('../handlers/agents');

// ── listAgents ────────────────────────────────────────────────────────────────

test('listAgents prints each agent id, name, and port', async () => {
  setRegistry([
    { id: 'agent-1', name: 'Agent One', port: 3010 },
    { id: 'agent-2', name: 'Agent Two', port: 3011 },
  ]);

  const lines = await capture(() => listAgents());

  assert.ok(lines.some(l => l.includes('agent-1')));
  assert.ok(lines.some(l => l.includes('Agent One')));
  assert.ok(lines.some(l => l.includes('3010')));
  assert.ok(lines.some(l => l.includes('agent-2')));
});

test('listAgents prints message when registry is empty', async () => {
  setRegistry([]);
  const lines = await capture(() => listAgents());
  assert.ok(lines.some(l => l.toLowerCase().includes('no agents')));
});

// ── getAgentDetails ───────────────────────────────────────────────────────────

test('getAgentDetails prints all fields for a known agent', async () => {
  setRegistry([
    { id: 'agent-1', name: 'Agent One', port: 3010, description: 'Does stuff' },
  ]);

  const lines = await capture(() => getAgentDetails('agent-1'));

  assert.ok(lines.some(l => l.includes('Agent One')));
  assert.ok(lines.some(l => l.includes('3010')));
  assert.ok(lines.some(l => l.includes('Does stuff')));
});

test('getAgentDetails is case-insensitive on agent id', async () => {
  setRegistry([{ id: 'Agent-X', name: 'Agent X', port: 3020 }]);

  const lines = await capture(() => getAgentDetails('agent-x'));
  assert.ok(lines.some(l => l.includes('Agent X')));
});

test('getAgentDetails prints error and lists agents when id not found', async () => {
  setRegistry([{ id: 'agent-1', name: 'Agent One', port: 3010 }]);

  let exited = false;
  const origExit = process.exit;
  process.exit = () => { exited = true; throw new Error('process.exit'); };

  const lines = [];
  const orig = { log: console.log, error: console.error };
  console.log = (...a) => lines.push(a.join(' '));
  console.error = (...a) => lines.push(a.join(' '));

  try {
    await getAgentDetails('nonexistent');
  } catch {}

  console.log = orig.log;
  console.error = orig.error;
  process.exit = origExit;

  assert.ok(exited);
  assert.ok(lines.some(l => l.includes('nonexistent')));
  assert.ok(lines.some(l => l.includes('agent-1')));
});
