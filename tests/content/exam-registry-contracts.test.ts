import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  ALL_RESERVED_EXAM_PREFIXES,
  PRODUCTION_EXAM_CODES,
  PRODUCTION_EXAM_REGISTRY,
  RESERVED_ENTITY_ID_PREFIXES,
  RESERVED_WIDGET_ID_PREFIXES,
  UnknownExamCodeError,
  examOfId,
  findReservedExamPrefix,
  getExamByLiveRowId,
  getExamRegistryEntry,
  hasExpectedEntityPrefix,
  hasExpectedWidgetPrefix,
  hasReservedExamPrefix,
  isRegisteredExamCode,
  isTestExamEnvironment,
  listProductionExams,
  listRegisteredExams,
  normalizeExamCode,
} from '@/lib/content/exam-registry';
import {
  UnknownExamContractError,
  buildTaskStatementDomainMap,
  getDefaultCcarFContract,
  getExamContract,
  hasExamContract,
  listProductionExamContracts,
} from '@/lib/content/exam-contracts';
import { SCENARIO_ARCHETYPES as EXTRACTED_SCENARIO_ARCHETYPES } from '@/lib/content/scenario-archetypes';
import {
  CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS,
  SCENARIO_ARCHETYPES as SCHEMA_SCENARIO_ARCHETYPES,
} from '@/lib/content/schemas';
import { SCENARIO_ARCHETYPES as LABELS_SCENARIO_ARCHETYPES } from '@/lib/assessments/scenario-labels';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import {
  ANTHROPIC_LOGISTICS_CHECKED_ON,
  CANONICAL_EXAM_DOMAINS,
  CCAR_F_EXAM_FORMAT,
  CCAR_F_SECTION_17_EXCLUSIONS,
} from '@/lib/course/blueprint';
import { DOMAIN_THEMES } from '@/lib/course/domain-theme';
import { EXAM_DOMAIN_PLAIN_LINES } from '@/lib/course/learner-copy';
import {
  EXAM_GUIDE_V1_2_PDF_URL,
  OUT_OF_SCOPE_SUBTREE_RULES,
} from '@/lib/lesson/official-urls';
import { CANONICAL_EXAM_GUIDE_SAMPLE_COUNT } from '@/lib/content/qa/fingerprints';
import {
  GUESSING_BANK_MAX_RATE,
  GUESSING_MOCK_EXAM_CANONICAL_ITEMS,
  GUESSING_MOCK_EXAM_MAX_CORRECT,
  GUESSING_TOPIC_TEST_MAX_CORRECT,
} from '@/lib/content/qa/guessing-check';
import { SECTION_17_EXCLUSION_PATTERNS } from '@/lib/content/qa/section17-scanner';
import {
  EDITORIAL_MIN_ITEMS_PER_TASK_STATEMENT,
  EDITORIAL_MOCK_DIFFICULTY_TARGETS,
} from '@/lib/content/qa/validator';
import { EXAM_GUIDE_DOC_SLUG } from '@/lib/content/step-sources';
import { CURATED_CORPUS_MANIFEST } from '@/lib/pinecone/corpus-manifest';
import { GOLDEN_RETRIEVAL_QUERIES } from '@/lib/pinecone/golden-queries';

const REPO_ROOT = process.cwd();
const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_INTROSPECT_TEST_ADAPTERS = process.env.INTROSPECT_TEST_ADAPTERS;
const ORIGINAL_VERCEL_ENV = process.env.VERCEL_ENV;

function setEnvVar(key: 'NODE_ENV' | 'INTROSPECT_TEST_ADAPTERS' | 'VERCEL_ENV', value: string | undefined): void {
  if (value === undefined) {
    delete (process.env as Record<string, string | undefined>)[key];
  } else {
    (process.env as Record<string, string | undefined>)[key] = value;
  }
}

function setNodeEnv(value: string | undefined): void {
  setEnvVar('NODE_ENV', value);
}

afterEach(() => {
  setEnvVar('NODE_ENV', ORIGINAL_NODE_ENV);
  setEnvVar('INTROSPECT_TEST_ADAPTERS', ORIGINAL_INTROSPECT_TEST_ADAPTERS);
  setEnvVar('VERCEL_ENV', ORIGINAL_VERCEL_ENV);
});

describe('SCENARIO_ARCHETYPES extraction (#204)', () => {
  it('lives in client-safe scenario-archetypes.ts and is re-exported identically by schemas and scenario-labels', () => {
    expect(EXTRACTED_SCENARIO_ARCHETYPES).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
    expect(SCHEMA_SCENARIO_ARCHETYPES).toBe(EXTRACTED_SCENARIO_ARCHETYPES);
    expect(LABELS_SCENARIO_ARCHETYPES).toBe(EXTRACTED_SCENARIO_ARCHETYPES);
  });
});

describe('Central exam code registry (src/lib/content/exam-registry.ts)', () => {
  it('registers all four production exams with exact rows, prefixes, names, and aliases', () => {
    expect(PRODUCTION_EXAM_CODES).toEqual(['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p']);
    expect(listProductionExams()).toEqual(PRODUCTION_EXAM_REGISTRY);
    expect(listProductionExams()).toEqual([
      {
        code: 'ccar-f',
        liveRowId: 1,
        prefixStem: null,
        idPrefix: null,
        widgetPrefix: null,
        shortName: 'Architect – Foundations',
        fullName: 'Claude Certified Architect – Foundations',
        acceptedAliases: ['CCA-F', 'CCAR-F', 'ccar-f-v1.2'],
        testOnly: false,
      },
      {
        code: 'ccdv-f',
        liveRowId: 2,
        prefixStem: 'ccdvf',
        idPrefix: 'ccdvf-',
        widgetPrefix: 'ccdvf_',
        shortName: 'Developer – Foundations',
        fullName: 'Claude Certified Developer – Foundations',
        acceptedAliases: ['CCDV-F', 'ccdv-f-v1.1'],
        testOnly: false,
      },
      {
        code: 'ccar-p',
        liveRowId: 3,
        prefixStem: 'ccarp',
        idPrefix: 'ccarp-',
        widgetPrefix: 'ccarp_',
        shortName: 'Architect – Professional',
        fullName: 'Claude Certified Architect – Professional',
        acceptedAliases: ['CCAR-P', 'ccar-p-v1.1'],
        testOnly: false,
      },
      {
        code: 'ccdv-p',
        liveRowId: 4,
        prefixStem: 'ccdvp',
        idPrefix: 'ccdvp-',
        widgetPrefix: 'ccdvp_',
        shortName: 'Developer – Professional',
        fullName: 'Claude Certified Developer – Professional',
        acceptedAliases: ['CCDV-P', 'ccdv-p-v1.0'],
        testOnly: false,
      },
    ]);
  });

  it('registers test-only demo-f when NODE_ENV === "test" or INTROSPECT_TEST_ADAPTERS === "1", and NEVER in production or Vercel preview', () => {
    setEnvVar('INTROSPECT_TEST_ADAPTERS', undefined);
    setEnvVar('VERCEL_ENV', undefined);
    expect(isTestExamEnvironment()).toBe(true);
    expect(listProductionExams().map((e) => e.code)).not.toContain('demo-f');
    expect(listRegisteredExams().map((e) => e.code)).toEqual([
      'ccar-f',
      'ccdv-f',
      'ccar-p',
      'ccdv-p',
      'demo-f',
    ]);

    const demo = getExamRegistryEntry('demo-f');
    expect(demo).toEqual({
      code: 'demo-f',
      liveRowId: 90,
      prefixStem: 'demof',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      shortName: 'Demo – Foundations',
      fullName: 'Claude Certified Demo – Foundations',
      acceptedAliases: ['DEMO-F'],
      testOnly: true,
    });
    expect(getExamByLiveRowId(90)).toEqual(demo);

    // Widened gate (#210): INTROSPECT_TEST_ADAPTERS === '1' activates demo-f in non-production dev/unset NODE_ENV
    for (const nonProdEnv of ['development', undefined] as const) {
      setNodeEnv(nonProdEnv);
      setEnvVar('VERCEL_ENV', undefined);
      setEnvVar('INTROSPECT_TEST_ADAPTERS', '1');
      expect(isTestExamEnvironment()).toBe(true);
      expect(normalizeExamCode('DEMO-F')).toBe('demo-f');
      expect(getExamRegistryEntry('demo-f').liveRowId).toBe(90);
      expect(getExamByLiveRowId(90).code).toBe('demo-f');
      expect(getExamContract('demo-f', '1.0').examCode).toBe('demo-f');
    }

    // Without NODE_ENV === 'test' or INTROSPECT_TEST_ADAPTERS === '1', demo-f is unregistered
    setEnvVar('INTROSPECT_TEST_ADAPTERS', undefined);
    for (const nonTestEnv of ['production', 'development', undefined] as const) {
      setNodeEnv(nonTestEnv);
      setEnvVar('VERCEL_ENV', undefined);
      expect(isTestExamEnvironment()).toBe(false);
      expect(listRegisteredExams().map((e) => e.code)).toEqual([
        'ccar-f',
        'ccdv-f',
        'ccar-p',
        'ccdv-p',
      ]);
      expect(() => normalizeExamCode('demo-f')).toThrow(UnknownExamCodeError);
      expect(() => normalizeExamCode('DEMO-F')).toThrow(UnknownExamCodeError);
      expect(() => getExamRegistryEntry('demo-f')).toThrow(UnknownExamCodeError);
      expect(() => getExamByLiveRowId(90)).toThrow(UnknownExamCodeError);
      expect(() => getExamContract('demo-f', '1.0')).toThrow(UnknownExamCodeError);
    }

    // Strictly OFF in NODE_ENV === 'production' or VERCEL_ENV === 'production' | 'preview', even with INTROSPECT_TEST_ADAPTERS='1'
    const forcedOffCases: Array<{
      NODE_ENV: string | undefined;
      VERCEL_ENV: string | undefined;
      INTROSPECT_TEST_ADAPTERS: string | undefined;
    }> = [
      { NODE_ENV: 'production', VERCEL_ENV: undefined, INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'test', VERCEL_ENV: 'production', INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'test', VERCEL_ENV: 'preview', INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'development', VERCEL_ENV: 'production', INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'development', VERCEL_ENV: 'preview', INTROSPECT_TEST_ADAPTERS: '1' },
    ];
    for (const envCase of forcedOffCases) {
      setEnvVar('NODE_ENV', envCase.NODE_ENV);
      setEnvVar('VERCEL_ENV', envCase.VERCEL_ENV);
      setEnvVar('INTROSPECT_TEST_ADAPTERS', envCase.INTROSPECT_TEST_ADAPTERS);
      expect(isTestExamEnvironment(), JSON.stringify(envCase)).toBe(false);
      expect(listRegisteredExams().map((e) => e.code)).not.toContain('demo-f');
      expect(() => normalizeExamCode('demo-f')).toThrow(UnknownExamCodeError);
      expect(() => getExamContract('demo-f', '1.0')).toThrow(UnknownExamCodeError);
      expect(isRegisteredExamCode('demo-f')).toBe(false);
      expect(isRegisteredExamCode('DEMO-F')).toBe(false);
    }
  });

  it('normalizes canonical codes and aliases case-insensitively with whitespace trimming', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['ccar-f', 'ccar-f'],
      ['CCAR-F', 'ccar-f'],
      ['CCA-F', 'ccar-f'],
      ['cca-f', 'ccar-f'],
      ['ccar-f-v1.2', 'ccar-f'],
      ['CCAR-F-V1.2', 'ccar-f'],
      ['  CcA-f \t\n', 'ccar-f'],
      ['  ccar-f-v1.2  ', 'ccar-f'],
      ['ccdv-f', 'ccdv-f'],
      ['CCDV-F', 'ccdv-f'],
      [' ccdv-f ', 'ccdv-f'],
      ['ccdv-f-v1.1', 'ccdv-f'],
      ['CCDV-F-V1.1', 'ccdv-f'],
      ['ccar-p', 'ccar-p'],
      ['CCAR-P', 'ccar-p'],
      ['ccar-p-v1.1', 'ccar-p'],
      ['CCAR-P-V1.1', 'ccar-p'],
      ['ccdv-p', 'ccdv-p'],
      ['CCDV-P', 'ccdv-p'],
      ['ccdv-p-v1.0', 'ccdv-p'],
      ['CCDV-P-V1.0', 'ccdv-p'],
      ['demo-f', 'demo-f'],
      ['DEMO-F', 'demo-f'],
      ['  Demo-F  ', 'demo-f'],
    ];

    for (const [input, expected] of cases) {
      expect(normalizeExamCode(input)).toBe(expected);
      expect(isRegisteredExamCode(input)).toBe(true);
    }
  });

  it('throws UnknownExamCodeError on unknown codes and never falls back to ccar-f', () => {
    const invalidInputs = [
      '',
      '   ',
      'unknown',
      'ccar',
      'ccaf',
      'cca-p',
      'ccar-f-v1.1',
      'ccar-f-v2.0',
      'ccdv-f-v1.0',
      'ccar-p-v1.0',
      'ccdv-p-v1.1',
      'demo-f-v1.0',
      'ccdvf',
      'ccdvf-',
    ];

    for (const raw of invalidInputs) {
      expect(() => normalizeExamCode(raw)).toThrow(UnknownExamCodeError);
      expect(isRegisteredExamCode(raw)).toBe(false);
    }

    expect(() => getExamByLiveRowId(0)).toThrow(UnknownExamCodeError);
    expect(() => getExamByLiveRowId(5)).toThrow(UnknownExamCodeError);
    expect(() => getExamByLiveRowId(1.5)).toThrow(UnknownExamCodeError);
    expect(getExamByLiveRowId(1).code).toBe('ccar-f');
    expect(getExamByLiveRowId(2).code).toBe('ccdv-f');
    expect(getExamByLiveRowId(3).code).toBe('ccar-p');
    expect(getExamByLiveRowId(4).code).toBe('ccdv-p');
  });

  it('classifies entity and widget IDs with examOfId and reserved prefix guards', () => {
    expect(RESERVED_ENTITY_ID_PREFIXES).toEqual(['ccdvf-', 'ccarp-', 'ccdvp-', 'demof-']);
    expect(RESERVED_WIDGET_ID_PREFIXES).toEqual(['ccdvf_', 'ccarp_', 'ccdvp_', 'demof_']);
    expect(ALL_RESERVED_EXAM_PREFIXES).toEqual([
      'ccdvf-',
      'ccdvf_',
      'ccarp-',
      'ccarp_',
      'ccdvp-',
      'ccdvp_',
      'demof-',
      'demof_',
    ]);

    // Bare ccar-f IDs
    expect(examOfId('d1')).toBe('ccar-f');
    expect(examOfId('1.1')).toBe('ccar-f');
    expect(examOfId('topic-1-1')).toBe('ccar-f');
    expect(examOfId('topic-1-1-lesson-1')).toBe('ccar-f');
    expect(examOfId('mock-exam-1')).toBe('ccar-f');
    expect(examOfId('asset_d1_t1_l1_loop_sim')).toBe('ccar-f');
    expect(examOfId('ccdvfoo')).toBe('ccar-f');

    // Prefixed production IDs
    expect(examOfId('ccdvf-d1')).toBe('ccdv-f');
    expect(examOfId('ccdvf-tt-core')).toBe('ccdv-f');
    expect(examOfId('ccdvf_request_lab')).toBe('ccdv-f');
    expect(examOfId('ccarp-d7')).toBe('ccar-p');
    expect(examOfId('ccarp_arch_diagram')).toBe('ccar-p');
    expect(examOfId('ccdvp-d8')).toBe('ccdv-p');
    expect(examOfId('ccdvp_mrq_check')).toBe('ccdv-p');

    // Prefixed test-only demo-f IDs
    expect(examOfId('demof-d8')).toBe('demo-f');
    expect(examOfId('demof-ts-1')).toBe('demo-f');
    expect(examOfId('demof_quick_check')).toBe('demo-f');

    // Empty IDs throw
    expect(() => examOfId('')).toThrow(UnknownExamCodeError);
    expect(() => examOfId('   ')).toThrow(UnknownExamCodeError);

    // Prefix expectation predicates
    expect(hasExpectedEntityPrefix('topic-1-1', 'ccar-f')).toBe(true);
    expect(hasExpectedEntityPrefix('ccdvf-topic-1', 'ccar-f')).toBe(false);
    expect(hasExpectedEntityPrefix('demof-topic-1', 'ccar-f')).toBe(false);
    expect(hasExpectedEntityPrefix('ccdvf-topic-1', 'ccdv-f')).toBe(true);
    expect(hasExpectedEntityPrefix('ccdvf_widget', 'ccdv-f')).toBe(false);
    expect(hasExpectedWidgetPrefix('asset_d1_sim', 'ccar-f')).toBe(true);
    expect(hasExpectedWidgetPrefix('ccdvf_widget', 'ccar-f')).toBe(false);
    expect(hasExpectedWidgetPrefix('ccdvf_widget', 'ccdv-f')).toBe(true);
    expect(hasExpectedWidgetPrefix('ccdvf-widget', 'ccdv-f')).toBe(false);

    // Outside test env: demof- / demof_ throw on examOfId AND still register as reserved prefixes
    setNodeEnv('production');
    expect(() => examOfId('demof-d1')).toThrow(UnknownExamCodeError);
    expect(() => examOfId('demof_quick_check')).toThrow(UnknownExamCodeError);
    expect(findReservedExamPrefix('demof-d1')).toBe('demof-');
    expect(findReservedExamPrefix('demof_quick_check')).toBe('demof_');
    expect(hasReservedExamPrefix('demof-d1')).toBe(true);
    expect(hasExpectedEntityPrefix('demof-d1', 'ccar-f')).toBe(false);
    expect(hasExpectedWidgetPrefix('demof_quick_check', 'ccar-f')).toBe(false);
  });
});

describe("Server-only versioned exam contracts — ('ccar-f', '1.2') verbatim verification", () => {
  it("resolves ('ccar-f', '1.2') via canonical code, aliases, and default helper", () => {
    const contract = getExamContract('ccar-f', '1.2');
    expect(getExamContract('CCAR-F', '1.2')).toBe(contract);
    expect(getExamContract('CCA-F', '1.2')).toBe(contract);
    expect(getExamContract('ccar-f-v1.2', '1.2')).toBe(contract);
    expect(getExamContract('  cca-f ', ' 1.2 ')).toBe(contract);
    expect(getDefaultCcarFContract()).toBe(contract);
    expect(hasExamContract('ccar-f', '1.2')).toBe(true);
  });

  it('matches every Architect Foundations identity, guide, domain, and Task Statement value verbatim', () => {
    const c = getExamContract('ccar-f', '1.2');

    // Identity & guide
    expect(c.examCode).toBe('ccar-f');
    expect(c.guideVersion).toBe('1.2');
    expect(c.aliases).toEqual(['CCA-F', 'CCAR-F', 'ccar-f-v1.2']);
    expect(c.idPrefix).toBeNull();
    expect(c.widgetPrefix).toBeNull();
    expect(c.liveRowId).toBe(1);
    expect(c.fullName).toBe(CCAR_F_EXAM_FORMAT.examName);
    expect(c.fullName).toBe('Claude Certified Architect – Foundations');
    expect(c.shortName).toBe('Architect – Foundations');
    expect(c.blueprintLabel).toBe('CCAR-F v1.2');
    expect(c.homeDescription).toBe(
      'Plan how agents, tools and Claude Code fit together. Starts from zero.'
    );
    expect(c.prerequisiteExamCode).toBeNull();
    expect(c.guestLessonId).toBe(GUEST_LESSON_ID);
    expect(c.guestLessonId).toBe('topic-1-1-lesson-1');
    expect(c.testOnly).toBe(false);

    expect(c.guide).toEqual({
      version: CCAR_F_EXAM_FORMAT.examGuideVersion,
      url: EXAM_GUIDE_V1_2_PDF_URL,
      docSlug: EXAM_GUIDE_DOC_SLUG,
      checkedDate: '2026-12-27',
    });
    expect(c.guide.checkedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ANTHROPIC_LOGISTICS_CHECKED_ON).toBe('December 27, 2026');

    // 5 Exam Domains, weights sum to 100, exact codes, titles, plain labels, planned topics & ranges
    expect(c.courseSummary).toBe('Interactive preparation course covering all five exam areas.');
    expect(c.examDomains).toHaveLength(5);
    expect(c.examDomains.reduce((sum, d) => sum + d.weightPercent, 0)).toBe(100);
    expect(c.examDomains.reduce((sum, d) => sum + d.plannedTopicCount, 0)).toBe(
      c.inventory.topics
    );
    expect(c.examDomains).toMatchObject(
      CANONICAL_EXAM_DOMAINS.map((d) => ({
        domainId: d.domainId,
        code: d.code,
        title: d.title,
        weightPercent: d.weightPercent,
        plainLabel: EXAM_DOMAIN_PLAIN_LINES[d.domainId],
        plainLine: EXAM_DOMAIN_PLAIN_LINES[d.domainId],
        displayOrder: d.displayOrder,
        plannedTopicCount: d.plannedTopicCount,
        taskStatementRange: d.taskStatementRange,
      }))
    );

    // Architect Foundations preserves its 4 planned Mock Exam slots and mock-exam-1 cold baseline
    expect(c.plannedMocks).toHaveLength(4);
    expect(c.plannedMocks.map((m) => [m.formId, m.stableFormId, m.title, m.displayOrder])).toEqual([
      ['mock-exam-1', 'mock-exam-1', 'Mock exam 1', 1],
      ['mock-exam-2', 'mock-exam-2', 'Mock exam 2', 2],
      ['mock-exam-3', 'mock-exam-3', 'Mock exam 3', 3],
      ['mock-exam-4', 'mock-exam-4', 'Mock exam 4', 4],
    ]);
    for (const mock of c.plannedMocks) {
      expect(mock.timeLimitSeconds).toBe(7200);
      expect(mock.scenarioCount).toBe(4);
      expect(mock.itemCount).toBe(60);
      expect(mock.description.length).toBeGreaterThan(0);
    }
    expect(c.coldBaselineFormIds).toEqual(['mock-exam-1']);

    // All 30 canonical Task Statements matching content/syllabus.yaml verbatim
    const syllabusRaw = parseYaml(
      fs.readFileSync(path.join(REPO_ROOT, 'content/syllabus.yaml'), 'utf8')
    ) as {
      task_statements: Array<{
        task_statement_id: string;
        domain_id: string;
        title: string;
        display_order: number;
        is_v1_2_addition: boolean;
      }>;
    };

    expect(c.taskStatements).toHaveLength(30);
    expect(c.taskStatements.map((ts) => ts.taskStatementId)).toEqual([
      ...CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS,
    ]);
    expect(c.taskStatements).toEqual(
      syllabusRaw.task_statements.map((ts) => ({
        taskStatementId: ts.task_statement_id,
        domainId: ts.domain_id,
        title: ts.title,
        displayOrder: ts.display_order,
        isV12Addition: ts.is_v1_2_addition,
      }))
    );
    for (const ts of c.taskStatements) {
      expect(ts.learner_label).toBeUndefined();
    }

    const tsDomainMap = buildTaskStatementDomainMap(c);
    expect(tsDomainMap.size).toBe(30);
    expect(tsDomainMap.get('1.1')).toBe('d1');
    expect(tsDomainMap.get('5.6')).toBe('d5');
  });

  it('matches inventory, mock shape, fee, cognitive mix, per-skill floor, and legacy guessing caps verbatim', () => {
    const c = getExamContract('ccar-f', '1.2');

    expect(c.inventory).toEqual({
      examDomains: 5,
      taskStatements: CCAR_F_EXAM_FORMAT.totalTaskStatements,
      topics: 19,
      lessons: 38,
      topicTests: 22,
      topicTestItems: 162,
      requiredMidEndSplitTopicIds: ['topic-1-2', 'topic-3-1', 'topic-4-2'],
    });

    expect(c.mockShape).toEqual({
      mockExams: 4,
      questionsPerMock: CCAR_F_EXAM_FORMAT.scoredQuestions,
      scoredQuestionsPerMock: CCAR_F_EXAM_FORMAT.scoredQuestions,
      timeLimitMinutes: CCAR_F_EXAM_FORMAT.timeLimitMinutes,
      passMark: 720,
      maxScaledScore: 1000,
      scenariosEnabled: true,
      scenariosPerMock: 4,
      itemsPerScenario: 15,
      totalMockItems: 240,
      domainSplit: {
        d1: 16,
        d2: 11,
        d3: 12,
        d4: 12,
        d5: 9,
      },
      allowsMultipleResponse: false,
      requiredTaskStatementsPerMock: ['3.1', '3.6', '5.1'],
    });

    expect(c.feeUsd).toBe(CCAR_F_EXAM_FORMAT.feeUsd);
    expect(c.feeUsd).toBe(125);

    expect(c.cognitiveMix).toEqual(EDITORIAL_MOCK_DIFFICULTY_TARGETS);
    expect(
      c.cognitiveMix.foundational + c.cognitiveMix.applied + c.cognitiveMix.architectural
    ).toBeCloseTo(1.0, 10);

    expect(c.minGradedItemsPerTaskStatement).toBe(EDITORIAL_MIN_ITEMS_PER_TASK_STATEMENT);
    expect(c.minGradedItemsPerTaskStatement).toBe(4);

    expect(c.guessingCap).toEqual({
      kind: 'legacy_ccar_f',
      topicTestMaxCorrect: GUESSING_TOPIC_TEST_MAX_CORRECT,
      mockExamMaxCorrect: GUESSING_MOCK_EXAM_MAX_CORRECT,
      mockExamCanonicalItems: GUESSING_MOCK_EXAM_CANONICAL_ITEMS,
      mockExamSmallerFormMaxRate:
        GUESSING_MOCK_EXAM_MAX_CORRECT / GUESSING_MOCK_EXAM_CANONICAL_ITEMS,
      bankAndLessonSetMaxRate: GUESSING_BANK_MAX_RATE,
    });
  });

  it('matches all three off-limits policy lists, all 47 doc slugs, fingerprint count, and all 30 golden queries verbatim', () => {
    const c = getExamContract('ccar-f', '1.2');

    // Off-limits policy (3 explicit lists)
    expect(c.offLimitsPolicy.requireNonEmptySyllabusOutOfScopeRules).toBe(true);
    expect(c.offLimitsPolicy.showsNotOnExamSection).toBe(true);

    // 1. Content-scanner patterns (8 rules)
    expect(c.offLimitsPolicy.contentScannerPatterns).toHaveLength(8);
    expect(
      c.offLimitsPolicy.contentScannerPatterns.map((r) => ({
        ruleId: r.ruleId,
        reason: r.reason,
        source: r.pattern.source,
        flags: r.pattern.flags,
      }))
    ).toEqual(
      SECTION_17_EXCLUSION_PATTERNS.map((r) => ({
        ruleId: r.ruleId,
        reason: r.reason,
        source: r.pattern.source,
        flags: r.pattern.flags,
      }))
    );

    // 2. Exam-scoped URL-subtree rules (8 ccar-f rules in contract; global Part 1 keeps only authored_content_forbidden after #211)
    expect(OUT_OF_SCOPE_SUBTREE_RULES.map((r) => r.ruleId)).toEqual([
      'authored_content_forbidden',
    ]);
    expect(c.offLimitsPolicy.excludedUrlSubtreeRules).toHaveLength(8);
    expect(
      c.offLimitsPolicy.excludedUrlSubtreeRules.some(
        (r) => r.ruleId === 'authored_content_forbidden'
      )
    ).toBe(false);
    expect(c.offLimitsPolicy.excludedUrlSubtreeRules.map((r) => r.ruleId)).toEqual([
      'sec17_third_party_cloud_providers',
      'sec17_voice_and_audio',
      'sec17_admin_enterprise_iam_sso_billing',
      'sec17_non_ccaf_exams',
      'sec17_streaming_and_sse',
      'sec17_vision_multimodal_computer_use',
      'sec17_embeddings_and_finetuning',
      'sec17_remote_mcp_hosting',
    ]);

    // 3. About-the-exam exclusion items (7 UI items)
    expect(c.offLimitsPolicy.aboutExamExclusions).toHaveLength(7);
    expect(c.offLimitsPolicy.aboutExamExclusions).toEqual(CCAR_F_SECTION_17_EXCLUSIONS);

    // 47 allowed documentation slugs
    expect(c.allowedDocSlugs).toHaveLength(47);
    expect(c.allowedDocSlugs).toEqual(CURATED_CORPUS_MANIFEST.map((e) => e.docSlug));

    // Sample-question fingerprint count (integer only; zero private fingerprint values in public source)
    expect(c.sampleFingerprintCount).toBe(CANONICAL_EXAM_GUIDE_SAMPLE_COUNT);
    expect(c.sampleFingerprintCount).toBe(12);
    const contractsSource = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/content/exam-contracts.ts'),
      'utf8'
    );
    expect(contractsSource).not.toMatch(/[a-f0-9]{64}/);
    expect(contractsSource).not.toMatch(/stem_sha256|full_text_sha256|shingle_hashes/);

    // 30 golden retrieval evaluation queries
    expect(c.goldenRetrievalQueries).toHaveLength(30);
    expect(c.goldenRetrievalQueries).toEqual(GOLDEN_RETRIEVAL_QUERIES);
  });
});

describe("Server-only versioned exam contracts — test-only ('demo-f', '1.0') & unknown throws", () => {
  it("registers ('demo-f', '1.0') in test env with all pinned values and excludes it from listProductionExamContracts()", () => {
    const production = listProductionExamContracts();
    expect(production.map((c) => `${c.examCode}@${c.guideVersion}`)).toEqual([
      'ccar-f@1.2',
      'ccdv-f@1.1',
      'ccar-p@1.1',
      'ccdv-p@1.0',
    ]);
    expect(production.some((c) => c.examCode === 'demo-f')).toBe(false);

    const demo = getExamContract('demo-f', '1.0');
    expect(getExamContract('DEMO-F', '1.0')).toBe(demo);
    expect(hasExamContract('demo-f', '1.0')).toBe(true);

    // Identity
    expect(demo.examCode).toBe('demo-f');
    expect(demo.guideVersion).toBe('1.0');
    expect(demo.aliases).toEqual(['DEMO-F']);
    expect(demo.idPrefix).toBe('demof-');
    expect(demo.widgetPrefix).toBe('demof_');
    expect(demo.liveRowId).toBe(90);
    expect(demo.fullName).toBe('Claude Certified Demo – Foundations');
    expect(demo.shortName).toBe('Demo – Foundations');
    expect(demo.blueprintLabel).toBe('DEMO-F v1.0');
    expect(demo.homeDescription).toBe(
      'Build and test apps in the sample course. Starts from zero.'
    );
    expect(demo.prerequisiteExamCode).toBeNull();
    expect(demo.guestLessonId).toBe('topic-1-1-lesson-1');
    expect(demo.guide.docSlug).toBe('exam-guide/demo-f-v1.0');
    expect(demo.guide.checkedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(demo.testOnly).toBe(true);

    // 8 Exam Domains summing to 100
    expect(demo.courseSummary).toBe(
      'Interactive preparation course for Claude Certified Demo – Foundations.'
    );
    expect(demo.plannedMocks).toEqual([]);
    expect(demo.coldBaselineFormIds).toEqual([]);
    expect(demo.examDomains).toHaveLength(8);
    expect(demo.examDomains.map((d) => d.code)).toEqual([
      'D1',
      'D2',
      'D3',
      'D4',
      'D5',
      'D6',
      'D7',
      'D8',
    ]);
    expect(demo.examDomains.map((d) => d.plannedTopicCount)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    for (const d of demo.examDomains) {
      expect(d.taskStatementRange).toBeUndefined();
      expect(typeof d.plainLabel).toBe('string');
      expect(d.plainLabel.trim().length).toBeGreaterThan(0);
      expect(d.plainLabel).not.toMatch(/[\r\n]/);
    }
    expect(demo.examDomains.map((d) => d.domainId)).toEqual([
      'demof-d1',
      'demof-d2',
      'demof-d3',
      'demof-d4',
      'demof-d5',
      'demof-d6',
      'demof-d7',
      'demof-d8',
    ]);
    expect(demo.examDomains.map((d) => d.weightPercent)).toEqual([14, 12, 14, 12, 12, 12, 12, 12]);
    expect(demo.examDomains.reduce((sum, d) => sum + d.weightPercent, 0)).toBe(100);

    // 8 prefixed Task Statements, one per domain, each with non-empty single-line learner_label
    expect(demo.taskStatements).toHaveLength(8);
    expect(demo.taskStatements.map((ts) => ts.taskStatementId)).toEqual([
      'demof-ts-1',
      'demof-ts-2',
      'demof-ts-3',
      'demof-ts-4',
      'demof-ts-5',
      'demof-ts-6',
      'demof-ts-7',
      'demof-ts-8',
    ]);
    expect(demo.taskStatements.map((ts) => ts.domainId)).toEqual(
      demo.examDomains.map((d) => d.domainId)
    );
    for (const ts of demo.taskStatements) {
      expect(typeof ts.learner_label).toBe('string');
      expect(ts.learner_label!.trim().length).toBeGreaterThan(0);
      expect(ts.learner_label).not.toMatch(/[\r\n]/);
    }

    // Flat 70-question Mock Exam shape with MRQ enabled
    expect(demo.mockShape.scenariosEnabled).toBe(false);
    expect(demo.mockShape.scenariosPerMock).toBeNull();
    expect(demo.mockShape.itemsPerScenario).toBeNull();
    expect(demo.mockShape.mockExams).toBe(2);
    expect(demo.mockShape.questionsPerMock).toBe(70);
    expect(demo.mockShape.scoredQuestionsPerMock).toBe(60);
    expect(demo.mockShape.timeLimitMinutes).toBe(120);
    expect(demo.mockShape.passMark).toBe(720);
    expect(demo.mockShape.maxScaledScore).toBe(1000);
    expect(demo.mockShape.totalMockItems).toBe(140);
    expect(demo.mockShape.allowsMultipleResponse).toBe(true);
    expect(demo.mockShape.requiredTaskStatementsPerMock).toEqual([]);
    expect(
      Object.values(demo.mockShape.domainSplit).reduce((sum, count) => sum + count, 0)
    ).toBe(70);
    expect(Object.keys(demo.mockShape.domainSplit).sort()).toEqual(
      demo.examDomains.map((d) => d.domainId).sort()
    );

    // Fee, rate-based guessing cap, empty off-limits policy, sampleFingerprintCount
    expect(demo.feeUsd).toBe(125);
    expect(demo.inventory.requiredMidEndSplitTopicIds).toEqual([]);
    expect(demo.guessingCap).toEqual({
      kind: 'rate_based',
      singleAnswerFormMaxRate: 0.3,
      singleAnswerFormRounding: 'ceil',
      singleAnswerBankMaxRate: 0.3,
      multipleResponseCap: {
        averageLuckMultiplier: 1.2,
        rounding: 'ceil',
      },
    });
    expect(demo.offLimitsPolicy).toEqual({
      requireNonEmptySyllabusOutOfScopeRules: false,
      showsNotOnExamSection: false,
      contentScannerPatterns: [],
      excludedUrlSubtreeRules: [],
      aboutExamExclusions: [],
    });
    expect(demo.sampleFingerprintCount).toBe(3);
    expect(demo.allowedDocSlugs).toEqual([
      'exam-guide/demo-f-v1.0',
      'agent-sdk/agent-loop',
      'agent-sdk/overview',
      'anthropic-research/building-effective-agents',
      'platform/handle-tool-calls',
      'platform/handling-stop-reasons',
      'platform/how-tool-use-works',
    ]);
    expect(demo.allowedDocSlugs).not.toContain('exam-guide/ccar-f-v1.2');
    expect(demo.allowedDocSlugs).not.toContain('claude-code/hooks');
    expect(demo.goldenRetrievalQueries.length).toBeGreaterThan(0);
  });

  it("rejects ('demo-f', '1.0') outside NODE_ENV === 'test' and throws on unregistered pairs", () => {
    // A registered production code with another guide version must throw
    expect(() => getExamContract('ccdv-f', '1.0')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('ccar-p', '1.0')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('ccdv-p', '1.1')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('ccar-f', '1.1')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('ccar-f', '2.0')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('ccar-f', '')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('demo-f', '2.0')).toThrow(UnknownExamContractError);
    expect(() => getExamContract('unknown-exam', '1.0')).toThrow(UnknownExamCodeError);
    expect(hasExamContract('ccdv-f', '1.1')).toBe(true);
    expect(hasExamContract('ccdv-f', '1.0')).toBe(false);
    expect(hasExamContract('ccar-p', '1.1')).toBe(true);
    expect(hasExamContract('ccar-p', '1.0')).toBe(false);
    expect(hasExamContract('ccdv-p', '1.0')).toBe(true);
    expect(hasExamContract('ccdv-p', '1.1')).toBe(false);
    expect(hasExamContract('ccar-f', '9.9')).toBe(false);

    // Outside test env, demo-f throws UnknownExamCodeError and production list stays identical
    setNodeEnv('production');
    expect(() => getExamContract('demo-f', '1.0')).toThrow(UnknownExamCodeError);
    expect(() => getExamContract('DEMO-F', '1.0')).toThrow(UnknownExamCodeError);
    expect(hasExamContract('demo-f', '1.0')).toBe(false);
    expect(listProductionExamContracts().map((c) => `${c.examCode}@${c.guideVersion}`)).toEqual([
      'ccar-f@1.2',
      'ccdv-f@1.1',
      'ccar-p@1.1',
      'ccdv-p@1.0',
    ]);
  });
});
