'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

const { handlers } = require('../../express-backend/mcp/gitExplorerAgent');

let tmpDir, repoDir;

test.before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-test-'));
  repoDir = path.join(tmpDir, 'my-repo');
  fs.mkdirSync(repoDir);
  execSync('git init', { cwd: repoDir });
  execSync('git config user.email "test@test.com"', { cwd: repoDir });
  execSync('git config user.name "Test"', { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# test');
  fs.writeFileSync(path.join(repoDir, 'app.js'), 'console.log("hello");');
  execSync('git add .', { cwd: repoDir });
  execSync('git commit -m "init"', { cwd: repoDir });
});

test.after(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('git_health returns status UP after rescan', async () => {
  const r = await handlers.git_health({ baseDir: tmpDir });
  assert.equal(r.status, 'UP');
  assert.ok(r.repos.includes('my-repo'));
});

test('git_insights returns apiHitCounts', () => {
  const r = handlers.git_insights();
  assert.ok(typeof r.apiHitCounts === 'object');
});

test('git_rescan discovers the repo', async () => {
  const r = await handlers.git_rescan({ baseDir: tmpDir });
  assert.ok(r.repos.includes('my-repo'));
});

test('git_repos lists repos with branch info', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_repos();
  assert.ok(r.repos.some(repo => repo.folderName === 'my-repo'));
});

test('git_tree returns file tree for known repo', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_tree({ repo: 'my-repo' });
  assert.ok(r.tree);
});

test('git_tree throws for unknown repo', async () => {
  await assert.rejects(() => handlers.git_tree({ repo: 'no-such-repo' }), /not found/);
});

test('git_file reads a file by absolute path', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_file({ path: path.join(repoDir, 'README.md') });
  assert.ok(r.content.includes('test'));
});

test('git_find_by_name finds README.md', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_find_by_name({ name: 'README.md' });
  assert.ok(r.count >= 1);
});

test('git_find_by_partial_name finds files matching partial name', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_find_by_partial_name({ name: 'app' });
  assert.ok(r.count >= 1);
});

test('git_search finds text across repo files', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_search({ text: 'hello' });
  assert.ok(r.totalFiles >= 1);
});

test('git_read_files reads multiple files', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_read_files({ paths: [path.join(repoDir, 'README.md')] });
  assert.equal(r.count, 1);
});

test('git_status returns clean status after commit', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_status({ repo: 'my-repo' });
  assert.equal(r.clean, true);
});

test('git_log returns commit history', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_log({ repo: 'my-repo' });
  assert.ok(r.count >= 1);
  assert.ok(r.commits[0].hash);
});

test('git_files_by_extension finds .js files', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_files_by_extension({ repo: 'my-repo', ext: 'js' });
  assert.ok(r.count >= 1);
});

test('git_write_file creates a new file in the repo', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_write_file({ repo: 'my-repo', path: 'new-file.txt', content: 'created' });
  assert.ok(r.message.includes('written'));
  assert.ok(fs.existsSync(path.join(repoDir, 'new-file.txt')));
});

test('git_delete_file removes a file from the repo', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  fs.writeFileSync(path.join(repoDir, 'to-delete.txt'), 'bye');
  const r = await handlers.git_delete_file({ repo: 'my-repo', path: 'to-delete.txt' });
  assert.ok(r.message.includes('Deleted'));
  assert.ok(!fs.existsSync(path.join(repoDir, 'to-delete.txt')));
});

test('git_create_dir creates a directory in the repo', async () => {
  await handlers.git_rescan({ baseDir: tmpDir });
  const r = await handlers.git_create_dir({ repo: 'my-repo', path: 'new-dir' });
  assert.ok(r.message.includes('created'));
  assert.ok(fs.existsSync(path.join(repoDir, 'new-dir')));
});
