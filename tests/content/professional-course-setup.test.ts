import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { defaultGuideVersionForExam, getExamContract } from '@/lib/content/exam-contracts';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { evaluateReleaseGates } from '@/lib/content/qa/release-gates';
import type { ReleaseProfile } from '@/lib/content/qa/types';
import { validateContentRelease } from '@/lib/content/qa/validator';
import { selectStepSources, summarizeStepSources } from '@/lib/content/step-sources';
import {
  buildProfessionalFixtureChunks,
  professionalNamespace,
  professionalSearchDeps,
} from '../helpers/professional-corpus-fixture';
import { PROFESSIONAL_EXAM_SPECS } from '../helpers/professional-exam-specs';

/** These load and check a whole Course, which takes longer than the default limit on a busy machine. */
const WHOLE_COURSE_TIMEOUT_MS = 120_000;

describe.each(PROFESSIONAL_EXAM_SPECS)('$shortName Course setup (#256, #275)', (spec) => {
  const { examCode, idPrefix } = spec;
  const contract = getExamContract(examCode, spec.guideVersion);
  const courseDir = `content/courses/${examCode}`;
  const readText = (file: string) => fs.readFileSync(path.resolve(courseDir, file), 'utf8');
  const readYaml = <T = Record<string, unknown>>(file: string) => parseYaml(readText(file)) as T;
  const mockIds = [`${idPrefix}mock-1`, `${idPrefix}mock-2`] as const;
  const mockSplit = (mock: 0 | 1) =>
    Object.fromEntries(spec.domains.map((d) => [d[0], d[5 + mock] as number]));

  describe('contract', () => {
    it('has the identity, guide and prices of the spec', () => {
      expect(contract).toMatchObject({
        examCode,
        guideVersion: spec.guideVersion,
        aliases: spec.aliases,
        idPrefix,
        widgetPrefix: spec.widgetPrefix,
        liveRowId: spec.liveRowId,
        fullName: `Claude Certified ${spec.shortName}`,
        shortName: spec.shortName,
        blueprintLabel: `${examCode.toUpperCase()} v${spec.guideVersion}`,
        homeDescription: spec.homeDescription,
        prerequisiteExamCode: spec.prerequisiteExamCode,
        guestLessonId: spec.guestLessonId,
        feeUsd: 175,
        unscoredQuestions: 10,
        minGradedItemsPerTaskStatement: 4,
        testOnly: false,
        sampleFingerprintCount: 3,
      });
      expect(contract.guide).toMatchObject({
        version: spec.guideVersion,
        url: spec.guideUrl,
        docSlug: `exam-guide/${examCode}-v${spec.guideVersion}`,
      });
      expect(defaultGuideVersionForExam(examCode)).toBe(spec.guideVersion);
      for (const alias of spec.aliases) expect(normalizeExamCode(alias)).toBe(examCode);
    });

    it('has every Exam Domain and Task Statement of the guide with its plain label', () => {
      expect(
        contract.examDomains.map((d) => [
          d.domainId,
          d.title,
          d.weightPercent,
          d.barLabel,
          d.plainLabel,
          contract.mockShape.domainSplitByFormId?.[mockIds[0]][d.domainId],
          contract.mockShape.domainSplitByFormId?.[mockIds[1]][d.domainId],
        ])
      ).toEqual(spec.domains);
      expect(contract.examDomains.reduce((sum, d) => sum + d.weightPercent, 0)).toBe(100);
      expect(
        contract.taskStatements.map((t) => [
          t.taskStatementId,
          t.domainId,
          t.title,
          t.learner_label,
        ])
      ).toEqual(spec.skills);
      for (const d of contract.examDomains) {
        expect(d.plannedTopicCount, d.domainId).toBe(
          spec.topics.filter((t) => t.domainId === d.domainId).length
        );
      }
    });

    it('has the inventory, Mock Exam shape and guessing caps of the spec', () => {
      expect(contract.inventory).toEqual({
        examDomains: spec.domains.length,
        taskStatements: spec.skills.length,
        topics: spec.topics.length,
        lessons: spec.lessons,
        topicTests: spec.topics.length,
        topicTestItems: spec.topicTestItems,
        requiredMidEndSplitTopicIds: [],
      });
      expect(contract.mockShape).toMatchObject({
        mockExams: 2,
        questionsPerMock: 70,
        scoredQuestionsPerMock: 60,
        timeLimitMinutes: 120,
        passMark: 720,
        maxScaledScore: 1000,
        scenariosEnabled: false,
        totalMockItems: 140,
        domainSplit: mockSplit(0),
        domainSplitByFormId: { [mockIds[0]]: mockSplit(0), [mockIds[1]]: mockSplit(1) },
        minMockItemsPerTaskStatement: 3,
        allowsMultipleResponse: spec.multipleResponseCap !== null,
      });
      for (const mock of [0, 1] as const) {
        expect(Object.values(mockSplit(mock)).reduce((a, b) => a + b, 0)).toBe(70);
      }
      expect(contract.guessingCap).toEqual({
        kind: 'rate_based',
        singleAnswerFormMaxRate: 0.3,
        singleAnswerFormRounding: 'ceil',
        singleAnswerBankMaxRate: 0.3,
        multipleResponseCap: spec.multipleResponseCap,
      });
    });

    it('lists the pages of the Topics after the guide, with one block per Topic in study order', () => {
      expect(contract.topicSources?.map((t) => t.topicId)).toEqual(spec.topics.map((t) => t.id));
      const pages = new Set(contract.topicSources?.flatMap((t) => t.docSlugs));
      expect(contract.allowedDocSlugs[0]).toBe(contract.guide.docSlug);
      expect([...contract.allowedDocSlugs.slice(1)].sort()).toEqual([...pages].sort());
      expect(contract.corpusManifest.map((d) => d.docSlug)).toEqual(contract.allowedDocSlugs);
    });
  });

  describe('public Course folder', () => {
    it('agrees with the contract, keeps guide order on screen and study order apart', () => {
      const syllabus = readYaml<{
        exam_code: string;
        exam_guide_version: string;
        exam_domains: Array<{ domain_id: string; title: string; weight_percent: number }>;
        task_statements: Array<Record<string, unknown>>;
        topics: Array<{
          topic_id: string;
          domain_id: string;
          title: string;
          summary: string;
          task_statement_ids: string[];
        }>;
        topic_study_order: string[];
        out_of_scope_rules: unknown[];
      }>('syllabus.yaml');
      expect(normalizeExamCode(syllabus.exam_code)).toBe(examCode);
      expect(syllabus.exam_guide_version).toBe(spec.guideVersion);
      expect(
        syllabus.exam_domains.map((d) => [d.domain_id, d.title, d.weight_percent])
      ).toEqual(spec.domains.map(([id, title, weight]) => [id, title, weight]));
      expect(
        syllabus.task_statements.map((t) => [t.task_statement_id, t.domain_id, t.title])
      ).toEqual(spec.skills.map(([id, domainId, title]) => [id, domainId, title]));
      for (const t of syllabus.task_statements) {
        expect(String(t.description ?? '').trim(), String(t.task_statement_id)).not.toBe('');
      }
      // Plain labels are server-only, so the public file never repeats them.
      expect(syllabus.task_statements.some((t) => 'learner_label' in t)).toBe(false);
      expect(syllabus.out_of_scope_rules).toEqual([]);

      expect(syllabus.topic_study_order).toEqual(spec.topics.map((t) => t.id));
      const byId = new Map(syllabus.topics.map((t) => [t.topic_id, t]));
      expect(byId.size).toBe(spec.topics.length);
      for (const topic of spec.topics) {
        const found = byId.get(topic.id);
        expect(found, topic.id).toMatchObject({ domain_id: topic.domainId, title: topic.title });
        expect([...found!.task_statement_ids].sort(), topic.id).toEqual([...topic.skills].sort());
        // The tickets write about the owner as "he", but the Course talks to the Learner.
        expect(found!.summary, topic.id).not.toMatch(/\b(he|his|him)\b/i);
      }
      const domainOrder = syllabus.topics.map((t) => t.domain_id);
      expect(domainOrder).toEqual([...domainOrder].sort());
      // Every skill is taught somewhere.
      expect([...new Set(spec.topics.flatMap((t) => t.skills))].sort()).toEqual(
        spec.skills.map(([id]) => id).sort()
      );
    });

    it('has one Lesson folder, one asset folder and one marked spot per Topic in every shared list', () => {
      expect(readYaml('release-manifest.yaml')).toMatchObject({
        pinecone_namespace: professionalNamespace(examCode),
      });
      const topicIds = spec.topics.map((t) => t.id).sort();
      for (const kind of ['lessons', 'assets']) {
        expect(fs.readdirSync(path.resolve(courseDir, kind)).sort()).toEqual(topicIds);
      }
      const sharedLists: Array<[string, string, number]> = [
        ['release-manifest.yaml', readText('release-manifest.yaml'), 2],
        ['exam-words.yaml', readText('exam-words.yaml'), 1],
        ['guide-differences.yaml', readText('guide-differences.yaml'), 1],
        ['shared-lessons.yaml', readText('shared-lessons.yaml'), 1],
        ...[`src/lib/content/${examCode}-contract.ts`, 'tests/helpers/course-registry.ts'].map(
          (file): [string, string, number] => [
            file,
            fs.readFileSync(path.resolve(file), 'utf8'),
            file.startsWith('tests/') ? 2 : 1,
          ]
        ),
      ];
      for (const [file, text, count] of sharedLists) {
        spec.topics.forEach(({ id, ticket }, i) => {
          const begins = [...text.matchAll(new RegExp(`BEGIN Topic ${i + 1}: ${id} .*#${ticket}\\)`, 'g'))];
          const ends = [...text.matchAll(new RegExp(`END Topic ${i + 1}: ${id}$`, 'gm'))];
          expect([begins.length, ends.length], `${file} ${id}`).toEqual([count, count]);
        });
      }
    });

    it('passes public-only validation', async () => {
      const report = await validateContentRelease({
        publicDir: courseDir,
        publicOnly: true,
        exam: examCode,
      });
      expect(report.blockers).toEqual([]);
      expect(report.ok).toBe(true);
    }, WHOLE_COURSE_TIMEOUT_MS);
  });

  describe('release gates', () => {
    const load = () => loadContentRelease({ dir: courseDir, requireApprovals: false });

    async function gateCodes(loaded: LoadedContentRelease, releaseProfile: ReleaseProfile) {
      const { chunks } = await buildProfessionalFixtureChunks(examCode);
      const namespace = professionalNamespace(examCode);
      const report = await evaluateReleaseGates({
        loaded,
        namespace,
        releaseProfile,
        pineconeAdapter: professionalSearchDeps(examCode, chunks).adapter,
        enforceLatencyGate: false,
        stepSources: async (index) =>
          summarizeStepSources(
            await selectStepSources(
              loaded.lessons.map((l) => l.sharedCopy?.effectiveLesson ?? l.lesson),
              namespace,
              index,
              { examCode, guideVersion: spec.guideVersion, contract }
            )
          ),
      });
      return report.blockers;
    }

    it('skips every inventory count while the Course is hidden and requires them all to open it', async () => {
      const loaded = await load();
      const hidden = await gateCodes(loaded, 'hidden_course');
      // Approvals live in the private repo, so every Lesson lacks one here. Nothing else may block.
      expect(hidden.filter((b) => b.code !== 'GATE2_MISSING_APPROVAL')).toEqual([]);

      const full = new Set((await gateCodes(loaded, 'full_course')).map((b) => b.code));
      // Topics arrive one at a time, so these two hold until the last Lesson is in.
      const allLessonsIn = loaded.lessons.length === contract.inventory.lessons;
      for (const code of ['GATE1_LESSON_COUNT_MISMATCH', 'GATE1_TOPIC_MISSING_LESSON']) {
        expect(full.has(code), code).toBe(!allLessonsIn);
      }
      for (const code of [
        'GATE1_TOPIC_MISSING_END_TEST',
        'GATE1_TOPIC_TEST_COUNT_MISMATCH',
        'GATE1_MOCK_EXAM_COUNT_MISMATCH',
        'GATE1_MOCK_TASK_STATEMENT_BELOW_FLOOR',
      ]) {
        expect(full, code).toContain(code);
      }
    }, WHOLE_COURSE_TIMEOUT_MS);

    it('checks each Mock Exam against its own split, and 3 questions per skill over both', async () => {
      const loaded = await load();
      const skillsOf = (domainId: string) =>
        spec.skills.filter(([, owner]) => owner === domainId).map(([id]) => id);
      // One running index per area over both forms spreads the questions evenly over its skills.
      const used: Record<string, number> = {};
      const buildMock = (mock: 0 | 1) => ({
        form_id: mockIds[mock],
        time_limit_seconds: 7200,
        items: Object.entries(mockSplit(mock)).flatMap(([domainId, count]) =>
          Array.from({ length: count }, () => {
            const n = (used[domainId] = (used[domainId] ?? -1) + 1);
            const skills = skillsOf(domainId);
            const itemId = `${idPrefix}q-${mock}-${domainId}-${n}`;
            return {
              item_id: itemId,
              content_version: 1,
              primary_task_statement_id: skills[n % skills.length],
              secondary_task_statement_ids: [],
              difficulty: 'applied',
              stem_markdown: `Made-up stem ${itemId}`,
              source_refs: [],
              status: 'active',
              options: [],
              answer_key: {
                correct_option_id: 'a',
                per_option_rationales: {},
                explanation_summary: '',
                grading_source_refs: [],
              },
            };
          })
        ),
      });
      const mockCodes = async (mockExams: unknown[]) =>
        (
          await gateCodes(
            { ...loaded, mockExams } as unknown as LoadedContentRelease,
            'full_course'
          )
        ).filter((b) =>
          ['GATE1_MOCK_DOMAIN_SPLIT_MISMATCH', 'GATE1_MOCK_TASK_STATEMENT_BELOW_FLOOR'].includes(
            b.code
          )
        );

      const [mock1, mock2] = [buildMock(0), buildMock(1)];
      expect(await mockCodes([mock1, mock2])).toEqual([]);

      // The two forms have different splits, so swapping their questions fails both.
      const swapped = await mockCodes([
        { ...mock1, items: mock2.items },
        { ...mock2, items: mock1.items },
      ]);
      expect(swapped.map((b) => [b.code, b.targetId])).toEqual(
        mockIds.map((id) => ['GATE1_MOCK_DOMAIN_SPLIT_MISMATCH', id])
      );

      // Moving one skill's questions to its neighbor keeps the split but breaks the floor.
      const [first, second] = skillsOf(spec.domains[0][0]);
      const starved = [mock1, mock2].map((mock) => ({
        ...mock,
        items: mock.items.map((item) =>
          item.primary_task_statement_id === first
            ? { ...item, primary_task_statement_id: second }
            : item
        ),
      }));
      const floor = await mockCodes(starved);
      expect(floor.map((b) => b.code)).toEqual(['GATE1_MOCK_TASK_STATEMENT_BELOW_FLOOR']);
      expect(floor[0].message).toContain(`${first}=0`);
    }, WHOLE_COURSE_TIMEOUT_MS);
  });
});
