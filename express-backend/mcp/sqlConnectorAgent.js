'use strict';

const { exec, execFile } = require('child_process');
const registry = require('./agentRegistry');

const DB_HOST = 'localhost';
const DB_PORT = '3306';
const DB_USER = 'devas';
const DB_PASSWORD = 'devas123';
const DB_NAME = 'cloud_pc_templates_agent';

const isRoot = process.getuid && process.getuid() === 0;
const sudo = isRoot ? '' : 'sudo ';
const queryMetrics = new Map();
const apiHitCounts = {
  'mysql/check': 0,
  'mysql/setup-or-status': 0,
  'mysql/query': 0,
  'mysql/query-metrics': 0,
  'mysql/create-user': 0
};

function runCommand(command, options = {}) {
  return new Promise(resolve => {
    exec(command, { timeout: 30000, ...options }, (error, stdout, stderr) => {
      if (error) return resolve({ success: false, error: error.message, stderr: (stderr || '').trim() });
      resolve({ success: true, output: (stdout || stderr || '').trim() });
    });
  });
}

function execMysql(args, timeout = 15000) {
  return new Promise(resolve => {
    const passwordArgs = DB_PASSWORD ? [`-p${DB_PASSWORD}`] : [];
    execFile('mysql', ['-h', DB_HOST, '-P', DB_PORT, '-u', DB_USER, ...passwordArgs, ...args], { timeout }, (error, stdout, stderr) => {
      if (error) return resolve({ success: false, error: error.message, stderr: (stderr || '').trim() });
      resolve({ success: true, output: (stdout || '').trim() });
    });
  });
}

async function getMysqlStatus() {
  const clientCheck = await runCommand('mysql --version');
  if (!clientCheck.success) return { clientInstalled: false, serverReachable: false, error: 'mysql client not found' };

  const pingArgs = ['-h', DB_HOST, '-P', DB_PORT, '-u', DB_USER];
  if (DB_PASSWORD) pingArgs.push(`-p${DB_PASSWORD}`);
  const ping = await new Promise(resolve => {
    execFile('mysqladmin', [...pingArgs, 'ping', '--connect-timeout=5'], { timeout: 10000 }, (error, stdout, stderr) => {
      if (error) return resolve({ success: false, error: error.message, output: (stderr || '').trim() });
      resolve({ success: true, output: (stdout || '').trim() });
    });
  });

  return {
    clientInstalled: true,
    clientVersion: clientCheck.output,
    serverReachable: ping.success && ping.output.includes('alive'),
    pingOutput: ping.output || ping.error
  };
}

async function createMysqlUser() {
  const sql = `CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASSWORD}'; GRANT ALL PRIVILEGES ON *.* TO '${DB_USER}'@'localhost' WITH GRANT OPTION; FLUSH PRIVILEGES;`;
  const result = await runCommand(`${sudo}mysql -e "${sql}"`);
  return { step: 'create mysql user', user: DB_USER, ...result };
}

async function checkAndEnsureDatabase() {
  const checkSql = `SELECT COUNT(*) as count FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='${DB_NAME}';`;
  let check = await execMysql(['--batch', '--silent', '-e', checkSql]);
  if (!check.success) check = await runCommand(`${sudo}mysql --batch --silent -e "${checkSql}"`);
  if (!check.success) return { step: 'check database exists', exists: false, created: false, error: check.error };

  const count = parseInt(check.output.split('\n').find(line => /^\d+$/.test(line)) || '0', 10);
  if (count > 0) return { step: 'check database exists', exists: true, created: false, message: `Database '${DB_NAME}' already exists.` };

  const create = await runCommand(`${sudo}mysql -e 'CREATE DATABASE IF NOT EXISTS ${DB_NAME};'`);
  return {
    step: 'check database exists',
    exists: false,
    created: create.success,
    message: create.success ? `Database '${DB_NAME}' created successfully.` : 'Failed to create database.',
    error: create.success ? null : create.error
  };
}

async function checkAndEnsureUser() {
  const checkSql = `SELECT COUNT(*) as count FROM mysql.user WHERE user='${DB_USER}' AND host='localhost';`;
  const check = await execMysql(['--batch', '--silent', '-e', checkSql]);
  if (!check.success) return { step: 'check user exists', exists: false, created: false, error: check.error };

  const count = parseInt(check.output.split('\n').find(line => /^\d+$/.test(line)) || '0', 10);
  if (count > 0) return { step: 'check user exists', exists: true, created: false, message: `User '${DB_USER}'@'localhost' already exists.` };
  return { step: 'check user exists', exists: false, created: false, ...(await createMysqlUser()) };
}

async function setupMysql() {
  const steps = [];
  const startCmd = `${sudo}service mysql start || ${sudo}service mariadb start || ${sudo}systemctl start mysql || ${sudo}systemctl start mariadb`;
  let start = await runCommand(startCmd);
  steps.push({ step: 'start existing db service', ...start });

  if (!start.success) {
    const update = await runCommand(`${sudo}apt-get update -y`, { timeout: 60000 });
    steps.push({ step: 'apt-get update', ...update });
    const install = await runCommand(`DEBIAN_FRONTEND=noninteractive ${sudo}apt-get install -y mysql-server || DEBIAN_FRONTEND=noninteractive ${sudo}apt-get install -y mariadb-server`, { timeout: 180000 });
    steps.push({ step: 'install mysql/mariadb server', ...install });
    start = await runCommand(startCmd);
    steps.push({ step: 'start db service after install', ...start });
  }

  await new Promise(resolve => setTimeout(resolve, 3000));
  steps.push(await createMysqlUser());
  steps.push(await checkAndEnsureDatabase());
  const status = await getMysqlStatus();
  steps.push({ step: 'post-install status check', ...status });
  return { steps, finalStatus: status };
}

async function getDbInfo() {
  const [dbList, currentDb, serverVersion, connections] = await Promise.all([
    execMysql(['-e', 'SHOW DATABASES;']),
    execMysql(['-e', 'SELECT DATABASE();']),
    execMysql(['-e', 'SELECT VERSION();']),
    execMysql(['-e', "SHOW STATUS LIKE 'Threads_connected';"])
  ]);

  const databases = dbList.success ? dbList.output.split('\n').slice(1).filter(Boolean) : [];
  const currentDatabase = currentDb.success ? currentDb.output.split('\n').slice(1)[0] || null : null;
  const version = serverVersion.success ? serverVersion.output.split('\n').slice(1)[0] || null : null;
  let activeConnections = null;
  if (connections.success) activeConnections = connections.output.split('\n').find(line => line.startsWith('Threads_connected'))?.split('\t')[1] || null;

  return { databases, databaseCount: databases.length, currentDatabase, serverVersion: version, activeConnections };
}

async function runMysqlQuery(query) {
  const cleanQuery = String(query).replace(/;+$/, '').trim();
  if (!cleanQuery) return { success: false, timeTakenMs: 0, errorMessage: 'SQL query is required' };

  const startTime = Date.now();
  const passwordArgs = DB_PASSWORD ? [`-p${DB_PASSWORD}`] : [];
  const result = await new Promise(resolve => {
    execFile('mysql', ['-h', DB_HOST, '-P', DB_PORT, '-u', DB_USER, ...passwordArgs, DB_NAME, '--batch', '--silent', '-e', `${cleanQuery};`], { timeout: 15000 }, (error, stdout, stderr) => {
      const endTime = Date.now();
      if (error) {
        const rawError = (stderr || '').trim() || error.message;
        const codeMatch = rawError.match(/ERROR\s+(\d+)\s*\(([^)]+)\)/);
        resolve({ success: false, timeTakenMs: endTime - startTime, errorCode: codeMatch?.[1] || null, sqlState: codeMatch?.[2] || null, errorMessage: rawError });
      } else {
        resolve({ success: true, timeTakenMs: endTime - startTime, output: (stdout || '').trim() });
      }
    });
  });

  if (!result.success) return result;
  const lines = result.output ? result.output.split('\n').filter(Boolean) : [];
  if (!lines.length) return { success: true, rows: [], headers: [], rowCount: 0, raw: '', timeTakenMs: result.timeTakenMs };
  const headers = lines[0].split('\t');
  const rows = lines.slice(1).map(line => {
    const values = line.split('\t');
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? null]));
  });
  return { success: true, rows, headers, rowCount: rows.length, raw: result.output, timeTakenMs: result.timeTakenMs };
}

function recordMetric(query, isError, timeTakenMs, rows) {
  const key = String(query).trim();
  const history = queryMetrics.get(key) || [];
  history.push({ timeTakenMs, totalRowsReturned: rows, isError, ranAt: new Date().toISOString() });
  queryMetrics.set(key, history);
}

function getErrorHint(code, message) {
  const hints = {
    '1045': 'Access denied — check DB_USER and DB_PASSWORD.',
    '1049': 'Unknown database — the database does not exist. Create it first.',
    '1050': 'Table already exists — use CREATE TABLE IF NOT EXISTS.',
    '1054': 'Unknown column — check your column names.',
    '1064': 'SQL syntax error — check the query.',
    '1146': 'Table does not exist — run SHOW TABLES.'
  };
  return (code && hints[code]) || (message && message.includes('syntax error') ? hints['1064'] : 'Check errorMessage for details from MySQL.');
}

async function mysqlCheck() {
  apiHitCounts['mysql/check']++;
  const [client, admin] = await Promise.all([runCommand('mysql --version'), runCommand('mysqladmin --version')]);
  return { mysqlClient: { installed: client.success, version: client.success ? client.output : null, error: client.success ? null : client.error }, mysqladmin: { installed: admin.success, version: admin.success ? admin.output : null, error: admin.success ? null : admin.error } };
}

async function setupOrStatus() {
  apiHitCounts['mysql/setup-or-status']++;
  const status = await getMysqlStatus();
  if (!status.serverReachable) {
    const setup = await setupMysql();
    const postStatus = await getMysqlStatus();
    if (!postStatus.serverReachable) return { action: 'setup_attempted', setupSucceeded: false, message: 'MySQL was not reachable and automatic setup failed.', preSetupStatus: status, setupSteps: setup.steps, postSetupStatus: postStatus };
    return { action: 'setup_completed', setupSucceeded: true, message: 'MySQL was installed and started successfully.', setupSteps: setup.steps, server: { host: DB_HOST, port: DB_PORT, user: DB_USER }, ...(await getDbInfo()) };
  }

  return {
    action: 'status_reported',
    message: 'MySQL server is reachable.',
    server: { host: DB_HOST, port: DB_PORT, user: DB_USER, clientVersion: status.clientVersion, pingOutput: status.pingOutput },
    userCheck: await checkAndEnsureUser(),
    dbCheck: await checkAndEnsureDatabase(),
    ...(await getDbInfo())
  };
}

async function mysqlCreateUser() {
  apiHitCounts['mysql/create-user']++;
  const result = await createMysqlUser();
  if (!result.success) return { error: 'Failed to create MySQL user', user: DB_USER, details: result.error || result.stderr };
  return { message: `User '${DB_USER}'@'localhost' created/verified successfully.`, note: 'GRANT ALL PRIVILEGES has been applied.', user: DB_USER };
}

async function mysqlQuery(query) {
  apiHitCounts['mysql/query']++;
  if (!query) return { error: 'Missing required parameter: q (the SQL query to run)', example: 'mysql_query q=SELECT * FROM users' };
  const status = await getMysqlStatus();
  if (!status.serverReachable) return { error: 'MySQL server is not reachable. Use mysql_setup_or_status first.', statusCheck: status };

  const result = await runMysqlQuery(query);
  if (!result.success) {
    recordMetric(query, true, result.timeTakenMs, 0);
    return { error: 'Query execution failed', query, database: DB_NAME, timing: { timeTakenMs: result.timeTakenMs }, errorCode: result.errorCode, sqlState: result.sqlState, errorMessage: result.errorMessage, hint: getErrorHint(result.errorCode, result.errorMessage) };
  }

  recordMetric(query, false, result.timeTakenMs, result.rowCount);
  return { query, database: DB_NAME, server: { host: DB_HOST, port: DB_PORT, user: DB_USER }, timing: { timeTakenMs: result.timeTakenMs }, rowCount: result.rowCount, headers: result.headers, rows: result.rows };
}

function mysqlQueryMetrics(query) {
  apiHitCounts['mysql/query-metrics']++;
  if (query) {
    const history = queryMetrics.get(query.trim()) || [];
    const avgTimeMs = history.length ? Math.round(history.reduce((sum, item) => sum + item.timeTakenMs, 0) / history.length) : 0;
    return { query: query.trim(), totalRuns: history.length, avgTimeMs, history };
  }

  const metrics = {};
  for (const [normalizedQuery, history] of queryMetrics) {
    const avgTimeMs = history.length ? Math.round(history.reduce((sum, item) => sum + item.timeTakenMs, 0) / history.length) : 0;
    metrics[normalizedQuery] = { totalRuns: history.length, avgTimeMs, history };
  }
  return { totalDistinctQueries: queryMetrics.size, metrics };
}

const sqlAgent = {
  id: 'sql-connector',
  name: 'SQL Connector',
  description: 'MySQL status, setup, querying, user management, and query metrics.',
  enabled: true,
  tools: [
    { name: 'mysql_health', description: 'Return SQL Connector service health.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'mysql_insights', description: 'Return SQL Connector API hit counts.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'mysql_check', description: 'Check whether MySQL client tools are installed.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'mysql_setup_or_status', description: 'Report MySQL status or automatically set up MySQL if unavailable.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'mysql_create_user', description: 'Create or verify the configured MySQL user.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'mysql_query', description: 'Run a SQL query in the configured MySQL database.', inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'SQL query to execute' }, query: { type: 'string', description: 'Alias for q' } }, required: [], additionalProperties: true } },
    { name: 'mysql_query_metrics', description: 'Return MySQL query metrics, optionally filtered by a query.', inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'Query to filter' }, query: { type: 'string', description: 'Alias for q' } }, additionalProperties: true } }
  ]
};

const handlers = {
  mysql_health: () => ({ status: 'UP', version: '8.0', type: 'agent', service: 'SQL Connector', server: { host: DB_HOST, port: DB_PORT, user: DB_USER }, database: DB_NAME }),
  mysql_insights: () => ({ apiHitCounts }),
  mysql_check: mysqlCheck,
  mysql_setup_or_status: setupOrStatus,
  mysql_create_user: mysqlCreateUser,
  mysql_query: args => mysqlQuery(args?.q || args?.query),
  mysql_query_metrics: args => Promise.resolve(mysqlQueryMetrics(args?.q || args?.query))
};

if (registry.get('sample-agent')) registry.unregister('sample-agent');
if (!registry.get(sqlAgent.id)) registry.register(sqlAgent);

module.exports = { ...sqlAgent, handlers };
