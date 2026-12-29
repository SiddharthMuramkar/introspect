import { expect, test, type Page } from '@playwright/test';

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

async function measureContrastRatio(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    function parseRgba(input: string): Rgba {
      const m = input.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
      if (!m) return { r: 0, g: 0, b: 0, a: 0 };
      return {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: m[4] === undefined ? 1 : Number(m[4]),
      };
    }

    function effectiveBg(el: Element | null): Rgba {
      let curr: Element | null = el;
      while (curr) {
        const bg = parseRgba(getComputedStyle(curr).backgroundColor);
        if (bg.a > 0.05) return bg;
        curr = curr.parentElement;
      }
      return parseRgba(getComputedStyle(document.body).backgroundColor);
    }

    function luminance({ r, g, b }: Rgba): number {
      const channels = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }

    const el = document.querySelector(sel);
    if (!el) throw new Error(`Element not found for contrast check: ${sel}`);
    const fg = parseRgba(getComputedStyle(el).color);
    const bg = effectiveBg(el);
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }, selector);
}

test.describe('Foundation landing page, settled chrome, accessibility & sign-out draft purge', () => {
  test('signed-out / renders the landing page with settled dark tokens, WCAG AA contrast, keyboard focus, and zero overflow', async ({
    page,
  }) => {
    await page.goto('/');

    // Visual tokens: Editorial Obsidian canvas #0d0f12, single filled primary CTA #eef0f4 -> #0d0f12, Hanken Grotesk h1
    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bodyBg).toBe('rgb(13, 15, 18)');

    const h1 = page.locator('h1');
    await expect(h1).toHaveCount(1);
    await expect(h1).toBeVisible();
    const h1Font = await h1.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(h1Font.toLowerCase()).toContain('hanken grotesk');

    const primaryButtons = page.locator('.btn-primary');
    await expect(primaryButtons).toHaveCount(1);
    await expect(primaryButtons.first()).toHaveAttribute('href', '/lessons/topic-1-1-lesson-1');
    await expect(primaryButtons.first()).toHaveText('Try the first lesson');
    await expect(page.getByText('Free. No account needed for the first lesson.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create a free account' })).toHaveCount(0);
    await expect(
      page.locator('header').getByRole('link', { name: 'About the exam' })
    ).toHaveAttribute('href', '/course/overview');
    await expect(
      page.locator('header').getByRole('link', { name: 'Sign in' })
    ).toHaveAttribute('href', '/sign-in');

    const ctaColors = await primaryButtons.first().evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      fg: getComputedStyle(el).color,
    }));
    expect(ctaColors.bg).toBe('rgb(238, 240, 244)');
    expect(ctaColors.fg).toBe('rgb(13, 15, 18)');

    // CCA-F Course content present, zero prototype model/effort selectors
    await expect(page.getByText(/CCAR-F v1\.2/i).first()).toBeVisible();
    await expect(page.getByText(/Think before answering/i)).toHaveCount(0);
    await expect(page.locator('#diagnostics-variant')).toHaveCount(0);

    // WCAG AA contrast (>= 4.5:1)
    expect(await measureContrastRatio(page, 'h1')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.btn-primary')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.text-ink-muted')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.text-ink-faint')).toBeGreaterThanOrEqual(4.5);

    // Zero horizontal overflow across desktop & 390px mobile
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Keyboard Tab navigation yields a visible focus ring
    await page.keyboard.press('Tab');
    const focusInfo = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return null;
      const style = getComputedStyle(el);
      return {
        tag: el.tagName,
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      };
    });
    expect(focusInfo).not.toBeNull();
    expect(focusInfo?.tag).toBe('A');
    expect(focusInfo?.outlineStyle).not.toBe('none');
    expect(focusInfo?.outlineWidth ?? 0).toBeGreaterThanOrEqual(2);

    // Site footer support email link: visible text, mailto href, AA contrast, focus ring, and mobile fit
    const footer = page.locator('footer');
    await expect(footer).toContainText('Write to us at support@introclaude.online');
    const supportLink = footer.getByRole('link', { name: 'support@introclaude.online' });
    await expect(supportLink).toHaveAttribute('href', 'mailto:support@introclaude.online');
    await expect(supportLink).toBeVisible();
    expect(await measureContrastRatio(page, 'footer a[href^="mailto:"]')).toBeGreaterThanOrEqual(
      4.5
    );
    const supportBox = await supportLink.boundingBox();
    const viewportWidth = page.viewportSize()?.width ?? 1280;
    expect(supportBox).not.toBeNull();
    expect(supportBox!.x).toBeGreaterThanOrEqual(0);
    expect(supportBox!.x + supportBox!.width).toBeLessThanOrEqual(viewportWidth);
    await supportLink.focus();
    const supportFocus = await supportLink.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        matchesFocusVisible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      };
    });
    expect(supportFocus.matchesFocusVisible).toBe(true);
    expect(supportFocus.outlineStyle).not.toBe('none');
    expect(supportFocus.outlineWidth).toBeGreaterThanOrEqual(2);

    // Interactive landing page lesson + Tutor preview answers both questions without network calls
    await page.getByTestId('landing-preview-question-harness').click();
    const tutorResponse = page.getByTestId('landing-preview-tutor-response');
    await expect(tutorResponse).toBeVisible();
    await expect(tutorResponse).toContainText('What does the harness do?');
    await expect(tutorResponse).toContainText(
      "It's the program around Claude. Claude asks for a tool, the harness runs it and hands back the result."
    );

    await page.getByTestId('landing-preview-question-example').click();
    await expect(tutorResponse).toContainText('Show me a real example');
    await expect(tutorResponse).toContainText(
      'A customer wants a refund. Claude asks for the order, your code looks it up, and Claude sees it was already refunded. So it skips the refund and replies.'
    );
  });

  test('signed-in chrome renders slim h-14 TopNav with zero sidebars/bottom-bars, zero model toggles, and sign-out invalidates session & purges browser drafts', async ({
    page,
  }, testInfo) => {
    const uid = `wos_e2e_foundation_${testInfo.project.name}_${Date.now()}`;
    const email = `${uid}@example.com`;
    await page.goto('/');

    // Authenticate via non-production test adapter endpoint (sets HttpOnly signed cookie + upserts learners row)
    const signInResult = await page.evaluate(
      async ({ workosUserId, userEmail }) => {
        const res = await fetch('/auth/test-session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workosUserId,
            email: userEmail,
          }),
        });
        return { status: res.status, body: await res.json() };
      },
      { workosUserId: uid, userEmail: email }
    );
    expect(signInResult.status).toBe(200);
    expect(signInResult.body.ok).toBe(true);

    // Seed local browser drafts before reloading signed-in view
    await page.evaluate(() => {
      window.localStorage.setItem(
        'introspect:proto:draft:sess_e2e:sim_1',
        JSON.stringify({ dirty: true, draft: { notes: 'Secret local draft' } })
      );
      window.localStorage.setItem('introspect_exam_buffer_1', JSON.stringify({ pick: 'opt_a' }));
      window.sessionStorage.setItem('introspect:session:tab_scroll', '420');
    });

    await page.goto('/course');

    // Verify slim h-14 (56px) TopNav chrome
    const header = page.locator('header').first();
    await expect(header).toBeVisible();
    const headerBox = await header.boundingBox();
    expect(headerBox).not.toBeNull();
    expect(Math.round(headerBox!.height)).toBe(56);
    expect(await header.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
    await expect(header.getByRole('link', { name: 'Introclaude home' })).toHaveAttribute('href', '/');

    const primaryNav = page.getByRole('navigation', { name: 'Primary' });
    await expect(primaryNav.getByRole('link', { name: 'Course', exact: true })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await expect(primaryNav.getByRole('link', { name: 'Course', exact: true })).toHaveAttribute(
      'href',
      '/course'
    );
    await expect(primaryNav.getByRole('link', { name: 'Mock exams' })).toHaveAttribute(
      'href',
      '/mocks'
    );
    const isPhone = (page.viewportSize()?.width ?? 0) < 640;
    await expect(primaryNav.getByRole('link', { name: 'About the exam' })).toHaveCount(
      isPhone ? 0 : 1
    );

    // ZERO persistent desktop sidebars & ZERO mobile bottom tab bars
    await expect(page.locator('aside')).toHaveCount(0);
    const hasBottomTabBar = await page.evaluate(() => {
      const navs = Array.from(document.querySelectorAll('nav, [role="tablist"]'));
      return navs.some((el) => {
        const st = getComputedStyle(el);
        return st.position === 'fixed' && st.bottom === '0px';
      });
    });
    expect(hasBottomTabBar).toBe(false);

    // Zero model/effort adjusters anywhere
    await expect(page.getByText(/Think before answering/i)).toHaveCount(0);
    await expect(page.locator('select')).toHaveCount(0);

    // Zero horizontal overflow and WCAG AA contrast
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
    expect(await measureContrastRatio(page, 'h1')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.btn-primary')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, 'nav[aria-label="Primary"] a')).toBeGreaterThanOrEqual(
      4.5
    );

    await expect(
      page.locator('footer a[href="mailto:support@introclaude.online"]')
    ).toBeVisible();

    // Verify authenticated API works before sign-out
    const beforeSignOutStatus = await page.evaluate(async () => {
      const res = await fetch('/api/lesson/drafts', { credentials: 'same-origin' });
      return res.status;
    });
    expect(beforeSignOutStatus).toBe(200);

    // Keyboard Escape closes the account popover and returns focus, then reopen and Sign out
    const accountBtn = page.getByRole('button', { name: 'Account' });
    const accountMenu = page.getByTestId('account-menu');
    await accountBtn.focus();
    await page.keyboard.press('Enter');
    await expect(accountMenu).toBeVisible();
    await expect(accountMenu).toContainText(email);
    const menuOverview = accountMenu.getByRole('link', { name: 'About the exam' });
    if (isPhone) {
      await expect(menuOverview).toHaveAttribute('href', '/course/overview');
    } else {
      await expect(menuOverview).toBeHidden();
    }
    await page.keyboard.press('Escape');
    await expect(accountMenu).toBeHidden();
    await expect(accountBtn).toBeFocused();

    // Sign out via account menu
    await accountBtn.click();
    const signOutBtn = accountMenu.getByRole('button', { name: 'Sign out' });
    await expect(signOutBtn).toBeVisible();
    await Promise.all([
      page.waitForURL((url) => url.pathname === '/'),
      signOutBtn.click(),
    ]);

    // Signed-out landing page is shown again
    await expect(page.getByRole('link', { name: 'Try the first lesson' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Account' })).toHaveCount(0);

    // Local browser drafts in both localStorage and sessionStorage MUST be purged
    const remainingDraftKeys = await page.evaluate(() => {
      const found: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && (k.startsWith('introspect:') || k.startsWith('introspect_'))) found.push(`ls:${k}`);
      }
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i);
        if (k && (k.startsWith('introspect:') || k.startsWith('introspect_'))) found.push(`ss:${k}`);
      }
      return found;
    });
    expect(remainingDraftKeys).toEqual([]);

    // Server session is ended: protected API now returns 401
    const afterSignOutStatus = await page.evaluate(async () => {
      const res = await fetch('/api/lesson/drafts', { credentials: 'same-origin' });
      return res.status;
    });
    expect(afterSignOutStatus).toBe(401);
  });
});
