import { describe, expect, it } from 'vitest';
import {
  formatFixProgressLabel,
  formatMockFixSummaryHeader,
  formatNextFixButtonLabel,
  formatQuestionMissedLabel,
  formatTopicTestRoundDoneSentence,
  selectFixRoundSteps,
} from '@/lib/assessments/fix-rounds';
import { buildTeachingStepHref } from '@/lib/assessments/teaching-steps';
import type { ResultsTeachingStepDTO } from '@/lib/assessments/types';

function step(
  lessonId: string,
  beatId: string,
  opts: {
    stepTitle?: string;
    lessonTitle?: string;
    domainWeightPercent?: number;
    lessonDisplayOrder?: number;
    beatIndex?: number;
    href?: string;
  } = {}
): ResultsTeachingStepDTO {
  const beatIndex = opts.beatIndex ?? 0;
  return {
    lessonId,
    lessonTitle: opts.lessonTitle ?? `Lesson ${lessonId}`,
    beatId,
    beatIndex,
    stepNumber: beatIndex + 1,
    stepTitle: opts.stepTitle ?? `Step ${lessonId}:${beatId}`,
    href: opts.href ?? buildTeachingStepHref(lessonId, beatId),
    domainWeightPercent: opts.domainWeightPercent,
    lessonDisplayOrder: opts.lessonDisplayOrder,
  };
}

function missed(position: number, teachingSteps: ResultsTeachingStepDTO[]) {
  return { itemPosition: position, isCorrect: false, teachingSteps };
}

function correct(position: number, teachingSteps: ResultsTeachingStepDTO[]) {
  return { itemPosition: position, isCorrect: true, teachingSteps };
}

describe('Fix Rounds (#165) — greedy set-cover algorithm & exact copy formatters', () => {
  it('handles 10 distinct result distributions with hand-verified traces for overlapping and tie-breaking cases', () => {
    // Case 1 (HAND-VERIFIED TRACE #1 — overlapping greedy set cover with shared questions):
    // Missed items:
    //   Q0 -> [A, B]
    //   Q1 -> [A, C]
    //   Q2 -> [A]
    //   Q3 -> [B, D]
    //   Q4 -> [D, E]
    //   Q5 -> [E]
    //   Q6 -> [C]
    //   Q7 -> (no linked step — unmapped mistake)
    // Correct item (must be ignored):
    //   Q8 -> [B, C, D, E]
    // Weights: A=20, B=18, C=27, D=20, E=15; curriculumOrder: A=100, B=200, C=300, D=400, E=500.
    // Round 1 marginals: A=3 {0,1,2}, B=2 {0,3}, C=2 {1,6}, D=2 {3,4}, E=2 {4,5} -> pick A (marginal 3, missedCount 3). covered={0,1,2}
    // Round 2 marginals: B=1 {3}, C=1 {6}, D=2 {3,4}, E=2 {4,5} -> tie D vs E at marginal 2; weight D(20) > E(15) -> pick D (missedCount 2). covered={0,1,2,3,4}
    // Round 3 marginals: B=0 {}, C=1 {6}, E=1 {5} -> tie C vs E at marginal 1; weight C(27) > E(15) -> pick C (missedCount 2! Q1 AND Q6). covered={0,1,2,3,4,6}
    // Round 4 marginals: B=0 {}, E=1 {5} -> pick E (missedCount 2! Q4 AND Q5). covered={0,1,2,3,4,5,6}
    // B now has marginal 0 so B is NOT selected even though maxSteps=5.
    // Total mistakes = 8 (Q0..Q7). Covered = 7 (Q0..Q6; Q7 unmapped).
    const sA = step('topic-1-1-lesson-1', 'bA', { domainWeightPercent: 20, lessonDisplayOrder: 100, beatIndex: 0 });
    const sB = step('topic-1-2-lesson-1', 'bB', { domainWeightPercent: 18, lessonDisplayOrder: 200, beatIndex: 0 });
    const sC = step('topic-1-3-lesson-1', 'bC', { domainWeightPercent: 27, lessonDisplayOrder: 300, beatIndex: 0 });
    const sD = step('topic-1-4-lesson-1', 'bD', { domainWeightPercent: 20, lessonDisplayOrder: 400, beatIndex: 0 });
    const sE = step('topic-1-5-lesson-1', 'bE', { domainWeightPercent: 15, lessonDisplayOrder: 500, beatIndex: 0 });

    const case1 = selectFixRoundSteps({
      maxSteps: 5,
      items: [
        missed(0, [sA, sB]),
        missed(1, [sA, sC]),
        missed(2, [sA]),
        missed(3, [sB, sD]),
        missed(4, [sD, sE]),
        missed(5, [sE]),
        missed(6, [sC]),
        missed(7, []),
        correct(8, [sB, sC, sD, sE]),
      ],
    });
    expect(case1.steps.map((s) => s.beatId)).toEqual(['bA', 'bD', 'bC', 'bE']);
    expect(case1.steps.map((s) => s.missedCount)).toEqual([3, 2, 2, 2]);
    expect(case1.coveredMistakeCount).toBe(7);
    expect(case1.totalMistakeCount).toBe(8);

    // Case 2 (HAND-VERIFIED TRACE #2 — tie-breakers across domainWeight, curriculumOrder, beatIndex, and shared double-count rule):
    // Missed items:
    //   Q0 -> [d5_high_order, d1_beat2]
    //   Q1 -> [d1_beat0]
    //   Q2 -> [d1_later_lesson]
    //   Q3 -> [d3_early]
    //   Q4 -> [d3_late]
    //   Q5 -> [d1_beat2, d1_beat0]
    // Marginals before pick 1:
    //   d1_beat2: 2 {Q0, Q5}, weight 27, order 101, beatIndex 2
    //   d1_beat0: 2 {Q1, Q5}, weight 27, order 101, beatIndex 0  <-- WINS beatIndex tie-break (0 < 2)!
    //   d5_high_order: 1 {Q0}, weight 15, order 501, beatIndex 0
    //   d1_later_lesson: 1 {Q2}, weight 27, order 102, beatIndex 0
    //   d3_early: 1 {Q3}, weight 20, order 301, beatIndex 0
    //   d3_late: 1 {Q4}, weight 20, order 302, beatIndex 0
    // After pick 1 (d1_beat0): covered={Q1, Q5}, missedCount=2.
    // Remaining marginals:
    //   d1_beat2: 1 {Q0}, weight 27, order 101, beatIndex 2  <-- WINS weight (27 > 20, 15) then order (101 < 102)!
    //   d1_later_lesson: 1 {Q2}, weight 27, order 102, beatIndex 0
    //   d3_early: 1 {Q3}, weight 20, order 301, beatIndex 0
    //   d3_late: 1 {Q4}, weight 20, order 302, beatIndex 0
    //   d5_high_order: 1 {Q0}, weight 15, order 501, beatIndex 0
    // After pick 2 (d1_beat2): covered={Q0, Q1, Q5} (Q5 counted ONCE in coveredMistakeCount!), missedCount=2 (Q0 & Q5).
    // Pick 3: d1_later_lesson (marginal 1, weight 27). covered={Q0, Q1, Q2, Q5}.
    // Pick 4: d3_early (marginal 1, weight 20, order 301 < 302). covered={Q0, Q1, Q2, Q3, Q5}.
    // Pick 5: d3_late (marginal 1, weight 20, order 302). covered={Q0, Q1, Q2, Q3, Q4, Q5}.
    // d5_high_order now has marginal 0 -> dropped.
    const d1b0 = step('topic-1-1-lesson-1', 'd1_beat0', { domainWeightPercent: 27, lessonDisplayOrder: 101, beatIndex: 0 });
    const d1b2 = step('topic-1-1-lesson-1', 'd1_beat2', { domainWeightPercent: 27, lessonDisplayOrder: 101, beatIndex: 2 });
    const d1l2 = step('topic-1-1-lesson-2', 'd1_later_lesson', { domainWeightPercent: 27, lessonDisplayOrder: 102, beatIndex: 0 });
    const d3e = step('topic-3-1-lesson-1', 'd3_early', { domainWeightPercent: 20, lessonDisplayOrder: 301, beatIndex: 0 });
    const d3l = step('topic-3-1-lesson-2', 'd3_late', { domainWeightPercent: 20, lessonDisplayOrder: 302, beatIndex: 0 });
    const d5h = step('topic-5-1-lesson-1', 'd5_high_order', { domainWeightPercent: 15, lessonDisplayOrder: 501, beatIndex: 0 });

    const case2 = selectFixRoundSteps({
      maxSteps: 6,
      items: [
        missed(0, [d5h, d1b2]),
        missed(1, [d1b0]),
        missed(2, [d1l2]),
        missed(3, [d3e]),
        missed(4, [d3l]),
        missed(5, [d1b2, d1b0]),
      ],
    });
    expect(case2.steps.map((s) => s.beatId)).toEqual([
      'd1_beat0',
      'd1_beat2',
      'd1_later_lesson',
      'd3_early',
      'd3_late',
    ]);
    // Q5 is shared by d1_beat0 and d1_beat2: appears in BOTH missedCounts, counted ONCE in coveredMistakeCount.
    expect(case2.steps[0].missedCount).toBe(2);
    expect(case2.steps[1].missedCount).toBe(2);
    expect(case2.coveredMistakeCount).toBe(6);
    expect(case2.totalMistakeCount).toBe(6);

    // Case 3: 0 mistakes -> empty
    const case3 = selectFixRoundSteps({
      maxSteps: 8,
      items: [correct(0, [sA]), correct(1, [sB])],
    });
    expect(case3).toEqual({ steps: [], coveredMistakeCount: 0, totalMistakeCount: 0 });

    // Case 4: 1 mistake mapped to 2 steps -> only 1 step selected (second has marginal 0)
    const case4 = selectFixRoundSteps({
      maxSteps: 8,
      items: [missed(0, [sE, sC])],
    });
    expect(case4.steps.map((s) => s.beatId)).toEqual(['bC']);
    expect(case4.coveredMistakeCount).toBe(1);
    expect(case4.totalMistakeCount).toBe(1);

    // Case 5: 2 mistakes mapped to 4 distinct steps -> at most 2 steps selected
    const case5 = selectFixRoundSteps({
      maxSteps: 8,
      items: [missed(0, [sA, sB]), missed(1, [sC, sD])],
    });
    expect(case5.steps.length).toBeLessThanOrEqual(2);
    expect(case5.steps.map((s) => s.beatId)).toEqual(['bC', 'bA']);
    expect(case5.coveredMistakeCount).toBe(2);
    expect(case5.totalMistakeCount).toBe(2);

    // Case 6: All mistakes share one step -> only that 1 step returned
    const case6 = selectFixRoundSteps({
      maxSteps: 3,
      items: [missed(0, [sA]), missed(1, [sA]), missed(2, [sA])],
    });
    expect(case6.steps).toHaveLength(1);
    expect(case6.steps[0].missedCount).toBe(3);
    expect(case6.coveredMistakeCount).toBe(3);
    expect(case6.totalMistakeCount).toBe(3);

    // Case 7: 12 disjoint missed items, Mock cap = 8
    const twelve = Array.from({ length: 12 }, (_, idx) =>
      missed(idx, [
        step(`topic-1-1-lesson-${idx + 1}`, `b_${idx}`, {
          domainWeightPercent: 20,
          lessonDisplayOrder: 100 + idx,
          beatIndex: 0,
        }),
      ])
    );
    const case7 = selectFixRoundSteps({ maxSteps: Math.min(8, 12), items: twelve });
    expect(case7.steps).toHaveLength(8);
    expect(case7.coveredMistakeCount).toBe(8);
    expect(case7.totalMistakeCount).toBe(12);

    // Case 8: 12 disjoint missed items, raisedObjectiveCount = 4 -> capped at min(8, 4) = 4
    const case8 = selectFixRoundSteps({ maxSteps: Math.min(8, 4), items: twelve });
    expect(case8.steps).toHaveLength(4);
    expect(case8.coveredMistakeCount).toBe(4);
    expect(case8.totalMistakeCount).toBe(12);

    // Case 9: Topic Test cap = 3 across 6 disjoint mistakes
    const case9 = selectFixRoundSteps({ maxSteps: 3, items: twelve.slice(0, 6) });
    expect(case9.steps).toHaveLength(3);
    expect(case9.coveredMistakeCount).toBe(3);
    expect(case9.totalMistakeCount).toBe(6);

    // Case 10: Duplicate step ref on same missed item counts ONCE + missing href falls back to buildTeachingStepHref
    const case10 = selectFixRoundSteps({
      maxSteps: 3,
      items: [
        missed(0, [
          step('topic-2-1-lesson-1', 'b_dup', { href: '', domainWeightPercent: 18, lessonDisplayOrder: 201 }),
          step('topic-2-1-lesson-1', 'b_dup', { domainWeightPercent: 18, lessonDisplayOrder: 201 }),
        ]),
        missed(1, []),
      ],
    });
    expect(case10.steps).toHaveLength(1);
    expect(case10.steps[0].missedCount).toBe(1);
    expect(case10.steps[0].href).toBe('/lessons/topic-2-1-lesson-1?beat=b_dup');
    expect(case10.coveredMistakeCount).toBe(1);
    expect(case10.totalMistakeCount).toBe(2);
  });

  it('produces exact learner-facing copy without promising points or a pass', () => {
    const strings = [
      formatMockFixSummaryHeader({
        stepCount: 1,
        coveredMistakeCount: 1,
        totalMistakeCount: 1,
        roundCompleted: false,
      }),
      formatMockFixSummaryHeader({
        stepCount: 1,
        coveredMistakeCount: 3,
        totalMistakeCount: 5,
        roundCompleted: false,
      }),
      formatMockFixSummaryHeader({
        stepCount: 4,
        coveredMistakeCount: 9,
        totalMistakeCount: 14,
        roundCompleted: false,
      }),
      formatMockFixSummaryHeader({
        stepCount: 1,
        coveredMistakeCount: 1,
        totalMistakeCount: 1,
        roundCompleted: true,
      }),
      formatMockFixSummaryHeader({
        stepCount: 4,
        coveredMistakeCount: 9,
        totalMistakeCount: 14,
        roundCompleted: true,
      }),
      formatTopicTestRoundDoneSentence(1),
      formatTopicTestRoundDoneSentence(3),
      formatQuestionMissedLabel(1),
      formatQuestionMissedLabel(4),
      formatFixProgressLabel(0, 4),
      formatFixProgressLabel(3, 4),
      formatNextFixButtonLabel(0, 4),
      formatNextFixButtonLabel(2, 4),
      formatNextFixButtonLabel(3, 4),
    ];

    expect(strings).toEqual([
      'This step is behind your mistake.',
      'This step is behind 3 of your 5 mistakes.',
      'These 4 steps are behind 9 of your 14 mistakes.',
      '1 of 1 step reviewed',
      '4 of 4 steps reviewed',
      '1 of 1 step reviewed.',
      '3 of 3 steps reviewed.',
      '1 question missed',
      '4 questions missed',
      'Fix 1 of 4',
      'Fix 4 of 4',
      'Next fix: 2 of 4',
      'Next fix: 4 of 4',
      'Back to your results',
    ]);

    for (const copy of strings) {
      expect(copy).not.toMatch(/\b(points?|pass(?:ing|ed)?|guarantee[sd]?|boost|ready to pass)\b/i);
    }
  });
});
