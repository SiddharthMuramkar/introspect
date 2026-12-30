import { expect, type Locator } from '@playwright/test';

export async function expectWidgetTextReflow(widget: Locator): Promise<void> {
  const style = await widget.page().addStyleTag({
    content: `
      html { font-size: 200% !important; }
      [data-testid$="-widget"] * {
        line-height: 1.5 !important;
        letter-spacing: .12em !important;
        word-spacing: .16em !important;
      }
      [data-testid$="-widget"] p { margin-bottom: 2em !important; }
    `,
  });

  try {
    const overflow = await widget.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  } finally {
    await style.evaluate((node) => {
      node.parentNode?.removeChild(node);
    });
  }
}
