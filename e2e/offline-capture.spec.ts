import { expect, test, type Page } from '@playwright/test';

/** A real JPEG drawn by the browser, so it goes through the same resize path as a camera photo. */
async function cameraPhoto(page: Page) {
  const b64 = await page.evaluate(async () => {
    const c = new OffscreenCanvas(1600, 1200); const x = c.getContext('2d')!;
    x.fillStyle = '#7aa7d6'; x.fillRect(0, 0, 1600, 1200); x.fillStyle = '#8a6a48'; x.fillRect(0, 760, 1600, 440);
    x.fillStyle = '#d6b27a'; for (let i = 0; i < 9; i++) x.fillRect(240 + i * 128, 300, 28, 460);
    const u = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    let s = ''; for (const v of u) s += String.fromCharCode(v); return btoa(s);
  });
  return { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

async function newCompanyWithProject(page: Page, projectName: string) {
  return signUp(page, projectName);
}

async function signUp(page: Page, projectName: string) {
  const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.test`;
  await page.goto('/signup');
  await page.locator('#companyName').fill('Fictional Test Builders');
  await page.locator('#name').fill('Test Owner');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill('e2e password 123');
  await page.locator('form button.pri').click();
  await page.waitForURL('/');
  await page.goto('/projects');
  await page.getByRole('button', { name: /new project|create your first project/i }).first().click();
  await page.locator('#p_name').fill(projectName);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: projectName })).toBeVisible();
  return { email, password: 'e2e password 123' };
}

const outboxCount = (page: Page) => page.evaluate(() => new Promise<number>((res) => {
  const r = indexedDB.open('jobsite'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').count(); q.onsuccess = () => res(q.result); };
}));

const serverPhotoCount = (page: Page) => page.evaluate(async () => {
  const id = location.pathname.split('/').pop();
  const r = await fetch(`/api/projects/${id}/photos`); return (await r.json()).photos.length as number;
});

test('a photo taken with no signal is kept on the phone and uploads once signal returns', async ({ page, context }) => {
  await newCompanyWithProject(page, 'Offline Test Garage');
  await context.setOffline(true);
  await page.locator('input[type=file]').first().setInputFiles(await cameraPhoto(page));
  await page.locator('.modal select').selectOption('Framing');
  await page.locator('.modal input').last().fill('Header over garage door');
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByText(/saved on this phone/)).toBeVisible();
  await expect(page.getByText(/1 not uploaded yet/)).toBeVisible();
  await expect(page.locator('.sync.wait')).toContainText('1 pending');

  // Survives a reload while still offline? The page itself needs the network in dev, so we check
  // the stored copy directly: the photo is in the device's outbox.
  const stored = await page.evaluate(() => new Promise<number>((res) => {
    const r = indexedDB.open('jobsite'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').count(); q.onsuccess = () => res(q.result); };
  }));
  expect(stored).toBe(1);

  await context.setOffline(false);
  await expect(page.locator('.sync.ok')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.thumb:not(.pending)')).toHaveCount(1);
  expect(await serverPhotoCount(page)).toBe(1);
});

test('if the upload reply is lost, the retry does not create a second copy', async ({ page }) => {
  await newCompanyWithProject(page, 'Lost Reply Kitchen');
  let first = true;
  await page.route('**/api/projects/*/photos/*', async (route) => {
    if (route.request().method() === 'PUT' && first) {
      first = false;
      await route.fetch();          // the server receives and stores the photo...
      return route.abort('failed'); // ...but the phone never hears back.
    }
    return route.continue();
  });
  await page.locator('input[type=file]').first().setInputFiles(await cameraPhoto(page));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => first).toBe(false);                               // first attempt made, reply dropped
  await expect(page.locator('.sync.wait')).toBeVisible();                   // phone still thinks it is waiting
  await expect(page.locator('.sync.ok')).toBeVisible({ timeout: 30_000 }); // retried after back-off
  expect(await serverPhotoCount(page)).toBe(1);
  await expect(page.locator('.thumb:not(.pending)')).toHaveCount(1);
});

test('on a shared phone, the next person cannot see or upload a waiting capture, and it uploads when its owner signs back in', async ({ page, context }) => {
  const first = await signUp(page, 'Shared Phone Deck');
  const projectUrl = page.url();
  await context.setOffline(true);
  await page.locator('input[type=file]').first().setInputFiles(await cameraPhoto(page));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.sync.wait')).toContainText('1 pending');

  // Sign out while the photo is still waiting: the app warns, then locks it.
  await context.setOffline(false);
  await page.route('**/api/projects/*/photos/*', (route) => route.abort('failed')); // keep it waiting for now
  await page.getByRole('button', { name: /more/i }).click();
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page.getByText(/1 capture has not uploaded yet/)).toBeVisible();
  await page.getByRole('button', { name: 'Sign out anyway' }).click();
  await page.waitForURL('**/login');
  await page.unroute('**/api/projects/*/photos/*');

  // A different person signs up on the same phone.
  await signUp(page, 'Second Person Patio');
  expect(await outboxCount(page)).toBe(1);                         // still stored on the device...
  await expect(page.locator('.sync.ok')).toBeVisible();            // ...but not shown to this person
  await expect(page.locator('.thumb.pending')).toHaveCount(0);
  const keys = await page.evaluate(() => new Promise<number>((res) => {
    const r = indexedDB.open('jobsite'); r.onsuccess = () => { const q = r.result.transaction('keys').objectStore('keys').count(); q.onsuccess = () => res(q.result); };
  }));
  expect(keys).toBe(1);                                            // only this person's key is on the phone
  await page.waitForTimeout(3000);
  expect(await outboxCount(page)).toBe(1);                         // and it was not uploaded under their account

  // The original person signs back in: it uploads to their project.
  await page.getByRole('button', { name: /more/i }).click();
  await page.getByRole('button', { name: /sign out/i }).click();
  await page.waitForURL('**/login');
  await page.locator('#email').fill(first.email);
  await page.locator('#password').fill(first.password);
  await page.locator('form button.pri').click();
  await page.waitForURL('/');
  await page.goto(projectUrl);
  await expect(page.locator('.sync.ok')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => outboxCount(page)).toBe(0);
  expect(await serverPhotoCount(page)).toBe(1);
});

test('a receipt captured with no signal is kept locked on the phone and reaches the office once signal returns', async ({ page, context }) => {
  await signUp(page, 'Receipt Test Shed');
  await page.goto('/receipts');
  await context.setOffline(true);
  await page.locator('input[type=file]').first().setInputFiles({ ...(await cameraPhoto(page)), name: 'receipt.jpg' });
  await page.getByPlaceholder('e.g. Valley Lumber').fill('Fictional Hardware Co');
  await page.getByPlaceholder('0.00').fill('42.17');
  await page.getByRole('button', { name: 'Save receipt' }).click();
  await expect(page.locator('.sync.wait')).toContainText('1 pending');
  expect(await outboxCount(page)).toBe(1);
  // What is stored on the phone is sealed: the vendor name is not readable in IndexedDB.
  const plain = await page.evaluate(() => new Promise<boolean>((res) => {
    const r = indexedDB.open('jobsite'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAll(); q.onsuccess = () => res(JSON.stringify(q.result).includes('Fictional Hardware')); };
  }));
  expect(plain).toBe(false);

  await context.setOffline(false);
  await expect(page.locator('.sync.ok')).toBeVisible({ timeout: 20_000 });
  const rows = await page.evaluate(async () => (await (await fetch('/api/receipts?status=all')).json()).receipts as { vendor: string; amountCents: number; status: string }[]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ vendor: 'Fictional Hardware Co', amountCents: 4217, status: 'needs_review' });
});
