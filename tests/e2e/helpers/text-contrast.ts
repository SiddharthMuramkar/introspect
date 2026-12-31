import type { Locator } from '@playwright/test';

function luminance(color: ArrayLike<number>): number {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, channel) => {
    const value = color[channel] / 255;
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    return sum + weight * linear;
  }, 0);
}

export function contrastRatio(foreground: ArrayLike<number>, background: ArrayLike<number>): number {
  const text = luminance(foreground);
  const behind = luminance(background);
  return (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05);
}

export async function textContrast(locator: Locator): Promise<number> {
  const { text, behind } = await locator.evaluate((element) => {
    type Rgba = [number, number, number, number];
    const pixel = document.createElement('canvas');
    pixel.width = pixel.height = 1;
    const context = pixel.getContext('2d', { willReadFrequently: true })!;

    function readColor(color: string): Rgba {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    }

    function over([r, g, b, a]: Rgba, [br, bg, bb, ba]: Rgba): Rgba {
      const backgroundAlpha = ba * (1 - a);
      const alpha = a + backgroundAlpha;
      if (!alpha) return [0, 0, 0, 0];
      return [
        (r * a + br * backgroundAlpha) / alpha,
        (g * a + bg * backgroundAlpha) / alpha,
        (b * a + bb * backgroundAlpha) / alpha,
        alpha,
      ];
    }

    let foreground = readColor(getComputedStyle(element).color);
    let background: Rgba = [0, 0, 0, 0];

    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const surface = readColor(style.backgroundColor);
      foreground = over(foreground, surface);
      background = over(background, surface);
      foreground[3] *= Number(style.opacity);
      background[3] *= Number(style.opacity);
    }

    const page: Rgba = [255, 255, 255, 1];
    return { text: over(foreground, page), behind: over(background, page) };
  });
  return contrastRatio(text, behind);
}
