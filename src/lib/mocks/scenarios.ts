import {
  SCENARIO_ARCHETYPES,
  getScenarioShortName,
  normalizeScenarioArchetype,
} from '@/lib/assessments/scenario-labels';
import type { ScenarioArchetype } from '@/lib/content/schemas';
import type { MockExamScenarioSummaryDTO } from './types';

export interface MockExamScenarioCandidate {
  formId: string;
  stableFormId: string;
  displayOrder: number;
  isSubmitted: boolean;
  scenarios?: ReadonlyArray<
    Pick<MockExamScenarioSummaryDTO, 'scenarioId' | 'archetype' | 'displayOrder'>
  >;
}

export interface AnnotatedMockScenario {
  scenarioId: string;
  archetype: string;
  shortName: string;
  displayOrder: number;
  isNew: boolean;
}

export interface MockExamScenarioAnalysis<T extends MockExamScenarioCandidate> {
  hasSubmittedAnyMock: boolean;
  practicedArchetypes: ReadonlySet<ScenarioArchetype>;
  allSixPracticed: boolean;
  scenariosByFormId: ReadonlyMap<string, AnnotatedMockScenario[]>;
  newCountByFormId: ReadonlyMap<string, number>;
  suggestedMock: T | null;
  suggestedNewScenarioCount: number;
}

export interface AnalyzeMockExamScenariosParams<T extends MockExamScenarioCandidate> {
  mocks: readonly T[];
  practicedScenarioArchetypes?: ReadonlyArray<string> | ReadonlySet<string> | null;
  hasSubmittedAnyMock?: boolean;
}

/**
 * Shared pure helper for Issue #189:
 * - Tracks which of the 6 exam scenarios a learner has practiced via submitted/expired Mock Exams
 *   (abandoned or in-progress Mock Exams never count).
 * - Marks scenarios on each Mock Exam card as `isNew` ONLY after at least one Mock Exam has been
 *   submitted and until all 6 scenarios have been practiced.
 * - Selects the suggested unsubmitted Mock Exam: the one with the most unpracticed scenarios,
 *   tie-broken by first in order (`displayOrder`). Returns `null` once all mocks are submitted.
 *
 * Used by the Mock Exams page, the Course page top block, About the exam (via Course home),
 * and post-Fix-Round next-mock suggestions so all surfaces always agree.
 */
export function analyzeMockExamScenarios<T extends MockExamScenarioCandidate>(
  params: AnalyzeMockExamScenariosParams<T>
): MockExamScenarioAnalysis<T> {
  const orderedMocks = [...params.mocks].sort((a, b) => a.displayOrder - b.displayOrder);

  const practicedArchetypes = new Set<ScenarioArchetype>();
  if (params.practicedScenarioArchetypes) {
    for (const raw of params.practicedScenarioArchetypes) {
      const normalized = normalizeScenarioArchetype(raw);
      if (normalized) {
        practicedArchetypes.add(normalized);
      }
    }
  }

  for (const mock of orderedMocks) {
    if (!mock.isSubmitted) continue;
    for (const sc of mock.scenarios ?? []) {
      const normalized = normalizeScenarioArchetype(sc.archetype);
      if (normalized) {
        practicedArchetypes.add(normalized);
      }
    }
  }

  const hasSubmittedAnyMock =
    Boolean(params.hasSubmittedAnyMock) ||
    orderedMocks.some((m) => m.isSubmitted) ||
    practicedArchetypes.size > 0;

  const allSixPracticed = SCENARIO_ARCHETYPES.every((arch) =>
    practicedArchetypes.has(arch)
  );

  const scenariosByFormId = new Map<string, AnnotatedMockScenario[]>();
  const newCountByFormId = new Map<string, number>();

  for (const mock of orderedMocks) {
    const orderedScenarios = [...(mock.scenarios ?? [])].sort(
      (a, b) => a.displayOrder - b.displayOrder
    );
    const seenNewArchetypes = new Set<ScenarioArchetype>();
    const annotated: AnnotatedMockScenario[] = orderedScenarios.map((sc, idx) => {
      const normalized = normalizeScenarioArchetype(sc.archetype);
      const isNew =
        hasSubmittedAnyMock &&
        !allSixPracticed &&
        normalized !== null &&
        !practicedArchetypes.has(normalized);
      if (isNew && normalized) {
        seenNewArchetypes.add(normalized);
      }
      return {
        scenarioId: sc.scenarioId,
        archetype: normalized ?? sc.archetype,
        shortName: getScenarioShortName({
          archetype: sc.archetype,
          scenarioNumber: idx + 1,
        }),
        displayOrder: sc.displayOrder,
        isNew,
      };
    });

    scenariosByFormId.set(mock.formId, annotated);
    newCountByFormId.set(mock.formId, seenNewArchetypes.size);
  }

  const unsubmittedMocks = orderedMocks.filter((m) => !m.isSubmitted);
  let suggestedMock: T | null = null;
  let suggestedNewScenarioCount = 0;

  if (unsubmittedMocks.length > 0) {
    if (!hasSubmittedAnyMock) {
      suggestedMock = unsubmittedMocks[0];
      suggestedNewScenarioCount = 0;
    } else {
      let bestMock = unsubmittedMocks[0];
      let bestNewCount = newCountByFormId.get(bestMock.formId) ?? 0;

      for (let i = 1; i < unsubmittedMocks.length; i += 1) {
        const candidate = unsubmittedMocks[i];
        const candidateNewCount = newCountByFormId.get(candidate.formId) ?? 0;
        if (candidateNewCount > bestNewCount) {
          bestMock = candidate;
          bestNewCount = candidateNewCount;
        }
      }

      suggestedMock = bestMock;
      suggestedNewScenarioCount = bestNewCount;
    }
  }

  return {
    hasSubmittedAnyMock,
    practicedArchetypes,
    allSixPracticed,
    scenariosByFormId,
    newCountByFormId,
    suggestedMock,
    suggestedNewScenarioCount,
  };
}

/**
 * Formats the one-line scenario list shown beneath each Mock Exam card title:
 * e.g. `Customer support · Code generation (new for you) · Developer productivity (new for you) · Data extraction`
 */
export function formatMockExamScenarioLine(
  scenarios: readonly AnnotatedMockScenario[]
): string | null {
  if (scenarios.length === 0) return null;
  return scenarios
    .map((sc) => (sc.isNew ? `${sc.shortName} (new for you)` : sc.shortName))
    .join(' · ');
}

/**
 * Formats the single reassurance line beneath the main button on `/mocks`.
 * Before the first submitted Mock Exam, or when the suggested Mock Exam has 0 new scenarios,
 * keeps the original sentence unchanged.
 */
export function formatMockIndexReassuranceNote(params: {
  suggestedMockTitle: string | null;
  suggestedNewScenarioCount: number;
  hasSubmittedAnyMock: boolean;
}): string {
  const base = 'Nothing starts until you press Start.';
  if (
    !params.hasSubmittedAnyMock ||
    !params.suggestedMockTitle ||
    params.suggestedNewScenarioCount <= 0
  ) {
    return base;
  }
  const noun = params.suggestedNewScenarioCount === 1 ? 'scenario' : 'scenarios';
  return `${base} ${params.suggestedMockTitle} has ${params.suggestedNewScenarioCount} ${noun} you haven't practiced yet.`;
}
