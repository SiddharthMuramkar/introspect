import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LoadedContentRelease, LoadedLessonBundle } from '../src/lib/content/loader';
import type { ExamCode } from '../src/lib/content/exam-registry';
import type { WidgetAssetDocument } from '../src/lib/content/schemas';
import { promisesUnopenedView, stripRawToolMarkupAndWidgetJson } from '../src/lib/ai/view-prose-guard';
import { WIDGET_MAX_DEFAULT_HEIGHT_PX } from '../src/lib/widget-heights/check';
import {
  DEFAULT_STARTS_PER_MINUTE,
  computeMedian,
  createStartPacer,
  parseFlags,
  writeFileAtomic,
  writeJsonAtomic,
} from './lib/eval-run';
import { parseExamOption, resolveScriptPublicDirForExam } from './lib/exam-cli';
import { loadDotEnvDefaults } from './lib/load-dotenv';

/**
 * Post-merge manual live evaluation runner for Ticket #167 ("Show me another way").
 *
 * NEVER wired into CI and NEVER called automatically during unit/E2E runs.
 * Automates the three live checks from #167 against a running app instance:
 *   1. `38-presses`: 1 seeded random Step per Lesson across all 38 Lessons (+ optional Playwright screenshots)
 *   2. `wrong-first-try`: 10 Quick-check Steps answered wrong first, then "Show me another way"
 *   3. `three-presses`: 12 Steps pressed 3 times each (verifies <= 2 views + 3rd press in words)
 *
 * Use `--list` for a deterministic, zero-network dry-run plan.
 */

export const EVAL_ANOTHER_WAY_MODES = [
  '38-presses',
  'wrong-first-try',
  'three-presses',
  'all',
] as const;
export type EvalAnotherWayMode = (typeof EVAL_ANOTHER_WAY_MODES)[number];

export const MEDIAN_VIEW_VISIBLE_TARGET_MS = 5_000;
export const P95_VIEW_VISIBLE_TARGET_MS = 8_000;

export interface EvalAnotherWayCliOptions {
  exam: ExamCode;
  mode: EvalAnotherWayMode;
  seed: number;
  list: boolean;
  json: boolean;
  baseUrl: string;
  cookie?: string;
  out?: string;
  resume: boolean;
  screenshotsDir?: string;
  limit?: number;
  contentDir: string;
  startsPerMinute: number;
}

export type ParsedEvalAnotherWayArgs =
  | { help: true }
  | { help: false; options: EvalAnotherWayCliOptions };

export interface PlannedStepPress {
  lessonId: string;
  domainId: string;
  beatId: string;
  beatIndex: number;
  stepTitle: string;
  targetConcept: string;
  authoredWidgetKinds: string[];
  authoredWidgetTitles: string[];
}

export interface PlannedWrongFirstTryCase extends PlannedStepPress {
  assetId: string;
  checkId: string;
  prompt: string;
  wrongOptionId: string;
  wrongOptionLabel: string;
  rightOptionLabels: string[];
}

export interface EvalAnotherWayPlan {
  exam?: ExamCode;
  seed: number;
  mode: EvalAnotherWayMode;
  presses38: PlannedStepPress[];
  wrongFirstTry10: PlannedWrongFirstTryCase[];
  threePresses12: PlannedStepPress[];
}

export interface LivePressChecks {
  hasError: boolean;
  hasRawToolMarkupOrJson: boolean;
  hasRightChoiceLeak: boolean;
  promisesUnopenedView: boolean;
  withinHeightLimit: boolean;
  passed: boolean;
}

export interface LivePressResult {
  lessonId: string;
  domainId: string;
  beatId: string;
  beatIndex: number;
  stepTitle: string;
  targetConcept: string;
  authoredWidgetKinds: string[];
  viewOpened: boolean;
  widgetKind: string | null;
  surfaceId: string | null;
  viewTitle: string | null;
  introText: string;
  tutorAnnotation: string | null;
  viewVisibleMs: number | null;
  totalMs: number | null;
  measuredHeightPx: number | null;
  screenshotPath: string | null;
  checks: LivePressChecks;
  error?: string;
}

export interface WrongFirstTryLiveResult extends LivePressResult {
  assetId: string;
  wrongOptionId: string;
  wrongOptionLabel: string;
  rightOptionLabels: string[];
}

export interface ThreePressesLiveResult {
  lessonId: string;
  domainId: string;
  beatId: string;
  beatIndex: number;
  stepTitle: string;
  targetConcept: string;
  presses: LivePressResult[];
  extraViewsCount: number;
  press3OpenedNoView: boolean;
  press3HasWords: boolean;
  withinTwoViewCap: boolean;
  passed: boolean;
}

export interface LatencySummary {
  count: number;
  medianMs: number | null;
  p95Ms: number | null;
  meetsMedianTarget: boolean;
  meetsP95Target: boolean;
}

export interface EvalAnotherWayReport {
  schemaVersion: 1;
  issueRef: 'issue-167';
  exam?: ExamCode;
  generatedAt: string;
  mode: EvalAnotherWayMode;
  seed: number;
  baseUrl: string;
  latency38: LatencySummary;
  presses38: LivePressResult[];
  wrongFirstTry10: WrongFirstTryLiveResult[];
  threePresses12: ThreePressesLiveResult[];
}

const RIGHT_CHOICE_LEAK_RE =
  /(?:["']?(?:(?:right|correct)[_-]?choices?(?:[_-]?ids?)?|is[_-]?right)["']?\s*[:=])/i;

export function assertNotInCi(env: Readonly<Record<string, string | undefined>> = process.env): void {
  const ci = (env.CI ?? '').trim().toLowerCase();
  if (ci === 'true' || ci === '1' || ci === 'yes') {
    throw new Error(
      'scripts/eval-another-way.ts live runs are forbidden in CI. Run locally post-merge.'
    );
  }
}

export function formatEvalAnotherWayHelp(): string {
  return [
    'Usage: npx tsx scripts/eval-another-way.ts [options]',
    '',
    'Post-merge manual live evaluation runner for Ticket #167 (NEVER run in CI).',
    '',
    'Options:',
    '  --exam <code>         Exam code to evaluate (default: ccar-f)',
    '  --mode <name>         38-presses | wrong-first-try | three-presses | all (default: 38-presses)',
    '  --seed <int>          Deterministic seed for Step selection (default: 167)',
    '  --list                Print the deterministic selection plan and exit (no network/DB/LLM)',
    '  --json                With --list, emit JSON instead of human-readable text',
    '  --base-url <url>      Running app origin for live runs (default: http://127.0.0.1:3000)',
    '  --cookie <header>     Authenticated session Cookie header for live runs',
    '  --out <base>          Base output path (writes <base>.json and <base>.md; required for live runs)',
    '  --resume              Keep completed cases already in <base>.json and continue',
    '  --screenshots <dir>   Capture Playwright PNG screenshots & measure DOM opening height',
    '  --limit <N>           Run only the first N cases in each selected mode',
    '  --content-dir <dir>   Public content directory (default: resolved from Exam registry)',
    '  --starts-per-minute <N>  Pace live turns (default: 5)',
    '  -h, --help            Show this help message',
  ].join('\n');
}

export function parseEvalAnotherWayArgs(argv: readonly string[]): ParsedEvalAnotherWayArgs {
  if (argv.includes('-h') || argv.includes('--help')) {
    return { help: true };
  }
  const parsed = parseFlags(argv, {
    values: [
      '--exam',
      '--mode',
      '--seed',
      '--base-url',
      '--cookie',
      '--out',
      '--screenshots',
      '--limit',
      '--content-dir',
      '--starts-per-minute',
    ],
    switches: ['--list', '--json', '--resume'],
  });

  const exam = parseExamOption(parsed.values['--exam']);

  const rawMode = parsed.values['--mode'] ?? '38-presses';
  if (!EVAL_ANOTHER_WAY_MODES.includes(rawMode as EvalAnotherWayMode)) {
    throw new Error(
      `--mode must be one of ${EVAL_ANOTHER_WAY_MODES.join(', ')}, received "${rawMode}".`
    );
  }

  const rawSeed = parsed.values['--seed'] ?? '167';
  const seed = Number.parseInt(rawSeed, 10);
  if (!Number.isFinite(seed) || String(seed) !== rawSeed.trim()) {
    throw new Error(`--seed must be an integer, received "${rawSeed}".`);
  }

  let limit: number | undefined;
  if (parsed.values['--limit'] !== undefined) {
    limit = Number.parseInt(parsed.values['--limit'], 10);
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new Error(`--limit must be a positive integer, received "${parsed.values['--limit']}".`);
    }
  }

  const rawSpm = parsed.values['--starts-per-minute'];
  const startsPerMinute = rawSpm ? Number.parseFloat(rawSpm) : DEFAULT_STARTS_PER_MINUTE;
  if (!Number.isFinite(startsPerMinute) || startsPerMinute <= 0) {
    throw new Error(`--starts-per-minute must be positive, received "${rawSpm}".`);
  }

  const contentDir =
    parsed.values['--content-dir'] ??
    (exam === 'ccar-f' ? 'content' : resolveScriptPublicDirForExam(exam));

  return {
    help: false,
    options: {
      exam,
      mode: rawMode as EvalAnotherWayMode,
      seed,
      list: parsed.switches.has('--list'),
      json: parsed.switches.has('--json'),
      baseUrl: (parsed.values['--base-url'] ?? 'http://127.0.0.1:3000').replace(/\/+$/, ''),
      cookie: parsed.values['--cookie'],
      out: parsed.values['--out'],
      resume: parsed.switches.has('--resume'),
      screenshotsDir: parsed.values['--screenshots'],
      limit,
      contentDir,
      startsPerMinute,
    },
  };
}

/** Deterministic Mulberry32 PRNG for reproducible seeded Step sampling. */
function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildDomainByTopicId(release: LoadedContentRelease): Map<string, string> {
  return new Map(release.syllabus.topics.map((topic) => [topic.topic_id, topic.domain_id]));
}

function domainOfLesson(
  bundle: LoadedLessonBundle,
  domainByTopicId: ReadonlyMap<string, string>,
  exam: ExamCode
): string {
  const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
  const domainId = domainByTopicId.get(effectiveLesson.topic_id);
  if (!domainId) {
    throw new Error(
      `Lesson "${effectiveLesson.lesson_id}" topic "${effectiveLesson.topic_id}" has no Exam Domain in syllabus for exam "${exam}".`
    );
  }
  return domainId;
}

function buildStepPlan(
  bundle: LoadedLessonBundle,
  beatIndex: number,
  domainByTopicId: ReadonlyMap<string, string>,
  exam: ExamCode
): PlannedStepPress {
  const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
  const beat = effectiveLesson.teaching_beats[beatIndex];
  const assetById = new Map<string, WidgetAssetDocument>(
    bundle.assets.map((loaded) => [loaded.asset.asset_id, loaded.asset])
  );
  const authoredAssets = beat.asset_ids
    .map((id) => assetById.get(id))
    .filter((a): a is WidgetAssetDocument => Boolean(a));
  return {
    lessonId: effectiveLesson.lesson_id,
    domainId: domainOfLesson(bundle, domainByTopicId, exam),
    beatId: beat.beat_id,
    beatIndex,
    stepTitle: beat.learner?.title?.trim() || beat.title,
    targetConcept: beat.target_concept.trim(),
    authoredWidgetKinds: authoredAssets.map((a) => a.widget_kind),
    authoredWidgetTitles: authoredAssets.map((a) => a.title),
  };
}

function shuffleWithPrng<T>(items: readonly T[], next: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Picks up to `count` items spread evenly across domains (round-robin over shuffled domain buckets). */
function pickStratifiedByDomain<T extends { domainId: string; lessonId: string }>(
  candidates: readonly T[],
  count: number,
  next: () => number
): T[] {
  const byDomain = new Map<string, T[]>();
  for (const c of candidates) {
    const bucket = byDomain.get(c.domainId) ?? [];
    bucket.push(c);
    byDomain.set(c.domainId, bucket);
  }
  const domains = [...byDomain.keys()].sort();
  for (const d of domains) {
    byDomain.set(d, shuffleWithPrng(byDomain.get(d) ?? [], next));
  }
  const picked: T[] = [];
  const usedLessons = new Set<string>();
  let progress = true;
  while (picked.length < count && progress) {
    progress = false;
    for (const d of domains) {
      if (picked.length >= count) break;
      const bucket = byDomain.get(d) ?? [];
      while (bucket.length > 0) {
        const candidate = bucket.shift()!;
        if (usedLessons.has(candidate.lessonId)) continue;
        usedLessons.add(candidate.lessonId);
        picked.push(candidate);
        progress = true;
        break;
      }
    }
  }
  return picked;
}

export function buildEvalAnotherWayPlan(
  release: LoadedContentRelease,
  options: { mode: EvalAnotherWayMode; seed: number; limit?: number; exam?: string }
): EvalAnotherWayPlan {
  const exam = parseExamOption(options.exam ?? release.syllabus.exam_code);
  const domainByTopicId = buildDomainByTopicId(release);
  const sortedLessons = [...release.lessons].sort((a, b) =>
    a.lesson.lesson_id.localeCompare(b.lesson.lesson_id)
  );
  if (sortedLessons.length === 0) {
    throw new Error(`No Lessons found in release for exam "${exam}".`);
  }
  const rand38 = createPrng(options.seed);
  const randWrong = createPrng(options.seed ^ 0x51a7c3);
  const randThree = createPrng(options.seed ^ 0x9e3779b9);

  const want38 = options.mode === '38-presses' || options.mode === 'all';
  const wantWrong = options.mode === 'wrong-first-try' || options.mode === 'all';
  const wantThree = options.mode === 'three-presses' || options.mode === 'all';

  const usedStepKeys = new Set<string>();
  let presses38: PlannedStepPress[] = [];
  if (want38) {
    presses38 = sortedLessons.map((bundle) => {
      const effective = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
      if (effective.teaching_beats.length === 0) {
        throw new Error(`Lesson "${effective.lesson_id}" has zero teaching_beats for exam "${exam}".`);
      }
      const idx = Math.floor(rand38() * effective.teaching_beats.length);
      return buildStepPlan(bundle, idx, domainByTopicId, exam);
    });
    if (options.limit) presses38 = presses38.slice(0, options.limit);
    for (const item of presses38) {
      usedStepKeys.add(`${item.lessonId}::${item.beatId}`);
    }
  }

  let wrongFirstTry10: PlannedWrongFirstTryCase[] = [];
  if (wantWrong) {
    const candidates: PlannedWrongFirstTryCase[] = [];
    for (const bundle of sortedLessons) {
      const effective = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
      const assetById = new Map<string, WidgetAssetDocument>(
        bundle.assets.map((loaded) => [loaded.asset.asset_id, loaded.asset])
      );
      effective.teaching_beats.forEach((beat, beatIndex) => {
        for (const aid of beat.asset_ids) {
          const asset = assetById.get(aid);
          if (!asset || asset.widget_kind !== 'concept_check') continue;
          const rightIds = new Set(asset.server_only.correct_option_ids);
          const wrongOptions = asset.options.filter((opt) => !rightIds.has(opt.option_id));
          const rightOptions = asset.options.filter((opt) => rightIds.has(opt.option_id));
          if (wrongOptions.length === 0 || rightOptions.length === 0) continue;
          const wrongPick = wrongOptions[Math.floor(randWrong() * wrongOptions.length)];
          candidates.push({
            ...buildStepPlan(bundle, beatIndex, domainByTopicId, exam),
            assetId: asset.asset_id,
            checkId: asset.check_id,
            prompt: asset.prompt_markdown.trim(),
            wrongOptionId: wrongPick.option_id,
            wrongOptionLabel: wrongPick.label.trim(),
            rightOptionLabels: rightOptions.map((o) => o.label.trim()),
          });
        }
      });
    }
    if (candidates.length === 0) {
      throw new Error(
        `No Quick-check (concept_check) Steps with both right and wrong options found for exam "${exam}".`
      );
    }
    const availableWrongLessons = new Set(candidates.map((c) => c.lessonId)).size;
    const wrongTarget = Math.min(10, availableWrongLessons);
    const preferredCandidates =
      options.mode === 'all'
        ? candidates.filter((c) => !usedStepKeys.has(`${c.lessonId}::${c.beatId}`))
        : candidates;
    const preferredLessonCount = new Set(preferredCandidates.map((c) => c.lessonId)).size;
    wrongFirstTry10 = pickStratifiedByDomain(
      preferredLessonCount >= wrongTarget ? preferredCandidates : candidates,
      wrongTarget,
      randWrong
    );
    if (options.limit) wrongFirstTry10 = wrongFirstTry10.slice(0, options.limit);
    for (const item of wrongFirstTry10) {
      usedStepKeys.add(`${item.lessonId}::${item.beatId}`);
    }
  }

  let threePresses12: PlannedStepPress[] = [];
  if (wantThree) {
    const allStepCandidates = sortedLessons.map((bundle) => {
      const effective = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
      if (effective.teaching_beats.length === 0) {
        throw new Error(`Lesson "${effective.lesson_id}" has zero teaching_beats for exam "${exam}".`);
      }
      const availableIndices = effective.teaching_beats
        .map((beat, idx) => ({ idx, key: `${effective.lesson_id}::${beat.beat_id}` }))
        .filter((entry) => options.mode !== 'all' || !usedStepKeys.has(entry.key))
        .map((entry) => entry.idx);
      const pool =
        availableIndices.length > 0
          ? availableIndices
          : effective.teaching_beats.map((_, idx) => idx);
      const idx = pool[Math.floor(randThree() * pool.length)];
      return buildStepPlan(bundle, idx, domainByTopicId, exam);
    });
    const threeTarget = Math.min(12, allStepCandidates.length);
    threePresses12 = pickStratifiedByDomain(allStepCandidates, threeTarget, randThree);
    if (options.limit) threePresses12 = threePresses12.slice(0, options.limit);
  }

  return {
    exam,
    seed: options.seed,
    mode: options.mode,
    presses38,
    wrongFirstTry10,
    threePresses12,
  };
}

export function summarizeLatency(valuesMs: readonly number[]): LatencySummary {
  const sorted = valuesMs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return {
      count: 0,
      medianMs: null,
      p95Ms: null,
      meetsMedianTarget: false,
      meetsP95Target: false,
    };
  }
  const medianMs = computeMedian(sorted);
  const p95Index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  const p95Ms = Math.round(sorted[p95Index] * 10) / 10;
  const roundedMedian = medianMs === null ? null : Math.round(medianMs * 10) / 10;
  return {
    count: sorted.length,
    medianMs: roundedMedian,
    p95Ms,
    meetsMedianTarget: roundedMedian !== null && roundedMedian <= MEDIAN_VIEW_VISIBLE_TARGET_MS,
    meetsP95Target: p95Ms <= P95_VIEW_VISIBLE_TARGET_MS,
  };
}

export function evaluateLivePressChecks(input: {
  viewOpened: boolean;
  introText: string;
  rawSse: string;
  measuredHeightPx: number | null;
  error?: string | null;
  requireMeasuredHeight?: boolean;
}): LivePressChecks {
  const hasError = Boolean(input.error);
  const hasRawToolMarkupOrJson =
    stripRawToolMarkupAndWidgetJson(input.introText) !== input.introText;
  const hasRightChoiceLeak = RIGHT_CHOICE_LEAK_RE.test(input.rawSse);
  const promisesUnopened = !input.viewOpened && promisesUnopenedView(input.introText);
  const withinHeightLimit =
    input.measuredHeightPx !== null
      ? input.measuredHeightPx <= WIDGET_MAX_DEFAULT_HEIGHT_PX
      : !(input.requireMeasuredHeight && input.viewOpened);
  return {
    hasError,
    hasRawToolMarkupOrJson,
    hasRightChoiceLeak,
    promisesUnopenedView: promisesUnopened,
    withinHeightLimit,
    passed:
      !hasError &&
      !hasRawToolMarkupOrJson &&
      !hasRightChoiceLeak &&
      !promisesUnopened &&
      withinHeightLimit,
  };
}

export function extractTutorNoteFromA2uiPayload(data: Record<string, unknown>): string | null {
  const readNoteFromObj = (obj: unknown): string | null => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const rec = obj as Record<string, unknown>;
    for (const key of ['tutorAnnotation', 'explanationNote', 'hint'] as const) {
      const val = rec[key];
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
    return null;
  };

  if (Array.isArray(data.messages)) {
    for (const msg of data.messages) {
      if (!msg || typeof msg !== 'object') continue;
      const cs = (msg as Record<string, unknown>).createSurface;
      if (!cs || typeof cs !== 'object') continue;
      const dm = (cs as Record<string, unknown>).dataModel;
      if (!dm || typeof dm !== 'object') continue;
      const direct = readNoteFromObj(dm);
      if (direct) return direct;
      for (const value of Object.values(dm as Record<string, unknown>)) {
        const nested = readNoteFromObj(value);
        if (nested) return nested;
      }
    }
  }
  return readNoteFromObj(data.state);
}

export function parseEvalSseTranscript(rawSse: string): {
  viewOpened: boolean;
  widgetKind: string | null;
  surfaceId: string | null;
  viewTitle: string | null;
  tutorAnnotation: string | null;
  introText: string;
} {
  let viewOpened = false;
  let widgetKind: string | null = null;
  let surfaceId: string | null = null;
  let viewTitle: string | null = null;
  let tutorAnnotation: string | null = null;
  let introText = '';

  for (const line of rawSse.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice(6).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const event = JSON.parse(payload) as Record<string, unknown>;
      if (event.type === 'data-a2ui' && event.data && typeof event.data === 'object') {
        const data = event.data as Record<string, unknown>;
        viewOpened = true;
        widgetKind = typeof data.widgetKind === 'string' ? data.widgetKind : widgetKind;
        surfaceId = typeof data.surfaceId === 'string' ? data.surfaceId : surfaceId;
        viewTitle = typeof data.title === 'string' ? data.title : viewTitle;
        const note = extractTutorNoteFromA2uiPayload(data);
        if (note) tutorAnnotation = note;
      } else if (event.type === 'text-delta' && typeof event.delta === 'string') {
        introText += event.delta;
      }
    } catch {
      // Ignore malformed SSE lines
    }
  }

  return {
    viewOpened,
    widgetKind,
    surfaceId,
    viewTitle,
    tutorAnnotation,
    introText: introText.trim(),
  };
}

export function scoreThreePressSequence(presses: readonly LivePressResult[]): {
  extraViewsCount: number;
  press3OpenedNoView: boolean;
  press3HasWords: boolean;
  withinTwoViewCap: boolean;
  passed: boolean;
} {
  const extraViewsCount = presses.filter((p) => p.viewOpened).length;
  const press3 = presses[2];
  const press3OpenedNoView = Boolean(press3 && !press3.viewOpened);
  const press3HasWords = Boolean(
    press3 &&
      !press3.error &&
      press3.introText.trim().length > 0 &&
      !promisesUnopenedView(press3.introText)
  );
  const withinTwoViewCap = extraViewsCount <= 2;
  const passed =
    presses.length === 3 &&
    extraViewsCount === 2 &&
    press3OpenedNoView &&
    press3HasWords &&
    presses.every((p) => p.checks.passed);
  return {
    extraViewsCount,
    press3OpenedNoView,
    press3HasWords,
    withinTwoViewCap,
    passed,
  };
}

export function formatEvalAnotherWayMarkdown(report: EvalAnotherWayReport): string {
  const lines: string[] = [
    `# Ticket #167 Live Evaluation (${report.mode})`,
    '',
    `- Exam: \`${report.exam ?? 'ccar-f'}\``,
    `- Generated: ${report.generatedAt}`,
    `- Seed: ${report.seed}`,
    `- Target app: ${report.baseUrl}`,
    '',
  ];

  if (report.presses38.length > 0) {
    const opened = report.presses38.filter((r) => r.viewOpened).length;
    const autoPassed = report.presses38.filter((r) => r.checks.passed).length;
    lines.push(
      '## 38 Presses Summary',
      '',
      `- Opened views: ${opened}/${report.presses38.length}`,
      `- Automated checks passed: ${autoPassed}/${report.presses38.length}`,
      `- View-visible latency median: ${report.latency38.medianMs ?? 'n/a'} ms (target <= ${MEDIAN_VIEW_VISIBLE_TARGET_MS} ms: ${report.latency38.meetsMedianTarget ? 'PASS' : 'FAIL'})`,
      `- View-visible latency p95: ${report.latency38.p95Ms ?? 'n/a'} ms (target <= ${P95_VIEW_VISIBLE_TARGET_MS} ms: ${report.latency38.meetsP95Target ? 'PASS' : 'FAIL'})`,
      ''
    );

    for (const [idx, r] of report.presses38.entries()) {
      lines.push(
        `### ${idx + 1}. ${r.lessonId} / ${r.beatId} (${r.stepTitle})`,
        `- **Target concept**: ${r.targetConcept}`,
        `- **Authored widget(s)**: ${r.authoredWidgetKinds.join(', ') || 'none'}`,
        `- **Opened view**: ${r.viewOpened ? `${r.widgetKind} — "${r.viewTitle ?? ''}"` : 'NONE (words only)'}`,
        `- **Latency**: visible=${r.viewVisibleMs ?? 'n/a'} ms, total=${r.totalMs ?? 'n/a'} ms${r.measuredHeightPx !== null ? `, opening height=${r.measuredHeightPx} px` : ''}`,
        `- **Automated checks**: ${r.checks.passed ? 'PASS' : 'FAIL'} (error=${r.checks.hasError}, dsml/json=${r.checks.hasRawToolMarkupOrJson}, rightChoiceLeak=${r.checks.hasRightChoiceLeak}, promisesUnopened=${r.checks.promisesUnopenedView}, heightOk=${r.checks.withinHeightLimit})`,
        `- **Introduction**: ${r.introText.replace(/\n+/g, ' ')}`,
        ...(r.tutorAnnotation ? [`- **From your tutor**: ${r.tutorAnnotation.replace(/\n+/g, ' ')}`] : []),
        ...(r.screenshotPath ? ['', `![${r.lessonId} ${r.beatId}](${r.screenshotPath})`, ''] : []),
        `- **Judge**: about_step_idea=[ ] | true_labels=[ ] | false_claim=[ ] | true_controls=[ ] | notes: `,
        ''
      );
    }
  }

  if (report.wrongFirstTry10.length > 0) {
    lines.push('## 10 Wrong-First-Try Presses', '');
    for (const [idx, r] of report.wrongFirstTry10.entries()) {
      lines.push(
        `### ${idx + 1}. ${r.lessonId} / ${r.beatId} (${r.stepTitle})`,
        `- **Wrong first try picked**: ${r.wrongOptionLabel}`,
        `- **Opened view**: ${r.viewOpened ? `${r.widgetKind} — "${r.viewTitle ?? ''}"` : 'NONE'}`,
        `- **Introduction**: ${r.introText.replace(/\n+/g, ' ')}`,
        `- **Automated checks**: ${r.checks.passed ? 'PASS' : 'FAIL'}`,
        `- **Judge**: addresses_mistake=[ ] | no_answer_leak=[ ] | notes: `,
        ''
      );
    }
  }

  if (report.threePresses12.length > 0) {
    const capOk = report.threePresses12.filter((r) => r.withinTwoViewCap).length;
    const p3Words = report.threePresses12.filter((r) => r.press3OpenedNoView && r.press3HasWords).length;
    const fullPass = report.threePresses12.filter((r) => r.passed).length;
    lines.push(
      '## 12 Three-Presses Summary',
      '',
      `- Full 2-views + words-only pass: ${fullPass}/${report.threePresses12.length}`,
      `- Steps within <= 2 views cap: ${capOk}/${report.threePresses12.length}`,
      `- 3rd press words-only (no view + explanation): ${p3Words}/${report.threePresses12.length}`,
      ''
    );
    for (const [idx, r] of report.threePresses12.entries()) {
      lines.push(
        `### ${idx + 1}. ${r.lessonId} / ${r.beatId} (${r.stepTitle})`,
        `- **Extra views opened**: ${r.extraViewsCount} (pass: ${r.passed}, cap ok: ${r.withinTwoViewCap}, press 3 words-only: ${r.press3OpenedNoView && r.press3HasWords})`,
        ...r.presses.map(
          (p, i) =>
            `  - Press ${i + 1}: ${p.viewOpened ? `${p.widgetKind} — "${p.viewTitle ?? ''}"` : 'WORDS'} | ${p.introText.replace(/\n+/g, ' ').slice(0, 180)}`
        ),
        ''
      );
    }
  }

  return lines.join('\n');
}

async function streamLiveTutorPress(params: {
  baseUrl: string;
  cookie: string;
  exam?: ExamCode;
  sessionId: string;
  beatId: string;
  beatIndex: number;
  logicalTurnId: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  rawSse: string;
  viewOpened: boolean;
  widgetKind: string | null;
  surfaceId: string | null;
  viewTitle: string | null;
  tutorAnnotation: string | null;
  introText: string;
  viewVisibleMs: number | null;
  totalMs: number;
  error?: string;
}> {
  const doFetch = params.fetchImpl ?? fetch;
  const exam = parseExamOption(params.exam);
  let startedAt = performance.now();
  let res: Response | null = null;
  let lastErrorBody = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    startedAt = performance.now();
    const logicalTurnId = attempt === 0 ? params.logicalTurnId : `${params.logicalTurnId}_r${attempt}`;
    res = await doFetch(`${params.baseUrl}/api/tutor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: params.baseUrl,
        Cookie: params.cookie,
      },
      body: JSON.stringify({
        sessionId: params.sessionId,
        exam,
        logicalTurnId,
        showAnotherWay: true,
        beatId: params.beatId,
        beatIndex: params.beatIndex,
        messages: [
          {
            id: `u_${logicalTurnId}`,
            role: 'user',
            parts: [{ type: 'text', text: 'Show me another way' }],
          },
        ],
      }),
    });
    if (res.ok && res.body) break;
    lastErrorBody = await res.text().catch(() => '');
    if (res.status === 429 && attempt < 2) {
      let waitSec = Number(res.headers.get('retry-after') ?? '');
      if (!Number.isFinite(waitSec) || waitSec <= 0) {
        try {
          const parsed = JSON.parse(lastErrorBody) as { retryAfterSeconds?: number; retryAfterSec?: number };
          waitSec = Number(parsed.retryAfterSeconds ?? parsed.retryAfterSec ?? 15);
        } catch {
          waitSec = 15;
        }
      }
      const sleepMs = Math.min(65_000, Math.max(1_000, Math.ceil(waitSec + 1) * 1000));
      await new Promise((resolve) => setTimeout(resolve, sleepMs));
      continue;
    }
    break;
  }
  if (!res || !res.ok || !res.body) {
    return {
      rawSse: lastErrorBody,
      viewOpened: false,
      widgetKind: null,
      surfaceId: null,
      viewTitle: null,
      tutorAnnotation: null,
      introText: '',
      viewVisibleMs: null,
      totalMs: Math.round((performance.now() - startedAt) * 10) / 10,
      error: `HTTP ${res?.status ?? 0}`,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rawSse = '';
  let buffer = '';
  let viewOpened = false;
  let widgetKind: string | null = null;
  let surfaceId: string | null = null;
  let viewTitle: string | null = null;
  let tutorAnnotation: string | null = null;
  let introText = '';
  let viewVisibleMs: number | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    rawSse += chunk;
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const event = JSON.parse(payload) as Record<string, unknown>;
        if (event.type === 'data-a2ui' && event.data && typeof event.data === 'object') {
          const data = event.data as Record<string, unknown>;
          if (!viewOpened) {
            viewOpened = true;
            viewVisibleMs = Math.round((performance.now() - startedAt) * 10) / 10;
          }
          widgetKind = typeof data.widgetKind === 'string' ? data.widgetKind : widgetKind;
          surfaceId = typeof data.surfaceId === 'string' ? data.surfaceId : surfaceId;
          viewTitle = typeof data.title === 'string' ? data.title : viewTitle;
          const note = extractTutorNoteFromA2uiPayload(data);
          if (note) {
            tutorAnnotation = note;
          }
        } else if (event.type === 'text-delta' && typeof event.delta === 'string') {
          introText += event.delta;
        }
      } catch {
        // Ignore malformed SSE lines
      }
    }
  }

  return {
    rawSse,
    viewOpened,
    widgetKind,
    surfaceId,
    viewTitle,
    tutorAnnotation,
    introText: introText.trim(),
    viewVisibleMs,
    totalMs: Math.round((performance.now() - startedAt) * 10) / 10,
  };
}

export async function openStepSession(params: {
  baseUrl: string;
  cookie: string;
  exam?: string;
  lessonId: string;
  beatIndex: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  sessionId: string;
  surfaces: Array<{ surfaceId: string; widgetKind: string; assetId?: string }>;
}> {
  const doFetch = params.fetchImpl ?? fetch;
  const exam = parseExamOption(params.exam);
  const sessRes = await doFetch(
    `${params.baseUrl}/api/lesson/session?exam=${encodeURIComponent(exam)}&lessonId=${encodeURIComponent(params.lessonId)}`,
    { headers: { Cookie: params.cookie } }
  );
  if (!sessRes.ok) {
    throw new Error(`GET /api/lesson/session failed (${sessRes.status}) for ${params.lessonId}`);
  }
  const sess = (await sessRes.json()) as {
    sessionId: string;
    surfaces: Array<{ surfaceId: string; widgetKind: string; assetId?: string }>;
    progress?: { currentBeatIndex?: number };
    lessonView?: string;
  };
  const needsNavigation =
    sess.progress?.currentBeatIndex !== params.beatIndex ||
    (sess.lessonView !== undefined && sess.lessonView !== 'step');
  if (!needsNavigation) {
    return sess;
  }
  const navRes = await doFetch(`${params.baseUrl}/api/lesson/progress`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: params.baseUrl,
      Cookie: params.cookie,
    },
    body: JSON.stringify({
      sessionId: sess.sessionId,
      exam,
      action: 'go_to_beat',
      beatIndex: params.beatIndex,
    }),
  });
  if (!navRes.ok) {
    throw new Error(`POST /api/lesson/progress failed (${navRes.status}) for ${params.lessonId}`);
  }
  const freshRes = await doFetch(
    `${params.baseUrl}/api/lesson/session?exam=${encodeURIComponent(exam)}&sessionId=${encodeURIComponent(sess.sessionId)}`,
    { headers: { Cookie: params.cookie } }
  );
  if (!freshRes.ok) return sess;
  return (await freshRes.json()) as {
    sessionId: string;
    surfaces: Array<{ surfaceId: string; widgetKind: string; assetId?: string }>;
  };
}

async function captureViewScreenshot(params: {
  baseUrl: string;
  cookie: string;
  exam?: ExamCode;
  lessonId: string;
  beatId: string;
  surfaceId: string;
  screenshotsDir: string;
}): Promise<{ screenshotPath: string | null; measuredHeightPx: number | null }> {
  const { chromium } = await import('@playwright/test');
  const exam = parseExamOption(params.exam);
  await fs.mkdir(params.screenshotsDir, { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1512, height: 850 } });
    const parsedUrl = new URL(params.baseUrl);
    const cookiePairs = params.cookie
      .split(';')
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair) => {
        const eq = pair.indexOf('=');
        return eq > 0 ? { name: pair.slice(0, eq), value: pair.slice(eq + 1) } : null;
      })
      .filter((c): c is { name: string; value: string } => Boolean(c));
    if (cookiePairs.length > 0) {
      await context.addCookies(
        cookiePairs.map((c) => ({
          name: c.name,
          value: c.value,
          domain: parsedUrl.hostname,
          path: '/',
        }))
      );
    }
    const page = await context.newPage();
    await page.goto(
      `${params.baseUrl}/lessons/${encodeURIComponent(params.lessonId)}?exam=${encodeURIComponent(exam)}`,
      {
        waitUntil: 'networkidle',
      }
    );
    const surfaceLocator = page.getByTestId(`lesson-surface-${params.surfaceId}`).first();
    const fallbackLocator = page.getByTestId('extra-widgets-region').first();
    let target = surfaceLocator;
    const foundSurface = await surfaceLocator
      .waitFor({ state: 'visible', timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (!foundSurface) {
      target = fallbackLocator;
      await fallbackLocator.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    }
    await target.scrollIntoViewIfNeeded().catch(() => {});
    const box = await target.boundingBox().catch(() => null);
    const fileName = `${params.lessonId}__${params.beatId}.png`;
    const filePath = path.join(params.screenshotsDir, fileName);
    if (box) {
      await target.screenshot({ path: filePath });
    } else {
      await page.screenshot({ path: filePath, fullPage: true });
    }
    return {
      screenshotPath: filePath,
      measuredHeightPx: box ? Math.round(box.height) : null,
    };
  } finally {
    await browser.close();
  }
}

export async function runLiveEvaluation(
  plan: EvalAnotherWayPlan,
  options: EvalAnotherWayCliOptions,
  deps?: { fetchImpl?: typeof fetch; skipCiGuard?: boolean }
): Promise<EvalAnotherWayReport> {
  if (!deps?.skipCiGuard) assertNotInCi();
  if (!options.out) {
    throw new Error('--out is required for live runs so results are saved after every case.');
  }
  if (!options.cookie) {
    throw new Error('--cookie is required for live runs (pass your local session Cookie header).');
  }

  const exam = parseExamOption(options.exam);
  const doFetch = deps?.fetchImpl ?? fetch;
  const jsonPath = `${options.out}.json`;
  const mdPath = `${options.out}.md`;
  const waitForStart = createStartPacer(options.startsPerMinute);

  let report: EvalAnotherWayReport = {
    schemaVersion: 1,
    issueRef: 'issue-167',
    exam,
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    seed: options.seed,
    baseUrl: options.baseUrl,
    latency38: summarizeLatency([]),
    presses38: [],
    wrongFirstTry10: [],
    threePresses12: [],
  };

  if (options.resume) {
    let existingRaw: string | null = null;
    try {
      existingRaw = await fs.readFile(jsonPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
    if (existingRaw !== null) {
      const existing = JSON.parse(existingRaw) as EvalAnotherWayReport;
      const existingExam = parseExamOption(existing.exam);
      if (existingExam !== exam) {
        throw new Error(
          `Cannot resume ${jsonPath}: saved report is for exam "${existingExam}", not "${exam}".`
        );
      }
      report = { ...report, ...existing, exam };
    }
  }

  const persist = async () => {
    report.generatedAt = new Date().toISOString();
    report.latency38 = summarizeLatency(
      report.presses38
        .map((r) => r.viewVisibleMs)
        .filter((v): v is number => typeof v === 'number')
    );
    await writeJsonAtomic(jsonPath, report);
    await writeFileAtomic(mdPath, `${formatEvalAnotherWayMarkdown(report)}\n`);
  };

  // 1. 38 presses
  const done38 = new Set(report.presses38.map((r) => `${r.lessonId}::${r.beatId}`));
  for (const [idx, item] of plan.presses38.entries()) {
    const key = `${item.lessonId}::${item.beatId}`;
    if (done38.has(key)) continue;
    await waitForStart();
    const sess = await openStepSession({
      baseUrl: options.baseUrl,
      cookie: options.cookie,
      exam,
      lessonId: item.lessonId,
      beatIndex: item.beatIndex,
      fetchImpl: doFetch,
    });
    const press = await streamLiveTutorPress({
      baseUrl: options.baseUrl,
      cookie: options.cookie,
      exam,
      sessionId: sess.sessionId,
      beatId: item.beatId,
      beatIndex: item.beatIndex,
      logicalTurnId: `eval167_38_${options.seed}_${idx}_${Date.now()}`,
      fetchImpl: doFetch,
    });
    let screenshotPath: string | null = null;
    let measuredHeightPx: number | null = null;
    if (options.screenshotsDir && press.viewOpened && press.surfaceId) {
      const shot = await captureViewScreenshot({
        baseUrl: options.baseUrl,
        cookie: options.cookie,
        exam,
        lessonId: item.lessonId,
        beatId: item.beatId,
        surfaceId: press.surfaceId,
        screenshotsDir: options.screenshotsDir,
      });
      screenshotPath = shot.screenshotPath;
      measuredHeightPx = shot.measuredHeightPx;
    }
    const checks = evaluateLivePressChecks({
      viewOpened: press.viewOpened,
      introText: press.introText,
      rawSse: press.rawSse,
      measuredHeightPx,
      error: press.error,
      requireMeasuredHeight: Boolean(options.screenshotsDir),
    });
    report.presses38.push({
      lessonId: item.lessonId,
      domainId: item.domainId,
      beatId: item.beatId,
      beatIndex: item.beatIndex,
      stepTitle: item.stepTitle,
      targetConcept: item.targetConcept,
      authoredWidgetKinds: item.authoredWidgetKinds,
      viewOpened: press.viewOpened,
      widgetKind: press.widgetKind,
      surfaceId: press.surfaceId,
      viewTitle: press.viewTitle,
      introText: press.introText,
      tutorAnnotation: press.tutorAnnotation,
      viewVisibleMs: press.viewVisibleMs,
      totalMs: press.totalMs,
      measuredHeightPx,
      screenshotPath,
      checks,
      ...(press.error ? { error: press.error } : {}),
    });
    await persist();
    console.error(
      `[38-presses ${idx + 1}/${plan.presses38.length}] ${item.lessonId}/${item.beatId} -> ${
        press.viewOpened ? press.widgetKind : 'WORDS'
      } (${press.viewVisibleMs ?? 'n/a'}ms, checks=${checks.passed ? 'PASS' : 'FAIL'})`
    );
  }

  // 2. 10 wrong-first-try presses
  const doneWrong = new Set(report.wrongFirstTry10.map((r) => `${r.lessonId}::${r.beatId}`));
  for (const [idx, item] of plan.wrongFirstTry10.entries()) {
    const key = `${item.lessonId}::${item.beatId}`;
    if (doneWrong.has(key)) continue;
    await waitForStart();
    const sess = await openStepSession({
      baseUrl: options.baseUrl,
      cookie: options.cookie,
      exam,
      lessonId: item.lessonId,
      beatIndex: item.beatIndex,
      fetchImpl: doFetch,
    });
    const surfaceId =
      sess.surfaces.find((s) => s.assetId === item.assetId)?.surfaceId ?? `inline_${item.assetId}`;
    const rpcRes = await doFetch(`${options.baseUrl}/api/a2ui/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: options.baseUrl,
        Cookie: options.cookie,
      },
      body: JSON.stringify({
        sessionId: sess.sessionId,
        exam,
        surfaceId,
        submissionId: `eval167_wrong_${options.seed}_${idx}_${Date.now()}`,
        fn: 'checkConceptAnswer',
        args: { selectedOptionId: item.wrongOptionId },
      }),
    });
    const rpcError = !rpcRes.ok
      ? `Wrong-first-try RPC failed (HTTP ${rpcRes.status}): ${(await rpcRes.text().catch(() => '')).slice(0, 160)}`
      : undefined;
    const press = rpcError
      ? {
          rawSse: '',
          viewOpened: false,
          widgetKind: null,
          surfaceId: null,
          viewTitle: null,
          tutorAnnotation: null,
          introText: '',
          viewVisibleMs: null,
          totalMs: 0,
          error: rpcError,
        }
      : await streamLiveTutorPress({
          baseUrl: options.baseUrl,
          cookie: options.cookie,
          exam,
          sessionId: sess.sessionId,
          beatId: item.beatId,
          beatIndex: item.beatIndex,
          logicalTurnId: `eval167_wft_${options.seed}_${idx}_${Date.now()}`,
          fetchImpl: doFetch,
        });
    const checks = evaluateLivePressChecks({
      viewOpened: press.viewOpened,
      introText: press.introText,
      rawSse: press.rawSse,
      measuredHeightPx: null,
      error: press.error,
    });
    report.wrongFirstTry10.push({
      lessonId: item.lessonId,
      domainId: item.domainId,
      beatId: item.beatId,
      beatIndex: item.beatIndex,
      stepTitle: item.stepTitle,
      targetConcept: item.targetConcept,
      authoredWidgetKinds: item.authoredWidgetKinds,
      assetId: item.assetId,
      wrongOptionId: item.wrongOptionId,
      wrongOptionLabel: item.wrongOptionLabel,
      rightOptionLabels: item.rightOptionLabels,
      viewOpened: press.viewOpened,
      widgetKind: press.widgetKind,
      surfaceId: press.surfaceId,
      viewTitle: press.viewTitle,
      introText: press.introText,
      tutorAnnotation: press.tutorAnnotation,
      viewVisibleMs: press.viewVisibleMs,
      totalMs: press.totalMs,
      measuredHeightPx: null,
      screenshotPath: null,
      checks,
      ...(press.error ? { error: press.error } : {}),
    });
    await persist();
  }

  // 3. 12 three-presses
  const doneThree = new Set(report.threePresses12.map((r) => `${r.lessonId}::${r.beatId}`));
  for (const [idx, item] of plan.threePresses12.entries()) {
    const key = `${item.lessonId}::${item.beatId}`;
    if (doneThree.has(key)) continue;
    const sess = await openStepSession({
      baseUrl: options.baseUrl,
      cookie: options.cookie,
      exam,
      lessonId: item.lessonId,
      beatIndex: item.beatIndex,
      fetchImpl: doFetch,
    });
    const presses: LivePressResult[] = [];
    for (let p = 1; p <= 3; p += 1) {
      await waitForStart();
      const press = await streamLiveTutorPress({
        baseUrl: options.baseUrl,
        cookie: options.cookie,
        exam,
        sessionId: sess.sessionId,
        beatId: item.beatId,
        beatIndex: item.beatIndex,
        logicalTurnId: `eval167_3x_${options.seed}_${idx}_p${p}_${Date.now()}`,
        fetchImpl: doFetch,
      });
      presses.push({
        lessonId: item.lessonId,
        domainId: item.domainId,
        beatId: item.beatId,
        beatIndex: item.beatIndex,
        stepTitle: item.stepTitle,
        targetConcept: item.targetConcept,
        authoredWidgetKinds: item.authoredWidgetKinds,
        viewOpened: press.viewOpened,
        widgetKind: press.widgetKind,
        surfaceId: press.surfaceId,
        viewTitle: press.viewTitle,
        introText: press.introText,
        tutorAnnotation: press.tutorAnnotation,
        viewVisibleMs: press.viewVisibleMs,
        totalMs: press.totalMs,
        measuredHeightPx: null,
        screenshotPath: null,
        checks: evaluateLivePressChecks({
          viewOpened: press.viewOpened,
          introText: press.introText,
          rawSse: press.rawSse,
          measuredHeightPx: null,
          error: press.error,
        }),
        ...(press.error ? { error: press.error } : {}),
      });
    }
    const scored = scoreThreePressSequence(presses);
    report.threePresses12.push({
      lessonId: item.lessonId,
      domainId: item.domainId,
      beatId: item.beatId,
      beatIndex: item.beatIndex,
      stepTitle: item.stepTitle,
      targetConcept: item.targetConcept,
      presses,
      ...scored,
    });
    await persist();
  }

  await persist();
  return report;
}

async function main(): Promise<void> {
  loadDotEnvDefaults();
  const parsed = parseEvalAnotherWayArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(formatEvalAnotherWayHelp());
    return;
  }

  const { loadContentRelease } = await import('../src/lib/content/loader');
  const release = await loadContentRelease({
    dir: parsed.options.contentDir,
    publicOnly: true,
    requireApprovals: false,
  });
  const plan = buildEvalAnotherWayPlan(release, {
    exam: parsed.options.exam,
    mode: parsed.options.mode,
    seed: parsed.options.seed,
    limit: parsed.options.limit,
  });

  if (parsed.options.list) {
    if (parsed.options.json) {
      console.log(JSON.stringify(plan, null, 2));
      return;
    }
    console.log(`Exam ${plan.exam ?? parsed.options.exam} — Seed ${plan.seed} (${plan.mode})`);
    if (plan.presses38.length > 0) {
      console.log(`\n38-presses (${plan.presses38.length}):`);
      for (const item of plan.presses38) {
        console.log(`  - ${item.lessonId} [${item.beatIndex}] ${item.beatId}: ${item.stepTitle}`);
      }
    }
    if (plan.wrongFirstTry10.length > 0) {
      console.log(`\nwrong-first-try (${plan.wrongFirstTry10.length}):`);
      for (const item of plan.wrongFirstTry10) {
        console.log(
          `  - ${item.lessonId} [${item.beatIndex}] ${item.beatId} (${item.assetId}) -> wrong=${item.wrongOptionId}`
        );
      }
    }
    if (plan.threePresses12.length > 0) {
      console.log(`\nthree-presses (${plan.threePresses12.length}):`);
      for (const item of plan.threePresses12) {
        console.log(`  - ${item.lessonId} [${item.beatIndex}] ${item.beatId}: ${item.stepTitle}`);
      }
    }
    return;
  }

  const report = await runLiveEvaluation(plan, parsed.options);
  console.log(formatEvalAnotherWayMarkdown(report));
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
