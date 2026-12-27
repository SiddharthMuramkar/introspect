import { describe, expect, it } from 'vitest';
import {
  addressWithoutLinkedStep,
  reconcileDrafts,
  resolveSaveConflict,
  type DraftBase,
} from '@/components/lesson/lesson-workspace-logic';
import {
  BUSY_GREY_DELAY_MS,
  CONFLICT_BODY,
  CONFLICT_HEADING,
  CONFLICT_KEEP_LOCAL_LABEL,
  CONFLICT_USE_OTHER_LABEL,
  DOUBLE_CLICK_GUARD_MS,
  LESSON_NO_ANSWER_MESSAGE,
  LessonActionError,
  QUIZ_CHECKING_AGAIN_MESSAGE,
  QUIZ_NOT_CHECKED_MESSAGE,
  SIGNED_OUT_MESSAGE_FULL,
  computeLessonPaneScrollTopForKey,
  createDoubleClickGuard,
  isLessonActionError,
  normalizeLessonActionError,
  type UnconfirmedDraftSend,
} from '@/lib/a2ui/step-resilience';
import {
  buildLessonReturnTo,
  parseLessonDeepLinkSearchParams,
} from '@/lib/assessments/teaching-steps';
import type { StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';
import type { PersistedSurfaceDTO } from '@/lib/contracts';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';

const makeSurface = (
  state: Record<string, unknown>,
  revision = 1,
  sha: string | null = 'sha_a'
): PersistedSurfaceDTO =>
  ({
    surfaceId: 'stage_cfg',
    placement: 'stage',
    widgetKind: 'config_inspector',
    catalogId: 'c',
    title: 'Config',
    revision,
    authoredContentSha256: sha,
    state,
    createSurfaceMessage: {},
  }) as unknown as PersistedSurfaceDTO;

describe('Step resilience copy & error normalization (#151)', () => {
  it('uses the exact learner-facing copy with zero banned internal terms', () => {
    expect(LESSON_NO_ANSWER_MESSAGE).toBe('No answer from the server. Press the button again.');
    expect(QUIZ_CHECKING_AGAIN_MESSAGE).toBe(
      "We don't know yet if your answer arrived. Checking again."
    );
    expect(QUIZ_NOT_CHECKED_MESSAGE).toBe("Your answer wasn't checked. Try again.");
    expect(SIGNED_OUT_MESSAGE_FULL).toBe("You're signed out. Sign in to go on.");
    expect(CONFLICT_HEADING).toBe('You changed this in another tab or on another computer.');
    expect(CONFLICT_BODY).toBe(
      "The version you see here isn't saved yet. Choose which one to keep."
    );
    expect(CONFLICT_KEEP_LOCAL_LABEL).toBe('Keep this version');
    expect(CONFLICT_USE_OTHER_LABEL).toBe('Use the other version');
    expect(DOUBLE_CLICK_GUARD_MS).toBe(500);
    expect(BUSY_GREY_DELAY_MS).toBe(300);

    for (const copy of [
      LESSON_NO_ANSWER_MESSAGE,
      QUIZ_CHECKING_AGAIN_MESSAGE,
      QUIZ_NOT_CHECKED_MESSAGE,
      SIGNED_OUT_MESSAGE_FULL,
      CONFLICT_HEADING,
      CONFLICT_BODY,
      CONFLICT_KEEP_LOCAL_LABEL,
      CONFLICT_USE_OTHER_LABEL,
    ]) {
      expect(
        checkLearnerStringForBannedTerms({
          text: copy,
          followedByInterpolation: false,
        })
      ).toEqual([]);
    }
  });

  it('normalizes browser network errors into no_answer without leaking browser text', () => {
    for (const raw of [
      new TypeError('Failed to fetch'),
      new TypeError('Load failed'),
      new TypeError('NetworkError when attempting to fetch resource.'),
      new DOMException('The operation was aborted.', 'AbortError'),
    ]) {
      const normalized = normalizeLessonActionError(raw);
      expect(isLessonActionError(normalized)).toBe(true);
      expect(normalized.kind).toBe('no_answer');
      expect(normalized.message).toBe(LESSON_NO_ANSWER_MESSAGE);
      expect(normalized.message).not.toMatch(/failed to fetch|load failed|networkerror|abort/i);
    }

    const signedOut = new LessonActionError('signed_out');
    expect(signedOut.kind).toBe('signed_out');
    expect(signedOut.message).toBe(SIGNED_OUT_MESSAGE_FULL);
    expect(normalizeLessonActionError(signedOut)).toBe(signedOut);
  });
});

describe('createDoubleClickGuard (#151)', () => {
  it('blocks second clicks inside 500 ms and permits clicks at or after 500 ms', () => {
    let clock = 1000;
    const guard = createDoubleClickGuard(() => clock);
    expect(guard.isGuarded()).toBe(false);

    guard.arm();
    expect(guard.isGuarded()).toBe(true);
    clock = 1060;
    expect(guard.isGuarded()).toBe(true);
    clock = 1150;
    expect(guard.isGuarded()).toBe(true);
    clock = 1300;
    expect(guard.isGuarded()).toBe(true);
    clock = 1499;
    expect(guard.isGuarded()).toBe(true);
    clock = 1500;
    expect(guard.isGuarded()).toBe(false);

    guard.arm();
    guard.clear();
    expect(guard.isGuarded()).toBe(false);
  });
});

describe('Lost-reply self-conflict prevention & reload conflict restoration (#151)', () => {
  const base: DraftBase = {
    revision: 1,
    state: { draftFiles: { f1: 'starter' }, notes: '' },
    authoredContentSha256: 'sha_a',
  };

  it('never conflicts with this tab after a lost reply to an earlier save (file edits)', () => {
    const unconfirmed: UnconfirmedDraftSend[] = [
      {
        baseRevision: 1,
        patch: { draftFiles: { f1: 'edit 1' } },
        expectedState: { draftFiles: { f1: 'edit 1' }, notes: '' },
      },
    ];
    const server: DraftBase = {
      revision: 2,
      state: { draftFiles: { f1: 'edit 1' }, notes: '' },
      authoredContentSha256: 'sha_a',
    };

    const outcome = resolveSaveConflict({
      base,
      patch: { draftFiles: { f1: 'edit 1 and 2' } },
      server,
      unconfirmedSends: unconfirmed,
    });

    expect(outcome).toEqual({
      kind: 'resend',
      patch: { draftFiles: { f1: 'edit 1 and 2' } },
    });
  });

  it('never conflicts with this tab after a lost reply on quick quiz pick changes', () => {
    const quizBase: DraftBase = {
      revision: 1,
      state: { selectedOptionId: null, selectedOptionIds: [] },
      authoredContentSha256: 'sha_q',
    };
    const unconfirmed: UnconfirmedDraftSend[] = [
      {
        baseRevision: 1,
        patch: { selectedOptionId: 'opt_a', selectedOptionIds: ['opt_a'] },
        expectedState: { selectedOptionId: 'opt_a', selectedOptionIds: ['opt_a'] },
      },
    ];
    const server: DraftBase = {
      revision: 2,
      state: { selectedOptionId: 'opt_a', selectedOptionIds: ['opt_a'] },
      authoredContentSha256: 'sha_q',
    };

    const outcome = resolveSaveConflict({
      base: quizBase,
      patch: { selectedOptionId: 'opt_b', selectedOptionIds: ['opt_b'] },
      server,
      unconfirmedSends: unconfirmed,
    });

    expect(outcome).toEqual({
      kind: 'resend',
      patch: { selectedOptionId: 'opt_b', selectedOptionIds: ['opt_b'] },
    });
  });

  it('still detects a real conflict when another tab saved a different edit to the same file', () => {
    const unconfirmed: UnconfirmedDraftSend[] = [
      {
        baseRevision: 1,
        patch: { draftFiles: { f1: 'edit 1' } },
        expectedState: { draftFiles: { f1: 'edit 1' }, notes: '' },
      },
    ];
    const server: DraftBase = {
      revision: 2,
      state: { draftFiles: { f1: 'other tab edit' }, notes: '' },
      authoredContentSha256: 'sha_a',
    };

    const outcome = resolveSaveConflict({
      base,
      patch: { draftFiles: { f1: 'edit 1 and 2' } },
      server,
      unconfirmedSends: unconfirmed,
    });

    expect(outcome.kind).toBe('conflict');
  });

  it('restores an unresolved conflict on reload without losing local edits', () => {
    const stored: StoredSurfaceDraft = {
      learnerId: 'l1',
      sessionId: 's1',
      surfaceId: 'stage_cfg',
      baseRevision: 1,
      baseState: { draftFiles: { f1: 'starter' } },
      patch: { draftFiles: { f1: 'tab A unsaved' } },
      dirty: true,
      updatedAt: '2026-12-27T00:00:00Z',
      authoredContentSha256: 'sha_a',
    };
    const serverSurface = makeSurface({ draftFiles: { f1: 'tab B saved' } }, 2, 'sha_a');

    const result = reconcileDrafts({
      surfaces: [serverSurface],
      overlay: {},
      bases: {},
      readStored: () => stored,
      failedSurfaceIds: new Set(),
    });

    expect(result.overlay.stage_cfg).toEqual({ draftFiles: { f1: 'tab A unsaved' } });
    expect(result.bases.stage_cfg.revision).toBe(1);
    expect(result.conflicts.stage_cfg).toBeDefined();
    expect(result.conflicts.stage_cfg?.currentRevision).toBe(2);
    expect(result.conflicts.stage_cfg?.conflicts.length).toBeGreaterThan(0);
  });
});

describe('Deep-link & returnTo URLs for Steps and Quiz questions (#151)', () => {
  it('parses, builds, and cleans quiz view & question params alongside beat/step', () => {
    expect(parseLessonDeepLinkSearchParams({ view: 'quiz', question: '2' })).toEqual({
      initialBeatId: null,
      initialStepNumber: null,
      initialView: 'quiz',
      initialQuizQuestionNumber: 2,
    });

    expect(
      buildLessonReturnTo('topic-1-1-lesson-1', {
        initialBeatId: null,
        initialStepNumber: null,
        initialView: 'quiz',
        initialQuizQuestionNumber: 2,
      })
    ).toBe('/lessons/topic-1-1-lesson-1?view=quiz&question=2');

    expect(
      addressWithoutLinkedStep('topic-1-1-lesson-1', {
        pathname: '/lessons/topic-1-1-lesson-1',
        search: '?view=quiz&question=2&keep=1',
        hash: '',
      })
    ).toBe('/lessons/topic-1-1-lesson-1?keep=1');
  });
});

describe('Lesson pane keyboard scrolling helper (#151)', () => {
  it('scrolls for PageDown, PageUp, Space, Shift+Space, ArrowDown, ArrowUp, Home, and End', () => {
    const metrics = { scrollTop: 200, scrollHeight: 2000, clientHeight: 600 };
    expect(computeLessonPaneScrollTopForKey(metrics, 'PageDown', false)).toBeGreaterThan(200);
    expect(computeLessonPaneScrollTopForKey(metrics, ' ', false)).toBeGreaterThan(200);
    expect(computeLessonPaneScrollTopForKey(metrics, ' ', true)).toBeLessThan(200);
    expect(computeLessonPaneScrollTopForKey(metrics, 'PageUp', false)).toBeLessThan(200);
    expect(computeLessonPaneScrollTopForKey(metrics, 'ArrowDown', false)).toBeGreaterThan(200);
    expect(computeLessonPaneScrollTopForKey(metrics, 'ArrowUp', false)).toBeLessThan(200);
    expect(computeLessonPaneScrollTopForKey(metrics, 'End', false)).toBe(1400);
    expect(computeLessonPaneScrollTopForKey(metrics, 'Home', false)).toBe(0);
    expect(computeLessonPaneScrollTopForKey(metrics, 'Tab', false)).toBeNull();
  });
});
