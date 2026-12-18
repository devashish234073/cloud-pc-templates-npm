'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { handlers } = require('../../express-backend/mcp/fileExplorerAgent');

let tmpDir;

test.before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fe-test-'));
  fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'hello world');
  fs.writeFileSync(path.join(tmpDir, 'data.json'), '{"key":"value"}');
  fs.mkdirSync(path.join(tmpDir, 'sub'));
  fs.writeFileSync(path.join(tmpDir, 'sub', 'nested.txt'), 'nested content');
});

test.after(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('fe_health returns status UP', () => {
  const r = handlers.fe_health({ baseDir: tmpDir });
  assert.equal(r.status, 'UP');
  assert.equal(r.baseDir, tmpDir);
});

test('fe_insights returns apiHitCounts', () => {
  const r = handlers.fe_insights();
  assert.ok(typeof r.apiHitCounts === 'object');
});

test('fe_find_by_name finds exact filename', () => {
  const r = handlers.fe_find_by_name({ name: 'hello.txt', baseDir: tmpDir });
  assert.equal(r.count, 1);
  assert.ok(r.files[0].endsWith('hello.txt'));
});

test('fe_find_by_name returns empty when not found', () => {
  const r = handlers.fe_find_by_name({ name: 'missing.xyz', baseDir: tmpDir });
  assert.equal(r.count, 0);
});

test('fe_find_by_name throws when name is missing', () => {
  assert.throws(() => handlers.fe_find_by_name({ baseDir: tmpDir }), /name/);
});

test('fe_find_by_extension finds .txt files', () => {
  const r = handlers.fe_find_by_extension({ type: 'txt', baseDir: tmpDir });
  assert.ok(r.count >= 2);
});

test('fe_find_by_extension throws when type is missing', () => {
  assert.throws(() => handlers.fe_find_by_extension({ baseDir: tmpDir }), /type/);
});

test('fe_search_text finds matching lines', () => {
  const r = handlers.fe_search_text({ text: 'hello', baseDir: tmpDir });
  assert.ok(r.count >= 1);
});

test('fe_search_text throws when text is missing', () => {
  assert.throws(() => handlers.fe_search_text({ baseDir: tmpDir }), /text/);
});

test('fe_read_file reads file content', () => {
  const filePath = path.join(tmpDir, 'hello.txt');
  const r = handlers.fe_read_file({ path: filePath, baseDir: tmpDir });
  assert.equal(r.content, 'hello world');
});

test('fe_read_file throws for path outside baseDir', () => {
  assert.throws(
    () => handlers.fe_read_file({ path: '/etc/passwd', baseDir: tmpDir }),
    /outside/
  );
});

test('fe_browse lists directory contents', () => {
  const r = handlers.fe_browse({ dir: tmpDir, baseDir: tmpDir });
  const names = r.entries.map(e => e.name);
  assert.ok(names.includes('hello.txt'));
  assert.ok(names.includes('sub'));
});
