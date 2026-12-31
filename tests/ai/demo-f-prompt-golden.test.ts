import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
} from '@/lib/ai/compaction';
import { getExamContract } from '@/lib/content/exam-contracts';
import { loadContentRelease, type LoadedLessonBundle } from '@/lib/content/loader';
import type { PublicLessonDTO } from '@/lib/content/projections';
import type { CitationRecord } from '@/lib/contracts';
import { parseTeachingBeats } from '@/lib/lesson/session-service';
import { buildDemoFFlatMockDebriefConversation } from './demo-f-eval-set';

/**
 * Recorded system-prompt check for test-only `demo-f` (#222 Section 3 item 5).
 *
 * Pins `demo-f`'s Lesson (own + Shared Lesson with shared-chat exam naming) and
 * flat Mock Exam Debrief system prompts produced by #212's backend builders in
 * their own fixture directory (`tests/ai/demo-f-prompt-golden/`), leaving all
 * 28 Architect Foundations golden files in `tests/ai/prompt-golden/` untouched
 * byte for byte.
 */
const DEMO_F_GOLDEN_DIR = path.join(import.meta.dirname, 'demo-f-prompt-golden');
const DEMO_F_FIXTURE_DIR = path.resolve(import.meta.dirname, '../../content/fixtures/demo-f');

const FIXED_NOW = new Date('2026-12-30T00:00:00.000Z');
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
});
afterAll(() => {
  vi.useRealTimers();
});

const DEMO_F_LESSON_CITATIONS: CitationRecord[] = [
  {
    index: 1,
    chunkId: 'platform/handle-tool-calls#handling-errors-with-iserror#000',
    docSlug: 'platform/handle-tool-calls',
    sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    headingPath: 'Handling tool errors with is_error',
    citationUrl:
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#handling-errors-with-iserror',
    scopeStatus: 'core',
    excerpt:
      'Every tool_use request needs a matching tool_result block; set is_error: true when your server code rejects a call.',
    corpusVersion: 'demo-f-v1',
    sourceStage: 'preload',
  },
  {
    index: 2,
    chunkId: 'platform/handling-stop-reasons#tool-use#000',
    docSlug: 'platform/handling-stop-reasons',
    sectionKey: 'platform/handling-stop-reasons#tool-use',
    docTitle: 'Claude API — Handling Stop Reasons',
    headingPath: 'Handling stop_reason values',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#tool-use',
    scopeStatus: 'core',
    excerpt:
      'Branch on stop_reason: execute requested tools on tool_use, finish normally on end_turn, and handle max_tokens explicitly.',
    corpusVersion: 'demo-f-v1',
    sourceStage: 'preload',
  },
];

function bundleToPublicLessonDto(
  bundle: LoadedLessonBundle,
  taskStatementTitles: Record<string, string>
): PublicLessonDTO {
  const effective = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
  return {
    contentReleaseId: 'rel_demof_golden_v1',
    lessonId: effective.lesson_id,
    topicId: effective.topic_id,
    title: effective.title,
    learnerTitle: effective.learner_title ?? null,
    slug: effective.slug,
    displayOrder: effective.display_order,
    isLab: effective.is_lab,
    contentSha256: 'sha_demof_golden',
    blueprint: effective as unknown as Record<string, unknown>,
    sourceRefs: effective.core_source_refs.map((r, idx) => ({
      refType: r.ref_type,
      refValue: r.ref_value,
      scopeConstraint: r.scope_constraint,
      displayOrder: idx,
    })),
    widgetAssets: bundle.assets.map((entry, idx) => ({
      assetId: entry.asset.asset_id,
      widgetKind: entry.asset.widget_kind,
      title: entry.asset.title,
      contentSha256: 'sha_demof_asset',
      displayOrder: idx,
      asset: entry.asset as unknown as Record<string, unknown>,
      sourceRefs: entry.asset.source_refs.map((r, rIdx) => ({
        refType: r.ref_type,
        refValue: r.ref_value,
        scopeConstraint: r.scope_constraint,
        displayOrder: rIdx,
      })),
    })),
    taskStatementTitles,
    ...(bundle.sharedCopy
      ? {
          homeExamId: bundle.sharedCopy.homeExamId,
          courseFitJson: bundle.sharedCopy.courseFit as unknown as Record<string, unknown>,
        }
      : {}),
  };
}

async function renderDemoFPromptCases(): Promise<Record<string, string>> {
  const demoContract = getExamContract('demo-f', '1.0');
  const release = await loadContentRelease({
    dir: DEMO_F_FIXTURE_DIR,
    publicOnly: true,
    requireApprovals: false,
  });
  const skillTitlesById = Object.fromEntries(
    demoContract.taskStatements.map((ts) => [ts.taskStatementId, ts.title])
  );

  const ownBundle = release.lessons.find((b) => b.lesson.lesson_id === 'demof-lesson-own');
  const sharedBundle = release.lessons.find((b) => b.lesson.lesson_id === 'topic-1-1-lesson-1');
  if (!ownBundle || !sharedBundle) {
    throw new Error('demo-f fixture is missing demof-lesson-own or shared topic-1-1-lesson-1');
  }

  const ownDto = bundleToPublicLessonDto(ownBundle, skillTitlesById);
  const sharedDto = bundleToPublicLessonDto(sharedBundle, skillTitlesById);
  const flatMockConv = buildDemoFFlatMockDebriefConversation();

  return {
    'lesson-system-own': buildLessonImmutableSystemPrompt({
      lesson: ownDto,
      beats: parseTeachingBeats(ownDto.blueprint),
      preloadedCitations: DEMO_F_LESSON_CITATIONS,
      outOfScopeRules: [],
      exam: demoContract,
      skillTitlesById,
    }),
    'lesson-system-shared': buildLessonImmutableSystemPrompt({
      lesson: sharedDto,
      beats: parseTeachingBeats(sharedDto.blueprint),
      preloadedCitations: DEMO_F_LESSON_CITATIONS,
      outOfScopeRules: [],
      exam: demoContract,
      skillTitlesById,
      sharedChatExamName: demoContract.fullName,
    }),
    'debrief-system-flat-mock': buildDebriefImmutableSystemPrompt({
      debriefSummary: flatMockConv.debriefSummary,
      preloadedItems: flatMockConv.preloadedItems,
      triageSummaryLines: flatMockConv.triageSummaryLines,
      preloadedCitations: flatMockConv.preloadedCitations,
      outOfScopeRules: [],
      exam: demoContract,
      skillTitlesById,
      timeLimitMinutes: flatMockConv.timeLimitMinutes ?? 120,
      hasScenarios: false,
    }),
  };
}

/**
 * Strips `demo-f`'s own in-scope Domain 5 & skill 5 titles (streaming is IN scope on
 * `demo-f`, unlike Architect Foundations §17) so we can verify that NO AF-only
 * out-of-scope topic — streaming-as-exclusion, vision, embeddings, fine-tuning,
 * OAuth, rate-limit arithmetic, or cloud platforms — appears anywhere in `demo-f`'s
 * scope rules or system prompts.
 */
function stripInScopeDemoStreamingTitles(prompt: string): string {
  return prompt
    .replace(/Demo Streaming & Interactive Loops/g, '<in-scope-demo-d5>')
    .replace(
      /Consume streaming events safely and assemble final assistant turns/g,
      '<in-scope-demo-ts5>'
    );
}

const FORBIDDEN_AF_OUT_OF_SCOPE_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'streaming out-of-scope rule', re: /\bstreaming\b/i },
  { label: 'vision', re: /\bvision\b/i },
  { label: 'embeddings', re: /\bembeddings?\b/i },
  { label: 'fine-tuning', re: /\bfine[- ]tuning\b/i },
  { label: 'OAuth', re: /\boauth\b/i },
  { label: 'rate-limit arithmetic', re: /\brate[- ]limit/i },
  {
    label: 'cloud platforms (Bedrock / Vertex / Foundry)',
    re: /\b(?:bedrock|vertex(?:\s+ai)?|foundry|cloud\s+platforms?)\b/i,
  },
  { label: '§17 reference', re: /§\s*17|section\s+17|out-of-scope\s+boundary\s+rules/i },
  { label: 'CCA-F / CCAR-F exam leak', re: /\b(?:CCA-F|CCAR-F)\b/ },
];

export { renderDemoFPromptCases };

describe('recorded demo-f system prompts (#222 Section 3 item 5)', () => {
  it('matches committed demo-f golden fixtures byte for byte', async () => {
    const rendered = await renderDemoFPromptCases();
    const names = Object.keys(rendered).sort();
    expect(names).toEqual([
      'debrief-system-flat-mock',
      'lesson-system-own',
      'lesson-system-shared',
    ]);

    if (process.env.UPDATE_DEMO_F_GOLDENS === '1') {
      fs.mkdirSync(DEMO_F_GOLDEN_DIR, { recursive: true });
      for (const name of names) {
        fs.writeFileSync(path.join(DEMO_F_GOLDEN_DIR, `${name}.txt`), rendered[name], 'utf8');
      }
    }

    for (const name of names) {
      const fixturePath = path.join(DEMO_F_GOLDEN_DIR, `${name}.txt`);
      const expected = fs.readFileSync(fixturePath, 'utf8');
      expect(rendered[name], `demo-f prompt fixture mismatch: ${name}.txt`).toBe(expected);
    }
  });

  it('names Demo – Foundations / DEMO-F and omits every Architect-Foundations-only out-of-scope topic', async () => {
    const rendered = await renderDemoFPromptCases();

    for (const [name, prompt] of Object.entries(rendered)) {
      expect(prompt, `${name} should name Claude Certified Demo – Foundations`).toContain(
        'Claude Certified Demo – Foundations'
      );
      expect(prompt, `${name} should name DEMO-F v1.0`).toContain('DEMO-F v1.0');
      expect(prompt, `${name} should label sources for DEMO-F`).toContain(
        '## Preloaded Official DEMO-F Sources (Immutable Prefix)'
      );
      expect(prompt, `${name} must not leak raw demof-ts-* IDs`).not.toMatch(/\bdemof-ts-\d+\b/);

      const withoutInScopeStreamingTitles = stripInScopeDemoStreamingTitles(prompt);
      for (const { label, re } of FORBIDDEN_AF_OUT_OF_SCOPE_PATTERNS) {
        expect(
          withoutInScopeStreamingTitles,
          `${name} must omit AF-only out-of-scope topic "${label}"`
        ).not.toMatch(re);
      }
      // Also confirm Pure Documentation Lookup has zero out-of-scope boundary rules
      const lookupIdx = prompt.indexOf('## Pure Documentation Lookup');
      expect(lookupIdx, `${name} should contain Pure Documentation Lookup section`).toBeGreaterThan(-1);
      const afterLookup = prompt.slice(lookupIdx);
      const nextHeadingOffset = afterLookup.indexOf('\n## ', 1);
      const lookupSection =
        nextHeadingOffset >= 0 ? afterLookup.slice(0, nextHeadingOffset) : afterLookup;
      for (const { label, re } of FORBIDDEN_AF_OUT_OF_SCOPE_PATTERNS) {
        expect(
          lookupSection,
          `${name} Pure Documentation Lookup must omit "${label}"`
        ).not.toMatch(re);
      }
    }

    // Shared Lesson prompt includes the exact shared-chat exam-naming instruction & adapted beat wording
    expect(rendered['lesson-system-shared']).toContain(
      "This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: Claude Certified Demo – Foundations."
    );
    expect(rendered['lesson-system-shared']).toContain(
      'Exam skills: Define unambiguous tool schemas and return structured tool errors.'
    );

    // Flat Mock Exam Debrief prompt uses official skill names, 70-item bounds, 8 domains, zero scenarios, zero Exam objective N.N
    const debriefPrompt = rendered['debrief-system-flat-mock'];
    expect(debriefPrompt).toContain('### 8-Exam Domain Breakdown');
    expect(debriefPrompt).toContain('## Exam Skill Breakdown');
    expect(debriefPrompt).toContain('## Attempt-Scoped Lazy Loaders (70-Item Mock Exam Context Budget)');
    expect(debriefPrompt).toContain('pass `questionNumber` 1..70');
    expect(debriefPrompt).not.toContain('load_scenario_misses');
    expect(debriefPrompt).not.toContain('Scenario Breakdown');
    expect(debriefPrompt).not.toMatch(/\bExam\s+objectives?\b/i);
    expect(debriefPrompt).toContain(
      'Define unambiguous tool schemas and return structured tool errors'
    );
  });
});
