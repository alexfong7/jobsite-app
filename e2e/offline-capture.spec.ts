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
}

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
  await expect(page.locator('.sync.wait')).toContainText('1 waiting');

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
