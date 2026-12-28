import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodePng } from '@/lib/look-lock/png';
import { generateReviewerReport } from '@/lib/look-lock/report';

function solidPng(r: number, g: number, b: number): Buffer {
  const rgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng({ width: 4, height: 4, rgba });
}

describe('Part 7: Neutral reviewer report generator', () => {
  it('writes old, new, and diff PNGs plus neutral index.html and summary.json for changed screenshots', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-look-report-'));
    try {
      const oldPng = solidPng(12, 15, 20);
      const newPng = solidPng(252, 224, 177);

      const summary = await generateReviewerReport({
        outputDir: tmpDir,
        entries: [
          {
            viewport: '1512x850',
            name: 'landing',
            oldPng,
            newPng,
          },
          {
            viewport: '1512x850',
            name: 'sign-in',
            oldPng,
            newPng: Buffer.from(oldPng), // identical -> should NOT appear in changed entries
          },
        ],
      });

      expect(summary.changedCount).toBe(1);
      expect(summary.items).toHaveLength(1);
      expect(summary.items[0].name).toBe('landing');
      expect(summary.items[0].status).toBe('changed');
      expect(summary.items[0].diffPixelCount).toBe(16);

      const oldPath = path.join(tmpDir, summary.items[0].oldPath!);
      const newPath = path.join(tmpDir, summary.items[0].newPath!);
      const diffPath = path.join(tmpDir, summary.items[0].diffPath!);
      expect((await fs.readFile(oldPath)).equals(oldPng)).toBe(true);
      expect((await fs.readFile(newPath)).equals(newPng)).toBe(true);
      expect((await fs.readFile(diffPath)).length).toBeGreaterThan(0);

      const html = await fs.readFile(path.join(tmpDir, 'index.html'), 'utf8');
      expect(html).toContain('changes/1512x850/landing/old.png');
      expect(html).toContain('changes/1512x850/landing/new.png');
      expect(html).toContain('changes/1512x850/landing/diff.png');
      expect(html).not.toContain('sign-in');
      // Neutral: does not say what was meant to change
      expect(html).not.toMatch(/allowed|issue #|ticket|intended/i);

      const diskSummary = JSON.parse(await fs.readFile(path.join(tmpDir, 'summary.json'), 'utf8'));
      expect(diskSummary.changedCount).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
