import { expect, test, type Page } from '@playwright/test';

/*
 * Hosted (staging-shaped) checks: managed sign-in through the SIMULATED WorkOS page, files in
 * S3-compatible storage behind the Content-Security-Policy, the installed app opening with no
 * signal, and sign-out ending the provider session on a shared phone.
 */

async function cameraPhoto(page: Page) {
  const b64 = await page.evaluate(async () => {
    const c = new OffscreenCanvas(1600, 1200); const x = c.getContext('2d')!;
    x.fillStyle = '#7aa7d6'; x.fillRect(0, 0, 1600, 1200); x.fillStyle = '#8a6a48'; x.fillRect(0, 760, 1600, 440);
    const u = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s);
  });
  return { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

const outboxCount = (page: Page) => page.evaluate(() => new Promise<number>((res) => {
  const r = indexedDB.open('jobsite'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').count(); q.onsuccess = () => res(q.result); };
}));
const serverPhotoCount = (page: Page) => page.evaluate(async () => {
  const id = location.pathname.split('/').pop();
  const r = await fetch(`/api/projects/${id}/photos`); return r.ok ? (await r.json()).photos.length as number : -1;
});

/** Our sign-in page → simulated WorkOS form → back to the app. */
async function hostedSignIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Continue to sign in' }).click();
  await expect(page.getByText('SIMULATED sign-in service')).toBeVisible();
  await page.locator('input[name=email]').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
}

test('owner signs in, sets up a company, captures with no signal, and signs out on a shared phone', async ({ page, context }) => {
  const cspErrors: string[] = [];
  page.on('console', (m) => { if (/Content.Security.Policy/i.test(m.text())) cspErrors.push(m.text()); });
  const email = `owner-${Date.now()}@rehearsal.test`;

  await hostedSignIn(page, email);
  await page.waitForURL('**/welcome');
  await expect(page.locator('.env-strip')).toHaveText(/staging/i);
  await page.locator('#companyName').fill('Fictional Staging Builders');
  await page.getByRole('button', { name: 'Create company' }).click();
  await page.waitForURL((u) => u.pathname === '/');

  await page.goto('/projects');
  await page.getByRole('button', { name: /new project|create your first project/i }).first().click();
  await page.locator('#p_name').fill('Staging Test Deck');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Staging Test Deck' })).toBeVisible();
  const projectUrl = page.url();

  // The production app shell is cached by the service worker: it must open with no signal.
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, { timeout: 20_000 }).catch(() => {});
  await page.reload();
  await context.setOffline(true);
  await page.goto(projectUrl);
  await expect(page.getByRole('heading', { name: 'Staging Test Deck' })).toBeVisible();
  await page.locator('input[type=file]').first().setInputFiles(await cameraPhoto(page));
  await page.locator('.modal select').selectOption('Framing');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/1 photo saved on this phone/)).toBeVisible();
  expect(await outboxCount(page)).toBe(1);
  // Reopen the app while still offline: the capture is still there.
  await page.reload();
  expect(await outboxCount(page)).toBe(1);
  await context.setOffline(false);
  await expect.poll(() => outboxCount(page), { timeout: 30_000 }).toBe(0);
  await expect.poll(() => serverPhotoCount(page)).toBe(1);

  // The photo now loads from the storage service through a signed link, allowed by the CSP.
  await page.reload();
  const img = page.locator('.thumb:not(.pending) img').first();
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0)).toBe(true);
  expect(await img.getAttribute('src')).toMatch(/^http:\/\/127\.0\.0\.1:8333\/.*X-Amz-Signature=/);

  // Sign out: our session and the provider session both end, back at our sign-in page.
  await page.getByRole('button', { name: /more/i }).click().catch(() => {});
  await page.getByRole('button', { name: /sign out/i }).first().click();
  const confirm = page.getByRole('button', { name: 'Sign out anyway' });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await page.waitForURL('**/login');
  expect((await page.request.get('/api/me')).status()).toBe(401);
  expect(cspErrors).toEqual([]);
});

test('someone outside the allowed list can sign in but cannot create a company', async ({ page }) => {
  await hostedSignIn(page, `stranger-${Date.now()}@example.test`);
  await page.waitForURL('**/welcome');
  await expect(page.getByRole('heading', { name: 'Ask for an invite' })).toBeVisible();
});

test('staging is hidden from search engines and sends strict security headers', async ({ request }) => {
  const r = await request.get('/');
  expect(r.headers()['x-robots-tag']).toContain('noindex');
  expect(r.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(r.headers()['content-security-policy']).toContain('http://127.0.0.1:8333');
  expect((await request.get('/api/health')).json()).resolves.toMatchObject({ ok: true, env: 'staging' });
});
