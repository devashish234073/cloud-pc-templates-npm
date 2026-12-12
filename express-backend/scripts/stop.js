const http = require('http');

const PORT = Number(process.env.PORT) || 3000;

function requestJson(method, path, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: 'localhost',
      port: PORT,
      path,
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
      reject(new Error('Shutdown request timed out'));
    });
    request.on('error', reject);
    request.end();
  });
}

async function waitForShutdown(timeoutMs = 3000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    try {
      await requestJson('GET', '/health', 300);
    } catch {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  return false;
}

async function stopServer() {
  try {
    const health = await requestJson('GET', '/health');
    if (health.status !== 'UP' || health.service !== 'express-backend') {
      throw new Error('Port is occupied by another application');
    }
  } catch (error) {
    if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') {
      console.log('The proxy server is not running.');
      return;
    }
    console.error(`Could not stop the proxy server: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  try {
    await requestJson('POST', '/api/shutdown');
    if (await waitForShutdown()) {
      console.log('The proxy server stopped.');
    } else {
      console.error('Shutdown request succeeded, but the proxy server is still reachable.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Could not stop the proxy server: ${error.message}`);
    process.exitCode = 1;
  }
}

stopServer();
