import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type { AttemptResultsDTO } from '@/lib/assessments/types';
import { getExamContract } from '@/lib/content/exam-contracts';
import { computeTopRecurringGapCluster } from '@/lib/debrief/mock-triage';
import { computeDomainMasteryBand } from '@/lib/mastery/engine';
import type { LearnerMasterySnapshot, TopicMasteryDTO } from '@/lib/mastery/types';
import { recordMockResultAndReviewFlagsInTx } from '@/lib/mocks/review-flags';
import { buildMockReadinessGaps } from '@/lib/mocks/service';

type Slots = [correct: number, covered: number, required: number];

function detailForDomainOne(topics: Slots[]): string | undefined {
  const domain = computeDomainMasteryBand({
    domainId: 'd1',
    title: 'Agentic Architecture & Orchestration',
    displayOrder: 1,
    constituentTopics: topics.map(
      ([correctSlots, coveredSlots, requiredSlots], i) =>
        ({ topicId: `topic-1-${i + 1}`, correctSlots, coveredSlots, requiredSlots }) as TopicMasteryDTO
    ),
  });
  const snapshot = {
    topicsById: {},
    domainsById: { d1: domain },
  } as unknown as LearnerMasterySnapshot;
  return buildMockReadinessGaps({
    outline: null,
    masterySnapshot: snapshot,
    openReviewFlags: [],
  }).readinessGaps.find((gap) => gap.id === 'd1')?.detail;
}

describe('Mock Exam readiness reasons', () => {
  it('says "below 80% target" only when the score is below 80%', () => {
    expect(detailForDomainOne([[7, 10, 10]])).toBe('Almost there (70%) · below 80% target');
  });

  it('names the untaken Topic Tests when the score so far is high enough', () => {
    expect(
      detailForDomainOne([
        [8, 8, 8],
        [0, 0, 8],
      ])
    ).toBe('Almost there (100%) · some Topic Tests still to take');
  });

  it('names the weak Topic when every test is taken and the score is high enough', () => {
    expect(
      detailForDomainOne([
        [20, 20, 20],
        [3, 5, 5],
      ])
    ).toBe('Almost there (92%) · one Topic still needs review');
  });

  it('reads domain fallback from the existing Mastery snapshot when outline is null (contract-less or non-ccar-f exams, #213)', () => {
    const masteredD1 = computeDomainMasteryBand({
      domainId: 'ccdvf-d1',
      title: 'Messages API Fundamentals',
      displayOrder: 1,
      constituentTopics: [
        { topicId: 'ccdvf-topic-1', correctSlots: 8, coveredSlots: 8, requiredSlots: 8 } as TopicMasteryDTO,
      ],
    });
    const weakD2 = computeDomainMasteryBand({
      domainId: 'ccdvf-d2',
      title: 'Tool Use & Schemas',
      displayOrder: 2,
      constituentTopics: [
        { topicId: 'ccdvf-topic-2', correctSlots: 4, coveredSlots: 8, requiredSlots: 8 } as TopicMasteryDTO,
      ],
    });
    const snapshot = {
      topicsById: {},
      domainsById: {
        'ccdvf-d1': masteredD1,
        'ccdvf-d2': weakD2,
      },
    } as unknown as LearnerMasterySnapshot;

    const uncontracted = buildMockReadinessGaps({
      outline: null,
      masterySnapshot: snapshot,
      openReviewFlags: [],
      examCode: 'ccdv-f',
      contract: null,
    });
    expect(uncontracted.allDomainsMastered).toBe(false);
    expect(uncontracted.readinessGaps.map((g) => [g.id, g.label])).toEqual([
      ['ccdvf-d2', 'Tool Use & Schemas'],
    ]);

    // When outline is null for demo-f and demof-d1 is mastered in the snapshot, demof-d1 is cleared
    // while the other 7 demo-f domains remain readiness gaps.
    const demoContract = getExamContract('demo-f', '1.0');
    const demoMasteredD1 = computeDomainMasteryBand({
      domainId: 'demof-d1',
      title: demoContract.examDomains[0].title,
      displayOrder: 1,
      constituentTopics: [
        { topicId: 'demof-topic-1', correctSlots: 6, coveredSlots: 6, requiredSlots: 6 } as TopicMasteryDTO,
      ],
    });
    const demoRes = buildMockReadinessGaps({
      outline: null,
      masterySnapshot: {
        topicsById: {},
        domainsById: { 'demof-d1': demoMasteredD1 },
      } as unknown as LearnerMasterySnapshot,
      openReviewFlags: [],
      examCode: 'demo-f',
      contract: demoContract,
    });
    expect(demoRes.allDomainsMastered).toBe(false);
    expect(demoRes.readinessGaps).toHaveLength(7);
    expect(demoRes.readinessGaps.some((g) => g.id === 'demof-d1')).toBe(false);
    expect(demoRes.readinessGaps.map((g) => g.id)).toEqual([
      'demof-d2',
      'demof-d3',
      'demof-d4',
      'demof-d5',
      'demof-d6',
      'demof-d7',
      'demof-d8',
    ]);
  });
});

describe('Server contract cutover invariants (#213)', () => {
  it('refuses silent A1 archetype fallback when a non-null scenario_id lacks an archetype row', async () => {
    const fakeClient = {
      query: async (sql: string) => {
        if (sql.includes('FROM mock_results') && sql.includes('WHERE attempt_id')) {
          return { rows: [] };
        }
        if (sql.includes('FROM assessment_forms')) {
          return { rows: [{ stable_form_id: 'mock-exam-1' }] };
        }
        if (sql.includes('FROM content_releases')) {
          return { rows: [{ exam_id: 'ccar-f', exam_guide_version: '1.2' }] };
        }
        if (sql.includes('FROM mock_results') && sql.includes("attempt_kind = 'first_attempt'")) {
          return { rows: [] };
        }
        if (sql.includes('FROM attempt_outcome_items')) {
          return {
            rows: [
              {
                item_position: 0,
                domain_id: 'd1',
                domain_title: 'Agentic Architecture & Orchestration',
                domain_weight: 27,
                domain_display_order: 1,
                topic_id: 'topic-1-1',
                topic_title: 'How agents loop',
                topic_learner_title: null,
                primary_task_statement_id: '1.1',
                task_statement_title: 'Design and implement agentic loops',
                task_statement_display_order: 1,
                scenario_id: 'sc_missing_archetype',
                scenario_title: 'Broken scenario',
                scenario_archetype: null,
                scenario_display_order: 1,
                is_correct: false,
              },
            ],
          };
        }
        if (sql.includes('FROM topic_task_statements')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as unknown as PoolClient;

    await expect(
      recordMockResultAndReviewFlagsInTx(fakeClient, {
        attemptId: 'att_missing_arch',
        learnerId: 'learner_1',
        formId: 'mock-exam-1',
        pinnedContentReleaseId: 'rel_1',
        finalizedAt: new Date('2026-12-30T12:00:00.000Z'),
        autoSubmittedOnExpiry: false,
      })
    ).rejects.toThrow(/Missing scenario archetype.*sc_missing_archetype/i);
  });

  it('scopes Debrief mock triage domain fallback strictly to the attempt exam contract without leaking ccar-f domains', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    const demoD3 = demoContract.examDomains.find((d) => d.domainId === 'demof-d3')!;
    const demoTs3 = demoContract.taskStatements.find((ts) => ts.taskStatementId === 'demof-ts-3')!;

    const results = {
      attemptId: 'att_demo_triage',
      formId: 'demof-mock-1',
      formKind: 'mock_exam',
      isCourseOpen: true,
      items: [
        {
          itemPosition: 0,
          itemId: 'demof-item-1',
          itemRevisionId: 'demof-item-1:1',
          slotId: null,
          domainId: 'demof-d3',
          topicId: 'demof-topic-3',
          primaryTaskStatementId: 'demof-ts-3',
          selectedOptionId: 'opt_b',
          selectedDisplayLetter: 'B',
          correctOptionId: 'opt_a',
          correctDisplayLetter: 'A',
          isCorrect: false,
          flagged: false,
          stemMarkdown: 'Stem',
          options: [],
          explanationSummary: 'Explanation',
        },
        {
          itemPosition: 1,
          itemId: 'demof-item-2',
          itemRevisionId: 'demof-item-2:1',
          slotId: null,
          domainId: 'demof-d2',
          topicId: 'demof-topic-2',
          primaryTaskStatementId: 'demof-ts-2',
          selectedOptionId: 'opt_b',
          selectedDisplayLetter: 'B',
          correctOptionId: 'opt_a',
          correctDisplayLetter: 'A',
          isCorrect: false,
          flagged: false,
          stemMarkdown: 'Stem 2',
          options: [],
          explanationSummary: 'Explanation 2',
        },
      ],
      taskStatementBreakdown: [],
    } as unknown as AttemptResultsDTO;

    // demof-d3 has weight 14% > demof-d2 weight 12% in demo-f contract -> demof-ts-3 wins tie-break!
    const cluster = computeTopRecurringGapCluster(results, null, { examCode: 'demo-f' });
    expect(cluster).not.toBeNull();
    expect(cluster!.primaryDomainId).toBe('demof-d3');
    expect(cluster!.primaryDomainCode).toBe('D3');
    expect(cluster!.primaryDomainTitle).toBe(demoD3.title);
    expect(cluster!.label).toContain(demoD3.title);
    expect(cluster!.label).toContain(demoTs3.title);
    expect(cluster!.label).not.toContain('Agentic Architecture');
  });
});
