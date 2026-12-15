const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const SERVER_FILE = path.join(PACKAGE_ROOT, 'express-backend', 'server.js');
const MCP_PORT = 3029;

function inspectMCPHealth(timeoutMs = 500, port = MCP_PORT) {
  return new Promise((resolve) => {
    const request = http.request({
      hostname: 'localhost',
      port,
      path: '/health',
      method: 'GET',
      timeout: timeoutMs
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        let health = null;
        try { health = body ? JSON.parse(body) : null; } catch {}

        if (
          response.statusCode === 200 &&
          health?.status === 'UP' &&
          health?.service === 'express-backend'
        ) {
          resolve({ state: 'healthy', statusCode: response.statusCode, body: health });
          return;
        }

        resolve({
          state: 'occupied',
          statusCode: response.statusCode,
          body
        });
      });
    });

    request.on('timeout', () => {
      request.destroy();
      resolve({ state: 'occupied', statusCode: null, body: '' });
    });
    request.on('error', (error) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') {
        resolve({ state: 'unavailable', statusCode: null, body: '' });
        return;
      }
      resolve({ state: 'occupied', statusCode: null, body: '' });
    });
    request.end();
  });
}

function checkMCPHealth(timeoutMs = 500, port = MCP_PORT) {
  return inspectMCPHealth(timeoutMs, port).then(result => result.state === 'healthy');
}

function waitForMCP(timeoutMs = 5000, port = MCP_PORT) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const poll = async () => {
      const result = await inspectMCPHealth(500, port);
      if (result.state === 'healthy') {
        resolve(true);
        return;
      }
      if (result.state === 'occupied') {
        resolve(false);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(poll, 100);
    };
    poll();
  });
}

function requestMCP(method, reqPath, timeoutMs = 1000, port = MCP_PORT) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: 'localhost',
      port,
      path: reqPath,
      method,
      timeout: timeoutMs
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        let parsed = body;
        try { parsed = body ? JSON.parse(body) : {}; } catch {}

        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(parsed?.error || `Request failed with status ${response.statusCode}`));
          return;
        }
        resolve(parsed);
      });
    });

    request.on('timeout', () => {
      request.destroy();
      reject(new Error('Request timed out'));
    });
    request.on('error', reject);
    request.end();
  });
}

function waitForMCPShutdown(timeoutMs = 3000, port = MCP_PORT) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const poll = async () => {
      const result = await inspectMCPHealth(300, port);
      if (result.state === 'unavailable') {
        resolve(true);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(poll, 100);
    };
    poll();
  });
}

async function stopMCPAgents() {
  const health = await inspectMCPHealth(500, MCP_PORT);

  if (health.state === 'unavailable') {
    console.log('MCP agents server is not running.');
    return;
  }

  if (health.state === 'occupied') {
    console.error('Error: Port 3029 is occupied by another application, not the MCP agents server.');
    console.error('  - Stop the other application manually.');
    process.exitCode = 1;
    return;
  }

  try {
    await requestMCP('POST', '/api/shutdown');
  } catch (error) {
    console.error(`Could not stop the MCP agents server: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  if (await waitForMCPShutdown(3000, MCP_PORT)) {
    console.log('✓ MCP agents server stopped.');
  } else {
    console.error('Shutdown request succeeded, but the MCP agents server is still reachable.');
    process.exitCode = 1;
  }
}

async function startMCPAgents() {
  const initialHealth = await inspectMCPHealth(500, MCP_PORT);

  if (initialHealth.state === 'healthy') {
    console.log('✓ MCP agents server is already running');
    console.log('  - Health endpoint: http://localhost:3029/health');
    console.log('  - MCP endpoint: http://localhost:3029/mcp');
    return true;
  }

  if (initialHealth.state === 'occupied') {
    console.error('Error: Port 3029 is already occupied by another application.');
    console.error('  - Health check response did not match the expected Cloud PC Templates MCP server.');
    console.error('  - Stop the other application or use a different port before running this command.');
    process.exitCode = 1;
    return false;
  }

  const child = spawn(process.execPath, [SERVER_FILE], {
    cwd: PACKAGE_ROOT,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, PORT: String(MCP_PORT) }
  });

  child.unref();

  if (await waitForMCP(5000, MCP_PORT)) {
    console.log('✓ MCP agents server started');
    console.log('  - Health endpoint: http://localhost:3029/health');
    console.log('  - MCP endpoint: http://localhost:3029/mcp');
    return true;
  }

  const finalHealth = await inspectMCPHealth(500, MCP_PORT);
  if (finalHealth.state === 'occupied') {
    console.error('Error: Port 3029 is already occupied by another application.');
    console.error('  - Health check response did not match the expected Cloud PC Templates MCP server.');
    process.exitCode = 1;
  } else {
    console.error('Error: MCP agents server failed to start');
    console.error(`  - Server file: ${SERVER_FILE}`);
    process.exitCode = 1;
  }
  return false;
}

module.exports = {
  startMCPAgents,
  stopMCPAgents,
  checkMCPHealth,
  inspectMCPHealth,
  waitForMCP
};
