'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const registry = require('./agentRegistry');

let BASE_DIR = process.env.GIT_EXPLORER_BASE_DIR
  ? path.resolve(process.env.GIT_EXPLORER_BASE_DIR)
  : path.resolve(process.cwd());

const EXCLUDED_FOLDERS = new Set(['node_modules', 'target', 'dist', 'build', '.git']);
const BINARY_EXTENSIONS = new Set([
  'png','jpg','jpeg','gif','bmp','webp','ico','svg','mp3','mp4','wav','ogg','avi','mov','mkv',
  'exe','dll','so','dylib','zip','rar','7z','tar','gz','bz2','pdf','doc','docx','xls','xlsx','ppt','pptx',
  'class','jar','pyc','wasm','bin','dat'
]);

const apiHitCounts = {
  'git/repos': 0, 'git/rescan': 0, 'git/clone': 0, 'git/branches': 0, 'git/switch': 0,
  'git/tree': 0, 'git/file': 0, 'git/filesByExtension': 0, 'git/remoteUrl': 0, 'git/log': 0,
  'git/status': 0, 'git/findByName': 0, 'git/findByPartialName': 0, 'git/search': 0,
  'git/readFiles': 0, 'git/pull': 0, 'git/writeFile': 0, 'git/deleteFile': 0,
  'git/createDir': 0, 'git/renameFile': 0, 'git/diff': 0, 'git/show': 0
};

let repos = [];

function shouldExcludeFolder(folderName) {
  return folderName.startsWith('.') || EXCLUDED_FOLDERS.has(folderName.toLowerCase());
}

function isBinary(filePath) {
  const ext = path.extname(filePath).replace('.', '').toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function scanRepos(baseDir) {
  if (baseDir) {
    const resolved = path.resolve(baseDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Invalid directory: ${resolved}`);
    }
    BASE_DIR = resolved;
  }
  repos = [];
  let folders;
  try { folders = fs.readdirSync(BASE_DIR); }
  catch (error) { throw new Error(`Failed to scan BASE_DIR: ${error.message}`); }

  for (const folder of folders) {
    if (shouldExcludeFolder(folder)) continue;
    const fullPath = path.join(BASE_DIR, folder);
    try {
      if (fs.statSync(fullPath).isDirectory() && fs.existsSync(path.join(fullPath, '.git'))) {
        repos.push({ name: folder, path: fullPath });
      }
    } catch { /* skip unreadable entries */ }
  }
  return repos.map(r => r.name);
}

function git(repoPath, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', repoPath, ...args], { maxBuffer: 10 * 1024 * 1024, timeout: 30000 }, (error, stdout, stderr) => {
      if (error) return reject(new Error((stderr || '').trim() || error.message));
      resolve((stdout || '').trim());
    });
  });
}

async function getRemoteMeta(repoPath) {
  try {
    const remoteUrl = await git(repoPath, ['remote', 'get-url', 'origin']);
    const repoName = remoteUrl.split('/').pop().replace(/\.git$/, '');
    return { remoteUrl, repoName };
  } catch {
    return { remoteUrl: null, repoName: path.basename(repoPath) };
  }
}

async function withRepoMeta(repoPath, payload) {
  const { remoteUrl, repoName } = await getRemoteMeta(repoPath);
  let currentBranch = null;
  try { currentBranch = await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']); } catch {}
  return { repoName, remoteUrl, currentBranch, ...payload };
}

function findRepo(name) {
  return repos.find(r => r.name === name) || null;
}

function walkDir(dir, callback) {
  let files;
  try { files = fs.readdirSync(dir); } catch { return; }
  for (const file of files) {
    const fullPath = path.join(dir, file);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        if (!shouldExcludeFolder(file)) walkDir(fullPath, callback);
      } else callback(fullPath);
    } catch { /* skip unreadable entries */ }
  }
}

function buildTree(dir, rootPath) {
  const node = { name: path.basename(dir), type: 'directory', path: path.relative(rootPath, dir) || '.', children: [] };
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return node; }
  for (const entry of entries) {
    if (shouldExcludeFolder(entry)) continue;
    const fullPath = path.join(dir, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) node.children.push(buildTree(fullPath, rootPath));
      else node.children.push({ name: entry, type: 'file', path: path.relative(rootPath, fullPath), size: stat.size, extension: path.extname(entry).replace('.', '').toLowerCase() || null });
    } catch { /* skip unreadable entries */ }
  }
  return node;
}

scanRepos();

async function gitHealth(args = {}) {
  if (args.baseDir) scanRepos(args.baseDir);
  return { status: 'UP', version: '3.0', type: 'git-explorer-agent', baseDir: BASE_DIR, repoCount: repos.length, repos: repos.map(r => r.name) };
}

async function gitRescan(args = {}) {
  apiHitCounts['git/rescan']++;
  const names = scanRepos(args.baseDir);
  return { message: 'Rescanned', repoCount: names.length, repos: names };
}

async function gitRepos() {
  apiHitCounts['git/repos']++;
  const list = await Promise.all(repos.map(async r => {
    const { remoteUrl, repoName } = await getRemoteMeta(r.path);
    let currentBranch = null;
    try { currentBranch = await git(r.path, ['rev-parse', '--abbrev-ref', 'HEAD']); } catch {}
    return { folderName: r.name, repoName, remoteUrl, currentBranch, path: r.path };
  }));
  return { count: list.length, repos: list };
}

async function gitClone(args = {}) {
  apiHitCounts['git/clone']++;
  const repoUrl = args.url;
  if (!repoUrl) throw new Error('Provide url=<git-repo-url>');
  const repoName = repoUrl.split('/').pop().replace(/\.git$/, '') || 'repository';
  const targetPath = path.join(BASE_DIR, repoName);
  if (fs.existsSync(targetPath)) return { error: 'Repository already exists locally', repoName, path: targetPath };
  await new Promise((resolve, reject) => execFile('git', ['clone', repoUrl, targetPath], { maxBuffer: 50 * 1024 * 1024, timeout: 300000 }, (error, stdout, stderr) => error ? reject(new Error((stderr || '').trim() || error.message)) : resolve(stdout)));
  scanRepos();
  const repo = findRepo(repoName);
  return repo ? withRepoMeta(repo.path, { message: 'Cloned successfully' }) : { message: 'Cloned successfully', repoName, path: targetPath };
}

async function gitBranches(args = {}) {
  apiHitCounts['git/branches']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const [localRaw, remoteRaw, currentBranch] = await Promise.all([
    git(repo.path, ['branch', '--format=%(refname:short)']),
    git(repo.path, ['branch', '-r', '--format=%(refname:short)']),
    git(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  ]);
  return withRepoMeta(repo.path, { currentBranch, localBranches: localRaw ? localRaw.split('\n').filter(Boolean) : [], remoteBranches: remoteRaw ? remoteRaw.split('\n').filter(Boolean) : [] });
}

async function gitSwitch(args = {}) {
  apiHitCounts['git/switch']++;
  const repo = findRepo(args.repo);
  if (!args.repo || !args.branch) throw new Error('Provide repo and branch');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  await git(repo.path, ['checkout', args.branch]);
  const currentBranch = await git(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return withRepoMeta(repo.path, { message: `Switched to branch "${args.branch}"`, currentBranch });
}

async function gitTree(args = {}) {
  apiHitCounts['git/tree']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  return withRepoMeta(repo.path, { tree: buildTree(repo.path, repo.path) });
}

async function gitFile(args = {}) {
  apiHitCounts['git/file']++;
  const filePath = args.path;
  if (!filePath) throw new Error('Provide path=<filePath>');
  const absPath = path.isAbsolute(filePath) ? filePath : path.join(BASE_DIR, filePath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) throw new Error(`File not found: ${absPath}`);
  if (isBinary(absPath)) throw new Error('File is binary – cannot return content');
  const ownerRepo = repos.find(r => absPath.startsWith(r.path + path.sep));
  const base = { filePath: absPath, size: fs.statSync(absPath).size, extension: path.extname(absPath).replace('.', '') || null, content: fs.readFileSync(absPath, 'utf8') };
  return ownerRepo ? withRepoMeta(ownerRepo.path, base) : { repoName: null, remoteUrl: null, ...base };
}

async function gitFilesByExtension(args = {}) {
  apiHitCounts['git/filesByExtension']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!args.ext) throw new Error('Provide ext=<extension>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const exts = new Set(String(args.ext).toLowerCase().split(',').map(e => e.trim().replace(/^\./, '')));
  const matched = [];
  walkDir(repo.path, file => { const ext = path.extname(file).replace('.', '').toLowerCase(); if (exts.has(ext)) matched.push(file); });
  return withRepoMeta(repo.path, { extensions: [...exts], count: matched.length, files: matched });
}

async function gitRemoteUrl(args = {}) {
  apiHitCounts['git/remoteUrl']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const remotes = await git(repo.path, ['remote', '-v']);
  const parsed = {};
  for (const line of remotes.split('\n').filter(Boolean)) {
    const m = line.match(/^\s*(\S+)\s+(\S+)\s+\((\w+)\)$/);
    if (m) { if (!parsed[m[1]]) parsed[m[1]] = {}; parsed[m[1]][m[3]] = m[2]; }
  }
  const meta = await getRemoteMeta(repo.path);
  return { repoName: meta.repoName, remoteUrl: meta.remoteUrl, remotes: parsed };
}

async function gitLog(args = {}) {
  apiHitCounts['git/log']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const limit = Math.min(parseInt(args.limit) || 20, 200);
  const branch = args.branch || 'HEAD';
  const raw = await git(repo.path, ['log', branch, '--pretty=format:%H|%an|%ae|%ad|%s', '--date=iso', '-n', String(limit)]);
  const commits = raw ? raw.split('\n').filter(Boolean).map(line => { const [hash, author, email, date, ...msgParts] = line.split('|'); return { hash, author, email, date, message: msgParts.join('|') }; }) : [];
  return withRepoMeta(repo.path, { branch, count: commits.length, commits });
}

async function gitStatus(args = {}) {
  apiHitCounts['git/status']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const raw = await git(repo.path, ['status', '--porcelain']);
  const files = raw ? raw.split('\n').filter(Boolean).map(line => ({ status: line.substring(0, 2).trim(), file: line.substring(3).trim() })) : [];
  return withRepoMeta(repo.path, { clean: files.length === 0, changedFileCount: files.length, files });
}

async function gitFindByName(args = {}) {
  apiHitCounts['git/findByName']++;
  if (!args.name) throw new Error('Provide name=<fileName>');
  const targetRepos = args.repo ? [findRepo(args.repo)].filter(Boolean) : repos;
  if (args.repo && !targetRepos.length) throw new Error(`Repo "${args.repo}" not found`);
  const results = [];
  targetRepos.forEach(repo => walkDir(repo.path, file => { if (path.basename(file) === args.name) results.push(file); }));
  return args.repo ? withRepoMeta(targetRepos[0].path, { query: args.name, count: results.length, files: results }) : { query: args.name, count: results.length, files: results };
}

async function gitFindByPartialName(args = {}) {
  apiHitCounts['git/findByPartialName']++;
  if (!args.name) throw new Error('Provide name=<partialName>');
  const targetRepos = args.repo ? [findRepo(args.repo)].filter(Boolean) : repos;
  if (args.repo && !targetRepos.length) throw new Error(`Repo "${args.repo}" not found`);
  const lower = args.name.toLowerCase();
  const results = [];
  targetRepos.forEach(repo => walkDir(repo.path, file => { if (path.basename(file).toLowerCase().includes(lower)) results.push(file); }));
  return args.repo ? withRepoMeta(targetRepos[0].path, { query: args.name, count: results.length, files: results }) : { query: args.name, count: results.length, files: results };
}

async function gitSearch(args = {}) {
  apiHitCounts['git/search']++;
  if (!args.text) throw new Error('Provide text=<searchText>');
  const targetRepos = args.repo ? [findRepo(args.repo)].filter(Boolean) : repos;
  if (args.repo && !targetRepos.length) throw new Error(`Repo "${args.repo}" not found`);
  const lowerSearch = args.text.toLowerCase();
  const results = [];
  targetRepos.forEach(repo => walkDir(repo.path, file => {
    if (isBinary(file)) return;
    try {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      const matches = [];
      lines.forEach((line, idx) => { const foundAt = line.toLowerCase().indexOf(lowerSearch); if (foundAt !== -1) { const start = Math.max(0, foundAt - 40); const end = Math.min(line.length, foundAt + lowerSearch.length + 40); matches.push({ lineNumber: idx + 1, snippet: line.length > 80 ? line.substring(start, end) : line }); } });
      if (matches.length) results.push({ file, matchCount: matches.length, matches });
    } catch { /* unreadable file */ }
  }));
  const payload = { searchText: args.text, totalFiles: results.length, totalMatches: results.reduce((a, r) => a + r.matchCount, 0), results };
  return args.repo ? withRepoMeta(targetRepos[0].path, payload) : payload;
}

async function gitReadFiles(args = {}) {
  apiHitCounts['git/readFiles']++;
  const filePaths = Array.isArray(args.paths) ? args.paths : args.filePaths;
  if (!Array.isArray(filePaths) || !filePaths.length) throw new Error('Provide paths=["/abs/path1", ...]');
  const files = {};
  for (const fp of filePaths) {
    const absPath = path.isAbsolute(fp) ? fp : path.join(BASE_DIR, fp);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) files[fp] = { error: 'Not found' };
    else if (isBinary(absPath)) files[fp] = { error: 'Binary file' };
    else { try { files[fp] = { content: fs.readFileSync(absPath, 'utf8') }; } catch (e) { files[fp] = { error: e.message }; } }
  }
  return { count: filePaths.length, files };
}

async function gitPull(args = {}) {
  apiHitCounts['git/pull']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const output = await git(repo.path, ['pull']);
  return withRepoMeta(repo.path, { message: output });
}

async function gitWriteFile(args = {}) {
  apiHitCounts['git/writeFile']++;
  const repo = findRepo(args.repo);
  if (!args.repo || !args.path || args.content === undefined) throw new Error('Provide repo, path, and content');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const absPath = path.resolve(repo.path, args.path);
  if (absPath !== repo.path && !absPath.startsWith(repo.path + path.sep)) throw new Error('Path escapes repository boundary');
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, args.content, 'utf8');
  return withRepoMeta(repo.path, { message: `File written: ${args.path}`, filePath: absPath, size: fs.statSync(absPath).size });
}

async function gitDeleteFile(args = {}) {
  apiHitCounts['git/deleteFile']++;
  const repo = findRepo(args.repo);
  if (!args.repo || !args.path) throw new Error('Provide repo and path');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const absPath = path.resolve(repo.path, args.path);
  if (!absPath.startsWith(repo.path + path.sep)) throw new Error('Path escapes repository boundary');
  if (!fs.existsSync(absPath)) throw new Error(`File not found: ${args.path}`);
  const stat = fs.statSync(absPath);
  stat.isDirectory() ? fs.rmSync(absPath, { recursive: true }) : fs.unlinkSync(absPath);
  return withRepoMeta(repo.path, { message: `Deleted: ${args.path}`, deletedPath: absPath });
}

async function gitCreateDir(args = {}) {
  apiHitCounts['git/createDir']++;
  const repo = findRepo(args.repo);
  if (!args.repo || !args.path) throw new Error('Provide repo and path');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const absPath = path.resolve(repo.path, args.path);
  if (!absPath.startsWith(repo.path + path.sep)) throw new Error('Path escapes repository boundary');
  fs.mkdirSync(absPath, { recursive: true });
  return withRepoMeta(repo.path, { message: `Directory created: ${args.path}`, dirPath: absPath });
}

async function gitRenameFile(args = {}) {
  apiHitCounts['git/renameFile']++;
  const repo = findRepo(args.repo);
  if (!args.repo || !args.oldPath || !args.newPath) throw new Error('Provide repo, oldPath, and newPath');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const absOld = path.resolve(repo.path, args.oldPath);
  const absNew = path.resolve(repo.path, args.newPath);
  if (!absOld.startsWith(repo.path + path.sep) || !absNew.startsWith(repo.path + path.sep)) throw new Error('Path escapes repository boundary');
  if (!fs.existsSync(absOld)) throw new Error(`Source not found: ${args.oldPath}`);
  fs.mkdirSync(path.dirname(absNew), { recursive: true });
  await git(repo.path, ['mv', args.oldPath, args.newPath]);
  return withRepoMeta(repo.path, { message: `Renamed: ${args.oldPath} → ${args.newPath}`, oldPath: absOld, newPath: absNew });
}

async function gitDiff(args = {}) {
  apiHitCounts['git/diff']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const gitArgs = ['diff'];
  let diffType = 'unstaged';
  if (args.staged === true || args.staged === 'true') { gitArgs.push('--staged'); diffType = 'staged'; }
  else if (args.branch) { gitArgs.push(args.branch); diffType = 'branch'; }
  else if (args.commit) { gitArgs.push(args.commit); diffType = 'commit'; }
  const raw = await git(repo.path, gitArgs);
  return withRepoMeta(repo.path, { diffType, diff: raw });
}

async function gitShow(args = {}) {
  apiHitCounts['git/show']++;
  const repo = findRepo(args.repo);
  if (!args.repo) throw new Error('Provide repo=<repoName>');
  if (!args.commit) throw new Error('Provide commit=<commitHash>');
  if (!repo) throw new Error(`Repo "${args.repo}" not found`);
  const raw = await git(repo.path, ['show', args.commit]);
  const lines = raw.split('\n');
  const diffStart = lines.findIndex((line, i) => i > 3 && line.startsWith('diff --git'));
  const header = diffStart > 0 ? lines.slice(0, diffStart).join('\n') : raw;
  const patch = diffStart > 0 ? lines.slice(diffStart).join('\n') : '';
  return withRepoMeta(repo.path, { commit: args.commit, header, patch });
}

const gitAgent = {
  id: 'git-explorer',
  name: 'Git Explorer',
  description: 'Discover repositories and provide Git, file tree, search, editing, and diff operations.',
  enabled: true,
  tools: [
    { name: 'git_health', description: 'Return Git Explorer health and configured base directory.', inputSchema: { type: 'object', properties: { baseDir: { type: 'string', description: 'Optional repository base directory' } }, additionalProperties: true } },
    { name: 'git_insights', description: 'Return Git Explorer API hit counts.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'git_repos', description: 'List discovered Git repositories.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'git_rescan', description: 'Rescan repositories or set a new base directory.', inputSchema: { type: 'object', properties: { baseDir: { type: 'string' } }, additionalProperties: true } },
    { name: 'git_clone', description: 'Clone a repository into the base directory.', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: true } },
    { name: 'git_branches', description: 'List local and remote branches.', inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'], additionalProperties: true } },
    { name: 'git_switch', description: 'Switch to a branch.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, branch: { type: 'string' } }, required: ['repo', 'branch'], additionalProperties: true } },
    { name: 'git_tree', description: 'Get a repository file tree.', inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'], additionalProperties: true } },
    { name: 'git_file', description: 'Read a text file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: true } },
    { name: 'git_files_by_extension', description: 'Find files by extension.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, ext: { type: 'string' } }, required: ['repo', 'ext'], additionalProperties: true } },
    { name: 'git_remote_url', description: 'Get repository remotes and origin URL.', inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'], additionalProperties: true } },
    { name: 'git_log', description: 'Get commit history.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, branch: { type: 'string' }, limit: { type: 'integer' } }, required: ['repo'], additionalProperties: true } },
    { name: 'git_status', description: 'Get repository working tree status.', inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'], additionalProperties: true } },
    { name: 'git_find_by_name', description: 'Find files by exact name.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, name: { type: 'string' } }, required: ['name'], additionalProperties: true } },
    { name: 'git_find_by_partial_name', description: 'Find files by partial name.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, name: { type: 'string' } }, required: ['name'], additionalProperties: true } },
    { name: 'git_search', description: 'Search text across repository files.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, text: { type: 'string' } }, required: ['text'], additionalProperties: true } },
    { name: 'git_read_files', description: 'Read multiple files.', inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } }, required: ['paths'], additionalProperties: true } },
    { name: 'git_pull', description: 'Pull the latest changes.', inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'], additionalProperties: true } },
    { name: 'git_write_file', description: 'Write or create a file in a repository.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, path: { type: 'string' }, content: { type: 'string' } }, required: ['repo', 'path', 'content'], additionalProperties: true } },
    { name: 'git_delete_file', description: 'Delete a file or directory in a repository.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, path: { type: 'string' } }, required: ['repo', 'path'], additionalProperties: true } },
    { name: 'git_create_dir', description: 'Create a directory in a repository.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, path: { type: 'string' } }, required: ['repo', 'path'], additionalProperties: true } },
    { name: 'git_rename_file', description: 'Rename or move a repository file.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, oldPath: { type: 'string' }, newPath: { type: 'string' } }, required: ['repo', 'oldPath', 'newPath'], additionalProperties: true } },
    { name: 'git_diff', description: 'Return staged, unstaged, branch, or commit diff.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, staged: { type: 'boolean' }, branch: { type: 'string' }, commit: { type: 'string' } }, required: ['repo'], additionalProperties: true } },
    { name: 'git_show', description: 'Show a commit.', inputSchema: { type: 'object', properties: { repo: { type: 'string' }, commit: { type: 'string' } }, required: ['repo', 'commit'], additionalProperties: true } }
  ]
};

const handlers = {
  git_health: gitHealth,
  git_insights: () => ({ apiHitCounts }),
  git_repos: gitRepos,
  git_rescan: gitRescan,
  git_clone: gitClone,
  git_branches: gitBranches,
  git_switch: gitSwitch,
  git_tree: gitTree,
  git_file: gitFile,
  git_files_by_extension: gitFilesByExtension,
  git_remote_url: gitRemoteUrl,
  git_log: gitLog,
  git_status: gitStatus,
  git_find_by_name: gitFindByName,
  git_find_by_partial_name: gitFindByPartialName,
  git_search: gitSearch,
  git_read_files: gitReadFiles,
  git_pull: gitPull,
  git_write_file: gitWriteFile,
  git_delete_file: gitDeleteFile,
  git_create_dir: gitCreateDir,
  git_rename_file: gitRenameFile,
  git_diff: gitDiff,
  git_show: gitShow
};

if (!registry.get(gitAgent.id)) registry.register(gitAgent);

module.exports = { ...gitAgent, handlers };
