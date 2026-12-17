'use strict';

const fs = require('fs');
const path = require('path');
const registry = require('./agentRegistry');

/* ── BINARY EXTENSION FILTER ── */

const BLOCKED_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx',
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp',
  'mp3', 'mp4', 'wav', 'avi', 'mkv', 'mov',
  'exe', 'dll', 'bin', 'iso', 'zip', 'rar', '7z'
]);

function isBinaryFile(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  return BLOCKED_EXTENSIONS.has(ext);
}

/* ── HELPERS ── */

function shouldExclude(folderName, excludeFolders) {
  if (folderName.startsWith('.')) return true;
  if (!excludeFolders || excludeFolders.length === 0) return false;
  return excludeFolders.includes(folderName.toLowerCase());
}

function resolveBaseDir(args) {
  const supplied = args.baseDir || args.base_dir;
  if (!supplied) return process.cwd();
  const resolved = path.resolve(supplied);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Invalid baseDir: ${supplied}`);
  }
  return resolved;
}

function isPathInsideBase(targetPath, baseDir) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + path.sep);
}

function findFilesByExtension(dir, extension, excludeFolders, results = []) {
  try {
    for (const file of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
          if (!shouldExclude(file, excludeFolders)) {
            findFilesByExtension(fullPath, extension, excludeFolders, results);
          }
        } else if (file.toLowerCase().endsWith('.' + extension.toLowerCase())) {
          results.push(fullPath);
        }
      } catch { /* skip unreadable entries */ }
    }
  } catch { /* skip unreadable dirs */ }
  return results;
}

function findFileByExactName(dir, filename, excludeFolders, results = []) {
  try {
    for (const file of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
          if (!shouldExclude(file, excludeFolders)) {
            findFileByExactName(fullPath, filename, excludeFolders, results);
          }
        } else if (file === filename) {
          results.push(fullPath);
        }
      } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return results;
}

function findTextInFiles(dir, searchText, excludeFolders, results = []) {
  try {
    for (const file of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
          if (!shouldExclude(file, excludeFolders)) {
            findTextInFiles(fullPath, searchText, excludeFolders, results);
          }
        } else {
          if (isBinaryFile(fullPath)) continue;
          try {
            const content = fs.readFileSync(fullPath, 'utf8');
            const lines = content.split(/\r?\n/);
            const lowerSearch = searchText.toLowerCase();
            const matches = [];
            lines.forEach((line, index) => {
              const foundIndex = line.toLowerCase().indexOf(lowerSearch);
              if (foundIndex !== -1) {
                let resultLine = line;
                if (line.length > 70) {
                  const start = Math.max(0, foundIndex - 35);
                  const end = Math.min(line.length, foundIndex + lowerSearch.length + 35);
                  resultLine = line.substring(start, end);
                }
                matches.push({ lineNumber: index + 1, line: resultLine });
              }
            });
            if (matches.length > 0) results.push({ file: fullPath, matches });
          } catch { /* skip unreadable file */ }
        }
      } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return results;
}

function browseDirectory(dirPath, baseDir) {
  const resolvedPath = path.resolve(dirPath);
  if (!isPathInsideBase(resolvedPath, baseDir)) {
    throw new Error('Directory is outside the base directory');
  }
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
    throw new Error('Directory does not exist');
  }
  const entries = fs.readdirSync(resolvedPath, { withFileTypes: true })
    .map(entry => ({
      name: entry.name,
      type: entry.isDirectory() ? 'folder' : 'file',
      path: path.join(resolvedPath, entry.name)
    }))
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  return { baseDir, currentDir: resolvedPath, entries };
}

/* ── API HIT COUNTS ── */

const apiHitCounts = {
  fe_health: 0, fe_insights: 0, fe_find_by_name: 0,
  fe_find_by_extension: 0, fe_search_text: 0, fe_read_file: 0, fe_browse: 0
};

/* ── HANDLERS ── */

function feHealth(args = {}) {
  const baseDir = args.baseDir || args.base_dir || process.cwd();
  return { status: 'UP', version: '1.0', type: 'file-explorer-agent', baseDir };
}

function feInsights() {
  return { apiHitCounts };
}

function feFindByName(args = {}) {
  apiHitCounts.fe_find_by_name++;
  const name = args.name;
  if (!name) throw new Error('Provide name (exact filename to search for)');
  const baseDir = resolveBaseDir(args);
  const excludeFolders = parseExcludeFolders(args.excludeFolder || args.exclude_folder);
  const files = findFileByExactName(baseDir, name, excludeFolders);
  return { count: files.length, files };
}

function feFindByExtension(args = {}) {
  apiHitCounts.fe_find_by_extension++;
  const type = args.type || args.extension;
  if (!type) throw new Error('Provide type (file extension without the dot, e.g. "js")');
  const baseDir = resolveBaseDir(args);
  const excludeFolders = parseExcludeFolders(args.excludeFolder || args.exclude_folder);
  const files = findFilesByExtension(baseDir, type, excludeFolders);
  return { count: files.length, files };
}

function feSearchText(args = {}) {
  apiHitCounts.fe_search_text++;
  const text = args.text;
  if (!text) throw new Error('Provide text (string to search for in file contents)');
  const baseDir = resolveBaseDir(args);
  const excludeFolders = parseExcludeFolders(args.excludeFolder || args.exclude_folder);
  const results = findTextInFiles(baseDir, text, excludeFolders);
  return { search: text, count: results.length, results };
}

function feReadFile(args = {}) {
  apiHitCounts.fe_read_file++;
  const filePath = args.path || args.filePath || args.file_path;
  if (!filePath) throw new Error('Provide path (absolute path to the file)');
  const baseDir = resolveBaseDir(args);
  const resolvedPath = path.resolve(filePath);
  if (!isPathInsideBase(resolvedPath, baseDir)) throw new Error('Path is outside the base directory');
  if (!fs.existsSync(resolvedPath)) throw new Error('File does not exist');
  if (!fs.statSync(resolvedPath).isFile()) throw new Error('Not a valid file');
  if (isBinaryFile(resolvedPath)) throw new Error('Binary file format not allowed');
  const content = fs.readFileSync(resolvedPath, 'utf8');
  return { path: resolvedPath, size: content.length, content };
}

function feBrowse(args = {}) {
  apiHitCounts.fe_browse++;
  const baseDir = resolveBaseDir(args);
  const dirPath = args.dir || args.directory || baseDir;
  return browseDirectory(dirPath, baseDir);
}

function parseExcludeFolders(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(f => String(f).trim().toLowerCase());
  return String(raw).split(',').map(f => f.trim().toLowerCase()).filter(Boolean);
}

/* ── AGENT DEFINITION ── */

const fileExplorerAgent = {
  id: 'file-explorer',
  name: 'File Explorer Agent',
  description: 'Explore and search files on the server filesystem. Find files by name or extension, search text in file contents, read files, and browse directories. Operates within a configurable base directory.',
  enabled: true,
  tools: [
    {
      name: 'fe_health',
      description: 'Health check for the File Explorer agent.',
      inputSchema: {
        type: 'object',
        properties: {
          baseDir: { type: 'string', description: 'Base directory to scope operations (defaults to process.cwd())' }
        },
        additionalProperties: true
      }
    },
    {
      name: 'fe_insights',
      description: 'Return File Explorer API hit counts.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'fe_find_by_name',
      description: 'Find files by exact filename within the base directory. Hidden folders (dot-prefixed) are always skipped.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Exact filename to search for (e.g. "package.json")' },
          baseDir: { type: 'string', description: 'Base directory to scope the search (defaults to process.cwd())' },
          excludeFolder: { type: 'string', description: 'Comma-separated folder names to skip (e.g. "node_modules,dist")' }
        },
        required: ['name'],
        additionalProperties: true
      }
    },
    {
      name: 'fe_find_by_extension',
      description: 'Find all files with a given extension within the base directory.',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'File extension without the dot (e.g. "ts", "java", "json")' },
          baseDir: { type: 'string', description: 'Base directory to scope the search (defaults to process.cwd())' },
          excludeFolder: { type: 'string', description: 'Comma-separated folder names to skip (e.g. "node_modules,dist")' }
        },
        required: ['type'],
        additionalProperties: true
      }
    },
    {
      name: 'fe_search_text',
      description: 'Search for a text string inside file contents within the base directory. Binary files are skipped. Returns matching lines with line numbers.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to search for (case-insensitive)' },
          baseDir: { type: 'string', description: 'Base directory to scope the search (defaults to process.cwd())' },
          excludeFolder: { type: 'string', description: 'Comma-separated folder names to skip (e.g. "node_modules,dist")' }
        },
        required: ['text'],
        additionalProperties: true
      }
    },
    {
      name: 'fe_read_file',
      description: 'Read the full content of a text file. Binary files are blocked. The file must be inside the base directory.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path to the file' },
          baseDir: { type: 'string', description: 'Base directory for security boundary (defaults to process.cwd())' }
        },
        required: ['path'],
        additionalProperties: true
      }
    },
    {
      name: 'fe_browse',
      description: 'List the contents of a directory (files and folders, sorted folders-first). The directory must be inside the base directory.',
      inputSchema: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: 'Absolute path to the directory to browse (defaults to baseDir)' },
          baseDir: { type: 'string', description: 'Base directory for security boundary (defaults to process.cwd())' }
        },
        additionalProperties: true
      }
    }
  ]
};

const handlers = {
  fe_health: feHealth,
  fe_insights: feInsights,
  fe_find_by_name: feFindByName,
  fe_find_by_extension: feFindByExtension,
  fe_search_text: feSearchText,
  fe_read_file: feReadFile,
  fe_browse: feBrowse
};

if (!registry.get(fileExplorerAgent.id)) registry.register(fileExplorerAgent);

module.exports = { ...fileExplorerAgent, handlers };
