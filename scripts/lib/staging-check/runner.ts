import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseExamOption } from '../exam-cli';
import {
  PreviewHttpClient,
  TutorStartPacer,
  extractDebriefSessionId,
  isAnsweredTutorStream,
  isCompletedTutorStream,
  isLoopbackPreviewUrl,
  makeUserUiMessage,
  sleepMs,
  startFreshAssessmentAttempt,
  type AuthProvider,
  type ParsedTutorTurnResult,
  type SecretScrubber,
} from '../preview-harness';
import { settingsThatFit, type UltraSetting } from '../tutor-policy';
import { buildPlan, fillQuestionNumber, planHash, type PlannedTurn } from './plan';
import {
  buildReport,
  type LearnerRow,
  type RunHeader,
  type StagingCheckReport,
  type TurnRow,
} from './report';

export interface CheckLearner {
  number: number;
  auth: AuthProvider;
}

/** What the runner keeps of a turn. The reply itself is dropped here. */
export type TurnFacts = Pick<
  TurnRow,
  | 'turnId'
  | 'answered'
  | 'failure'
  | 'firstWordMs'
  | 'wholeTurnMs'
  | 'modelId'
  | 'effort'
  | 'inputTokens'
  | 'completionTokens'
  | 'cachedTokens'
> & {
  /** True when the turn emitted at least one A2UI surface (`data-a2ui`). */
  openedView: boolean;
};

export type ViewTurn = { beforePress: () => Promise<void> } & (
  | { kind: 'show_another_way'; lessonId: string }
  | { kind: 'drill'; attemptId: string; debriefSessionId: string; prompt: string }
);

/** Runs the turns whose result is a new view, and times that view in a browser. */
export interface ViewDriver {
  runTurn(turn: ViewTurn): Promise<TurnFacts & { viewOnScreenMs: number | null }>;
  close(): Promise<void>;
}

export interface StagingCheckOptions {
  baseUrl: string;
  exam?: string;
  contentDir?: string;
  /** The state of TUTOR_ULTRA_ENABLED that the deployment should have. */
  setting: UltraSetting;
  learners: CheckLearner[];
  openBrowser: (learner: CheckLearner) => Promise<ViewDriver>;
  runFile: string;
  resume?: boolean;
  bypassToken?: string;
  scrubber: SecretScrubber;
  /** Only for tests that need fewer turns. */
  plan?: PlannedTurn[][];
  createPacer?: () => TutorStartPacer | undefined;
  log: (line: string) => void;
}

const FAILED_TURN: TurnFacts = {
  turnId: null,
  answered: false,
  failure: null,
  firstWordMs: null,
  wholeTurnMs: null,
  modelId: null,
  effort: null,
  inputTokens: null,
  completionTokens: null,
  cachedTokens: null,
  openedView: false,
};

/** A turn that opened a view counts as answered, also when it says nothing next to it. */
export function readTurnFacts(turn: ParsedTutorTurnResult): TurnFacts {
  const status = turn.turnStatusParts.at(-1);
  const openedView = turn.a2uiParts.length > 0;
  const answered =
    isAnsweredTutorStream(turn) || (isCompletedTutorStream(turn) && openedView);
  return {
    turnId: turn.turnId,
    answered,
    failure: answered ? null : failureOf(turn),
    firstWordMs: status?.ttftMs ?? null,
    wholeTurnMs: status?.durationMs ?? null,
    modelId: turn.observedModelId,
    effort: turn.observedReasoningEffort,
    inputTokens: turn.inputTokens,
    completionTokens: turn.completionTokens,
    cachedTokens: turn.cachedTokens,
    openedView,
  };
}

/** A fixed word, never the error text: that can repeat an answer or a credential. */
function failureOf(turn: ParsedTutorTurnResult): string {
  if (turn.quotaRejection) return turn.quotaRejection.reason.toLowerCase();
  if (turn.httpStatus === 0) return 'network_error';
  if (turn.httpStatus !== 200) return `http_${turn.httpStatus}`;
  if (!turn.streamFinished) return 'stream_cut_off';
  return isCompletedTutorStream(turn) ? 'empty_reply' : `ended_${turn.status}`;
}

type RunRow = RunHeader | LearnerRow | TurnRow;

export function readRunFile(file: string): {
  header: RunHeader;
  learners: LearnerRow[];
  turns: TurnRow[];
} {
  const rows = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RunRow);
  const header = rows.find((r): r is RunHeader => r.type === 'run');
  if (!header) throw new Error(`${file} is not a run file.`);
  return {
    header,
    learners: rows.filter((r): r is LearnerRow => r.type === 'learner'),
    turns: rows.filter((r): r is TurnRow => r.type === 'turn'),
  };
}

/** Makes the mistakes that the Learner goes over later: a Topic Test, taken through the app's own API. */
async function takeTopicTest(
  client: PreviewHttpClient,
  learner: number,
  formId: string
): Promise<LearnerRow> {
  const fail = (step: string, status: number) =>
    new Error(`Learner ${learner}: ${step} of ${formId} failed (HTTP ${status}).`);

  const started = await startFreshAssessmentAttempt(client, formId);
  if (!started.ok || !started.attemptId) throw fail('start', started.status);
  const { attemptId } = started;
  type Item = { itemId: string; itemPosition: number; options: Array<{ optionId: string }> };
  const itemsOf = (data: Record<string, unknown> | null | undefined) =>
    (Array.isArray(data?.items) ? data.items : []) as Item[];
  let items = itemsOf(started.data?.attempt as Record<string, unknown> | undefined);
  if (items.length === 0) items = itemsOf((await client.getAttempt(attemptId)).data);
  if (items.length === 0) throw fail('read', 200);

  for (const item of items) {
    // The app shuffles the options, so the pick goes by ID: both runs then make the same mistakes.
    const selectedOptionId = item.options.map((o) => o.optionId).sort()[0];
    const saved = await client.saveAttemptResponse(attemptId, item.itemPosition, {
      selectedOptionId,
      flagged: false,
      sequenceRev: 1,
    });
    if (!saved.ok) throw fail('answer', saved.status);
  }
  const submitted = await client.submitAttempt(attemptId);
  if (!submitted.ok) throw fail('submit', submitted.status);

  const results = await client.getAttemptResults(attemptId);
  const graded = (results.data?.items ?? []) as Array<{
    itemId: string;
    itemPosition: number;
    isCorrect: boolean;
  }>;
  const missed = graded.filter((i) => !i.isCorrect).sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
  if (!results.ok || missed.length === 0) throw fail('results without a mistake', results.status);

  const debrief = await client.createOrResumeDebrief({ attemptId });
  const debriefSessionId = extractDebriefSessionId(debrief.data);
  if (!debrief.ok || !debriefSessionId) throw fail('Debrief', debrief.status);
  return {
    type: 'learner',
    learner,
    formId,
    attemptId,
    debriefSessionId,
    missedPositions: missed.map((i) => i.itemPosition),
    missedHash: crypto
      .createHash('sha256')
      .update(missed.map((i) => i.itemId).join())
      .digest('hex')
      .slice(0, 12),
  };
}

function topicTestIds(home: Record<string, unknown> | null): string[] {
  type Topic = { topicTests?: Array<{ formId?: string }> };
  const domains = (home?.examDomains ?? home?.domains ?? []) as Array<{ topics?: Topic[] }>;
  return domains
    .flatMap((d) => d.topics ?? [])
    .flatMap((t) => t.topicTests ?? [])
    .flatMap((t) => (t.formId ? [t.formId] : []))
    .sort();
}

export async function runStagingCheck(options: StagingCheckOptions): Promise<StagingCheckReport> {
  const { setting, runFile, log } = options;
  const exam = parseExamOption(options.exam);
  const plan =
    options.plan ??
    buildPlan(options.learners.length, { exam, contentDir: options.contentDir });
  const numbers = options.learners.map((l) => l.number);
  const hash = planHash(plan);
  const createPacer =
    options.createPacer ??
    (() => (isLoopbackPreviewUrl(options.baseUrl) ? undefined : new TutorStartPacer()));

  const append = (row: RunRow) =>
    fs.appendFileSync(runFile, `${JSON.stringify(row)}\n`, { mode: 0o600 });

  if (!fs.existsSync(runFile)) {
    fs.mkdirSync(path.dirname(runFile), { recursive: true, mode: 0o700 });
    append({
      type: 'run',
      exam,
      setting,
      baseUrl: options.baseUrl,
      planHash: hash,
      learners: numbers,
      startedAt: new Date().toISOString(),
    });
  } else if (!options.resume) {
    throw new Error(`${runFile} exists. Use --resume to finish that run, or give another --out.`);
  }
  const earlier = readRunFile(runFile);
  const earlierExam = parseExamOption(earlier.header.exam);
  if (earlierExam !== exam) {
    throw new Error(`This run file belongs to exam "${earlierExam}", not "${exam}".`);
  }
  if (earlier.header.learners.join() !== numbers.join()) {
    throw new Error('This run file belongs to other Learners.');
  }
  if (
    earlier.header.planHash !== hash ||
    earlier.header.setting !== setting ||
    earlier.header.baseUrl !== options.baseUrl
  ) {
    throw new Error('This run file belongs to another setting, site or set of questions.');
  }
  const done = new Set(earlier.turns.map((t) => t.id));
  let finished = done.size;
  /** Set when going on makes no sense. The other Learners stop before their next message. */
  let stopReason: Error | null = null;

  const runLearner = async (learner: CheckLearner, index: number) => {
    const open = plan[index].filter((t) => !done.has(t.id));
    if (open.length === 0) return;
    const pacer = createPacer();
    const client = new PreviewHttpClient({
      baseUrl: options.baseUrl,
      exam,
      auth: learner.auth,
      scrubber: options.scrubber,
      bypassToken: options.bypassToken,
      tutorStartPacer: pacer,
    });

    let test = earlier.learners.find((l) => l.learner === learner.number);
    if (!test) {
      const home = await client.getCourseHome();
      const forms = topicTestIds(home.data as Record<string, unknown> | null);
      if (!home.ok || forms.length === 0) {
        throw new Error(`Learner ${learner.number}: no Topic Test on Course Home (HTTP ${home.status}).`);
      }
      test = await takeTopicTest(client, learner.number, forms[index % forms.length]);
      append(test);
    }

    const browser = await options.openBrowser(learner);
    try {
      for (const turn of open) {
        if (stopReason) return;
        const { openedView, ...facts } = await runTurn(client, browser, pacer, turn, test);
        // A chat turn that asks for a view becomes "Show me another way" on the server.
        // Require an opened view before reclassifying so misrouted plain lesson_chat turns fail fast.
        const kind =
          turn.kind === 'lesson_chat' && facts.effort === 'low' && openedView
            ? 'show_another_way'
            : turn.kind;
        const reported = {
          observedModelId: facts.modelId,
          observedReasoningEffort: facts.effort,
        };
        const fits = settingsThatFit(kind, reported);
        const fitsSetting = facts.modelId === null || fits.includes(setting);
        append({
          type: 'turn',
          id: turn.id,
          learner: learner.number,
          kind: turn.kind,
          ...facts,
          // A turn that never reached the model reports no tier. It counts as unanswered instead.
          fitsSetting,
        });
        finished += 1;
        if (facts.failure) log(`${turn.id}: ${facts.failure}`);
        if (finished % 10 === 0) log(`${finished} of ${plan.flat().length} turns done`);
        if (fits.length === 1 && fits[0] !== setting) {
          stopReason ??= new Error(
            `${turn.id} ran with Ultra ${fits[0]}, but this run expects ${setting}. Check the variable and redeploy.`
          );
        } else if (facts.modelId !== null && !fitsSetting) {
          stopReason ??= new Error(
            `${turn.id} (${turn.kind}) ran with ${facts.modelId}/${facts.effort ?? 'unknown'}, which does not fit Ultra ${setting}.`
          );
        }
      }
    } finally {
      await browser.close();
    }
  };

  const outcomes = await Promise.allSettled(
    options.learners.map((learner, index) =>
      runLearner(learner, index).catch((err: Error) => {
        stopReason ??= err;
        throw err;
      })
    )
  );
  if (stopReason) throw stopReason;
  for (const o of outcomes) if (o.status === 'rejected') throw o.reason;

  const all = readRunFile(runFile);
  return buildReport(all.header, all.learners, all.turns);
}

async function runTurn(
  client: PreviewHttpClient,
  browser: ViewDriver,
  pacer: TutorStartPacer | undefined,
  turn: PlannedTurn,
  test: LearnerRow
): Promise<TurnFacts & { viewOnScreenMs: number | null }> {
  if (turn.kind === 'show_another_way' || turn.kind === 'drill') {
    const beforePress = async () => pacer?.waitForStart();
    try {
      return await browser.runTurn(
        turn.kind === 'drill'
          ? {
              kind: 'drill',
              attemptId: test.attemptId,
              debriefSessionId: test.debriefSessionId,
              prompt: fillQuestionNumber(turn, test.missedPositions),
              beforePress,
            }
          : { kind: 'show_another_way', lessonId: turn.lessonId!, beforePress }
      );
    } catch {
      return { ...FAILED_TURN, failure: 'browser_error', viewOnScreenMs: null };
    }
  }

  let sessionId = test.debriefSessionId;
  if (turn.kind === 'lesson_chat') {
    const session = await client.getLessonSession({ lessonId: turn.lessonId });
    if (!session.ok || !session.data?.sessionId) {
      return { ...FAILED_TURN, failure: `lesson_http_${session.status}`, viewOnScreenMs: null };
    }
    sessionId = session.data.sessionId;
  }
  const body = {
    sessionId,
    logicalTurnId: `check_${turn.id}_${crypto.randomUUID().slice(0, 8)}`,
    messages: [makeUserUiMessage(fillQuestionNumber(turn, test.missedPositions))],
    ...(turn.kind === 'lesson_chat' ? { beatId: turn.beatId, lessonView: 'step' } : {}),
  };
  // 409: an earlier turn still holds the lock, for example after a cut connection. Nothing started,
  // so asking again hides nothing. The lock expires after 150 seconds.
  const sessionKind = turn.kind === 'lesson_chat' ? 'lesson' : 'debrief';
  const giveUpAt = Date.now() + 160_000;
  let result = await client.streamTutorTurn(body, { sessionKind });
  while (result.httpStatus === 409 && Date.now() < giveUpAt) {
    await sleepMs(5_000);
    result = await client.streamTutorTurn(body, { sessionKind });
  }
  return { ...readTurnFacts(result), viewOnScreenMs: null };
}
