import { expect, type Page } from '@playwright/test';
import {
  MULTI_EXAM_PICKER_PATTERN,
  type AboutExamPageSnapshot,
  type CoursePageSnapshot,
  type FooterSnapshot,
  type HeadMetadataSnapshot,
  type HeaderSnapshot,
  type HeadingSnapshot,
  type HomePageSnapshot,
  type HttpCrawlBaselineSnapshot,
  type Lesson111PageSnapshot,
  type LinkSnapshot,
  type MocksPageSnapshot,
  type OpenAccountMenuSnapshot,
  type SingleCourseViewportBaseline,
} from './schema';
import {
  SINGLE_COURSE_BASELINE_CHUNKS,
  SINGLE_COURSE_BASELINE_EMAIL,
  SINGLE_COURSE_BASELINE_NAMESPACE,
  SINGLE_COURSE_BASELINE_USER_ID,
} from './seed-single-course';

interface CcarBaselineDomHelpers {
  isHiddenByStyle(el: Element): boolean;
  isElementVisible(el: Element | null): boolean;
  visibleText(root: Element | null): string;
  metaContent(selector: string): string | null;
}

declare global {
  interface Window {
    __ccarBaselineDom?: CcarBaselineDomHelpers;
  }
}

const DOM_HELPERS_SCRIPT = `(() => {
  if (window.__ccarBaselineDom) return;
  function isHiddenByStyle(el) {
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') {
      return true;
    }
    if (
      el.classList.contains('sr-only') ||
      st.clip === 'rect(0px, 0px, 0px, 0px)' ||
      st.clipPath === 'inset(50%)'
    ) {
      return true;
    }
    return false;
  }
  function isElementVisible(el) {
    if (!el || isHiddenByStyle(el)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    let parent = el.parentElement;
    while (parent) {
      if (parent.tagName === 'DETAILS' && !parent.open) {
        const summary = parent.querySelector(':scope > summary');
        if (!summary || (el !== summary && !summary.contains(el))) {
          return false;
        }
      }
      const st = window.getComputedStyle(parent);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      parent = parent.parentElement;
    }
    return true;
  }
  function visibleText(root) {
    if (!root) return '';
    let out = '';
    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        out += node.textContent || '';
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node;
      const tag = el.tagName.toLowerCase();
      if (tag === 'svg' || tag === 'style' || tag === 'script') return;
      if (el.getAttribute('aria-hidden') === 'true' || isHiddenByStyle(el)) return;
      const st = window.getComputedStyle(el);
      const isInline = st.display === 'inline' || st.display === 'contents';
      if (!isInline && out.length > 0 && !/\\s$/.test(out)) out += ' ';
      for (const child of Array.from(el.childNodes)) {
        walk(child);
      }
      if (!isInline && out.length > 0 && !/\\s$/.test(out)) out += ' ';
    }
    walk(root);
    return out.replace(/\\s+/g, ' ').trim();
  }
  function metaContent(selector) {
    const el = document.head.querySelector(selector);
    const val = el ? el.getAttribute('content') : null;
    return val !== null && val !== undefined ? val : null;
  }
  window.__ccarBaselineDom = {
    isHiddenByStyle,
    isElementVisible,
    visibleText,
    metaContent,
  };
})();`;

async function ensureDomHelpers(page: Page): Promise<void> {
  await page.evaluate(DOM_HELPERS_SCRIPT);
}

async function configureDeterministicAdapters(page: Page): Promise<void> {
  await page.goto('/');
  const status = await page.evaluate(
    async ({ namespace, chunks }) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          chunks,
          deterministicShuffle: true,
        }),
      });
      return res.status;
    },
    {
      namespace: SINGLE_COURSE_BASELINE_NAMESPACE,
      chunks: SINGLE_COURSE_BASELINE_CHUNKS,
    }
  );
  expect(status).toBe(200);
}

async function signInBaselineLearner(page: Page): Promise<void> {
  await page.context().clearCookies();
  await page.goto('/');
  const status = await page.evaluate(
    async ({ workosUserId, email }) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId, email }),
      });
      return res.status;
    },
    {
      workosUserId: SINGLE_COURSE_BASELINE_USER_ID,
      email: SINGLE_COURSE_BASELINE_EMAIL,
    }
  );
  expect(status).toBe(200);
}

async function waitForPageSettled(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await ensureDomHelpers(page);
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

async function extractHeadAndChrome(page: Page): Promise<{
  head: HeadMetadataSnapshot;
  header: HeaderSnapshot;
  footer: FooterSnapshot;
}> {
  return page.evaluate(() => {
    const dom = window.__ccarBaselineDom!;
    const head: HeadMetadataSnapshot = {
      title: document.title,
      description: dom.metaContent('meta[name="description"]'),
      ogType: dom.metaContent('meta[property="og:type"]'),
      ogSiteName: dom.metaContent('meta[property="og:site_name"]'),
      ogTitle: dom.metaContent('meta[property="og:title"]'),
      ogDescription: dom.metaContent('meta[property="og:description"]'),
      ogImageAlt: dom.metaContent('meta[property="og:image:alt"]'),
      twitterCard: dom.metaContent('meta[name="twitter:card"]'),
      twitterTitle: dom.metaContent('meta[name="twitter:title"]'),
      twitterDescription: dom.metaContent('meta[name="twitter:description"]'),
      twitterImageAlt: dom.metaContent('meta[name="twitter:image:alt"]'),
    };

    const headerEl = document.querySelector('header');
    const logoLink = headerEl?.querySelector('a[href="/"]') ?? null;
    const logoWordmark = logoLink?.querySelector('span') ?? null;

    const navLinks = headerEl
      ? Array.from(headerEl.querySelectorAll('a[href]'))
          .filter(
            (a) =>
              a !== logoLink &&
              !a.closest('[data-testid="account-menu"]') &&
              dom.isElementVisible(a)
          )
          .map((a) => ({
            label: dom.visibleText(a),
            href: a.getAttribute('href') ?? '',
            ariaCurrent: a.getAttribute('aria-current'),
          }))
      : [];

    const accountBtn = headerEl?.querySelector('button[aria-label="Account menu"]') ?? null;
    const header: HeaderSnapshot = {
      logo: {
        ariaLabel: logoLink?.getAttribute('aria-label') ?? null,
        href: logoLink?.getAttribute('href') ?? null,
        wordmarkVisible: dom.isElementVisible(logoWordmark),
      },
      navLinks,
      accountMenuButton: {
        present: Boolean(accountBtn),
        visible: dom.isElementVisible(accountBtn),
        ariaLabel: accountBtn?.getAttribute('aria-label') ?? null,
      },
    };

    const footerEl = document.querySelector('footer');
    const footer: FooterSnapshot = {
      lines: footerEl
        ? Array.from(footerEl.querySelectorAll('p'))
            .filter((p) => dom.isElementVisible(p))
            .map((p) => dom.visibleText(p))
        : [],
      links: footerEl
        ? Array.from(footerEl.querySelectorAll('a[href]'))
            .filter((a) => dom.isElementVisible(a))
            .map((a) => ({
              label: dom.visibleText(a),
              href: a.getAttribute('href') ?? '',
            }))
        : [],
    };

    return { head, header, footer };
  });
}

async function captureOpenAccountMenu(page: Page): Promise<OpenAccountMenuSnapshot> {
  const trigger = page.locator('header button[aria-label="Account menu"]').first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  const menu = page.getByTestId('account-menu');
  await expect(menu).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');

  const snapshot = await page.evaluate((patternSource) => {
    const dom = window.__ccarBaselineDom!;
    const multiExamRe = new RegExp(patternSource, 'i');
    const menuEl = document.querySelector('[data-testid="account-menu"]');
    if (!menuEl) {
      throw new Error('Expected [data-testid="account-menu"] to exist');
    }

    const emailP = Array.from(menuEl.querySelectorAll('p')).find(
      (p) => p.getAttribute('role') !== 'alert' && dom.isElementVisible(p)
    );
    const items = Array.from(menuEl.querySelectorAll('a, button'))
      .filter((el) => !el.closest('[data-testid="appearance-control"]') && dom.isElementVisible(el))
      .map((el) => ({
        kind: (el.tagName.toLowerCase() === 'a' ? 'link' : 'button') as 'link' | 'button',
        label: dom.visibleText(el),
        href: el.tagName.toLowerCase() === 'a' ? el.getAttribute('href') : null,
        ariaCurrent: el.getAttribute('aria-current'),
      }));

    const switcherControls = menuEl.querySelectorAll(
      'select, [role="radiogroup"]:not([data-testid="appearance-control"]), [role="menuitemradio"], [data-testid*="exam-switch"], [data-testid*="course-switch"]'
    ).length;
    const switcherTextMatches = items.filter((item) => multiExamRe.test(item.label)).length;
    const fullTextMatch = multiExamRe.test(dom.visibleText(menuEl)) ? 1 : 0;

    return {
      emailLabel: emailP ? dom.visibleText(emailP) : null,
      items,
      examSwitcherEntryCount: switcherControls + switcherTextMatches + fullTextMatch,
    };
  }, MULTI_EXAM_PICKER_PATTERN.source);

  expect(snapshot.examSwitcherEntryCount).toBe(0);

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  return snapshot;
}

async function captureHomePage(
  page: Page,
  options: { signedIn: boolean }
): Promise<HomePageSnapshot> {
  await page.goto('/');
  await waitForPageSettled(page);
  await assertNoHorizontalOverflow(page);

  const { head, header, footer } = await extractHeadAndChrome(page);
  const body = await page.evaluate((patternSource) => {
    const dom = window.__ccarBaselineDom!;
    const multiExamRe = new RegExp(patternSource, 'i');
    const main = document.querySelector('main');
    if (!main) throw new Error('Expected <main> on home page');

    const headings: HeadingSnapshot[] = Array.from(main.querySelectorAll('h1, h2, h3'))
      .filter((h) => dom.isElementVisible(h))
      .map((h) => ({
        level: Number(h.tagName.slice(1)) as 1 | 2 | 3,
        text: dom.visibleText(h),
      }));

    const heroSubline = dom.visibleText(main.querySelector('h1 + p'));
    const primaryLinks: LinkSnapshot[] = Array.from(main.querySelectorAll('a.btn-primary[href]'))
      .filter((a) => dom.isElementVisible(a))
      .map((a) => ({
        label: dom.visibleText(a),
        href: a.getAttribute('href') ?? '',
      }));

    const actionRowNote = main.querySelector('.action-row p');
    const noAccountNote =
      actionRowNote && dom.isElementVisible(actionRowNote) ? dom.visibleText(actionRowNote) : null;

    const howSection = document.querySelector('section[aria-labelledby="how-heading"]');
    const howItWorksSteps = howSection
      ? Array.from(howSection.querySelectorAll('ol > li')).map((li) => ({
          title: dom.visibleText(li.querySelector('h3')),
          body: dom.visibleText(li.querySelector('p')),
        }))
      : [];

    const domainsSection = document.querySelector('section[aria-labelledby="domains-heading"]');
    const domainsSummary = domainsSection
      ? Array.from(domainsSection.querySelectorAll('ol > li')).map((li) => {
          const ps = Array.from(li.querySelectorAll('p'));
          return {
            plainLine: dom.visibleText(ps[0] ?? null),
            officialTitle: dom.visibleText(ps[1] ?? null),
          };
        })
      : [];

    const examSection = document.querySelector('section[aria-labelledby="exam-heading"]');
    const examSummaryFacts = dom.visibleText(examSection?.querySelector('p') ?? null);
    const examLinkEl = examSection?.querySelector('a[href]') ?? null;
    const examSummaryLink: LinkSnapshot = {
      label: dom.visibleText(examLinkEl),
      href: examLinkEl?.getAttribute('href') ?? '',
    };

    const hasPickerControls =
      document.querySelectorAll(
        'select, [role="tablist"], [role="radiogroup"]:not([data-testid="appearance-control"]), [data-testid*="exam-picker"], [data-testid*="exam-switch"]'
      ).length > 0;
    const fullVisibleText = dom.visibleText(document.body);
    const multiExamPickerAbsent = !hasPickerControls && !multiExamRe.test(fullVisibleText);

    return {
      headings,
      heroSubline,
      primaryLinks,
      noAccountNote,
      howItWorksSteps,
      domainsSummary,
      examSummaryFacts,
      examSummaryLink,
      multiExamPickerAbsent,
    };
  }, MULTI_EXAM_PICKER_PATTERN.source);

  expect(body.multiExamPickerAbsent).toBe(true);

  const openAccountMenu = options.signedIn ? await captureOpenAccountMenu(page) : undefined;

  return {
    head,
    header,
    ...body,
    footer,
    ...(openAccountMenu ? { openAccountMenu } : {}),
  };
}

async function captureCoursePage(page: Page): Promise<CoursePageSnapshot> {
  await page.goto('/course');
  await waitForPageSettled(page);
  await assertNoHorizontalOverflow(page);

  const { head, header, footer } = await extractHeadAndChrome(page);
  const body = await page.evaluate(() => {
    const dom = window.__ccarBaselineDom!;
    const main = document.querySelector('main');
    if (!main) throw new Error('Expected <main> on /course');

    const headings: HeadingSnapshot[] = Array.from(main.querySelectorAll('h1, h2, h3'))
      .filter((h) => dom.isElementVisible(h))
      .map((h) => ({
        level: Number(h.tagName.slice(1)) as 1 | 2 | 3,
        text: dom.visibleText(h),
      }));

    const primarySection = main.querySelector('[data-testid="course-home-primary-action"]');
    const primaryCta = main.querySelector('[data-testid="primary-action-cta"]');
    const primaryAction = {
      priorityKind: primarySection?.getAttribute('data-priority-kind') ?? null,
      label: dom.visibleText(main.querySelector('[data-testid="course-home-primary-label"]')),
      headline: dom.visibleText(main.querySelector('#course-home-headline')),
      description: dom.visibleText(
        main.querySelector('[data-testid="course-home-primary-description"]')
      ),
      ctaLabel: dom.visibleText(primaryCta),
      ctaHref: primaryCta?.getAttribute('href') ?? '',
    };

    const onboardingCard = main.querySelector('[data-testid="course-home-overview-card"]');
    const onboardingHeading =
      onboardingCard && dom.isElementVisible(onboardingCard)
        ? dom.visibleText(onboardingCard.querySelector('p'))
        : null;
    const onboardingSteps =
      onboardingCard && dom.isElementVisible(onboardingCard)
        ? Array.from(onboardingCard.querySelectorAll('ol > li')).map((li) => dom.visibleText(li))
        : [];

    const totalsEl = main.querySelector('[data-testid="course-lesson-totals"]');
    const expandBtn = main.querySelector('[data-testid="course-toggle-all-domains"]');

    const weightStrip = main.querySelector('[data-testid="course-weight-jump-strip"]');
    const weightJumpButtons = weightStrip
      ? Array.from(weightStrip.querySelectorAll('button'))
          .filter((btn) => dom.isElementVisible(btn))
          .map((btn) => ({
            testId: btn.getAttribute('data-testid') ?? '',
            label: dom.visibleText(btn),
            ariaLabel: btn.getAttribute('aria-label'),
            ariaPressed: btn.getAttribute('aria-pressed'),
          }))
      : [];

    const domainRows = Array.from(
      main.querySelectorAll<HTMLDetailsElement>('details[data-testid^="exam-domain-"]')
    ).map((details) => {
      const testId = details.getAttribute('data-testid') ?? '';
      const domainId = testId.replace(/^exam-domain-/, '');
      const summary = details.querySelector(':scope > summary');
      const plainLineEl =
        summary?.querySelector(`[data-testid="exam-domain-plain-line-${domainId}"]`) ?? null;
      const officialTitleEl =
        summary?.querySelector(`[data-testid="exam-domain-official-title-${domainId}"]`) ?? null;
      const statusEl =
        summary?.querySelector(`[data-testid="exam-domain-status-${domainId}"]`) ?? null;
      const metaContainer =
        officialTitleEl?.nextElementSibling ?? plainLineEl?.nextElementSibling ?? null;
      return {
        domainId,
        open: details.open,
        plainLine: dom.visibleText(plainLineEl),
        officialTitle: dom.visibleText(officialTitleEl),
        metaLine: dom.visibleText(metaContainer),
        visibleRightStatus:
          statusEl && dom.isElementVisible(statusEl) ? dom.visibleText(statusEl) : null,
      };
    });

    const visibleMainLinks: LinkSnapshot[] = Array.from(main.querySelectorAll('a[href]'))
      .filter((a) => dom.isElementVisible(a))
      .map((a) => ({
        label: dom.visibleText(a),
        href: a.getAttribute('href') ?? '',
      }));

    const mocksLink = main.querySelector('[data-testid="course-home-all-mocks-link"]');
    const mockSpans = mocksLink
      ? Array.from(mocksLink.querySelectorAll(':scope > span:first-child > span'))
      : [];
    const openLabelSpan = mocksLink?.querySelector(':scope > span:last-child > span') ?? null;

    const mockExamsSummary = {
      title: dom.visibleText(mockSpans[0] ?? null),
      lead: dom.visibleText(mockSpans[1] ?? null),
      meta: dom.visibleText(mockSpans[2] ?? null),
      href: mocksLink?.getAttribute('href') ?? '',
      openLabelVisible: dom.isElementVisible(openLabelSpan),
    };

    return {
      headings,
      primaryAction,
      onboardingHeading,
      onboardingSteps,
      courseTotalsLabel:
        totalsEl && dom.isElementVisible(totalsEl) ? dom.visibleText(totalsEl) : null,
      expandAllButtonLabel:
        expandBtn && dom.isElementVisible(expandBtn) ? dom.visibleText(expandBtn) : null,
      weightJumpButtons,
      domainRows,
      visibleMainLinks,
      mockExamsSummary,
    };
  });

  const openAccountMenu = await captureOpenAccountMenu(page);

  return {
    head,
    header,
    ...body,
    footer,
    openAccountMenu,
  };
}

async function captureMocksPage(page: Page): Promise<MocksPageSnapshot> {
  await page.goto('/mocks');
  await waitForPageSettled(page);
  await assertNoHorizontalOverflow(page);

  const { head, header, footer } = await extractHeadAndChrome(page);
  const body = await page.evaluate(() => {
    const dom = window.__ccarBaselineDom!;
    const main = document.querySelector('main');
    if (!main) throw new Error('Expected <main> on /mocks');

    const headings: HeadingSnapshot[] = Array.from(main.querySelectorAll('h1, h2, h3'))
      .filter((h) => dom.isElementVisible(h))
      .map((h) => ({
        level: Number(h.tagName.slice(1)) as 1 | 2 | 3,
        text: dom.visibleText(h),
      }));

    const leadText = dom.visibleText(main.querySelector('#mocks-index-headline + p'));
    const primaryCta = main.querySelector('[data-testid="mocks-index-primary-cta"]');
    const noteEl = main.querySelector('[data-testid="mocks-index-nothing-starts-note"]');

    const mockCards = Array.from(
      main.querySelectorAll('li[data-testid^="mock-index-card-"]')
    ).map((li) => {
      const testId = li.getAttribute('data-testid') ?? '';
      const formId = testId.replace(/^mock-index-card-/, '');
      const anchor = li.querySelector('a[href]');
      const titleSpan = anchor?.querySelector('span > span:first-child') ?? null;
      const openEl = li.querySelector(`[data-testid="mock-index-open-${formId}"]`);
      const scenariosEl = li.querySelector(`[data-testid="mock-index-scenarios-${formId}"]`);
      return {
        formId,
        title: dom.visibleText(titleSpan),
        actionLabel: dom.visibleText(openEl),
        href: anchor?.getAttribute('href') ?? '',
        ariaLabel: anchor?.getAttribute('aria-label') ?? null,
        scenariosLine: scenariosEl ? dom.visibleText(scenariosEl) : null,
        suggested: li.getAttribute('data-suggested') === 'true',
      };
    });

    return {
      headings,
      leadText,
      primaryAction: {
        label: dom.visibleText(primaryCta),
        href: primaryCta?.getAttribute('href') ?? '',
        reassuranceNote: noteEl && dom.isElementVisible(noteEl) ? dom.visibleText(noteEl) : null,
      },
      mockCards,
    };
  });

  return {
    head,
    header,
    ...body,
    footer,
  };
}

async function captureAboutExamPage(
  page: Page,
  options: { signedIn: boolean }
): Promise<AboutExamPageSnapshot> {
  await page.goto('/course/overview');
  await waitForPageSettled(page);
  await assertNoHorizontalOverflow(page);

  const { head, header, footer } = await extractHeadAndChrome(page);
  const body = await page.evaluate(() => {
    const dom = window.__ccarBaselineDom!;
    const main = document.querySelector('main');
    if (!main) throw new Error('Expected <main> on /course/overview');

    const headings: HeadingSnapshot[] = Array.from(main.querySelectorAll('h1, h2, h3'))
      .filter((h) => dom.isElementVisible(h))
      .map((h) => ({
        level: Number(h.tagName.slice(1)) as 1 | 2 | 3,
        text: dom.visibleText(h),
      }));

    const subtitle = dom.visibleText(main.querySelector('#course-overview-headline + p'));
    const qaEl = main.querySelector('[data-testid="overview-exam-qa"]');
    const examQa = qaEl
      ? Array.from(qaEl.querySelectorAll(':scope > div')).map((div) => ({
          question: dom.visibleText(div.querySelector('dt')),
          answer: dom.visibleText(div.querySelector('dd')),
        }))
      : [];

    const primaryCta = main.querySelector('[data-testid="overview-primary-cta"]');
    const headlineEl = main.querySelector('[data-testid="overview-primary-headline"]');

    const detailSectionSummaries = Array.from(
      main.querySelectorAll<HTMLDetailsElement>('[data-testid="overview-details-list"] > details')
    ).map((details) => ({
      testId: details.getAttribute('data-testid') ?? '',
      open: details.open,
      label: dom.visibleText(details.querySelector(':scope > summary')),
    }));

    const visibleMainLinks: LinkSnapshot[] = Array.from(main.querySelectorAll('a[href]'))
      .filter((a) => dom.isElementVisible(a))
      .map((a) => ({
        label: dom.visibleText(a),
        href: a.getAttribute('href') ?? '',
      }));

    return {
      headings,
      subtitle,
      examQa,
      primaryAction: {
        label: dom.visibleText(primaryCta),
        href: primaryCta?.getAttribute('href') ?? '',
        nextStepHeadline:
          headlineEl && dom.isElementVisible(headlineEl) ? dom.visibleText(headlineEl) : null,
      },
      detailSectionSummaries,
      visibleMainLinks,
    };
  });

  const openAccountMenu = options.signedIn ? await captureOpenAccountMenu(page) : undefined;

  return {
    head,
    header,
    ...body,
    footer,
    ...(openAccountMenu ? { openAccountMenu } : {}),
  };
}

async function captureLesson111Page(
  page: Page,
  options: { signedIn: boolean; isDesktopViewport: boolean }
): Promise<Lesson111PageSnapshot> {
  await page.goto('/lessons/topic-1-1-lesson-1');
  await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('step-navigation')).toBeVisible({ timeout: 20_000 });
  if (options.isDesktopViewport) {
    await expect(page.getByTestId('workspace-tutor-pane')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('tutor-starters')).toBeVisible({ timeout: 20_000 });
  }
  await waitForPageSettled(page);
  await assertNoHorizontalOverflow(page);

  const { head, header } = await extractHeadAndChrome(page);
  const body = await page.evaluate(() => {
    const dom = window.__ccarBaselineDom!;
    const topicLink = document.querySelector('[data-testid="lesson-topic-link"]');
    const topicName = document.querySelector('[data-testid="lesson-topic-name"]');
    const topicPos = document.querySelector('[data-testid="lesson-topic-position"]');
    const h1 = document.querySelector('main h1');
    const stepIndicator = document.querySelector('[data-testid="step-indicator"]');
    const stepTitle = document.querySelector('[data-testid="step-title"]');
    const stepTryIt = document.querySelector('[data-testid="step-try-it"]');

    const bottomNav = document.querySelector('[data-testid="step-navigation"]');
    const bottomNavButtons = bottomNav
      ? Array.from(bottomNav.querySelectorAll('button'))
          .filter((btn) => dom.isElementVisible(btn))
          .map((btn) => ({
            testId: btn.getAttribute('data-testid'),
            label: dom.visibleText(btn),
            disabled: btn.disabled,
            isPrimary: btn.classList.contains('btn-primary'),
          }))
      : [];

    const desktopPane = document.querySelector('[data-testid="workspace-tutor-pane"]');
    const desktopPaneVisible = dom.isElementVisible(desktopPane);
    const guestRemainingEl =
      desktopPane?.querySelector('[data-testid="guest-tutor-remaining"]') ?? null;
    const starterEls = desktopPane
      ? Array.from(desktopPane.querySelectorAll('[data-testid^="tutor-starter-"]')).filter((b) =>
          dom.isElementVisible(b)
        )
      : [];
    const showAnotherWayBtn =
      desktopPane?.querySelector('[data-testid="show-another-way-button"]') ?? null;

    return {
      lessonHeader: {
        topicLabel: topicLink
          ? dom.visibleText(topicLink)
          : topicName
            ? dom.visibleText(topicName)
            : null,
        topicHref: topicLink ? topicLink.getAttribute('href') : null,
        topicPosition: topicPos ? dom.visibleText(topicPos) : null,
        lessonTitle: dom.visibleText(h1),
        stepIndicatorLabel: dom.visibleText(stepIndicator),
        stepIndicatorAriaLabel: stepIndicator?.getAttribute('aria-label') ?? null,
      },
      step: {
        heading: dom.visibleText(stepTitle),
        tryItVisible: dom.isElementVisible(stepTryIt),
      },
      bottomNavButtons,
      tutorPane: {
        desktopPaneVisible,
        guestRemainingLabel:
          guestRemainingEl && dom.isElementVisible(guestRemainingEl)
            ? dom.visibleText(guestRemainingEl)
            : null,
        starterLabels: starterEls.map((b) => dom.visibleText(b)),
        showAnotherWayVisible: dom.isElementVisible(showAnotherWayBtn),
      },
    };
  });

  const openAccountMenu = options.signedIn ? await captureOpenAccountMenu(page) : undefined;

  return {
    head,
    header,
    ...body,
    ...(openAccountMenu ? { openAccountMenu } : {}),
  };
}

async function captureHttpCrawl(page: Page): Promise<HttpCrawlBaselineSnapshot> {
  const origin = new URL(page.url()).origin;

  const robotsRes = await page.request.get('/robots.txt');
  expect(robotsRes.status()).toBe(200);
  const robotsText = await robotsRes.text();
  const robotsTxtLines = robotsText
    .replaceAll(origin, '<SITE_ORIGIN>')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const sitemapRes = await page.request.get('/sitemap.xml');
  expect(sitemapRes.status()).toBe(200);
  const sitemapText = await sitemapRes.text();
  const rawUrls = Array.from(sitemapText.matchAll(/<loc>([^<]+)<\/loc>/g), (m) =>
    m[1].replaceAll(origin, '<SITE_ORIGIN>')
  );
  // If an operator runs E2E with AUTH_SIGN_UP_ENABLED=true, verify /sign-up is the only extra URL
  // and normalize to the closed-signup default checked alongside both states in Vitest.
  const signUpEnabled = process.env.AUTH_SIGN_UP_ENABLED === 'true';
  const sitemapUrls = signUpEnabled
    ? rawUrls.filter((u) => u !== '<SITE_ORIGIN>/sign-up')
    : rawUrls;
  if (signUpEnabled) {
    expect(rawUrls).toContain('<SITE_ORIGIN>/sign-up');
  }

  return {
    robotsTxtLines,
    sitemapUrls,
  };
}

export async function captureFullViewportSnapshot(
  page: Page,
  viewport: { name: 'laptop-1512x850' | 'phone-390x844'; width: number; height: number }
): Promise<SingleCourseViewportBaseline> {
  const isDesktopViewport = viewport.width >= 1024;
  await page.setViewportSize({ width: viewport.width, height: viewport.height });

  await configureDeterministicAdapters(page);

  // 1. Visitor & guest screens (clean signed-out browser state)
  await page.context().clearCookies();
  const homeVisitor = await captureHomePage(page, { signedIn: false });
  const aboutExamVisitor = await captureAboutExamPage(page, { signedIn: false });
  const lesson111Guest = await captureLesson111Page(page, {
    signedIn: false,
    isDesktopViewport,
  });

  // 2. Signed-in screens (fresh brand-new learner, cookies cleared so guest progress is never transferred)
  await signInBaselineLearner(page);
  const homeSignedIn = await captureHomePage(page, { signedIn: true });
  const courseSignedIn = await captureCoursePage(page);
  const mocksSignedIn = await captureMocksPage(page);
  const aboutExamSignedIn = await captureAboutExamPage(page, { signedIn: true });
  // Open signed-in Lesson 1.1.1 last so Course & About the exam stay in brand-new learner state.
  const lesson111SignedIn = await captureLesson111Page(page, {
    signedIn: true,
    isDesktopViewport,
  });

  const httpCrawl = await captureHttpCrawl(page);

  return {
    schemaVersion: 1,
    examCode: 'ccar-f',
    viewport,
    homeVisitor,
    homeSignedIn,
    courseSignedIn,
    mocksSignedIn,
    aboutExamVisitor,
    aboutExamSignedIn,
    lesson111Guest,
    lesson111SignedIn,
    httpCrawl,
  };
}
