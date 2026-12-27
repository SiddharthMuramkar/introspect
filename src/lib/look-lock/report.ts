import fs from 'node:fs/promises';
import path from 'node:path';
import { comparePngExact, decodePng } from './png';

export interface ReviewerReportEntryInput {
  viewport: string;
  name: string;
  oldPng: Buffer | null;
  newPng: Buffer | null;
}

export interface ReviewerReportItem {
  viewport: string;
  name: string;
  status: 'changed' | 'added' | 'removed';
  diffPixelCount: number;
  totalPixels: number;
  oldDimensions: { width: number; height: number } | null;
  newDimensions: { width: number; height: number } | null;
  oldPath: string | null;
  newPath: string | null;
  diffPath: string | null;
}

export interface ReviewerReportSummary {
  changedCount: number;
  items: ReviewerReportItem[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderReportHtml(items: readonly ReviewerReportItem[]): string {
  const cards = items
    .map((item) => {
      const title = `${item.viewport} / ${item.name}`;
      const meta =
        item.status === 'changed'
          ? `${item.diffPixelCount.toLocaleString('en-US')} of ${item.totalPixels.toLocaleString('en-US')} pixels differ` +
            (item.oldDimensions &&
            item.newDimensions &&
            (item.oldDimensions.width !== item.newDimensions.width ||
              item.oldDimensions.height !== item.newDimensions.height)
              ? ` (${item.oldDimensions.width}x${item.oldDimensions.height} -> ${item.newDimensions.width}x${item.newDimensions.height})`
              : '')
          : item.status === 'added'
            ? 'New picture'
            : 'Removed picture';

      const col = (label: string, relPath: string | null): string => {
        if (!relPath) {
          return `<figure><figcaption>${escapeHtml(label)}</figcaption><div class="empty">None</div></figure>`;
        }
        return (
          `<figure>` +
          `<figcaption>${escapeHtml(label)}</figcaption>` +
          `<a href="${escapeHtml(relPath)}" target="_blank" rel="noopener">` +
          `<img src="${escapeHtml(relPath)}" alt="${escapeHtml(label)} - ${escapeHtml(title)}" loading="lazy" />` +
          `</a>` +
          `</figure>`
        );
      };

      return [
        `<section class="card">`,
        `<header class="card-head">`,
        `<h2>${escapeHtml(title)}</h2>`,
        `<span class="meta">${escapeHtml(meta)}</span>`,
        `</header>`,
        `<div class="grid">`,
        col('Before', item.oldPath),
        col('After', item.newPath),
        col('Difference', item.diffPath),
        `</div>`,
        `</section>`,
      ].join('\n');
    })
    .join('\n');

  const bodyContent =
    items.length === 0
      ? '<p class="none">No screenshots changed.</p>'
      : cards;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Visual comparison</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; padding: 24px; background: #0c0f14; color: #f4f5f7; font-family: ui-sans-serif, system-ui, sans-serif; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    .lead { color: #b8c0cc; margin: 0 0 24px; font-size: 14px; }
    .none { color: #b8c0cc; font-size: 15px; }
    .card { border: 1px solid #252d3b; border-radius: 12px; background: #131822; padding: 16px; margin-bottom: 24px; }
    .card-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
    .card-head h2 { margin: 0; font-size: 16px; }
    .meta { color: #b8c0cc; font-size: 13px; font-variant-numeric: tabular-nums; }
    .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; align-items: start; }
    figure { margin: 0; border: 1px solid #252d3b; border-radius: 8px; background: #0c0f14; overflow: hidden; }
    figcaption { padding: 8px 10px; font-size: 12px; color: #b8c0cc; border-bottom: 1px solid #252d3b; }
    img { display: block; width: 100%; height: auto; }
    .empty { padding: 32px 12px; text-align: center; color: #8a94a6; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Visual comparison</h1>
  <p class="lead">${items.length} screenshot${items.length === 1 ? '' : 's'} changed.</p>
  ${bodyContent}
</body>
</html>
`;
}

/**
 * Writes a neutral side-by-side reviewer report showing old, new, and diff images
 * for every screenshot that changed. Deliberately omits any description of what
 * was meant to change.
 */
export async function generateReviewerReport(params: {
  outputDir: string;
  entries: readonly ReviewerReportEntryInput[];
}): Promise<ReviewerReportSummary> {
  const { outputDir, entries } = params;
  await fs.rm(outputDir, { recursive: true, force: true });
  await fs.mkdir(outputDir, { recursive: true });

  const sorted = [...entries].sort((a, b) =>
    `${a.viewport}/${a.name}`.localeCompare(`${b.viewport}/${b.name}`)
  );

  const items: ReviewerReportItem[] = [];

  for (const entry of sorted) {
    const { viewport, name, oldPng, newPng } = entry;
    const relDir = `changes/${viewport}/${name}`;
    const absDir = path.join(outputDir, relDir);

    if (oldPng && newPng) {
      const cmp = comparePngExact(oldPng, newPng);
      if (cmp.identical) continue;

      await fs.mkdir(absDir, { recursive: true });
      await fs.writeFile(path.join(absDir, 'old.png'), oldPng);
      await fs.writeFile(path.join(absDir, 'new.png'), newPng);
      if (cmp.diffPng) {
        await fs.writeFile(path.join(absDir, 'diff.png'), cmp.diffPng);
      }

      items.push({
        viewport,
        name,
        status: 'changed',
        diffPixelCount: cmp.diffPixelCount,
        totalPixels: cmp.totalPixels,
        oldDimensions: { width: cmp.expectedWidth, height: cmp.expectedHeight },
        newDimensions: { width: cmp.actualWidth, height: cmp.actualHeight },
        oldPath: `${relDir}/old.png`,
        newPath: `${relDir}/new.png`,
        diffPath: cmp.diffPng ? `${relDir}/diff.png` : null,
      });
    } else if (!oldPng && newPng) {
      const decoded = decodePng(newPng);
      await fs.mkdir(absDir, { recursive: true });
      await fs.writeFile(path.join(absDir, 'new.png'), newPng);
      items.push({
        viewport,
        name,
        status: 'added',
        diffPixelCount: decoded.width * decoded.height,
        totalPixels: decoded.width * decoded.height,
        oldDimensions: null,
        newDimensions: { width: decoded.width, height: decoded.height },
        oldPath: null,
        newPath: `${relDir}/new.png`,
        diffPath: null,
      });
    } else if (oldPng && !newPng) {
      const decoded = decodePng(oldPng);
      await fs.mkdir(absDir, { recursive: true });
      await fs.writeFile(path.join(absDir, 'old.png'), oldPng);
      items.push({
        viewport,
        name,
        status: 'removed',
        diffPixelCount: decoded.width * decoded.height,
        totalPixels: decoded.width * decoded.height,
        oldDimensions: { width: decoded.width, height: decoded.height },
        newDimensions: null,
        oldPath: `${relDir}/old.png`,
        newPath: null,
        diffPath: null,
      });
    }
  }

  const summary: ReviewerReportSummary = {
    changedCount: items.length,
    items,
  };

  await fs.writeFile(
    path.join(outputDir, 'summary.json'),
    JSON.stringify(summary, null, 2) + '\n',
    'utf8'
  );
  await fs.writeFile(path.join(outputDir, 'index.html'), renderReportHtml(items), 'utf8');

  return summary;
}
