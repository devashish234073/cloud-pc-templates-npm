'use strict';

const fs = require('fs');
const path = require('path');
const { execSync, spawn } = require('child_process');
const registry = require('./agentRegistry');

/* ── PROJECT LOCATION ──
   The Angular project must be pre-created inside express-backend/public/angularProject.
   All tools return a clear error if that folder or angular.json is missing.
── */
const ANGULAR_PROJECT_DIR = path.join(__dirname, '..', 'public', 'angularProject');

/* ── RUNNING PROCESS STATE ── */
let angularProcess = null;
let logStream = null;
let logFilePath = null;

/* ── PROJECT VALIDATION ── */
function validateProject() {
  if (!fs.existsSync(ANGULAR_PROJECT_DIR) || !fs.statSync(ANGULAR_PROJECT_DIR).isDirectory()) {
    throw new Error(
      `Angular project directory not found: ${ANGULAR_PROJECT_DIR}. ` +
      `Create an Angular project there first (e.g. ng new my-app --directory angularProject).`
    );
  }
  const angularJsonPath = path.join(ANGULAR_PROJECT_DIR, 'angular.json');
  if (!fs.existsSync(angularJsonPath)) {
    throw new Error(
      `angular.json not found in ${ANGULAR_PROJECT_DIR}. ` +
      `This does not appear to be an Angular project.`
    );
  }
  const pkgPath = path.join(ANGULAR_PROJECT_DIR, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`package.json not found in ${ANGULAR_PROJECT_DIR}.`);
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (!deps['@angular/core']) {
    throw new Error(`@angular/core not found in dependencies — ${ANGULAR_PROJECT_DIR} is not an Angular project.`);
  }
  return { projectDir: ANGULAR_PROJECT_DIR, angularVersion: deps['@angular/core'] };
}

/* ── HELPERS ── */
function toKebabCase(name) {
  return name
    .replace(/([A-Z])/g, (m, l, i) => (i === 0 ? l : '-' + l).toLowerCase())
    .toLowerCase();
}

function findRoutesFile(dir) {
  const candidates = ['app.routes.ts', 'app-routing.module.ts', 'app.routing.ts', 'app.routing.module.ts'];
  function search(searchDir, depth = 0) {
    if (depth > 5) return null;
    try {
      const files = fs.readdirSync(searchDir);
      for (const file of files) {
        if (file.startsWith('.')) continue;
        const fullPath = path.join(searchDir, file);
        try {
          if (fs.statSync(fullPath).isFile() && candidates.includes(file.toLowerCase())) return fullPath;
        } catch {}
      }
      for (const file of files) {
        if (file.startsWith('.') || file === 'node_modules') continue;
        const fullPath = path.join(searchDir, file);
        try {
          if (fs.statSync(fullPath).isDirectory()) {
            const found = search(fullPath, depth + 1);
            if (found) return found;
          }
        } catch {}
      }
    } catch {}
    return null;
  }
  const srcDir = path.join(dir, 'src');
  return search(fs.existsSync(srcDir) ? srcDir : dir);
}

function findAppHtml(dir) {
  const candidates = [
    path.join(dir, 'src', 'app', 'app.component.html'),
    path.join(dir, 'src', 'app', 'app.html')
  ];
  return candidates.find(c => fs.existsSync(c)) || null;
}

function getComponentDir(projectDir, componentName) {
  const componentsDir = path.join(projectDir, 'src', 'app', 'components');
  const kebab = toKebabCase(componentName.replace(/Component$/, '')).replace(/-$/, '');
  const inComponents = path.join(componentsDir, kebab);
  if (fs.existsSync(inComponents)) return inComponents;
  const inApp = path.join(projectDir, 'src', 'app', kebab);
  if (fs.existsSync(inApp)) return inApp;
  const altComponents = path.join(componentsDir, componentName);
  if (fs.existsSync(altComponents)) return altComponents;
  return inComponents;
}

function findComponentFiles(componentDir, kebab) {
  const result = { ts: null, html: null, css: null };
  for (const name of [`${kebab}.component.ts`, `${kebab}.ts`]) {
    const c = path.join(componentDir, name); if (fs.existsSync(c)) { result.ts = c; break; }
  }
  for (const name of [`${kebab}.component.html`, `${kebab}.html`]) {
    const c = path.join(componentDir, name); if (fs.existsSync(c)) { result.html = c; break; }
  }
  for (const prefix of [`${kebab}.component`, kebab]) {
    for (const ext of ['css', 'scss', 'sass', 'less']) {
      const c = path.join(componentDir, `${prefix}.${ext}`);
      if (fs.existsSync(c)) { result.css = c; break; }
    }
    if (result.css) break;
  }
  return result;
}

function fixComponentDecorator(tsContent, existingFiles) {
  if (!tsContent) return tsContent;
  const actualHtml = existingFiles.html ? path.basename(existingFiles.html) : null;
  const actualCss = existingFiles.css ? path.basename(existingFiles.css) : null;
  if (actualHtml) tsContent = tsContent.replace(/templateUrl\s*:\s*['"]([^'"]+)['"]/, `templateUrl: './${actualHtml}'`);
  if (actualCss) {
    tsContent = tsContent.replace(/styleUrl\s*:\s*['"]([^'"]+)['"]/, `styleUrl: './${actualCss}'`);
    tsContent = tsContent.replace(/styleUrls\s*:\s*\[\s*['"]([^'"]+)['"]\s*\]/, `styleUrls: ['./${actualCss}']`);
  }
  return tsContent;
}

function addRouteToFile(routesFile, cleanRoute, cleanComponent, componentDir) {
  if (!routesFile) return { error: 'Routes file not found' };
  try {
    let content = fs.readFileSync(routesFile, 'utf8');
    if (content.includes(`path: '${cleanRoute}'`) || content.includes(`path: "${cleanRoute}"`)) {
      return { error: `Route '${cleanRoute}' already exists in routes file` };
    }
    const kebab = toKebabCase(cleanComponent.replace(/Component$/, ''));
    const relDir = componentDir
      ? './' + path.relative(path.dirname(routesFile), componentDir).replace(/\\/g, '/')
      : `./${kebab}`;
    const hasComponentSuffix = fs.existsSync(path.join(componentDir || '', `${kebab}.component.ts`));
    const importFile = hasComponentSuffix ? `${relDir}/${kebab}.component` : `${relDir}/${kebab}`;
    const importStatement = `import { ${cleanComponent} } from '${importFile}';`;
    if (!content.includes(cleanComponent)) {
      const lines = content.split('\n');
      let lastImportIdx = 0;
      lines.forEach((line, i) => { if (line.trim().startsWith('import ')) lastImportIdx = i; });
      lines.splice(lastImportIdx + 1, 0, importStatement);
      content = lines.join('\n');
    }
    const newRouteEntry = `  { path: '${cleanRoute}', component: ${cleanComponent} }`;
    const routesArrayMatch = content.match(/(Routes\s*=\s*\[|forRoot\s*\(\s*\[)([\s\S]*?)(\])/);
    if (routesArrayMatch) {
      const [fullMatch, prefix, middle, suffix] = routesArrayMatch;
      if (middle.trim() === '') {
        content = content.replace(fullMatch, prefix + `\n${newRouteEntry}\n` + suffix);
      } else {
        const trimmed = middle.trimEnd();
        const comma = trimmed.endsWith(',') ? '' : ',';
        content = content.replace(fullMatch, prefix + trimmed + comma + '\n' + newRouteEntry + '\n' + suffix);
      }
    } else {
      const lastBracket = content.lastIndexOf(']');
      if (lastBracket === -1) return { error: 'Could not locate routes array in file' };
      const before = content.substring(0, lastBracket).trimEnd();
      const after = content.substring(lastBracket);
      const comma = before.endsWith(',') || before.endsWith('[') ? '' : ',';
      content = before + comma + '\n' + newRouteEntry + '\n' + after;
    }
    fs.writeFileSync(routesFile, content, 'utf8');
    return { success: true, path: cleanRoute, component: cleanComponent, importStatement };
  } catch (e) {
    return { error: e.message };
  }
}

function addHomepageLink(appHtml, projectDir, routePath, label) {
  if (!appHtml) return { error: 'app.component.html not found' };
  try {
    let html = fs.readFileSync(appHtml, 'utf8');
    const linkTag = `<a routerLink="/${routePath}">${label}</a>`;
    if (!html.includes(`routerLink="/${routePath}"`)) {
      html = html.replace(/(<router-outlet[\s\S]*?\/?>)/, linkTag + '\n' + '$1');
      fs.writeFileSync(appHtml, html, 'utf8');
    }
    const appTs = appHtml.replace(/\.html$/, '.ts');
    if (!fs.existsSync(appTs)) return { success: true, link: linkTag };
    let ts = fs.readFileSync(appTs, 'utf8');
    if (!ts.includes('RouterLink')) {
      if (ts.includes('@angular/router')) {
        ts = ts.replace(/(import\s*\{)([^}]+)(\}\s*from\s*['"]@angular\/router['"]\s*;)/, (_, a, b, c) => a + b.trimEnd() + ', RouterLink' + c);
      } else {
        ts = "import { RouterLink } from '@angular/router';\n" + ts;
      }
    }
    if (!/imports\s*:\s*\[[^\]]*RouterLink/.test(ts)) {
      ts = ts.replace(/(imports\s*:\s*\[)([^\]]*)(\])/, (_, open, middle, close) => {
        const trimmed = middle.trimEnd();
        const comma = trimmed === '' || trimmed.endsWith(',') ? '' : ',';
        return open + trimmed + comma + ' RouterLink' + close;
      });
    }
    fs.writeFileSync(appTs, ts, 'utf8');
    return { success: true, link: linkTag };
  } catch (e) {
    return { error: e.message };
  }
}

function getLogLines() {
  if (!logFilePath || !fs.existsSync(logFilePath)) return { logFile: logFilePath, lines: [], totalLines: 0 };
  try {
    const content = fs.readFileSync(logFilePath, 'utf8');
    const lines = content.split(/\r?\n/).filter(l => l.trim());
    return { logFile: logFilePath, totalLines: lines.length, lines: lines.slice(-20) };
  } catch (e) {
    return { logFile: logFilePath, lines: [], totalLines: 0, error: e.message };
  }
}

/* ── API HIT COUNTS ── */
const apiHitCounts = {
  ng_health: 0, ng_insights: 0, ng_component_get: 0, ng_component_create: 0,
  ng_component_update: 0, ng_logs: 0, ng_routes_get: 0, ng_routes_add: 0,
  ng_serve_start: 0, ng_serve_stop: 0, ng_serve_status: 0
};

/* ── HANDLERS ── */

function ngHealth() {
  apiHitCounts.ng_health++;
  try {
    const info = validateProject();
    const routesFile = findRoutesFile(info.projectDir);
    const appHtml = findAppHtml(info.projectDir);
    return {
      status: 'UP', version: '1.0', type: 'angular-agent',
      projectDir: info.projectDir,
      angularVersion: info.angularVersion,
      routesFile: routesFile || null,
      appHtml: appHtml || null,
      serving: angularProcess !== null && angularProcess.exitCode === null,
      pid: angularProcess?.pid || null,
      logFile: logFilePath || null
    };
  } catch (e) {
    return { status: 'UP', version: '1.0', type: 'angular-agent', ready: false, error: e.message };
  }
}

function ngInsights() { return { apiHitCounts }; }

function ngComponentGet(args = {}) {
  apiHitCounts.ng_component_get++;
  const { projectDir } = validateProject();
  const { componentName, fileTypes = ['ts', 'html', 'css'] } = args;
  if (!componentName) throw new Error('Provide componentName');
  const validTypes = ['ts', 'html', 'css'];
  for (const t of fileTypes) { if (!validTypes.includes(t)) throw new Error(`Invalid fileType: '${t}'. Accepted: ts, html, css`); }

  const safeName = componentName.trim();
  const kebab = toKebabCase(safeName.replace(/Component$/, ''));
  const componentDir = getComponentDir(projectDir, safeName);

  if (!fs.existsSync(componentDir)) {
    throw new Error(`Component '${safeName}' not found at expected path: ${componentDir}`);
  }

  const fileMap = findComponentFiles(componentDir, kebab);
  const files = {};
  const notFound = [];

  for (const fileType of fileTypes) {
    const filePath = fileMap[fileType];
    if (filePath && fs.existsSync(filePath)) {
      files[fileType] = { path: filePath, content: fs.readFileSync(filePath, 'utf8') };
    } else {
      notFound.push(fileType);
    }
  }

  if (Object.keys(files).length === 0) {
    throw new Error(`No requested files found for component '${safeName}' in ${componentDir}`);
  }

  return { componentName: safeName, componentDir, files, ...(notFound.length ? { filesNotFound: notFound } : {}) };
}

function ngComponentCreate(args = {}) {
  apiHitCounts.ng_component_create++;
  const { projectDir } = validateProject();
  const { componentName, ts, html, css } = args;
  if (!componentName) throw new Error('Provide componentName');

  const safeName = componentName.trim();
  const kebab = toKebabCase(safeName);
  const componentsDir = path.join(projectDir, 'src', 'app', 'components');

  // Run ng generate
  let ngOutput = '';
  try {
    ngOutput = execSync(
      `npx ng g c ${safeName} --skip-tests --path src/app/components`,
      { cwd: projectDir, timeout: 30000 }
    ).toString();
  } catch (e) {
    throw new Error(`ng generate component failed: ${e.stderr ? e.stderr.toString() : e.message}`);
  }

  // Parse generated file paths from ng output (strip ANSI codes first)
  const cleanOutput = ngOutput.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
  const generatedFiles = { ts: null, html: null, css: null };
  for (const line of cleanOutput.split('\n')) {
    const match = line.match(/CREATE\s+(.+\.(ts|html|css|scss|sass|less))\s/);
    if (match) {
      const absPath = path.join(projectDir, match[1].trim());
      const ext = match[2];
      if (ext === 'ts') generatedFiles.ts = absPath;
      else if (ext === 'html') generatedFiles.html = absPath;
      else generatedFiles.css = absPath;
    }
  }

  // Fallback: scan expected directory
  const componentDir = generatedFiles.ts
    ? path.dirname(generatedFiles.ts)
    : path.join(componentsDir, kebab);

  if (!fs.existsSync(componentDir)) {
    throw new Error(`Component directory not found after generation: ${componentDir}`);
  }

  if (!generatedFiles.ts) { for (const n of [`${kebab}.component.ts`, `${kebab}.ts`]) { const c = path.join(componentDir, n); if (fs.existsSync(c)) { generatedFiles.ts = c; break; } } }
  if (!generatedFiles.html) { for (const n of [`${kebab}.component.html`, `${kebab}.html`]) { const c = path.join(componentDir, n); if (fs.existsSync(c)) { generatedFiles.html = c; break; } } }
  if (!generatedFiles.css) { for (const prefix of [`${kebab}.component`, kebab]) { for (const ext of ['css', 'scss', 'sass', 'less']) { const c = path.join(componentDir, `${prefix}.${ext}`); if (fs.existsSync(c)) { generatedFiles.css = c; break; } } if (generatedFiles.css) break; } }

  const written = [], errors = [];

  if (ts !== undefined && ts !== null) {
    const content = fixComponentDecorator(ts, generatedFiles);
    if (generatedFiles.ts && fs.existsSync(generatedFiles.ts)) {
      try { fs.writeFileSync(generatedFiles.ts, content, 'utf8'); written.push(generatedFiles.ts); }
      catch (e) { errors.push({ file: generatedFiles.ts, error: e.message }); }
    } else { errors.push({ file: `${kebab}.component.ts`, error: 'TS file not found after generation' }); }
  }
  if (html !== undefined && html !== null) {
    if (generatedFiles.html && fs.existsSync(generatedFiles.html)) {
      try { fs.writeFileSync(generatedFiles.html, html, 'utf8'); written.push(generatedFiles.html); }
      catch (e) { errors.push({ file: generatedFiles.html, error: e.message }); }
    } else { errors.push({ file: `${kebab}.component.html`, error: 'HTML file not found after generation' }); }
  }
  if (css !== undefined && css !== null) {
    if (generatedFiles.css && fs.existsSync(generatedFiles.css)) {
      try { fs.writeFileSync(generatedFiles.css, css, 'utf8'); written.push(generatedFiles.css); }
      catch (e) { errors.push({ file: generatedFiles.css, error: e.message }); }
    } else { errors.push({ file: `${kebab}.component.css`, error: 'CSS/SCSS file not found after generation' }); }
  }

  // Auto-register route
  const routesFile = findRoutesFile(projectDir);
  let routeResult = null;
  if (routesFile) {
    const camelRoute = kebab.replace(/-([a-z])/g, (_, l) => l.toUpperCase());
    const pascalName = kebab.split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('') + 'Component';
    routeResult = addRouteToFile(routesFile, camelRoute, pascalName, componentDir);
    if (routeResult.success) {
      const appHtml = findAppHtml(projectDir);
      addHomepageLink(appHtml, projectDir, camelRoute, pascalName.replace(/Component$/, ''));
    }
  }

  return {
    message: `Component '${safeName}' created`,
    componentDir,
    filesWritten: written,
    route: routeResult?.success
      ? { path: routeResult.path, component: routeResult.component }
      : { skipped: true, reason: routeResult?.error || 'No routes file found' },
    ...(errors.length ? { errors } : {}),
    logs: getLogLines()
  };
}

function ngComponentUpdate(args = {}) {
  apiHitCounts.ng_component_update++;
  const { projectDir } = validateProject();
  const { componentName, ts, html, css } = args;
  if (!componentName) throw new Error('Provide componentName');
  if (ts === undefined && html === undefined && css === undefined) throw new Error('Provide at least one of ts, html, css');

  const safeName = componentName.trim();
  const kebab = toKebabCase(safeName.replace(/Component$/, ''));
  const componentDir = getComponentDir(projectDir, safeName);

  if (!fs.existsSync(componentDir)) {
    throw new Error(`Component '${safeName}' not found at: ${componentDir}`);
  }

  const existingFiles = findComponentFiles(componentDir, kebab);
  const written = [], errors = [];

  if (ts !== undefined && ts !== null) {
    const content = fixComponentDecorator(ts, existingFiles);
    if (existingFiles.ts && fs.existsSync(existingFiles.ts)) {
      try { fs.writeFileSync(existingFiles.ts, content, 'utf8'); written.push(existingFiles.ts); }
      catch (e) { errors.push({ file: existingFiles.ts, error: e.message }); }
    } else { errors.push({ file: `${kebab}.component.ts`, error: 'TS file not found' }); }
  }
  if (html !== undefined && html !== null) {
    if (existingFiles.html && fs.existsSync(existingFiles.html)) {
      try { fs.writeFileSync(existingFiles.html, html, 'utf8'); written.push(existingFiles.html); }
      catch (e) { errors.push({ file: existingFiles.html, error: e.message }); }
    } else { errors.push({ file: `${kebab}.component.html`, error: 'HTML file not found' }); }
  }
  if (css !== undefined && css !== null) {
    if (existingFiles.css && fs.existsSync(existingFiles.css)) {
      try { fs.writeFileSync(existingFiles.css, css, 'utf8'); written.push(existingFiles.css); }
      catch (e) { errors.push({ file: existingFiles.css, error: e.message }); }
    } else { errors.push({ file: `${kebab}.component.css`, error: 'CSS/SCSS file not found' }); }
  }

  return {
    message: `Component '${safeName}' updated`,
    componentDir,
    filesUpdated: written,
    ...(errors.length ? { errors } : {}),
    logs: getLogLines()
  };
}

function ngLogs() {
  apiHitCounts.ng_logs++;
  validateProject();
  return getLogLines();
}

function ngRoutesGet() {
  apiHitCounts.ng_routes_get++;
  const { projectDir } = validateProject();
  const routesFile = findRoutesFile(projectDir);
  if (!routesFile) throw new Error('Routes file not found in this project');
  return { routesFile, content: fs.readFileSync(routesFile, 'utf8') };
}

function ngRoutesAdd(args = {}) {
  apiHitCounts.ng_routes_add++;
  const { projectDir } = validateProject();
  const { route, componentName } = args;
  if (!route) throw new Error('Provide route (e.g. "about")');
  if (!componentName) throw new Error('Provide componentName (e.g. "AboutComponent")');
  const routesFile = findRoutesFile(projectDir);
  if (!routesFile) throw new Error('Routes file not found in this project');
  const cleanRoute = route.trim().replace(/^\//, '');
  const result = addRouteToFile(routesFile, cleanRoute, componentName.trim(), null);
  if (result.error) throw new Error(result.error);
  return { message: `Route '${cleanRoute}' → '${componentName}' added`, routesFile, addedRoute: { path: cleanRoute, component: componentName } };
}

function ngServeStart(args = {}) {
  apiHitCounts.ng_serve_start++;
  const { projectDir } = validateProject();

  if (angularProcess && angularProcess.exitCode === null) {
    return { message: 'Angular dev server is already running', pid: angularProcess.pid, logFile: logFilePath };
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
  logFilePath = path.join(projectDir, `angular-dev-${timestamp}.log`);
  logStream = fs.createWriteStream(logFilePath, { flags: 'a' });

  const port = args.port || 4200;
  angularProcess = spawn('npx', ['ng', 'serve', '--host=0.0.0.0', `--port=${port}`], {
    cwd: projectDir, shell: true, stdio: ['ignore', 'pipe', 'pipe']
  });

  angularProcess.stdout.on('data', data => logStream.write(`[STDOUT] ${data}`));
  angularProcess.stderr.on('data', data => logStream.write(`[STDERR] ${data}`));
  angularProcess.on('close', code => { logStream.write(`[INFO] Angular process exited with code ${code}\n`); logStream.end(); angularProcess = null; });
  angularProcess.on('error', err => { logStream.write(`[ERROR] ${err.message}\n`); angularProcess = null; });

  return { message: `Angular dev server started on port ${port}`, pid: angularProcess.pid, logFile: logFilePath, url: `http://localhost:${port}` };
}

function ngServeStop() {
  apiHitCounts.ng_serve_stop++;
  validateProject();
  if (!angularProcess || angularProcess.exitCode !== null) {
    throw new Error('Angular dev server is not running');
  }
  const pid = angularProcess.pid;
  try { process.kill(-pid, 'SIGTERM'); } catch { try { angularProcess.kill('SIGTERM'); } catch {} }
  setTimeout(() => { try { angularProcess?.kill('SIGKILL'); } catch {} }, 3000);
  angularProcess = null;
  return { message: 'Angular dev server stopped', pid };
}

function ngServeStatus() {
  apiHitCounts.ng_serve_status++;
  validateProject();
  const running = angularProcess !== null && angularProcess.exitCode === null;
  return { running, pid: angularProcess?.pid || null, logFile: logFilePath, logs: running ? getLogLines() : null };
}

/* ── AGENT DEFINITION ── */

const angularAgent = {
  id: 'angular-agent',
  name: 'Angular Agent',
  description: `Manage an Angular project located at express-backend/public/angularProject. Create and update components, manage routes, start/stop the dev server, and tail build logs. All tools return a clear error if the Angular project is not found at the expected location.`,
  enabled: true,
  tools: [
    { name: 'ng_health', description: 'Health check. Reports project path, Angular version, routes file, and whether the dev server is running.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'ng_insights', description: 'Return Angular agent API hit counts.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    {
      name: 'ng_component_get',
      description: 'Read the ts, html, and/or css files of an existing Angular component.',
      inputSchema: { type: 'object', properties: { componentName: { type: 'string', description: 'Component name in any casing (e.g. "my-header", "MyHeaderComponent")' }, fileTypes: { type: 'array', items: { type: 'string' }, description: 'Files to read: any subset of ["ts","html","css"] (default: all three)' } }, required: ['componentName'], additionalProperties: true }
    },
    {
      name: 'ng_component_create',
      description: 'Run "ng g c <name>" to scaffold a new Angular component, then optionally overwrite the generated ts/html/css with your own content. Automatically registers the component in the routes file and adds a navigation link in app.component.html.',
      inputSchema: { type: 'object', properties: { componentName: { type: 'string', description: 'Component name passed to ng g c (e.g. "my-header" or "MyHeader")' }, ts: { type: 'string', description: 'TypeScript content to write into the generated .ts file (optional)' }, html: { type: 'string', description: 'HTML content to write into the generated .html file (optional)' }, css: { type: 'string', description: 'CSS content to write into the generated .css file (optional)' } }, required: ['componentName'], additionalProperties: true }
    },
    {
      name: 'ng_component_update',
      description: 'Overwrite one or more files (ts, html, css) of an existing Angular component. Only provide the files you want to change.',
      inputSchema: { type: 'object', properties: { componentName: { type: 'string' }, ts: { type: 'string' }, html: { type: 'string' }, css: { type: 'string' } }, required: ['componentName'], additionalProperties: true }
    },
    { name: 'ng_logs', description: 'Return the last 20 lines of the Angular dev server log file.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'ng_routes_get', description: 'Read the current content of the routes file (app.routes.ts or app-routing.module.ts).', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    {
      name: 'ng_routes_add',
      description: 'Add a new route mapping to the routes file.',
      inputSchema: { type: 'object', properties: { route: { type: 'string', description: 'URL path (e.g. "about")' }, componentName: { type: 'string', description: 'Component class name (e.g. "AboutComponent")' } }, required: ['route', 'componentName'], additionalProperties: true }
    },
    {
      name: 'ng_serve_start',
      description: 'Start the Angular dev server (ng serve) on the specified port (default 4200). Output is streamed to a log file readable via ng_logs.',
      inputSchema: { type: 'object', properties: { port: { type: 'integer', description: 'Port number (default: 4200)' } }, additionalProperties: true }
    },
    { name: 'ng_serve_stop', description: 'Stop the running Angular dev server.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'ng_serve_status', description: 'Check whether the Angular dev server is running. Returns PID, log file path, and recent log lines if running.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
  ]
};

const handlers = {
  ng_health: ngHealth, ng_insights: ngInsights,
  ng_component_get: ngComponentGet, ng_component_create: ngComponentCreate, ng_component_update: ngComponentUpdate,
  ng_logs: ngLogs, ng_routes_get: ngRoutesGet, ng_routes_add: ngRoutesAdd,
  ng_serve_start: ngServeStart, ng_serve_stop: ngServeStop, ng_serve_status: ngServeStatus
};

if (!registry.get(angularAgent.id)) registry.register(angularAgent);

module.exports = { ...angularAgent, handlers };
