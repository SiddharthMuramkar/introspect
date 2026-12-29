import { readFile } from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import {
  MULTI_SELECT_FIRST_TRY_WRONG_MESSAGE,
  executeDeterministicRpcHandler,
} from '@/lib/a2ui/rpc-handlers';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import {
  applyLearnerDraftMerge,
  compileConceptCheckSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import {
  upsertProductionSurface,
  type ProductionSurfaceRowInternal,
} from '@/lib/a2ui/surface-store';
import {
  buildCompactedPromptContext,
  buildLessonImmutableSystemPrompt,
} from '@/lib/ai/compaction';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type {
  ConceptCheckFirstAttempt,
  ConceptCheckGradingResult,
  PersistedSurfaceDTO,
  SurfaceProjection,
} from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeInternalSurface(params: {
  surfaceId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  state: Record<string, unknown>;
  serverSecrets: Record<string, unknown> | null;
}): ProductionSurfaceRowInternal {
  return {
    sessionId: 'sess_unit',
    surfaceId: params.surfaceId,
    placement: 'inline',
    widgetKind: 'concept_check',
    title: params.title,
    publicSnapshot: params.createSurfaceMessage,
    state: params.state,
    revision: 1,
    isActiveStageTab: false,
    displayOrder: 0,
    serverSecrets: params.serverSecrets,
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
  };
}

function renderConceptCheckHtml(
  surfaceId: string,
  createSurfaceMessage: Record<string, unknown>,
  options?: { isLessonQuiz?: boolean }
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(surfaceId)!;
    const ctx = new ComponentContext(model, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onRevealConceptAnswer: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
            isLessonQuiz: options?.isLessonQuiz,
          },
        },
        React.createElement(ConceptCheckView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&apos;|&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeTextSse(content: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_hint',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_hint',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 160, completion_tokens: 30, total_tokens: 190 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('Issue #106: 2nd-try step Concept Checks (UI, live region, compaction hint context)', () => {
  it('renders between-tries state for single_choice with tried marker, chosen rationale only, Show the answer button, and live region', () => {
    const compiled = compileConceptCheckSurface({
      surfaceId: 'step_chk_single',
      useInlinePrefix: true,
      checkId: 'step_chk_single',
      checkKind: 'single_choice',
      maxAttempts: 2,
      prompt: 'Which hook can block a refund call before it runs?',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'PreToolUse' },
        { id: 'B', label: 'PostToolUse' },
        { id: 'C', label: 'SessionEnd' },
      ],
      answerKey: 'A',
      rationale: 'OVERALL_SECRET_RATIONALE_PRETOOLUSE_BLOCKS_BEFORE_EXECUTION',
      perOptionRationales: {
        A: 'SECRET_A_EXPLANATION_PRETOOLUSE_RUNS_FIRST',
        B: 'PostToolUse runs only after the refund has already happened.',
        C: 'SECRET_C_EXPLANATION_SESSIONEND_IS_TOO_LATE',
      },
      citationIndices: [1],
    });

    const try1 = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_ui_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { selectedOptionId: 'B' },
    });

    const firstRes = try1.result as ConceptCheckFirstAttempt;
    expect(firstRes.isCorrect).toBe(false);
    expect(firstRes.attemptsRemaining).toBe(1);
    expect(firstRes.feedback).toBe('PostToolUse runs only after the refund has already happened.');
    expect(JSON.stringify(firstRes)).not.toContain('correctOptionId');
    expect(JSON.stringify(firstRes)).not.toContain('OVERALL_SECRET_RATIONALE');
    expect(JSON.stringify(firstRes)).not.toContain('SECRET_A_EXPLANATION');
    expect(JSON.stringify(firstRes)).not.toContain('SECRET_C_EXPLANATION');

    // Zero secret keys anywhere in persisted snapshot/state between tries
    assertZeroSecretsSerialized(try1.nextCreateSurfaceMessage, 'test:between-tries', {
      allowGradedFeedbackSlice: true,
      knownSecretLiterals: [
        'OVERALL_SECRET_RATIONALE_PRETOOLUSE_BLOCKS_BEFORE_EXECUTION',
        'SECRET_A_EXPLANATION_PRETOOLUSE_RUNS_FIRST',
        'SECRET_C_EXPLANATION_SESSIONEND_IS_TOO_LATE',
      ],
    });

    const html = renderConceptCheckHtml(compiled.surfaceId, try1.nextCreateSurfaceMessage);
    const text = stripTags(html);

    expect(html).toContain('data-attempt-state="second_try"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain('data-testid="concept-check-option-B"');
    expect(html).toContain('data-tried="true"');
    expect(html).toContain('data-testid="concept-check-tried-badge-B"');
    expect(html).toContain('data-testid="concept-check-show-answer"');
    expect(text).toContain('Not quite — try once more.');
    expect(text).toContain('PostToolUse runs only after the refund has already happened.');
    expect(text).toContain('Show the answer');
    expect(text).toContain('Check answer');
    expect(text).not.toContain('OVERALL_SECRET_RATIONALE');
    expect(text).not.toContain('SECRET_A_EXPLANATION');
    expect(text).not.toContain('SECRET_C_EXPLANATION');
    expect(checkLearnerStringForBannedTerms({ text, followedByInterpolation: false })).toEqual([]);

    // Tried radio option B is disabled while untried options A and C stay enabled (order may be shuffled)
    const labelFor = (id: string) =>
      html.match(new RegExp(`<label\\b[^>]*data-testid="concept-check-option-${id}"[\\s\\S]*?<\\/label>`))?.[0] ??
      '';
    expect(labelFor('B')).toContain('disabled=""');
    expect(labelFor('A')).not.toContain('disabled=""');
    expect(labelFor('C')).not.toContain('disabled=""');
  });

  it('renders multi_select between-tries safely without revealing which choices are wrong or disabling checkboxes', () => {
    const compiled = compileConceptCheckSurface({
      surfaceId: 'step_chk_multi',
      useInlinePrefix: true,
      checkId: 'step_chk_multi',
      checkKind: 'multi_select',
      maxAttempts: 2,
      prompt: 'Select all required handoff fields.',
      examDomain: 'D1',
      taskStatement: '1.4',
      options: [
        { id: 'A', label: 'customerId' },
        { id: 'B', label: 'rootCause' },
        { id: 'C', label: 'favoriteEmoji' },
      ],
      correctOptionIds: ['A', 'B'],
      rationale: 'OVERALL_MULTI_SECRET_RATIONALE_TWO_REQUIRED_FIELDS',
      perOptionRationales: {
        A: 'SECRET_OPT_A_REQUIRED_CUSTOMER_ID',
        B: 'SECRET_OPT_B_REQUIRED_ROOT_CAUSE',
        C: 'SECRET_OPT_C_DECORATIVE_FIELD',
      },
      citationIndices: [1],
    });

    const try1 = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_multi_ui_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { selectedOptionIds: ['A', 'C'] },
    });

    const firstRes = try1.result as ConceptCheckFirstAttempt;
    expect(firstRes.feedback).toBe(MULTI_SELECT_FIRST_TRY_WRONG_MESSAGE);
    const serialized = JSON.stringify(try1.nextCreateSurfaceMessage);
    expect(serialized).not.toContain('SECRET_OPT_A');
    expect(serialized).not.toContain('SECRET_OPT_B');
    expect(serialized).not.toContain('SECRET_OPT_C');
    expect(serialized).not.toContain('OVERALL_MULTI_SECRET_RATIONALE');
    expect(serialized).not.toContain('correctOptionId');
    expect(serialized).not.toContain('correctOptionIds');
    expect(serialized).not.toMatch(/\b2\s+right\b|\b1\s+of\s+2\b/i);

    const html = renderConceptCheckHtml(compiled.surfaceId, try1.nextCreateSurfaceMessage);
    const text = stripTags(html);
    expect(html).toContain('data-attempt-state="second_try"');
    expect(text).toContain(MULTI_SELECT_FIRST_TRY_WRONG_MESSAGE);
    expect(checkLearnerStringForBannedTerms({ text, followedByInterpolation: false })).toEqual([]);
    // Neither A nor C should be marked data-result="wrong" or disabled on multi_select try 1!
    expect(html).not.toContain('data-result="wrong"');
    expect(html).not.toContain('data-result="tried"');
    expect(html).toContain('data-testid="concept-check-tried-badge-A"');
    expect(html).toContain('data-testid="concept-check-tried-badge-C"');
    expect(html).not.toMatch(/<input[^>]+type="checkbox"[^>]+disabled/);
  });

  it('keeps a select-all question clear after the learner clears it between tries', () => {
    const options = ['A', 'B', 'C'].map((id) => ({ id, label: `Choice ${id}` }));
    const compiled = compileConceptCheckSurface({
      surfaceId: 'step_chk_cleared',
      useInlinePrefix: true,
      checkId: 'step_chk_cleared',
      checkKind: 'multi_select',
      maxAttempts: 2,
      prompt: 'Pick all that apply.',
      examDomain: 'D1',
      taskStatement: '1.4',
      options,
      correctOptionIds: ['A', 'B'],
      rationale: 'Both are needed.',
      citationIndices: [],
    });
    const try1 = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_cleared_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { selectedOptionIds: ['A', 'C'] },
    });
    const countChecked = (message: Record<string, unknown>) =>
      renderConceptCheckHtml(compiled.surfaceId, message).match(/checked=""/g)?.length ?? 0;
    expect(countChecked(try1.nextCreateSurfaceMessage)).toBe(2);
    expect(
      countChecked(applyLearnerDraftMerge(try1.nextCreateSurfaceMessage, { selectedOptionIds: [] }))
    ).toBe(0);
  });

  it('ignores a late selection save for a tried option or a graded check', () => {
    const compiled = compileConceptCheckSurface({
      surfaceId: 'step_chk_late',
      useInlinePrefix: true,
      checkId: 'step_chk_late',
      checkKind: 'single_choice',
      maxAttempts: 2,
      prompt: 'Pick one.',
      examDomain: 'D1',
      taskStatement: '1.4',
      options: ['A', 'B', 'C'].map((id) => ({ id, label: `Choice ${id}` })),
      answerKey: 'A',
      rationale: 'A is right.',
      citationIndices: [],
    });
    const answer = (
      message: Record<string, unknown>,
      submissionId: string,
      args: Record<string, unknown>
    ) =>
      executeDeterministicRpcHandler({
        fn: 'checkConceptAnswer',
        submissionId,
        surface: makeInternalSurface({
          surfaceId: compiled.surfaceId,
          title: compiled.title,
          createSurfaceMessage: message,
          state: extractSurfaceState(message),
          serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
        }),
        args,
      }).nextCreateSurfaceMessage;
    const picked = (message: Record<string, unknown>, id: string) =>
      extractSurfaceState(applyLearnerDraftMerge(message, { selectedOptionIds: [id] }))
        .selectedOptionId;

    const afterTry1 = answer(compiled.createSurfaceMessage, 'late_1', { selectedOptionId: 'B' });
    expect(picked(afterTry1, 'B')).toBeNull();
    expect(picked(afterTry1, 'C')).toBe('C');
    const graded = answer(afterTry1, 'late_2', { selectedOptionId: 'A' });
    expect(picked(graded, 'C')).toBe('A');
  });

  it('does not let the disabled-choice style hide the tried style', async () => {
    const css = await readFile(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');
    const disabledRule = css.match(/\.choice:has\(:disabled\):not\(:has\(:checked\)\)[^{]*/)?.[0];
    expect(disabledRule).toContain(':not([data-result])');
    expect(css).toContain('.choice[data-result="tried"]');
  });

  it('keeps legacy checks graded before this change showing as finished', () => {
    const compiled = compileConceptCheckSurface({
      surfaceId: 'legacy_chk',
      useInlinePrefix: true,
      checkId: 'legacy_chk',
      checkKind: 'single_choice',
      prompt: 'Legacy check prompt?',
      examDomain: 'D1',
      taskStatement: '1.1',
      options: [
        { id: 'A', label: 'Option A' },
        { id: 'B', label: 'Option B' },
      ],
      answerKey: 'A',
      rationale: 'Option A is right.',
      perOptionRationales: {
        A: 'A works.',
        B: 'B fails.',
      },
      citationIndices: [1],
    });

    // Simulate pre-change persisted state: grading exists, no maxAttempts, no firstAttempt, no attemptNumber
    const legacySnapshot = structuredClone(compiled.createSurfaceMessage);
    const cs = legacySnapshot.createSurface as { dataModel: { conceptCheck: Record<string, unknown> } };
    cs.dataModel.conceptCheck.selectedOptionId = 'B';
    cs.dataModel.conceptCheck.selectedOptionIds = ['B'];
    cs.dataModel.conceptCheck.grading = {
      submissionId: 'legacy_sub_1',
      checkKind: 'single_choice',
      selectedOptionId: 'B',
      selectedOptionIds: ['B'],
      isCorrect: false,
      correctOptionId: 'A',
      correctOptionIds: ['A'],
      rationale: 'Option A is right.',
      perOptionRationales: { A: 'A works.', B: 'B fails.' },
      citationIndices: [1],
      excludedFromMastery: true,
      scoredAt: '2026-12-01T00:00:00.000Z',
    };

    const html = renderConceptCheckHtml(compiled.surfaceId, legacySnapshot);
    expect(html).toContain('data-attempt-state="finished"');
    expect(html).toContain('<fieldset disabled=""');
    expect(html).toContain('Not quite.');
    expect(html).toContain('Option A is right.');
    expect(html).toContain('Discuss with tutor');
    expect(html).not.toContain('Show the answer');

    // Server refuses any new submission on a legacy graded check with 409
    expect(() =>
      executeDeterministicRpcHandler({
        fn: 'checkConceptAnswer',
        submissionId: 'sub_after_legacy',
        surface: makeInternalSurface({
          surfaceId: compiled.surfaceId,
          title: compiled.title,
          createSurfaceMessage: legacySnapshot,
          state: extractSurfaceState(legacySnapshot),
          serverSecrets: { ...compiled.serverSecrets, maxAttempts: 2 },
        }),
        args: { selectedOptionId: 'A' },
      })
    ).toThrow(/already been graded/i);
  });

  it('includes between-tries first answer and hint-not-solution guidance in Tutor compaction context without mutating immutable system prompt', () => {
    const immutablePrompt = buildLessonImmutableSystemPrompt({
      lesson: {
        lessonId: 'topic-1-3-lesson-3',
        topicId: 'topic-1-3',
        slug: 'hooks-and-enforcement',
        title: 'Hooks and Enforcement',
        displayOrder: 3,
        isLab: false,
        contentReleaseId: 'rel-test',
        contentSha256: 'sha_test_106',
        sourceRefs: [],
        blueprint: {
          summary: 'Learn PreToolUse enforcement.',
          learning_goal: 'Enforce tool boundaries in code.',
          task_statement_ids: ['1.5'],
        },
        widgetAssets: [],
      },
      beats: [
        {
          beatIndex: 0,
          beatId: 'beat_1',
          title: 'PreToolUse vs PostToolUse',
          targetConcept: 'PreToolUse blocks calls',
          examTraps: [],
          checkGoal: 'Pick the blocking hook',
          assetIds: [],
        },
      ],
      preloadedCitations: [],
      outOfScopeRules: [],
    });

    expect(immutablePrompt).toContain('between tries');
    expect(immutablePrompt).toContain('Show the answer');

    // Include long code snippet + options to verify between-tries context is NEVER truncated by the 1200-char slice
    const longSnippet = 'const x = 1;\n'.repeat(120);
    const projection: SurfaceProjection = {
      surfaceId: 'inline_step_check',
      widgetKind: 'concept_check',
      placement: 'inline',
      revision: 2,
      summary: {
        checkId: 'chk_hint',
        checkKind: 'single_choice',
        codeSnippet: longSnippet,
        options: [
          { id: 'A', label: 'PreToolUse hook' },
          { id: 'B', label: 'PostToolUse hook' },
        ],
        grading: null,
        firstAttempt: {
          submissionId: 'sub_try1',
          checkKind: 'single_choice',
          selectedOptionId: 'B',
          selectedOptionIds: ['B'],
          isCorrect: false,
          feedback: 'PostToolUse runs only after execution finishes.',
          attemptNumber: 1,
          maxAttempts: 2,
          attemptsRemaining: 1,
          excludedFromMastery: true,
          scoredAt: '2026-12-26T00:00:00.000Z',
        },
      },
    };

    const compacted = buildCompactedPromptContext({
      immutableSystemPrompt: immutablePrompt,
      committedMessages: [],
      pendingUserMessage: {
        id: 'u_hint',
        role: 'user',
        parts: [{ type: 'text', text: 'Can you give me a hint?' }],
      },
      existingSummary: null,
      beats: [
        {
          beatIndex: 0,
          beatId: 'beat_1',
          title: 'PreToolUse vs PostToolUse',
          targetConcept: 'PreToolUse blocks calls',
          examTraps: [],
          checkGoal: 'Pick the blocking hook',
          assetIds: [],
        },
      ],
      progress: {
        learnerId: 'lrn_1',
        lessonId: 'topic-1-3-lesson-3',
        status: 'in_progress',
        currentBeatIndex: 0,
        totalBeats: 1,
        completedBeats: [],
        completedAt: null,
        updatedAt: '2026-12-26T00:00:00.000Z',
      },
      dynamicCitations: [],
      surfaceProjections: [projection],
    });

    expect(compacted.immutableSystemPrompt).toBe(immutablePrompt);
    const lastUserText = compacted.promptMessages
      .flatMap((m) => m.parts)
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n');

    expect(lastUserText).toContain('concept_check_between_tries');
    expect(lastUserText).toContain('B ("PostToolUse hook")');
    expect(lastUserText).toContain('PostToolUse runs only after execution finishes.');
    expect(lastUserText).toContain('NEVER revealing the solution or correct option');
  });
});

describe('Issue #106: Real Postgres atomic 2-try flow, Show the answer, reload persistence, two-tab race, Quiz stays 1-try & Tutor hint context', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t106_second_try');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t106-v1',
      namespace: 'ns-t106-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t106-v1',
      namespace: 'ns-t106-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  async function callCheckRpc(params: {
    token: string;
    sessionId: string;
    surfaceId: string;
    submissionId: string;
    args: Record<string, unknown>;
  }) {
    return rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(params.token),
        },
        body: JSON.stringify({
          sessionId: params.sessionId,
          surfaceId: params.surfaceId,
          submissionId: params.submissionId,
          fn: 'checkConceptAnswer',
          args: params.args,
        }),
      })
    );
  }

  it('supports 1st wrong -> reload persistence -> Tutor hint context -> 2nd right try -> 3rd try blocked with 409', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t106-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t106_flow',
      email: 't106-flow@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const ccStep = compileConceptCheckSurface({
      surfaceId: 'step_two_try_flow',
      useInlinePrefix: true,
      checkId: 'chk_two_try_flow',
      checkKind: 'single_choice',
      maxAttempts: 2,
      prompt: 'Which hook intercepts a tool call before execution?',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'PreToolUse' },
        { id: 'B', label: 'PostToolUse' },
        { id: 'C', label: 'Notification' },
      ],
      answerKey: 'A',
      rationale: 'SECRET_OVERALL_PRETOOLUSE_BLOCKS_BEFORE_EXECUTION',
      perOptionRationales: {
        A: 'SECRET_OPT_A_PRETOOLUSE_RUNS_FIRST',
        B: 'PostToolUse fires after the tool has already executed.',
        C: 'SECRET_OPT_C_NOTIFICATION_ONLY_ALERTS',
      },
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: ccStep.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: ccStep.title,
      createSurfaceMessage: ccStep.createSurfaceMessage,
      state: ccStep.state,
      serverSecrets: ccStep.serverSecrets as unknown as Record<string, unknown>,
    });

    // Attempt 1 (wrong: B) -> 200, chosen option rationale ONLY, zero secrets
    const try1Res = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccStep.surfaceId,
      submissionId: 'sub_flow_try1',
      args: { selectedOptionId: 'B' },
    });
    expect(try1Res.status).toBe(200);
    const try1Body = (await try1Res.json()) as {
      revision: number;
      result: ConceptCheckFirstAttempt;
      surface: PersistedSurfaceDTO;
    };
    expect(try1Body.revision).toBe(2);
    expect(try1Body.result.isCorrect).toBe(false);
    expect(try1Body.result.attemptNumber).toBe(1);
    expect(try1Body.result.attemptsRemaining).toBe(1);
    expect(try1Body.result.feedback).toBe('PostToolUse fires after the tool has already executed.');
    const try1Json = JSON.stringify(try1Body);
    expect(try1Json).not.toContain('correctOptionId');
    expect(try1Json).not.toContain('SECRET_OVERALL');
    expect(try1Json).not.toContain('SECRET_OPT_A');
    expect(try1Json).not.toContain('SECRET_OPT_C');

    // Reload session between tries -> keeps firstAttempt & grading: null, zero key leak
    const reloadRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reloadRes.status).toBe(200);
    const reloadData = (await reloadRes.json()) as { surfaces: PersistedSurfaceDTO[] };
    const reloadedSurface = reloadData.surfaces.find((s) => s.surfaceId === ccStep.surfaceId);
    expect(reloadedSurface).toBeDefined();
    expect(reloadedSurface!.state?.grading).toBeNull();
    expect((reloadedSurface!.state?.firstAttempt as ConceptCheckFirstAttempt).selectedOptionId).toBe('B');
    expect((reloadedSurface!.state?.firstAttempt as ConceptCheckFirstAttempt).attemptsRemaining).toBe(1);
    expect(JSON.stringify(reloadedSurface)).not.toContain('SECRET_OVERALL');

    // Between tries, Tutor receives the learner's first answer in prompt context
    let capturedPromptBody = '';
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedPromptBody = typeof init?.body === 'string' ? init.body : '';
        return makeTextSse('Think about which lifecycle event fires before a tool runs.');
      },
    });
    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t106_hint',
          messages: [
            {
              id: 'msg_hint_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Give me a hint on this quick check.' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    await tutorRes.text();
    const shuffledOptions = ccStep.state.options as Array<{ id: string; label: string }>;
    const bDisplayIdx = shuffledOptions.findIndex((o) => o.id === 'B');
    const expectedBDisplayLetter = String.fromCharCode(65 + bDisplayIdx);
    expect(capturedPromptBody).toContain('concept_check_between_tries');
    expect(capturedPromptBody).toContain(`${expectedBDisplayLetter} (\\"PostToolUse\\")`);
    expect(capturedPromptBody).not.toContain('SECRET_OVERALL');

    // Attempt 2 (right: A) -> 200, finishes check with all explanations
    const try2Res = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccStep.surfaceId,
      submissionId: 'sub_flow_try2',
      args: { selectedOptionId: 'A' },
    });
    expect(try2Res.status).toBe(200);
    const try2Body = (await try2Res.json()) as {
      revision: number;
      result: ConceptCheckGradingResult;
    };
    expect(try2Body.revision).toBe(3);
    expect(try2Body.result.isCorrect).toBe(true);
    expect(try2Body.result.attemptNumber).toBe(2);
    expect(try2Body.result.correctOptionId).toBe('A');
    expect(try2Body.result.rationale).toBe('SECRET_OVERALL_PRETOOLUSE_BLOCKS_BEFORE_EXECUTION');
    expect(try2Body.result.perOptionRationales?.A).toBe('SECRET_OPT_A_PRETOOLUSE_RUNS_FIRST');
    expect(try2Body.result.perOptionRationales?.C).toBe('SECRET_OPT_C_NOTIFICATION_ONLY_ALERTS');

    // Attempt 3 -> strictly 409!
    const try3Res = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccStep.surfaceId,
      submissionId: 'sub_flow_try3',
      args: { selectedOptionId: 'C' },
    });
    expect(try3Res.status).toBe(409);
  });

  it('handles Show the answer, 2nd wrong try, multi_select, Quiz 1-try enforcement, and two-tab concurrency without ever producing a 3rd try', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t106-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t106_races',
      email: 't106-races@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // 1. "Show the answer" flow
    const ccReveal = compileConceptCheckSurface({
      surfaceId: 'step_reveal',
      useInlinePrefix: true,
      checkId: 'chk_reveal',
      checkKind: 'single_choice',
      maxAttempts: 2,
      prompt: 'Pick the correct option.',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'Right' },
        { id: 'B', label: 'Wrong 1' },
        { id: 'C', label: 'Wrong 2' },
      ],
      answerKey: 'A',
      rationale: 'Full rationale for A.',
      perOptionRationales: { A: 'A is right', B: 'B is wrong', C: 'C is wrong' },
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: ccReveal.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: ccReveal.title,
      createSurfaceMessage: ccReveal.createSurfaceMessage,
      state: ccReveal.state,
      serverSecrets: ccReveal.serverSecrets as unknown as Record<string, unknown>,
    });

    // Cannot reveal before trying once
    const earlyReveal = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccReveal.surfaceId,
      submissionId: 'sub_reveal_early',
      args: { action: 'reveal_answer' },
    });
    expect(earlyReveal.status).toBe(400);

    // 1st wrong -> Show the answer -> finishes check with revealedAnswer: true & full rationales
    expect(
      (
        await callCheckRpc({
          token,
          sessionId,
          surfaceId: ccReveal.surfaceId,
          submissionId: 'sub_reveal_try1',
          args: { selectedOptionId: 'B' },
        })
      ).status
    ).toBe(200);

    const revealRes = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccReveal.surfaceId,
      submissionId: 'sub_reveal_now',
      args: { action: 'reveal_answer' },
    });
    expect(revealRes.status).toBe(200);
    const revealBody = (await revealRes.json()) as { result: ConceptCheckGradingResult };
    expect(revealBody.result.isCorrect).toBe(false);
    expect(revealBody.result.revealedAnswer).toBe(true);
    expect(revealBody.result.correctOptionId).toBe('A');
    expect(revealBody.result.rationale).toBe('Full rationale for A.');
    expect(revealBody.result.perOptionRationales).toEqual({
      A: 'A is right',
      B: 'B is wrong',
      C: 'C is wrong',
    });

    // Cannot submit after Show the answer
    expect(
      (
        await callCheckRpc({
          token,
          sessionId,
          surfaceId: ccReveal.surfaceId,
          submissionId: 'sub_after_reveal',
          args: { selectedOptionId: 'A' },
        })
      ).status
    ).toBe(409);

    // 2. Two-tab concurrent race on attempt 2: strictly ONE succeeds, the other gets 409!
    const ccRace = compileConceptCheckSurface({
      surfaceId: 'step_race',
      useInlinePrefix: true,
      checkId: 'chk_race',
      checkKind: 'single_choice',
      maxAttempts: 2,
      prompt: 'Concurrent tabs test.',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'Right' },
        { id: 'B', label: 'Wrong 1' },
        { id: 'C', label: 'Wrong 2' },
      ],
      answerKey: 'A',
      rationale: 'A is right.',
      perOptionRationales: { A: 'A ok', B: 'B bad', C: 'C bad' },
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: ccRace.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: ccRace.title,
      createSurfaceMessage: ccRace.createSurfaceMessage,
      state: ccRace.state,
      serverSecrets: ccRace.serverSecrets as unknown as Record<string, unknown>,
    });

    // First wrong attempt
    expect(
      (
        await callCheckRpc({
          token,
          sessionId,
          surfaceId: ccRace.surfaceId,
          submissionId: 'sub_race_1',
          args: { selectedOptionId: 'B' },
        })
      ).status
    ).toBe(200);

    // Tab 1 and Tab 2 race to submit attempt 2 at the same time
    const [tab1Res, tab2Res] = await Promise.all([
      callCheckRpc({
        token,
        sessionId,
        surfaceId: ccRace.surfaceId,
        submissionId: 'sub_race_tab1',
        args: { selectedOptionId: 'C' },
      }),
      callCheckRpc({
        token,
        sessionId,
        surfaceId: ccRace.surfaceId,
        submissionId: 'sub_race_tab2',
        args: { selectedOptionId: 'A' },
      }),
    ]);

    const raceStatuses = [tab1Res.status, tab2Res.status].sort();
    expect(raceStatuses).toEqual([200, 409]);

    const raceRow = await dbQuery<{ revision: number; state_json: string }>(
      `SELECT revision, state_json FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [sessionId, ccRace.surfaceId]
    );
    expect(raceRow.rows[0].revision).toBe(3);
    const raceState = JSON.parse(raceRow.rows[0].state_json) as {
      grading: ConceptCheckGradingResult;
    };
    expect(raceState.grading.attemptNumber).toBe(2);

    // 3. Two-tab concurrent race starting from unanswered + 3rd attempt -> at most 2 tries commit!
    const ccRaceFromZero = compileConceptCheckSurface({
      surfaceId: 'step_race_zero',
      useInlinePrefix: true,
      checkId: 'chk_race_zero',
      checkKind: 'single_choice',
      maxAttempts: 2,
      prompt: 'Concurrent tabs from zero.',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'Right' },
        { id: 'B', label: 'Wrong 1' },
        { id: 'C', label: 'Wrong 2' },
      ],
      answerKey: 'A',
      rationale: 'A is right.',
      perOptionRationales: { A: 'A ok', B: 'B bad', C: 'C bad' },
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: ccRaceFromZero.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: ccRaceFromZero.title,
      createSurfaceMessage: ccRaceFromZero.createSurfaceMessage,
      state: ccRaceFromZero.state,
      serverSecrets: ccRaceFromZero.serverSecrets as unknown as Record<string, unknown>,
    });

    const [z1, z2] = await Promise.all([
      callCheckRpc({
        token,
        sessionId,
        surfaceId: ccRaceFromZero.surfaceId,
        submissionId: 'sub_z_1',
        args: { selectedOptionId: 'B' },
      }),
      callCheckRpc({
        token,
        sessionId,
        surfaceId: ccRaceFromZero.surfaceId,
        submissionId: 'sub_z_2',
        args: { selectedOptionId: 'C' },
      }),
    ]);
    expect([z1.status, z2.status]).toEqual([200, 200]);

    // A 3rd try MUST fail with 409 because both tries were consumed atomically
    const z3 = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccRaceFromZero.surfaceId,
      submissionId: 'sub_z_3',
      args: { selectedOptionId: 'A' },
    });
    expect(z3.status).toBe(409);

    // 4. Lesson Quiz (maxAttempts: 1) stays strictly one try
    const ccQuiz = compileConceptCheckSurface({
      surfaceId: 'quiz_one_try',
      useInlinePrefix: true,
      checkId: 'chk_quiz_one_try',
      checkKind: 'single_choice',
      maxAttempts: 1,
      prompt: 'Lesson quiz question.',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'Right' },
        { id: 'B', label: 'Wrong' },
      ],
      answerKey: 'A',
      rationale: 'Quiz rationale.',
      perOptionRationales: { A: 'Right', B: 'Wrong' },
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: ccQuiz.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: ccQuiz.title,
      createSurfaceMessage: ccQuiz.createSurfaceMessage,
      state: ccQuiz.state,
      serverSecrets: ccQuiz.serverSecrets as unknown as Record<string, unknown>,
    });

    const quizWrong = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccQuiz.surfaceId,
      submissionId: 'sub_quiz_1',
      args: { selectedOptionId: 'B' },
    });
    expect(quizWrong.status).toBe(200);
    const quizBody = (await quizWrong.json()) as { result: ConceptCheckGradingResult };
    expect(quizBody.result.isCorrect).toBe(false);
    expect(quizBody.result.correctOptionId).toBe('A');
    expect(quizBody.result.rationale).toBe('Quiz rationale.');

    const quizSecond = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccQuiz.surfaceId,
      submissionId: 'sub_quiz_2',
      args: { selectedOptionId: 'A' },
    });
    expect(quizSecond.status).toBe(409);

    // 5. multi_select 2nd try finishes check
    const ccMulti = compileConceptCheckSurface({
      surfaceId: 'step_multi_e2e',
      useInlinePrefix: true,
      checkId: 'chk_multi_e2e',
      checkKind: 'multi_select',
      maxAttempts: 2,
      prompt: 'Select all required fields.',
      examDomain: 'D1',
      taskStatement: '1.4',
      options: [
        { id: 'A', label: 'customerId' },
        { id: 'B', label: 'rootCause' },
        { id: 'C', label: 'emoji' },
      ],
      correctOptionIds: ['A', 'B'],
      rationale: 'Both customerId and rootCause are required.',
      perOptionRationales: { A: 'Need customerId', B: 'Need rootCause', C: 'Emoji unnecessary' },
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: ccMulti.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: ccMulti.title,
      createSurfaceMessage: ccMulti.createSurfaceMessage,
      state: ccMulti.state,
      serverSecrets: ccMulti.serverSecrets as unknown as Record<string, unknown>,
    });

    const m1 = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccMulti.surfaceId,
      submissionId: 'sub_m_1',
      args: { selectedOptionIds: ['A'] },
    });
    expect(m1.status).toBe(200);
    const m1Body = (await m1.json()) as { result: ConceptCheckFirstAttempt };
    expect(m1Body.result.feedback).toBe(MULTI_SELECT_FIRST_TRY_WRONG_MESSAGE);
    expect(JSON.stringify(m1Body)).not.toContain('Need customerId');
    expect(JSON.stringify(m1Body)).not.toContain('Need rootCause');
    expect(JSON.stringify(m1Body)).not.toContain('correctOptionIds');

    const m2 = await callCheckRpc({
      token,
      sessionId,
      surfaceId: ccMulti.surfaceId,
      submissionId: 'sub_m_2',
      args: { selectedOptionIds: ['A', 'B'] },
    });
    expect(m2.status).toBe(200);
    const m2Body = (await m2.json()) as { result: ConceptCheckGradingResult };
    expect(m2Body.result.isCorrect).toBe(true);
    expect(m2Body.result.attemptNumber).toBe(2);
    expect(m2Body.result.perOptionRationales?.B).toBe('Need rootCause');
  });

  it('ends the check after a second wrong answer and only then shows every explanation', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t106-v1' }));
    const token = mintTestSessionToken({
      workosUserId: 'wos_t106_second_wrong',
      email: 't106-second-wrong@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };
    const perOptionRationales = { A: 'A is right', B: 'B is wrong', C: 'C is wrong' };
    const check = compileConceptCheckSurface({
      surfaceId: 'step_second_wrong',
      useInlinePrefix: true,
      checkId: 'chk_second_wrong',
      checkKind: 'single_choice',
      maxAttempts: 2,
      prompt: 'Pick the correct option.',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'Right' },
        { id: 'B', label: 'Wrong 1' },
        { id: 'C', label: 'Wrong 2' },
      ],
      answerKey: 'A',
      rationale: 'Full rationale for A.',
      perOptionRationales,
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: check.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: check.title,
      createSurfaceMessage: check.createSurfaceMessage,
      state: check.state,
      serverSecrets: check.serverSecrets as unknown as Record<string, unknown>,
    });
    const answer = (submissionId: string, selectedOptionId: string) =>
      callCheckRpc({
        token,
        sessionId,
        surfaceId: check.surfaceId,
        submissionId,
        args: { selectedOptionId },
      });

    const first = await answer('sub_second_wrong_1', 'B');
    expect(first.status).toBe(200);
    const firstText = await first.text();
    expect(firstText).toContain('B is wrong');
    for (const hidden of ['A is right', 'C is wrong', 'Full rationale for A.', 'correctOptionId']) {
      expect(firstText).not.toContain(hidden);
    }

    const second = await answer('sub_second_wrong_2', 'C');
    expect(second.status).toBe(200);
    const { result } = (await second.json()) as { result: ConceptCheckGradingResult };
    expect(result).toMatchObject({
      isCorrect: false,
      attemptNumber: 2,
      correctOptionId: 'A',
      rationale: 'Full rationale for A.',
      perOptionRationales,
    });

    expect((await answer('sub_second_wrong_3', 'A')).status).toBe(409);
  });
});
