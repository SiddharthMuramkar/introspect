import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { TurnsView } from '@/components/a2ui/widgets/labs/TurnsView';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/widgets/shared';
import { executeDeterministicRpcHandler, RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { compileLabSurface, extractSurfaceState } from '@/lib/a2ui/server-compiler';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import { summarizeLabForTutor, type LabSurfaceFields } from '@/lib/labs/engine';
import {
  cleanTurnsDraft,
  findNextReply,
  listOnScreen,
} from '@/lib/labs/request-lab/turns/evaluate';
import { TurnsLabSchema, type TurnsLab } from '@/lib/labs/request-lab/turns/schema';
import { turnsForm } from '@/lib/labs/request-lab/turns/server';
import { summarizeTurnsForTutor } from '@/lib/labs/request-lab/turns/tutor-summary';
import type { TurnsAction, TurnsDraft, TurnsScreen } from '@/lib/labs/request-lab/turns/types';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import { readLabSample, type LabAsset } from './lab-samples';

type TurnsPlayer = LabPlayer<TurnsScreen, TurnsDraft, TurnsAction>;

const FROZEN_INTERNAL_IDS = [
  'ask_places',
  'ask_join',
  'two_left',
  'none_left',
  'signed_up',
  'confirm',
  'offer_waiting',
] as const;

const EXPECTED_GOAL = 'Get Omar a place in the pruning course on Saturday.';
const EXPECTED_INTRO_TEXT =
  'Your program offers two tools: check_course counts free places, join_course signs somebody up.';
const EXPECTED_CHOICES_LABEL = 'What does the tool return?';
const EXPECTED_RESEND_NOTE =
  'The whole list goes again. Claude remembers nothing between two requests.';
const EXPECTED_ALL_PATHS_NOTE =
  'Same program, same tools. Claude chose a different next step because the result was different.';
const EXPECTED_ASK_PLACES_NOTE = "Claude can't count the places. It asks you to.";
const EXPECTED_ASK_JOIN_NOTE = "Claude can't sign Omar up. It asks you to.";

const MOCK_CALLBACKS: WidgetCallbacksValue = {
  onDraftChange: () => {},
  onRunSimulation: () => {},
  onSubmitConceptCheck: () => {},
  onTriggerCheckpoint: () => {},
  isTutorStreaming: false,
  hideHeader: true,
};

function readTurnsSample(): { asset: LabAsset; lab: TurnsLab } {
  const asset = readLabSample('turns');
  const lab = TurnsLabSchema.parse(asset.lab);
  return { asset, lab };
}

function openTurnsPlayer(asset: LabAsset = readLabSample('turns')): TurnsPlayer {
  return createLabPlayer(asset) as unknown as TurnsPlayer;
}

function openSyntheticSurface(asset: LabAsset): ProductionSurfaceRowInternal {
  const compiled = compileLabSurface({
    kind: asset.widget_kind,
    assetId: asset.asset_id,
    title: asset.title,
    lab: asset.lab,
  });
  const now = new Date().toISOString();
  return {
    sessionId: 'turns_160_test_session',
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: asset.widget_kind,
    title: compiled.title,
    revision: 1,
    publicSnapshot: compiled.createSurfaceMessage,
    state: extractSurfaceState(compiled.createSurfaceMessage),
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
    isActiveStageTab: true,
    displayOrder: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function runTurnsRpc(
  surface: ProductionSurfaceRowInternal,
  action: TurnsAction | { type: 'reset' },
  labDraft: Record<string, unknown> = {}
): ProductionSurfaceRowInternal {
  const fields = surface.state as unknown as LabSurfaceFields;
  const actionCount = fields.lab.actionCount;
  const out = executeDeterministicRpcHandler({
    fn: 'runRequestLab',
    surface,
    submissionId: `turns_160_sub_${actionCount}`,
    args: { action, labDraft, actionCount },
  });
  return {
    ...surface,
    revision: surface.revision + 1,
    publicSnapshot: out.nextCreateSurfaceMessage,
    state: out.nextState,
  };
}

function captureError(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  return null;
}

function expectRpcStatus(run: () => unknown, expectedStatus: number): void {
  const err = captureError(run);
  expect(err).toBeInstanceOf(RpcValidationError);
  expect((err as RpcValidationError).statusCode).toBe(expectedStatus);
}

function expectLabActionStatus(run: () => unknown, expectedStatus: 400 | 409): void {
  const err = captureError(run);
  expect(err).toBeInstanceOf(LabActionError);
  expect((err as LabActionError).statusCode).toBe(expectedStatus);
}

function assertNoInternalIds(serialized: string, ids: readonly string[] = FROZEN_INTERNAL_IDS): void {
  for (const id of ids) {
    expect(serialized, `expected internal id "${id}" not to appear`).not.toContain(id);
  }
}

function renderTurnsMarkup(state: Record<string, unknown>): string {
  const dataModel = new DataModel({ requestLab: state });
  const context = {
    componentModel: {
      id: 'root',
      type: 'RequestLab',
      properties: { title: 'Fernhill planting course', statePath: '/requestLab' },
    },
    dataContext: {
      surface: { id: 'stage_asset_ll_frozen_lab_turns' },
      dataModel,
      resolveDynamicValue: (v: unknown) => v,
    },
  } as unknown as ComponentContext;

  return renderToStaticMarkup(
    createElement(
      WidgetCallbacksContext.Provider,
      { value: MOCK_CALLBACKS },
      createElement(TurnsView, { context })
    )
  );
}

function decodeHtmlText(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractOpeningTag(markup: string, testId: string): string {
  const match = new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`).exec(markup);
  expect(match, `expected element with data-testid="${testId}"`).not.toBeNull();
  return match![0];
}

function extractOptionLabel(markup: string, optionId: string): string {
  const match = new RegExp(
    `<label[^>]*data-testid="lab-option-${optionId}"[^>]*>[\\s\\S]*?<\\/label>`
  ).exec(markup);
  expect(match, `expected option card "${optionId}"`).not.toBeNull();
  return match![0];
}

/**
 * Valid `TurnsLab` where `first_reply` has a single result leading to a 2-way branch.
 * Used to verify rewinding to the first branching choice (`results.length >= 2`).
 */
function buildPrefixTreeAsset(): { asset: LabAsset; lab: TurnsLab } {
  const rawLab: TurnsLab = TurnsLabSchema.parse({
    form: 'turns',
    goal: 'Reserve a quiet desk for Priya on Tuesday.',
    intro:
      'Your program offers two tools: `find_member` looks up the member, `check_desks` checks Tuesday desks.',
    choices_label: 'What does the tool return?',
    resend_note: 'The whole list goes again. Claude remembers nothing between two requests.',
    all_paths_note:
      'Same program, same tools. Claude chose a different next step because the result was different.',
    messages: [
      {
        name: "Priya's message",
        code: JSON.stringify(
          { role: 'user', content: 'Reserve a quiet desk for Priya on Tuesday.' },
          null,
          2
        ),
      },
    ],
    first_reply: 'find_member',
    replies: [
      {
        id: 'find_member',
        name_in_list: "Claude's request",
        note: "Claude can't look up members. It asks you to.",
        code: JSON.stringify(
          {
            role: 'assistant',
            content: [{ type: 'tool_use', name: 'find_member', input: { name: 'Priya' } }],
          },
          null,
          2
        ),
        results: [
          {
            id: 'member_found',
            label: 'Priya is an active member',
            next_reply: 'check_desks',
            message: {
              name: 'Result from your program',
              code: JSON.stringify(
                {
                  role: 'user',
                  content: [{ type: 'tool_result', content: 'Priya is an active member' }],
                },
                null,
                2
              ),
            },
          },
        ],
      },
      {
        id: 'check_desks',
        name_in_list: "Claude's request",
        note: "Claude can't check the desk list. It asks you to.",
        code: JSON.stringify(
          {
            role: 'assistant',
            content: [{ type: 'tool_use', name: 'check_desks', input: { day: 'Tuesday' } }],
          },
          null,
          2
        ),
        results: [
          {
            id: 'desk_open',
            label: 'Desk 4 is free',
            next_reply: 'desk_booked',
            message: {
              name: 'Result from your program',
              code: JSON.stringify(
                {
                  role: 'user',
                  content: [{ type: 'tool_result', content: 'Desk 4 is free' }],
                },
                null,
                2
              ),
            },
          },
          {
            id: 'no_desks',
            label: 'All desks are taken',
            next_reply: 'desk_full',
            message: {
              name: 'Result from your program',
              code: JSON.stringify(
                {
                  role: 'user',
                  content: [{ type: 'tool_result', content: 'All desks are taken' }],
                },
                null,
                2
              ),
            },
          },
        ],
      },
      {
        id: 'desk_booked',
        code: JSON.stringify(
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'Desk 4 is held for Priya on Tuesday.' }],
          },
          null,
          2
        ),
      },
      {
        id: 'desk_full',
        code: JSON.stringify(
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'Tuesday is full. Would Wednesday work?' }],
          },
          null,
          2
        ),
      },
    ],
  });

  const asset = WidgetAssetSchema.parse({
    asset_id: 'asset_test_turns_prefix_tree',
    lesson_id: 'topic-1-1-lesson-1',
    widget_kind: 'request_lab',
    title: 'Library desk booking',
    task_statement_ids: ['1.1'],
    source_refs: [
      {
        ref_type: 'doc_slug',
        ref_value: 'platform/handle-tool-calls',
        scope_constraint: 'standard',
      },
    ],
    lab: rawLab,
  }) as LabAsset;

  return { asset, lab: rawLab };
}

describe('Request Lab turns form (#160) — frozen sample table test', () => {
  it('opens cleanly with zero unrevealed replies leaked in screen', () => {
    const player = openTurnsPlayer();
    const { screen } = player;

    expect(screen.goal).toBe(EXPECTED_GOAL);
    expect(screen.choicesLabel).toBe(EXPECTED_CHOICES_LABEL);
    expect(screen.messages).toHaveLength(1);
    expect(screen.messages[0].name).toBe("Omar's message");
    expect(JSON.parse(screen.messages[0].code)).toEqual({
      role: 'user',
      content: 'Can I join the pruning course on Saturday?',
    });
    expect(screen.reply).toBeNull();
    expect(screen.cards).toEqual([]);
    expect(screen.cardsFollow).toEqual([]);
    expect(screen.cardsReplyId).toBeNull();
    expect(screen.sentCount).toBe(0);
    expect(screen.resendNote).toBeNull();
    expect(screen.pathEnded).toBe(false);
    expect(screen.chosenLabels).toEqual([]);
    expect(screen.endedPaths).toEqual([]);
    expect(screen.allPathsTaken).toBe(false);
    expect(player.draft).toEqual({ cardId: null });
    expect(player.completed).toBe(false);

    const serialized = JSON.stringify(screen);
    assertNoInternalIds(serialized);
    for (const unrevealed of [
      'tool_use',
      'tool_result',
      EXPECTED_ASK_PLACES_NOTE,
      EXPECTED_ASK_JOIN_NOTE,
      '2 places are free',
      'The course is full',
      'Omar is on the list',
      "You're in, Omar. See you on Saturday.",
      'Saturday is full. Which other day suits you?',
      EXPECTED_RESEND_NOTE,
      EXPECTED_ALL_PATHS_NOTE,
    ]) {
      expect(serialized, `unrevealed text "${unrevealed}" leaked on open`).not.toContain(unrevealed);
    }
  });

  it('plays Path 1 -> repeat Path 1 -> Path 2 -> post-completion exploration -> reset via createLabPlayer', () => {
    const player = openTurnsPlayer();

    // First Send
    player.act({ type: 'send' });
    expect(player.screen.sentCount).toBe(1);
    expect(player.screen.resendNote).toBeNull();
    expect(player.screen.messages).toHaveLength(1);
    expect(player.screen.reply).not.toBeNull();
    expect(JSON.parse(player.screen.reply!.code)).toEqual({
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          name: 'check_course',
          input: { day: 'Saturday' },
        },
      ],
    });
    expect(player.screen.reply!.note).toBe(EXPECTED_ASK_PLACES_NOTE);
    expect(player.screen.cards.map((c) => ({ id: c.id, label: c.label }))).toEqual([
      { id: 'two_left', label: '2 places are free' },
      { id: 'none_left', label: 'The course is full' },
    ]);
    expect(player.screen.cardsFollow).toHaveLength(2);
    expect(player.screen.cardsFollow[0].name).toBe("Omar's message");
    expect(player.screen.cardsFollow[1].name).toBe("Claude's request");
    expect(JSON.parse(player.screen.cardsFollow[1].code)).toEqual({
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          name: 'check_course',
          input: { day: 'Saturday' },
        },
      ],
    });
    expect(player.screen.cardsReplyId).toBe('ask_places');
    expect(player.screen.pathEnded).toBe(false);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.draft).toEqual({ cardId: null });
    expect(player.completed).toBe(false);

    // Downstream replies remain hidden until reached
    const afterFirstJson = JSON.stringify(player.screen);
    for (const hidden of [
      'ask_join',
      'signed_up',
      'confirm',
      'offer_waiting',
      'Omar is on the list',
      "You're in, Omar. See you on Saturday.",
      'Saturday is full. Which other day suits you?',
      EXPECTED_ALL_PATHS_NOTE,
    ]) {
      expect(afterFirstJson).not.toContain(hidden);
    }

    // Switching cards in listOnScreen BEFORE Send replaces rather than appends
    const previewTwoLeft = listOnScreen(player.screen, { cardId: 'two_left' });
    expect(previewTwoLeft).toHaveLength(3);
    expect(previewTwoLeft.map((m) => m.name)).toEqual([
      "Omar's message",
      "Claude's request",
      'Result from your program',
    ]);
    expect(JSON.parse(previewTwoLeft[2].code)).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', content: '2 places are free' }],
    });

    const previewNoneLeft = listOnScreen(player.screen, { cardId: 'none_left' });
    expect(previewNoneLeft).toHaveLength(3);
    expect(previewNoneLeft.map((m) => m.name)).toEqual([
      "Omar's message",
      "Claude's request",
      'Result from your program',
    ]);
    expect(JSON.parse(previewNoneLeft[2].code)).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', content: 'The course is full' }],
    });

    const previewCleared = listOnScreen(player.screen, { cardId: null });
    expect(previewCleared).toHaveLength(1);
    expect(previewCleared[0].name).toBe("Omar's message");

    // Path 1, step 1: send with two_left -> ask_join
    player.act({ type: 'send' }, { cardId: 'two_left' });
    expect(player.screen.sentCount).toBe(3);
    expect(player.screen.messages).toHaveLength(3);
    expect(player.screen.resendNote).toBe(EXPECTED_RESEND_NOTE);
    expect(JSON.parse(player.screen.reply!.code)).toEqual({
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          name: 'join_course',
          input: { day: 'Saturday', guest: 'Omar' },
        },
      ],
    });
    expect(player.screen.reply!.note).toBe(EXPECTED_ASK_JOIN_NOTE);
    expect(player.screen.cards.map((c) => ({ id: c.id, label: c.label }))).toEqual([
      { id: 'signed_up', label: 'Omar is on the list' },
    ]);
    expect(player.screen.cardsFollow).toHaveLength(4);
    expect(player.screen.cardsReplyId).toBe('ask_join');
    expect(player.screen.chosenLabels).toEqual(['2 places are free']);
    expect(player.screen.pathEnded).toBe(false);
    expect(player.screen.endedPaths).toEqual([]);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.draft).toEqual({ cardId: null });
    expect(player.completed).toBe(false);

    // Path 1, step 2: send with signed_up -> confirm
    player.act({ type: 'send' }, { cardId: 'signed_up' });
    expect(player.screen.sentCount).toBe(5);
    expect(player.screen.messages).toHaveLength(5);
    expect(player.screen.resendNote).toBe(EXPECTED_RESEND_NOTE);
    expect(JSON.parse(player.screen.reply!.code)).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: "You're in, Omar. See you on Saturday." }],
    });
    expect(player.screen.pathEnded).toBe(true);
    expect(player.screen.reply!.note).toBeNull();
    expect(player.screen.endedPaths).toEqual(['confirm']);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({ cardId: null });
    expect(player.screen.cards.map((c) => ({ id: c.id, label: c.label }))).toEqual([
      { id: 'two_left', label: '2 places are free' },
      { id: 'none_left', label: 'The course is full' },
    ]);
    expect(player.screen.cardsReplyId).toBe('ask_places');
    expect(player.screen.cardsFollow).toHaveLength(2);
    expect(player.screen.cardsFollow[0].name).toBe("Omar's message");
    expect(player.screen.cardsFollow[1].name).toBe("Claude's request");
    expect(JSON.parse(player.screen.cardsFollow[1].code)).toEqual({
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          name: 'check_course',
          input: { day: 'Saturday' },
        },
      ],
    });
    expect(player.screen.chosenLabels).toEqual(['2 places are free', 'Omar is on the list']);

    // Choosing none_left at pathEnded rewinds listOnScreen from 5 messages back to 3
    expect(listOnScreen(player.screen, { cardId: null })).toHaveLength(5);
    const rewoundList = listOnScreen(player.screen, { cardId: 'none_left' });
    expect(rewoundList).toHaveLength(3);
    expect(rewoundList[0].name).toBe("Omar's message");
    expect(rewoundList[1].name).toBe("Claude's request");
    expect(JSON.parse(rewoundList[1].code)).toEqual({
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'check_course', input: { day: 'Saturday' } }],
    });
    expect(rewoundList[2].name).toBe('Result from your program');
    expect(JSON.parse(rewoundList[2].code)).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', content: 'The course is full' }],
    });

    // Repeating Path 1 BEFORE taking Path 2 does NOT mark allPathsTaken or duplicate endedPaths
    player.act({ type: 'send' }, { cardId: 'two_left' });
    expect(player.screen.sentCount).toBe(3);
    expect(player.screen.chosenLabels).toEqual(['2 places are free']);
    expect(player.screen.endedPaths).toEqual(['confirm']);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.completed).toBe(false);

    player.act({ type: 'send' }, { cardId: 'signed_up' });
    expect(player.screen.sentCount).toBe(5);
    expect(player.screen.pathEnded).toBe(true);
    expect(player.screen.reply!.note).toBeNull();
    expect(player.screen.endedPaths).toEqual(['confirm']);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.completed).toBe(false);

    // Path 2 (none_left -> offer_waiting) after Path 1 completes the lab
    player.act({ type: 'send' }, { cardId: 'none_left' });
    expect(player.screen.sentCount).toBe(3);
    expect(player.screen.resendNote).toBe(EXPECTED_RESEND_NOTE);
    expect(JSON.parse(player.screen.reply!.code)).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'Saturday is full. Which other day suits you?' }],
    });
    expect(player.screen.pathEnded).toBe(true);
    expect(player.screen.endedPaths).toHaveLength(2);
    expect(new Set(player.screen.endedPaths)).toEqual(new Set(['confirm', 'offer_waiting']));
    expect(player.screen.allPathsTaken).toBe(true);
    expect(player.completed).toBe(true);
    expect(player.screen.reply!.note).toBe(EXPECTED_ALL_PATHS_NOTE);
    expect(player.screen.chosenLabels).toEqual(['The course is full']);
    expect(player.draft).toEqual({ cardId: null });

    // Continuing to explore AFTER allPathsTaken === true
    player.act({ type: 'send' }, { cardId: 'two_left' });
    expect(player.screen.sentCount).toBe(3);
    expect(player.screen.pathEnded).toBe(false);
    expect(player.screen.reply!.note).toBe(EXPECTED_ASK_JOIN_NOTE);
    expect(player.screen.reply!.note).not.toBe(EXPECTED_ALL_PATHS_NOTE);
    expect(player.screen.allPathsTaken).toBe(true);
    expect(player.completed).toBe(true);

    player.act({ type: 'send' }, { cardId: 'signed_up' });
    expect(player.screen.sentCount).toBe(5);
    expect(player.screen.pathEnded).toBe(true);
    expect(player.screen.reply!.note).toBe(EXPECTED_ALL_PATHS_NOTE);
    expect(player.screen.allPathsTaken).toBe(true);
    expect(player.completed).toBe(true);
    expect(player.screen.endedPaths).toHaveLength(2);

    // Reset returns cleanly to initial state
    player.act({ type: 'reset' });
    expect(player.screen.reply).toBeNull();
    expect(player.screen.cards).toEqual([]);
    expect(player.screen.cardsFollow).toEqual([]);
    expect(player.screen.cardsReplyId).toBeNull();
    expect(player.screen.sentCount).toBe(0);
    expect(player.screen.resendNote).toBeNull();
    expect(player.screen.pathEnded).toBe(false);
    expect(player.screen.chosenLabels).toEqual([]);
    expect(player.screen.endedPaths).toEqual([]);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.screen.messages).toHaveLength(1);
    expect(player.screen.messages[0].name).toBe("Omar's message");
    expect(player.draft).toEqual({ cardId: null });
    expect(player.completed).toBe(false);
  });

  it('completes when taking Path 2 FIRST and Path 1 SECOND, showing all_paths_note on confirm', () => {
    const player = openTurnsPlayer();

    player.act({ type: 'send' });
    player.act({ type: 'send' }, { cardId: 'none_left' });

    expect(player.screen.sentCount).toBe(3);
    expect(player.screen.pathEnded).toBe(true);
    expect(player.screen.reply!.note).toBeNull();
    expect(player.screen.endedPaths).toEqual(['offer_waiting']);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.screen.chosenLabels).toEqual(['The course is full']);

    player.act({ type: 'send' }, { cardId: 'two_left' });
    expect(player.screen.sentCount).toBe(3);
    expect(player.screen.pathEnded).toBe(false);
    expect(player.screen.reply!.note).toBe(EXPECTED_ASK_JOIN_NOTE);
    expect(player.screen.endedPaths).toEqual(['offer_waiting']);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.screen.chosenLabels).toEqual(['2 places are free']);

    player.act({ type: 'send' }, { cardId: 'signed_up' });
    expect(player.screen.sentCount).toBe(5);
    expect(player.screen.pathEnded).toBe(true);
    expect(JSON.parse(player.screen.reply!.code)).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: "You're in, Omar. See you on Saturday." }],
    });
    expect(player.screen.endedPaths).toHaveLength(2);
    expect(new Set(player.screen.endedPaths)).toEqual(new Set(['offer_waiting', 'confirm']));
    expect(player.screen.allPathsTaken).toBe(true);
    expect(player.completed).toBe(true);
    expect(player.screen.reply!.note).toBe(EXPECTED_ALL_PATHS_NOTE);
    expect(player.screen.chosenLabels).toEqual(['2 places are free', 'Omar is on the list']);
  });

  it('increments actionCount on Reset through the real RPC handler', () => {
    const { asset } = readTurnsSample();
    let surface = openSyntheticSurface(asset);
    const readFields = () => surface.state as unknown as LabSurfaceFields;

    expect(readFields().lab.actionCount).toBe(0);

    surface = runTurnsRpc(surface, { type: 'send' });
    expect(readFields().lab.actionCount).toBe(1);

    surface = runTurnsRpc(surface, { type: 'reset' });
    const afterReset = readFields();
    const screen = afterReset.lab.screen as TurnsScreen;
    expect(afterReset.lab.actionCount).toBe(2);
    expect(afterReset.completed).toBe(false);
    expect(afterReset.labDraft).toEqual({ cardId: null });
    expect(screen.reply).toBeNull();
    expect(screen.cards).toEqual([]);
    expect(screen.sentCount).toBe(0);
    expect(screen.resendNote).toBeNull();
    expect(screen.endedPaths).toEqual([]);
    expect(screen.allPathsTaken).toBe(false);
  });
});

describe('Request Lab turns form (#160) — error cases & cleanTurnsDraft edge cases', () => {
  it('refuses Send without a valid chosen card after first Send with status 400', () => {
    const { asset, lab } = readTurnsSample();
    const player = openTurnsPlayer(asset);

    expect(findNextReply(lab, player.screen, null).id).toBe('ask_places');

    player.act({ type: 'send' });
    const afterFirst = player.screen;

    // Missing or null cardId throws 400 via RPC and via findNextReply
    expectRpcStatus(() => player.act({ type: 'send' }, { cardId: null }), 400);
    expectRpcStatus(() => player.act({ type: 'send' }), 400);
    expectLabActionStatus(() => findNextReply(lab, afterFirst, null), 400);

    // Unknown or stale card IDs are cleaned to null, causing Send to throw 400
    expect(cleanTurnsDraft(afterFirst, { cardId: 'signed_up' })).toEqual({ cardId: null });
    expect(cleanTurnsDraft(afterFirst, { cardId: 'bogus' })).toEqual({ cardId: null });
    expectRpcStatus(() => player.act({ type: 'send' }, { cardId: 'signed_up' }), 400);
    expectRpcStatus(() => player.act({ type: 'send' }, { cardId: 'bogus' }), 400);
    expectLabActionStatus(() => findNextReply(lab, afterFirst, 'signed_up'), 400);
    expectLabActionStatus(() => findNextReply(lab, afterFirst, 'bogus'), 400);

    // Screen stayed intact after rejected Sends
    expect(player.screen.sentCount).toBe(1);
    expect(player.screen.cardsReplyId).toBe('ask_places');

    // Moving to ask_join makes previous round's two_left stale
    player.act({ type: 'send' }, { cardId: 'two_left' });
    expect(cleanTurnsDraft(player.screen, { cardId: 'two_left' })).toEqual({ cardId: null });
    expectRpcStatus(() => player.act({ type: 'send' }, { cardId: 'two_left' }), 400);
    expectLabActionStatus(() => findNextReply(lab, player.screen, 'two_left'), 400);
  });

  it('cleanTurnsDraft never throws on malformed inputs, strips unknown keys, and clears before first Send', () => {
    const player = openTurnsPlayer();
    const initialScreen = player.screen;

    // Before first Send (cards: []), any cardId is dropped
    expect(cleanTurnsDraft(initialScreen, { cardId: 'two_left' })).toEqual({ cardId: null });
    expect(cleanTurnsDraft(initialScreen, { cardId: 'two_left', extra: 1 })).toEqual({
      cardId: null,
    });

    player.act({ type: 'send' });
    const activeScreen = player.screen;

    const malformedInputs: unknown[] = [
      null,
      undefined,
      '',
      'two_left',
      0,
      42,
      true,
      false,
      [],
      ['two_left'],
      {},
      { cardId: null },
      { cardId: 42 },
      { cardId: true },
      { cardId: {} },
      { cardId: ['two_left'] },
      { cardId: 'unknown', extra: 1 },
    ];
    for (const raw of malformedInputs) {
      const cleaned = cleanTurnsDraft(activeScreen, raw);
      expect(cleaned).toEqual({ cardId: null });
      expect(Object.keys(cleaned)).toEqual(['cardId']);
    }

    // Valid cardId is kept while unknown keys are dropped
    const cleanedValid = cleanTurnsDraft(activeScreen, {
      cardId: 'two_left',
      extra: 1,
      other: 'dropped',
    });
    expect(cleanedValid).toEqual({ cardId: 'two_left' });
    expect(Object.keys(cleanedValid)).toEqual(['cardId']);
  });
});

describe('Request Lab turns form (#160) — multi-step prefix tree', () => {
  it('rewinds to the first branching choice (results.length >= 2) after a path ends and completes cleanly', () => {
    const { asset, lab } = buildPrefixTreeAsset();
    const player = openTurnsPlayer(asset);

    // Step 1: single-result prefix reply (find_member)
    player.act({ type: 'send' });
    expect(player.screen.sentCount).toBe(1);
    expect(player.screen.cardsReplyId).toBe('find_member');
    expect(player.screen.cards.map((c) => c.id)).toEqual(['member_found']);
    expect(player.screen.cardsFollow).toHaveLength(2);
    expect(player.screen.pathEnded).toBe(false);

    // Step 2: reach the 2-way branch (check_desks)
    player.act({ type: 'send' }, { cardId: 'member_found' });
    expect(player.screen.sentCount).toBe(3);
    expect(player.screen.cardsReplyId).toBe('check_desks');
    expect(player.screen.cards.map((c) => c.id)).toEqual(['desk_open', 'no_desks']);
    expect(player.screen.cardsFollow).toHaveLength(4);
    expect(player.screen.pathEnded).toBe(false);

    // Step 3: finish Path A (desk_open -> desk_booked)
    player.act({ type: 'send' }, { cardId: 'desk_open' });
    expect(player.screen.sentCount).toBe(5);
    expect(player.screen.pathEnded).toBe(true);
    expect(player.screen.endedPaths).toEqual(['desk_booked']);
    expect(player.screen.allPathsTaken).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.screen.reply!.note).toBeNull();

    // Cards must rewind to check_desks (first branching choice), NOT find_member
    expect(player.screen.cardsReplyId).toBe('check_desks');
    expect(player.screen.cards.map((c) => c.id)).toEqual(['desk_open', 'no_desks']);
    expect(player.screen.cardsFollow).toHaveLength(4);
    expect(listOnScreen(player.screen, { cardId: 'no_desks' })).toHaveLength(5);

    // Step 4: take Path B from the rewound branch (no_desks -> desk_full)
    player.act({ type: 'send' }, { cardId: 'no_desks' });
    expect(player.screen.sentCount).toBe(5);
    expect(player.screen.pathEnded).toBe(true);
    expect(new Set(player.screen.endedPaths)).toEqual(new Set(['desk_booked', 'desk_full']));
    expect(player.screen.allPathsTaken).toBe(true);
    expect(player.completed).toBe(true);
    expect(player.screen.reply!.note).toBe(lab.all_paths_note);

    // dryRun and runWidgetAssetQaDryRun both pass on the multi-step prefix tree
    const dry = turnsForm.dryRun(lab, () => openTurnsPlayer(asset));
    expect(dry.problems).toEqual([]);
    expect(dry.played.length).toBeGreaterThanOrEqual(2);

    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);
    expect(qa.errors).toEqual([]);
  });
});

describe('Request Lab turns form (#160) — summarizeTurnsForTutor & summarizeLabForTutor', () => {
  it('summarizes each state in plain words with zero internal IDs and <= 3200 chars', () => {
    const player = openTurnsPlayer();

    // 1. Before first Send
    const initialSummary = summarizeTurnsForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    const initialJson = JSON.stringify(initialSummary);
    expect(initialJson.length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(initialJson);
    expect(initialJson).toContain('Omar');
    expect(initialJson).not.toContain('tool_use');
    expect(initialJson).not.toContain('2 places are free');
    expect(initialJson).not.toContain('The course is full');

    // 2. After 1st Send, without selected card
    player.act({ type: 'send' });
    const afterFirstNoCard = summarizeTurnsForTutor({
      screen: player.screen,
      draft: { cardId: null },
      completed: player.completed,
    });
    const afterFirstNoCardJson = JSON.stringify(afterFirstNoCard);
    expect(afterFirstNoCardJson.length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(afterFirstNoCardJson);
    expect(afterFirstNoCardJson).toMatch(
      /Omar's message|Can I join the pruning course on Saturday\?/
    );
    expect(afterFirstNoCardJson).toContain('check_course');
    expect(afterFirstNoCardJson).toContain('2 places are free');
    expect(afterFirstNoCardJson).toContain('The course is full');

    // 3. After 1st Send, with selected card ('two_left')
    const afterFirstWithCard = summarizeTurnsForTutor({
      screen: player.screen,
      draft: { cardId: 'two_left' },
      completed: player.completed,
    });
    const afterFirstWithCardJson = JSON.stringify(afterFirstWithCard);
    expect(afterFirstWithCardJson.length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(afterFirstWithCardJson);
    expect(afterFirstWithCard).not.toEqual(afterFirstNoCard);

    const changedValuesJson = JSON.stringify(
      Object.entries(afterFirstWithCard)
        .filter(([key, val]) => JSON.stringify(val) !== JSON.stringify(afterFirstNoCard[key]))
        .map(([, val]) => val)
    );
    expect(changedValuesJson).toContain('2 places are free');
    expect(changedValuesJson).not.toContain('two_left');

    // 4. Mid-Path 1 (ask_join): open path label ('2 places are free') + available choice ('Omar is on the list')
    player.act({ type: 'send' }, { cardId: 'two_left' });
    const midPathOne = summarizeTurnsForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    const midPathOneJson = JSON.stringify(midPathOne);
    expect(midPathOneJson.length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(midPathOneJson);
    expect(midPathOneJson).toContain('join_course');
    expect(midPathOneJson).toContain('2 places are free');
    expect(midPathOneJson).toContain('Omar is on the list');

    // 5. After Path 1 ends (confirm)
    player.act({ type: 'send' }, { cardId: 'signed_up' });
    const afterPathOne = summarizeTurnsForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    const afterPathOneJson = JSON.stringify(afterPathOne);
    expect(afterPathOneJson.length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(afterPathOneJson);
    expect(afterPathOneJson).toContain("You're in, Omar. See you on Saturday.");
    expect(afterPathOneJson).toContain('2 places are free');
    expect(afterPathOneJson).toContain('Omar is on the list');
    expect(afterPathOneJson).toContain('The course is full');

    // 6. After both paths end (offer_waiting)
    player.act({ type: 'send' }, { cardId: 'none_left' });
    const afterBothPaths = summarizeTurnsForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    const afterBothPathsJson = JSON.stringify(afterBothPaths);
    expect(afterBothPathsJson.length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(afterBothPathsJson);
    expect(afterBothPathsJson).toContain('Saturday is full. Which other day suits you?');
    expect(afterBothPathsJson).toContain('The course is full');
    expect(afterBothPathsJson).toContain('2 places are free');
  });

  it('truncates oversized screens so JSON size stays strictly <= 3200 characters', () => {
    const longFiller = 'detail '.repeat(220);
    const makeHugeMessage = (index: number) => ({
      name: `Message ${index} with a long descriptive label`,
      code: JSON.stringify(
        {
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: [{ type: 'text', text: `Payload ${index}: ${longFiller}` }],
        },
        null,
        2
      ),
    });

    const hugeScreen: TurnsScreen = {
      goal: 'Complete a long multi-round workflow with detailed messages.',
      intro: 'Your program offers tools that return lengthy diagnostic output.',
      choicesLabel: 'What does the tool return?',
      messages: [0, 1, 2, 3, 4].map(makeHugeMessage),
      reply: {
        code: JSON.stringify(
          {
            role: 'assistant',
            content: [{ type: 'tool_use', name: 'inspect_schedule', input: { note: longFiller } }],
          },
          null,
          2
        ),
        note: `Claude cannot inspect the schedule directly. ${'More context. '.repeat(20)}`.trim(),
      },
      cards: [
        {
          id: 'long_card_a',
          label: `Option A ${'with extra words '.repeat(7)}`.trim(),
          message: makeHugeMessage(5),
        },
        {
          id: 'long_card_b',
          label: `Option B ${'with extra words '.repeat(7)}`.trim(),
          message: makeHugeMessage(6),
        },
      ],
      cardsFollow: [0, 1, 2, 3].map(makeHugeMessage),
      cardsReplyId: 'long_reply_1',
      pathEnded: false,
      chosenLabels: [
        `First step ${'description '.repeat(10)}`.trim(),
        `Second step ${'description '.repeat(10)}`.trim(),
      ],
      endedPaths: ['long_end_1'],
      allPathsTaken: false,
      sentCount: 5,
      resendNote: EXPECTED_RESEND_NOTE,
    };

    expect(JSON.stringify(hugeScreen).length).toBeGreaterThan(10_000);

    const summary = summarizeTurnsForTutor({
      screen: hugeScreen,
      draft: { cardId: 'long_card_a' },
      completed: false,
    });
    const json = JSON.stringify(summary);
    expect(json.length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(json, ['long_card_a', 'long_card_b', 'long_reply_1', 'long_end_1']);
  });

  it('includes matching completed flag when called through summarizeLabForTutor', () => {
    const { asset } = readTurnsSample();
    let surface = openSyntheticSurface(asset);

    const openSummary = summarizeLabForTutor('request_lab', surface.state);
    expect(openSummary.completed).toBe(false);
    assertNoInternalIds(JSON.stringify(openSummary));

    surface = runTurnsRpc(surface, { type: 'send' });
    const afterFirstSummary = summarizeLabForTutor('request_lab', {
      ...surface.state,
      labDraft: { cardId: 'two_left' },
    });
    expect(afterFirstSummary.completed).toBe(false);
    expect(JSON.stringify(afterFirstSummary)).toContain('2 places are free');
    assertNoInternalIds(JSON.stringify(afterFirstSummary));

    surface = runTurnsRpc(surface, { type: 'send' }, { cardId: 'two_left' });
    surface = runTurnsRpc(surface, { type: 'send' }, { cardId: 'signed_up' });
    const afterPathOneSummary = summarizeLabForTutor('request_lab', surface.state);
    expect(afterPathOneSummary.completed).toBe(false);
    assertNoInternalIds(JSON.stringify(afterPathOneSummary));

    surface = runTurnsRpc(surface, { type: 'send' }, { cardId: 'none_left' });
    const doneSummary = summarizeLabForTutor('request_lab', surface.state);
    expect(doneSummary.completed).toBe(true);
    expect(JSON.stringify(doneSummary).length).toBeLessThanOrEqual(3200);
    assertNoInternalIds(JSON.stringify(doneSummary));
  });
});

describe('Request Lab turns form (#160) — QA dryRun checks', () => {
  it('runWidgetAssetQaDryRun passes on the frozen sample and executes both paths, all_paths, and reset', () => {
    const { asset, lab } = readTurnsSample();
    const qa = runWidgetAssetQaDryRun(asset);

    expect(qa.ok, qa.errors.join('; ')).toBe(true);
    expect(qa.errors).toEqual([]);
    expect(qa.assetId).toBe('asset_ll_frozen_lab_turns');
    expect(qa.widgetKind).toBe('request_lab');
    expect(qa.rpcExecuted.length).toBeGreaterThanOrEqual(4);
    expect(qa.rpcExecuted.every((entry) => entry.startsWith('runRequestLab:'))).toBe(true);
    expect(qa.rpcExecuted.some((entry) => entry.includes('all_paths'))).toBe(true);
    expect(qa.rpcExecuted.some((entry) => entry.includes('reset'))).toBe(true);

    // Also verify turnsForm.dryRun actually plays both paths, all_paths completion, and reset
    const reachedEnds = new Set<string>();
    let reachedAllPaths = false;
    let ranResetCleanly = false;

    const dry = turnsForm.dryRun(lab, () => {
      const inner = openTurnsPlayer(asset);
      return {
        get screen() {
          return inner.screen;
        },
        get draft() {
          return inner.draft;
        },
        get completed() {
          return inner.completed;
        },
        act(action, draft) {
          inner.act(action, draft);
          for (const endId of inner.screen.endedPaths) reachedEnds.add(endId);
          if (inner.screen.allPathsTaken && inner.completed) reachedAllPaths = true;
          if (
            action.type === 'reset' &&
            inner.screen.reply === null &&
            inner.screen.sentCount === 0 &&
            !inner.completed
          ) {
            ranResetCleanly = true;
          }
        },
      };
    });

    expect(dry.problems).toEqual([]);
    expect(dry.played.length).toBeGreaterThanOrEqual(4);
    expect(dry.played.some((entry) => entry.includes('all_paths'))).toBe(true);
    expect(dry.played.some((entry) => entry.includes('reset'))).toBe(true);
    expect(reachedEnds).toEqual(new Set(['confirm', 'offer_waiting']));
    expect(reachedAllPaths).toBe(true);
    expect(ranResetCleanly).toBe(true);
  });
});

describe('Request Lab turns form (#160) — TurnsView static render checks', () => {
  it('renders initial state with goal, intro, sends box, enabled Send, Reset, and no reply/cards/kind name', () => {
    const { asset } = readTurnsSample();
    const surface = openSyntheticSurface(asset);
    const markup = renderTurnsMarkup(surface.state);
    const text = decodeHtmlText(markup);

    expect(markup).toContain('data-testid="request-lab-widget"');
    expect(text).toContain(EXPECTED_GOAL);
    expect(text).toContain(EXPECTED_INTRO_TEXT);
    expect(text).toContain('Your program sends');
    expect(text).toContain("Omar's message");
    expect(text).toContain('Send to Claude');
    expect(text).toContain('Reset');

    expect(extractOpeningTag(markup, 'lab-act-button')).not.toContain('disabled=');
    expect(extractOpeningTag(markup, 'lab-reset-button')).not.toContain('disabled=');

    expect(text).not.toContain('Claude replies');
    expect(markup).not.toContain('data-testid="lab-claude-replies"');
    expect(text).not.toContain(EXPECTED_CHOICES_LABEL);
    expect(text).not.toContain('1 message sent');
    expect(text).not.toContain('Ask about this');
    expect(text).not.toMatch(/Request Lab|What-if Lab/);
    expect(markup).not.toMatch(/Request Lab|What-if Lab/);
  });

  it('renders reply state with 1 message sent, Example reply, note, Ask about this, cards, and Send disabled until a card is picked', () => {
    const { asset } = readTurnsSample();
    const afterFirst = runTurnsRpc(openSyntheticSurface(asset), { type: 'send' });

    // Without a card picked: Send is disabled
    const noCardMarkup = renderTurnsMarkup(afterFirst.state);
    const noCardText = decodeHtmlText(noCardMarkup);

    expect(noCardText).toContain('1 message sent');
    expect(noCardText).not.toContain(EXPECTED_RESEND_NOTE);
    expect(noCardMarkup).toContain('data-testid="lab-claude-replies"');
    expect(noCardText).toContain('Claude replies');
    expect(noCardText).toContain('Example reply');
    expect(noCardText).toContain('check_course');
    expect(noCardText).toContain(EXPECTED_ASK_PLACES_NOTE);
    expect(noCardMarkup).toContain('data-testid="lab-ask-button"');
    expect(noCardText).toContain('Ask about this');
    expect(noCardText).toContain(EXPECTED_CHOICES_LABEL);
    expect(noCardText).toContain('2 places are free');
    expect(noCardText).toContain('The course is full');
    expect(extractOptionLabel(noCardMarkup, 'two_left')).not.toContain('checked=""');
    expect(extractOptionLabel(noCardMarkup, 'none_left')).not.toContain('checked=""');
    expect(extractOpeningTag(noCardMarkup, 'lab-act-button')).toContain('disabled=""');
    expect(noCardText).not.toMatch(/Request Lab|What-if Lab/);

    // With a card picked in labDraft: Send is enabled and list previews Claude's request + tool result
    const withCardMarkup = renderTurnsMarkup({
      ...afterFirst.state,
      labDraft: { cardId: 'two_left' },
    });
    const withCardText = decodeHtmlText(withCardMarkup);

    expect(extractOpeningTag(withCardMarkup, 'lab-act-button')).not.toContain('disabled=');
    expect(extractOptionLabel(withCardMarkup, 'two_left')).toContain('checked=""');
    expect(extractOptionLabel(withCardMarkup, 'none_left')).not.toContain('checked=""');
    expect(withCardText).toContain("Claude's request");
    expect(withCardText).toContain('Result from your program');
  });

  it('renders resend note on second Send and all_paths_note once both paths are done', () => {
    const { asset } = readTurnsSample();
    let surface = openSyntheticSurface(asset);
    surface = runTurnsRpc(surface, { type: 'send' });
    surface = runTurnsRpc(surface, { type: 'send' }, { cardId: 'two_left' });

    // Second Send (3 messages sent + resend note)
    const secondSendMarkup = renderTurnsMarkup(surface.state);
    const secondSendText = decodeHtmlText(secondSendMarkup);
    expect(secondSendText).toMatch(
      /3 messages sent\.?\s+The whole list goes again\. Claude remembers nothing between two requests\./
    );
    expect(secondSendText).toContain(EXPECTED_ASK_JOIN_NOTE);
    expect(secondSendText).toContain('Omar is on the list');
    expect(extractOpeningTag(secondSendMarkup, 'lab-act-button')).toContain('disabled=""');

    // Finish Path 1 and Path 2 -> done state
    surface = runTurnsRpc(surface, { type: 'send' }, { cardId: 'signed_up' });
    surface = runTurnsRpc(surface, { type: 'send' }, { cardId: 'none_left' });

    const doneMarkup = renderTurnsMarkup(surface.state);
    const doneText = decodeHtmlText(doneMarkup);
    expect(doneText).toMatch(
      /3 messages sent\.?\s+The whole list goes again\. Claude remembers nothing between two requests\./
    );
    expect(doneText).toContain('Saturday is full. Which other day suits you?');
    expect(doneText).toContain(EXPECTED_ALL_PATHS_NOTE);
    expect(extractOptionLabel(doneMarkup, 'two_left')).not.toContain('checked=""');
    expect(extractOptionLabel(doneMarkup, 'none_left')).not.toContain('checked=""');
    expect(extractOpeningTag(doneMarkup, 'lab-act-button')).toContain('disabled=""');
    expect(doneText).not.toMatch(/Request Lab|What-if Lab/);
  });
});
