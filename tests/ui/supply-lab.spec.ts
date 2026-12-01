import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function openLab(page: Page) {
  const external: string[] = [], errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') { external.push(`${route.request().method()} ${url.pathname}`); return route.abort(); }
    return route.continue();
  });
  await page.goto('/GSCM401ERP/supply-chain/');
  await expect(page.getByRole('heading', { name: 'Supply chain. In motion.' })).toBeVisible();
  return { external, errors };
}
async function controls(page: Page) {
  const toggle = page.getByRole('button', { name: /Adjust policies & disruptions/ });
  if (await toggle.isVisible()) await toggle.click();
}
test('end-to-end simulation produces explainable customer handoffs and reconciled finances without external requests', async ({ page }) => {
  const { external, errors } = await openLab(page);
  await page.getByRole('button', { name: '+7 days', exact: true }).click();
  await page.getByRole('tab', { name: 'Customer orders', exact: true }).click();
  const orders = page.getByRole('region', { name: 'Simulated customer orders' });
  await expect(orders.getByRole('button', { name: /^SO-/ }).first()).toBeVisible();
  await page.getByLabel('Order status', { exact: true }).selectOption('delivered');
  await orders.getByRole('button', { name: /^SO-/ }).first().click();
  await expect(page.getByRole('region', { name: /^Journey for SO-/ })).toContainText('Customer handoff');
  await page.getByRole('tab', { name: 'Finance', exact: true }).click();
  await expect(page.getByText('Ledgers balanced', { exact: true })).toBeVisible();
  await expect(page.locator('.sl-audit')).toContainText('difference $0.00');
  await page.getByRole('tab', { name: 'Material planning', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Simulation material requirements' }).locator('tbody tr')).toHaveCount(35);
  expect(external).toEqual([]); expect(errors).toEqual([]);
});
test('a pinned comparison, adjustable capacity, scheduled events and replay work together', async ({ page }) => {
  const { external, errors } = await openLab(page);
  await page.getByRole('button', { name: 'Pin comparison', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Simulation update' })).toContainText('Comparison pinned');
  await controls(page);
  await page.getByRole('slider', { name: 'Production capacity', exact: true }).fill('0');
  await page.getByRole('button', { name: '+7 days', exact: true }).click();
  await expect(page.getByText('0 / 0', { exact: true })).toBeVisible();
  await expect(page.locator('.sl-comparison-delta').first()).toContainText('vs comparison');
  await page.getByRole('button', { name: /^Disruptions/ }).click();
  await page.getByLabel('Disruption type', { exact: true }).selectOption('demand');
  await page.getByLabel('Disruption start day', { exact: true }).fill('8');
  await page.getByLabel('Disruption duration', { exact: true }).fill('3');
  await page.getByRole('button', { name: 'Schedule disruption', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Simulation update' })).toContainText('Demand surge scheduled for day 8');
  await page.getByRole('button', { name: '+1 day', exact: true }).click();
  await expect(page.locator('.sl-network-bottom')).toContainText('1 active disruption');
  await page.getByRole('slider', { name: 'Review simulation day', exact: true }).fill('3');
  await expect(page.locator('.sl-review-banner')).toContainText('Reviewing day 3');
  await page.getByRole('button', { name: 'Return to latest day', exact: true }).click();
  await expect(page.locator('.sl-review-banner')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Decision journal', exact: true }).click();
  await page.getByLabel('Event category', { exact: true }).selectOption('disruption');
  await expect(page.locator('.sl-event-list')).toContainText('Demand surge');
  expect(external).toEqual([]); expect(errors).toEqual([]);
});
test('play, pause and a finite horizon leave a useful day-by-day replay', async ({ page }) => {
  const { errors } = await openLab(page);
  await controls(page);
  await page.locator('summary').filter({ hasText: 'Run settings' }).click();
  await page.getByLabel('Simulation horizon', { exact: true }).selectOption('14');
  await page.getByLabel('Simulation speed', { exact: true }).selectOption('250');
  await page.getByRole('button', { name: 'Play simulation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run complete', exact: true })).toBeDisabled({ timeout: 15000 });
  await expect(page.getByRole('slider', { name: 'Review simulation day', exact: true })).toHaveValue('14');
  await page.getByRole('slider', { name: 'Review simulation day', exact: true }).fill('0');
  await expect(page.locator('.sl-review-banner')).toContainText('Reviewing day 0');
  await page.locator('.sl-playback').getByRole('button', { name: 'Return to latest day', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run complete', exact: true })).toBeDisabled();
  await expect(page.locator('.sl-network-status')).toContainText('Simulation paused');
  await page.getByRole('button', { name: 'Reset simulation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Play simulation', exact: true })).toBeEnabled();
  expect(errors).toEqual([]);
});
test('starting inputs, local save/load, validated imports and real exports work', async ({ page }) => {
  const { errors } = await openLab(page);
  await page.getByRole('tab', { name: 'Bikes & BOM', exact: true }).click();
  await page.getByLabel('Street Bike price', { exact: true }).fill('1234');
  await page.getByRole('button', { name: 'Save on device', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Simulation update' })).toContainText('Scenario saved');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wcw-supply-chain-scenario-v1')!));
  expect(saved.products.find((p: { id: string }) => p.id === 'street').price).toBe(1234);
  await page.getByLabel('Street Bike price', { exact: true }).fill('555');
  await page.getByRole('button', { name: 'Load saved', exact: true }).click();
  await expect(page.getByLabel('Street Bike price', { exact: true })).toHaveValue('1234');
  const file = page.getByLabel('Import simulation scenario file', { exact: true });
  await file.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 42 })) });
  await expect(page.getByRole('status', { name: 'Simulation update' })).toContainText('Invalid scenario');
  expect(await page.getByLabel('Street Bike price', { exact: true }).inputValue()).toBe('1234');
  saved.products[0].price = 777;
  await file.setInputFiles({ name: 'good.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
  await expect(page.getByLabel('Street Bike price', { exact: true })).toHaveValue('777');
  await page.getByRole('button', { name: '+7 days', exact: true }).click();
  await expect(page.getByLabel('Street Bike price', { exact: true })).toBeDisabled();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Full run JSON', exact: true }).click();
  const exportFile = await downloaded, exported = JSON.parse(await readFile((await exportFile.path())!, 'utf8'));
  expect(exported.audit.balanced).toBe(true); expect(exported.finalState.day).toBe(7); expect(exported.finalState.orders.length).toBeGreaterThan(0);
  const csv = page.waitForEvent('download'); await page.getByRole('button', { name: 'Daily ledger CSV', exact: true }).click();
  const csvFile = await csv, text = await readFile((await csvFile.path())!, 'utf8'); expect(text.split('\n')).toHaveLength(9); expect(text).toContain('operating_result_to_date');
  expect(errors).toEqual([]);
});
test('the lab has a readable desktop layout and a useful narrow-screen network without overflow', async ({ page }) => {
  const { errors } = await openLab(page);
  await page.getByRole('button', { name: '+7 days', exact: true }).click();
  await page.screenshot({ path: '/tmp/wcw-supply-lab-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: /Adjust policies & disruptions/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Interactive supply-chain network', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.locator('.sl-network').screenshot({ path: '/tmp/wcw-supply-lab-mobile-network.png' });
  await controls(page);
  await page.getByRole('slider', { name: 'Demand multiplier', exact: true }).fill('1.5');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  expect(errors).toEqual([]);
});
