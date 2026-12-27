import { describe, expect, it } from 'vitest';
import { comparePngExact, decodePng, encodePng } from '@/lib/look-lock/png';

function makeSolidRgba(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return rgba;
}

describe('Zero-tolerance PNG codec and exact pixel comparator', () => {
  it('round-trips RGBA pixels losslessly through encodePng and decodePng', () => {
    const rgba = new Uint8Array(3 * 2 * 4);
    for (let i = 0; i < rgba.length; i += 1) {
      rgba[i] = (i * 37) & 0xff;
    }
    const png = encodePng({ width: 3, height: 2, rgba });
    const decoded = decodePng(png);
    expect(decoded.width).toBe(3);
    expect(decoded.height).toBe(2);
    expect(Buffer.from(decoded.rgba).equals(Buffer.from(rgba))).toBe(true);
  });

  it('reports identical PNGs as identical with zero diff pixels and no diff image', () => {
    const png = encodePng({ width: 4, height: 4, rgba: makeSolidRgba(4, 4, 12, 15, 20) });
    const result = comparePngExact(png, Buffer.from(png));
    expect(result.identical).toBe(true);
    expect(result.diffPixelCount).toBe(0);
    expect(result.totalPixels).toBe(16);
    expect(result.dimensionMismatch).toBe(false);
    expect(result.diffPng).toBeNull();
  });

  it('fails with zero tolerance when a single pixel channel differs by 1', () => {
    const baseRgba = makeSolidRgba(4, 4, 12, 15, 20);
    const modifiedRgba = new Uint8Array(baseRgba);
    modifiedRgba[(1 * 4 + 2) * 4 + 0] = 13; // +1 in red channel at (2, 1)

    const basePng = encodePng({ width: 4, height: 4, rgba: baseRgba });
    const modPng = encodePng({ width: 4, height: 4, rgba: modifiedRgba });

    const result = comparePngExact(basePng, modPng);
    expect(result.identical).toBe(false);
    expect(result.diffPixelCount).toBe(1);
    expect(result.dimensionMismatch).toBe(false);
    expect(result.diffPng).not.toBeNull();

    const diffDecoded = decodePng(result.diffPng!);
    expect(diffDecoded.width).toBe(4);
    expect(diffDecoded.height).toBe(4);
    // Changed pixel (2, 1) is highlighted in bright magenta (#ff2e97)
    const offset = (1 * 4 + 2) * 4;
    expect([
      diffDecoded.rgba[offset],
      diffDecoded.rgba[offset + 1],
      diffDecoded.rgba[offset + 2],
      diffDecoded.rgba[offset + 3],
    ]).toEqual([255, 46, 151, 255]);
  });

  it('detects dimension mismatches and highlights out-of-bounds pixels in diffPng', () => {
    const a = encodePng({ width: 4, height: 3, rgba: makeSolidRgba(4, 3, 20, 30, 40) });
    const b = encodePng({ width: 5, height: 3, rgba: makeSolidRgba(5, 3, 20, 30, 40) });

    const result = comparePngExact(a, b);
    expect(result.identical).toBe(false);
    expect(result.dimensionMismatch).toBe(true);
    expect(result.diffPixelCount).toBe(3); // 1 extra column x 3 rows
    expect(result.diffPng).not.toBeNull();
    const diffDecoded = decodePng(result.diffPng!);
    expect(diffDecoded.width).toBe(5);
    expect(diffDecoded.height).toBe(3);
  });
});
