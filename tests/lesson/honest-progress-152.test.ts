import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

vi.mock('@/components/a2ui/DynamicA2uiSurface', () => ({
  DynamicA2uiSurface: () => React.createElement('div', { 'data-mock-surface': 'true' }),
}));

import { makeInlineSurfaceId } from '@/lib/a2ui/ccaf-catalog-shared';
import type { LessonQuizQuestionMetaDTO, PersistedSurfaceDTO } from '@/lib/contracts';
import {
  LessonEndScreen,
  computeLessonQuizStepCoverage,
} from '@/components/lesson/LessonQuizPanel';
import { LessonPersistentBottomBar } from '@/components/lesson/ProductionLessonWorkspace';
import { TopicContentList } from '@/components/course/TopicContentList';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { getCourseHomeForLearner, getTopicDetailForLearner } from '@/lib/course/home-service';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  applyLessonProgressActionForLearner,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  resolveCourseSweepPaths,
  resolveSweepCourses,
  walkCourseYamlFiles,
} from '../helpers/course-registry';
import { afterAll, beforeAll } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function walkYamlFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkYamlFiles(full, out);
    else if (full.endsWith('.yaml')) out.push(full);
  }
  return out;
}

function makeGradedQuizSurface(
  assetId: string,
  isCorrect: boolean,
  prompt = `Prompt for ${assetId}`
): PersistedSurfaceDTO {
  return {
    surfaceId: makeInlineSurfaceId(assetId),
    catalogId: 'ccaf-v1',
    placement: 'inline',
    widgetKind: 'concept_check',
    title: prompt,
    revision: 2,
    isActiveStageTab: false,
    displayOrder: 0,
    createSurfaceMessage: {
      version: 'v0.10',
      createSurface: {
        surfaceId: makeInlineSurfaceId(assetId),
        catalogId: 'ccaf-v1',
        components: [{ id: 'root', component: 'ConceptCheckCard', prompt }],
      },
    },
    state: {
      grading: {
        submissionId: `sub_${assetId}`,
        isCorrect,
        rationale: 'Explanation text.',
      },
    },
  };
}

describe('Issue #152 Part 1 — Lesson end screen quiz Step coverage across all 38 Lessons', () => {
  it('computes exact covered and uncovered Steps for 1-missing and 2-missing lessons', () => {
    const oneMissing = computeLessonQuizStepCoverage(4, [
      { coversBeatIndex: 0 },
      { coversBeatIndex: 1 },
      { coversBeatIndex: 2 },
    ]);
    expect(oneMissing).toEqual({
      coveredSteps: [1, 2, 3],
      uncoveredSteps: [4],
    });

    const twoMissing = computeLessonQuizStepCoverage(4, [
      { coversBeatIndex: 3 },
      { coversBeatIndex: 1 },
      { coversBeatIndex: 1 },
    ]);
    expect(twoMissing).toEqual({
      coveredSteps: [2, 4],
      uncoveredSteps: [1, 3],
    });
  });

  it('renders 3/3 honest coverage copy with About-the-exam link style and removes "Everything from this lesson stuck."', () => {
    const quizQuestions: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'q1',
        surfaceId: makeInlineSurfaceId('q1'),
        coversBeatId: 'beat_1',
        coversBeatIndex: 0,
        coversStepTitle: 'First step',
      },
      {
        questionIndex: 1,
        assetId: 'q2',
        surfaceId: makeInlineSurfaceId('q2'),
        coversBeatId: 'beat_2',
        coversBeatIndex: 1,
        coversStepTitle: 'Second step',
      },
      {
        questionIndex: 2,
        assetId: 'q3',
        surfaceId: makeInlineSurfaceId('q3'),
        coversBeatId: 'beat_3',
        coversBeatIndex: 2,
        coversStepTitle: 'Third step',
      },
    ];
    const surfaces = quizQuestions.map((q) => makeGradedQuizSurface(q.assetId, true));

    const html = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions,
        surfaces,
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    const text = stripHtml(html);

    expect(text).not.toContain('Everything from this lesson stuck');
    expect(text).toContain("Nice work. The quiz covered Steps 1, 2 and 3. Step 4 wasn't in it.");
    expect(html).toContain('data-testid="end-uncovered-step-link-4"');
    expect(html).toMatch(
      /data-testid="end-uncovered-step-link-4"[^>]*class="[^"]*text-accent underline underline-offset-4 hover:text-accent-hover[^"]*"|class="[^"]*text-accent underline underline-offset-4 hover:text-accent-hover[^"]*"[^>]*data-testid="end-uncovered-step-link-4"/
    );
    expect(html).not.toContain('data-testid="lesson-end-uncovered-steps"');
  });

  it('renders 3/3 with two uncovered Steps (e.g. Lesson 2.1.2) linking each number individually', () => {
    const quizQuestions: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'q1',
        surfaceId: makeInlineSurfaceId('q1'),
        coversBeatId: 'beat_2',
        coversBeatIndex: 1,
        coversStepTitle: 'Second step',
      },
      {
        questionIndex: 1,
        assetId: 'q2',
        surfaceId: makeInlineSurfaceId('q2'),
        coversBeatId: 'beat_4',
        coversBeatIndex: 3,
        coversStepTitle: 'Fourth step',
      },
      {
        questionIndex: 2,
        assetId: 'q3',
        surfaceId: makeInlineSurfaceId('q3'),
        coversBeatId: 'beat_2',
        coversBeatIndex: 1,
        coversStepTitle: 'Second step',
      },
    ];
    const surfaces = quizQuestions.map((q) => makeGradedQuizSurface(q.assetId, true));

    const html = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions,
        surfaces,
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    const text = stripHtml(html);

    expect(text).toContain("Nice work. The quiz covered Steps 2 and 4. Steps 1 and 3 weren't in it.");
    expect(html).toContain('data-testid="end-uncovered-step-link-1"');
    expect(html).toContain('data-testid="end-uncovered-step-link-3"');
    expect(html).toMatch(/data-testid="end-uncovered-step-link-1"[^>]*>1<\/button>/);
    expect(html).toMatch(/data-testid="end-uncovered-step-link-3"[^>]*>3<\/button>/);
  });

  it('renders < 3/3 existing text and list plus one small grey line under the list naming uncovered Steps', () => {
    const quizQuestions: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'q1',
        surfaceId: makeInlineSurfaceId('q1'),
        coversBeatId: 'beat_2',
        coversBeatIndex: 1,
        coversStepTitle: 'Second step',
      },
      {
        questionIndex: 1,
        assetId: 'q2',
        surfaceId: makeInlineSurfaceId('q2'),
        coversBeatId: 'beat_4',
        coversBeatIndex: 3,
        coversStepTitle: 'Fourth step',
      },
      {
        questionIndex: 2,
        assetId: 'q3',
        surfaceId: makeInlineSurfaceId('q3'),
        coversBeatId: 'beat_2',
        coversBeatIndex: 1,
        coversStepTitle: 'Second step',
      },
    ];
    const surfaces = [
      makeGradedQuizSurface('q1', true),
      makeGradedQuizSurface('q2', false),
      makeGradedQuizSurface('q3', false),
    ];

    const html = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions,
        surfaces,
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    const text = stripHtml(html);

    expect(text).toContain(
      'This lesson is complete. Jump back to any step below if you want another look.'
    );
    expect(text).toContain("Steps 1 and 3 weren't in the quiz.");
    // Must appear AFTER the review list
    const listEndIdx = html.indexOf('</ul>');
    const uncoveredIdx = html.indexOf('data-testid="lesson-end-uncovered-steps"');
    expect(listEndIdx).toBeGreaterThan(0);
    expect(uncoveredIdx).toBeGreaterThan(listEndIdx);
    // Uses small grey style of explanations (text-note text-ink-muted)
    expect(html).toMatch(
      /data-testid="lesson-end-uncovered-steps"[^>]*class="[^"]*text-note[^"]*text-ink-muted[^"]*"/
    );
    expect(html).toContain('data-testid="end-uncovered-step-link-1"');
    expect(html).toContain('data-testid="end-uncovered-step-link-3"');
  });

  it('names the exact uncovered Steps for all published Lessons across all registered courses', () => {
    const courses = resolveSweepCourses();
    expect(courses.length).toBeGreaterThan(0);

    for (const course of courses) {
      const paths = resolveCourseSweepPaths(course);
      const assetsById = new Map<string, { covers_beat_id?: string }>();
      for (const file of walkCourseYamlFiles(paths.assetsDir)) {
        const parsed = parseYaml(fs.readFileSync(file, 'utf8')) as {
          asset_id?: string;
          covers_beat_id?: string;
        };
        if (parsed?.asset_id) assetsById.set(parsed.asset_id, parsed);
      }

      const lessonFiles = walkCourseYamlFiles(paths.lessonsDir);
      expect(lessonFiles, `${course.examCode} lesson count`).toHaveLength(
        course.expectedLessonCount
      );

      const twoUncoveredLessonIds: string[] = [];

      for (const file of lessonFiles) {
        const lesson = parseYaml(fs.readFileSync(file, 'utf8')) as {
          lesson_id: string;
          teaching_beats: Array<{ beat_id: string; title: string; learner?: { title?: string } }>;
          quiz_asset_ids: string[];
        };
        const beatIndexById = new Map(lesson.teaching_beats.map((b, i) => [b.beat_id, i]));
        const quizQuestions: LessonQuizQuestionMetaDTO[] = lesson.quiz_asset_ids.map((aid, idx) => {
          const asset = assetsById.get(aid);
          expect(
            asset,
            `Missing quiz asset ${aid} for ${course.examCode}:${lesson.lesson_id}`
          ).toBeDefined();
          const beatIdx = beatIndexById.get(asset!.covers_beat_id ?? '');
          expect(beatIdx, `Invalid covers_beat_id for ${aid}`).toBeDefined();
          const beat = lesson.teaching_beats[beatIdx!];
          return {
            questionIndex: idx,
            assetId: aid,
            surfaceId: makeInlineSurfaceId(aid),
            coversBeatId: beat.beat_id,
            coversBeatIndex: beatIdx!,
            coversStepTitle: beat.learner?.title || beat.title,
          };
        });

        const expectedCoveredSet = new Set(quizQuestions.map((q) => q.coversBeatIndex + 1));
        const expectedUncovered = lesson.teaching_beats
          .map((_, i) => i + 1)
          .filter((step) => !expectedCoveredSet.has(step));
        expect(expectedUncovered.length, `${course.examCode}:${lesson.lesson_id}`).toBeGreaterThanOrEqual(
          1
        );
        if (expectedUncovered.length === 2) {
          twoUncoveredLessonIds.push(lesson.lesson_id);
        }

        // Check 3/3 rendering
        const htmlPerfect = renderToStaticMarkup(
          React.createElement(LessonEndScreen, {
            quizQuestions,
            surfaces: quizQuestions.map((q) => makeGradedQuizSurface(q.assetId, true)),
            totalBeats: lesson.teaching_beats.length,
            nextStep: null,
            busy: false,
            onGoToStep: () => {},
            onRetakeQuiz: () => {},
          })
        );
        const textPerfect = stripHtml(htmlPerfect);
        expect(textPerfect, `${course.examCode}:${lesson.lesson_id}`).not.toContain(
          'Everything from this lesson stuck'
        );

        for (const stepNum of expectedUncovered) {
          expect(
            htmlPerfect,
            `${course.examCode}:${lesson.lesson_id} missing link for step ${stepNum}`
          ).toContain(`data-testid="end-uncovered-step-link-${stepNum}"`);
        }
        for (const stepNum of expectedCoveredSet) {
          expect(
            htmlPerfect,
            `${course.examCode}:${lesson.lesson_id} unexpected uncovered link ${stepNum}`
          ).not.toContain(`data-testid="end-uncovered-step-link-${stepNum}"`);
        }

        // Check <3/3 rendering
        const htmlMissed = renderToStaticMarkup(
          React.createElement(LessonEndScreen, {
            quizQuestions,
            surfaces: quizQuestions.map((q, i) => makeGradedQuizSurface(q.assetId, i === 0)),
            totalBeats: lesson.teaching_beats.length,
            nextStep: null,
            busy: false,
            onGoToStep: () => {},
            onRetakeQuiz: () => {},
          })
        );
        const textMissed = stripHtml(htmlMissed);
        if (expectedUncovered.length === 1) {
          expect(textMissed, `${course.examCode}:${lesson.lesson_id}`).toContain(
            `Step ${expectedUncovered[0]} wasn't in the quiz.`
          );
        } else {
          expect(textMissed, `${course.examCode}:${lesson.lesson_id}`).toContain(
            `Steps ${expectedUncovered[0]} and ${expectedUncovered[1]} weren't in the quiz.`
          );
        }
      }

      if (course.examCode === 'ccar-f') {
        expect(twoUncoveredLessonIds.sort()).toEqual(['topic-2-1-lesson-2', 'topic-3-1-lesson-2']);
      }
    }
  });
});

describe('Issue #152 Parts 2 & 3 — Step 4 button, persisted last finished quiz result, and Lesson row Review indicator', () => {
  it('shows "See your quiz result" on Step 4 after a finished quiz, and "Take the quiz" while a new try is unfinished', () => {
    const quizQuestions: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'q1',
        surfaceId: makeInlineSurfaceId('q1'),
        coversBeatId: 'beat_1',
        coversBeatIndex: 0,
        coversStepTitle: 'Step 1',
      },
      {
        questionIndex: 1,
        assetId: 'q2',
        surfaceId: makeInlineSurfaceId('q2'),
        coversBeatId: 'beat_2',
        coversBeatIndex: 1,
        coversStepTitle: 'Step 2',
      },
      {
        questionIndex: 2,
        assetId: 'q3',
        surfaceId: makeInlineSurfaceId('q3'),
        coversBeatId: 'beat_3',
        coversBeatIndex: 2,
        coversStepTitle: 'Step 3',
      },
    ];
    const allGradedSurfaces = quizQuestions.map((q) => makeGradedQuizSurface(q.assetId, true));

    const finishedHtml = renderToStaticMarkup(
      React.createElement(LessonPersistentBottomBar, {
        lessonView: 'step',
        quizQuestions,
        quizQuestionIndex: 0,
        surfaces: allGradedSurfaces,
        currentBeatIndex: 3,
        totalBeats: 4,
        progressBusy: false,
        progressError: null,
        lessonCompleted: true,
        quizRetakeInProgress: false,
        onOpenTutorSheet: () => {},
        onGoToStep: () => {},
        onAdvanceStep: () => {},
        onStartQuiz: () => {},
        onSelectQuizQuestion: () => {},
        onCompleteLesson: () => {},
      })
    );
    expect(stripHtml(finishedHtml)).toContain('See your quiz result');
    expect(stripHtml(finishedHtml)).not.toContain('Take the quiz');

    // During an unfinished retake (even if all 3 surfaces got answered before clicking Finish),
    // button says "Take the quiz".
    const retakingHtml = renderToStaticMarkup(
      React.createElement(LessonPersistentBottomBar, {
        lessonView: 'step',
        quizQuestions,
        quizQuestionIndex: 0,
        surfaces: allGradedSurfaces,
        currentBeatIndex: 3,
        totalBeats: 4,
        progressBusy: false,
        progressError: null,
        lessonCompleted: true,
        quizRetakeInProgress: true,
        onOpenTutorSheet: () => {},
        onGoToStep: () => {},
        onAdvanceStep: () => {},
        onStartQuiz: () => {},
        onSelectQuizQuestion: () => {},
        onCompleteLesson: () => {},
      })
    );
    expect(stripHtml(retakingHtml)).toContain('Take the quiz');
    expect(stripHtml(retakingHtml)).not.toContain('See your quiz result');
  });

  it('renders plain "Review" directly left of the green tick in "In progress" style without a box on TopicContentList', () => {
    const html = renderToStaticMarkup(
      React.createElement(TopicContentList, {
        topicId: 'topic-1-1',
        topicTitle: 'How agents loop',
        lessons: [
          {
            lessonId: 'topic-1-1-lesson-1',
            title: 'Map a parcel-routing loop',
            status: 'completed',
            quizNeedsReview: true,
            href: '/lessons/topic-1-1-lesson-1?step=2',
          },
          {
            lessonId: 'topic-1-1-lesson-2',
            title: 'Another lesson',
            status: 'completed',
            quizNeedsReview: false,
            href: '/lessons/topic-1-1-lesson-2',
          },
        ],
        topicTests: [],
      })
    );

    expect(html).toContain('href="/lessons/topic-1-1-lesson-1?step=2"');
    expect(html).toContain('data-testid="lesson-review-flag-topic-1-1-lesson-1"');
    expect(html).not.toContain('data-testid="lesson-review-flag-topic-1-1-lesson-2"');
    // Calm 2-cue amber Review pill without conflicting green Completed tick on the same row
    expect(html).toMatch(
      /data-testid="lesson-review-flag-topic-1-1-lesson-1"[^>]*class="[^"]*\bbg-warn-soft\b[^"]*\btext-warn\b[^"]*"[^>]*>[\s\S]*?Review<\/span>/
    );
    const reviewRowSlice = html.slice(
      html.indexOf('data-testid="topic-content-lesson-topic-1-1-lesson-1"'),
      html.indexOf('data-testid="topic-content-lesson-topic-1-1-lesson-2"')
    );
    expect(reviewRowSlice).not.toContain('text-ok');
    const cleanCompletedSlice = html.slice(
      html.indexOf('data-testid="topic-content-lesson-topic-1-1-lesson-2"')
    );
    expect(cleanCompletedSlice).toContain('text-ok');
  });

  describe('DB persistence of last finished quiz result across unfinished retakes', () => {
    let db: IsolatedTestDatabase;
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    };

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('t152_quiz_review');
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      await runMigrations({ connectionString: db.connectionString });
      setPineconeAdapter(createInMemoryPineconeAdapter([]));
      const release = {
        releaseId: 'rel_t152_quiz_review',
        namespace: 'ns_t152_quiz_review',
        actor: 'test-152',
        databaseUrl: db.connectionString,
      };
      await publishRelease({
        dir: path.resolve(REPO_ROOT, 'content/fixtures/look-lock'),
        ...release,
      });
      await activateRelease(release);
    });

    afterAll(async () => {
      resetAllTestAdapters();
      await closeDbPools();
      process.env.DATABASE_URL = prevEnv.DATABASE_URL;
      process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
      await db.drop();
    });

    it('keeps "Review" and lowest missed Step href across an unfinished retake and clears them only when a finished retake gets >= 2/3', async () => {
      const pool = await getDbPool();
      const lrn = await dbQuery<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email)
         VALUES ('wos_t152_quiz_review', 't152-quiz@example.com')
         RETURNING id`
      );
      const learnerId = lrn.rows[0].id;
      const appOrigin = 'http://127.0.0.1:3252';
      const token = mintTestSessionToken({
        workosUserId: 'wos_t152_quiz_review',
        email: 't152-quiz@example.com',
      });
      const submitQuizOption = async (
        sessionIdArg: string,
        surfaceId: string,
        selectedOptionId: string,
        submissionId: string
      ) => {
        const res = await rpcPost(
          new Request(`${appOrigin}/api/a2ui/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: appOrigin,
              Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
            },
            body: JSON.stringify({
              sessionId: sessionIdArg,
              surfaceId,
              submissionId,
              fn: 'checkConceptAnswer',
              args: { selectedOptionId },
            }),
          })
        );
        expect(res.status).toBe(200);
      };

      // Start Lesson 1.1.1 (2 steps: beat_1_route_flow [Step 1], beat_2_stop_checks [Step 2])
      // Quiz: q1 -> beat_1, q2 -> beat_2, q3 -> beat_2
      const started = await startOrResumeLessonSession({
        learnerId,
        lessonId: 'topic-1-1-lesson-1',
      });
      expect(started.ok).toBe(true);
      if (!started.ok) throw new Error('session failed');
      const sessionId = started.context.session.id;

      const startQuiz = await applyLessonProgressActionForLearner({
        sessionId,
        learnerId,
        mutation: { action: 'start_quiz' },
      });
      expect(startQuiz.ok).toBe(true);
      if (!startQuiz.ok) throw new Error('start_quiz failed');

      // Inspect authored quiz correct options from DB for our test fixture
      const keyRes = await dbQuery<{ surface_id: string; server_secrets_json: string }>(
        `SELECT surface_id, server_secrets_json FROM surfaces WHERE session_id = $1 AND widget_kind = 'concept_check'`,
        [sessionId]
      );
      const secretsBySurface = new Map(
        keyRes.rows.map((r) => [
          r.surface_id,
          JSON.parse(r.server_secrets_json) as {
            correctOptionIds: string[];
            allOptionIds?: string[];
          },
        ])
      );

      const getOptionForSurface = (surface: PersistedSurfaceDTO, wantCorrect: boolean): string => {
        const secrets = secretsBySurface.get(surface.surfaceId)!;
        const correctId = secrets.correctOptionIds[0];
        if (wantCorrect) return correctId;
        const opts = (surface.state as { options?: Array<{ id: string }> }).options ?? [];
        const wrong = opts.find((o) => o.id !== correctId);
        if (!wrong) throw new Error(`No wrong option on ${surface.surfaceId}`);
        return wrong.id;
      };

      const quizQuestions = startQuiz.quizQuestions!;
      // Answer Q1 RIGHT (Step 1), Q2 WRONG (Step 1), Q3 WRONG (Step 2) -> 1 of 3 right,
      // missed beats = [0, 1], lowest missed Step = Step 1!
      const initialSurfaces = startQuiz.surfaces!;
      for (let i = 0; i < quizQuestions.length; i += 1) {
        const q = quizQuestions[i];
        const surf = initialSurfaces.find((s) => s.surfaceId === q.surfaceId)!;
        const optId = getOptionForSurface(surf, i === 0);
        await submitQuizOption(sessionId, q.surfaceId, optId, `sub_first_${i}`);
      }

      const completed = await applyLessonProgressActionForLearner({
        sessionId,
        learnerId,
        mutation: { action: 'complete_lesson' },
      });
      expect(completed.ok).toBe(true);
      if (!completed.ok) throw new Error('complete_lesson failed');
      expect(completed.progress.lastQuizCorrectCount).toBe(1);
      expect(completed.progress.lastQuizTotalCount).toBe(3);
      expect(completed.progress.lastQuizMissedBeats).toEqual([0, 1]);
      expect(completed.progress.quizRetakeInProgress).toBe(false);

      // Course page and Topic page show quizNeedsReview = true and href = ?step=1 (lowest missed Step)
      const home1 = await getCourseHomeForLearner(pool, learnerId);
      const courseLesson1 = home1.examDomains[0].topics[0].lessons[0];
      expect(courseLesson1.quizNeedsReview).toBe(true);
      expect(courseLesson1.href).toBe('/lessons/topic-1-1-lesson-1?step=1');

      const topic1 = await getTopicDetailForLearner(pool, learnerId, 'topic-1-1');
      expect(topic1?.lessons[0].quizNeedsReview).toBe(true);
      expect(topic1?.lessons[0].href).toBe('/lessons/topic-1-1-lesson-1?step=1');

      // Start a retake (deletes old quiz surfaces!) -> MUST preserve last finished result & "Review"!
      const retake = await applyLessonProgressActionForLearner({
        sessionId,
        learnerId,
        mutation: { action: 'retake_quiz' },
      });
      expect(retake.ok).toBe(true);
      if (!retake.ok) throw new Error('retake_quiz failed');
      expect(retake.progress.quizRetakeInProgress).toBe(true);
      expect(retake.progress.lastQuizCorrectCount).toBe(1);
      expect(retake.progress.lastQuizMissedBeats).toEqual([0, 1]);

      // Answer Q1 and Q2 RIGHT (unfinished retake — Q3 unanswered) -> "Review" & ?step=1 MUST STILL BE THERE!
      const retakeSurfaces = retake.surfaces!;
      for (let i = 0; i < 2; i += 1) {
        const q = quizQuestions[i];
        const surf = retakeSurfaces.find((s) => s.surfaceId === q.surfaceId)!;
        const optId = getOptionForSurface(surf, true);
        await submitQuizOption(sessionId, q.surfaceId, optId, `sub_retake_${i}`);
      }

      const homeMidRetake = await getCourseHomeForLearner(pool, learnerId);
      expect(homeMidRetake.examDomains[0].topics[0].lessons[0].quizNeedsReview).toBe(true);
      expect(homeMidRetake.examDomains[0].topics[0].lessons[0].href).toBe(
        '/lessons/topic-1-1-lesson-1?step=1'
      );

      // Answer Q3 WRONG (total 2 of 3 right) and FINISH retake -> clears "Review" & restores plain href!
      const q3 = quizQuestions[2];
      const surf3 = retakeSurfaces.find((s) => s.surfaceId === q3.surfaceId)!;
      const opt3 = getOptionForSurface(surf3, false);
      await submitQuizOption(sessionId, q3.surfaceId, opt3, 'sub_retake_2');

      const finishedRetake = await applyLessonProgressActionForLearner({
        sessionId,
        learnerId,
        mutation: { action: 'complete_lesson' },
      });
      expect(finishedRetake.ok).toBe(true);
      if (!finishedRetake.ok) throw new Error('complete_lesson retake failed');
      expect(finishedRetake.progress.quizRetakeInProgress).toBe(false);
      expect(finishedRetake.progress.lastQuizCorrectCount).toBe(2);

      const homeAfterRetake = await getCourseHomeForLearner(pool, learnerId);
      expect(homeAfterRetake.examDomains[0].topics[0].lessons[0].quizNeedsReview).toBeFalsy();
      expect(homeAfterRetake.examDomains[0].topics[0].lessons[0].href).toBe(
        '/lessons/topic-1-1-lesson-1'
      );

      const topicAfterRetake = await getTopicDetailForLearner(pool, learnerId, 'topic-1-1');
      expect(topicAfterRetake?.lessons[0].quizNeedsReview).toBeFalsy();
      expect(topicAfterRetake?.lessons[0].href).toBe('/lessons/topic-1-1-lesson-1');
    });
  });
});
