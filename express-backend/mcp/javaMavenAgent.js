'use strict';

const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const registry = require('./agentRegistry');

/* ── BASE DIR ── */
const javaProjectsDir = path.join(__dirname, '..', 'public', 'javaProjects');
if (!fs.existsSync(javaProjectsDir)) {
  try { fs.mkdirSync(javaProjectsDir, { recursive: true }); } catch (e) { console.error('Failed to create javaProjects dir:', e.message); }
}
const BASE_DIR = javaProjectsDir;

/* ── PROJECT REGISTRY ── */
const projects = new Map();
const PROJECTS_FILE = path.join(BASE_DIR, 'metadata.json');

function saveProjects() {
  try {
    const obj = {};
    for (const [name, info] of projects) obj[name] = info;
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

function parseGroupIdFromPom(pomPath) {
  try {
    const content = fs.readFileSync(pomPath, 'utf8');
    const header = content
      .replace(/<parent>[\s\S]*?<\/parent>/g, '')
      .replace(/<dependencies>[\s\S]*?<\/dependencies>/g, '')
      .replace(/<build>[\s\S]*?<\/build>/g, '');
    const match = header.match(/<groupId>([^<]+)<\/groupId>/);
    if (match) return match[1].trim();
    const parentBlock = content.match(/<parent>([\s\S]*?)<\/parent>/);
    if (parentBlock) {
      const pm = parentBlock[1].match(/<groupId>([^<]+)<\/groupId>/);
      if (pm) return pm[1].trim();
    }
    return 'unknown';
  } catch { return 'unknown'; }
}

function scanExistingProjects() {
  let folders;
  try { folders = fs.readdirSync(BASE_DIR); } catch { return; }
  for (const folder of folders) {
    const fullPath = path.join(BASE_DIR, folder);
    const pomPath = path.join(fullPath, 'pom.xml');
    try {
      if (fs.statSync(fullPath).isDirectory() && fs.existsSync(pomPath)) {
        projects.set(folder, { name: folder, path: fullPath, groupId: parseGroupIdFromPom(pomPath), artifactId: folder, createdAt: fs.statSync(fullPath).birthtime.toISOString() });
      }
    } catch { /* skip */ }
  }
  for (const [name, info] of projects) {
    if (!fs.existsSync(path.join(info.path, 'pom.xml'))) projects.delete(name);
  }
  saveProjects();
}

loadProjects();
scanExistingProjects();

/* ── REQUIREMENT CACHE ── */
const CACHE_TTL_MS = 30 * 60 * 1000;
const requirementCache = { java: null, maven: null };

function isCacheValid(entry) { return entry !== null && (Date.now() - entry.cachedAt) < CACHE_TTL_MS; }

function checkJava() {
  if (isCacheValid(requirementCache.java)) return Promise.resolve(requirementCache.java.status);
  return new Promise(resolve => {
    exec('java -version 2>&1', (err, out) => {
      if (err && !out) return resolve({ ok: false, error: 'Java is not installed.' });
      const javaOutput = (out || '').toString();
      const vm = javaOutput.match(/(?:java|openjdk)\s+version\s+"([^"]+)"/i) || javaOutput.match(/(?:java|openjdk)\s+(\d[\d.]*)/i);
      if (!vm) return resolve({ ok: false, error: 'Could not determine Java version.' });
      const raw = vm[1];
      const major = parseInt(raw.startsWith('1.') ? raw.split('.')[1] : raw.split('.')[0], 10);
      if (isNaN(major)) return resolve({ ok: false, error: 'Could not parse Java major version.' });
      const status = { ok: true, version: raw, major };
      requirementCache.java = { status, cachedAt: Date.now() };
      resolve(status);
    });
  });
}

function checkMaven() {
  if (isCacheValid(requirementCache.maven)) return Promise.resolve(requirementCache.maven.status);
  return new Promise(resolve => {
    exec('mvn --version 2>&1', (err, out) => {
      if (err && !out) return resolve({ ok: false, error: 'Maven is not installed.' });
      const mavenOutput = (out || '').toString();
      const mm = mavenOutput.match(/Apache Maven\s+([\d.]+)/i);
      const version = mm ? mm[1] : 'not installed';
      const status = { ok: true, version };
      if (version !== 'not installed') requirementCache.maven = { status, cachedAt: Date.now() };
      resolve(status);
    });
  });
}

async function checkRequirements(minJava = 11) {
  const java = await checkJava();
  if (!java.ok) return { ok: false, error: java.error };
  if (java.major < minJava) return { ok: false, error: `Java ${java.version} is older than required ${minJava}.` };
  const maven = await checkMaven();
  if (!maven.ok) return { ok: false, error: maven.error };
  return { ok: true, javaVersion: java.version, javaMajor: java.major, mavenVersion: maven.version };
}

/* ── EXEC HELPER ── */
function execPromise(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    exec(cmd, { maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) { const e = new Error(stderr ? stderr.trim() : err.message); e.stdout = stdout; e.stderr = stderr; return reject(e); }
      resolve(stdout.trim());
    });
  });
}

/* ── POM HELPERS ── */
function xmlEscape(v) { return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;'); }
function xmlTag(name, value, indent) { if (value === undefined || value === null || value === '') return ''; return `${' '.repeat(indent)}<${name}>${xmlEscape(value)}</${name}>\n`; }
function escapeRegex(str) { return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function parseDependencies(pomPath) {
  const content = fs.readFileSync(pomPath, 'utf8');
  const deps = [];
  const re = /<dependency>\s*([\s\S]*?)\s*<\/dependency>/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const b = m[1];
    deps.push({
      groupId: ((b.match(/<groupId>([^<]+)<\/groupId>/) || [])[1] || '').trim(),
      artifactId: ((b.match(/<artifactId>([^<]+)<\/artifactId>/) || [])[1] || '').trim(),
      version: ((b.match(/<version>([^<]+)<\/version>/) || [])[1] || '').trim() || null,
      scope: ((b.match(/<scope>([^<]+)<\/scope>/) || [])[1] || '').trim() || null,
      rawXml: b.trim()
    });
  }
  return deps;
}

function parsePlugins(pomPath) {
  const content = fs.readFileSync(pomPath, 'utf8');
  const plugins = [];
  const re = /<plugin>\s*([\s\S]*?)\s*<\/plugin>/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const b = m[1];
    plugins.push({
      groupId: ((b.match(/<groupId>([^<]+)<\/groupId>/) || [])[1] || '').trim() || null,
      artifactId: ((b.match(/<artifactId>([^<]+)<\/artifactId>/) || [])[1] || '').trim() || null,
      version: ((b.match(/<version>([^<]+)<\/version>/) || [])[1] || '').trim() || null,
      rawXml: b.trim()
    });
  }
  return plugins;
}

function parseXmlSection(content, tag) { const m = content.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)); return m ? m[1].trim() : null; }
function parseSimpleTags(block) {
  const obj = {};
  if (!block) return obj;
  const re = /<([A-Za-z0-9_.-]+)>([^<]*)<\/\1>/g;
  let m;
  while ((m = re.exec(block)) !== null) obj[m[1]] = m[2].trim();
  return obj;
}

function parsePomSummary(pomPath) {
  const content = fs.readFileSync(pomPath, 'utf8');
  const header = content.replace(/<parent>[\s\S]*?<\/parent>/g,'').replace(/<dependencies>[\s\S]*?<\/dependencies>/g,'').replace(/<build>[\s\S]*?<\/build>/g,'');
  return {
    groupId: ((header.match(/<groupId>([^<]+)<\/groupId>/) || [])[1] || '').trim() || null,
    artifactId: ((header.match(/<artifactId>([^<]+)<\/artifactId>/) || [])[1] || '').trim() || null,
    version: ((header.match(/<version>([^<]+)<\/version>/) || [])[1] || '').trim() || null,
    packaging: ((content.match(/<packaging>([^<]+)<\/packaging>/) || [])[1] || '').trim() || null,
    name: ((content.match(/<name>([^<]+)<\/name>/) || [])[1] || '').trim() || null,
    parent: parseSimpleTags(parseXmlSection(content, 'parent')),
    properties: parseSimpleTags(parseXmlSection(content, 'properties')),
    dependencies: parseDependencies(pomPath),
    plugins: parsePlugins(pomPath)
  };
}

function renderDependencyBlock(dep, indent = 4) {
  if (dep.rawXml) return dep.rawXml.trim().split('\n').map(l => `${' '.repeat(indent)}${l}`).join('\n');
  let xml = `${' '.repeat(indent)}<dependency>\n`;
  xml += xmlTag('groupId', dep.groupId, indent + 2);
  xml += xmlTag('artifactId', dep.artifactId, indent + 2);
  xml += xmlTag('version', dep.version, indent + 2);
  xml += xmlTag('scope', dep.scope, indent + 2);
  xml += `${' '.repeat(indent)}</dependency>`;
  return xml;
}

function findDependencyBlockRange(content, groupId, artifactId) {
  const re = /<dependency>([\s\S]*?)<\/dependency>/g;
  const gR = new RegExp(`<groupId>\\s*${escapeRegex(groupId)}\\s*</groupId>`);
  const aR = new RegExp(`<artifactId>\\s*${escapeRegex(artifactId)}\\s*</artifactId>`);
  let m;
  while ((m = re.exec(content)) !== null) {
    if (gR.test(m[1]) && aR.test(m[1])) return { start: m.index, end: m.index + m[0].length };
  }
  return null;
}

function addDependencyToPom(pomPath, groupId, artifactId, version, scope, opts = {}) {
  let content = fs.readFileSync(pomPath, 'utf8');
  const dep = { groupId, artifactId, version, scope, ...opts };
  const block = renderDependencyBlock(dep, 4);
  const range = findDependencyBlockRange(content, groupId, artifactId);
  if (range) {
    content = content.slice(0, range.start) + block + content.slice(range.end);
    fs.writeFileSync(pomPath, content, 'utf8');
    return { action: 'updated', groupId, artifactId, version };
  }
  if (content.includes('</dependencies>')) {
    content = content.replace('</dependencies>', block + '\n  </dependencies>');
  } else if (content.includes('</project>')) {
    content = content.replace('</project>', `  <dependencies>\n${block}\n  </dependencies>\n</project>`);
  } else { return { error: 'Could not find insertion point in pom.xml' }; }
  fs.writeFileSync(pomPath, content, 'utf8');
  return { action: 'added', groupId, artifactId, version };
}

function upsertPropertiesInPom(pomPath, properties) {
  let content = fs.readFileSync(pomPath, 'utf8');
  let propsBlock = parseXmlSection(content, 'properties');
  if (propsBlock === null) {
    const rendered = `  <properties>\n${Object.entries(properties).map(([k,v]) => xmlTag(k,v,4)).join('')}  </properties>\n`;
    if (content.includes('</version>')) content = content.replace('</version>', `</version>\n\n${rendered}`);
    else if (content.includes('</project>')) content = content.replace('</project>', rendered + '\n</project>');
  } else {
    for (const [key, value] of Object.entries(properties)) {
      const tagRe = new RegExp(`<${escapeRegex(key)}>\\s*[\\s\\S]*?\\s*</${escapeRegex(key)}>`);
      const tag = xmlTag(key, value, 4).trim();
      if (tagRe.test(propsBlock)) propsBlock = propsBlock.replace(tagRe, tag);
      else propsBlock += `\n${tag}`;
    }
    content = content.replace(/<properties>[\s\S]*?<\/properties>/, `<properties>\n${propsBlock.trim()}\n  </properties>`);
  }
  fs.writeFileSync(pomPath, content, 'utf8');
}

function upsertParentInPom(pomPath, parent) {
  let content = fs.readFileSync(pomPath, 'utf8');
  const block = `  <parent>\n${xmlTag('groupId',parent.groupId,4)}${xmlTag('artifactId',parent.artifactId,4)}${xmlTag('version',parent.version,4)}${xmlTag('relativePath',parent.relativePath,4)}  </parent>`;
  if (content.match(/<parent>[\s\S]*?<\/parent>/)) content = content.replace(/<parent>[\s\S]*?<\/parent>/, block.trim());
  else if (content.includes('</modelVersion>')) content = content.replace('</modelVersion>', `</modelVersion>\n\n${block}`);
  else return { error: 'Could not find insertion point in pom.xml' };
  fs.writeFileSync(pomPath, content, 'utf8');
  return { action: 'updated', parent };
}

function renderPluginBlock(plugin, indent = 6) {
  if (plugin.rawXml) return plugin.rawXml.trim().split('\n').map(l => `${' '.repeat(indent)}${l}`).join('\n');
  let xml = `${' '.repeat(indent)}<plugin>\n`;
  xml += xmlTag('groupId', plugin.groupId || 'org.apache.maven.plugins', indent + 2);
  xml += xmlTag('artifactId', plugin.artifactId, indent + 2);
  xml += xmlTag('version', plugin.version, indent + 2);
  xml += `${' '.repeat(indent)}</plugin>`;
  return xml;
}

function findPluginBlockRange(content, groupId, artifactId) {
  const re = /<plugin>([\s\S]*?)<\/plugin>/g;
  const gR = new RegExp(`<groupId>\\s*${escapeRegex(groupId)}\\s*</groupId>`);
  const aR = new RegExp(`<artifactId>\\s*${escapeRegex(artifactId)}\\s*</artifactId>`);
  let m;
  while ((m = re.exec(content)) !== null) {
    const hasG = gR.test(m[1]) || (!m[1].includes('<groupId>') && groupId === 'org.apache.maven.plugins');
    if (hasG && aR.test(m[1])) return { start: m.index, end: m.index + m[0].length };
  }
  return null;
}

function upsertPluginInPom(pomPath, plugin) {
  let content = fs.readFileSync(pomPath, 'utf8');
  const groupId = plugin.groupId || 'org.apache.maven.plugins';
  const { artifactId } = plugin;
  if (!artifactId && !plugin.rawXml) return { error: 'Provide plugin artifactId or rawXml' };
  const block = renderPluginBlock({ ...plugin, groupId }, 6);
  const range = artifactId ? findPluginBlockRange(content, groupId, artifactId) : null;
  if (range) {
    content = content.slice(0, range.start) + block + content.slice(range.end);
    fs.writeFileSync(pomPath, content, 'utf8');
    return { action: 'updated', groupId, artifactId };
  }
  if (content.includes('</plugins>')) content = content.replace('</plugins>', `${block}\n    </plugins>`);
  else if (content.includes('</build>')) content = content.replace('</build>', `    <plugins>\n${block}\n    </plugins>\n  </build>`);
  else if (content.includes('</project>')) content = content.replace('</project>', `  <build>\n    <plugins>\n${block}\n    </plugins>\n  </build>\n</project>`);
  else return { error: 'Could not find insertion point in pom.xml' };
  fs.writeFileSync(pomPath, content, 'utf8');
  return { action: 'added', groupId, artifactId };
}

/* ── SPRING SCAFFOLDING HELPERS ── */
function toPascalCase(v) { return String(v||'').replace(/[^a-zA-Z0-9]+/g,' ').trim().split(/\s+/).filter(Boolean).map(p=>p.charAt(0).toUpperCase()+p.slice(1)).join(''); }
function toCamelCase(v) { const p = toPascalCase(v); return p ? p.charAt(0).toLowerCase()+p.slice(1) : ''; }
function toKebabCase(v) { return String(v||'').replace(/([a-z0-9])([A-Z])/g,'$1-$2').replace(/[^a-zA-Z0-9]+/g,'-').replace(/^-+|-+$/g,'').toLowerCase(); }
function pluralizeKebab(v) { const k = toKebabCase(v); return k.endsWith('s') ? k : `${k}s`; }
function isValidJavaIdentifier(v) { return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(v); }
function isValidPackageName(v) { return /^[a-zA-Z_$][a-zA-Z0-9_$]*(\.[a-zA-Z_$][a-zA-Z0-9_$]*)*$/.test(v); }

function sanitizePackageName(v) {
  const cleaned = String(v||'com.example.demo').toLowerCase().replace(/[^a-z0-9_.]+/g,'.').replace(/\.+/g,'.').replace(/^\.+|\.+$/g,'');
  const parts = cleaned.split('.').filter(Boolean).map(p => /^[a-z_$]/.test(p) ? p : `app${p}`);
  const pkg = parts.join('.') || 'com.example.demo';
  return isValidPackageName(pkg) ? pkg : 'com.example.demo';
}

function javaPackageDir(projectPath, packageName, suffix='') { return path.join(projectPath,'src','main','java',packageName.replace(/\./g,path.sep),suffix); }
function javaTestPackageDir(projectPath, packageName) { return path.join(projectPath,'src','test','java',packageName.replace(/\./g,path.sep)); }
function writeTextFile(filePath, content) { fs.mkdirSync(path.dirname(filePath),{recursive:true}); fs.writeFileSync(filePath,content,'utf8'); return filePath; }

function normalizeDependencies(dependencies) {
  if (!Array.isArray(dependencies)) return [];
  return dependencies.map(dep => {
    if (typeof dep === 'string') { const p = dep.split(':'); return { groupId:p[0], artifactId:p[1], version:p[2], scope:p[3] }; }
    return dep;
  }).filter(dep => dep && (dep.rawXml || (dep.groupId && dep.artifactId)));
}

function normalizePlugins(plugins) { return Array.isArray(plugins) ? plugins.filter(p => p && (p.rawXml || p.artifactId)) : []; }

function renderPropertiesBlock(properties) {
  const entries = Object.entries(properties||{});
  if (!entries.length) return '';
  return `\n  <properties>\n${entries.map(([k,v])=>xmlTag(k,v,4)).join('')}  </properties>\n`;
}

function renderSpringPom({ groupId, artifactId, version, packaging, appName, description, parent, properties, dependencies, plugins }) {
  const depXml = normalizeDependencies(dependencies).map(d=>renderDependencyBlock(d,4)).join('\n');
  const pluginXml = normalizePlugins(plugins).map(p=>renderPluginBlock(p,6)).join('\n');
  const parentXml = parent ? `\n  <parent>\n${xmlTag('groupId',parent.groupId,4)}${xmlTag('artifactId',parent.artifactId,4)}${xmlTag('version',parent.version,4)}${xmlTag('relativePath',parent.relativePath,4)}  </parent>\n` : '';
  const buildXml = pluginXml ? `\n  <build>\n    <plugins>\n${pluginXml}\n    </plugins>\n  </build>\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0"\n         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"\n         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">\n  <modelVersion>4.0.0</modelVersion>\n${parentXml}\n  <groupId>${xmlEscape(groupId)}</groupId>\n  <artifactId>${xmlEscape(artifactId)}</artifactId>\n  <version>${xmlEscape(version)}</version>\n${packaging?`  <packaging>${xmlEscape(packaging)}</packaging>\n`:''}  <name>${xmlEscape(appName)}</name>\n  <description>${xmlEscape(description||'Generated Maven application')}</description>\n${renderPropertiesBlock(properties)}\n  <dependencies>\n${depXml}\n  </dependencies>\n${buildXml}</project>\n`;
}

function normalizeFields(fields) {
  const source = Array.isArray(fields) && fields.length ? fields : [{ name:'name', type:'String', required:true },{ name:'description', type:'String' }];
  const normalized = [];
  for (const field of source) {
    const name = toCamelCase(field.name);
    const type = String(field.type||'String').trim();
    if (!isValidJavaIdentifier(name)) throw new Error(`Invalid field name '${field.name}'`);
    if (name === 'id') continue;
    normalized.push({ name, type, required: Boolean(field.required), unique: Boolean(field.unique) });
  }
  return normalized;
}

function importsForTypes(fields) {
  const imports = new Set();
  for (const f of fields) {
    if (f.type.includes('BigDecimal')) imports.add('java.math.BigDecimal');
    if (f.type.includes('LocalDateTime')) imports.add('java.time.LocalDateTime');
    if (f.type.includes('LocalDate')) imports.add('java.time.LocalDate');
    if (f.type.includes('UUID')) imports.add('java.util.UUID');
  }
  return [...imports].sort();
}

function renderFieldAccessors(fields) {
  return fields.map(f => {
    const m = toPascalCase(f.name);
    return `\n    public ${f.type} get${m}() {\n        return ${f.name};\n    }\n\n    public void set${m}(${f.type} ${f.name}) {\n        this.${f.name} = ${f.name};\n    }`;
  }).join('\n');
}

function renderEntity(packageName, entityName, fields) {
  const imports = ['jakarta.persistence.Column','jakarta.persistence.Entity','jakarta.persistence.GeneratedValue','jakarta.persistence.GenerationType','jakarta.persistence.Id','jakarta.persistence.Table',...importsForTypes(fields)].map(i=>`import ${i};`).join('\n');
  const tableName = toKebabCase(entityName).replace(/-/g,'_');
  const declarations = fields.map(f => {
    const cols = [];
    if (f.required) cols.push('nullable = false');
    if (f.unique) cols.push('unique = true');
    const col = cols.length ? `\n    @Column(${cols.join(', ')})` : '';
    return `${col}\n    private ${f.type} ${f.name};`;
  }).join('\n\n');
  return `package ${packageName}.entity;\n\n${imports}\n\n@Entity\n@Table(name = "${tableName}")\npublic class ${entityName} {\n\n    @Id\n    @GeneratedValue(strategy = GenerationType.IDENTITY)\n    private Long id;\n\n${declarations}\n\n    public Long getId() {\n        return id;\n    }\n\n    public void setId(Long id) {\n        this.id = id;\n    }\n${renderFieldAccessors(fields)}\n}\n`;
}

function renderRequestDto(packageName, entityName, fields) {
  const valImport = fields.some(f=>f.required) ? 'import jakarta.validation.constraints.NotBlank;\nimport jakarta.validation.constraints.NotNull;\n' : '';
  const typeImports = importsForTypes(fields).map(i=>`import ${i};\n`).join('');
  const declarations = fields.map(f => { let a=''; if(f.required) a=f.type==='String'?'    @NotBlank\n':'    @NotNull\n'; return `${a}    private ${f.type} ${f.name};`; }).join('\n\n');
  return `package ${packageName}.dto;\n\n${valImport}${typeImports}\npublic class ${entityName}Request {\n\n${declarations}\n${renderFieldAccessors(fields)}\n}\n`;
}

function renderResponseDto(packageName, entityName, fields) {
  const typeImports = importsForTypes(fields).map(i=>`import ${i};\n`).join('');
  const declarations = fields.map(f=>`    private ${f.type} ${f.name};`).join('\n\n');
  return `package ${packageName}.dto;\n\n${typeImports}\npublic class ${entityName}Response {\n\n    private Long id;\n\n${declarations}\n\n    public Long getId() {\n        return id;\n    }\n\n    public void setId(Long id) {\n        this.id = id;\n    }\n${renderFieldAccessors(fields)}\n}\n`;
}

function renderRepository(packageName, entityName) {
  return `package ${packageName}.repository;\n\nimport ${packageName}.entity.${entityName};\nimport org.springframework.data.jpa.repository.JpaRepository;\n\npublic interface ${entityName}Repository extends JpaRepository<${entityName}, Long> {\n}\n`;
}

function renderService(packageName, entityName, fields) {
  const v = toCamelCase(entityName);
  const fa = fields.map(f=>`        ${v}.set${toPascalCase(f.name)}(request.get${toPascalCase(f.name)}());`).join('\n');
  const ra = fields.map(f=>`        response.set${toPascalCase(f.name)}(${v}.get${toPascalCase(f.name)}());`).join('\n');
  return `package ${packageName}.service;\n\nimport ${packageName}.dto.${entityName}Request;\nimport ${packageName}.dto.${entityName}Response;\nimport ${packageName}.entity.${entityName};\nimport ${packageName}.repository.${entityName}Repository;\nimport java.util.List;\nimport org.springframework.http.HttpStatus;\nimport org.springframework.stereotype.Service;\nimport org.springframework.transaction.annotation.Transactional;\nimport org.springframework.web.server.ResponseStatusException;\n\n@Service\n@Transactional\npublic class ${entityName}Service {\n\n    private final ${entityName}Repository repository;\n\n    public ${entityName}Service(${entityName}Repository repository) {\n        this.repository = repository;\n    }\n\n    @Transactional(readOnly = true)\n    public List<${entityName}Response> findAll() {\n        return repository.findAll().stream().map(this::toResponse).toList();\n    }\n\n    @Transactional(readOnly = true)\n    public ${entityName}Response findById(Long id) {\n        return toResponse(findEntity(id));\n    }\n\n    public ${entityName}Response create(${entityName}Request request) {\n        ${entityName} ${v} = new ${entityName}();\n${fa}\n        return toResponse(repository.save(${v}));\n    }\n\n    public ${entityName}Response update(Long id, ${entityName}Request request) {\n        ${entityName} ${v} = findEntity(id);\n${fa}\n        return toResponse(repository.save(${v}));\n    }\n\n    public void delete(Long id) {\n        repository.delete(findEntity(id));\n    }\n\n    private ${entityName} findEntity(Long id) {\n        return repository.findById(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "${entityName} not found"));\n    }\n\n    private ${entityName}Response toResponse(${entityName} ${v}) {\n        ${entityName}Response response = new ${entityName}Response();\n        response.setId(${v}.getId());\n${ra}\n        return response;\n    }\n}\n`;
}

function renderController(packageName, entityName, resourcePath) {
  return `package ${packageName}.controller;\n\nimport ${packageName}.dto.${entityName}Request;\nimport ${packageName}.dto.${entityName}Response;\nimport ${packageName}.service.${entityName}Service;\nimport jakarta.validation.Valid;\nimport java.net.URI;\nimport java.util.List;\nimport org.springframework.http.ResponseEntity;\nimport org.springframework.web.bind.annotation.*;\n\n@RestController\n@RequestMapping("/api/${resourcePath}")\npublic class ${entityName}Controller {\n\n    private final ${entityName}Service service;\n\n    public ${entityName}Controller(${entityName}Service service) {\n        this.service = service;\n    }\n\n    @GetMapping\n    public List<${entityName}Response> findAll() { return service.findAll(); }\n\n    @GetMapping("/{id}")\n    public ${entityName}Response findById(@PathVariable Long id) { return service.findById(id); }\n\n    @PostMapping\n    public ResponseEntity<${entityName}Response> create(@Valid @RequestBody ${entityName}Request request) {\n        ${entityName}Response created = service.create(request);\n        return ResponseEntity.created(URI.create("/api/${resourcePath}/" + created.getId())).body(created);\n    }\n\n    @PutMapping("/{id}")\n    public ${entityName}Response update(@PathVariable Long id, @Valid @RequestBody ${entityName}Request request) { return service.update(id, request); }\n\n    @DeleteMapping("/{id}")\n    public ResponseEntity<Void> delete(@PathVariable Long id) { service.delete(id); return ResponseEntity.noContent().build(); }\n}\n`;
}

/* ── FILE TREE ── */
function buildProjectTree(rootDir, currentDir) {
  currentDir = currentDir || rootDir;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  const children = [];
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith('.')) continue;
    if (entry.isDirectory() && (name === 'node_modules' || name === 'target')) continue;
    const fullPath = path.join(currentDir, name);
    if (entry.isDirectory()) {
      children.push({ name, type: 'directory', path: path.relative(rootDir, fullPath), children: buildProjectTree(rootDir, fullPath) });
    } else {
      children.push({ name, type: 'file', path: path.relative(rootDir, fullPath), size: fs.statSync(fullPath).size });
    }
  }
  children.sort((a, b) => { if (a.type !== b.type) return a.type === 'directory' ? -1 : 1; return a.name.localeCompare(b.name); });
  return children;
}

function walkJava(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.java')) {
        const rel = path.relative(dir, full);
        results.push({ className: entry.name.replace(/\.java$/, ''), packageName: path.dirname(rel).replace(/[\\\/]/g, '.'), relativePath: rel, absolutePath: path.resolve(full), size: fs.statSync(full).size });
      }
    }
  };
  walk(dir);
  return results;
}

/* ── API HIT COUNTS ── */
const apiHitCounts = {
  'maven_health': 0, 'maven_projects': 0, 'maven_rescan': 0, 'maven_tree': 0,
  'maven_classes': 0, 'maven_class_read': 0, 'maven_class_create': 0, 'maven_class_update': 0, 'maven_class_patch': 0,
  'maven_file_search': 0, 'maven_pom': 0, 'maven_properties': 0, 'maven_parent': 0,
  'maven_dependency_add': 0, 'maven_dependencies_add': 0, 'maven_dependencies_list': 0,
  'maven_plugins': 0, 'maven_plugin_add': 0,
  'maven_resource_create': 0, 'maven_resource_read': 0, 'maven_resource_update': 0, 'maven_resource_patch': 0, 'maven_resources_list': 0,
  'maven_create': 0, 'spring_create': 0, 'spring_crud': 0,
  'maven_build': 0, 'maven_artifact': 0, 'maven_project_details': 0
};

/* ── HANDLERS ── */
async function mavenHealth() {
  const reqs = await checkRequirements();
  return { status: 'UP', version: '1.0', type: 'java-maven-spring-agent', baseDir: BASE_DIR, projectCount: projects.size, projects: [...projects.keys()], requirements: reqs };
}

function mavenProjects() {
  apiHitCounts['maven_projects']++;
  const list = [];
  for (const [name, info] of projects) list.push({ name, ...info });
  return { count: list.length, projects: list };
}

function mavenRescan() {
  apiHitCounts['maven_rescan']++;
  projects.clear();
  scanExistingProjects();
  return { message: 'Rescanned for Maven projects', projectCount: projects.size, projects: [...projects.keys()] };
}

function mavenTree(args = {}) {
  apiHitCounts['maven_tree']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  if (!fs.existsSync(project.path)) throw new Error(`Project directory not found: ${project.path}`);
  const tree = buildProjectTree(project.path);
  return { message: 'Project tree read successfully', projectName, rootPath: path.resolve(project.path), tree };
}

function mavenClasses(args = {}) {
  apiHitCounts['maven_classes']++;
  const { projectName, type = 'main' } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const mainDir = path.join(project.path, 'src', 'main', 'java');
  const testDir = path.join(project.path, 'src', 'test', 'java');
  const response = { projectName, classes: {} };
  if (type === 'main' || type === 'both') response.classes.main = walkJava(mainDir);
  if (type === 'test' || type === 'both') response.classes.test = walkJava(testDir);
  response.totalCount = Object.values(response.classes).reduce((s, arr) => s + arr.length, 0);
  return response;
}

function mavenClassRead(args = {}) {
  apiHitCounts['maven_class_read']++;
  const { projectName, packageName, className } = args;
  if (!projectName || !packageName || !className) throw new Error('Provide projectName, packageName, className');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const classFile = path.join(project.path, 'src', 'main', 'java', packageName.replace(/\./g, path.sep), `${className}.java`);
  if (!fs.existsSync(classFile)) throw new Error(`Class '${className}.java' not found in package '${packageName}'`);
  const stat = fs.statSync(classFile);
  return { projectName, packageName, className, classFile, code: fs.readFileSync(classFile, 'utf8'), size: stat.size, lastModified: stat.mtime.toISOString() };
}

function mavenClassWrite(args = {}, mode = 'create') {
  apiHitCounts[mode === 'create' ? 'maven_class_create' : 'maven_class_update']++;
  const { projectName, packageName, className, code } = args;
  if (!projectName || !packageName || !className) throw new Error('Provide projectName, packageName, className');
  if (!code || typeof code !== 'string') throw new Error('Provide code');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const classDir = path.join(project.path, 'src', 'main', 'java', packageName.replace(/\./g, path.sep));
  const classFile = path.join(classDir, `${className}.java`);
  const overwritten = fs.existsSync(classFile);
  fs.mkdirSync(classDir, { recursive: true });
  fs.writeFileSync(classFile, code, 'utf8');
  return { message: `Class '${className}' ${overwritten ? 'updated' : 'created'} successfully`, overwritten, classFile, packageName, className, projectName };
}

function mavenClassPatch(args = {}) {
  apiHitCounts['maven_class_patch']++;
  const { projectName, packageName, className } = args;
  if (!projectName || !packageName || !className) throw new Error('Provide projectName, packageName, className');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const classFile = path.join(project.path, 'src', 'main', 'java', packageName.replace(/\./g, path.sep), `${className}.java`);
  if (!fs.existsSync(classFile)) throw new Error(`Class '${className}.java' not found`);
  let code = fs.readFileSync(classFile, 'utf8');
  let replacementsList = [];
  if (args.targetContent !== undefined && args.replacementContent !== undefined) replacementsList.push({ targetContent: args.targetContent, replacementContent: args.replacementContent });
  else if (Array.isArray(args.replacements)) replacementsList = args.replacements;
  if (!replacementsList.length) throw new Error('Provide targetContent+replacementContent or replacements array');
  for (let i = 0; i < replacementsList.length; i++) {
    const { targetContent, replacementContent } = replacementsList[i];
    const occurrences = code.split(targetContent).length - 1;
    if (occurrences === 0) throw new Error(`Target content not found: "${targetContent.substring(0, 80)}"`);
    if (occurrences > 1) throw new Error(`Target content not unique (${occurrences} occurrences): "${targetContent.substring(0, 80)}"`);
    code = code.replace(targetContent, replacementContent);
  }
  fs.writeFileSync(classFile, code, 'utf8');
  return { message: `Class '${className}' patched successfully`, classFile, replacementsApplied: replacementsList.length };
}

function mavenFileSearch(args = {}) {
  apiHitCounts['maven_file_search']++;
  const { projectName, q } = args;
  if (!projectName || !q) throw new Error('Provide projectName and q');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const results = [];
  const searchInDir = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) searchInDir(full);
      else if (entry.name.endsWith('.java')) {
        const content = fs.readFileSync(full, 'utf8');
        if (content.includes(q)) results.push({ file: full, relativePath: path.relative(project.path, full), className: entry.name.replace(/\.java$/, '') });
      }
    }
  };
  searchInDir(path.join(project.path, 'src', 'main', 'java'));
  searchInDir(path.join(project.path, 'src', 'test', 'java'));
  return { projectName, query: q, resultCount: results.length, results };
}

function mavenPom(args = {}) {
  apiHitCounts['maven_pom']++;
  const { projectName, raw } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found in project '${projectName}'`);
  return { projectName, pomPath, summary: parsePomSummary(pomPath), rawXml: raw ? fs.readFileSync(pomPath, 'utf8') : undefined };
}

function mavenProperties(args = {}) {
  apiHitCounts['maven_properties']++;
  const { projectName, properties } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!properties || typeof properties !== 'object') throw new Error('Provide properties object');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found`);
  upsertPropertiesInPom(pomPath, properties);
  return { message: 'POM properties updated', projectName, properties: parsePomSummary(pomPath).properties };
}

function mavenParent(args = {}) {
  apiHitCounts['maven_parent']++;
  const { projectName, groupId, artifactId, version, relativePath } = args;
  if (!projectName || !groupId || !artifactId || !version) throw new Error('Provide projectName, groupId, artifactId, version');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found`);
  const result = upsertParentInPom(pomPath, { groupId, artifactId, version, relativePath });
  if (result && result.error) throw new Error(result.error);
  return { message: 'POM parent updated', projectName, parent: parsePomSummary(pomPath).parent };
}

function mavenDependencyAdd(args = {}) {
  apiHitCounts['maven_dependency_add']++;
  const { projectName, groupId, artifactId, version, scope, rawXml } = args;
  if (!projectName || !groupId || !artifactId) throw new Error('Provide projectName, groupId, artifactId');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found`);
  const result = addDependencyToPom(pomPath, groupId, artifactId, version || null, scope || null, { rawXml });
  if (result.error) throw new Error(result.error);
  return { message: `Dependency ${result.action}: ${groupId}:${artifactId}`, projectName, ...result };
}

function mavenDependenciesAdd(args = {}) {
  apiHitCounts['maven_dependencies_add']++;
  const { projectName, dependencies } = args;
  if (!projectName) throw new Error('Provide projectName');
  const deps = normalizeDependencies(dependencies);
  if (!deps.length) throw new Error('Provide dependencies array');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found`);
  const results = deps.map(dep => addDependencyToPom(pomPath, dep.groupId, dep.artifactId, dep.version || null, dep.scope || null, dep));
  return { message: 'Dependencies processed', projectName, results, dependencies: parseDependencies(pomPath) };
}

async function mavenDependenciesList(args = {}) {
  apiHitCounts['maven_dependencies_list']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found`);
  return { projectName, pomDependencies: parseDependencies(pomPath), count: parseDependencies(pomPath).length };
}

function mavenPlugins(args = {}) {
  apiHitCounts['maven_plugins']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found`);
  const plugins = parsePlugins(pomPath);
  return { projectName, count: plugins.length, plugins };
}

function mavenPluginAdd(args = {}) {
  apiHitCounts['maven_plugin_add']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!args.rawXml && !args.artifactId) throw new Error('Provide artifactId or rawXml');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  if (!fs.existsSync(pomPath)) throw new Error(`pom.xml not found`);
  const result = upsertPluginInPom(pomPath, args);
  if (result.error) throw new Error(result.error);
  return { message: `Plugin ${result.action}`, projectName, ...result, plugins: parsePlugins(pomPath) };
}

function mavenResourceWrite(args = {}, mode = 'create') {
  apiHitCounts[mode === 'create' ? 'maven_resource_create' : 'maven_resource_update']++;
  const { projectName, filePath: queryFilePath, content } = args;
  if (!projectName || !queryFilePath) throw new Error('Provide projectName and filePath');
  if (content === undefined || content === null) throw new Error('Provide content');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const resourcesDir = path.join(project.path, 'src', 'main', 'resources');
  const fullFilePath = path.join(resourcesDir, queryFilePath);
  if (!path.resolve(fullFilePath).startsWith(path.resolve(resourcesDir))) throw new Error('Path traversal not allowed');
  if (mode === 'update' && !fs.existsSync(fullFilePath)) throw new Error(`Resource file '${queryFilePath}' not found`);
  fs.mkdirSync(path.dirname(fullFilePath), { recursive: true });
  const exists = fs.existsSync(fullFilePath);
  fs.writeFileSync(fullFilePath, content, 'utf8');
  return { message: exists ? 'Resource file updated' : 'Resource file created', projectName, filePath: queryFilePath, absolutePath: path.resolve(fullFilePath), action: exists ? 'updated' : 'created' };
}

function mavenResourceRead(args = {}) {
  apiHitCounts['maven_resource_read']++;
  const { projectName, filePath: queryFilePath } = args;
  if (!projectName || !queryFilePath) throw new Error('Provide projectName and filePath');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const resourcesDir = path.join(project.path, 'src', 'main', 'resources');
  const fullFilePath = path.join(resourcesDir, queryFilePath);
  if (!path.resolve(fullFilePath).startsWith(path.resolve(resourcesDir))) throw new Error('Path traversal not allowed');
  if (!fs.existsSync(fullFilePath)) throw new Error(`Resource file '${queryFilePath}' not found`);
  const stat = fs.statSync(fullFilePath);
  return { projectName, filePath: queryFilePath, absolutePath: path.resolve(fullFilePath), content: fs.readFileSync(fullFilePath, 'utf8'), size: stat.size };
}

function mavenResourcePatch(args = {}) {
  apiHitCounts['maven_resource_patch']++;
  const { projectName, filePath: queryFilePath } = args;
  if (!projectName || !queryFilePath) throw new Error('Provide projectName and filePath');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const resourcesDir = path.join(project.path, 'src', 'main', 'resources');
  const fullFilePath = path.join(resourcesDir, queryFilePath);
  if (!path.resolve(fullFilePath).startsWith(path.resolve(resourcesDir))) throw new Error('Path traversal not allowed');
  if (!fs.existsSync(fullFilePath)) throw new Error(`Resource file '${queryFilePath}' not found`);
  let content = fs.readFileSync(fullFilePath, 'utf8');
  let replacementsList = [];
  if (args.targetContent !== undefined && args.replacementContent !== undefined) replacementsList.push({ targetContent: args.targetContent, replacementContent: args.replacementContent });
  else if (Array.isArray(args.replacements)) replacementsList = args.replacements;
  if (!replacementsList.length) throw new Error('Provide targetContent+replacementContent or replacements array');
  for (const { targetContent, replacementContent } of replacementsList) {
    const occ = content.split(targetContent).length - 1;
    if (occ === 0) throw new Error(`Target content not found: "${targetContent.substring(0, 80)}"`);
    if (occ > 1) throw new Error(`Target content not unique (${occ} occurrences)`);
    content = content.replace(targetContent, replacementContent);
  }
  fs.writeFileSync(fullFilePath, content, 'utf8');
  return { message: `Resource file '${queryFilePath}' patched`, projectName, filePath: queryFilePath, replacementsApplied: replacementsList.length };
}

function mavenResourcesList(args = {}) {
  apiHitCounts['maven_resources_list']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const resourcesDir = path.join(project.path, 'src', 'main', 'resources');
  if (!fs.existsSync(resourcesDir)) return { projectName, exists: false, files: [] };
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else { const stat = fs.statSync(full); files.push({ name: entry.name, relativePath: path.relative(resourcesDir, full), absolutePath: path.resolve(full), size: stat.size }); }
    }
  };
  walk(resourcesDir);
  return { projectName, resourcesDir: path.resolve(resourcesDir), fileCount: files.length, files };
}

async function mavenCreate(args = {}) {
  apiHitCounts['maven_create']++;
  const { groupId, artifactId, version = '1.0-SNAPSHOT', archetypeGroupId = 'org.apache.maven.archetypes', archetypeArtifactId = 'maven-archetype-quickstart', archetypeVersion = '1.4', javaVersion = '17' } = args;
  if (!groupId || !artifactId) throw new Error('Provide groupId and artifactId');
  const reqs = await checkRequirements(parseInt(javaVersion, 10) || 17);
  if (!reqs.ok) throw new Error(reqs.error);
  if (projects.has(artifactId)) throw new Error(`Project '${artifactId}' already exists`);
  const projectPath = path.join(BASE_DIR, artifactId);
  if (fs.existsSync(projectPath)) throw new Error(`Directory '${artifactId}' already exists on disk`);
  const mvnCmd = `mvn archetype:generate -DgroupId=${groupId} -DartifactId=${artifactId} -Dversion=${version} -DarchetypeGroupId=${archetypeGroupId} -DarchetypeArtifactId=${archetypeArtifactId} -DarchetypeVersion=${archetypeVersion} -DinteractiveMode=false`;
  const output = await execPromise(mvnCmd, { cwd: BASE_DIR, timeout: 120000 });
  const pomPath = path.join(projectPath, 'pom.xml');
  if (fs.existsSync(pomPath)) {
    let pomContent = fs.readFileSync(pomPath, 'utf8');
    if (!pomContent.includes('maven.compiler.source')) {
      const propsBlock = `  <properties>\n    <maven.compiler.source>${javaVersion}</maven.compiler.source>\n    <maven.compiler.target>${javaVersion}</maven.compiler.target>\n    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>\n  </properties>`;
      if (pomContent.includes('</project>')) pomContent = pomContent.replace('</project>', propsBlock + '\n</project>');
      fs.writeFileSync(pomPath, pomContent, 'utf8');
    }
  }
  projects.set(artifactId, { name: artifactId, path: projectPath, groupId, artifactId, createdAt: new Date().toISOString() });
  saveProjects();
  return { message: `Project '${artifactId}' created successfully`, project: projects.get(artifactId), mavenOutput: output.substring(Math.max(0, output.length - 500)) };
}

async function springCreate(args = {}) {
  apiHitCounts['spring_create']++;
  const { groupId, artifactId, version = '0.0.1-SNAPSHOT', packaging, properties = {}, dependencies, plugins, applicationProperties = {} } = args;
  if (!groupId || !artifactId) throw new Error('Provide groupId and artifactId');
  if (!/^[A-Za-z0-9_.-]+$/.test(artifactId)) throw new Error('artifactId may only contain letters, numbers, dot, underscore, hyphen');
  const parent = args.parent || { groupId: 'org.springframework.boot', artifactId: 'spring-boot-starter-parent', version: '3.3.5', relativePath: '' };
  const targetJava = properties['java.version'] ? parseInt(properties['java.version'], 10) : 17;
  const reqs = await checkRequirements(targetJava);
  if (!reqs.ok) throw new Error(reqs.error);
  if (projects.has(artifactId)) throw new Error(`Project '${artifactId}' already exists`);
  const projectPath = path.join(BASE_DIR, artifactId);
  if (fs.existsSync(projectPath)) throw new Error(`Directory '${artifactId}' already exists on disk`);
  const packageName = sanitizePackageName(args.packageName || `${groupId}.${artifactId}`);
  const appName = toPascalCase(args.appName || artifactId) || 'Application';
  const applicationClass = appName.endsWith('Application') ? appName : `${appName}Application`;
  const normalizedDeps = normalizeDependencies(dependencies);
  const normalizedPlugins = normalizePlugins(plugins);
  fs.mkdirSync(projectPath, { recursive: true });
  const files = [];
  files.push(writeTextFile(path.join(projectPath, 'pom.xml'), renderSpringPom({ groupId, artifactId, version, packaging, appName, description: args.description, parent, properties, dependencies: normalizedDeps, plugins: normalizedPlugins })));
  files.push(writeTextFile(path.join(javaPackageDir(projectPath, packageName), `${applicationClass}.java`), `package ${packageName};\n\nimport org.springframework.boot.SpringApplication;\nimport org.springframework.boot.autoconfigure.SpringBootApplication;\n\n@SpringBootApplication\npublic class ${applicationClass} {\n\n    public static void main(String[] args) {\n        SpringApplication.run(${applicationClass}.class, args);\n    }\n}\n`));
  files.push(writeTextFile(path.join(javaPackageDir(projectPath, packageName, 'controller'), 'HealthController.java'), `package ${packageName}.controller;\n\nimport java.util.Map;\nimport org.springframework.web.bind.annotation.GetMapping;\nimport org.springframework.web.bind.annotation.RestController;\n\n@RestController\npublic class HealthController {\n\n    @GetMapping("/api/health")\n    public Map<String, String> health() {\n        return Map.of("status", "UP");\n    }\n}\n`));
  files.push(writeTextFile(path.join(projectPath, 'src', 'main', 'resources', 'application.properties'), typeof applicationProperties === 'string' ? applicationProperties : Object.entries(applicationProperties).map(([k,v]) => `${k}=${v}`).join('\n') + '\n'));
  files.push(writeTextFile(path.join(javaTestPackageDir(projectPath, packageName), `${applicationClass}Tests.java`), `package ${packageName};\n\nimport org.junit.jupiter.api.Test;\nimport org.springframework.boot.test.context.SpringBootTest;\n\n@SpringBootTest\nclass ${applicationClass}Tests {\n\n    @Test\n    void contextLoads() {\n    }\n}\n`));
  files.push(writeTextFile(path.join(projectPath, '.gitignore'), `target/\n*.log\n.idea/\n*.iml\n.vscode/\n.DS_Store\n`));
  projects.set(artifactId, { name: artifactId, path: projectPath, groupId, artifactId, packageName, type: 'spring-boot', createdAt: new Date().toISOString() });
  saveProjects();
  return { message: `Spring Boot project '${artifactId}' created successfully`, project: projects.get(artifactId), applicationClass: `${packageName}.${applicationClass}`, files };
}

async function springCrud(args = {}) {
  apiHitCounts['spring_crud']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const reqs = await checkRequirements();
  if (!reqs.ok) throw new Error(reqs.error);
  const entityName = toPascalCase(args.resourceName);
  if (!entityName || !isValidJavaIdentifier(entityName)) throw new Error('Provide a valid resourceName');
  const project = projects.get(projectName);
  const packageName = sanitizePackageName(args.packageName || project.packageName || project.groupId || 'com.example.demo');
  const resourcePath = args.path ? toKebabCase(args.path) : pluralizeKebab(entityName);
  let fields;
  try { fields = normalizeFields(args.fields); } catch (e) { throw new Error(e.message); }
  const fileDefs = [
    { file: path.join(javaPackageDir(project.path, packageName, 'entity'), `${entityName}.java`), content: renderEntity(packageName, entityName, fields) },
    { file: path.join(javaPackageDir(project.path, packageName, 'dto'), `${entityName}Request.java`), content: renderRequestDto(packageName, entityName, fields) },
    { file: path.join(javaPackageDir(project.path, packageName, 'dto'), `${entityName}Response.java`), content: renderResponseDto(packageName, entityName, fields) },
    { file: path.join(javaPackageDir(project.path, packageName, 'repository'), `${entityName}Repository.java`), content: renderRepository(packageName, entityName) },
    { file: path.join(javaPackageDir(project.path, packageName, 'service'), `${entityName}Service.java`), content: renderService(packageName, entityName, fields) },
    { file: path.join(javaPackageDir(project.path, packageName, 'controller'), `${entityName}Controller.java`), content: renderController(packageName, entityName, resourcePath) }
  ];
  const written = fileDefs.map(({ file, content }) => { const overwritten = fs.existsSync(file); writeTextFile(file, content); return { file, overwritten }; });
  return { message: `CRUD resource '${entityName}' generated`, projectName, packageName, resourceName: entityName, endpoints: [`GET /api/${resourcePath}`, `GET /api/${resourcePath}/{id}`, `POST /api/${resourcePath}`, `PUT /api/${resourcePath}/{id}`, `DELETE /api/${resourcePath}/{id}`], fields, files: written };
}

async function mavenBuild(args = {}) {
  apiHitCounts['maven_build']++;
  const { projectName, skipTests } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const reqs = await checkRequirements();
  if (!reqs.ok) throw new Error(reqs.error);
  const skipFlag = skipTests ? ' -DskipTests' : '';
  let output = '', buildSuccess = false, fallbackError = '';
  try { output = await execPromise(`mvn package${skipFlag}`, { cwd: project.path, timeout: 300000 }); buildSuccess = output.includes('BUILD SUCCESS'); }
  catch (e) { output = e.stdout || ''; buildSuccess = false; fallbackError = e.message; }
  const targetDir = path.join(project.path, 'target');
  let jarFile = null;
  if (buildSuccess && fs.existsSync(targetDir)) {
    const f = fs.readdirSync(targetDir).find(f => f.endsWith('.jar') && !f.endsWith('-sources.jar'));
    if (f) jarFile = path.join(targetDir, f);
  }
  const errorLines = !buildSuccess ? (output.split('\n').filter(l => l.includes('[ERROR]') || l.includes('FAILURE')).slice(0, 10) || [fallbackError]) : [];
  project.lastBuild = { buildSuccess, errorSummary: errorLines.length ? errorLines : null, timestamp: new Date().toISOString() };
  projects.set(projectName, project);
  saveProjects();
  return { message: buildSuccess ? 'Build successful' : 'Build failed', projectName, buildSuccess, jarFile, errorSummary: errorLines.length ? errorLines : null, mavenOutput: output.substring(Math.max(0, output.length - 1000)) };
}

function mavenArtifact(args = {}) {
  apiHitCounts['maven_artifact']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const targetDir = path.join(project.path, 'target');
  if (!fs.existsSync(targetDir)) throw new Error('No target/ directory. Build the project first.');
  const jarFileName = fs.readdirSync(targetDir).find(f => f.endsWith('.jar') && !f.endsWith('-sources.jar'));
  if (!jarFileName) throw new Error('No JAR found. Build the project first.');
  const jarFilePath = path.join(targetDir, jarFileName);
  const stat = fs.statSync(jarFilePath);
  return { projectName, artifactName: jarFileName, jarAbsolutePath: path.resolve(jarFilePath), jarSize: stat.size, jarSizeKB: Math.round(stat.size / 1024), groupId: project.groupId, artifactId: project.artifactId };
}

function mavenProjectDetails(args = {}) {
  apiHitCounts['maven_project_details']++;
  const { projectName } = args;
  if (!projectName) throw new Error('Provide projectName');
  if (!projects.has(projectName)) throw new Error(`Project '${projectName}' does not exist`);
  const project = projects.get(projectName);
  const pomPath = path.join(project.path, 'pom.xml');
  const targetDir = path.join(project.path, 'target');
  let jarInfo = null;
  if (fs.existsSync(targetDir)) {
    const jf = fs.readdirSync(targetDir).find(f => f.endsWith('.jar') && !f.endsWith('-sources.jar'));
    if (jf) { const jp = path.join(targetDir, jf); const s = fs.statSync(jp); jarInfo = { name: jf, absolutePath: path.resolve(jp), size: s.size, sizeKB: Math.round(s.size / 1024) }; }
  }
  let pomInfo = {};
  if (fs.existsSync(pomPath)) { try { pomInfo = parsePomSummary(pomPath); } catch (e) { pomInfo = { error: e.message }; } }
  return {
    projectName,
    projectInfo: { name: project.name, absolutePath: path.resolve(project.path), groupId: project.groupId, artifactId: project.artifactId, packageName: project.packageName, type: project.type || 'maven', createdAt: project.createdAt },
    pomInfo: { path: path.resolve(pomPath), exists: fs.existsSync(pomPath), summary: pomInfo },
    sourceDirs: { mainJava: path.resolve(path.join(project.path, 'src', 'main', 'java')), testJava: path.resolve(path.join(project.path, 'src', 'test', 'java')) },
    buildArtifact: jarInfo,
    lastBuild: project.lastBuild || null
  };
}

/* ── AGENT DEFINITION ── */
const javaMavenAgent = {
  id: 'java-maven-spring',
  name: 'Java Maven Spring Connector',
  description: 'Create and manage Java Maven and Spring Boot projects: scaffold apps, generate CRUD resources, manage pom.xml, read/write Java classes, and build JARs.',
  enabled: true,
  tools: [
    { name: 'maven_health', description: 'Health check and Java/Maven requirement status.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'maven_insights', description: 'Return API hit counts.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'maven_projects', description: 'List all tracked Maven projects.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'maven_rescan', description: 'Rescan base directory for Maven projects.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'maven_tree', description: 'Get file/folder tree for a project.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_classes', description: 'List all Java source files in a project.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, type: { type: 'string', enum: ['main','test','both'] } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_class_read', description: 'Read a Java class source file.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, packageName: { type: 'string' }, className: { type: 'string' } }, required: ['projectName','packageName','className'], additionalProperties: true } },
    { name: 'maven_class_create', description: 'Create a Java class.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, packageName: { type: 'string' }, className: { type: 'string' }, code: { type: 'string' } }, required: ['projectName','packageName','className','code'], additionalProperties: true } },
    { name: 'maven_class_update', description: 'Overwrite a Java class.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, packageName: { type: 'string' }, className: { type: 'string' }, code: { type: 'string' } }, required: ['projectName','packageName','className','code'], additionalProperties: true } },
    { name: 'maven_class_patch', description: 'Patch a Java class via search-and-replace.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, packageName: { type: 'string' }, className: { type: 'string' }, targetContent: { type: 'string' }, replacementContent: { type: 'string' }, replacements: { type: 'array' } }, required: ['projectName','packageName','className'], additionalProperties: true } },
    { name: 'maven_file_search', description: 'Search text across Java source files.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, q: { type: 'string' } }, required: ['projectName','q'], additionalProperties: true } },
    { name: 'maven_pom', description: 'Read pom.xml summary.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, raw: { type: 'boolean' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_properties', description: 'Add/update POM properties.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, properties: { type: 'object' } }, required: ['projectName','properties'], additionalProperties: true } },
    { name: 'maven_parent', description: 'Set/update POM parent.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, groupId: { type: 'string' }, artifactId: { type: 'string' }, version: { type: 'string' }, relativePath: { type: 'string' } }, required: ['projectName','groupId','artifactId','version'], additionalProperties: true } },
    { name: 'maven_dependency_add', description: 'Add/update one dependency in pom.xml.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, groupId: { type: 'string' }, artifactId: { type: 'string' }, version: { type: 'string' }, scope: { type: 'string' } }, required: ['projectName','groupId','artifactId'], additionalProperties: true } },
    { name: 'maven_dependencies_add', description: 'Add/update multiple dependencies.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, dependencies: { type: 'array' } }, required: ['projectName','dependencies'], additionalProperties: true } },
    { name: 'maven_dependencies_list', description: 'List pom.xml dependencies.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_plugins', description: 'List build plugins.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_plugin_add', description: 'Add/update a build plugin.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, artifactId: { type: 'string' }, groupId: { type: 'string' }, version: { type: 'string' }, rawXml: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_resource_create', description: 'Create a file in src/main/resources.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string' }, content: { type: 'string' } }, required: ['projectName','filePath','content'], additionalProperties: true } },
    { name: 'maven_resource_read', description: 'Read a file from src/main/resources.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string' } }, required: ['projectName','filePath'], additionalProperties: true } },
    { name: 'maven_resource_update', description: 'Update a file in src/main/resources.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string' }, content: { type: 'string' } }, required: ['projectName','filePath','content'], additionalProperties: true } },
    { name: 'maven_resource_patch', description: 'Patch a resource file via search-and-replace.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, filePath: { type: 'string' }, targetContent: { type: 'string' }, replacementContent: { type: 'string' }, replacements: { type: 'array' } }, required: ['projectName','filePath'], additionalProperties: true } },
    { name: 'maven_resources_list', description: 'List all files in src/main/resources.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_create', description: 'Create a Maven project via archetype:generate.', inputSchema: { type: 'object', properties: { groupId: { type: 'string' }, artifactId: { type: 'string' }, version: { type: 'string' }, javaVersion: { type: 'string' } }, required: ['groupId','artifactId'], additionalProperties: true } },
    { name: 'spring_create', description: 'Scaffold a full Spring Boot Maven application.', inputSchema: { type: 'object', properties: { groupId: { type: 'string' }, artifactId: { type: 'string' }, packageName: { type: 'string' }, appName: { type: 'string' }, version: { type: 'string' }, parent: { type: 'object' }, properties: { type: 'object' }, dependencies: { type: 'array' }, plugins: { type: 'array' }, applicationProperties: { type: 'object' } }, required: ['groupId','artifactId'], additionalProperties: true } },
    { name: 'spring_crud', description: 'Generate entity/DTO/repository/service/controller CRUD for a resource.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, resourceName: { type: 'string' }, packageName: { type: 'string' }, path: { type: 'string' }, fields: { type: 'array' } }, required: ['projectName','resourceName'], additionalProperties: true } },
    { name: 'maven_build', description: 'Build the project with mvn package.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' }, skipTests: { type: 'boolean' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_artifact', description: 'Get JAR artifact path and metadata.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } },
    { name: 'maven_project_details', description: 'Get complete project details: POM, source dirs, JAR, last build.', inputSchema: { type: 'object', properties: { projectName: { type: 'string' } }, required: ['projectName'], additionalProperties: true } }
  ]
};

const handlers = {
  maven_health: mavenHealth,
  maven_insights: () => ({ apiHitCounts }),
  maven_projects: mavenProjects,
  maven_rescan: mavenRescan,
  maven_tree: mavenTree,
  maven_classes: mavenClasses,
  maven_class_read: mavenClassRead,
  maven_class_create: args => mavenClassWrite(args, 'create'),
  maven_class_update: args => mavenClassWrite(args, 'update'),
  maven_class_patch: mavenClassPatch,
  maven_file_search: mavenFileSearch,
  maven_pom: mavenPom,
  maven_properties: mavenProperties,
  maven_parent: mavenParent,
  maven_dependency_add: mavenDependencyAdd,
  maven_dependencies_add: mavenDependenciesAdd,
  maven_dependencies_list: mavenDependenciesList,
  maven_plugins: mavenPlugins,
  maven_plugin_add: mavenPluginAdd,
  maven_resource_create: args => mavenResourceWrite(args, 'create'),
  maven_resource_read: mavenResourceRead,
  maven_resource_update: args => mavenResourceWrite(args, 'update'),
  maven_resource_patch: mavenResourcePatch,
  maven_resources_list: mavenResourcesList,
  maven_create: mavenCreate,
  spring_create: springCreate,
  spring_crud: springCrud,
  maven_build: mavenBuild,
  maven_artifact: mavenArtifact,
  maven_project_details: mavenProjectDetails
};

if (!registry.get(javaMavenAgent.id)) registry.register(javaMavenAgent);

module.exports = { ...javaMavenAgent, handlers };
