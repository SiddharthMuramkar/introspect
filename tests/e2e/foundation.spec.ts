import { expect, test, type Page } from '@playwright/test';
import { contrastRatio } from './helpers/text-contrast';

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

async function measureContrastRatio(
  page: Page,
  selector: string,
  foreground: 'color' | 'borderTopColor' = 'color'
): Promise<number> {
  const { fg, bg } = await page.evaluate(({ selector, foreground }) => {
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

    const el = document.querySelector(selector);
    if (!el) throw new Error(`Element not found for contrast check: ${selector}`);
    const fg = parseRgba(getComputedStyle(el)[foreground]);
    const bg = effectiveBg(el);
    return { fg: [fg.r, fg.g, fg.b], bg: [bg.r, bg.g, bg.b] };
  }, { selector, foreground });
  return contrastRatio(fg, bg);
}

test.describe('Foundation landing page, settled chrome, accessibility & sign-out draft purge', () => {
  test('the visitor header stays readable over scrolled content and respects display preferences', async ({
    page,
  }) => {
    await page.goto('/course/overview');

    const header = page.getByRole('banner');
    const overview = header.getByRole('link', { name: 'About the exam' });
    await expect(overview).toHaveAttribute('aria-current', 'page');
    await expect(header).toHaveCSS('position', 'sticky');
    expect((await header.boundingBox())?.height).toBe(56);
    await expect(header).toHaveCSS('backdrop-filter', 'blur(18px) saturate(1.5)');
    await expect(page.locator('html')).toHaveCSS('scroll-padding-top', '56px');

    const activePill = await overview.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        backgroundColor: style.backgroundColor,
        fontWeight: Number.parseInt(style.fontWeight, 10),
      };
    });
    expect(activePill.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(activePill.backgroundColor).not.toBe('transparent');
    expect(activePill.fontWeight).toBeGreaterThanOrEqual(600);

    // Scroll a solid light element behind the sticky header to test readability in both Light and Dark modes.
    const scrollTarget = 250;
    await page.evaluate((scrollTarget) => {
      const content = document.createElement('div');
      content.style.cssText =
        `position: absolute; inset: 12rem 0 auto; height: calc(100vh + ${scrollTarget}px); background: white`;
      document.body.append(content);
      window.scrollTo(0, scrollTarget);
    }, scrollTarget);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(scrollTarget - 5);

    const sampleHeaderOverWhite = async () => {
      const screenshot = await page.screenshot({ scale: 'css' });
      return page.evaluate(async (png) => {
        const image = new Image();
        image.src = png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        const backdrop = ctx.getImageData(10, 28, 1, 1).data;
        const activeLink = document.querySelector('header a[aria-current="page"]')!;
        function sample(color: string) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        }
        return {
          backdrop: Array.from(backdrop),
          text: sample(getComputedStyle(activeLink).color),
        };
      }, `data:image/png;base64,${screenshot.toString('base64')}`);
    };

    // Light mode: crisp frosted white glass over white content with dark ink >= 4.5:1
    const lightOverWhite = await sampleHeaderOverWhite();
    expect(lightOverWhite.backdrop[0]).toBeGreaterThan(200);
    expect(contrastRatio(lightOverWhite.text, lightOverWhite.backdrop)).toBeGreaterThanOrEqual(4.5);

    // Dark mode: translucent Obsidian glass over white content stays legible >= 4.5:1
    await page.emulateMedia({ colorScheme: 'dark' });
    // The active pill transitions its ink and background when the color scheme changes.
    await expect(overview).toHaveCSS('color', 'rgb(245, 245, 247)');
    await expect(overview).toHaveCSS('background-color', 'rgb(37, 41, 52)');
    const darkOverWhite = await sampleHeaderOverWhite();
    expect(darkOverWhite.backdrop[0]).toBeGreaterThan(32);
    expect(contrastRatio(darkOverWhite.text, darkOverWhite.backdrop)).toBeGreaterThanOrEqual(4.5);
    await page.emulateMedia({ colorScheme: null });

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });
    await expect(header).toHaveCSS('backdrop-filter', 'none');
    expect(await header.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/);

    await cdp.detach();
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(header).toHaveCSS('backdrop-filter', 'none');
    await expect(header).toHaveCSS('box-shadow', 'none');
  });

  test('signed-out / renders the landing page with adaptive Light & Dark tokens, WCAG AA contrast, keyboard focus, and zero overflow', async ({
    page,
  }) => {
    await page.goto('/');

    // Default Light mode: Apple Paper canvas, System Blue primary action, and Hanken Grotesk display type.
    const lightBodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(lightBodyBg).toBe('rgb(245, 245, 247)');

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

    const lightCtaColors = await primaryButtons.first().evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      fg: getComputedStyle(el).color,
    }));
    expect(lightCtaColors.bg).toBe('rgb(0, 113, 227)');
    expect(lightCtaColors.fg).toBe('rgb(255, 255, 255)');

    // CCA-F Course content present, zero prototype model/effort selectors
    await expect(page.getByText(/CCAR-F v1\.2/i).first()).toBeVisible();
    await expect(page.getByText(/Think before answering/i)).toHaveCount(0);
    await expect(page.locator('#diagnostics-variant')).toHaveCount(0);

    // WCAG AA contrast (>= 4.5:1) in Light mode
    expect(await measureContrastRatio(page, 'h1')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.btn-primary')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.text-ink-muted')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.text-ink-faint')).toBeGreaterThanOrEqual(4.5);

    // Emulated Dark mode: Obsidian Slate canvas, Dark System Blue CTA, and WCAG AA contrast
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(15, 17, 21)');
    await expect(primaryButtons.first()).toHaveCSS('background-color', 'rgb(0, 104, 214)');
    await expect(primaryButtons.first()).toHaveCSS('color', 'rgb(255, 255, 255)');
    expect(await measureContrastRatio(page, 'h1')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.btn-primary')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.text-ink-muted')).toBeGreaterThanOrEqual(4.5);
    expect(await measureContrastRatio(page, '.text-ink-faint')).toBeGreaterThanOrEqual(4.5);
    await page.emulateMedia({ colorScheme: null });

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
    // Wait for the link's color transition after restoring the Light color scheme.
    await expect(supportLink).toHaveCSS('color', 'rgb(0, 98, 196)');
    expect(await measureContrastRatio(page, 'footer a[href^="mailto:"]')).toBeGreaterThanOrEqual(
      4.5
    );
    const supportBox = await supportLink.boundingBox();
    const viewportWidth = page.viewportSize()?.width ?? 1280;
    expect(supportBox).not.toBeNull();
    if (viewportWidth < 640) expect(supportBox!.height).toBeGreaterThanOrEqual(44);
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

  test('sign-in fields and recovery controls stay legible and usable across display preferences', async ({ page }) => {
    await page.goto('/sign-in');
    for (const selector of ['label[for="email"]', '#email', 'a[href="/forgot-password"]']) {
      expect(await measureContrastRatio(page, selector)).toBeGreaterThanOrEqual(4.5);
    }
    expect(await measureContrastRatio(page, '#email', 'borderTopColor')).toBeGreaterThanOrEqual(3);

    const email = page.getByLabel('Email', { exact: true });
    const password = page.getByLabel('Password', { exact: true });
    const toggle = page.getByRole('button', { name: 'Show password' });
    const recoveryLink = page.getByRole('link', { name: 'Forgot password?' });
    const passwordId = await password.getAttribute('id');
    await expect(toggle).toHaveAttribute('aria-controls', passwordId!);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(44);

    await email.focus();
    await page.keyboard.press('Tab');
    await expect(password).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveCSS('outline-width', '2px');
    await page.keyboard.press('Tab');
    await expect(recoveryLink).toBeFocused();

    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await expect(email).toHaveCSS('backdrop-filter', 'none');
    await expect(email).toHaveCSS('box-shadow', 'none');
    await expect(email).toHaveCSS('border-top-width', '1px');
    await expect(recoveryLink).toHaveCSS('outline-width', '2px');
    const style = await email.evaluate((input) => ({
      background: getComputedStyle(input).backgroundColor,
      fontSize: Number.parseFloat(getComputedStyle(input).fontSize),
      rootFontSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    }));
    expect(style.background).toMatch(/^rgb\(/);
    expect(style.fontSize).toBeGreaterThanOrEqual(style.rootFontSize);
  });

  test('the missing page focuses its recovery content and offers usable navigation', async ({ page }) => {
    const response = await page.goto('/unavailable-page-299');
    expect(response?.status()).toBe(404);
    const main = page.getByRole('main', { name: 'Page not found' });
    await expect(main.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(main).toBeFocused();
    await expect(main).toHaveAttribute('id', 'main-content');
    await expect(main).toHaveCSS('outline-style', 'none');
    const actions = [
      main.getByRole('link', { name: 'Go to home page' }),
      main.getByRole('link', { name: 'Go to Course' }),
    ];
    await expect(actions[0]).toHaveAttribute('href', '/');
    await expect(actions[1]).toHaveAttribute('href', '/course');
    const minimumTarget = (await page.evaluate(() => matchMedia('(pointer: coarse)').matches))
      ? 44
      : 40;
    for (const action of actions) {
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(minimumTarget);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width + 1
    );
    await page.keyboard.press('Tab');
    await expect(actions[0]).toBeFocused();
    await expect(actions[0]).toHaveCSS('outline-width', '2px');

    await page.emulateMedia({ forcedColors: 'active' });
    await page.getByRole('link', { name: 'Skip to main content' }).focus();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    await expect(main).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Tab');
    await expect(actions[0]).toBeFocused();
    await expect(actions[0]).toHaveCSS('outline-width', '2px');
  });

  test('landing and recovery actions reflow at 200% text size with custom spacing', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/', '/unavailable-page-299']) {
      await page.goto(path);
      const scrollWidth = await page.evaluate(async () => {
        await document.fonts.ready;
        const readerStyles = new CSSStyleSheet();
        readerStyles.replaceSync(`
          html { font-size: 200%; }
          main * { line-height: 1.5; letter-spacing: 0.12em; word-spacing: 0.16em; }
          main p { margin-block-end: 2em; }
        `);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, readerStyles];
        return document.documentElement.scrollWidth;
      });
      expect(scrollWidth).toBeLessThanOrEqual(391);
      await expect(page.locator('main .btn-primary')).toBeVisible();
    }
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

    // Keyboard Escape closes the account popover and returns focus; verify AppearanceControl persistence & Sign out
    const accountBtn = page.getByRole('button', { name: 'Account' });
    const accountMenu = page.getByTestId('account-menu');
    const accountTarget = await accountBtn.boundingBox();
    expect(accountTarget?.height).toBeGreaterThanOrEqual(isPhone ? 44 : 40);
    expect(accountTarget?.width).toBeGreaterThanOrEqual(isPhone ? 44 : 40);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await accountBtn.focus();
    await page.keyboard.press('Enter');
    await expect(accountMenu).toBeVisible();
    await expect(accountMenu).toContainText(email);
    await expect(accountMenu).toHaveCSS('opacity', '1');
    await expect(accountMenu).toHaveCSS('transition-property', 'all');
    await expect(accountBtn).toHaveCSS('transition-duration', '0.12s, 0.12s, 0.12s');
    const menuOverview = accountMenu.getByRole('link', { name: 'About the exam' });
    if (isPhone) {
      await expect(menuOverview).toHaveAttribute('href', '/course/overview');
    } else {
      await expect(menuOverview).toBeHidden();
    }

    // AppearanceControl (System / Light / Dark) updates color-scheme meta + canvas and persists across reload
    const appearanceGroup = accountMenu.getByRole('radiogroup', { name: 'Appearance' });
    const systemRadio = appearanceGroup.getByRole('radio', { name: 'System' });
    const lightRadio = appearanceGroup.getByRole('radio', { name: 'Light' });
    const darkRadio = appearanceGroup.getByRole('radio', { name: 'Dark' });
    await expect(systemRadio).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(245, 245, 247)');

    await darkRadio.click();
    await expect(darkRadio).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(15, 17, 21)');
    expect(await page.evaluate(() => window.localStorage.getItem('introclaude-appearance'))).toBe('dark');

    // Reload verifies persisted Dark preference survives SSR + CSP pre-paint script
    await page.reload();
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(15, 17, 21)');

    // Reopen account menu, navigate radiogroup via keyboard back to Light then System, and verify Escape
    await accountBtn.focus();
    await page.keyboard.press('Enter');
    await expect(accountMenu).toBeVisible();
    await expect(darkRadio).toHaveAttribute('aria-checked', 'true');
    await darkRadio.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(lightRadio).toBeFocused();
    await expect(lightRadio).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'light');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(245, 245, 247)');
    await page.keyboard.press('ArrowLeft');
    await expect(systemRadio).toBeFocused();
    await expect(systemRadio).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'light dark');
    expect(await page.evaluate(() => window.localStorage.getItem('introclaude-appearance'))).toBeNull();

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
