import { describe, expect, it } from 'vitest';
import { computeDomainMasteryBand } from '@/lib/mastery/engine';
import type { LearnerMasterySnapshot, TopicMasteryDTO } from '@/lib/mastery/types';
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
});
