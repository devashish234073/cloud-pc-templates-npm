const path = require('path');
const express = require('express');
const http = require('http');
const routeState = require('./routes/routeState');
const llmLogger = require('./routes/logger');

llmLogger.initialize();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MCP_PORT = 3029;
const MCP_ONLY_MODE = PORT === MCP_PORT;

app.disable('x-powered-by');
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, mcp-session-id, last-event-id');
  res.setHeader('Access-Control-Expose-Headers', '*, mcp-session-id');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const PUBLIC_DIR = path.join(__dirname, 'public');

app.use(express.static(PUBLIC_DIR));

if (MCP_ONLY_MODE) {
  app.use('/mcp', require('./routes/mcp'));

  app.get(['/health', '/healthcheck', '/api/health'], (req, res) => {
    res.json({
      status: 'UP',
      service: 'express-backend',
      mode: 'mcp-only',
      mcp: true,
      port: PORT,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  app.post('/api/shutdown', (req, res) => {
    res.json({ ok: true, message: 'MCP agents server is shutting down.' });
    res.on('finish', () => setTimeout(() => shutdown('mcp-only'), 100));
  });

  app.get(['/ui', '/'], (req, res) => {
    res.sendFile('mcp-ui.html', { root: PUBLIC_DIR });
  });

  app.get('/files', (req, res) => {
    res.sendFile('file-explorer.html', { root: PUBLIC_DIR });
  });

  /* ── File Explorer REST helpers (back the /files UI) ── */
  app.get('/api/public-dir', (req, res) => {
    res.json({ publicDir: PUBLIC_DIR });
  });

  app.get('/api/browse', (req, res) => {
    const fsPath = require('path');
    const fsModule = require('fs');

    const baseDir = req.query.baseDir ? fsPath.resolve(req.query.baseDir) : process.cwd();
    const dirParam = req.query.dir;
    const targetDir = dirParam ? fsPath.resolve(dirParam) : baseDir;

    const resolvedBase = fsPath.resolve(baseDir);
    const resolvedTarget = fsPath.resolve(targetDir);
    if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + fsPath.sep)) {
      return res.status(403).json({ error: 'Directory is outside the base directory' });
    }
    if (!fsModule.existsSync(resolvedTarget) || !fsModule.statSync(resolvedTarget).isDirectory()) {
      return res.status(404).json({ error: 'Directory does not exist' });
    }

    const entries = fsModule.readdirSync(resolvedTarget, { withFileTypes: true })
      .map(entry => ({
        name: entry.name,
        type: entry.isDirectory() ? 'folder' : 'file',
        path: fsPath.join(resolvedTarget, entry.name)
      }))
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      });

    res.json({ baseDir: resolvedBase, currentDir: resolvedTarget, entries });
  });

  app.get('/api/read-file', (req, res) => {
    const fsPath = require('path');
    const fsModule = require('fs');

    const BLOCKED = new Set(['pdf','doc','docx','ppt','pptx','xls','xlsx','png','jpg','jpeg','gif','bmp','webp','mp3','mp4','wav','avi','mkv','mov','exe','dll','bin','iso','zip','rar','7z']);

    const filePath = req.query.path;
    if (!filePath) return res.status(400).json({ error: 'Provide ?path=/full/path/to/file' });

    const baseDir = req.query.baseDir ? fsPath.resolve(req.query.baseDir) : process.cwd();
    const resolvedBase = fsPath.resolve(baseDir);
    const resolvedPath = fsPath.resolve(filePath);

    if (resolvedPath !== resolvedBase && !resolvedPath.startsWith(resolvedBase + fsPath.sep)) {
      return res.status(403).json({ error: 'Path is outside the base directory' });
    }
    if (!fsModule.existsSync(resolvedPath)) return res.status(404).json({ error: 'File does not exist' });
    if (!fsModule.statSync(resolvedPath).isFile()) return res.status(400).json({ error: 'Not a valid file' });

    const ext = fsPath.extname(resolvedPath).toLowerCase().replace('.', '');
    if (BLOCKED.has(ext)) return res.status(400).json({ error: 'Binary file format not allowed' });

    try {
      const content = fsModule.readFileSync(resolvedPath, 'utf8');
      res.json({ path: resolvedPath, size: content.length, content });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });
} else {
  app.use(llmLogger.captureLlmTraffic);

  app.use('/deepseek', require('./routes/loginModes/deepseek'));
  app.use('/gemini', require('./routes/loginModes/gemini'));
  app.use('/huggingface', require('./routes/loginModes/huggingface'));
  app.use('/sarvam', require('./routes/loginModes/sarvam'));
  app.use('/ollama', require('./routes/loginModes/ollama'));
  app.use('/ollamaoffline', require('./routes/loginModes/ollamaoffline'));

  app.get(['/health', '/healthcheck', '/api/health'], (req, res) => {
    res.json({
      status: 'UP',
      service: 'express-backend',
      mode: 'dashboard',
      mcp: false,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/routes/status', (req, res) => {
    res.json({ routes: routeState.getAllStatus() });
  });

  app.get('/api/log', (req, res) => {
    res.type('text/plain').send(llmLogger.read());
  });

  app.post('/api/routes/:id/enable', (req, res) => {
    const id = req.params.id;
    if (!routeState.routes[id]) return res.status(404).json({ error: 'Unknown route' });
    try {
      const route = routeState.enable(id, req.body.apiKey);
      res.json({ ok: true, route: routeState.getStatus(id) });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post('/api/shutdown', (req, res) => {
    res.json({ ok: true, message: 'Express backend is shutting down.' });
    res.on('finish', () => setTimeout(() => shutdown('dashboard'), 100));
  });

  app.post('/api/routes/:id/disable', (req, res) => {
    const id = req.params.id;
    if (!routeState.routes[id]) return res.status(404).json({ error: 'Unknown route' });
    routeState.disable(id);
    res.json({ ok: true, route: routeState.getStatus(id) });
  });

  app.get('/', (req, res) => {
    res.sendFile('loginMode.html', { root: PUBLIC_DIR });
  });
}

app.use((error, req, res, next) => {
  console.error(error);
  res.status(error.status || 500).json({ error: 'Proxy request failed', details: error.message });
});

app.use((req, res) => res.status(404).json({ error: 'Not Found' }));

function inspectPort(timeoutMs = 500) {
  return new Promise((resolve) => {
    const request = http.request({
      hostname: 'localhost',
      port: PORT,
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
          resolve('healthy');
          return;
        }

        resolve('occupied');
      });
    });

    request.on('timeout', () => {
      request.destroy();
      resolve('occupied');
    });
    request.on('error', (error) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') {
        resolve('available');
        return;
      }
      resolve('occupied');
    });
    request.end();
  });
}

let server;

async function startServer() {
  const portState = await inspectPort();

  if (portState === 'healthy') {
    console.log('The Express backend is already running. Do not start another process. To stop the existing server, run npm stop.');
    process.exit(0);
  } else if (portState === 'occupied') {
    console.error(`Error: Port ${PORT} is already occupied by another application.`);
    console.error('  - Health check response did not match the expected Cloud PC Templates Express backend.');
    process.exitCode = 1;
  } else {
    server = app.listen(PORT, () => {
      if (MCP_ONLY_MODE) {
        console.log(`MCP server running at http://localhost:${PORT}/mcp`);
        console.log(`Access dashboard at http://localhost:${PORT}`);
        console.log('MCP-only mode: dashboard and login-mode endpoints are disabled.');
      } else {
        console.log(`Cloud PC Templates server running at http://localhost:${PORT}`);
        console.log('All routes start OFF. Use / or /api/routes/status to manage them.');
        console.log('MCP mode is disabled; launch on port 3029 with PORT=3029.');
      }
      console.log('Press Ctrl+C or run npm stop to stop the server.');
    });

    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        console.error(`Error: Port ${PORT} is already in use.`);
        console.error('  - Use npm stop to stop the existing Cloud PC Templates server.');
        process.exitCode = 1;
        return;
      }
      console.error(`Express backend failed to start: ${error.message}`);
      process.exitCode = 1;
    });
  }
}

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);

  if (!server) {
    process.exit(0);
    return;
  }

  server.close(() => {
    console.log('Server stopped.');
    process.exit(0);
  });

  setTimeout(() => process.exit(0), 5000).unref();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

startServer();
