import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAttemptBufferStorageKey } from '@/lib/assessments/offline-buffer';

async function collectTsFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectTsFiles(full)));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Ticket #32 — Plain Runner A2UI Exclusion & Client Storage Prefix Audit', () => {
  it('loads ZERO A2UI runtime modules anywhere in /attempts, components/assessments, or lib/assessments', async () => {
    const dirs = [
      path.resolve(process.cwd(), 'src/app/attempts'),
      path.resolve(process.cwd(), 'src/components/assessments'),
      path.resolve(process.cwd(), 'src/lib/assessments'),
    ];

    const forbiddenPatterns = [
      /@a2ui\//,
      /A2uiSurfaceHost/,
      /DynamicA2uiSurface/,
      /ccaf-catalog-react/,
      /ccaf-catalog-shared/,
      /components\/a2ui/,
      /lib\/a2ui/,
    ];

    const files = (await Promise.all(dirs.map(collectTsFiles))).flat();
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const content = await fs.readFile(file, 'utf8');
      for (const pattern of forbiddenPatterns) {
        expect(
          pattern.test(content),
          `Forbidden A2UI import/reference ${pattern} found in ${path.relative(process.cwd(), file)}`
        ).toBe(false);
      }
    }
  });

  it('omits TopNav and Course navigation chrome from the active attempt runner route and component', async () => {
    const runnerFiles = [
      path.resolve(process.cwd(), 'src/app/attempts/[attemptId]/page.tsx'),
      path.resolve(process.cwd(), 'src/components/assessments/TopicTestRunner.tsx'),
    ];
    for (const file of runnerFiles) {
      const content = await fs.readFile(file, 'utf8');
      expect(content).not.toMatch(/import\s+.*TopNav|<TopNav\b|components\/chrome\/TopNav/);
    }
  });

  it('keys learner+attempt offline buffers strictly under introspect: so sign-out purges them automatically', () => {
    const key = getAttemptBufferStorageKey('learner_123', 'att_abc');
    expect(key).toBe('introspect:attempt:learner_123:att_abc');
    expect(key.startsWith('introspect:')).toBe(true);
  });
});
