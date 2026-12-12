const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const SERVER_FILE = path.join(PACKAGE_ROOT, 'express-backend', 'server.js');
const BACKEND_PORT = 3000;

function inspectBackendHealth(timeoutMs = 500, port = BACKEND_PORT) {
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

function checkBackendHealth(timeoutMs = 500, port = BACKEND_PORT) {
  return inspectBackendHealth(timeoutMs, port).then(result => result.state === 'healthy');
}

function waitForBackend(timeoutMs = 5000, port = BACKEND_PORT) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const poll = async () => {
      const result = await inspectBackendHealth(500, port);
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

async function startBackendServer() {
  const initialHealth = await inspectBackendHealth(500, BACKEND_PORT);

  if (initialHealth.state === 'healthy') {
    console.log('✓ Express backend is already running');
    console.log('  - Health endpoint: http://localhost:3000/health');
    console.log('  - Dashboard: http://localhost:3000');
    return true;
  }

  if (initialHealth.state === 'occupied') {
    console.error('Error: Port 3000 is already occupied by another application.');
    console.error('  - Health check response did not match the expected Cloud PC Templates Express backend.');
    console.error('  - Stop the other application or use a different port before running this command.');
    process.exitCode = 1;
    return false;
  }

  const child = spawn(process.execPath, [SERVER_FILE], {
    cwd: PACKAGE_ROOT,
    detached: true,
    stdio: 'ignore'
  });

  child.unref();

  if (await waitForBackend(5000, BACKEND_PORT)) {
    console.log('✓ Express backend started');
    console.log('  - Health endpoint: http://localhost:3000/health');
    console.log('  - Dashboard: http://localhost:3000');
    return true;
  }

  const finalHealth = await inspectBackendHealth(500, BACKEND_PORT);
  if (finalHealth.state === 'occupied') {
    console.error('Error: Port 3000 is already occupied by another application.');
    console.error('  - Health check response did not match the expected Cloud PC Templates Express backend.');
    process.exitCode = 1;
  } else {
    console.error('Error: Express backend failed to start');
    console.error(`  - Server file: ${SERVER_FILE}`);
    process.exitCode = 1;
  }
  return false;
}

module.exports = {
  startBackendServer,
  checkBackendHealth,
  inspectBackendHealth,
  waitForBackend
};
