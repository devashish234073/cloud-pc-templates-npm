'use strict';

const registry = require('./agentRegistry');

/* ── API HIT COUNTS ── */
const apiHitCounts = { pw_health: 0, pw_insights: 0, pw_execute: 0 };

/* ── LAZY DEPENDENCY LOADER ── */
// playwright and vm2 are optional — only required when pw_execute is called.
function requirePlaywright() {
  try { return require('playwright'); } catch (e) { throw new Error('playwright is not installed. Run: npm install playwright && npx playwright install chromium'); }
}

function requireVm2() {
  try { return require('vm2'); } catch (e) { throw new Error('vm2 is not installed. Run: npm install vm2'); }
}

/* ── HANDLERS ── */

function pwHealth() {
  apiHitCounts.pw_health++;
  let playwrightAvailable = false;
  let vm2Available = false;
  try { require.resolve('playwright'); playwrightAvailable = true; } catch {}
  try { require.resolve('vm2'); vm2Available = true; } catch {}
  return {
    status: 'UP',
    version: '1.0',
    type: 'playwright-agent',
    dependencies: { playwright: playwrightAvailable, vm2: vm2Available },
    ready: playwrightAvailable && vm2Available
  };
}

function pwInsights() {
  return { apiHitCounts };
}

async function pwExecute(args = {}) {
  apiHitCounts.pw_execute++;

  const code = args.code || args.script;
  if (!code || typeof code !== 'string') {
    throw new Error('Provide code (a JavaScript string to execute inside the Playwright sandbox)');
  }

  const playwright = requirePlaywright();
  const { NodeVM } = requireVm2();

  let browser = null;

  // This promise is how the sandbox communicates its return value back to us —
  // no file I/O needed. The sandbox resolves it directly with the user's return value.
  let resolveResult, rejectResult;
  const resultPromise = new Promise((res, rej) => { resolveResult = res; rejectResult = rej; });

  const createDriver = async (headless = true) => {
    browser = await playwright.chromium.launch({
      headless,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    browser._defaultContext = context;

    browser.get = async (url) => {
      const page = await context.newPage();
      browser._currentPage = page;
      await page.goto(url);
    };
    browser.getTitle = async () => browser._currentPage ? browser._currentPage.title() : null;
    browser.getPageSource = async () => browser._currentPage ? browser._currentPage.content() : null;
    browser.quit = async () => { await browser.close(); browser = null; };

    return browser;
  };

  // The sandbox returns its value by calling __resolve(value).
  // This is cleaner than writing to a file: the value flows directly through
  // the Promise without touching the filesystem.
  const wrappedCode = `
__executor(async () => {
  const __userFn = async () => {
    ${code}
  };
  const result = await __userFn();
  __resolve(result !== undefined ? result : null);
});
`;

  const vm = new NodeVM({
    timeout: 60000,
    sandbox: {
      createDriver,
      __resolve: resolveResult,
      __executor: (asyncFn) => {
        asyncFn().catch(e => rejectResult(e));
      },
      console: {
        log: (...args) => console.log('[pw-sandbox]', ...args),
        error: (...args) => console.error('[pw-sandbox]', ...args),
        warn: (...args) => console.warn('[pw-sandbox]', ...args)
      }
    },
    require: {
      external: true,
      builtin: ['path', 'url'],
      mock: { playwright }
    }
  });

  try {
    vm.run(wrappedCode, __filename);
  } catch (vmErr) {
    rejectResult(vmErr);
  }

  let result;
  try {
    result = await Promise.race([
      resultPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('Execution timed out after 60 seconds')), 65000))
    ]);
  } finally {
    if (browser) {
      try { await browser.close(); } catch {}
      browser = null;
    }
  }

  return { success: true, result };
}

/* ── AGENT DEFINITION ── */

const playwrightAgent = {
  id: 'playwright',
  name: 'Playwright Agent',
  description: 'Execute JavaScript code in a sandboxed Playwright (Chromium) environment. Use createDriver() to get a browser instance. The return value of your code is captured directly — no file I/O needed.',
  enabled: true,
  tools: [
    {
      name: 'pw_health',
      description: 'Health check for the Playwright agent. Reports whether playwright and vm2 are installed.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'pw_insights',
      description: 'Return Playwright agent API hit counts.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
      name: 'pw_execute',
      description: `Execute JavaScript code in a sandboxed Playwright (Chromium) browser environment.

Inside the sandbox, \`createDriver(headless?)\` launches a Chromium browser and returns a driver with:
- driver.get(url)          — navigate to a URL
- driver.getTitle()        — get the page title
- driver.getPageSource()   — get the full HTML
- driver.quit()            — close the browser

Use \`return\` to pass any JSON-serialisable value back as the result.

Example:
\`\`\`js
const driver = await createDriver();
await driver.get("https://example.com");
const title = await driver.getTitle();
await driver.quit();
return { title };
\`\`\``,
      inputSchema: {
        type: 'object',
        properties: {
          code: {
            type: 'string',
            description: 'JavaScript code to execute. Use createDriver() to launch a browser. Use return to pass back a result.'
          }
        },
        required: ['code'],
        additionalProperties: true
      }
    }
  ]
};

const handlers = {
  pw_health: pwHealth,
  pw_insights: pwInsights,
  pw_execute: pwExecute
};

if (!registry.get(playwrightAgent.id)) registry.register(playwrightAgent);

module.exports = { ...playwrightAgent, handlers };
