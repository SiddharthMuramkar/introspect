import fs from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { Pool } from 'pg';
import { getExamContract } from '../../src/lib/content/exam-contracts';
import { loadContentRelease } from '../../src/lib/content/loader';
import { activateRelease, publishRelease } from '../../src/lib/content/release-cli';
import { createInMemoryPineconeAdapter } from '../../src/lib/testing/adapters';
import type { RetrievedChunk } from '../../src/lib/pinecone/client';
import {
  SHARED_CLASS_PROBES,
  SHARED_STYLE_PROPERTIES,
  type ViewportLayoutGeometry,
} from '../../src/lib/look-lock/design-tokens';
import {
  LOOK_LOCK_FIXED_NOW_ISO,
  LOOK_LOCK_FROZEN_SAMPLES_REL_DIR,
  LOOK_LOCK_SAMPLE_COURSE_REL_DIR,
  type LookLockViewportId,
} from '../../src/lib/look-lock/manifest';

export const LOOK_LOCK_RELEASE_ID = 'rel-look-lock-v1' as const;
export const LOOK_LOCK_NAMESPACE = 'cca-f-look-lock-v1' as const;

export const VISUAL_SAMPLE_CHUNKS = [
  {
    id: 'chunk-ll-tool-calls-1',
    chunkText:
      'Give every tool a distinct name, concrete input schema, and clear boundary note explaining when to call it instead of a neighboring tool. When a tool fails, return is_error: true with concise recovery guidance.',
    headingPath: 'Tools > Designing Clear Tool Boundaries',
    sectionKey: 'platform/handle-tool-calls#designing-tool-boundaries',
    docSlug: 'platform/handle-tool-calls',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    citationUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
    docVersion: '2026-06-15',
  },
  {
    id: 'chunk-ll-agent-loop-2',
    chunkText:
      'Drive the agent loop from response.stop_reason: run requested tools only when stop_reason is "tool_use", return matched tool_result blocks on the next user turn, and end cleanly when stop_reason is "end_turn".',
    headingPath: 'Agent Loop > Controlling Loop Termination',
    sectionKey: 'agent-sdk/agent-loop#controlling-loop-termination',
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    docVersion: '2026-06-15',
  },
  {
    id: 'chunk-ll-stop-reasons-3',
    chunkText:
      'When response.stop_reason is "max_tokens", never execute a truncated tool_use block. Discard the partial reply and retry with a higher limit or a narrower request.',
    headingPath: 'Messages API > Handling Stop Reasons',
    sectionKey: 'platform/handling-stop-reasons#max-tokens',
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    docVersion: '2026-06-15',
  },
  {
    id: 'chunk-ll-hooks-4',
    chunkText:
      'Register PreToolUse hooks with an anchored matcher to inspect and block disallowed tool calls before execution, and use PostToolUse hooks to normalize raw tool payloads before reasoning.',
    headingPath: 'Claude Code > Hooks Configuration',
    sectionKey: 'claude-code/hooks#pretooluse-and-posttooluse',
    docSlug: 'claude-code/hooks',
    docTitle: 'Claude Code — Hooks Reference',
    citationUrl: 'https://code.claude.com/docs/en/hooks',
    docVersion: '2026-06-15',
  },
  {
    id: 'chunk-ll-subagents-5',
    chunkText:
      'Give review tasks explicit criteria, concrete examples, and a typed output schema with nullable optional fields so downstream pipelines never receive invented filler.',
    headingPath: 'Workflows > Structured Reviews & Subagents',
    sectionKey: 'claude-code/sub-agents#structured-reviews',
    docSlug: 'claude-code/sub-agents',
    docTitle: 'Claude Code — Create Custom Subagents',
    citationUrl: 'https://code.claude.com/docs/en/sub-agents',
    docVersion: '2026-06-15',
  },
];

export function resolveVisualDbUrl(): string {
  return (
    process.env.TEST_DATABASE_URL ||
    process.env.DATABASE_URL ||
    'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test'
  );
}

export function resolveCaptureDir(): string {
  return process.env.LOOK_LOCK_CAPTURE_DIR || '/tmp/introspect-look-lock-captures';
}

export async function resolveLookLockReleaseId(
  sampleDir: string = path.resolve(process.cwd(), LOOK_LOCK_SAMPLE_COURSE_REL_DIR)
): Promise<string> {
  const loaded = await loadContentRelease({ dir: sampleDir, requireApprovals: true });
  return `${LOOK_LOCK_RELEASE_ID}-${loaded.manifestHash.slice(0, 10)}`;
}

export async function seedLookLockCourse(dbUrl: string = resolveVisualDbUrl()): Promise<void> {
  const sampleDir = path.resolve(process.cwd(), LOOK_LOCK_SAMPLE_COURSE_REL_DIR);
  const releaseId = await resolveLookLockReleaseId(sampleDir);
  const pool = new Pool({ connectionString: dbUrl });
  try {
    // Clean prior visual learners and guest records so every run starts from the exact same DB state.
    // Delete learners first because spend_reservations.learner_id is ON DELETE SET NULL; then sweep
    // orphaned, guest, and look-lock reservation rows so single-viewport reruns never collide on IDs.
    await pool.query(
      `DELETE FROM learners
        WHERE is_guest = TRUE
           OR workos_user_id LIKE 'visual_%'`
    );
    await pool.query(
      `DELETE FROM spend_reservations
        WHERE learner_id IS NULL
           OR is_guest = TRUE
           OR id LIKE 'resv_ll_%'`
    );
    await pool.query(`DELETE FROM guest_ip_creations`);
    // Clear any leftover non-Architect active_release rows from earlier multi-exam runs
    // before activating the single-course look-lock fixture.
    await pool.query(`DELETE FROM active_release WHERE singleton_id <> 1`);
  } finally {
    await pool.end();
  }

  await publishRelease({
    dir: sampleDir,
    releaseId,
    namespace: LOOK_LOCK_NAMESPACE,
    databaseUrl: dbUrl,
    releaseProfile: 'fixture_slice',
    requireApprovals: true,
    actor: 'look-lock-visual-suite',
  });

  await activateRelease({
    releaseId,
    namespace: LOOK_LOCK_NAMESPACE,
    databaseUrl: dbUrl,
    releaseProfile: 'fixture_slice',
    actor: 'look-lock-visual-suite',
  });
}

export const LOOK_LOCK_DEMO_F_NAMESPACE = 'demo-f-look-lock-v1' as const;

function buildDemoFLookLockChunks(): RetrievedChunk[] {
  const contract = getExamContract('demo-f', '1.0');
  const manifestBySlug = new Map(contract.corpusManifest.map((entry) => [entry.docSlug, entry]));
  const defs: Array<{
    id: string;
    docSlug: string;
    sectionKey: string;
    headingPath: string;
    text: string;
    pdfPage?: number;
  }> = [
    {
      id: 'chk_ll_demof_guide_1',
      docSlug: 'exam-guide/demo-f-v1.0',
      sectionKey: 'exam-guide/demo-f-v1.0#page-1-overview',
      headingPath: 'Demo Foundations Guide > Core Requests & Tool Loops',
      text: 'Claude Certified Demo – Foundations exam guide v1.0 covers Messages API system instructions, content blocks, tool schemas, structured tool errors, and stop_reason handling (tool_use, end_turn, max_tokens).',
      pdfPage: 1,
    },
    {
      id: 'chk_ll_demof_how_tool_use_1',
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#user-defined-tools-client-executed',
      headingPath: 'Tool Use > How Tool Use Works > Client-Executed Tools',
      text: 'User-defined tools execute inside your application harness, never on Anthropic servers; Claude emits structured tool_use requests with tool definitions and reads your tool_result replies.',
    },
    {
      id: 'chk_ll_demof_handle_tool_calls_1',
      docSlug: 'platform/handle-tool-calls',
      sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
      headingPath: 'Tool Use > Handle Tool Calls > Errors',
      text: 'Return a matching tool_result block for every tool_use_id in the next user message, setting is_error: true when a tool execution or validation fails.',
    },
    {
      id: 'chk_ll_demof_stop_reasons_1',
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#quick-reference',
      headingPath: 'Messages API > Handling Stop Reasons > Quick Reference',
      text: 'Inspect response.stop_reason programmatically: tool_use requests tools, end_turn finishes normally, max_tokens means the reply was cut off and partial tool_use blocks must be discarded before retrying.',
    },
    {
      id: 'chk_ll_demof_agent_loop_1',
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
      headingPath: 'Agent SDK > Agent Loop > Turns and Messages',
      text: 'The agentic loop resends conversation messages each turn, executes requested tool calls in the harness, and returns matching tool_result blocks until stop_reason equals end_turn.',
    },
  ];

  return defs.map((def, idx) => {
    const meta = manifestBySlug.get(def.docSlug);
    if (!meta) {
      throw new Error(`Missing demo-f corpus manifest entry for "${def.docSlug}"`);
    }
    const anchor = def.sectionKey.includes('#') ? def.sectionKey.split('#')[1] : '';
    const citationUrl = meta.canonicalUrl.endsWith('.pdf')
      ? `${meta.canonicalUrl}#page=${def.pdfPage ?? 1}`
      : anchor && !meta.canonicalUrl.includes('#')
        ? `${meta.canonicalUrl}#${anchor}`
        : meta.canonicalUrl;
    return {
      id: def.id,
      score: 0.96 - idx * 0.005,
      chunkText: def.text,
      docSlug: def.docSlug,
      docTitle: meta.docTitle,
      headingPath: def.headingPath,
      sectionKey: def.sectionKey,
      citationUrl,
      sourcePortal: meta.sourcePortal,
      productArea: meta.productArea,
      examDomains: [...meta.examDomains],
      taskStatements: [...meta.taskStatements],
      scopeStatus: meta.scopeStatus,
      symbols: [],
      docVersion: '2026-06-15',
      chunkIndex: 0,
      chunkCount: 1,
      ...(def.pdfPage ? { pdfPage: def.pdfPage } : {}),
    };
  });
}

/**
 * Publishes, activates, and opens `content/fixtures/demo-f` on `active_release` row 90
 * with `live_since = LOOK_LOCK_FIXED_NOW_ISO` for Phase 2 (#223) two-course screenshots.
 */
export async function seedLookLockDemoFCourse(
  dbUrl: string = resolveVisualDbUrl()
): Promise<Awaited<ReturnType<typeof loadContentRelease>>> {
  const prevTestAdapters = process.env.INTROSPECT_TEST_ADAPTERS;
  process.env.INTROSPECT_TEST_ADAPTERS = '1';
  const pool = new Pool({ connectionString: dbUrl });
  try {
    await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);

    const demoFixtureDir = path.resolve(process.cwd(), 'content/fixtures/demo-f');
    const loaded = await loadContentRelease({
      dir: demoFixtureDir,
      requireApprovals: false,
    });
    const releaseId = `rel-look-lock-demo-f-v1-${loaded.manifestHash.slice(0, 10)}`;
    const pineconeAdapter = createInMemoryPineconeAdapter(buildDemoFLookLockChunks(), {
      namespace: LOOK_LOCK_DEMO_F_NAMESPACE,
    });

    await publishRelease({
      dir: demoFixtureDir,
      exam: 'demo-f',
      releaseId,
      namespace: LOOK_LOCK_DEMO_F_NAMESPACE,
      databaseUrl: dbUrl,
      releaseProfile: 'fixture_slice',
      requireApprovals: false,
      withStepSources: true,
      pineconeAdapter,
      enforceLatencyGate: false,
      actor: 'look-lock-phase-2',
    });

    await activateRelease({
      exam: 'demo-f',
      releaseId,
      namespace: LOOK_LOCK_DEMO_F_NAMESPACE,
      databaseUrl: dbUrl,
      releaseProfile: 'fixture_slice',
      pineconeAdapter,
      enforceLatencyGate: false,
      actor: 'look-lock-phase-2',
      reason: 'Phase 2 two-course frozen screenshot harness (#223)',
    });

    await pool.query(
      `UPDATE active_release
          SET live_since = $1::timestamptz,
              live_changed_by = 'look-lock-phase-2',
              live_reason = 'Phase 2 two-course frozen screenshot harness (#223)'
        WHERE singleton_id = 90`,
      [LOOK_LOCK_FIXED_NOW_ISO]
    );
    return loaded;
  } finally {
    await pool.end();
    if (prevTestAdapters === undefined) {
      delete process.env.INTROSPECT_TEST_ADAPTERS;
    } else {
      process.env.INTROSPECT_TEST_ADAPTERS = prevTestAdapters;
    }
  }
}

export async function configureVisualAdapters(
  page: Page,
  options?: {
    reset?: boolean;
    fixedNowIso?: string | null;
    deterministicShuffle?: boolean;
    quotaOverride?: Record<string, number> | null;
    replies?: Array<Record<string, unknown>>;
  }
): Promise<void> {
  const body = {
    reset: options?.reset ?? false,
    namespace: LOOK_LOCK_NAMESPACE,
    chunks: VISUAL_SAMPLE_CHUNKS,
    fixedNowIso: options?.fixedNowIso !== undefined ? options.fixedNowIso : LOOK_LOCK_FIXED_NOW_ISO,
    deterministicShuffle: options?.deterministicShuffle ?? true,
    ...(options?.quotaOverride !== undefined ? { quotaOverride: options.quotaOverride } : {}),
    ...(options?.replies ? { replies: options.replies } : {}),
  };

  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: {
      'content-type': 'application/json',
      origin: new URL(page.url().startsWith('http') ? page.url() : 'http://127.0.0.1:3241').origin,
    },
    data: body,
  });
  if (!res.ok()) {
    throw new Error(`Failed to configure visual test adapter: ${res.status()} ${await res.text()}`);
  }
}

export async function signInVisualLearner(
  page: Page,
  input: { workosUserId: string; email: string }
): Promise<{ learnerId: string }> {
  const origin = page.url().startsWith('http')
    ? new URL(page.url()).origin
    : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3241}`;

  const res = await page.request.post('/auth/test-session', {
    headers: {
      'content-type': 'application/json',
      origin,
    },
    data: {
      workosUserId: input.workosUserId,
      email: input.email,
    },
  });
  if (!res.ok()) {
    throw new Error(`Failed to sign in visual learner ${input.email}: ${res.status()} ${await res.text()}`);
  }
  const payload = (await res.json()) as { learnerId: string };
  return { learnerId: payload.learnerId };
}

export async function freezeBrowserClock(page: Page, iso: string = LOOK_LOCK_FIXED_NOW_ISO): Promise<void> {
  await page.clock.setFixedTime(new Date(iso));
}

export async function waitForStableVisuals(page: Page): Promise<void> {
  // Move cursor away from interactive targets so no accidental hover style appears
  await page.mouse.move(0, 0);

  // Wait for fonts and two clean animation frames + settled scroll positions
  await page.evaluate(async () => {
    const active = document.activeElement;
    const popoverOpen = Boolean(document.querySelector('#source-card:popover-open'));
    if (
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (!popoverOpen && active instanceof HTMLButtonElement) ||
      (active instanceof HTMLElement && active.isContentEditable)
    ) {
      active.blur();
    }

    await document.fonts.ready;

    const raf = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await raf();
    await raf();

    const getScrollSignature = () => {
      const ids = ['lesson-teaching-pane', 'tutor-scroll-container', 'debrief-tutor-scroll'];
      const parts = [String(window.scrollY)];
      for (const id of ids) {
        const el = document.querySelector(`[data-testid="${id}"]`);
        parts.push(el ? String(Math.round(el.scrollTop)) : 'none');
      }
      return parts.join('|');
    };

    let prev = getScrollSignature();
    for (let i = 0; i < 8; i += 1) {
      await new Promise((r) => setTimeout(r, 40));
      const next = getScrollSignature();
      if (next === prev) break;
      prev = next;
    }

    await raf();
  });
}

async function writeCapturedPng(
  captureDir: string,
  viewportId: LookLockViewportId,
  name: string,
  bytes: Buffer
): Promise<string> {
  const targetDir = path.join(captureDir, viewportId);
  await fs.mkdir(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, `${name}.png`);
  await fs.writeFile(targetPath, bytes);
  console.log(`[look-lock] captured ${viewportId}/${name}.png (${bytes.length} bytes)`);
  return targetPath;
}

export async function captureFullPage(
  page: Page,
  captureDir: string,
  viewportId: LookLockViewportId,
  name: string
): Promise<void> {
  await waitForStableVisuals(page);
  const bytes = await page.screenshot({ fullPage: true, animations: 'disabled' });
  await writeCapturedPng(captureDir, viewportId, name, bytes);
}

export async function captureViewportPage(
  page: Page,
  captureDir: string,
  viewportId: LookLockViewportId,
  name: string
): Promise<void> {
  await waitForStableVisuals(page);
  const bytes = await page.screenshot({ fullPage: false, animations: 'disabled' });
  await writeCapturedPng(captureDir, viewportId, name, bytes);
}

export async function captureElement(
  page: Page,
  locator: Locator,
  captureDir: string,
  viewportId: LookLockViewportId,
  name: string
): Promise<void> {
  await waitForStableVisuals(page);
  const bytes = await locator.screenshot({ animations: 'disabled' });
  await writeCapturedPng(captureDir, viewportId, name, bytes);
}

/**
 * Temporarily unclips the Lesson page's internal scroll containers (test-only DOM style,
 * removed immediately after capture) so full-height widgets and `lesson-whole` render
 * completely at their exact 712px Lesson column width without truncation.
 */
export async function captureUnclippedLessonRegion(
  page: Page,
  captureDir: string,
  viewportId: LookLockViewportId,
  name: string,
  boundsResolver: () => Promise<{ x: number; y: number; width: number; height: number }>,
  options?: { includeBottomEdge?: boolean }
): Promise<void> {
  await waitForStableVisuals(page);

  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'look-lock-unclip-style';
    style.textContent = `
      html, body { height: auto !important; overflow: visible !important; }
      .lesson-page,
      .lesson-page main,
      .lesson-page main > div,
      .lesson-page main > div > div:first-child,
      .lesson-page [data-testid="lesson-teaching-pane"] {
        height: auto !important;
        max-height: none !important;
        overflow: visible !important;
      }
    `;
    document.head.appendChild(style);
  });

  try {
    await page.evaluate(async () => {
      window.scrollTo(0, 0);
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    });
    const rawBox = await boundsResolver();
    const x = Math.max(0, Math.floor(rawBox.x));
    const y = Math.max(0, Math.floor(rawBox.y));
    const height = options?.includeBottomEdge
      ? Math.max(1, Math.ceil(rawBox.y + rawBox.height) - y)
      : Math.max(1, Math.ceil(rawBox.height));
    const clip = {
      x,
      y,
      width: Math.max(1, Math.ceil(rawBox.width)),
      height,
    };
    const bytes = await page.screenshot({
      fullPage: true,
      clip,
      animations: 'disabled',
    });
    await writeCapturedPng(captureDir, viewportId, name, bytes);
  } finally {
    await page.evaluate(() => {
      document.getElementById('look-lock-unclip-style')?.remove();
    });
  }
}

export async function captureUnclippedWidget(
  page: Page,
  selector: string,
  captureDir: string,
  viewportId: LookLockViewportId,
  name: string,
  options?: { includeBottomEdge?: boolean }
): Promise<void> {
  await captureUnclippedLessonRegion(
    page,
    captureDir,
    viewportId,
    name,
    async () => {
      const box = await page.locator(selector).first().boundingBox();
      if (!box) {
        throw new Error(`Widget "${selector}" not visible for screenshot "${name}"`);
      }
      return box;
    },
    options
  );
}

export async function captureLessonWhole(
  page: Page,
  captureDir: string,
  viewportId: LookLockViewportId,
  name: string
): Promise<void> {
  await captureUnclippedLessonRegion(page, captureDir, viewportId, name, async () => {
    const rect = await page.evaluate(() => {
      const col = document.querySelector('[data-testid="lesson-teaching-pane"] > div');
      const heading = document.querySelector('[data-testid="step-title"]');
      const sources = document.querySelector('[data-testid="lesson-sources"]');
      if (!col || !heading || !sources) {
        throw new Error('Missing step-title, lesson-sources, or lesson-teaching-pane column');
      }
      const colBox = col.getBoundingClientRect();
      const headBox = heading.getBoundingClientRect();
      const srcBox = sources.getBoundingClientRect();
      const pad = 16;
      const top = Math.max(0, headBox.top + window.scrollY - pad);
      const bottom = srcBox.bottom + window.scrollY + pad;
      return {
        x: colBox.left + window.scrollX,
        y: top,
        width: colBox.width,
        height: bottom - top,
      };
    });
    return rect;
  });
}

export async function measureResolvedSharedClasses(
  page: Page
): Promise<Record<string, Record<string, string>>> {
  await waitForStableVisuals(page);
  return page.evaluate(
    ({ probes, props }) => {
      const host = document.createElement('div');
      host.setAttribute('data-look-lock-probe', 'true');
      host.style.position = 'fixed';
      host.style.left = '-9999px';
      host.style.top = '0';
      host.style.width = '640px';
      host.style.visibility = 'hidden';
      document.body.appendChild(host);

      const results: Record<string, Record<string, string>> = {};
      try {
        for (const probe of probes) {
          const el = document.createElement(probe.tag);
          el.className = probe.className;
          if (probe.disabled && 'disabled' in el) {
            (el as HTMLButtonElement).disabled = true;
          }
          if (probe.attrs) {
            for (const [k, v] of Object.entries(probe.attrs)) {
              el.setAttribute(k, v);
            }
          }
          let target: Element = el;
          if (probe.child) {
            const childEl = document.createElement(probe.child.tag);
            childEl.textContent = probe.child.text;
            el.appendChild(childEl);
            target = childEl;
          } else if (probe.tag !== 'input') {
            el.textContent = 'Sample';
          }
          host.appendChild(el);
          const cs = window.getComputedStyle(target);
          const record: Record<string, string> = {};
          for (const prop of props) {
            record[prop] = cs[prop as keyof CSSStyleDeclaration] as string;
          }
          results[probe.key] = record;
        }
      } finally {
        host.remove();
      }
      return results;
    },
    { probes: SHARED_CLASS_PROBES, props: SHARED_STYLE_PROPERTIES }
  );
}

export async function measurePageWidth(page: Page): Promise<{ pageWidth: number; pageInnerWidth: number }> {
  await waitForStableVisuals(page);
  return page.evaluate(() => {
    const el = document.querySelector('.page');
    if (!el) throw new Error('Could not find .page element for layout width check');
    const rect = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    const padL = Number.parseFloat(cs.paddingLeft) || 0;
    const padR = Number.parseFloat(cs.paddingRight) || 0;
    return {
      pageWidth: Math.round(rect.width),
      pageInnerWidth: Math.round(rect.width - padL - padR),
    };
  });
}

export async function measureLessonLayoutGeometry(
  page: Page
): Promise<Pick<ViewportLayoutGeometry, 'lessonColumnOuterWidth' | 'lessonColumnContentWidth' | 'tutorWidth'>> {
  await waitForStableVisuals(page);
  return page.evaluate(() => {
    const col = document.querySelector('[data-testid="lesson-teaching-pane"] > div');
    const tutor = document.querySelector('[data-testid="workspace-tutor-pane"]');
    if (!col || !tutor) {
      throw new Error('Could not find lesson column or workspace-tutor-pane');
    }
    const colRect = col.getBoundingClientRect();
    const colCs = window.getComputedStyle(col);
    const padL = Number.parseFloat(colCs.paddingLeft) || 0;
    const padR = Number.parseFloat(colCs.paddingRight) || 0;
    const tutorRect = tutor.getBoundingClientRect();
    return {
      lessonColumnOuterWidth: Math.round(colRect.width),
      lessonColumnContentWidth: Math.round(colRect.width - padL - padR),
      tutorWidth: Math.round(tutorRect.width),
    };
  });
}

export interface FrozenSampleRegistryEntry {
  id: string;
  fixtureDir: string;
  releaseId: string;
  lessonId: string;
  widgetSelector: string;
  screenshotName: string;
}

/**
 * Captures any future frozen widget samples registered in
 * `content/fixtures/look-lock-frozen/registry.json` inside their own isolated
 * release AFTER all Course/Topic screenshots have been taken, then restores
 * the main sample Course release.
 */
export async function runRegisteredFrozenSamples(params: {
  page: Page;
  dbUrl: string;
  captureDir: string;
  viewportId: LookLockViewportId;
}): Promise<void> {
  const { page, dbUrl, captureDir, viewportId } = params;
  const registryPath = path.resolve(process.cwd(), LOOK_LOCK_FROZEN_SAMPLES_REL_DIR, 'registry.json');
  let raw: string;
  try {
    raw = await fs.readFile(registryPath, 'utf8');
  } catch {
    return;
  }

  const parsed = JSON.parse(raw) as { samples?: FrozenSampleRegistryEntry[] };
  const samples = parsed.samples ?? [];
  if (samples.length === 0) return;

  for (const sample of samples) {
    const sampleFixtureDir = path.resolve(
      process.cwd(),
      LOOK_LOCK_FROZEN_SAMPLES_REL_DIR,
      sample.fixtureDir
    );
    await publishRelease({
      dir: sampleFixtureDir,
      releaseId: sample.releaseId,
      namespace: LOOK_LOCK_NAMESPACE,
      databaseUrl: dbUrl,
      releaseProfile: 'fixture_slice',
      requireApprovals: false,
      actor: 'look-lock-frozen-sample',
    });
    await activateRelease({
      releaseId: sample.releaseId,
      namespace: LOOK_LOCK_NAMESPACE,
      databaseUrl: dbUrl,
      releaseProfile: 'fixture_slice',
      actor: 'look-lock-frozen-sample',
    });

    await page.goto(`/lessons/${encodeURIComponent(sample.lessonId)}`);
    await page.locator(sample.widgetSelector).first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureUnclippedWidget(page, sample.widgetSelector, captureDir, viewportId, sample.screenshotName);
  }

  // Restore main sample Course release cleanly
  const sampleDir = path.resolve(process.cwd(), LOOK_LOCK_SAMPLE_COURSE_REL_DIR);
  const releaseId = await resolveLookLockReleaseId(sampleDir);
  await activateRelease({
    releaseId,
    namespace: LOOK_LOCK_NAMESPACE,
    databaseUrl: dbUrl,
    releaseProfile: 'fixture_slice',
    actor: 'look-lock-visual-suite',
  });
}
