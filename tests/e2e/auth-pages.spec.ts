import { expect, test, type Page } from '@playwright/test';

/** Loads an auth page while recording any request sent to a WorkOS host. */
async function openWithoutWorkOs(page: Page, path: string): Promise<void> {
  const workOsRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).hostname.includes('workos')) workOsRequests.push(request.url());
  });
  await page.goto(path);
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('h1')).toBeVisible();
  expect(workOsRequests).toEqual([]);
}

async function expectOneHeadingAndNoOverflow(page: Page): Promise<void> {
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1')).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

async function expectEmailField(page: Page, autocomplete: 'email' | 'username'): Promise<void> {
  const email = page.locator('input[type="email"]');
  await expect(email).toHaveCount(1);
  await expect(email).toHaveAccessibleName(/email/i);
  await expect(email).toHaveAttribute('autocomplete', autocomplete);
  await expect(email).toHaveAttribute('autocapitalize', 'none');
  await expect(email).toHaveAttribute('autocorrect', 'off');
  await expect(email).toHaveAttribute('spellcheck', 'false');
}

async function expectPasswordToggle(
  page: Page,
  autocomplete: 'current-password' | 'new-password'
): Promise<void> {
  // Located by autocomplete so the locator survives the type switching to text.
  const password = page.locator(`input[autocomplete="${autocomplete}"]`).first();
  await expect(password).toHaveAccessibleName(/password/i);
  await expect(password).toHaveAttribute('type', 'password');
  await password.fill('correct horse battery staple');
  await page.getByRole('button', { name: /show/i }).first().click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: /hide/i }).first().click();
  await expect(password).toHaveAttribute('type', 'password');
}

test.describe('Our own auth pages, home page routing & site metadata files', () => {
  test('sign-in has labelled email/password fields, a working password toggle and no WorkOS request', async ({
    page,
  }) => {
    await openWithoutWorkOs(page, '/sign-in');
    await expect(page).toHaveURL(/\/sign-in$/);
    await expectOneHeadingAndNoOverflow(page);
    await expectEmailField(page, 'username');
    await expectPasswordToggle(page, 'current-password');
  });

  test('forgot-password has a labelled email field and no WorkOS request', async ({ page }) => {
    await openWithoutWorkOs(page, '/forgot-password');
    await expectOneHeadingAndNoOverflow(page);
    await expectEmailField(page, 'email');
  });

  test('reset-password has labelled new-password fields, a working toggle and no WorkOS request', async ({
    page,
  }) => {
    await openWithoutWorkOs(page, '/reset-password?token=x');
    await expectOneHeadingAndNoOverflow(page);
    await expectPasswordToggle(page, 'new-password');
  });

  test('new password guidance stays above the input, and validation focuses and clears the field error', async ({
    page,
  }) => {
    await openWithoutWorkOs(page, '/reset-password?token=x');
    const password = page.getByLabel('New password', { exact: true });
    const hint = page.getByText('At least 8 characters — avoid common words or your email.');
    const submit = page.getByRole('button', { name: 'Set new password' });
    await expect(password).toHaveAccessibleDescription(await hint.innerText());
    await expect(password).toHaveAttribute('aria-invalid', 'false');
    await expect(page.getByText('Enter a new password.')).toHaveCount(0);
    const hintBox = await hint.boundingBox();
    const passwordBox = await password.boundingBox();
    expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(passwordBox!.y);

    await submit.click();
    await expect(password).toBeFocused();
    await expect(password).toHaveAttribute('aria-invalid', 'true');
    await expect(password).toHaveAccessibleDescription(/Error: Enter a new password\./);
    await expect(page.getByText('Error: Enter a new password.')).toBeVisible();
    await submit.click();
    await expect(password).toBeFocused();

    await password.fill('correct horse battery staple');
    await expect(password).toHaveAttribute('aria-invalid', 'false');
    await expect(password).toHaveAccessibleDescription(await hint.innerText());
    await expect(page.getByText('Error: Enter a new password.')).toHaveCount(0);
  });

  test('closed sign-up shows no form, ?mode=sign-up lands there and unknown errors are not echoed', async ({
    page,
  }) => {
    await page.goto('/sign-in?mode=sign-up');
    await expect(page).toHaveURL(/\/sign-up(\?|$)/);
    await expectOneHeadingAndNoOverflow(page);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);

    const probe = 'zz-unknown-error-probe';
    await page.goto(`/sign-in?error=${probe}`);
    await expectOneHeadingAndNoOverflow(page);
    await expect(page.locator('body')).not.toContainText(probe, { useInnerText: true });
  });

  test('expired recovery links offer a way to start again without exposing a form', async ({ page }) => {
    await openWithoutWorkOs(page, '/reset-password');
    await expect(page.getByRole('heading', { name: 'Reset link expired' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Request a new link' })).toHaveAttribute(
      'href', '/forgot-password'
    );
    await expect(page.locator('form')).toHaveCount(0);
    await openWithoutWorkOs(page, '/verify-email');
    await expect(page.getByRole('heading', { name: 'Verification code expired' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/sign-in');
    await expect(page.locator('form')).toHaveCount(0);
    await expectOneHeadingAndNoOverflow(page);
  });

  test('signed-in logo click from /course lands on the home page with a Go to Course link', async ({
    page,
  }, testInfo) => {
    await page.goto('/');
    const status = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId, email: `${workosUserId}@example.com` }),
      });
      return res.status;
    }, `wos_e2e_logo_${testInfo.project.name}_${Date.now()}`);
    expect(status).toBe(200);

    await page.goto('/course');
    await expect(
      page.locator('footer a[href="mailto:support@introclaude.online"]')
    ).toBeVisible();
    await page.getByRole('link', { name: 'Introclaude home' }).first().click();
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await expectOneHeadingAndNoOverflow(page);
    await expect(page.getByText(/CCAR-F v1\.2/i).first()).toBeVisible();
    await expect(
      page.locator('footer a[href="mailto:support@introclaude.online"]')
    ).toBeVisible();

    const primary = page.locator('.btn-primary');
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText('Go to Course');
    await expect(primary).toHaveAttribute('href', '/course');
  });

  test('serves icons, social image, manifest, robots.txt and sitemap.xml', async ({ request }) => {
    for (const path of [
      '/favicon.ico',
      '/icon.svg',
      '/apple-icon.png',
      '/opengraph-image',
      '/manifest.webmanifest',
      '/robots.txt',
      '/sitemap.xml',
    ]) {
      expect((await request.get(path)).status(), path).toBe(200);
    }
  });
});
