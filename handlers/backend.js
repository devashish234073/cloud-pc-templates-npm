const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const SERVER_FILE = path.join(PACKAGE_ROOT, 'express-backend', 'server.js');

function checkBackendHealth(timeoutMs = 500) {
  return new Promise((resolve) => {
    const request = http.request({
      hostname: 'localhost',
      port: 3000,
      path: '/health',
      method: 'GET',
      timeout: timeoutMs
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          resolve(false);
          return;
        }
        try {
          const health = JSON.parse(body);
          resolve(health.status === 'UP' && health.service === 'express-backend');
        } catch {
          resolve(false);
        }
      });
    });
    request.on('timeout', () => { request.destroy(); resolve(false); });
    request.on('error', () => resolve(false));
    request.end();
  });
}

function waitForBackend(timeoutMs = 5000) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const poll = async () => {
      if (await checkBackendHealth()) {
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

async function startBackendServer() {
  if (await checkBackendHealth()) {
    console.log('✓ Express backend is already running');
    console.log('  - Health endpoint: http://localhost:3000/health');
    console.log('  - Dashboard: http://localhost:3000');
    return true;
  }

  const child = spawn(process.execPath, [SERVER_FILE], {
    cwd: PACKAGE_ROOT,
    detached: true,
    stdio: 'ignore'
  });

  child.unref();

  if (await waitForBackend()) {
    console.log('✓ Express backend started');
    console.log('  - Health endpoint: http://localhost:3000/health');
    console.log('  - Dashboard: http://localhost:3000');
    return true;
  }

  console.error('Error: Express backend failed to start');
  console.error(`  - Server file: ${SERVER_FILE}`);
  process.exitCode = 1;
  return false;
}

module.exports = {
  startBackendServer,
  checkBackendHealth,
  waitForBackend
};
