import { execFileSync } from 'node:child_process';
import { appendFile, mkdir } from 'node:fs/promises';
import { loadavg } from 'node:os';
import path from 'node:path';
import { createSourceBudget } from '@/lib/ai/source-budget';
import { getStepSources } from '@/lib/content/step-sources';
import { runMigrations } from '@/lib/db/migrate';
import { dbQuery, closeDbPools, getDbPool } from '@/lib/db/pool';
import { publishRelease } from '@/lib/content/release-cli';
import { fetchCoreLessonSources, searchDocs, type RetrievedChunk } from '@/lib/pinecone/client';
import { setPineconeAdapter, type PineconeTestAdapter } from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, DEFAULT_LOCAL_TEST_POSTGRES_URL } from '../../tests/helpers/pg-test-db';
import { sha256, writeJsonAtomic } from '../lib/eval-run';
import {
  UnregisteredEvalSetError,
  parseExamOption,
  resolveActiveReleaseRowForExam,
  resolveScriptPublicDirForExam,
} from '../lib/exam-cli';
import { APP_ORIGIN, askTutor, openVisit, type OpenVisit } from './ask';
import { cases, widgetQuestions } from './cases';
import { guardOutgoing } from './outgoing-guard';
import { planVisits, planWidgetVisits } from './plan';
import { RUNS_DIR, type RunInfo, type SourcesFile } from './run-files';

/**
 * How many test Learners ask at once. Every run uses the same number, because later runs are
 * compared with the baseline's times. Two trials of 30 questions with one and with three Learners
 * disagreed (90th percentile 987 and 960 ms against 1,163 and 863 ms). They did not show that
 * parallel replies are harmless, so Learners take turns.
 */
export const LEARNERS_AT_ONCE = 1;
/** Opening Lessons is not timed. */
const LESSONS_OPENED_AT_ONCE = 4;

export interface CollectOptions {
  /** Exam code (defaults to `'ccar-f'`). Non-`ccar-f` fails loudly until registered. */
  exam?: string;
  /** Run folder. Defaults to a new folder outside the repository. */
  out?: string;
  namespace: string;
  privateDir?: string;
  contentDir?: string;
  sourcesOnly: boolean;
  /** Choose and store per-Step sources at publish time (#154). Defaults to true. */
  withStepSources?: boolean;
  /** Item IDs to try. Such a run is never complete. */
  only?: string[];
  learnersAtOnce?: number;
  /** Collect only the 6 widget questions (#171), apart from the 100 core questions. */
  widgetQuestionsOnly?: boolean;
  /** Include the 6 widget questions alongside a full core run (defaults to true when not `--sources-only`). */
  includeWidgetQuestions?: boolean;
}

/** The app's own index calls, keeping every full passage that passes through. */
function recordPassages(source: PineconeTestAdapter) {
  const passages = new Map<string, string>();
  const keep = <T extends { chunks: RetrievedChunk[] }>(result: T): T => {
    for (const chunk of result.chunks) passages.set(chunk.id, chunk.chunkText);
    return result;
  };
  const adapter: PineconeTestAdapter = {
    fetchCoreLessonSources: async (refs, options) => keep(await source.fetchCoreLessonSources(refs, options)),
    searchDocs: async params => keep(await source.searchDocs({ ...params, mode: 'rrf2' })),
  };
  return { adapter, passageText: (chunkId: string) => passages.get(chunkId) };
}

/** Runs `work` on every entry, `limit` at a time, in order. */
async function inParallel<T>(entries: readonly T[], limit: number, work: (entry: T, position: number) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < entries.length) {
      const position = next++;
      await work(entries[position], position);
    }
  }));
}

function readGit(): RunInfo['git'] {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  return {
    commit: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain') !== '',
    trees: { src: git('rev-parse', 'HEAD:src'), content: git('rev-parse', 'HEAD:content'), migrations: git('rev-parse', 'HEAD:migrations') },
  };
}

async function readTutorCost() {
  const { rows: [row] } = await dbQuery<{ cost: string; full: string }>(
    `SELECT COALESCE(SUM(COALESCE(actual_cost_microusd, reserved_cost_microusd)), 0) AS cost,
            COUNT(*) FILTER (WHERE status <> 'settled') AS full
       FROM spend_reservations WHERE status <> 'released'`
  );
  return { tutorCostMicrousd: Number(row.cost), attemptsAtFullReservation: Number(row.full) };
}

function requireLocalPostgres() {
  const admin = new URL(process.env.TEST_DATABASE_URL || DEFAULT_LOCAL_TEST_POSTGRES_URL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(admin.hostname) || admin.search) {
    throw new Error('Use a local PostgreSQL server for TEST_DATABASE_URL.');
  }
}

export async function collect(options: CollectOptions, index: PineconeTestAdapter): Promise<{ out: string; run: RunInfo; sources: SourcesFile }> {
  const exam = parseExamOption(options.exam);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'beginner',
      'Only "ccar-f" currently has a registered beginner evaluation set.'
    );
  }
  requireLocalPostgres();
  const learnersAtOnce = options.learnersAtOnce ?? LEARNERS_AT_ONCE;
  if (!Number.isInteger(learnersAtOnce) || learnersAtOnce < 1) throw new Error('--learners must be a whole number of at least 1.');
  const visits = options.widgetQuestionsOnly
    ? planWidgetVisits(options.only)
    : options.sourcesOnly
      ? planVisits(options.only).filter(v => v.items[0].part === 'question')
      : planVisits(options.only, { includeWidgetQuestions: options.includeWidgetQuestions ?? true });

  const git = readGit();
  const startedAt = new Date().toISOString();
  const runKind = options.sourcesOnly ? 'sources' : options.widgetQuestionsOnly ? 'widget-questions' : 'run';
  const runId = `${startedAt.replace(/[-:]|\.\d+/g, '')}-${runKind}`;
  const out = path.resolve(options.out ?? path.join(RUNS_DIR, runId));
  await mkdir(path.dirname(out), { recursive: true });
  // Fails when the folder exists, so two runs never mix.
  await mkdir(out);

  const hasWidgets = options.widgetQuestionsOnly || (!options.sourcesOnly && (options.includeWidgetQuestions ?? true));
  const run: RunInfo = {
    runId: path.basename(out), exam, startedAt, finishedAt: null, git,
    questionsSha256: sha256(cases), namespace: options.namespace, learnersAtOnce,
    machineLoad: { start: loadavg(), end: null },
    tutorCostMicrousd: null, attemptsAtFullReservation: null,
    itemsPlanned: visits.reduce((sum, v) => sum + v.items.length, 0), itemsSaved: 0, complete: false,
    ...(hasWidgets ? { widgetQuestionsSha256: sha256(widgetQuestions) } : {}),
    ...(options.widgetQuestionsOnly ? { mode: 'widget_questions' as const } : {}),
  };
  const saveRun = () => writeJsonAtomic(path.join(out, 'run.json'), run);
  await saveRun();

  const db = await createIsolatedTestDatabase('beginner');
  try {
    Object.assign(process.env, { DATABASE_URL: db.connectionString, DATABASE_URL_UNPOOLED: db.connectionString, APP_ORIGIN });
    const { adapter, passageText } = recordPassages(index);
    setPineconeAdapter(adapter);
    await runMigrations({ connectionString: db.connectionString });
    const releaseId = 'beginner-test';
    const contentDir = resolveScriptPublicDirForExam(exam, options.contentDir);
    await publishRelease({
      dir: contentDir, privateDir: options.privateDir, exam, releaseId, namespace: options.namespace,
      databaseUrl: db.connectionString, releaseProfile: 'fixture_slice', requireApprovals: false,
      withStepSources: options.withStepSources ?? true,
    });
    // `activateRelease` insists on approvals, which edited Lessons do not have yet. This database is this run's own.
    const activeRow = resolveActiveReleaseRowForExam(exam);
    await dbQuery(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since) VALUES ($1, $2, $3, $4, NOW())`,
      [activeRow.singletonId, activeRow.examId, releaseId, options.namespace]
    );
    await dbQuery(`UPDATE content_releases SET status = 'published' WHERE id = $1`, [releaseId]);

    // Open every Lesson first: a missing Step or source stops the run before the Tutor costs anything.
    const sources: SourcesFile = { questions: {}, hits: 0, of: 0 };
    const opened: OpenVisit[] = [];
    const pool = await getDbPool();
    let saving = Promise.resolve();
    await inParallel(visits, LESSONS_OPENED_AT_ONCE, async (visit, position) => {
      opened[position] = await openVisit(visit, { exam });
      if (visit.items[0].part !== 'question') return;
      const right = cases.questions.find(q => q.id === visit.items[0].caseId)!.passages;
      const beatId = opened[position].session.beats?.[visit.step - 1]?.beatId;
      const stepSources = beatId
        ? await getStepSources(pool, {
            contentReleaseId: releaseId,
            pineconeNamespace: options.namespace,
            lessonId: visit.lessonId,
            beatId,
          })
        : [];
      const loaded = stepSources.length > 0
        ? [
            ...new Set(
              createSourceBudget({
                citations: [],
                changedCitations: [],
                prefixCitations: [],
                hasFullPrefix: false,
                focusedIndices: new Set(),
                stepSources: stepSources.map((source, idx) => ({ index: idx + 1, source })),
                searchCitations: [],
                passages: new Map(stepSources.map((source, idx) => [idx + 1, source.parts])),
              })
                .current()
                .stepSources.map((s) => s.source.sectionKey)
            ),
          ]
        : [...new Set(opened[position].session.citations.map(c => c.sectionKey))];
      const hit = right.length ? right.some(key => loaded.includes(key)) : null;
      sources.questions[visit.items[0].caseId] = { loaded, right, hit };
      if (hit !== null) sources.of += 1;
      if (hit) sources.hits += 1;
      // One write at a time: each replaces the whole file.
      saving = saving.then(() => writeJsonAtomic(path.join(out, 'sources.json'), sources));
      await saving;
    });
    if (!options.widgetQuestionsOnly) {
      console.error(`Sources: a right passage is loaded for ${sources.hits} of ${sources.of} questions.`);
    }
    if (options.sourcesOnly) return { out, run, sources };

    // Loading code and opening connections would slow the first replies, so one unsaved round goes first.
    await inParallel(visits.slice(0, learnersAtOnce), learnersAtOnce, async visit => {
      await askTutor(await openVisit(visit, { exam }), visit.items[0], passageText);
    });
    await inParallel(opened, learnersAtOnce, async visit => {
      for (const item of visit.items) {
        const saved = await askTutor(visit, item, passageText);
        await appendFile(path.join(out, 'items.jsonl'), `${JSON.stringify(saved)}\n`);
        run.itemsSaved += 1;
        console.error(`${run.itemsSaved}/${run.itemsPlanned} ${item.itemId} ${saved.status} first ${saved.firstWordMs} ms, total ${saved.totalMs} ms${saved.error ? ` ERROR ${saved.error}` : ''}`);
      }
    });
    Object.assign(run, await readTutorCost());
    run.complete = !options.only && run.itemsSaved === run.itemsPlanned;
    return { out, run, sources };
  } finally {
    run.finishedAt = new Date().toISOString();
    run.machineLoad.end = loadavg();
    await saveRun();
    setPineconeAdapter(null);
    await closeDbPools();
    await db.drop();
  }
}

/** A run against the live, shared document index and the real Tutor model. Returns the run folder. */
export async function collectLive(options: CollectOptions): Promise<string> {
  const exam = parseExamOption(options.exam);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'beginner',
      'Only "ccar-f" currently has a registered beginner evaluation set.'
    );
  }
  requireLocalPostgres();
  const indexHost = process.env.PINECONE_INDEX_HOST;
  if (!process.env.PINECONE_API_KEY || !indexHost) throw new Error('Set PINECONE_API_KEY and PINECONE_INDEX_HOST for read access.');
  if (!options.sourcesOnly && !process.env.LITHOSAI_API_KEY) throw new Error('Set LITHOSAI_API_KEY for the Tutor.');
  globalThis.fetch = guardOutgoing(globalThis.fetch, {
    indexHost,
    tutorUrl: process.env.LITHOSAI_BASE_URL || 'https://api.lithosai.cloud/v1',
  });
  const { out, run } = await collect(options, { fetchCoreLessonSources, searchDocs });
  console.log(options.sourcesOnly
    ? `Saved ${out}/sources.json`
    : `Collected ${run.itemsSaved} of ${run.itemsPlanned} replies in ${out}. Tutor cost $${((run.tutorCostMicrousd ?? 0) / 1e6).toFixed(4)}. Not graded yet.`);
  return out;
}
