import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPrivateContentOverlap } from '@/lib/look-lock/private-overlap';

describe('Sample course private-content overlap check', () => {
  it('flags exact or overlapping graded wording without ever echoing private text in output', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-overlap-'));
    try {
      const sampleDir = path.join(tmpDir, 'sample');
      const privateDir = path.join(tmpDir, 'private');
      await fs.mkdir(path.join(sampleDir, 'topic-tests'), { recursive: true });
      await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });

      const secretPhrase =
        'SENTINEL_GRADED_PHRASE_ALPHA configure orbital telemetry gateway before dispatching invoice retries';

      await fs.writeFile(
        path.join(privateDir, 'topic-tests/tt-private.yaml'),
        [
          'form_id: tt-priv-1',
          'items:',
          '  - item_id: item_priv_secret_01',
          `    stem_markdown: "${secretPhrase} across regional shards."`,
          '    options:',
          '      - option_id: opt_p1',
          '        text_markdown: "Route requests through a strict preflight gate before settlement."',
        ].join('\n'),
        'utf8'
      );

      await fs.writeFile(
        path.join(sampleDir, 'topic-tests/tt-sample.yaml'),
        [
          'form_id: tt-sample-1',
          'items:',
          '  - item_id: item_sample_01',
          `    stem_markdown: "In a test scenario, ${secretPhrase} immediately."`,
        ].join('\n'),
        'utf8'
      );

      const report = await checkPrivateContentOverlap({
        sampleDirs: [sampleDir],
        privateDir,
      });

      expect(report.ok).toBe(false);
      expect(report.skipped).toBe(false);
      expect(report.overlaps.length).toBeGreaterThan(0);
      expect(report.overlaps[0].privateItemId).toBe('item_priv_secret_01');

      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain('SENTINEL_GRADED_PHRASE_ALPHA');
      expect(serialized).not.toContain('orbital telemetry gateway');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('passes when sample content has completely distinct invented text', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-overlap-clean-'));
    try {
      const sampleDir = path.join(tmpDir, 'sample');
      const privateDir = path.join(tmpDir, 'private');
      await fs.mkdir(path.join(sampleDir, 'lessons'), { recursive: true });
      await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });

      await fs.writeFile(
        path.join(privateDir, 'topic-tests/tt-private.yaml'),
        [
          'form_id: tt-priv-1',
          'items:',
          '  - item_id: item_priv_01',
          '    stem_markdown: "A maritime freight router balances container manifests across three customs brokers."',
        ].join('\n'),
        'utf8'
      );

      await fs.writeFile(
        path.join(sampleDir, 'lessons/lesson-1.yaml'),
        [
          'lesson_id: topic-1-1-lesson-1',
          'summary: "Birchwood Bakery counts flour sacks each morning before heating the ovens."',
        ].join('\n'),
        'utf8'
      );

      const report = await checkPrivateContentOverlap({
        sampleDirs: [sampleDir],
        privateDir,
      });

      expect(report.ok).toBe(true);
      expect(report.skipped).toBe(false);
      expect(report.overlaps).toEqual([]);
      expect(report.privateTextsScanned).toBeGreaterThan(0);
      expect(report.sampleTextsScanned).toBeGreaterThan(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('skips cleanly when private content directory does not exist', async () => {
    const report = await checkPrivateContentOverlap({
      sampleDirs: [process.cwd()],
      privateDir: path.join(os.tmpdir(), 'definitely-does-not-exist-introspect-private-dir'),
    });
    expect(report.ok).toBe(true);
    expect(report.skipped).toBe(true);
    expect(report.overlaps).toEqual([]);
  });

  it('finds zero graded wording overlap in the committed look-lock sample Course when private content is available', async () => {
    const report = await checkPrivateContentOverlap({
      repoRoot: process.cwd(),
    });
    expect(report.ok).toBe(true);
    expect(report.overlaps).toEqual([]);
  });
});
