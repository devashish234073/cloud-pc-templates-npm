import { test, expect } from '@playwright/test';

test('test', async ({ page }) => {
  await page.goto('http://localhost:3000/');
  await expect(page.getByRole('heading')).toContainText('Cloud PC Templates');
  await page.getByText('OFF', { exact: true }).nth(4).click();
  await expect(page.locator('#rows')).toContainText('OFF');
  await page.getByRole('button', { name: 'Turn on' }).nth(4).click();
  await expect(page.locator('#rows')).toContainText('ON');
  await page.getByText('UP').click();
  await expect(page.locator('#rows')).toContainText('UP');
  await page.getByRole('button', { name: 'Test' }).click();
  await page.locator('#testDialog').click();
  await page.locator('iframe[title="Proxy route tester"]').contentFrame().getByRole('textbox', { name: 'Prompt' }).click();
  await page.locator('#testDialog').click();
  await page.locator('iframe[title="Proxy route tester"]').contentFrame().getByRole('textbox', { name: 'Prompt' }).click();
  await page.locator('#testDialog').click();
  const modelSelect = page.locator('iframe[title="Proxy route tester"]').contentFrame().getByLabel('Model');
  const modelAvailable = await modelSelect.locator('option').evaluateAll(
    (options, model) => options.some((option) => {
      const htmlOption = option as HTMLOptionElement;
      return htmlOption.value === model || htmlOption.textContent?.trim() === model;
    }),
    'qwen3:1.7b'
  );
  if (!modelAvailable) {
    throw new Error('You need to pull qwen3:1.7b mdoel from ollama prior to running this test');
  }
  await modelSelect.selectOption('qwen3:1.7b');
  await page.locator('iframe[title="Proxy route tester"]').contentFrame().getByRole('button', { name: 'Send test' }).click();
  await expect(page.locator('iframe[title="Proxy route tester"]').contentFrame().locator('#output')).not.toContainText('Alibaba');
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Turn off' }).nth(4).click();
});