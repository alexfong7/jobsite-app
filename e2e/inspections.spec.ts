import { expect, test } from '@playwright/test';

// Fictional company and project. Builds a checklist from a starting template, books an
// inspection, records a failed visit with corrections and books the reinspection.
test('inspection checklist: template, schedule, failed visit with corrections, reinspection', async ({ page }) => {
  const email = `e2e-insp-${Date.now()}@example.test`;
  await page.goto('/signup');
  await page.locator('#companyName').fill('Fictional Test Builders');
  await page.locator('#name').fill('Test Owner');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill('e2e password 123');
  await page.locator('form button.pri').click();
  await page.waitForURL('/');
  await page.goto('/projects');
  await page.getByRole('button', { name: /new project|create your first project/i }).first().click();
  await page.locator('#p_name').fill('Test ADU');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Test ADU' })).toBeVisible();

  await page.getByRole('tab', { name: /inspections/i }).click();
  await page.getByRole('button', { name: 'Choose a starting template' }).click();
  await page.getByRole('button', { name: /ADU/ }).first().click();
  await page.getByRole('button', { name: /^Add \d+ inspections$/ }).click();
  const framing = page.getByRole('button', { name: /Framing/ }).first();
  await expect(framing).toBeVisible();

  // Book it for today, then record a failed visit with two corrections.
  await framing.click();
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  await page.getByLabel('Date', { exact: true }).fill(today);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.modal').getByText('Scheduled', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Record result' }).click();
  await page.getByRole('radio', { name: 'Fail' }).click();
  await page.getByLabel('Correction 1').fill('Add hold-down at north shear wall');
  await page.getByRole('button', { name: '+ Add another correction' }).click();
  await page.getByLabel('Correction 2').fill('Nail plates at plumbing wall');
  await page.getByRole('button', { name: 'Save result' }).click();
  await expect(page.locator('.modal').getByText('Failed: corrections')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Add hold-down at north shear wall' }).click();
  await expect(page.getByRole('checkbox', { name: 'Add hold-down at north shear wall' })).toBeChecked();

  // Book the reinspection; the server agrees it is scheduled again with one recorded visit.
  const next = new Date(Date.now() + 3 * 864e5 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  await page.getByLabel('Reinspection date').fill(next);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.modal').getByText('Scheduled', { exact: true })).toBeVisible();
  const server = await page.evaluate(async () => {
    const id = location.pathname.split('/').pop();
    const r = await (await fetch(`/api/projects/${id}/inspections`)).json();
    const f = r.inspections.find((i: any) => /Framing/.test(i.name));
    return { status: f.status, visits: f.results.length, done: f.results[0].corrections.filter((c: any) => c.done).length };
  });
  expect(server).toEqual({ status: 'scheduled', visits: 1, done: 1 });
});
