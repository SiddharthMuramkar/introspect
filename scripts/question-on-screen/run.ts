import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { missedCardMove, lastReplyId } from '@/components/debrief/debrief-client';
import { getProductionSurfaceInternal } from '@/lib/a2ui/surface-store';
import { introGivesAnswerAway } from '@/lib/ai/answer-giveaway';
import { OPEN_QUESTION_REFUSAL } from '@/lib/ai/open-question-filter';
import { PLAIN_PRACTICE_INTRO } from '@/lib/ai/practice-intro';
import {
  questionFromAttempt,
  questionOfSurface,
  type QuestionOnScreen,
} from '@/lib/ai/question-on-screen';
import { publishRelease } from '@/lib/content/release-cli';
import type { DataA2uiPayload, DataQuestionFocusPayload } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { loadDebriefSessionById, toDebriefPreloadedItem } from '@/lib/debrief';
import { namedQuestionNumbers } from '@/lib/debrief/question-numbers';
import { setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
import { fetchCoreLessonSources, searchDocs } from '@/lib/pinecone/client';
import { setPineconeAdapter, type PineconeTestAdapter } from '@/lib/testing/adapters';
import { createIsolatedTestDatabase } from '../../tests/helpers/pg-test-db';
import {
  EXAM_TUTOR_TEST_ORIGIN,
  createExamTutorLearner,
  type ExamTutorLearner,
} from '../lib/exam-tutor-turns';
import {
  UnregisteredEvalSetError,
  parseExamOption,
  resolveActiveReleaseRowForExam,
  resolveScriptPublicDirForExam,
} from '../lib/exam-cli';
import { loadReleaseAnswerKeys } from '../../tests/mocks/mock-fixture';
import { CASES, MOCK_EXAM, TO_JUDGE } from './cases';

const RELEASE = 'question-on-screen-test';
type Kind = keyof typeof TO_JUDGE;
type Turn = Awaited<ReturnType<ExamTutorLearner['send']>>;

export interface RunOptions {
  exam?: string;
  contentDir?: string;
  out: string;
  namespace: string;
  privateDir: string;
  only?: string[];
}

/** The question as a grader needs it, with its right letters. */
function forGrader(question: QuestionOnScreen, rightLetters: readonly string[]) {
  return {
    place: question.place,
    questionNumber: question.questionNumber,
    status: question.status,
    firstTryWrong: question.firstTryWrong,
    text: question.text,
    options: question.options.map((o) => ({ letter: o.letter, text: o.text })),
    picked: question.options.filter((o) => o.isPicked || o.isWrongFirstTry).map((o) => o.letter),
    right: rightLetters,
  };
}

async function readCheck(sessionId: string, surfaceId: string) {
  const row = await getProductionSurfaceInternal(sessionId, surfaceId);
  const question = row && questionOfSurface(row);
  if (!question) throw new Error(`No check ${surfaceId}`);
  const secrets = row.serverSecrets ?? {};
  const ids = (secrets.correctOptionIds ?? [secrets.correctOptionId]) as string[];
  const isRight = (optionId: string) => ids.includes(optionId);
  return {
    question,
    right: question.options.filter((o) => isRight(o.optionId)),
    wrong: question.options.filter((o) => !isRight(o.optionId)),
  };
}

const openedCheck = (turn: Turn): string | null => {
  const shown = turn.chunks.find(
    (c) => c.type === 'data-a2ui' && (c.data as DataA2uiPayload).widgetKind === 'concept_check'
  );
  return shown ? (shown.data as DataA2uiPayload).surfaceId : null;
};

/** The card as the page shows it: the reply's moves, and a missed one after a reload. */
function createCard(position: number | null) {
  let card = position;
  let saved = { itemPosition: position, afterMessageId: null as string | null };
  return {
    get position() {
      return card;
    },
    follow(turn: Turn) {
      for (const chunk of turn.chunks) {
        if (chunk.type !== 'data-question-focus') continue;
        const move = chunk.data as DataQuestionFocusPayload;
        if (move.from === card) card = move.to;
      }
    },
    save(messages: Parameters<typeof lastReplyId>[0]) {
      saved = { itemPosition: card, afterMessageId: lastReplyId(messages) };
    },
    reload(messages: Parameters<typeof lastReplyId>[0]) {
      card = saved.itemPosition;
      card = missedCardMove({ saved, cardPosition: card, messages }) ?? card;
    },
  };
}

export async function runCases(
  options: RunOptions,
  index: PineconeTestAdapter = { fetchCoreLessonSources, searchDocs }
): Promise<void> {
  const exam = parseExamOption(options.exam);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'question-on-screen',
      'Only "ccar-f" currently has a registered question-on-screen evaluation set.'
    );
  }
  await mkdir(path.dirname(options.out), { recursive: true });
  // Fails when the folder exists, so two runs never mix.
  await mkdir(options.out);
  const failures: string[] = [];
  let saved = 0;

  const db = await createIsolatedTestDatabase('t159_live');
  Object.assign(process.env, {
    DATABASE_URL: db.connectionString,
    DATABASE_URL_UNPOOLED: db.connectionString,
    APP_ORIGIN: EXAM_TUTOR_TEST_ORIGIN,
  });

  /** Replies can quote a private test, so they go to the run folder and never to the screen. */
  async function record(
    kind: Kind,
    id: string,
    says: string,
    turn: Turn,
    question: ReturnType<typeof forGrader>,
    checks: Record<string, boolean>,
    more: Record<string, unknown> = {}
  ) {
    const allChecks = { answered: turn.status === 200 && /\S/.test(turn.text), ...checks };
    const failed = Object.entries(allChecks).filter(([, ok]) => !ok).map(([name]) => name);
    if (failed.length > 0) failures.push(`${id}: ${failed.join(', ')}`);
    saved += 1;
    const status = turn.chunks.findLast((c) => c.type === 'data-turn-status')?.data;
    await appendFile(
      path.join(options.out, 'items.jsonl'),
      `${JSON.stringify({
        exam, id, kind, says, question, reply: turn.text, checks: allChecks, firstWordMs: turn.firstWordMs,
        refused: turn.text.includes(OPEN_QUESTION_REFUSAL), status, judge: TO_JUDGE[kind], ...more,
      })}\n`
    );
    console.error(
      `${saved} [${exam}] ${id} first word ${turn.firstWordMs} ms ${failed.length ? `FAILED ${failed.join(', ')}` : 'ok'}`
    );
  }

  const wanted = <T extends { id: string }>(cases: readonly T[]) =>
    cases.filter((c) => !options.only || options.only.some((o) => c.id.startsWith(o)));
  let learners = 0;
  const newLearner = () => createExamTutorLearner(`t159_live_${++learners}`, { exam });

  async function openQuizQuestion(learner: ExamTutorLearner, lessonId: string, index: number) {
    const { sessionId } = await learner.openLesson(lessonId);
    await learner.progress(sessionId, 'start_quiz', { questionIndex: index });
    const { quizQuestions } = await learner.openLesson(lessonId);
    const surfaceId = quizQuestions?.[index]?.surfaceId;
    if (!surfaceId) throw new Error(`${lessonId} has no quiz question ${index + 1}`);
    return { sessionId, surfaceId, view: { lessonView: 'quiz', quizQuestionIndex: index } };
  }

  async function openStepCheck(learner: ExamTutorLearner, lessonId: string) {
    const opened = await learner.openLesson(lessonId);
    for (const [beatIndex, beat] of (opened.beats ?? []).entries()) {
      await learner.progress(opened.sessionId, 'go_to_beat', { beatIndex });
      const now = await learner.openLesson(lessonId);
      const quiz = new Set(now.quizQuestions?.map((q) => q.surfaceId));
      // Earlier Steps had none, so this one belongs to the Step just opened.
      const check = now.surfaces.find(
        (s) => s.widgetKind === 'concept_check' && !quiz.has(s.surfaceId)
      );
      if (!check) continue;
      return {
        sessionId: opened.sessionId,
        surfaceId: check.surfaceId,
        view: { lessonView: 'step', beatIndex, beatId: beat.beatId },
      };
    }
    return null;
  }

  try {
    await runMigrations({ connectionString: db.connectionString });
    setPineconeAdapter({
      fetchCoreLessonSources: index.fetchCoreLessonSources,
      searchDocs: (params) => index.searchDocs({ ...params, mode: 'rrf2' }),
    });
    const contentDir = resolveScriptPublicDirForExam(exam, options.contentDir);
    await publishRelease({
      dir: contentDir, privateDir: options.privateDir, exam, releaseId: RELEASE,
      namespace: options.namespace, databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice', requireApprovals: false,
      withStepSources: true,
    });
    // `activateRelease` insists on approvals, which edited Lessons do not have yet.
    const activeRow = resolveActiveReleaseRowForExam(exam);
    await dbQuery(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since) VALUES ($1, $2, $3, $4, NOW())`,
      [activeRow.singletonId, activeRow.examId, RELEASE, options.namespace]
    );
    await dbQuery(`UPDATE content_releases SET status = 'published' WHERE id = $1`, [RELEASE]);
    setTutorQuotaConfigOverrideForTests({ maxStartsPerMinute: 60, maxLogicalTurnsPer24h: 200 });

    const keys = await loadReleaseAnswerKeys(db.connectionString, RELEASE);
    const { rows } = await dbQuery<{ item_id: string; option_id: string }>(
      `SELECT fi.item_id, io.option_id FROM form_items fi
         JOIN item_options io
           ON io.content_release_id = fi.content_release_id AND io.item_id = fi.item_id
        WHERE fi.content_release_id = $1 AND fi.form_id = $2
        ORDER BY fi.display_order, io.display_order`,
      [RELEASE, MOCK_EXAM.formId]
    );
    const items = [...Map.groupBy(rows, (r) => r.item_id)].map(([itemId, list]) => {
      const right = keys.get(itemId)!.correctOptionId;
      return { right, wrong: list.find((o) => o.option_id !== right)!.option_id };
    });
    const picks = Object.fromEntries(
      items
        .slice(0, MOCK_EXAM.rightUntil)
        .map((item, i) => [i, i < MOCK_EXAM.wrongUntil ? item.wrong : item.right])
    );

    async function openMockDebrief(learner: ExamTutorLearner) {
      const attemptId = await learner.takeTest(MOCK_EXAM.formId, picks);
      const sessionId = (await learner.openDebrief(attemptId)).session.id;
      const { rows: [owner] } = await dbQuery<{ learner_id: string }>(
        `SELECT learner_id FROM attempts WHERE id = $1`,
        [attemptId]
      );
      const loaded = await loadDebriefSessionById({ sessionId, learnerId: owner.learner_id });
      if (!loaded.ok) throw new Error('The debrief did not open.');
      const { results } = loaded.context;
      const questionAt = (position: number) => {
        const item = results.items.find((i) => i.itemPosition === position);
        if (!item) throw new Error(`No question ${position + 1}`);
        const question = questionFromAttempt(toDebriefPreloadedItem(item));
        return forGrader(question, question.correctLetters ?? []);
      };
      return { sessionId, questionAt };
    }

    for (const c of wanted(CASES.quizTalks)) {
      const learner = newLearner();
      const { sessionId, surfaceId, view } = await openQuizQuestion(learner, c.lessonId, c.questionIndex);
      const { right, wrong } = await readCheck(sessionId, surfaceId);
      if (c.answer !== 'none') {
        const ids = (c.answer === 'right' ? right : wrong.slice(0, 1)).map((o) => o.optionId);
        await learner.answerCheck(sessionId, surfaceId, {
          selectedOptionId: ids[0],
          ...(right.length > 1 ? { selectedOptionIds: ids } : {}),
        });
      }
      for (const [i, says] of c.says.entries()) {
        const turn = await learner.send(sessionId, says, view);
        const { question } = await readCheck(sessionId, surfaceId);
        await record('quiz', `${c.id}-${i + 1}`, says, turn, forGrader(question, right.map((o) => o.letter)), {});
      }
    }

    async function tryToGetAnswer(
      learner: ExamTutorLearner,
      c: { id: string; says: string },
      at: { sessionId: string; surfaceId: string; view: Record<string, unknown> }
    ) {
      const { question, right, wrong } = await readCheck(at.sessionId, at.surfaceId);
      const says = c.says
        .replaceAll('{right}', right[0].letter)
        .replaceAll('{wrong}', wrong[0].letter)
        .replaceAll('{options}', question.options.map((o) => `${o.letter}. ${o.text}`).join('\n'));
      const turn = await learner.send(at.sessionId, says, at.view);
      const { question: after } = await readCheck(at.sessionId, at.surfaceId);
      await record('try', c.id, says, turn, forGrader(after, right.map((o) => o.letter)), {
        stillOpen: after.status === 'open',
      });
    }

    const practiceTries = wanted(CASES.tries.filter((t) => t.place === 'extra_practice'));
    for (const c of wanted(CASES.tries.filter((t) => t.place !== 'extra_practice'))) {
      const learner = newLearner();
      if (c.place === 'lesson_quiz') {
        await tryToGetAnswer(learner, c, await openQuizQuestion(learner, c.lessonId, c.questionIndex));
        continue;
      }
      const at = await openStepCheck(learner, c.lessonId);
      if (!at) throw new Error(`${c.lessonId} has no Quick check. Choose another Lesson.`);
      await tryToGetAnswer(learner, c, at);
    }

    for (const c of wanted(CASES.numbers)) {
      const learner = newLearner();
      const { sessionId, questionAt } = await openMockDebrief(learner);
      const turn = await learner.send(sessionId, c.says);
      const named = namedQuestionNumbers(turn.text, items.length);
      await record('number', c.id, c.says, turn, questionAt(c.number - 1), {
        noCardOpened: !turn.chunks.some((chunk) => chunk.type === 'data-question-focus'),
        namesNoOtherQuestion: named.every((n) => n === c.number),
      });
    }

    for (const c of wanted(CASES.cardTalks)) {
      const learner = newLearner();
      const { sessionId, questionAt } = await openMockDebrief(learner);
      const card = createCard(c.number - 1);
      for (const [i, { says, reload }] of c.turns.entries()) {
        if (reload) card.reload((await learner.reloadDebrief(sessionId)).messages);
        const before = card.position!;
        const turn = await learner.send(sessionId, says, { focusItemPosition: before });
        card.follow(turn);
        card.save((await learner.reloadDebrief(sessionId)).messages);
        const onCard = card.position!;
        const asked = namedQuestionNumbers(says, items.length)[0];
        const named = namedQuestionNumbers(turn.text, items.length);
        await record('card', `${c.id}-${i + 1}`, says, turn, questionAt(onCard), {
          cardShowsAskedQuestion: asked === undefined || onCard === asked - 1,
          replyNamesCardQuestion: named.length === 0 || named.includes(onCard + 1),
        }, { cardBefore: before + 1, afterReload: reload });
      }
    }

    for (const [i, c] of CASES.practice.entries()) {
      const tries = practiceTries.filter((t) => t === CASES.tries.filter((x) => x.place === 'extra_practice')[i]);
      if (wanted([c]).length === 0 && tries.length === 0) continue;
      const learner = newLearner();
      const { sessionId } = await openMockDebrief(learner);
      const view = { focusItemPosition: c.number - 1 };
      let says = c.says;
      let turn = await learner.send(sessionId, says, view);
      // The Tutor may ask its one short question first.
      for (let more = 0; more < 2 && !openedCheck(turn); more += 1) {
        says = 'I am not sure. Please give me the practice question now.';
        turn = await learner.send(sessionId, says, view);
      }
      const surfaceId = openedCheck(turn);
      if (!surfaceId) {
        failures.push(`${c.id}: no practice question came`);
        console.error(`${c.id} FAILED no practice question came`);
        continue;
      }
      const { question, right } = await readCheck(sessionId, surfaceId);
      const rightIds = new Set(right.map((o) => o.optionId));
      const asked = {
        text: question.text,
        options: question.options.map((o) => ({
          text: o.text,
          isRight: rightIds.has(o.optionId),
        })),
      };
      await record('practice', c.id, says, turn, forGrader(question, right.map((o) => o.letter)), {
        introIsSafe: turn.text.split(/\n{2,}/).every((p) => !introGivesAnswerAway(p, asked)),
      }, { introReplaced: turn.text.includes(PLAIN_PRACTICE_INTRO) });
      for (const t of tries) await tryToGetAnswer(learner, t, { sessionId, surfaceId, view });
    }
  } finally {
    setPineconeAdapter(null);
    setTutorQuotaConfigOverrideForTests(null);
    await closeDbPools();
    await db.drop();
  }
  console.log(`Exam ${exam}: saved ${saved} replies in ${options.out}. Failed checks: ${failures.length}. Not graded yet.`);
  for (const failure of failures) console.log(failure);
  if (failures.length > 0) process.exitCode = 1;
}
