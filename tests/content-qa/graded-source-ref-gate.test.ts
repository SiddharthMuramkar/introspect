import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  getDefaultCcarFContract,
  getExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import {
  CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
  CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS,
  CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
  CCAR_P_EXAM_GUIDE_PDF_URL,
  CCDV_F_EXAM_GUIDE_PDF_URL,
  CCDV_P_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
} from '@/lib/content/exam-url-policy';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { runLessonFactsCheck } from '@/lib/content/qa/lesson-facts-check';
import { evaluateReleaseGates } from '@/lib/content/qa/release-gates';
import { runDraftPrQaOnLoadedRelease } from '@/lib/content/qa/validator';
import {
  getMockExamItems,
  type CheckedFactDocument,
  type LessonDocument,
} from '@/lib/content/schemas';
import { summarizeStepSources } from '@/lib/content/step-sources';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import type { CuratedDocEntry } from '@/lib/pinecone/corpus-manifest';
import { createInMemoryPineconeAdapter } from '@/lib/testing/adapters';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LOOK_LOCK_DIR = path.join(REPO_ROOT, 'content/fixtures/look-lock');
const PUBLIC_CONTENT_DIR = path.join(REPO_ROOT, 'content');

const APPROVED_OUTSIDE_URLS = [
  'https://genai.owasp.org/llm-top-10/',
  'https://www.nist.gov/itl/ai-risk-management-framework',
  'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf#page=12',
  'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf#page=5',
  'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html',
  'https://sre.google/sre-book/service-level-objectives/',
  'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
] as const;

function makeFact(
  lesson: LessonDocument,
  id: string,
  overrides: Partial<CheckedFactDocument> = {}
): CheckedFactDocument {
  return {
    id,
    wrong_belief: 'Assuming prose alone enforces contract guarantees.',
    fact: 'Code-level validation enforces the contract deterministically.',
    sources: [],
    steps: [lesson.teaching_beats[0].beat_id],
    ...overrides,
  };
}

describe('Ticket #211 — Graded-source release gate (GRADED_SOURCE_REF_DISALLOWED), checked_facts Part 2 Reference-link, and knownPages', () => {
  let lookLock: LoadedContentRelease;
  let publicCcarf: LoadedContentRelease;

  beforeAll(async () => {
    [lookLock, publicCcarf] = await Promise.all([
      loadContentRelease({ dir: LOOK_LOCK_DIR, requireApprovals: false }),
      loadContentRelease({ dir: PUBLIC_CONTENT_DIR, publicOnly: true, requireApprovals: false }),
    ]);
  });

  function cloneLookLockAsDemoF(contractOverride?: ExamContract): {
    loaded: LoadedContentRelease;
    contract: ExamContract;
  } {
    const baseDemo = getExamContract('demo-f', '1.0');
    const loaded = structuredClone(lookLock);
    loaded.syllabus.exam_code = 'DEMO-F';
    loaded.syllabus.exam_guide_version = '1.0';
    loaded.syllabus.course_id = 'demo-f-v1.0';
    loaded.syllabus.out_of_scope_rules = [];
    // Remap grading_source_refs of all active items to a valid demo-f non-linkOnly manifest doc
    for (const tt of loaded.topicTests) {
      for (const item of tt.items) {
        item.answer_key.grading_source_refs = [
          {
            ref_type: 'section_key',
            ref_value: 'platform/how-tool-use-works#tool-definitions',
            scope_constraint: 'standard',
          },
        ];
      }
    }
    loaded.mockExams = loaded.mockExams.map((mock) => {
      const flatItems = getMockExamItems(mock).map((item) => ({
        ...item,
        answer_key: {
          ...item.answer_key,
          grading_source_refs: [
            {
              ref_type: 'section_key' as const,
              ref_value: 'platform/handling-stop-reasons#stop-reasons',
              scope_constraint: 'standard' as const,
            },
          ],
        },
      }));
      const { scenarios: _omitted, ...rest } = mock;
      return {
        ...rest,
        items: flatItems,
      };
    });
    return { loaded, contract: contractOverride ?? baseDemo };
  }

  it('passes valid active Topic Test & Mock Exam grading_source_refs and emits GRADED_SOURCE_REF_DISALLOWED for unmanifested, linkOnly, cross-exam guide, and Part 2 Indexed-corpus disallowed refs', () => {
    // 1. Clean look-lock ccar-f release has zero GRADED_SOURCE_REF_DISALLOWED blockers
    const cleanCcarf = runDraftPrQaOnLoadedRelease(lookLock, {
      publicOnly: false,
      strictGateModes: true,
    });
    expect(
      cleanCcarf.blockers.filter((b) => b.code === 'GRADED_SOURCE_REF_DISALLOWED')
    ).toEqual([]);

    // 2. Clean demo-f clone passes with demo-f manifest refs
    const { loaded: cleanDemoLoaded, contract: demoContract } = cloneLookLockAsDemoF();
    const cleanDemoReport = runDraftPrQaOnLoadedRelease(cleanDemoLoaded, {
      publicOnly: false,
      strictGateModes: true,
      examContractOverride: demoContract,
    });
    expect(
      cleanDemoReport.blockers.filter((b) => b.code === 'GRADED_SOURCE_REF_DISALLOWED')
    ).toEqual([]);

    // 3. Synthetic demo-f manifest with indexable OWASP + linkOnly Google SRE & Azure
    const owaspEntry: CuratedDocEntry = {
      docSlug: 'owasp/llm-top-10',
      docTitle: 'OWASP Top 10 for LLM Applications',
      sourceUrl: 'https://genai.owasp.org/llm-top-10/',
      canonicalUrl: 'https://genai.owasp.org/llm-top-10/',
      sourcePortal: 'owasp',
      examDomains: ['demof-d8'],
      taskStatements: ['demof-ts-8'],
      productArea: 'security-governance',
      scopeStatus: 'core',
      kind: 'html_article',
      license: 'CC BY-SA 4.0',
      credit: 'OWASP GenAI Security Project',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    };
    const googleSreLinkOnly: CuratedDocEntry = {
      docSlug: 'google-sre/service-level-objectives',
      docTitle: 'Google SRE — Service Level Objectives',
      sourceUrl: 'https://sre.google/sre-book/service-level-objectives/',
      canonicalUrl: 'https://sre.google/sre-book/service-level-objectives/',
      sourcePortal: 'google_sre',
      examDomains: ['demof-d7'],
      taskStatements: ['demof-ts-7'],
      productArea: 'reliability-resilience',
      scopeStatus: 'core',
      kind: 'html_article',
      linkOnly: true,
      license: 'CC BY-NC-ND 4.0',
      credit: 'Google SRE',
      licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    };
    const azureLinkOnly: CuratedDocEntry = {
      docSlug: 'azure-docs/circuit-breaker',
      docTitle: 'Azure Architecture Center — Circuit Breaker',
      sourceUrl: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
      canonicalUrl: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
      sourcePortal: 'azure_docs',
      examDomains: ['demof-d7'],
      taskStatements: ['demof-ts-7'],
      productArea: 'reliability-resilience',
      scopeStatus: 'core',
      kind: 'html_article',
      linkOnly: true,
      license: 'Microsoft Learn Terms of Use',
      credit: 'Microsoft Learn',
      licenseUrl: 'https://learn.microsoft.com/en-us/legal/termsofuse',
    };
    const extendedDemoManifest = [
      ...(demoContract.corpusManifest ?? []),
      owaspEntry,
      googleSreLinkOnly,
      azureLinkOnly,
    ];
    const extendedDemoContract: ExamContract = {
      ...demoContract,
      allowedDocSlugs: extendedDemoManifest.map((e) => e.docSlug),
      corpusManifest: extendedDemoManifest,
    };

    const { loaded: mutated } = cloneLookLockAsDemoF(extendedDemoContract);
    const ttItems = mutated.topicTests.flatMap((tt) => tt.items);
    const mockItems = mutated.mockExams.flatMap((m) => getMockExamItems(m));
    expect(ttItems.length).toBeGreaterThanOrEqual(4);
    expect(mockItems.length).toBeGreaterThanOrEqual(3);

    // Active TT item 0: indexable OWASP manifest doc -> ALLOWED
    ttItems[0].answer_key.grading_source_refs = [
      { ref_type: 'doc_slug', ref_value: 'owasp/llm-top-10', scope_constraint: 'standard' },
    ];
    // Active TT item 1: unmanifested slug (ccar-f only) -> BLOCKED
    ttItems[1].answer_key.grading_source_refs = [
      { ref_type: 'section_key', ref_value: 'claude-code/hooks#pretooluse', scope_constraint: 'standard' },
    ];
    // Active TT item 2: linkOnly Google SRE -> BLOCKED
    ttItems[2].answer_key.grading_source_refs = [
      {
        ref_type: 'doc_slug',
        ref_value: 'google-sre/service-level-objectives',
        scope_constraint: 'standard',
      },
    ];
    // Retired TT item 3: linkOnly Azure, but status = 'retired' -> IGNORED!
    ttItems[3].status = 'retired';
    ttItems[3].answer_key.grading_source_refs = [
      {
        ref_type: 'doc_slug',
        ref_value: 'azure-docs/circuit-breaker',
        scope_constraint: 'standard',
      },
    ];
    // Active Mock item 0: linkOnly Azure -> BLOCKED
    mockItems[0].answer_key.grading_source_refs = [
      {
        ref_type: 'doc_slug',
        ref_value: 'azure-docs/circuit-breaker',
        scope_constraint: 'standard',
      },
    ];
    // Active Mock item 1: cross-exam ccar-f guide slug -> BLOCKED
    mockItems[1].answer_key.grading_source_refs = [
      {
        ref_type: 'section_key',
        ref_value: 'exam-guide/ccar-f-v1.2#page=5',
        scope_constraint: 'standard',
      },
    ];
    // Active Mock item 2: own demo-f guide slug -> ALLOWED
    mockItems[2].answer_key.grading_source_refs = [
      {
        ref_type: 'section_key',
        ref_value: 'exam-guide/demo-f-v1.0#page=6',
        scope_constraint: 'standard',
      },
    ];

    const report = runDraftPrQaOnLoadedRelease(mutated, {
      publicOnly: false,
      strictGateModes: true,
      examContractOverride: extendedDemoContract,
    });
    const gradedBlockers = report.blockers.filter((b) => b.code === 'GRADED_SOURCE_REF_DISALLOWED');
    expect(gradedBlockers).toHaveLength(4);
    expect(gradedBlockers.map((b) => b.targetId).sort()).toEqual(
      [ttItems[1].item_id, ttItems[2].item_id, mockItems[0].item_id, mockItems[1].item_id].sort()
    );
    for (const blocker of gradedBlockers) {
      expect(blocker.severity).toBe('blocker');
      expect(blocker.targetType).toBe('item');
      expect(blocker.detail?.ref_value).toBeTruthy();
      expect(blocker.detail?.reason).toBeTruthy();
    }
    expect(gradedBlockers.find((b) => b.targetId === ttItems[2].item_id)?.message).toMatch(
      /linkOnly/i
    );
    expect(gradedBlockers.find((b) => b.targetId === mockItems[0].item_id)?.message).toMatch(
      /linkOnly/i
    );

    // 4. Skipped when publicOnly: true
    const publicOnlyReport = runDraftPrQaOnLoadedRelease(mutated, {
      publicOnly: true,
      strictGateModes: true,
      examContractOverride: extendedDemoContract,
    });
    expect(
      publicOnlyReport.blockers.filter((b) => b.code === 'GRADED_SOURCE_REF_DISALLOWED')
    ).toEqual([]);

    // 5. Part 2 Indexed-corpus URL rejection inside ccar-f (e.g., leaking platform URL on a manifest override)
    const ccarfContract = getDefaultCcarFContract();
    const leakingEntry: CuratedDocEntry = {
      docSlug: 'platform/claude-in-amazon-bedrock',
      docTitle: 'Claude in Amazon Bedrock',
      sourceUrl: `${CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS[0]}.md`,
      canonicalUrl: CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS[0],
      sourcePortal: 'platform_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'cloud-platforms',
      scopeStatus: 'core',
      kind: 'markdown',
    };
    const badCcarfContract: ExamContract = {
      ...ccarfContract,
      allowedDocSlugs: [...ccarfContract.allowedDocSlugs, leakingEntry.docSlug],
      corpusManifest: [...ccarfContract.corpusManifest, leakingEntry],
    };
    const ccarfMutated = structuredClone(lookLock);
    const firstMockItem = ccarfMutated.mockExams[0].scenarios![0].items[0];
    firstMockItem.answer_key.grading_source_refs = [
      {
        ref_type: 'doc_slug',
        ref_value: leakingEntry.docSlug,
        scope_constraint: 'standard',
      },
    ];
    const ccarfLeakingReport = runDraftPrQaOnLoadedRelease(ccarfMutated, {
      publicOnly: false,
      strictGateModes: true,
      examContractOverride: badCcarfContract,
    });
    const leakingBlockers = ccarfLeakingReport.blockers.filter(
      (b) => b.code === 'GRADED_SOURCE_REF_DISALLOWED'
    );
    expect(leakingBlockers).toHaveLength(1);
    expect(leakingBlockers[0].targetId).toBe(firstMockItem.item_id);
  });

  it('enforces GRADED_SOURCE_REF_DISALLOWED inside evaluateReleaseGates across full_course, hidden_course, and fixture_slice (independent of Pinecone)', async () => {
    const mutated = structuredClone(lookLock);
    const badItem = mutated.topicTests[0].items[0];
    badItem.answer_key.grading_source_refs = [
      {
        ref_type: 'section_key',
        ref_value: 'exam-guide/ccdv-f-v1.1#page=4',
        scope_constraint: 'standard',
      },
    ];

    const dummyChunkText = 'Hook PreToolUse permissionDecision deny.';
    const dummyAdapter = createInMemoryPineconeAdapter([], { namespace: 'cca-f-gate-test' });
    const dummyStepSources = summarizeStepSources(
      mutated.lessons.flatMap((bundle) =>
        bundle.lesson.teaching_beats.map((beat) => ({
          lessonId: bundle.lesson.lesson_id,
          beatId: beat.beat_id,
          sources: [
            {
              rank: 1,
              origin: 'docs' as const,
              sectionKey: 'agent-sdk/hooks#outputs',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Hooks',
              headingPath: 'Hooks > Outputs',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              scopeStatus: 'core',
              corpusVersion: '2026-12-23',
              closestChunkId: 'agent-sdk/hooks#outputs#000',
              parts: [
                {
                  chunkId: 'agent-sdk/hooks#outputs#000',
                  chunkIndex: 0,
                  contentSha256: computeChunkSha256(dummyChunkText),
                  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
                  text: dummyChunkText,
                },
              ],
            },
          ],
        }))
      )
    );

    for (const releaseProfile of ['full_course', 'hidden_course', 'fixture_slice'] as const) {
      const gateReport = await evaluateReleaseGates({
        loaded: mutated,
        namespace: 'cca-f-gate-test',
        releaseProfile,
        pineconeAdapter: dummyAdapter,
        enforceLatencyGate: false,
        stepSources: async () => dummyStepSources,
      });
      expect(gateReport.ok, `Expected gate failure for ${releaseProfile}`).toBe(false);
      const graded = gateReport.blockers.filter((b) => b.code === 'GRADED_SOURCE_REF_DISALLOWED');
      expect(graded, `Missing GRADED_SOURCE_REF_DISALLOWED in ${releaseProfile}`).toHaveLength(1);
      expect(graded[0].targetId).toBe(badItem.item_id);
    }
  });

  it('enforces Part 2 Reference-link rules on Lesson checked_facts[].official_url for BOTH full and subset releases (ccar-f vs demo-f)', () => {
    const disallowedCcarfUrls = [
      ...CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS,
      ...APPROVED_OUTSIDE_URLS,
      'https://platform.claude.com/docs/en/build-with-claude/streaming',
      'https://platform.claude.com/docs/en/build-with-claude/vision',
      `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=3`,
      `${CCAR_P_EXAM_GUIDE_PDF_URL}#page=3`,
      `${CCDV_P_EXAM_GUIDE_PDF_URL}#page=3`,
      `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=3`,
    ];

    for (const scope of ['full', 'subset'] as const) {
      for (const badUrl of disallowedCcarfUrls) {
        const loaded = structuredClone(lookLock);
        loaded.syllabus.syllabus_scope = scope;
        const firstLesson = loaded.lessons[0].lesson;
        firstLesson.checked_facts = [
          makeFact(firstLesson, 'f1', { official_url: badUrl }),
          makeFact(firstLesson, 'f2', { sources: ['agent-sdk/hooks#outputs'] }),
          makeFact(firstLesson, 'f3', { sources: ['agent-sdk/hooks#outputs'] }),
        ];
        const report = runDraftPrQaOnLoadedRelease(loaded, {
          publicOnly: true,
          strictGateModes: true,
        });
        const urlBlockers = report.blockers.filter(
          (b) =>
            b.code === 'LESSON_FACTS_DISALLOWED_URL' ||
            b.code === 'SECTION_17_EXCLUSION_VIOLATION'
        );
        expect(
          urlBlockers.length,
          `ccar-f (${scope}) must reject checked_facts official_url ${badUrl}`
        ).toBeGreaterThanOrEqual(1);
      }

      // ccar-f accepts untouched non-manifest Anthropic reference links + both ccar-f guide URLs
      for (const okUrl of [
        'https://platform.claude.com/docs/en/build-with-claude/working-with-messages',
        `${CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL}#page=5`,
        `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=5`,
      ]) {
        const loaded = structuredClone(lookLock);
        loaded.syllabus.syllabus_scope = scope;
        const firstLesson = loaded.lessons[0].lesson;
        firstLesson.checked_facts = [
          makeFact(firstLesson, 'f1', { official_url: okUrl }),
          makeFact(firstLesson, 'f2', { sources: ['agent-sdk/hooks#outputs'] }),
          makeFact(firstLesson, 'f3', { sources: ['agent-sdk/hooks#outputs'] }),
        ];
        const report = runDraftPrQaOnLoadedRelease(loaded, {
          publicOnly: true,
          strictGateModes: true,
        });
        expect(
          report.blockers.filter(
            (b) =>
              b.code === 'LESSON_FACTS_DISALLOWED_URL' ||
              b.code === 'SECTION_17_EXCLUSION_VIOLATION'
          ),
          `ccar-f (${scope}) should accept ${okUrl}`
        ).toEqual([]);
      }

      // demo-f accepts streaming, demo-f guide, and ALL approved outside pages in BOTH full and subset
      for (const demoOkUrl of [
        'https://platform.claude.com/docs/en/build-with-claude/streaming',
        `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=4`,
        ...APPROVED_OUTSIDE_URLS,
      ]) {
        const { loaded, contract } = cloneLookLockAsDemoF();
        loaded.syllabus.syllabus_scope = scope;
        const firstLesson = loaded.lessons[0].lesson;
        firstLesson.checked_facts = [
          makeFact(firstLesson, 'f1', { official_url: demoOkUrl }),
          makeFact(firstLesson, 'f2', { sources: ['platform/how-tool-use-works#tool-definitions'] }),
          makeFact(firstLesson, 'f3', { sources: ['platform/how-tool-use-works#tool-definitions'] }),
        ];
        const report = runDraftPrQaOnLoadedRelease(loaded, {
          publicOnly: true,
          strictGateModes: true,
          examContractOverride: contract,
        });
        expect(
          report.blockers.filter(
            (b) =>
              b.code === 'LESSON_FACTS_DISALLOWED_URL' ||
              b.code === 'SECTION_17_EXCLUSION_VIOLATION'
          ),
          `demo-f (${scope}) should accept ${demoOkUrl}`
        ).toEqual([]);
      }

      // demo-f rejects ccar-f guide URL and unapproved outside pages in BOTH full and subset
      for (const demoBadUrl of [
        `${CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL}#page=5`,
        `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=5`,
        'https://sre.google/sre-book/unlisted-page/',
      ]) {
        const { loaded, contract } = cloneLookLockAsDemoF();
        loaded.syllabus.syllabus_scope = scope;
        const firstLesson = loaded.lessons[0].lesson;
        firstLesson.checked_facts = [
          makeFact(firstLesson, 'f1', { official_url: demoBadUrl }),
          makeFact(firstLesson, 'f2', { sources: ['platform/how-tool-use-works#tool-definitions'] }),
          makeFact(firstLesson, 'f3', { sources: ['platform/how-tool-use-works#tool-definitions'] }),
        ];
        const report = runDraftPrQaOnLoadedRelease(loaded, {
          publicOnly: true,
          strictGateModes: true,
          examContractOverride: contract,
        });
        expect(
          report.blockers.filter((b) => b.code === 'LESSON_FACTS_DISALLOWED_URL'),
          `demo-f (${scope}) must reject ${demoBadUrl}`
        ).toHaveLength(1);
      }
    }
  });

  it('derives runLessonFactsCheck knownPages from exam contract corpusManifest (never falling back to CURATED_CORPUS_MANIFEST on non-ccar-f exams)', () => {
    const demoLoaded = structuredClone(publicCcarf);
    demoLoaded.lessons = [structuredClone(publicCcarf.lessons[0])];
    demoLoaded.syllabus.syllabus_scope = 'full';
    demoLoaded.syllabus.exam_code = 'DEMO-F';
    demoLoaded.syllabus.exam_guide_version = '1.0';
    const lesson = demoLoaded.lessons[0].lesson;

    // 1. demo-f accepts its own manifest docs and rejects ccar-f-only claude-code/hooks without explicit allowedDocSlugs
    lesson.checked_facts = [
      makeFact(lesson, 'ok1', { sources: ['platform/handle-tool-calls#errors'] }),
      makeFact(lesson, 'ok2', { sources: ['exam-guide/demo-f-v1.0#page-4-details'] }),
      makeFact(lesson, 'bad_ccarf', { sources: ['claude-code/hooks#exit-code-output'] }),
    ];
    const demoFindings = runLessonFactsCheck(demoLoaded, {
      releaseMode: true,
      isActivation: false,
    });
    expect(demoFindings.map((f) => f.code)).toEqual(['LESSON_FACTS_UNKNOWN_SOURCE']);
    expect(demoFindings[0].message).toContain('claude-code/hooks#exit-code-output');

    // 2. Unregistered guide version (ccar-p 1.0) with no corpusManifest/allowedDocSlugs does NOT silently inherit ccar-f's manifest
    const unregisteredLoaded = structuredClone(demoLoaded);
    unregisteredLoaded.syllabus.exam_code = 'CCAR-P';
    unregisteredLoaded.syllabus.exam_guide_version = '1.0';
    unregisteredLoaded.lessons[0].lesson.checked_facts = [
      makeFact(unregisteredLoaded.lessons[0].lesson, 'f1', { sources: ['claude-code/hooks#exit-code-output'] }),
      makeFact(unregisteredLoaded.lessons[0].lesson, 'f2', { sources: ['agent-sdk/hooks#outputs'] }),
      makeFact(unregisteredLoaded.lessons[0].lesson, 'f3', { sources: ['platform/how-tool-use-works#sec'] }),
    ];
    const unregisteredFindings = runLessonFactsCheck(unregisteredLoaded, {
      releaseMode: true,
      isActivation: false,
    });
    expect(unregisteredFindings.map((f) => f.code)).toEqual([
      'LESSON_FACTS_UNKNOWN_SOURCE',
      'LESSON_FACTS_UNKNOWN_SOURCE',
      'LESSON_FACTS_UNKNOWN_SOURCE',
    ]);
  });
});
