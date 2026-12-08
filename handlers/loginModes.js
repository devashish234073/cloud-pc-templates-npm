const http = require('http');

const UNIFIED_BACKEND = {
  port: 3000,
  healthPath: '/health'
};

const UNIFIED_ROUTE_IDS = {
  huggingface: 'huggingface',
  gemini: 'gemini',
  ollamacloud: 'ollama',
  ollamalocal: 'ollamaoffline',
  deepseek: 'deepseek',
  sarvam: 'sarvam'
};

const LOGIN_MODES = [
  {
    mode: 'huggingface',
    port: 3003,
    healthPath: '/health',
    modelsPath: '/v1/models',
    chatPath: '/v1/chat/completions',
    description: 'Hugging Face proxy',
    loginDescription: 'Connect to Hugging Face'
  },
  {
    mode: 'ollamacloud',
    port: 3004,
    healthPath: '/health',
    modelsPath: '/v1/models',
    chatPath: '/v1/chat/completions',
    description: 'Ollama Cloud proxy',
    loginDescription: 'Connect to Ollama Cloud'
  },
  {
    mode: 'ollamalocal',
    port: 3005,
    healthPath: '/health',
    modelsPath: '/v1/models',
    chatPath: '/v1/chat/completions',
    description: 'Ollama Local proxy',
    loginDescription: 'Connect to Ollama Local'
  },
  {
    mode: 'deepseek',
    port: 3006,
    healthPath: '/health',
    modelsPath: '/v1/models',
    chatPath: '/v1/chat/completions',
    description: 'DeepSeek proxy',
    loginDescription: 'Connect to DeepSeek'
  },
  {
    mode: 'sarvam',
    port: 3007,
    healthPath: '/health',
    modelsPath: '/v1/models',
    chatPath: '/v1/chat/completions',
    description: 'Sarvam proxy',
    loginDescription: 'Connect to Sarvam'
  },
  {
    mode: 'gemini',
    port: 3008,
    healthPath: '/health',
    modelsPath: '/v1/models',
    chatPath: '/v1/chat/completions',
    description: 'Google Gemini proxy',
    loginDescription: 'Connect to Google Gemini'
  }
];

function getLoginModes() {
  return LOGIN_MODES.slice();
}

function getLoginMode(mode) {
  return LOGIN_MODES.find((loginMode) => loginMode.mode === mode);
}

function getEndpoint(loginMode, pathKey) {
  return `http://localhost:${loginMode.port}${loginMode[pathKey]}`;
}

function requestJson({ port, path, method = 'GET', body }, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const request = http.request({
      hostname: 'localhost',
      port,
      path,
      method,
      headers: payload ? {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      } : undefined,
      timeout: timeoutMs
    }, (res) => {
      let responseBody = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { responseBody += chunk; });
      res.on('end', () => {
        let parsed = responseBody;
        try { parsed = responseBody ? JSON.parse(responseBody) : {}; } catch {}
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(parsed?.error || `Request failed with status ${res.statusCode}`));
          return;
        }
        resolve(parsed);
      });
    });
    request.on('timeout', () => { request.destroy(); reject(new Error('Request timed out')); });
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

async function checkUnifiedBackendHealth() {
  try {
    const health = await requestJson({
      port: UNIFIED_BACKEND.port,
      path: UNIFIED_BACKEND.healthPath
    });
    return health.status === 'UP' && health.service === 'express-backend';
  } catch {
    return false;
  }
}

async function getUnifiedRouteStatus(routeId) {
  const status = await requestJson({ port: UNIFIED_BACKEND.port, path: '/api/routes/status' });
  return status.routes?.[routeId] || null;
}

function promptForApiKey(label) {
  return new Promise((resolve) => {
    process.stdout.write(`Enter ${label} API Key: `);
    const stdin = process.stdin;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    let apiKey = '';

    const finish = () => {
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      stdin.removeAllListeners('data');
      console.log('');
      resolve(apiKey);
    };

    stdin.on('data', (buffer) => {
      const chunk = buffer.toString();
      for (const char of chunk) {
        if (char === '\n' || char === '\r' || char === '\u0004') {
          finish();
          return;
        }
        if (char === '\u0003') {
          if (stdin.isTTY) stdin.setRawMode(false);
          process.exit();
        }
        if (char === '\x7f' || char === '\b') {
          if (apiKey.length > 0) {
            apiKey = apiKey.slice(0, -1);
            process.stdout.write('\x1b[D\x1b[K');
          }
        } else if (char >= ' ' && char <= '~') {
          apiKey += char;
          process.stdout.write('*');
        }
      }
    });
  });
}

async function enableUnifiedRoute(mode) {
  const routeId = UNIFIED_ROUTE_IDS[mode];
  if (!routeId) throw new Error(`Unknown unified route: ${mode}`);

  const route = await getUnifiedRouteStatus(routeId);
  if (!route) throw new Error(`Unified route not found: ${routeId}`);

  if (route.enabled && route.apiKeyConfigured) {
    return { routeId, alreadyEnabled: true, route };
  }

  let apiKey;
  if (route.requiresApiKey && !route.apiKeyConfigured) {
    const labels = {
      huggingface: 'Hugging Face',
      ollamacloud: 'Ollama Cloud',
      deepseek: 'DeepSeek',
      sarvam: 'Sarvam',
      gemini: 'Google Gemini'
    };
    apiKey = await promptForApiKey(labels[mode] || mode);
    if (!apiKey.trim()) throw new Error(`API key is required for ${route.name}`);
  }

  const result = await requestJson({
    port: UNIFIED_BACKEND.port,
    path: `/api/routes/${routeId}/enable`,
    method: 'POST',
    body: apiKey ? { apiKey } : {}
  });

  return { routeId, alreadyEnabled: false, route: result.route };
}

async function resolveLoginMode(mode) {
  const loginMode = getLoginMode(mode);
  if (!loginMode) return null;

  if (await checkUnifiedBackendHealth()) {
    const routeId = UNIFIED_ROUTE_IDS[mode];
    return {
      ...loginMode,
      port: UNIFIED_BACKEND.port,
      healthPath: `${routeId === 'ollamaoffline' ? '/ollamaoffline' : `/${routeId}`}/health`,
      modelsPath: `/${routeId}/v1/models`,
      chatPath: `/${routeId}/v1/chat/completions`,
      unified: true,
      routeId
    };
  }

  return loginMode;
}

module.exports = {
  getEndpoint,
  getLoginMode,
  getLoginModes,
  checkUnifiedBackendHealth,
  enableUnifiedRoute,
  resolveLoginMode,
  requestJson
};
