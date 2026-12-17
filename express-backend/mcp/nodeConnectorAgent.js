'use strict';

const fs = require('fs');
const path = require('path');
const { exec, spawn } = require('child_process');
const registry = require('./agentRegistry');

/* ── BASE DIR ── */
const nodeProjectsDir = path.join(__dirname, '..', 'public', 'nodeProjects');
if (!fs.existsSync(nodeProjectsDir)) {
  try { fs.mkdirSync(nodeProjectsDir, { recursive: true }); } catch (e) { console.error('Failed to create nodeProjects dir:', e.message); }
}
const BASE_DIR = nodeProjectsDir;

/* ── PROJECT REGISTRY ── */
const projects = new Map();
const PROJECTS_FILE = path.join(BASE_DIR, 'metadata.json');

function saveProjects() {
  try {
    const obj = {};
    for (const [name, info] of projects) {
      const { _process, ...rest } = info;
      obj[name] = rest;
    }
    fs.writeFileSync(PROJECTS_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) { console.error('Failed to save projects registry:', e.message); }
}

function loadProjects() {
  try {
    if (!fs.existsSync(PROJECTS_FILE)) return;
    const obj = JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf8'));
    for (const [name, info] of Object.entries(obj)) projects.set(name, info);
  } catch (e) { console.error('Failed to load projects registry:', e.message); }
}

function parsePackageJson(pkgPath) {
  try { return JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch { return null; }
}

function scanExistingProjects() {
  let folders;
  try { folders = fs.readdirSync(BASE_DIR); } catch { return; }
  for (const folder of folders) {
    const fullPath = path.join(BASE_DIR, folder);
    const pkgPath = path.join(fullPath, 'package.json');
    try {
      if (fs.statSync(fullPath).isDirectory() && fs.existsSync(pkgPath)) {
        const existing = projects.get(folder) || {};
        projects.set(folder, {
          name: folder,
          path: fullPath,
          type: existing.type || 'unknown',
          createdAt: existing.createdAt || fs.statSync(fullPath).birthtime.toISOString(),
          ...existing
        });
      }
    } catch { /* skip */ }
  }
  for (const [name, info] of projects) {
    if (!fs.existsSync(path.join(info.path, 'package.json'))) projects.delete(name);
  }
  saveProjects();
}

loadProjects();
scanExistingProjects();

/* ── RUNNING PROCESSES ── */
const runningProcesses = new Map();

/* ── NODE VERSION CHECK (30-min cache) ── */
const CACHE_TTL_MS = 30 * 60 * 1000;
let nodeCache = null;

function checkNode() {
  if (nodeCache && (Date.now() - nodeCache.cachedAt) < CACHE_TTL_MS) {
    return Promise.resolve(nodeCache.status);
  }
  return new Promise(resolve => {
    exec('node --version', (err, stdout) => {
      if (err) return resolve({ ok: false, error: 'Node.js is not installed.' });
      const version = stdout.trim().replace(/^v/, '');
      const major = parseInt(version.split('.')[0], 10);
      const status = { ok: true, version, major };
      nodeCache = { status, cachedAt: Date.now() };
      resolve(status);
    });
  });
}

/* ── HELPERS ── */
const EXCLUDED_FOLDERS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.nyc_output']);
function shouldExclude(name) { return name.startsWith('.') || EXCLUDED_FOLDERS.has(name); }

const BINARY_EXTENSIONS = new Set([
  'png','jpg','jpeg','gif','bmp','webp','ico','svg','mp3','mp4','wav','ogg','avi','mov','mkv',
  'exe','dll','so','dylib','zip','rar','7z','tar','gz','bz2','pdf','doc','docx','xls','xlsx',
  'ppt','pptx','wasm','bin','dat','class','jar','pyc'
]);
function isBinary(filePath) {
  return BINARY_EXTENSIONS.has(path.extname(filePath).replace('.', '').toLowerCase());
}

function writeTextFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

function walkDir(dir, callback) {
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return; }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        if (!shouldExclude(entry)) walkDir(fullPath, callback);
      } else {
        callback(fullPath);
      }
    } catch { /* skip */ }
  }
}

function execPromise(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    exec(cmd, { maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(stderr ? stderr.trim() : err.message);
        e.stdout = stdout; e.stderr = stderr; e.code = err.code;
        return reject(e);
      }
      resolve(stdout.trim());
    });
  });
}

function requireProject(projectName) {
  if (!projectName) throw new Error('Provide projectName');
  const project = projects.get(projectName);
  if (!project) throw new Error(`Project '${projectName}' not found`);
  return project;
}

/* ── SCAFFOLDING ── */
function scaffoldApiProject(projectPath, projectName) {
  const files = [];
  files.push(writeTextFile(path.join(projectPath, 'package.json'), JSON.stringify({
    name: projectName, version: '1.0.0', description: `${projectName} — Express API`,
    main: 'app.js',
    scripts: { start: 'node app.js', dev: 'npx nodemon app.js' },
    keywords: [], license: 'ISC',
    dependencies: { express: '^4.21.0', dotenv: '^16.4.5' },
    devDependencies: { nodemon: '^3.1.0' }
  }, null, 2) + '\n'));
  files.push(writeTextFile(path.join(projectPath, '.env'), `PORT=3000\nNODE_ENV=development\n`));
  files.push(writeTextFile(path.join(projectPath, '.gitignore'), `node_modules/\n.env\ndist/\nbuild/\ncoverage/\n*.log\n.DS_Store\n`));
  files.push(writeTextFile(path.join(projectPath, 'app.js'),
`require('dotenv').config();
const express = require('express');
const healthRouter = require('./routes/health');
const errorHandler = require('./middleware/errorHandler');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/api', healthRouter);
app.use(errorHandler);

app.listen(PORT, () => {
    console.log(\`Server running on http://localhost:\${PORT}\`);
});

module.exports = app;
`));
  files.push(writeTextFile(path.join(projectPath, 'routes', 'health.js'),
`const express = require('express');
const router = express.Router();

router.get('/health', (req, res) => {
    res.json({ status: 'UP', timestamp: new Date().toISOString() });
});

module.exports = router;
`));
  files.push(writeTextFile(path.join(projectPath, 'middleware', 'errorHandler.js'),
`function errorHandler(err, req, res, next) {
    console.error(err.stack);
    res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
}

module.exports = errorHandler;
`));
  files.push(writeTextFile(path.join(projectPath, 'README.md'),
`# ${projectName}

Generated Express API application.

## Setup

\`\`\`bash
npm install
\`\`\`

## Run

\`\`\`bash
npm run dev
npm start
\`\`\`

Health endpoint: \`GET /api/health\`
`));
  return files;
}

function scaffoldStandaloneProject(projectPath, projectName) {
  const files = [];
  files.push(writeTextFile(path.join(projectPath, 'package.json'), JSON.stringify({
    name: projectName, version: '1.0.0', description: `${projectName} — Node.js application`,
    main: 'index.js',
    scripts: { start: 'node index.js', dev: 'npx nodemon index.js' },
    keywords: [], license: 'ISC',
    dependencies: {}, devDependencies: {}
  }, null, 2) + '\n'));
  files.push(writeTextFile(path.join(projectPath, '.gitignore'), `node_modules/\ndist/\nbuild/\ncoverage/\n*.log\n.DS_Store\n`));
  files.push(writeTextFile(path.join(projectPath, 'index.js'),
`'use strict';

function main() {
    console.log('${projectName} started');
}

main();
`));
  files.push(writeTextFile(path.join(projectPath, 'README.md'),
`# ${projectName}

Generated Node.js application.

## Run

\`\`\`bash
node index.js
\`\`\`
`));
  return files;
}

/* ── API HIT COUNTS ── */
const apiHitCounts = {
  node_health: 0, node_insights: 0, node_projects: 0, node_create: 0, node_rescan: 0,
  node_project_details: 0, node_dependency_add: 0, node_dependency_remove: 0,
  node_dependencies: 0, node_file_create: 0, node_file_read: 0, node_file_update: 0,
  node_file_patch: 0, node_files: 0, node_package_json: 0, node_script: 0,
  node_run: 0, node_stop: 0, node_run_status: 0, node_exec: 0,
  node_env_read: 0, node_env_write: 0, node_npm_install: 0
};

/* ── HANDLERS ── */

async function nodeHealth() {
  apiHitCounts.node_health++;
  const nodeInfo = await checkNode();
  return { status: 'UP', version: '1.0', type: 'node-connector-agent', baseDir: BASE_DIR, projectCount: projects.size, projects: [...projects.keys()], requirements: nodeInfo };
}

function nodeInsights() {
  return { apiHitCounts };
}

function nodeProjects() {
  apiHitCounts.node_projects++;
  const list = [];
  for (const [name, info] of projects) {
    list.push({ name, type: info.type, path: info.path, createdAt: info.createdAt, running: runningProcesses.has(name) });
  }
  return { count: list.length, projects: list };
}

async function nodeCreate(args = {}) {
  apiHitCounts.node_create++;
  const nodeInfo = await checkNode();
  if (!nodeInfo.ok) throw new Error(nodeInfo.error);

  const { name, type = 'api' } = args;
  if (!name) throw new Error('Provide name');
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error('name may only contain letters, numbers, underscore, and hyphen');
  if (type !== 'api' && type !== 'standalone') throw new Error('type must be "api" or "standalone"');
  if (projects.has(name)) throw new Error(`Project '${name}' already exists at ${projects.get(name).path}`);

  const projectPath = path.join(BASE_DIR, name);
  if (fs.existsSync(projectPath)) throw new Error(`Directory '${name}' already exists on disk`);

  fs.mkdirSync(projectPath, { recursive: true });
  const files = type === 'api' ? scaffoldApiProject(projectPath, name) : scaffoldStandaloneProject(projectPath, name);

  projects.set(name, { name, path: projectPath, type, createdAt: new Date().toISOString() });
  saveProjects();

  return {
    message: `Project '${name}' created (type: ${type})`,
    project: projects.get(name),
    files,
    nextStep: `Run node_npm_install with projectName: "${name}" to install dependencies`
  };
}

function nodeRescan() {
  apiHitCounts.node_rescan++;
  projects.clear();
  scanExistingProjects();
  return { message: 'Rescanned for Node.js projects', projectCount: projects.size, projects: [...projects.keys()] };
}

function nodeProjectDetails(args = {}) {
  apiHitCounts.node_project_details++;
  const project = requireProject(args.projectName);
  const pkgPath = path.join(project.path, 'package.json');
  const pkg = fs.existsSync(pkgPath) ? parsePackageJson(pkgPath) : null;
  const hasNodeModules = fs.existsSync(path.join(project.path, 'node_modules'));
  const running = runningProcesses.has(args.projectName);
  return {
    projectName: args.projectName,
    projectInfo: { name: project.name, path: project.path, type: project.type, createdAt: project.createdAt },
    packageJson: pkg ? { name: pkg.name, version: pkg.version, main: pkg.main, scripts: pkg.scripts, dependencyCount: Object.keys(pkg.dependencies || {}).length, devDependencyCount: Object.keys(pkg.devDependencies || {}).length } : null,
    nodeModulesInstalled: hasNodeModules,
    running,
    runInfo: running ? { startedAt: runningProcesses.get(args.projectName).startedAt } : null
  };
}

async function nodeDependencyAdd(args = {}) {
  apiHitCounts.node_dependency_add++;
  const project = requireProject(args.projectName);
  const pkgList = args.packages || (args.package ? [args.package] : []);
  if (!pkgList.length) throw new Error('Provide package or packages array');
  const devFlag = args.dev ? ' --save-dev' : ' --save';
  const output = await execPromise(`npm install ${pkgList.join(' ')}${devFlag}`, { cwd: project.path, timeout: 120000 });
  const pkg = parsePackageJson(path.join(project.path, 'package.json'));
  return { message: `Installed: ${pkgList.join(', ')}`, projectName: args.projectName, dev: !!args.dev, dependencies: pkg?.dependencies, devDependencies: pkg?.devDependencies, npmOutput: output.slice(-500) };
}

async function nodeDependencyRemove(args = {}) {
  apiHitCounts.node_dependency_remove++;
  const project = requireProject(args.projectName);
  const pkgList = args.packages || (args.package ? [args.package] : []);
  if (!pkgList.length) throw new Error('Provide package or packages array');
  const output = await execPromise(`npm uninstall ${pkgList.join(' ')}`, { cwd: project.path, timeout: 120000 });
  const pkg = parsePackageJson(path.join(project.path, 'package.json'));
  return { message: `Removed: ${pkgList.join(', ')}`, projectName: args.projectName, dependencies: pkg?.dependencies, devDependencies: pkg?.devDependencies, npmOutput: output.slice(-500) };
}

function nodeDependencies(args = {}) {
  apiHitCounts.node_dependencies++;
  const project = requireProject(args.projectName);
  const pkg = parsePackageJson(path.join(project.path, 'package.json'));
  if (!pkg) throw new Error('package.json not found');
  return { projectName: args.projectName, dependencies: pkg.dependencies || {}, devDependencies: pkg.devDependencies || {}, totalCount: Object.keys(pkg.dependencies || {}).length + Object.keys(pkg.devDependencies || {}).length };
}

function nodeFileCreate(args = {}) {
  apiHitCounts.node_file_create++;
  const project = requireProject(args.projectName);
  if (!args.filePath) throw new Error('Provide filePath (relative path within the project)');
  if (args.content === undefined || args.content === null) throw new Error('Provide content');
  const absPath = path.join(project.path, args.filePath);
  if (!path.resolve(absPath).startsWith(path.resolve(project.path))) throw new Error('filePath must be within the project directory');
  const exists = fs.existsSync(absPath);
  writeTextFile(absPath, args.content);
  return { message: exists ? 'File overwritten' : 'File created', projectName: args.projectName, filePath: args.filePath, absolutePath: path.resolve(absPath), overwritten: exists, size: Buffer.byteLength(args.content, 'utf8') };
}

function nodeFileRead(args = {}) {
  apiHitCounts.node_file_read++;
  const project = requireProject(args.projectName);
  if (!args.filePath) throw new Error('Provide filePath');
  const absPath = path.join(project.path, args.filePath);
  if (!path.resolve(absPath).startsWith(path.resolve(project.path))) throw new Error('filePath must be within the project directory');
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) throw new Error(`File not found: ${args.filePath}`);
  if (isBinary(absPath)) throw new Error('File is binary');
  const content = fs.readFileSync(absPath, 'utf8');
  const stat = fs.statSync(absPath);
  return { projectName: args.projectName, filePath: args.filePath, absolutePath: path.resolve(absPath), content, size: stat.size, lastModified: stat.mtime.toISOString() };
}

function nodeFileUpdate(args = {}) {
  apiHitCounts.node_file_update++;
  const project = requireProject(args.projectName);
  if (!args.filePath) throw new Error('Provide filePath');
  if (args.content === undefined || args.content === null) throw new Error('Provide content');
  const absPath = path.join(project.path, args.filePath);
  if (!path.resolve(absPath).startsWith(path.resolve(project.path))) throw new Error('filePath must be within the project directory');
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${args.filePath}. Use node_file_create to create it.`);
  fs.writeFileSync(absPath, args.content, 'utf8');
  return { message: 'File updated', projectName: args.projectName, filePath: args.filePath, absolutePath: path.resolve(absPath), size: Buffer.byteLength(args.content, 'utf8') };
}

function nodeFilePatch(args = {}) {
  apiHitCounts.node_file_patch++;
  const project = requireProject(args.projectName);
  if (!args.filePath) throw new Error('Provide filePath');
  const absPath = path.join(project.path, args.filePath);
  if (!path.resolve(absPath).startsWith(path.resolve(project.path))) throw new Error('filePath must be within the project directory');
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${args.filePath}`);

  let content = fs.readFileSync(absPath, 'utf8');
  let replacementsList = [];
  if (args.targetContent !== undefined && args.replacementContent !== undefined) {
    replacementsList.push({ targetContent: args.targetContent, replacementContent: args.replacementContent });
  } else if (Array.isArray(args.replacements)) {
    replacementsList = args.replacements;
  }
  if (!replacementsList.length) throw new Error('Provide { targetContent, replacementContent } or { replacements: [...] }');

  for (let i = 0; i < replacementsList.length; i++) {
    const { targetContent, replacementContent } = replacementsList[i];
    if (targetContent === undefined || replacementContent === undefined) throw new Error(`Replacement at index ${i} is missing targetContent or replacementContent`);
    const occurrences = content.split(targetContent).length - 1;
    if (occurrences === 0) throw new Error(`Target content not found: "${String(targetContent).substring(0, 100)}"`);
    if (occurrences > 1) throw new Error(`Target content not unique (${occurrences} occurrences): "${String(targetContent).substring(0, 100)}"`);
    content = content.replace(targetContent, replacementContent);
  }

  fs.writeFileSync(absPath, content, 'utf8');
  return { message: 'File patched', projectName: args.projectName, filePath: args.filePath, absolutePath: path.resolve(absPath), replacementsApplied: replacementsList.length };
}

function nodeFiles(args = {}) {
  apiHitCounts.node_files++;
  const project = requireProject(args.projectName);
  const files = [];
  walkDir(project.path, filePath => {
    const stat = fs.statSync(filePath);
    files.push({ relativePath: path.relative(project.path, filePath), absolutePath: path.resolve(filePath), size: stat.size, extension: path.extname(filePath).replace('.', '') || null });
  });
  return { projectName: args.projectName, totalCount: files.length, files };
}

function nodePackageJson(args = {}) {
  apiHitCounts.node_package_json++;
  const project = requireProject(args.projectName);
  const pkgPath = path.join(project.path, 'package.json');
  if (!fs.existsSync(pkgPath)) throw new Error('package.json not found');
  const pkg = parsePackageJson(pkgPath);
  return { projectName: args.projectName, packageJson: pkg, ...(args.raw ? { rawJson: fs.readFileSync(pkgPath, 'utf8') } : {}) };
}

function nodeScript(args = {}) {
  apiHitCounts.node_script++;
  const project = requireProject(args.projectName);
  if (!args.scripts || typeof args.scripts !== 'object') throw new Error('Provide scripts object e.g. { "dev": "nodemon app.js" }');
  const pkgPath = path.join(project.path, 'package.json');
  if (!fs.existsSync(pkgPath)) throw new Error('package.json not found');
  const pkg = parsePackageJson(pkgPath);
  pkg.scripts = { ...(pkg.scripts || {}), ...args.scripts };
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  return { message: 'Scripts updated', projectName: args.projectName, scripts: pkg.scripts };
}

function nodeRun(args = {}) {
  apiHitCounts.node_run++;
  const project = requireProject(args.projectName);
  const script = args.script || 'start';
  if (runningProcesses.has(args.projectName)) {
    throw new Error(`Project '${args.projectName}' is already running (started at ${runningProcesses.get(args.projectName).startedAt})`);
  }
  if (!fs.existsSync(path.join(project.path, 'node_modules'))) {
    throw new Error(`node_modules not found. Run node_npm_install for project '${args.projectName}' first.`);
  }

  const child = spawn('npm', ['run', script], {
    cwd: project.path,
    env: { ...process.env, FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false
  });

  const entry = { process: child, pid: child.pid, script, startedAt: new Date().toISOString(), stdout: '', stderr: '' };

  child.stdout.on('data', data => { entry.stdout += data.toString(); if (entry.stdout.length > 5000) entry.stdout = entry.stdout.slice(-5000); });
  child.stderr.on('data', data => { entry.stderr += data.toString(); if (entry.stderr.length > 5000) entry.stderr = entry.stderr.slice(-5000); });
  child.on('close', code => { entry.exitCode = code; entry.exitedAt = new Date().toISOString(); runningProcesses.delete(args.projectName); });
  child.on('error', err => { entry.stderr += `\nProcess error: ${err.message}`; runningProcesses.delete(args.projectName); });

  runningProcesses.set(args.projectName, entry);
  return { message: `Project '${args.projectName}' started with 'npm run ${script}'`, projectName: args.projectName, pid: child.pid, script, startedAt: entry.startedAt };
}

function nodeStop(args = {}) {
  apiHitCounts.node_stop++;
  if (!args.projectName) throw new Error('Provide projectName');
  if (!runningProcesses.has(args.projectName)) throw new Error(`Project '${args.projectName}' is not running`);
  const entry = runningProcesses.get(args.projectName);
  try {
    entry.process.kill('SIGTERM');
    setTimeout(() => { try { entry.process.kill('SIGKILL'); } catch { /* already dead */ } }, 3000);
  } catch { /* ignore */ }
  runningProcesses.delete(args.projectName);
  return { message: `Project '${args.projectName}' stopped`, projectName: args.projectName, pid: entry.pid, ranFor: `${Math.round((Date.now() - new Date(entry.startedAt).getTime()) / 1000)}s` };
}

function nodeRunStatus(args = {}) {
  apiHitCounts.node_run_status++;
  if (!args.projectName) throw new Error('Provide projectName');
  if (!runningProcesses.has(args.projectName)) return { projectName: args.projectName, running: false };
  const entry = runningProcesses.get(args.projectName);
  return { projectName: args.projectName, running: true, pid: entry.pid, script: entry.script, startedAt: entry.startedAt, stdoutTail: entry.stdout.slice(-2000), stderrTail: entry.stderr.slice(-2000) };
}

async function nodeExec(args = {}) {
  apiHitCounts.node_exec++;
  const project = requireProject(args.projectName);
  if (!args.command) throw new Error('Provide command');
  try {
    const output = await execPromise(args.command, { cwd: project.path, timeout: 300000 });
    return { message: 'Command executed', projectName: args.projectName, command: args.command, success: true, output: output.slice(-3000) };
  } catch (e) {
    return { message: 'Command failed', projectName: args.projectName, command: args.command, success: false, error: e.message, stdout: (e.stdout || '').slice(-2000), stderr: (e.stderr || '').slice(-2000) };
  }
}

function nodeEnvRead(args = {}) {
  apiHitCounts.node_env_read++;
  const project = requireProject(args.projectName);
  const envPath = path.join(project.path, '.env');
  if (!fs.existsSync(envPath)) return { projectName: args.projectName, exists: false, variables: {}, raw: '' };
  const raw = fs.readFileSync(envPath, 'utf8');
  const variables = {};
  raw.split('\n').forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) variables[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
  });
  return { projectName: args.projectName, exists: true, variables, raw };
}

function nodeEnvWrite(args = {}) {
  apiHitCounts.node_env_write++;
  const project = requireProject(args.projectName);
  if (!args.variables && !args.raw) throw new Error('Provide variables object or raw string');
  const envPath = path.join(project.path, '.env');
  let content;
  if (args.raw) {
    content = args.raw;
  } else {
    const existing = {};
    if (fs.existsSync(envPath)) {
      fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx > 0) existing[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
      });
    }
    content = Object.entries({ ...existing, ...args.variables }).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  }
  fs.writeFileSync(envPath, content, 'utf8');
  return { message: '.env updated', projectName: args.projectName, envPath: path.resolve(envPath) };
}

async function nodeNpmInstall(args = {}) {
  apiHitCounts.node_npm_install++;
  const project = requireProject(args.projectName);
  const output = await execPromise('npm install', { cwd: project.path, timeout: 120000 });
  return { message: `npm install completed for '${args.projectName}'`, projectName: args.projectName, nodeModulesExists: fs.existsSync(path.join(project.path, 'node_modules')), npmOutput: output.slice(-1000) };
}

/* ── AGENT DEFINITION ── */

const nodeConnectorAgent = {
  id: 'node-connector',
  name: 'Node.js Connector Agent',
  description: 'Create and manage Node.js projects (Express API or standalone). Scaffold projects, install/remove npm packages, read/write/patch files, manage .env, run and stop projects, and execute arbitrary commands inside a project directory.',
  enabled: true,
  tools: [
    { name: 'node_health', description: 'Health check and Node.js version info.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'node_insights', description: 'Return Node.js Connector API hit counts.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'node_projects', description: 'List all tracked Node.js projects.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    {
      name: 'node_create',
      description: 'Scaffold a new Node.js project. type="api" creates an Express app with health route; type="standalone" creates a minimal script.',
      inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Project name (letters, numbers, underscore, hyphen)' }, type: { type: 'string', description: '"api" (default) or "standalone"' } }, required: ['name'], additionalProperties: true }
    },
    { name: 'node_rescan', description: 'Rescan the base directory and refresh the project list.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'node_project_details', description: 'Get full details for a project: package.json summary, node_modules status, running state.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    {
      name: 'node_dependency_add',
      description: 'Install one or more npm packages into a project.',
      inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, package: { type: 'string', description: 'Single package name' }, packages: { type: 'array', items: { type: 'string' }, description: 'Multiple package names' }, dev: { type: 'boolean', description: 'Install as devDependency (default: false)' } }, required: ['projectName'], additionalProperties: true }
    },
    {
      name: 'node_dependency_remove',
      description: 'Uninstall one or more npm packages from a project.',
      inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, package: { type: 'string' }, packages: { type: 'array', items: { type: 'string' } } }, required: ['projectName'], additionalProperties: true }
    },
    { name: 'node_dependencies', description: 'List dependencies and devDependencies from package.json.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    {
      name: 'node_file_create',
      description: 'Create or overwrite a file in a project. Use relative filePath from the project root.',
      inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string', description: 'Relative path e.g. "src/utils/helpers.js"' }, content: { type: 'string' } }, required: ['projectName', 'filePath', 'content'], additionalProperties: true }
    },
    { name: 'node_file_read', description: 'Read a file from a project.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string' } }, required: ['projectName', 'filePath'], additionalProperties: true } },
    { name: 'node_file_update', description: 'Overwrite an existing file (must already exist — use node_file_create for new files).', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string' }, content: { type: 'string' } }, required: ['projectName', 'filePath', 'content'], additionalProperties: true } },
    {
      name: 'node_file_patch',
      description: 'Search-and-replace within a file. Supply { targetContent, replacementContent } for a single replacement, or { replacements: [{targetContent, replacementContent}, ...] } for multiple. Each target must appear exactly once.',
      inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string' }, targetContent: { type: 'string' }, replacementContent: { type: 'string' }, replacements: { type: 'array', items: { type: 'object' } } }, required: ['projectName', 'filePath'], additionalProperties: true }
    },
    { name: 'node_files', description: 'List all source files in a project (excludes node_modules, .git, dist, build).', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'node_package_json', description: 'Read package.json. Pass raw: true to also get the raw JSON string.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, raw: { type: 'boolean' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'node_script', description: 'Add or update npm scripts in package.json.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, scripts: { type: 'object', description: 'Key-value pairs e.g. { "test": "jest" }' } }, required: ['projectName', 'scripts'], additionalProperties: true } },
    { name: 'node_run', description: 'Start a project with npm run <script> (default: start). node_modules must exist first.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, script: { type: 'string', description: 'npm script name (default: "start")' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'node_stop', description: 'Stop a running project (SIGTERM, then SIGKILL after 3 s).', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'node_run_status', description: 'Check whether a project is running and tail its stdout/stderr.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'node_exec', description: 'Execute an arbitrary shell command inside the project directory (max 5 min). Returns output even on failure.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, command: { type: 'string', description: 'Shell command to run e.g. "npm test"' } }, required: ['projectName', 'command'], additionalProperties: true } },
    { name: 'node_env_read', description: 'Read and parse the .env file for a project.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'node_env_write', description: 'Write or merge the .env file. Supply variables object to merge, or raw string to fully overwrite.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, variables: { type: 'object', description: 'Key-value pairs to merge into .env' }, raw: { type: 'string', description: 'Full .env file content (overwrites existing)' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'node_npm_install', description: 'Run npm install in the project directory.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } }
  ]
};

const handlers = {
  node_health: nodeHealth,
  node_insights: nodeInsights,
  node_projects: nodeProjects,
  node_create: nodeCreate,
  node_rescan: nodeRescan,
  node_project_details: nodeProjectDetails,
  node_dependency_add: nodeDependencyAdd,
  node_dependency_remove: nodeDependencyRemove,
  node_dependencies: nodeDependencies,
  node_file_create: nodeFileCreate,
  node_file_read: nodeFileRead,
  node_file_update: nodeFileUpdate,
  node_file_patch: nodeFilePatch,
  node_files: nodeFiles,
  node_package_json: nodePackageJson,
  node_script: nodeScript,
  node_run: nodeRun,
  node_stop: nodeStop,
  node_run_status: nodeRunStatus,
  node_exec: nodeExec,
  node_env_read: nodeEnvRead,
  node_env_write: nodeEnvWrite,
  node_npm_install: nodeNpmInstall
};

if (!registry.get(nodeConnectorAgent.id)) registry.register(nodeConnectorAgent);

module.exports = { ...nodeConnectorAgent, handlers };
