import { expect, type Page } from '@playwright/test';

export async function assertCompactLessonNavigation(
  page: Page,
  navTestId: 'step-navigation' | 'quiz-navigation',
  isMobile: boolean
): Promise<void> {
  const layout = await page.evaluate((targetNavTestId) => {
    const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
    const content = pane?.firstElementChild;
    const bar = document.querySelector('[data-testid="lesson-bottom-bar"]');
    const nav = bar?.querySelector(`[data-testid="${targetNavTestId}"]`);
    const controls = nav?.querySelector('.glass-chrome');
    if (!pane || !content || !bar || !nav || !controls) return null;

    const paneRect = pane.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    const controlsRect = controls.getBoundingClientRect();
    const inner = controls.firstElementChild;
    const innerRect = inner ? inner.getBoundingClientRect() : controlsRect;
    const contentRect = content.getBoundingClientRect();
    const contentStyle = getComputedStyle(content);
    const buttons = Array.from(controls.querySelectorAll('button, a'))
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => {
        const rect = button.getBoundingClientRect();
        return {
          name: button.getAttribute('data-testid'),
          width: rect.width,
          height: rect.height,
          fits: rect.left >= barRect.left && rect.right <= barRect.right &&
            rect.top >= barRect.top && rect.bottom <= barRect.bottom &&
            button.scrollWidth <= button.clientWidth + 1,
        };
      });

    return {
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      paneBottom: paneRect.bottom,
      barTop: barRect.top,
      barBottom: barRect.bottom,
      barWidth: barRect.width,
      barHeight: barRect.height,
      barBackground: getComputedStyle(bar).backgroundColor,
      safeAreaPadding: parseFloat(getComputedStyle(bar).paddingBottom),
      scrollPadding: parseFloat(getComputedStyle(pane).scrollPaddingBottom),
      hasNotice: Boolean(nav.querySelector('[role="alert"], [data-testid="take-quiz-lock-helper"]')),
      hasFade: Boolean(pane.parentElement?.querySelector('[data-testid="lesson-scroll-cue"]')),
      contentWidth: contentRect.width,
      innerWidth: contentRect.width - parseFloat(contentStyle.paddingLeft) - parseFloat(contentStyle.paddingRight),
      tutorWidth: document.querySelector('[data-testid="workspace-tutor-pane"]')?.getBoundingClientRect().width,
      centerOffset: Math.abs(innerRect.left + innerRect.width / 2 - contentRect.left - contentRect.width / 2),
      innerContainerWidth: innerRect.width,
      controlsWidth: controlsRect.width,
      backdropFilter: getComputedStyle(controls).backdropFilter,
      buttons,
    };
  }, navTestId);

  expect(layout, `${navTestId} missing persistent bottom navigation`).not.toBeNull();
  if (!layout) return;
  expect(layout.barTop).toBeGreaterThanOrEqual(layout.paneBottom - 1);
  expect(layout.barBottom).toBeLessThanOrEqual(layout.viewportHeight + 1);
  expect(layout.hasFade).toBe(false);
  expect(layout.buttons.length).toBeGreaterThan(0);
  for (const button of layout.buttons) {
    const minimum = isMobile ? 44 : 40;
    expect(button.width, button.name ?? '').toBeGreaterThanOrEqual(minimum);
    expect(button.height, button.name ?? '').toBeGreaterThanOrEqual(minimum);
    expect(button.fits, button.name ?? '').toBe(true);
  }

  if (isMobile) {
    const height = 52 + layout.safeAreaPadding;
    if (!layout.hasNotice) expect(layout.barHeight).toBe(height);
    expect(layout.scrollPadding).toBeGreaterThanOrEqual(height);
    expect(layout.buttons.some(({ name }) => name === 'open-tutor-sheet-button')).toBe(true);
    expect(layout.backdropFilter).toBe('none');
  } else {
    if (!layout.hasNotice) {
      expect(layout.barHeight).toBeGreaterThanOrEqual(48);
      expect(layout.barHeight).toBeLessThanOrEqual(64);
    }
    expect(layout.barBackground).toBe('rgba(0, 0, 0, 0)');
    expect(Math.abs(layout.controlsWidth - layout.barWidth)).toBeLessThanOrEqual(1);
    expect(layout.centerOffset).toBeLessThanOrEqual(1);
    expect(layout.innerContainerWidth).toBeLessThanOrEqual(layout.contentWidth + 1);
    expect(layout.backdropFilter).toBe('blur(18px) saturate(1.5)');
    expect(layout.buttons.some(({ name }) => name === 'open-tutor-sheet-button')).toBe(false);
    if (layout.viewportWidth === 1512 || layout.viewportWidth === 1728) {
      expect(layout.contentWidth).toBe(768);
      expect(layout.innerWidth).toBe(712);
      expect(layout.tutorWidth).toBe(400);
    }
  }
}
