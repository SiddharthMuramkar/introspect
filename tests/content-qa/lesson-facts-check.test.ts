import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { findSimulatorListProblems } from '@/lib/ai/another-way-simulators';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { runDraftPrQaOnLoadedRelease } from '@/lib/content/qa/validator';
import {
  SimulationArchetypeSchema,
  type CheckedFactDocument,
  type LessonDocument,
} from '@/lib/content/schemas';

describe('Checked facts in the full validator (#156)', () => {
  let content: LoadedContentRelease;
  beforeAll(async () => {
    content = await loadContentRelease({
      dir: path.resolve('content'),
      publicOnly: true,
      requireApprovals: false,
    });
  });

  const fact = (lesson: LessonDocument, id: string): CheckedFactDocument => ({
    id,
    wrong_belief: 'Exit code 1 blocks the call.',
    fact: 'Only exit code 2 blocks the call.',
    sources: ['claude-code/hooks#exit-code-output'],
    steps: [lesson.teaching_beats[0].beat_id],
  });

  /** The public Course with three facts in each Lesson, then `change` applied to the first Lesson. */
  function check(
    change: (lesson: LessonDocument) => void,
    options: {
      scope?: 'full' | 'subset';
      strictGateModes?: boolean;
      publishedBeforeChecks?: boolean;
      inAllLessons?: boolean;
    } = {}
  ) {
    const { scope = 'full', inAllLessons = false, ...rest } = options;
    const loaded = structuredClone(content);
    loaded.syllabus.syllabus_scope = scope;
    loaded.lessons.forEach(({ lesson }, i) => {
      lesson.checked_facts = ['one', 'two', 'three'].map((id) => fact(lesson, id));
      if (i === 0 || inAllLessons) change(lesson);
    });
    const report = runDraftPrQaOnLoadedRelease(loaded, {
      publicOnly: true,
      strictGateModes: true,
      ...rest,
    });
    const own = (findings: typeof report.blockers) =>
      findings.filter((f) => f.code.startsWith('LESSON_FACTS_')).map((f) => f.code);
    return { blockers: own(report.blockers), warnings: own(report.warnings) };
  }
  const noFacts = (lesson: LessonDocument) => {
    delete lesson.checked_facts;
  };

  it('passes three facts with sources in each Lesson', () => {
    expect(check(() => {})).toEqual({ blockers: [], warnings: [] });
  });

  it.each([
    ['no facts', noFacts],
    ['two facts', (l: LessonDocument) => void l.checked_facts!.pop()],
    ['four facts', (l: LessonDocument) => void l.checked_facts!.push(fact(l, 'four'))],
  ])('blocks publishing the full Course when a Lesson has %s', (_name, change) => {
    expect(check(change)).toEqual({ blockers: ['LESSON_FACTS_NOT_THREE'], warnings: [] });
  });

  it.each([
    ['a page that is not in the collection', 'claude-code/no-such-page#top'],
    ['a page of another site', 'example.com/hooks#top'],
  ])('blocks a fact whose source is %s', (_name, source) => {
    expect(check((l) => void (l.checked_facts![0].sources = [source])).blockers).toEqual([
      'LESSON_FACTS_UNKNOWN_SOURCE',
    ]);
  });

  it('accepts an official page instead when no passage in the collection states the fact', () => {
    const result = check((l) => {
      l.checked_facts![0].sources = [];
      l.checked_facts![0].official_url =
        'https://platform.claude.com/docs/en/build-with-claude/working-with-messages';
    });
    expect(result).toEqual({ blockers: [], warnings: [] });
  });

  it('only warns while the content is a draft, and says nothing about a small test release', () => {
    expect(check(noFacts, { strictGateModes: false })).toEqual({
      blockers: [],
      warnings: ['LESSON_FACTS_NOT_THREE'],
    });
    expect(check(noFacts, { scope: 'subset' })).toEqual({ blockers: [], warnings: [] });
  });

  it('never blocks going back to a full Course from before there were facts', () => {
    for (const publishedBeforeChecks of [true, false]) {
      const old = check(noFacts, { publishedBeforeChecks, inAllLessons: true });
      expect(old.blockers).toEqual([]);
      expect(old.warnings).toHaveLength(38);
    }
    // One Lesson without facts among others that have them is a mistake, also on activation
    expect(check(noFacts, { publishedBeforeChecks: false }).blockers).toHaveLength(1);
  });

  it('validates real checked_facts, pinned_source_refs, and another_way_simulators on the 3 Spec 3 Lessons (#171)', () => {
    const report = runDraftPrQaOnLoadedRelease(content, {
      publicOnly: true,
      strictGateModes: true,
    });
    expect(report.blockers.filter((f) => f.code.startsWith('LESSON_FACTS_'))).toEqual([]);
    expect(
      report.blockers.filter((f) => f.code === 'INVALID_ANOTHER_WAY_SIMULATOR')
    ).toEqual([]);

    const allAssets = content.lessons.flatMap((bundle) => bundle.assets.map((a) => a.asset));
    for (const lessonId of ['topic-1-1-lesson-1', 'topic-2-2-lesson-1', 'topic-5-1-lesson-1']) {
      const bundle = content.lessons.find((entry) => entry.lesson.lesson_id === lessonId);
      expect(bundle, `missing ${lessonId}`).toBeDefined();
      const lesson = bundle!.lesson;
      expect(lesson.checked_facts).toHaveLength(3);
      expect(findSimulatorListProblems(lesson.teaching_beats, allAssets)).toEqual([]);

      for (const factEntry of lesson.checked_facts ?? []) {
        expect(`${factEntry.wrong_belief} ${factEntry.fact}`).not.toMatch(
          /\b(?:Request\s+Lab|What-?if\s+Lab|request_lab|what_if_lab)\b/i
        );
        // #156: each checked fact is one plain sentence.
        expect(factEntry.fact, `${lessonId} ${factEntry.id} single sentence`).not.toMatch(
          /[.!?]\s+\S/
        );
      }

      for (const beat of lesson.teaching_beats) {
        const expectedPins = [
          ...new Set(
            (lesson.checked_facts ?? [])
              .filter((f) => f.steps.includes(beat.beat_id))
              .flatMap((f) => f.sources)
          ),
        ].sort();
        const actualPins = [...(beat.pinned_source_refs ?? [])].sort();
        expect(actualPins, `${lessonId} ${beat.beat_id} pinned_source_refs`).toEqual(expectedPins);

        for (const sim of beat.another_way_simulators ?? []) {
          expect(SimulationArchetypeSchema.safeParse(sim).success).toBe(true);
        }
      }
    }
  });
});
