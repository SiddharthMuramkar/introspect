import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { GuessAndRunView } from '@/components/a2ui/widgets/labs/GuessAndRunView';
import { WhatIfLabView } from '@/components/a2ui/widgets/labs/WhatIfLab';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import { summarizeLabForTutor } from '@/lib/labs/engine';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { MAX_NUMBER_FIELD_CHARS } from '@/lib/labs/shared/limits';
import {
  placeholderIds,
  publicControls,
  startSettings,
  type LabSettings,
} from '@/lib/labs/shared/settings';
import {
  canRunGuessAndRun,
  cleanGuessAndRunDraft,
  evaluateRun,
  formatResultLine,
  formatResultWhy,
  hasValidSettings,
  isRunOutOfDate,
} from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import { GuessAndRunLabSchema, type GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import { summarizeGuessAndRunForTutor } from '@/lib/labs/what-if-lab/guess-and-run/tutor-summary';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { readLabAsset, readLabSample, type LabAsset } from './lab-samples';

const FROZEN_ASSET = readLabSample('guess_and_run');
const FROZEN_LAB = FROZEN_ASSET.lab as GuessAndRunLab;

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

function openPlayer(asset: LabAsset = FROZEN_ASSET): GuessAndRunPlayer {
  return createLabPlayer(asset) as unknown as GuessAndRunPlayer;
}

function expectRpcError(fn: () => void): RpcValidationError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(RpcValidationError);
    return err as RpcValidationError;
  }
  throw new Error('Expected RpcValidationError to be thrown');
}

function makeAsset(assetId: string, title: string, lab: GuessAndRunLab): LabAsset {
  return WidgetAssetSchema.parse({
    asset_id: assetId,
    lesson_id: 'topic-2-2-lesson-1',
    widget_kind: 'what_if_lab',
    title,
    task_statement_ids: ['2.2'],
    source_refs: [
      {
        ref_type: 'doc_slug',
        ref_value: 'platform/handle-tool-calls',
        scope_constraint: 'standard',
      },
    ],
    lab,
  }) as LabAsset;
}

/** Synthetic multi-control lab exercising arithmetic `{8 - limit}` substitution. */
function buildArithmeticLab(): GuessAndRunLab {
  return GuessAndRunLabSchema.parse({
    form: 'guess_and_run',
    goal: 'Finish all eight checks and speak up if one is missed.',
    controls: [
      {
        type: 'number',
        id: 'limit',
        label: 'Checks allowed',
        min: 1,
        max: 8,
        start: 2,
        error: 'Enter a whole number from 1 to 8.',
        ranges: [
          { id: 'short', from: 1, to: 7 },
          { id: 'full', from: 8, to: 8 },
        ],
      },
      {
        type: 'options',
        id: 'mode',
        label: 'When stopped early',
        start: 'quiet',
        options: [
          { id: 'quiet', label: 'Stay quiet' },
          { id: 'loud', label: 'Flag what is left' },
        ],
      },
    ],
    guess: {
      label: 'What do you think will happen?',
      options: [
        { id: 'all', label: 'Both go right' },
        { id: 'none', label: 'Neither goes right' },
      ],
    },
    rows: [
      {
        id: 'tasks',
        title: 'Eight bench checks',
        outcomes: [
          {
            when: { limit: 'short' },
            right: false,
            text: 'Finished {limit} of 8; {8 - limit} still waiting.',
          },
          {
            when: { limit: 'full' },
            right: true,
            text: 'Finished all {limit} checks with {8 - limit} left.',
          },
        ],
      },
      {
        id: 'alert',
        title: 'Early-stop warning',
        outcomes: [
          {
            when: { mode: 'quiet' },
            right: false,
            text: 'Left {8 - limit} unmentioned.',
          },
          {
            when: { mode: 'loud' },
            right: true,
            text: 'Reported {8 - limit} remaining.',
          },
        ],
      },
    ],
    results: [
      {
        when: { tasks: true, alert: true },
        line: 'All done.',
        why: 'Ran {limit} checks with {8 - limit} left over.',
      },
      {
        when: { tasks: false, alert: true },
        line: 'Only the alert went right.',
        why: 'Stopped early with {8 - limit} checks still waiting.',
      },
      {
        when: { tasks: true, alert: false },
        line: 'Only the checks went right.',
        why: 'Ran all {limit} checks, though quiet mode would hide an early stop.',
      },
      {
        when: { tasks: false, alert: false },
        line: 'Neither went right.',
        why: 'Stopped after {limit} checks and hid the {8 - limit} remaining.',
      },
    ],
  });
}

/**
 * Synthetic 4-control, 7-row lab mirroring #163 shapes:
 * - two `options` controls with `one_row: true`
 * - two unlabeled `joined: true` `ticks` controls (`retry_1`, `retry_2`)
 * - 7 rows without `detail`
 * - internal IDs completely disjoint from visible text so Tutor summary redaction is airtight
 */
function buildJoinedSevenRowLab(): GuessAndRunLab {
  return GuessAndRunLabSchema.parse({
    form: 'guess_and_run',
    goal: 'Label both failures accurately and choose retrying only when it helps.',
    controls: [
      {
        type: 'options',
        id: 'cause_1_cat',
        label: 'A colleague is saving the same list right now',
        start: 'opt_business_1',
        one_row: true,
        options: [
          { id: 'opt_transient_1', label: 'Transient fault' },
          { id: 'opt_validation_1', label: 'Bad input' },
          { id: 'opt_permission_1', label: 'Access denied' },
          { id: 'opt_business_1', label: 'Policy block' },
        ],
      },
      {
        type: 'ticks',
        id: 'cause_1_retry',
        joined: true,
        ticks: [{ id: 'retry_1', label: 'Trying again can help', start: false }],
      },
      {
        type: 'options',
        id: 'cause_2_cat',
        label: 'No right to lend out the grand piano',
        start: 'opt_business_2',
        one_row: true,
        options: [
          { id: 'opt_permission_2', label: 'Access denied' },
          { id: 'opt_business_2', label: 'Policy block' },
        ],
      },
      {
        type: 'ticks',
        id: 'cause_2_retry',
        joined: true,
        ticks: [{ id: 'retry_2', label: 'Trying again can help', start: false }],
      },
    ],
    guess: {
      label: 'How many cases go right?',
      options: [
        { id: 'guess_all_7', label: 'All seven go right' },
        { id: 'guess_some_7', label: 'Only some go right' },
        { id: 'guess_none_7', label: 'None go right' },
      ],
    },
    rows: [
      {
        id: 'case_row_1',
        title: 'Concurrent save conflict',
        outcomes: [
          {
            when: { cause_1_cat: 'opt_transient_1', retry_1: true },
            right: true,
            text: 'Waited briefly and saved cleanly.',
          },
          {
            when: [
              { cause_1_cat: ['opt_validation_1', 'opt_permission_1', 'opt_business_1'] },
              { cause_1_cat: 'opt_transient_1', retry_1: false },
            ],
            right: false,
            text: 'Gave up or misread the temporary lock.',
          },
        ],
      },
      {
        id: 'case_row_2',
        title: 'Brief write lock clears',
        outcomes: [
          {
            when: { cause_1_cat: 'opt_transient_1', retry_1: true },
            right: true,
            text: 'Second attempt succeeded after the lock released.',
          },
          {
            when: [
              { cause_1_cat: ['opt_validation_1', 'opt_permission_1', 'opt_business_1'] },
              { cause_1_cat: 'opt_transient_1', retry_1: false },
            ],
            right: false,
            text: 'Did not recover from the brief lock.',
          },
        ],
      },
      {
        id: 'case_row_3',
        title: 'Backoff before repeat',
        outcomes: [
          {
            when: { retry_1: true },
            right: true,
            text: 'Scheduled a repeat attempt.',
          },
          {
            when: { retry_1: false },
            right: false,
            text: 'Stopped on the first busy reply.',
          },
        ],
      },
      {
        id: 'case_row_4',
        title: 'Busy-list category logged',
        outcomes: [
          {
            when: { cause_1_cat: 'opt_transient_1' },
            right: true,
            text: 'Recorded as temporary contention.',
          },
          {
            when: { cause_1_cat: ['opt_validation_1', 'opt_permission_1', 'opt_business_1'] },
            right: false,
            text: 'Logged under the wrong failure category.',
          },
        ],
      },
      {
        id: 'case_row_5',
        title: 'Grand piano loan request',
        outcomes: [
          {
            when: { cause_2_cat: 'opt_permission_2', retry_2: false },
            right: true,
            text: 'Asked a manager instead of looping.',
          },
          {
            when: [
              { cause_2_cat: 'opt_business_2' },
              { cause_2_cat: 'opt_permission_2', retry_2: true },
            ],
            right: false,
            text: 'Misclassified the missing permission or retried uselessly.',
          },
        ],
      },
      {
        id: 'case_row_6',
        title: 'No repeat on denied action',
        outcomes: [
          {
            when: { retry_2: false },
            right: true,
            text: 'Stopped immediately without repeating a denied call.',
          },
          {
            when: { retry_2: true },
            right: false,
            text: 'Repeated a call that will always be denied.',
          },
        ],
      },
      {
        id: 'case_row_7',
        title: 'Escalation route chosen',
        outcomes: [
          {
            when: { cause_2_cat: 'opt_permission_2' },
            right: true,
            text: 'Routed to an approver with the right authority.',
          },
          {
            when: { cause_2_cat: 'opt_business_2' },
            right: false,
            text: 'Treated a missing right as a policy rule.',
          },
        ],
      },
    ],
    results: [
      {
        when: { case_row_1: true, case_row_5: true },
        line: 'All seven went right.',
        why: 'Both failures carry the right label and retry choice.',
      },
      {
        when: [
          { case_row_1: true, case_row_5: false },
          { case_row_1: false, case_row_5: true },
        ],
        line: 'Only one side went right.',
        why: 'One failure still carries the wrong label or retry choice.',
      },
      {
        when: { case_row_1: false, case_row_5: false },
        line: 'Neither side went right.',
        why: 'Both failures need the right label and retry choice.',
      },
    ],
  });
}

function padWords(prefix: string, targetLength: number): string {
  const filler = ' carefully checked detail for every greenhouse valve and scheduled run';
  let text = prefix;
  while (text.length < targetLength) text += filler;
  return `${text.slice(0, targetLength - 1).trimEnd()}.`;
}

/** Worst-case schema-valid 7-row, 4-control lab with long strings near schema maximums. */
function buildMaxSizeLab(): GuessAndRunLab {
  const mkOpt = (prefix: string) => [
    { id: `${prefix}_a`, label: padWords(`Option Alpha for ${prefix}`, 150) },
    { id: `${prefix}_b`, label: padWords(`Option Beta for ${prefix}`, 150) },
  ];

  return GuessAndRunLabSchema.parse({
    form: 'guess_and_run',
    goal: padWords('Long goal describing all seven cases and four controls', 380),
    controls: [
      {
        type: 'number',
        id: 'ctl_num',
        label: padWords('Maximum rounds allowed before halting the batch runner', 150),
        min: 1,
        max: 20,
        start: 2,
        error: padWords('Enter a whole number from 1 to 20', 150),
        ranges: [
          { id: 'rng_low', from: 1, to: 9 },
          { id: 'rng_high', from: 10, to: 20 },
        ],
      },
      {
        type: 'options',
        id: 'ctl_opt_1',
        label: padWords('First policy choice when a single request stalls', 150),
        start: 'opt1_a',
        options: mkOpt('opt1'),
      },
      {
        type: 'options',
        id: 'ctl_opt_2',
        label: padWords('Second policy choice when an upstream service returns busy', 150),
        start: 'opt2_a',
        options: mkOpt('opt2'),
      },
      {
        type: 'options',
        id: 'ctl_opt_3',
        label: padWords('Third policy choice for reporting partial progress back', 150),
        start: 'opt3_a',
        options: mkOpt('opt3'),
      },
    ],
    guess: {
      label: padWords('What outcome do you expect from this full configuration', 150),
      options: [
        { id: 'guess_a', label: padWords('All seven rows succeed cleanly on the first pass', 150) },
        { id: 'guess_b', label: padWords('Only a subset of rows finish without errors', 150) },
        { id: 'guess_c', label: padWords('None of the seven rows reach the goal', 150) },
      ],
    },
    rows: Array.from({ length: 7 }, (_, i) => ({
      id: `long_row_${i + 1}`,
      title: padWords(`Long scenario row title number ${i + 1}`, 150),
      detail: padWords(`Long initial scenario detail for row number ${i + 1}`, 380),
      outcomes: [
        {
          when: { ctl_num: 'rng_high', ctl_opt_1: 'opt1_b' },
          right: true,
          text: padWords(`Row ${i + 1} succeeded cleanly after {ctl_num} rounds`, 380),
        },
        {
          when: [{ ctl_num: 'rng_low' }, { ctl_num: 'rng_high', ctl_opt_1: 'opt1_a' }],
          right: false,
          text: padWords(`Row ${i + 1} failed early after {ctl_num} rounds`, 380),
        },
      ],
    })),
    results: [
      {
        when: { long_row_1: true },
        line: padWords('All seven long rows reached the target outcome', 380),
        why: padWords('The high round cap and beta policy let every single row complete cleanly', 380),
        note: padWords('Keep an eye on repeated rounds eating into the remaining margin', 380),
      },
      {
        when: { long_row_1: false },
        line: padWords('None of the seven long rows reached the target outcome', 380),
        why: padWords('Either the round cap was too low or the alpha policy hid unfinished work', 380),
        note: padWords('Raise the cap and switch the policy to see every row turn green', 380),
      },
    ],
  });
}

function collectKeysAndExactStrings(node: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof node === 'string') {
    out.add(node);
  } else if (Array.isArray(node)) {
    for (const item of node) collectKeysAndExactStrings(item, out);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out.add(key);
      collectKeysAndExactStrings(value, out);
    }
  }
  return out;
}

const NOOP_CALLBACKS: WidgetCallbacksValue = {
  onDraftChange: () => {},
  onRunSimulation: () => {},
  onSubmitConceptCheck: () => {},
  onTriggerCheckpoint: () => {},
  isTutorStreaming: false,
};

function renderGuessAndRun(params: {
  screen: GuessAndRunScreen;
  draft: GuessAndRunDraft;
  completed: boolean;
  actionCount?: number;
  title?: string;
  viaWrapper?: boolean;
}): string {
  const title = params.title ?? FROZEN_ASSET.title;
  const state = {
    title,
    lab: {
      form: 'guess_and_run',
      actionCount: params.actionCount ?? params.screen.run?.number ?? 0,
      lastSubmissionId: null,
      screen: params.screen,
    },
    labDraft: params.draft,
    completed: params.completed,
    tutorAnnotation: '',
    explanationNote: '',
    hint: null,
    citations: [],
  };
  const dataModel = new DataModel({ whatIfLab: state });
  const context = {
    componentModel: {
      id: 'root',
      type: 'WhatIfLab',
      properties: { title, statePath: '/whatIfLab' },
    },
    dataContext: {
      surface: { id: 'stage_asset_ll_frozen_lab_guess' },
      dataModel,
      resolveDynamicValue: (v: unknown) => v,
    },
  } as unknown as ComponentContext;

  const Component = params.viaWrapper ? WhatIfLabView : GuessAndRunView;
  return renderToStaticMarkup(
    createElement(
      WidgetCallbacksContext.Provider,
      { value: NOOP_CALLBACKS },
      createElement(Component, { context })
    )
  );
}

// ============================================================================
// 1. Full table test of the frozen sample via createLabPlayer
// ============================================================================

describe('guess_and_run (#162) — frozen sample opening state and full outcome table', () => {
  it('opens with starting settings, empty guess, stripped number ranges, and rows without outcomes', () => {
    const player = openPlayer();

    expect(player.screen.goal).toBe(
      "Water all six greenhouses, and say so when a job doesn't finish."
    );
    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({
      settings: { limit: '2', at_limit: 'return' },
      guess: null,
    });

    expect(player.screen.controls).toHaveLength(2);
    const limitControl = player.screen.controls[0];
    expect(limitControl).toEqual({
      type: 'number',
      id: 'limit',
      label: 'Limit on rounds',
      min: 1,
      max: 30,
      start: 2,
      error: 'Enter a whole number from 1 to 30.',
      ranges: [],
    });

    expect(player.screen.rows).toEqual([
      { id: 'watering', title: 'Water six greenhouses', detail: null },
      { id: 'stuck', title: 'A valve that never opens', detail: null },
    ]);
    for (const row of player.screen.rows) {
      expect('outcomes' in row).toBe(false);
    }

    expect(player.screen.guess).toEqual({
      label: 'What do you think will happen?',
      options: [
        { id: 'both', label: 'Both go right' },
        { id: 'one', label: 'Only one' },
        { id: 'none', label: 'Neither' },
      ],
    });

    // Browser screen must never leak range boundaries or server-only outcome tables.
    const serialized = JSON.stringify(player.screen);
    for (const secret of [
      'too_low',
      'just_enough',
      'plenty',
      'Neither went right',
      'A few repeated rounds',
      'outcomes',
      'results',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  const FROZEN_EXPECTED_TABLE: Array<{
    label: string;
    limit: string;
    at_limit: 'return' | 'report';
    goalReached: boolean;
    completed: boolean;
    line: string;
    why: string;
    note: string | null;
    watering: { right: boolean; text: string };
    stuck: { right: boolean; text: string };
  }> = [
    {
      label: 'too_low min (1) × return',
      limit: '1',
      at_limit: 'return',
      goalReached: false,
      completed: false,
      line: 'Neither went right.',
      why: 'The limit cut the watering off, and nobody heard about it.',
      note: null,
      watering: { right: false, text: 'Stopped after 1 rounds. The report looks finished.' },
      stuck: { right: false, text: 'Ran 1 rounds and reported a finished job.' },
    },
    {
      label: 'too_low max (6) × return',
      limit: '6',
      at_limit: 'return',
      goalReached: false,
      completed: false,
      line: 'Neither went right.',
      why: 'The limit cut the watering off, and nobody heard about it.',
      note: null,
      watering: { right: false, text: 'Stopped after 6 rounds. The report looks finished.' },
      stuck: { right: false, text: 'Ran 6 rounds and reported a finished job.' },
    },
    {
      label: 'too_low min (1) × report',
      limit: '1',
      at_limit: 'report',
      goalReached: false,
      completed: false,
      line: 'Only one went right.',
      why: 'The stuck job was reported. The watering needed more than 1 rounds.',
      note: null,
      watering: { right: false, text: "Stopped after 1 rounds and said so. The job isn't done." },
      stuck: { right: true, text: 'Ran 1 rounds, then said that the valve is stuck.' },
    },
    {
      label: 'too_low max (6) × report',
      limit: '6',
      at_limit: 'report',
      goalReached: false,
      completed: false,
      line: 'Only one went right.',
      why: 'The stuck job was reported. The watering needed more than 6 rounds.',
      note: null,
      watering: { right: false, text: "Stopped after 6 rounds and said so. The job isn't done." },
      stuck: { right: true, text: 'Ran 6 rounds, then said that the valve is stuck.' },
    },
    {
      label: 'just_enough min (7) × return',
      limit: '7',
      at_limit: 'return',
      goalReached: false,
      completed: false,
      line: 'Only one went right.',
      why: 'The watering had enough rounds. The stuck job looks finished in the report.',
      note: null,
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: false, text: 'Ran 7 rounds and reported a finished job.' },
    },
    {
      label: 'just_enough max (9) × return',
      limit: '9',
      at_limit: 'return',
      goalReached: false,
      completed: false,
      line: 'Only one went right.',
      why: 'The watering had enough rounds. The stuck job looks finished in the report.',
      note: null,
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: false, text: 'Ran 9 rounds and reported a finished job.' },
    },
    {
      label: 'just_enough min (7) × report',
      limit: '7',
      at_limit: 'report',
      goalReached: true,
      completed: true,
      line: 'Both went right.',
      why: 'The watering ended by itself, and the stuck job was stopped and reported.',
      note: 'A few repeated rounds would cut the watering off.',
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: true, text: 'Ran 7 rounds, then said that the valve is stuck.' },
    },
    {
      label: 'just_enough mid (8) × report',
      limit: '8',
      at_limit: 'report',
      goalReached: true,
      completed: true,
      line: 'Both went right.',
      why: 'The watering ended by itself, and the stuck job was stopped and reported.',
      note: 'A few repeated rounds would cut the watering off.',
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: true, text: 'Ran 8 rounds, then said that the valve is stuck.' },
    },
    {
      label: 'just_enough max (9) × report',
      limit: '9',
      at_limit: 'report',
      goalReached: true,
      completed: true,
      line: 'Both went right.',
      why: 'The watering ended by itself, and the stuck job was stopped and reported.',
      note: 'A few repeated rounds would cut the watering off.',
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: true, text: 'Ran 9 rounds, then said that the valve is stuck.' },
    },
    {
      label: 'plenty min (10) × return',
      limit: '10',
      at_limit: 'return',
      goalReached: false,
      completed: false,
      line: 'Only one went right.',
      why: 'The watering had enough rounds. The stuck job looks finished in the report.',
      note: null,
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: false, text: 'Ran 10 rounds and reported a finished job.' },
    },
    {
      label: 'plenty max (30) × return',
      limit: '30',
      at_limit: 'return',
      goalReached: false,
      completed: false,
      line: 'Only one went right.',
      why: 'The watering had enough rounds. The stuck job looks finished in the report.',
      note: null,
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: false, text: 'Ran 30 rounds and reported a finished job.' },
    },
    {
      label: 'plenty min (10) × report',
      limit: '10',
      at_limit: 'report',
      goalReached: true,
      completed: true,
      line: 'Both went right.',
      why: 'The watering ended by itself, and the stuck job was stopped and reported.',
      note: null,
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: true, text: 'Ran 10 rounds, then said that the valve is stuck.' },
    },
    {
      label: 'plenty max (30) × report',
      limit: '30',
      at_limit: 'report',
      goalReached: true,
      completed: true,
      line: 'Both went right.',
      why: 'The watering ended by itself, and the stuck job was stopped and reported.',
      note: null,
      watering: { right: true, text: 'Finished after 7 rounds.' },
      stuck: { right: true, text: 'Ran 30 rounds, then said that the valve is stuck.' },
    },
  ];

  it.each(FROZEN_EXPECTED_TABLE)(
    'produces the exact hand-authored outcome for $label',
    (expected) => {
      const player = openPlayer();
      player.act(
        { type: 'run' },
        { settings: { limit: expected.limit, at_limit: expected.at_limit }, guess: 'both' }
      );

      expect(player.completed).toBe(expected.completed);
      expect(player.draft).toEqual({
        settings: { limit: expected.limit, at_limit: expected.at_limit },
        guess: null,
      });

      const run = player.screen.run;
      expect(run).not.toBeNull();
      expect(run!.settings).toEqual({ limit: expected.limit, at_limit: expected.at_limit });
      expect(run!.goalReached).toBe(expected.goalReached);
      expect(run!.guessed).toBe('Both go right');
      expect(run!.number).toBe(1);
      expect(run!.line).toBe(expected.line);
      expect(run!.why).toBe(expected.why);
      expect(run!.note).toBe(expected.note);
      expect(run!.rows.watering).toEqual({ ...expected.watering, changed: false });
      expect(run!.rows.stuck).toEqual({ ...expected.stuck, changed: false });
    }
  );
});

// ============================================================================
// 2. Guess requirement, optional guess after Run 1, "Changed" tracking & Reset
// ============================================================================

describe('guess_and_run (#162) — guess lifecycle, Changed tracking, continuation, and Reset', () => {
  it('requires a valid guess before Run 1 (400 if missing or unknown)', () => {
    const player = openPlayer();

    const missingErr = expectRpcError(() =>
      player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: null })
    );
    expect(missingErr.statusCode).toBe(400);

    const omittedErr = expectRpcError(() =>
      player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' } })
    );
    expect(omittedErr.statusCode).toBe(400);

    const unknownErr = expectRpcError(() =>
      player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: 'bogus' })
    );
    expect(unknownErr.statusCode).toBe(400);

    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
  });

  it('tracks run numbers, optional guesses, per-row Changed tags, goal continuation, and Reset', () => {
    const player = openPlayer();

    // Run 1 with guess: changed is false on every row, guess clears, settings stay.
    player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: 'both' });
    const run1 = player.screen.run!;
    expect(run1.number).toBe(1);
    expect(run1.guessed).toBe('Both go right');
    expect(formatResultLine(run1)).toBe('You expected: Both go right. Neither went right.');
    expect(formatResultWhy(run1)).toBe(
      'The limit cut the watering off, and nobody heard about it.'
    );
    expect(run1.rows.watering.changed).toBe(false);
    expect(run1.rows.stuck.changed).toBe(false);
    expect(player.draft).toEqual({
      settings: { limit: '2', at_limit: 'return' },
      guess: null,
    });
    expect(player.completed).toBe(false);

    // Run 2 without a guess: succeeds, guessed is null, both rows changed from Run 1.
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'return' }, guess: null });
    const run2 = player.screen.run!;
    expect(run2.number).toBe(2);
    expect(run2.guessed).toBeNull();
    expect(formatResultLine(run2)).toBe('Only one went right.');
    expect(formatResultLine(run2)).not.toContain('You expected:');
    expect(run2.rows.watering).toEqual({
      right: true,
      text: 'Finished after 7 rounds.',
      changed: true,
    });
    expect(run2.rows.stuck).toEqual({
      right: false,
      text: 'Ran 8 rounds and reported a finished job.',
      changed: true,
    });
    expect(run2.goalReached).toBe(false);
    expect(player.completed).toBe(false);

    // Run 3 changing only at_limit: watering identical (changed: false), stuck differs (changed: true).
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'report' }, guess: null });
    const run3 = player.screen.run!;
    expect(run3.number).toBe(3);
    expect(run3.guessed).toBeNull();
    expect(run3.goalReached).toBe(true);
    expect(player.completed).toBe(true);
    expect(run3.rows.watering).toEqual({
      right: true,
      text: 'Finished after 7 rounds.',
      changed: false,
    });
    expect(run3.rows.stuck).toEqual({
      right: true,
      text: 'Ran 8 rounds, then said that the valve is stuck.',
      changed: true,
    });
    expect(formatResultWhy(run3)).toBe(
      'The watering ended by itself, and the stuck job was stopped and reported. A few repeated rounds would cut the watering off.'
    );

    // Run 4 re-running exact same settings: changed is false on every row.
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'report' }, guess: null });
    const run4 = player.screen.run!;
    expect(run4.number).toBe(4);
    expect(run4.rows.watering.changed).toBe(false);
    expect(run4.rows.stuck.changed).toBe(false);
    expect(run4.goalReached).toBe(true);
    expect(player.completed).toBe(true);

    // Run 5 continuing after goal: switching to a non-goal setting clears goalReached and completed.
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'return' }, guess: 'one' });
    const run5 = player.screen.run!;
    expect(run5.number).toBe(5);
    expect(run5.guessed).toBe('Only one');
    expect(formatResultLine(run5)).toBe('You expected: Only one. Only one went right.');
    expect(run5.goalReached).toBe(false);
    expect(player.completed).toBe(false);
    expect(run5.rows.watering.changed).toBe(false);
    expect(run5.rows.stuck.changed).toBe(true);
    expect(player.draft.guess).toBeNull();

    // Reset restores initial state, requires a guess again, and resets run.number to 1.
    player.act({ type: 'reset' });
    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({
      settings: { limit: '2', at_limit: 'return' },
      guess: null,
    });

    const afterResetNoGuess = expectRpcError(() =>
      player.act({ type: 'run' }, { settings: { limit: '10', at_limit: 'report' }, guess: null })
    );
    expect(afterResetNoGuess.statusCode).toBe(400);

    player.act({ type: 'run' }, { settings: { limit: '10', at_limit: 'report' }, guess: 'both' });
    const postResetRun = player.screen.run!;
    expect(postResetRun.number).toBe(1);
    expect(postResetRun.guessed).toBe('Both go right');
    expect(postResetRun.rows.watering.changed).toBe(false);
    expect(postResetRun.rows.stuck.changed).toBe(false);
    expect(postResetRun.goalReached).toBe(true);
    expect(player.completed).toBe(true);
  });

  it('marks a row as changed when only its substituted text changes while right stays the same', () => {
    const player = openPlayer();
    player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: 'none' });
    player.act({ type: 'run' }, { settings: { limit: '5', at_limit: 'return' }, guess: null });

    const run2 = player.screen.run!;
    expect(run2.rows.watering).toEqual({
      right: false,
      text: 'Stopped after 5 rounds. The report looks finished.',
      changed: true,
    });
    expect(run2.rows.stuck).toEqual({
      right: false,
      text: 'Ran 5 rounds and reported a finished job.',
      changed: true,
    });
  });
});

// ============================================================================
// 3. Number validation & edge cases
// ============================================================================

describe('guess_and_run (#162) — number validation, canonicalization, and arithmetic placeholders', () => {
  const INVALID_NUMBERS = ['', '0', '31', '2.5', '-3', '1e1', 'abc'] as const;

  it.each(INVALID_NUMBERS)(
    'rejects invalid number entry %j through createLabPlayer with 400 and the control error message',
    (invalidEntry) => {
      const player = openPlayer();
      const err = expectRpcError(() =>
        player.act(
          { type: 'run' },
          { settings: { limit: invalidEntry, at_limit: 'return' }, guess: 'both' }
        )
      );
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe('Enter a whole number from 1 to 30.');
    }
  );

  it('also rejects invalid number entries on runs after Run 1 with the control error message', () => {
    const player = openPlayer();
    player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: 'none' });

    const err = expectRpcError(() =>
      player.act({ type: 'run' }, { settings: { limit: '31', at_limit: 'return' }, guess: null })
    );
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe('Enter a whole number from 1 to 30.');
  });

  it.each([' 8 ', '08'])(
    'accepts valid padded or leading-zero entry %j as 8 and canonicalizes run and draft settings',
    (entry) => {
      const player = openPlayer();
      player.act({ type: 'run' }, { settings: { limit: entry, at_limit: 'return' }, guess: 'one' });

      const run = player.screen.run!;
      expect(run.settings).toEqual({ limit: '8', at_limit: 'return' });
      expect(player.draft).toEqual({
        settings: { limit: '8', at_limit: 'return' },
        guess: null,
      });
      expect(run.rows.watering).toEqual({
        right: true,
        text: 'Finished after 7 rounds.',
        changed: false,
      });
      expect(run.rows.stuck).toEqual({
        right: false,
        text: 'Ran 8 rounds and reported a finished job.',
        changed: false,
      });
      expect(isRunOutOfDate(player.screen, player.draft)).toBe(false);
    }
  );

  it('evaluateRun returns null for invalid numbers or unknown options, and hasValidSettings works on publicControls', () => {
    for (const invalidEntry of INVALID_NUMBERS) {
      expect(
        evaluateRun(FROZEN_LAB, {
          settings: { limit: invalidEntry, at_limit: 'return' },
          guess: 'both',
          previous: null,
        })
      ).toBeNull();
    }
    expect(
      evaluateRun(FROZEN_LAB, {
        settings: { limit: '8', at_limit: 'unknown_option' },
        guess: 'both',
        previous: null,
      })
    ).toBeNull();

    const browserControls = publicControls(FROZEN_LAB.controls);
    expect(browserControls[0].type === 'number' && browserControls[0].ranges).toEqual([]);

    expect(hasValidSettings(browserControls, { limit: '1', at_limit: 'return' })).toBe(true);
    expect(hasValidSettings(browserControls, { limit: ' 08 ', at_limit: 'report' })).toBe(true);
    expect(hasValidSettings(browserControls, { limit: '30', at_limit: 'report' })).toBe(true);
    for (const invalidEntry of INVALID_NUMBERS) {
      expect(
        hasValidSettings(browserControls, { limit: invalidEntry, at_limit: 'return' }),
        `invalidEntry=${JSON.stringify(invalidEntry)}`
      ).toBe(false);
    }
    expect(hasValidSettings(browserControls, { limit: '8', at_limit: 'unknown_option' })).toBe(
      false
    );
  });

  it('canRunGuessAndRun enforces guess before Run 1 and valid settings on every run', () => {
    const player = openPlayer();
    const initialScreen = player.screen;

    expect(
      canRunGuessAndRun(initialScreen, {
        settings: { limit: '2', at_limit: 'return' },
        guess: null,
      })
    ).toBe(false);
    expect(
      canRunGuessAndRun(initialScreen, {
        settings: { limit: '2', at_limit: 'return' },
        guess: 'both',
      })
    ).toBe(true);
    expect(
      canRunGuessAndRun(initialScreen, {
        settings: { limit: '31', at_limit: 'return' },
        guess: 'both',
      })
    ).toBe(false);
    expect(
      canRunGuessAndRun(initialScreen, {
        settings: { limit: '2', at_limit: 'return' },
        guess: 'not_an_option',
      })
    ).toBe(false);
    expect(
      canRunGuessAndRun(
        initialScreen,
        cleanGuessAndRunDraft(initialScreen, {
          settings: { limit: '2', at_limit: 'return' },
          guess: 'not_an_option',
        })
      )
    ).toBe(false);

    player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: 'both' });
    const afterRunScreen = player.screen;

    expect(
      canRunGuessAndRun(afterRunScreen, {
        settings: { limit: '8', at_limit: 'return' },
        guess: null,
      })
    ).toBe(true);
    expect(
      canRunGuessAndRun(afterRunScreen, {
        settings: { limit: '8', at_limit: 'return' },
        guess: 'one',
      })
    ).toBe(true);
    expect(
      canRunGuessAndRun(afterRunScreen, {
        settings: { limit: '0', at_limit: 'return' },
        guess: null,
      })
    ).toBe(false);
    expect(
      canRunGuessAndRun(afterRunScreen, {
        settings: { limit: 'abc', at_limit: 'return' },
        guess: 'one',
      })
    ).toBe(false);
  });

  it('substitutes arithmetic placeholders like {8 - limit} in row outcomes and result why', () => {
    const lab = buildArithmeticLab();

    const shortRun = evaluateRun(lab, {
      settings: { limit: '3', mode: 'loud' },
      guess: 'all',
      previous: null,
    });
    expect(shortRun).not.toBeNull();
    expect(shortRun!.rows.tasks).toEqual({
      right: false,
      text: 'Finished 3 of 8; 5 still waiting.',
      changed: false,
    });
    expect(shortRun!.rows.alert).toEqual({
      right: true,
      text: 'Reported 5 remaining.',
      changed: false,
    });
    expect(shortRun!.why).toBe('Stopped early with 5 checks still waiting.');
    expect(shortRun!.goalReached).toBe(false);

    const fullRun = evaluateRun(lab, {
      settings: { limit: '8', mode: 'loud' },
      guess: null,
      previous: shortRun,
    });
    expect(fullRun).not.toBeNull();
    expect(fullRun!.rows.tasks).toEqual({
      right: true,
      text: 'Finished all 8 checks with 0 left.',
      changed: true,
    });
    expect(fullRun!.why).toBe('Ran 8 checks with 0 left over.');
    expect(fullRun!.goalReached).toBe(true);
  });
});

// ============================================================================
// 4. isRunOutOfDate and cleanGuessAndRunDraft
// ============================================================================

describe('guess_and_run (#162) — isRunOutOfDate and cleanGuessAndRunDraft', () => {
  it('detects out-of-date settings accurately across numbers, options, guesses, and ticks', () => {
    const player = openPlayer();

    // Before Run 1: never out of date, even if settings changed or are invalid.
    expect(isRunOutOfDate(player.screen, player.draft)).toBe(false);
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: '31', at_limit: 'report' },
        guess: 'both',
      })
    ).toBe(false);

    // Right after Run 1: up to date.
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'return' }, guess: 'one' });
    expect(isRunOutOfDate(player.screen, player.draft)).toBe(false);

    // Changing only guess does NOT mark the run out of date.
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: '8', at_limit: 'return' },
        guess: 'both',
      })
    ).toBe(false);

    // Whitespace-padded equivalent number stays up to date.
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: ' 8 ', at_limit: 'return' },
        guess: null,
      })
    ).toBe(false);

    // Changing a control or typing an invalid number marks the run out of date.
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: '9', at_limit: 'return' },
        guess: null,
      })
    ).toBe(true);
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: '8', at_limit: 'report' },
        guess: null,
      })
    ).toBe(true);
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: '31', at_limit: 'return' },
        guess: null,
      })
    ).toBe(true);
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: '', at_limit: 'return' },
        guess: null,
      })
    ).toBe(true);

    // Changing back to the run's settings clears out-of-date.
    expect(
      isRunOutOfDate(player.screen, {
        settings: { limit: '8', at_limit: 'return' },
        guess: null,
      })
    ).toBe(false);

    // Ticks controls compare boolean values cleanly.
    const joinedAsset = makeAsset('asset_test_ticks_ood', 'Error labels', buildJoinedSevenRowLab());
    const ticksPlayer = openPlayer(joinedAsset);
    const runSettings: LabSettings = {
      cause_1_cat: 'opt_transient_1',
      cause_1_retry: { retry_1: true },
      cause_2_cat: 'opt_business_2',
      cause_2_retry: { retry_2: false },
    };
    ticksPlayer.act({ type: 'run' }, { settings: runSettings, guess: 'guess_some_7' });

    expect(isRunOutOfDate(ticksPlayer.screen, { settings: runSettings, guess: null })).toBe(false);
    expect(
      isRunOutOfDate(ticksPlayer.screen, {
        settings: { ...runSettings, cause_1_retry: { retry_1: false } },
        guess: null,
      })
    ).toBe(true);
    expect(
      isRunOutOfDate(ticksPlayer.screen, {
        settings: { ...runSettings, cause_2_retry: { retry_2: true } },
        guess: null,
      })
    ).toBe(true);
  });

  it('cleanGuessAndRunDraft never throws, drops unknown IDs, truncates long numbers, preserves invalid text, and picks the right fallback', () => {
    const player = openPlayer();
    const initialScreen = player.screen;
    const expectedStart = startSettings(initialScreen.controls);

    // Malformed / non-object inputs never throw and fall back to startSettings before Run 1.
    for (const raw of [null, undefined, 42, 'bad', [], true, { settings: 99, guess: {} }]) {
      expect(cleanGuessAndRunDraft(initialScreen, raw)).toEqual({
        settings: expectedStart,
        guess: null,
      });
    }

    // Unknown controls, unknown options, and unknown guess IDs are dropped; valid guess is kept.
    expect(
      cleanGuessAndRunDraft(initialScreen, {
        settings: { limit: '7', at_limit: 'unknown_opt', extra_ctl: 'nope' },
        guess: 'unknown_guess',
        extraField: 'ignored',
      })
    ).toEqual({
      settings: { limit: '7', at_limit: 'return' },
      guess: null,
    });
    expect(
      cleanGuessAndRunDraft(initialScreen, {
        settings: { limit: '7', at_limit: 'report' },
        guess: 'one',
      })
    ).toEqual({
      settings: { limit: '7', at_limit: 'report' },
      guess: 'one',
    });

    // Long number text is truncated to MAX_NUMBER_FIELD_CHARS; invalid text is preserved as typed.
    expect(
      cleanGuessAndRunDraft(initialScreen, {
        settings: { limit: '123456789012345', at_limit: 'return' },
        guess: null,
      })
    ).toEqual({
      settings: { limit: '12345678'.slice(0, MAX_NUMBER_FIELD_CHARS), at_limit: 'return' },
      guess: null,
    });
    for (const typed of ['31', '2.5', '', '-3', 'abc']) {
      expect(
        cleanGuessAndRunDraft(initialScreen, {
          settings: { limit: typed, at_limit: 'return' },
          guess: null,
        }).settings.limit
      ).toBe(typed);
    }

    // After a run exists, missing/invalid fields fall back to screen.run.settings instead of startSettings.
    player.act({ type: 'run' }, { settings: { limit: '12', at_limit: 'report' }, guess: 'both' });
    const afterRunScreen = player.screen;
    expect(cleanGuessAndRunDraft(afterRunScreen, null)).toEqual({
      settings: { limit: '12', at_limit: 'report' },
      guess: null,
    });
    expect(
      cleanGuessAndRunDraft(afterRunScreen, {
        settings: { limit: 999, at_limit: 'bogus_option' },
        guess: 'none',
      })
    ).toEqual({
      settings: { limit: '12', at_limit: 'report' },
      guess: 'none',
    });

    // Unknown tick IDs are dropped while known ticks keep booleans or fall back properly.
    const joinedAsset = makeAsset('asset_test_ticks_clean', 'Error labels', buildJoinedSevenRowLab());
    const ticksPlayer = openPlayer(joinedAsset);
    expect(
      cleanGuessAndRunDraft(ticksPlayer.screen, {
        settings: {
          cause_1_cat: 'opt_transient_1',
          cause_1_retry: { retry_1: true, unknown_tick: true },
          cause_2_cat: 'bad_opt',
          cause_2_retry: { retry_2: 'not-a-bool' },
        },
        guess: 'guess_all_7',
      })
    ).toEqual({
      settings: {
        cause_1_cat: 'opt_transient_1',
        cause_1_retry: { retry_1: true },
        cause_2_cat: 'opt_business_2',
        cause_2_retry: { retry_2: false },
      },
      guess: 'guess_all_7',
    });
  });
});

// ============================================================================
// 5. Ticks, joined controls, one_row, and 7-row lab (exercising #163 shapes)
// ============================================================================

describe('guess_and_run (#162) — ticks, joined unlabeled controls, one_row, and 7-row lab (#163 shapes)', () => {
  it('evaluates, cleans drafts, tracks out-of-date, summarizes for Tutor, and dry-runs cleanly', () => {
    const lab = buildJoinedSevenRowLab();
    const asset = makeAsset('asset_test_joined_7rows', 'Error labels and retries', lab);

    // Direct evaluateRun checks across wrong -> partial -> goal.
    const startRun = evaluateRun(lab, {
      settings: startSettings(lab.controls),
      guess: 'guess_none_7',
      previous: null,
    });
    expect(startRun).not.toBeNull();
    expect(startRun!.goalReached).toBe(false);
    expect(startRun!.line).toBe('Neither side went right.');
    expect(Object.keys(startRun!.rows)).toHaveLength(7);
    expect(startRun!.rows.case_row_1.right).toBe(false);
    expect(startRun!.rows.case_row_6.right).toBe(true); // retry_2 starts false

    const goalSettings: LabSettings = {
      cause_1_cat: 'opt_transient_1',
      cause_1_retry: { retry_1: true },
      cause_2_cat: 'opt_permission_2',
      cause_2_retry: { retry_2: false },
    };
    const goalRun = evaluateRun(lab, {
      settings: goalSettings,
      guess: null,
      previous: startRun,
    });
    expect(goalRun).not.toBeNull();
    expect(goalRun!.goalReached).toBe(true);
    expect(goalRun!.line).toBe('All seven went right.');
    expect(Object.values(goalRun!.rows).every((r) => r.right)).toBe(true);
    // case_row_6 was already right with identical text, so it must NOT be marked changed.
    expect(goalRun!.rows.case_row_6.changed).toBe(false);
    expect(goalRun!.rows.case_row_1.changed).toBe(true);
    expect(goalRun!.rows.case_row_5.changed).toBe(true);

    // Player + cleanGuessAndRunDraft + isRunOutOfDate + Tutor summary.
    const player = openPlayer(asset);
    expect(player.screen.rows).toHaveLength(7);
    expect(player.screen.controls[0]).toMatchObject({ id: 'cause_1_cat', one_row: true });
    expect(player.screen.controls[1]).toMatchObject({ id: 'cause_1_retry', joined: true });
    expect(player.screen.controls[1].label).toBeUndefined();

    player.act({ type: 'run' }, { settings: goalSettings, guess: 'guess_all_7' });
    expect(player.completed).toBe(true);
    expect(isRunOutOfDate(player.screen, player.draft)).toBe(false);

    const dirtyDraft = cleanGuessAndRunDraft(player.screen, {
      settings: { cause_1_retry: { retry_1: false, ghost_tick: true } },
      guess: null,
    });
    expect(dirtyDraft.settings.cause_1_retry).toEqual({ retry_1: false });
    expect(isRunOutOfDate(player.screen, dirtyDraft)).toBe(true);

    const summary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    const summaryJson = JSON.stringify(summary);
    expect(summaryJson).toContain('A colleague is saving the same list right now');
    expect(summaryJson).toContain('Transient fault');
    expect(summaryJson).toContain('Trying again can help');
    expect(summaryJson).toContain('All seven went right.');

    // Full dryRun over all 32 combinations + reset passes cleanly.
    const dry = guessAndRunForm.dryRun(lab, () => openPlayer(asset));
    expect(dry.problems).toEqual([]);
    expect(dry.played.length).toBeGreaterThanOrEqual(33);
  });
});

// ============================================================================
// 6. tutorSummary — zero internal IDs, rich visible context, and <= 3200 char budget
// ============================================================================

describe('guess_and_run (#162) — tutorSummary redaction, content, and 3,200-char ceiling', () => {
  const FROZEN_INTERNAL_IDS = [
    'limit',
    'at_limit',
    'return',
    'report',
    'both',
    'one',
    'none',
    'watering',
    'stuck',
    'too_low',
    'just_enough',
    'plenty',
  ] as const;

  function assertNoFrozenInternalIds(summary: Record<string, unknown>, beforeFirstRun = false) {
    const keysAndValues = collectKeysAndExactStrings(summary);
    for (const id of FROZEN_INTERNAL_IDS) {
      expect(keysAndValues.has(id), `leaked internal id "${id}" as key or exact value`).toBe(false);
    }
    const json = JSON.stringify(summary);
    for (const nonProseId of ['at_limit', 'too_low', 'just_enough', 'plenty']) {
      expect(json, `leaked internal id "${nonProseId}"`).not.toContain(nonProseId);
    }
    if (beforeFirstRun) {
      for (const id of ['watering', 'stuck', 'return', 'report', 'both', 'none']) {
        expect(json, `leaked internal id "${id}" before first run`).not.toContain(id);
      }
    }
  }

  it('summarizes initial, guessed, wrong-run, out-of-date invalid, and goal states with zero internal IDs', () => {
    const player = openPlayer();

    // 1. Before first run, no guess
    const beforeRun = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    assertNoFrozenInternalIds(beforeRun, true);
    const beforeJson = JSON.stringify(beforeRun);
    expect(beforeJson).toContain('Water all six greenhouses');
    expect(beforeJson).toContain('Limit on rounds');
    expect(beforeJson).toContain('2');
    expect(beforeJson).toContain('When the limit is reached');
    expect(beforeJson).toContain('Return what it has');

    // 2. Before first run, WITH selected guess
    const withGuess = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: { settings: { limit: '2', at_limit: 'return' }, guess: 'both' },
      completed: false,
    });
    assertNoFrozenInternalIds(withGuess, true);
    expect(JSON.stringify(withGuess)).toContain('Both go right');

    // 3. After wrong Run 1
    player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: 'both' });
    const afterWrong = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    assertNoFrozenInternalIds(afterWrong);
    const wrongJson = JSON.stringify(afterWrong);
    expect(wrongJson).toContain('Both go right');
    expect(wrongJson).toContain('Neither went right.');
    expect(wrongJson).toContain('The limit cut the watering off, and nobody heard about it.');
    expect(wrongJson).toContain('Water six greenhouses');
    expect(wrongJson).toContain('Stopped after 2 rounds. The report looks finished.');
    expect(wrongJson).toContain('A valve that never opens');
    expect(wrongJson).toContain('Ran 2 rounds and reported a finished job.');

    // 4. Out-of-date with invalid number ('31')
    const outOfDateDraft: GuessAndRunDraft = {
      settings: { limit: '31', at_limit: 'return' },
      guess: null,
    };
    const outOfDateSummary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: outOfDateDraft,
      completed: player.completed,
    });
    assertNoFrozenInternalIds(outOfDateSummary);
    const oodJson = JSON.stringify(outOfDateSummary);
    expect(oodJson).toContain('31');
    expect(oodJson).not.toBe(wrongJson);
    expect(oodJson).toMatch(/out.?of.?date|run again|stale|changed|not yet run|invalid/i);

    // 5. After Run 2 (partial) -> Run 3 (goal reached with note and changed row)
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'return' }, guess: null });
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'report' }, guess: null });

    const viaEngine = summarizeLabForTutor('what_if_lab', {
      lab: {
        form: 'guess_and_run',
        actionCount: 3,
        lastSubmissionId: 'sub_3',
        screen: player.screen,
      },
      labDraft: player.draft,
      completed: player.completed,
    });
    assertNoFrozenInternalIds(viaEngine);
    expect(viaEngine.completed).toBe(true);
    const goalJson = JSON.stringify(viaEngine);
    expect(goalJson).toContain('Both went right.');
    expect(goalJson).toContain(
      'The watering ended by itself, and the stuck job was stopped and reported.'
    );
    expect(goalJson).toContain('A few repeated rounds would cut the watering off.');
    expect(goalJson).toContain('Report what');
    expect(goalJson).toContain('A valve that never opens');
    expect(goalJson).toMatch(/changed/i);
  });

  it('never leaks any control, option, tick, guess, or row ID for joined ticks controls', () => {
    const lab = buildJoinedSevenRowLab();
    const asset = makeAsset('asset_test_tutor_ticks', 'Error labels', lab);
    const player = openPlayer(asset);

    player.act(
      { type: 'run' },
      {
        settings: {
          cause_1_cat: 'opt_transient_1',
          cause_1_retry: { retry_1: true },
          cause_2_cat: 'opt_business_2',
          cause_2_retry: { retry_2: false },
        },
        guess: 'guess_some_7',
      }
    );

    const summary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: { ...player.draft, guess: 'guess_all_7' },
      completed: player.completed,
    });
    const json = JSON.stringify(summary);

    const allInternalIds = [
      'cause_1_cat',
      'cause_1_retry',
      'retry_1',
      'cause_2_cat',
      'cause_2_retry',
      'retry_2',
      'opt_transient_1',
      'opt_validation_1',
      'opt_permission_1',
      'opt_business_1',
      'opt_permission_2',
      'opt_business_2',
      'guess_all_7',
      'guess_some_7',
      'guess_none_7',
      'case_row_1',
      'case_row_2',
      'case_row_3',
      'case_row_4',
      'case_row_5',
      'case_row_6',
      'case_row_7',
    ];
    for (const id of allInternalIds) {
      expect(json, `internal id "${id}" leaked into tutorSummary`).not.toContain(id);
    }

    expect(json).toContain('A colleague is saving the same list right now');
    expect(json).toContain('Transient fault');
    expect(json).toContain('Trying again can help');
    expect(json).toContain('No right to lend out the grand piano');
    expect(json).toContain('Policy block');
    expect(json).toContain('Only some go right');
    expect(json).toContain('All seven go right');
  });

  it('stays within the 3,200-character JSON budget even for a worst-case 7-row, 4-control lab', () => {
    const lab = buildMaxSizeLab();
    const asset = makeAsset('asset_test_max_size', 'Max size stress lab', lab);
    const player = openPlayer(asset);

    // Run 1 (wrong), then Run 2 (goal with all 7 rows changed + long guess + long note).
    player.act(
      { type: 'run' },
      {
        settings: {
          ctl_num: '2',
          ctl_opt_1: 'opt1_a',
          ctl_opt_2: 'opt2_a',
          ctl_opt_3: 'opt3_a',
        },
        guess: 'guess_c',
      }
    );
    player.act(
      { type: 'run' },
      {
        settings: {
          ctl_num: '15',
          ctl_opt_1: 'opt1_b',
          ctl_opt_2: 'opt2_b',
          ctl_opt_3: 'opt3_b',
        },
        guess: 'guess_a',
      }
    );

    const summary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    expect(JSON.stringify({ ...summary, completed: player.completed }).length).toBeLessThanOrEqual(
      3200
    );

    // Also verify out-of-date draft with a pending guess stays <= 3,200 characters.
    const oodSummary = summarizeLabForTutor('what_if_lab', {
      lab: {
        form: 'guess_and_run',
        actionCount: 2,
        lastSubmissionId: 'sub_2',
        screen: player.screen,
      },
      labDraft: {
        settings: {
          ctl_num: '99',
          ctl_opt_1: 'opt1_a',
          ctl_opt_2: 'opt2_a',
          ctl_opt_3: 'opt3_a',
        },
        guess: 'guess_b',
      },
      completed: player.completed,
    });
    expect(JSON.stringify(oodSummary).length).toBeLessThanOrEqual(3200);
  });
});

// ============================================================================
// 7. dryRun & runWidgetAssetQaDryRun
// ============================================================================

describe('guess_and_run (#162) — dryRun and runWidgetAssetQaDryRun', () => {
  it('passes runWidgetAssetQaDryRun on the frozen sample covering all 6 combinations, range upper bounds, and reset', () => {
    const qa = runWidgetAssetQaDryRun(FROZEN_ASSET, 'd1');

    expect(qa.ok).toBe(true);
    expect(qa.assetId).toBe('asset_ll_frozen_lab_guess');
    expect(qa.widgetKind).toBe('what_if_lab');
    expect(qa.errors).toEqual([]);
    expect(qa.rpcExecuted.every((entry) => entry.startsWith('runWhatIfLab:'))).toBe(true);
    expect(qa.rpcExecuted.some((entry) => /reset/i.test(entry))).toBe(true);

    // Spy on guessAndRunForm.dryRun directly to confirm behavioral coverage without coupling to label format.
    const seenCombos = new Set<string>();
    const seenNumbers = new Set<number>();
    let resetCount = 0;

    const dry = guessAndRunForm.dryRun(FROZEN_LAB, () => {
      const inner = openPlayer();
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
          if (action.type === 'reset') {
            resetCount += 1;
          } else if (action.type === 'run' && draft?.settings) {
            const limitNum = Number(String(draft.settings.limit ?? '').trim());
            const atLimit = String(draft.settings.at_limit ?? '');
            const range =
              limitNum <= 6 ? 'too_low' : limitNum <= 9 ? 'just_enough' : 'plenty';
            seenCombos.add(`${range}:${atLimit}`);
            seenNumbers.add(limitNum);
          }
          inner.act(action, draft);
        },
      };
    });

    expect(dry.problems).toEqual([]);
    expect(qa.rpcExecuted).toHaveLength(dry.played.length);
    expect(seenCombos).toEqual(
      new Set([
        'too_low:return',
        'too_low:report',
        'just_enough:return',
        'just_enough:report',
        'plenty:return',
        'plenty:report',
      ])
    );
    // Range upper bounds (6, 9, 30) are all exercised in addition to range lower bounds.
    expect(seenNumbers.has(6)).toBe(true);
    expect(seenNumbers.has(9)).toBe(true);
    expect(seenNumbers.has(30)).toBe(true);
    expect(resetCount).toBeGreaterThanOrEqual(1);
  });

  it('reports problems when the table and player outcomes disagree', () => {
    const mismatchedLab: GuessAndRunLab = {
      ...FROZEN_LAB,
      results: FROZEN_LAB.results.map((result, idx) =>
        idx === 0 ? { ...result, line: 'Mismatched line.' } : result
      ),
    };

    const dry = guessAndRunForm.dryRun(mismatchedLab, () => openPlayer());
    expect(dry.problems.length).toBeGreaterThan(0);
  });
});

// ============================================================================
// 8. SSR render check of GuessAndRunView (renderToStaticMarkup)
// ============================================================================

describe('guess_and_run (#162) — SSR rendering of GuessAndRunView', () => {
  function extractTag(markup: string, testId: string): string {
    const match = markup.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`));
    expect(match, `expected element with data-testid="${testId}"`).not.toBeNull();
    return match![0];
  }

  function extractRowSlice(markup: string, rowId: string): string {
    const start = markup.indexOf(`data-testid="lab-row-${rowId}"`);
    expect(start, `expected lab-row-${rowId}`).toBeGreaterThan(-1);
    const end = markup.indexOf('</li>', start);
    return markup.slice(start, end);
  }

  it('renders opening state, wrong run, changed rows, goal reached, and out-of-date invalid entry', () => {
    const player = openPlayer();

    // 1. Initial state (also verified through WhatIfLabView dispatcher)
    const initialHtml = renderGuessAndRun({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
      viaWrapper: true,
    });
    expect(initialHtml).toContain('data-testid="what-if-lab-widget"');
    expect(extractTag(initialHtml, 'lab-goal')).not.toContain('data-reached=');
    // Controls and guess both appear inside ControlsPanel.
    const panelStart = initialHtml.indexOf('class="panel divide-y divide-line text-ui"');
    const actBtnIndex = initialHtml.indexOf('data-testid="lab-act-button"');
    expect(panelStart).toBeGreaterThan(-1);
    const controlsSection = initialHtml.slice(panelStart, actBtnIndex);
    expect(controlsSection).toContain('data-testid="lab-control-limit"');
    expect(controlsSection).toContain('data-testid="lab-control-at_limit"');
    expect(controlsSection).toContain('What do you think will happen?');
    expect(controlsSection).toContain('data-testid="lab-option-both"');
    expect(controlsSection).toContain('data-testid="lab-option-one"');
    expect(controlsSection).toContain('data-testid="lab-option-none"');

    // Run button disabled before Run 1 with no guess.
    expect(extractTag(initialHtml, 'lab-act-button')).toContain('disabled=""');
    expect(initialHtml).toContain('data-testid="lab-rows"');
    expect(initialHtml).toContain('data-testid="lab-row-watering"');
    expect(initialHtml).toContain('data-testid="lab-row-stuck"');
    expect(initialHtml).not.toContain('data-right=');
    expect(initialHtml).not.toContain('data-testid="lab-result"');
    expect(initialHtml).not.toContain('data-testid="lab-ask-button"');
    expect(initialHtml).not.toMatch(/What-if Lab|Request Lab/i);

    // 2. After Run 1 (wrong, with guess 'both')
    player.act({ type: 'run' }, { settings: { limit: '2', at_limit: 'return' }, guess: 'both' });
    const run1Html = renderGuessAndRun({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    expect(extractTag(run1Html, 'lab-goal')).not.toContain('data-reached=');
    expect(extractTag(run1Html, 'lab-result')).toContain('data-tone="wrong"');
    expect(run1Html).toContain('You expected: Both go right. Neither went right.');
    expect(run1Html).toContain('The limit cut the watering off, and nobody heard about it.');
    expect(extractTag(run1Html, 'lab-row-watering')).toContain('data-right="false"');
    expect(extractTag(run1Html, 'lab-row-stuck')).toContain('data-right="false"');
    expect(run1Html).not.toContain('Changed');
    expect(run1Html).toContain('data-testid="lab-ask-button"');
    // Run button is enabled after Run 1 even though draft.guess is null.
    expect(extractTag(run1Html, 'lab-act-button')).not.toContain('disabled=');

    // 3. After Run 2 (changed rows, without guess)
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'return' }, guess: null });
    const run2Html = renderGuessAndRun({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    expect(extractTag(run2Html, 'lab-result')).toContain('data-tone="wrong"');
    expect(run2Html).toContain('Only one went right.');
    expect(run2Html).not.toContain('You expected:');
    expect(extractRowSlice(run2Html, 'watering')).toContain('Changed');
    expect(extractRowSlice(run2Html, 'stuck')).toContain('Changed');

    // 4. Goal reached (Run 3: limit=8, at_limit=report)
    player.act({ type: 'run' }, { settings: { limit: '8', at_limit: 'report' }, guess: null });
    const goalHtml = renderGuessAndRun({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
    });
    expect(extractTag(goalHtml, 'lab-goal')).toContain('data-reached="true"');
    expect(extractTag(goalHtml, 'lab-result')).toContain('data-tone="right"');
    expect(goalHtml).toContain('Both went right.');
    expect(goalHtml).toContain(
      'The watering ended by itself, and the stuck job was stopped and reported.'
    );
    expect(goalHtml).toContain('A few repeated rounds would cut the watering off.');
    expect(extractRowSlice(goalHtml, 'watering')).not.toContain('Changed');
    expect(extractRowSlice(goalHtml, 'stuck')).toContain('Changed');

    // 5. Out of date with invalid number ("31")
    const outOfDateHtml = renderGuessAndRun({
      screen: player.screen,
      draft: { settings: { limit: '31', at_limit: 'report' }, guess: null },
      completed: player.completed,
    });
    expect(extractTag(outOfDateHtml, 'lab-goal')).not.toContain('data-reached=');
    expect(extractTag(outOfDateHtml, 'lab-result')).toContain('data-tone="neutral"');
    expect(outOfDateHtml).toContain('Run again');
    expect(outOfDateHtml).not.toContain('The watering ended by itself');
    expect(outOfDateHtml).not.toContain('A few repeated rounds');
    expect(outOfDateHtml).toContain('Enter a whole number from 1 to 30.');
    expect(extractTag(outOfDateHtml, 'lab-act-button')).toContain('disabled=""');
    // Previous run's rows stay rendered underneath "Run again".
    expect(extractRowSlice(outOfDateHtml, 'watering')).toContain('Finished after 7 rounds.');
    expect(extractRowSlice(outOfDateHtml, 'stuck')).toContain(
      'Ran 8 rounds, then said that the valve is stuck.'
    );
  });

  it('renders joined unlabeled tick controls and compact 7-row ResultRows cleanly for #163 shapes', () => {
    const lab = buildJoinedSevenRowLab();
    const asset = makeAsset('asset_test_ssr_163', 'Error labels and retries', lab);
    const player = openPlayer(asset);

    player.act(
      { type: 'run' },
      {
        settings: {
          cause_1_cat: 'opt_transient_1',
          cause_1_retry: { retry_1: true },
          cause_2_cat: 'opt_permission_2',
          cause_2_retry: { retry_2: false },
        },
        guess: 'guess_all_7',
      }
    );

    const html = renderGuessAndRun({
      screen: player.screen,
      draft: player.draft,
      completed: player.completed,
      title: asset.title,
    });
    expect(extractTag(html, 'lab-goal')).toContain('data-reached="true"');
    expect(extractTag(html, 'lab-result')).toContain('data-tone="right"');
    expect(html).toContain('data-testid="lab-control-cause_1_cat"');
    expect(html).toContain('data-testid="lab-control-cause_1_retry"');
    expect(html).toContain('data-testid="lab-tick-retry_1"');
    expect(html).toContain('data-testid="lab-tick-retry_2"');
    // 7 detail-less rows render in compact one-line mode (py-2 instead of py-3).
    expect(html).toContain('data-testid="lab-row-case_row_7"');
    expect(html).toContain('py-2');
    expect(html).not.toMatch(/What-if Lab|Request Lab/i);
  });
});

// ============================================================================
// 9. Real Step 2 asset — asset_d1_t1_l1_stop_rule_lab (all 12 combinations)
//    Expectations hand-derived from ticket-162.md (never copied from YAML).
// ============================================================================

describe('guess_and_run (#162) — Step 2 real asset (asset_d1_t1_l1_stop_rule_lab)', () => {
  function loadStopRuleAsset(): LabAsset {
    return readLabAsset('asset_d1_t1_l1_stop_rule_lab');
  }

  const STEP2_ALL_INTERNAL_IDS = [
    'rule',
    'cut_off',
    'done',
    'has_text',
    'no_tool',
    'stop_reason',
    'show_final',
    'run_partial',
    'retry_higher',
    'all_4',
    'two_or_three',
    'zero_or_one',
    'finished',
    'tool_with_text',
    'cutoff_text',
    'cutoff_tool',
    'asset_d1_t1_l1_stop_rule_lab',
  ] as const;

  const STEP2_NON_PROSE_INTERNAL_IDS = [
    'cut_off',
    'has_text',
    'no_tool',
    'show_final',
    'run_partial',
    'retry_higher',
    'all_4',
    'two_or_three',
    'zero_or_one',
    'tool_with_text',
    'cutoff_text',
    'cutoff_tool',
    'asset_d1_t1_l1_stop_rule_lab',
  ] as const;

  const STEP2_IGNORES_CUTOFF_NOTE =
    "This rule never checks why the reply stopped, so 'When a reply is cut off' has no effect here.";

  function assertNoStep2InternalIds(summary: Record<string, unknown>, beforeFirstRun = false) {
    const keysAndValues = collectKeysAndExactStrings(summary);
    for (const id of STEP2_ALL_INTERNAL_IDS) {
      expect(keysAndValues.has(id), `leaked Step 2 internal id "${id}" as key or value`).toBe(
        false
      );
    }
    const json = JSON.stringify(summary);
    for (const id of STEP2_NON_PROSE_INTERNAL_IDS) {
      expect(json, `leaked Step 2 internal id "${id}" in tutorSummary JSON`).not.toContain(id);
    }
    if (beforeFirstRun) {
      expect(json).not.toContain(STEP2_IGNORES_CUTOFF_NOTE);
      expect(json).not.toContain('Run nothing from a cut-off reply');
      expect(json).not.toContain('It handled 4 of 4.');
    }
  }

  it('opens with expected controls, guesses, rows, starting state, guess gate, and zero leaked secrets', () => {
    const asset = loadStopRuleAsset();
    const lab = asset.lab as GuessAndRunLab;
    const opened = guessAndRunForm.open(lab);
    const player = openPlayer(asset);

    expect(player.screen.goal).toBe('Handle all four example replies the right way.');
    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({
      settings: { rule: 'done', cut_off: 'show_final' },
      guess: null,
    });

    expect(player.screen.controls).toHaveLength(2);
    expect(player.screen.controls[0]).toEqual({
      type: 'options',
      id: 'rule',
      label: 'The rule that ends the loop',
      start: 'done',
      options: [
        { id: 'done', label: 'Stop when text says `DONE`' },
        { id: 'has_text', label: 'Stop when `content` has text' },
        { id: 'no_tool', label: 'Stop when no `tool_use` appears' },
        { id: 'stop_reason', label: 'Stop based on `stop_reason`' },
      ],
    });
    expect(player.screen.controls[1]).toEqual({
      type: 'options',
      id: 'cut_off',
      label: 'When a reply is cut off',
      start: 'show_final',
      options: [
        { id: 'show_final', label: 'Show the `max_tokens` reply as final' },
        { id: 'run_partial', label: 'Run any `tool_use` block that arrived' },
        { id: 'retry_higher', label: 'Resend with a higher `max_tokens` cap' },
      ],
    });

    expect(player.screen.guess).toEqual({
      label: 'What do you think will happen?',
      options: [
        { id: 'all_4', label: 'All 4' },
        { id: 'two_or_three', label: '2 or 3' },
        { id: 'zero_or_one', label: '0 or 1' },
      ],
    });

    expect(player.screen.rows).toHaveLength(4);
    expect(player.screen.rows.map((r) => r.id)).toEqual([
      'finished',
      'tool_with_text',
      'cutoff_text',
      'cutoff_tool',
    ]);
    for (const row of player.screen.rows) {
      expect(row.title).toMatch(/^Example reply \d+:/);
      expect(row.title).not.toContain('DONE');
      expect(row.detail ?? '').not.toContain('DONE');
      expect('outcomes' in row).toBe(false);
    }
    // Non-streaming Messages API tool_use.input is always a valid JSON object, never raw unclosed JSON.
    const cutoffToolRow = player.screen.rows.find((r) => r.id === 'cutoff_tool')!;
    expect(cutoffToolRow.title).not.toContain('"re...');
    expect(cutoffToolRow.detail ?? '').not.toContain('"re...');

    // Public payload from both open() and createLabPlayer leaks zero internal results/outcomes/ranges.
    for (const serialized of [JSON.stringify(opened.screen), JSON.stringify(player.screen)]) {
      expect(serialized).not.toContain('"outcomes"');
      expect(serialized).not.toContain('"results"');
      expect(serialized).not.toContain('"ranges"');
      expect(serialized).not.toContain(STEP2_IGNORES_CUTOFF_NOTE);
      expect(serialized).not.toContain('Run nothing from a cut-off reply');
      expect(serialized).not.toContain('It handled 4 of 4.');
      expect(serialized).not.toMatch(/What-if Lab|Request Lab/i);
    }

    // First run requires a guess.
    const missingGuessErr = expectRpcError(() =>
      player.act(
        { type: 'run' },
        { settings: { rule: 'done', cut_off: 'show_final' }, guess: null }
      )
    );
    expect(missingGuessErr.statusCode).toBe(400);
  });

  // Hand-derived truth table for ALL 12 (rule × cut_off) combinations per ticket-162.md:
  // No example reply contains DONE.
  // - done:        [false, true,  false, false] -> 1 of 4, cut_off ignored
  // - has_text:    [true,  false, false, false] -> 1 of 4, cut_off ignored
  // - no_tool:     [true,  true,  false, false] -> 2 of 4, cut_off ignored
  // - stop_reason: [true,  true,  false, false] -> 2 of 4 unless retry_higher -> [true, true, true, true] (4 of 4, solved)
  const STEP2_TWELVE_COMBINATIONS: Array<{
    rule: 'done' | 'has_text' | 'no_tool' | 'stop_reason';
    cut_off: 'show_final' | 'run_partial' | 'retry_higher';
    rows: {
      finished: boolean;
      tool_with_text: boolean;
      cutoff_text: boolean;
      cutoff_tool: boolean;
    };
    solved: boolean;
    line: string;
    ignoresCutOff: boolean;
  }> = [
    {
      rule: 'done',
      cut_off: 'show_final',
      rows: { finished: false, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 1 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'done',
      cut_off: 'run_partial',
      rows: { finished: false, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 1 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'done',
      cut_off: 'retry_higher',
      rows: { finished: false, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 1 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'has_text',
      cut_off: 'show_final',
      rows: { finished: true, tool_with_text: false, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 1 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'has_text',
      cut_off: 'run_partial',
      rows: { finished: true, tool_with_text: false, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 1 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'has_text',
      cut_off: 'retry_higher',
      rows: { finished: true, tool_with_text: false, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 1 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'no_tool',
      cut_off: 'show_final',
      rows: { finished: true, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 2 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'no_tool',
      cut_off: 'run_partial',
      rows: { finished: true, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 2 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'no_tool',
      cut_off: 'retry_higher',
      rows: { finished: true, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 2 of 4.',
      ignoresCutOff: true,
    },
    {
      rule: 'stop_reason',
      cut_off: 'show_final',
      rows: { finished: true, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 2 of 4.',
      ignoresCutOff: false,
    },
    {
      rule: 'stop_reason',
      cut_off: 'run_partial',
      rows: { finished: true, tool_with_text: true, cutoff_text: false, cutoff_tool: false },
      solved: false,
      line: 'It handled 2 of 4.',
      ignoresCutOff: false,
    },
    {
      rule: 'stop_reason',
      cut_off: 'retry_higher',
      rows: { finished: true, tool_with_text: true, cutoff_text: true, cutoff_tool: true },
      solved: true,
      line: 'It handled 4 of 4.',
      ignoresCutOff: false,
    },
  ];

  it.each(STEP2_TWELVE_COMBINATIONS)(
    'evaluates rule=$rule × cut_off=$cut_off against the hand-derived Step 2 truth table',
    (expected) => {
      const player = openPlayer(loadStopRuleAsset());
      player.act(
        { type: 'run' },
        { settings: { rule: expected.rule, cut_off: expected.cut_off }, guess: 'all_4' }
      );

      expect(player.completed).toBe(expected.solved);
      expect(player.draft.guess).toBeNull();

      const run = player.screen.run!;
      expect(run.goalReached).toBe(expected.solved);
      expect(run.line).toBe(expected.line);
      expect(run.why.trim().length).toBeGreaterThan(0);

      for (const rowId of ['finished', 'tool_with_text', 'cutoff_text', 'cutoff_tool'] as const) {
        expect(run.rows[rowId].right, `${expected.rule}+${expected.cut_off} row ${rowId}`).toBe(
          expected.rows[rowId]
        );
        expect(run.rows[rowId].text.trim().length).toBeGreaterThan(0);
        expect(run.rows[rowId].changed).toBe(false);
      }

      if (expected.ignoresCutOff) {
        expect(run.note).toBe(STEP2_IGNORES_CUTOFF_NOTE);
      } else if (expected.solved) {
        expect(run.note).not.toBeNull();
        expect(run.note!).toContain('Run nothing from a cut-off reply');
        expect(run.note!).toMatch(/again|twice/i);
        expect(run.note!).toMatch(
          /cut-off text can also be continued \(asking Claude to finish where it left off\)/i
        );
        expect(run.note!).toMatch(/cut-off tool request can't/i);
      } else {
        expect(run.note).toBeNull();
        expect(run.why).not.toContain(STEP2_IGNORES_CUTOFF_NOTE);
        if (expected.cut_off === 'run_partial') {
          // Wrong-run explanation must describe what these settings did, never hint at resending.
          expect(run.why.toLowerCase()).not.toContain('before a resend');
          expect(run.why.toLowerCase()).not.toContain('resend');
        }
      }

      if (!expected.solved) {
        expect(run.why).not.toContain('Stop based on `stop_reason`');
        expect(run.why).not.toContain('Resend with a higher');
      }
    }
  );

  it('keeps outcomes identical across all cut_off choices for rules that ignore stop_reason', () => {
    const asset = loadStopRuleAsset();
    for (const rule of ['done', 'has_text', 'no_tool'] as const) {
      const player = openPlayer(asset);
      player.act({ type: 'run' }, { settings: { rule, cut_off: 'show_final' }, guess: 'zero_or_one' });
      const first = player.screen.run!;

      for (const cutOff of ['run_partial', 'retry_higher'] as const) {
        player.act({ type: 'run' }, { settings: { rule, cut_off: cutOff }, guess: null });
        const next = player.screen.run!;
        expect(next.line).toBe(first.line);
        expect(next.why).toBe(first.why);
        expect(next.note).toBe(first.note);
        for (const rowId of ['finished', 'tool_with_text', 'cutoff_text', 'cutoff_tool'] as const) {
          expect(next.rows[rowId].right).toBe(first.rows[rowId].right);
          expect(next.rows[rowId].text).toBe(first.rows[rowId].text);
          expect(next.rows[rowId].changed).toBe(false);
        }
      }
    }
  });

  it('compares matching and mismatching guesses while keeping goalReached independent of the guess', () => {
    const asset = loadStopRuleAsset();

    // Matching guess ('0 or 1') on 1-of-4 wrong settings: banner shows expected, still unsolved.
    const p1 = openPlayer(asset);
    p1.act({ type: 'run' }, { settings: { rule: 'done', cut_off: 'show_final' }, guess: 'zero_or_one' });
    expect(p1.screen.run!.guessed).toBe('0 or 1');
    expect(formatResultLine(p1.screen.run!)).toBe('You expected: 0 or 1. It handled 1 of 4.');
    expect(p1.screen.run!.goalReached).toBe(false);
    expect(p1.completed).toBe(false);

    // Matching guess ('2 or 3') on 2-of-4 settings: still unsolved.
    const p2 = openPlayer(asset);
    p2.act({ type: 'run' }, { settings: { rule: 'no_tool', cut_off: 'show_final' }, guess: 'two_or_three' });
    expect(p2.screen.run!.guessed).toBe('2 or 3');
    expect(formatResultLine(p2.screen.run!)).toBe('You expected: 2 or 3. It handled 2 of 4.');
    expect(p2.screen.run!.goalReached).toBe(false);

    // Wrong guess ('0 or 1') on goal settings: still solved!
    const p3 = openPlayer(asset);
    p3.act(
      { type: 'run' },
      { settings: { rule: 'stop_reason', cut_off: 'retry_higher' }, guess: 'zero_or_one' }
    );
    expect(p3.screen.run!.guessed).toBe('0 or 1');
    expect(formatResultLine(p3.screen.run!)).toBe('You expected: 0 or 1. It handled 4 of 4.');
    expect(p3.screen.run!.goalReached).toBe(true);
    expect(p3.completed).toBe(true);

    // Matching guess ('All 4') on goal settings: solved!
    const p4 = openPlayer(asset);
    p4.act(
      { type: 'run' },
      { settings: { rule: 'stop_reason', cut_off: 'retry_higher' }, guess: 'all_4' }
    );
    expect(formatResultLine(p4.screen.run!)).toBe('You expected: All 4. It handled 4 of 4.');
    expect(p4.screen.run!.goalReached).toBe(true);
  });

  it('tracks multi-run sequence, out-of-date flag, per-row changed diff, continuation, and Reset', () => {
    const player = openPlayer(loadStopRuleAsset());

    // Run 1: has_text + show_final -> [T, F, F, F], all changed=false.
    player.act(
      { type: 'run' },
      { settings: { rule: 'has_text', cut_off: 'show_final' }, guess: 'two_or_three' }
    );
    const run1 = player.screen.run!;
    expect(run1.number).toBe(1);
    expect(run1.goalReached).toBe(false);
    expect(formatResultLine(run1)).toBe('You expected: 2 or 3. It handled 1 of 4.');
    expect(isRunOutOfDate(player.screen, player.draft)).toBe(false);
    for (const rowId of ['finished', 'tool_with_text', 'cutoff_text', 'cutoff_tool'] as const) {
      expect(run1.rows[rowId].changed).toBe(false);
    }

    // Changing rule marks the previous run out of date; reverting or changing only guess does not.
    expect(
      isRunOutOfDate(player.screen, {
        settings: { rule: 'stop_reason', cut_off: 'show_final' },
        guess: null,
      })
    ).toBe(true);
    expect(
      isRunOutOfDate(player.screen, {
        settings: { rule: 'has_text', cut_off: 'show_final' },
        guess: 'all_4',
      })
    ).toBe(false);

    // Run 2 (no guess): stop_reason + show_final -> [T, T, F, F].
    player.act(
      { type: 'run' },
      { settings: { rule: 'stop_reason', cut_off: 'show_final' }, guess: null }
    );
    const run2 = player.screen.run!;
    expect(run2.number).toBe(2);
    expect(run2.guessed).toBeNull();
    expect(formatResultLine(run2)).toBe('It handled 2 of 4.');
    expect(run2.rows.tool_with_text.right).toBe(true);
    expect(run2.rows.tool_with_text.changed).toBe(true);
    expect(run2.goalReached).toBe(false);
    expect(player.completed).toBe(false);

    // Changing cut_off marks Run 2 out of date.
    expect(
      isRunOutOfDate(player.screen, {
        settings: { rule: 'stop_reason', cut_off: 'retry_higher' },
        guess: null,
      })
    ).toBe(true);

    // Run 3: stop_reason + retry_higher -> reaches goal; ONLY the two cut-off rows flipped!
    player.act(
      { type: 'run' },
      { settings: { rule: 'stop_reason', cut_off: 'retry_higher' }, guess: null }
    );
    const run3 = player.screen.run!;
    expect(run3.number).toBe(3);
    expect(run3.goalReached).toBe(true);
    expect(player.completed).toBe(true);
    expect(run3.rows.finished.changed).toBe(false);
    expect(run3.rows.tool_with_text.changed).toBe(false);
    expect(run3.rows.cutoff_text).toMatchObject({ right: true, changed: true });
    expect(run3.rows.cutoff_tool).toMatchObject({ right: true, changed: true });
    expect(isRunOutOfDate(player.screen, player.draft)).toBe(false);

    // Learner can keep trying after reaching the goal.
    player.act(
      { type: 'run' },
      { settings: { rule: 'stop_reason', cut_off: 'run_partial' }, guess: null }
    );
    expect(player.screen.run!.goalReached).toBe(false);
    expect(player.completed).toBe(false);
    expect(player.screen.run!.rows.finished.changed).toBe(false);
    expect(player.screen.run!.rows.tool_with_text.changed).toBe(false);
    expect(player.screen.run!.rows.cutoff_text.changed).toBe(true);
    expect(player.screen.run!.rows.cutoff_tool.changed).toBe(true);

    // Reset clears runs, guess, solved state, and settings back to start.
    player.act({ type: 'reset' });
    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({
      settings: { rule: 'done', cut_off: 'show_final' },
      guess: null,
    });
    expect(
      expectRpcError(() =>
        player.act(
          { type: 'run' },
          { settings: { rule: 'stop_reason', cut_off: 'retry_higher' }, guess: null }
        )
      ).statusCode
    ).toBe(400);
  });

  it('produces plain-label tutorSummary under 3,200 chars with zero internal IDs on start, mid-run, and solved states', () => {
    const player = openPlayer(loadStopRuleAsset());

    // Start state
    const startSummary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    assertNoStep2InternalIds(startSummary, true);
    const startJson = JSON.stringify({ ...startSummary, completed: false });
    expect(startJson.length).toBeLessThanOrEqual(3200);
    expect(startJson).toContain('The rule that ends the loop');
    expect(startJson).toContain('Stop when text says `DONE`');
    expect(startJson).toContain('When a reply is cut off');
    expect(startJson).toContain('Show the `max_tokens` reply as final');
    expect(startJson).toContain('Example reply 1: finished');

    // Mid-run state (wrong settings) + out-of-date draft
    player.act(
      { type: 'run' },
      { settings: { rule: 'has_text', cut_off: 'show_final' }, guess: 'two_or_three' }
    );
    const midSummary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: { settings: { rule: 'stop_reason', cut_off: 'show_final' }, guess: 'all_4' },
      completed: false,
    });
    assertNoStep2InternalIds(midSummary);
    const midJson = JSON.stringify({ ...midSummary, completed: false });
    expect(midJson.length).toBeLessThanOrEqual(3200);
    expect(midJson).toContain('Stop when `content` has text');
    expect(midJson).toContain('It handled 1 of 4.');
    expect(midJson).toContain('2 or 3');
    expect(midJson).toContain('All 4');

    // Solved state via summarizeLabForTutor
    player.act(
      { type: 'run' },
      { settings: { rule: 'stop_reason', cut_off: 'retry_higher' }, guess: null }
    );
    const solvedSummary = summarizeLabForTutor('what_if_lab', {
      lab: {
        form: 'guess_and_run',
        actionCount: 2,
        lastSubmissionId: 'sub_step2_solved',
        screen: player.screen,
      },
      labDraft: player.draft,
      completed: player.completed,
    });
    assertNoStep2InternalIds(solvedSummary);
    const solvedJson = JSON.stringify(solvedSummary);
    expect(solvedJson.length).toBeLessThanOrEqual(3200);
    expect(solvedSummary.completed).toBe(true);
    expect(solvedJson).toContain('It handled 4 of 4.');
    expect(solvedJson).toContain('Run nothing from a cut-off reply');
  });

  it('passes runWidgetAssetQaDryRun and guessAndRunForm.dryRun with zero errors', () => {
    const asset = loadStopRuleAsset();
    const qa = runWidgetAssetQaDryRun(asset, 'd1');
    expect(qa.ok, JSON.stringify(qa.errors)).toBe(true);
    expect(qa.assetId).toBe('asset_d1_t1_l1_stop_rule_lab');
    expect(qa.widgetKind).toBe('what_if_lab');
    expect(qa.errors).toEqual([]);

    const dry = guessAndRunForm.dryRun(asset.lab as GuessAndRunLab, () => openPlayer(asset));
    expect(dry.problems).toEqual([]);
    expect(dry.played).toHaveLength(13); // 12 combinations + reset
  });
});

// ============================================================================
// 10. Real Step 4 asset — asset_d1_t1_l1_round_limit_lab (all 100 runs + invalid)
//     Expectations hand-derived from ticket-162.md (never copied from YAML).
// ============================================================================

describe('guess_and_run (#162) — Step 4 real asset (asset_d1_t1_l1_round_limit_lab)', () => {
  function loadRoundLimitAsset(): LabAsset {
    return readLabAsset('asset_d1_t1_l1_round_limit_lab');
  }

  const STEP4_ALL_INTERNAL_IDS = [
    'limit',
    'at_limit',
    'report',
    'return',
    'both',
    'one',
    'none',
    'stock_check',
    'stuck_job',
    'r1',
    'r2_6',
    'r7',
    'r8',
    'r9_14',
    'r15_50',
    'asset_d1_t1_l1_round_limit_lab',
  ] as const;

  const STEP4_NON_PROSE_INTERNAL_IDS = [
    'at_limit',
    'stock_check',
    'stuck_job',
    'r1',
    'r2_6',
    'r7',
    'r8',
    'r9_14',
    'r15_50',
    'asset_d1_t1_l1_round_limit_lab',
  ] as const;

  function assertNoStep4InternalIds(summary: Record<string, unknown>, beforeFirstRun = false) {
    const keysAndValues = collectKeysAndExactStrings(summary);
    for (const id of STEP4_ALL_INTERNAL_IDS) {
      expect(keysAndValues.has(id), `leaked Step 4 internal id "${id}" as key or value`).toBe(
        false
      );
    }
    const json = JSON.stringify(summary);
    for (const id of STEP4_NON_PROSE_INTERNAL_IDS) {
      expect(json, `leaked Step 4 internal id "${id}" in tutorSummary JSON`).not.toContain(id);
    }
    if (beforeFirstRun) {
      expect(json).not.toContain('A few repeated lookups would cut this job off.');
      expect(json).not.toContain('keep the limit close to what normal work needs');
      expect(json).not.toContain('Both went right.');
      expect(json).not.toContain('9');
    }
  }

  it('opens with expected controls, stripped ranges (never leaking 9), guesses, rows, and starting state', () => {
    const asset = loadRoundLimitAsset();
    const lab = asset.lab as GuessAndRunLab;
    const opened = guessAndRunForm.open(lab);
    const player = openPlayer(asset);

    expect(player.screen.goal).toBe(
      'Finish the stock check of eight warehouses and handle the stuck job safely.'
    );
    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({
      settings: { limit: '3', at_limit: 'return' },
      guess: null,
    });

    expect(player.screen.controls).toHaveLength(2);
    expect(player.screen.controls[0]).toEqual({
      type: 'number',
      id: 'limit',
      label: 'Limit on rounds',
      min: 1,
      max: 50,
      start: 3,
      error: 'Enter a whole number from 1 to 50.',
      ranges: [],
    });
    expect(player.screen.controls[1]).toEqual({
      type: 'options',
      id: 'at_limit',
      label: 'When the limit is reached',
      start: 'return',
      options: [
        { id: 'report', label: "Report what's missing" },
        { id: 'return', label: 'Return what it has' },
      ],
    });
    expect(player.screen.guess).toEqual({
      label: 'What do you think will happen?',
      options: [
        { id: 'both', label: 'Both go right' },
        { id: 'one', label: 'Only one' },
        { id: 'none', label: 'Neither' },
      ],
    });
    expect(player.screen.rows).toHaveLength(2);
    expect(player.screen.rows.map((r) => r.id)).toEqual(['stock_check', 'stuck_job']);
    for (const row of player.screen.rows) {
      expect('outcomes' in row).toBe(false);
    }

    // open() and initial screen must hide ranges and boundary 9 completely.
    expect(opened.screen.controls[0].type === 'number' && opened.screen.controls[0].ranges).toEqual(
      []
    );
    for (const serialized of [JSON.stringify(opened.screen), JSON.stringify(player.screen)]) {
      expect(serialized).not.toContain('9');
      expect(serialized).not.toContain('r9_14');
      expect(serialized).not.toContain('r15_50');
      expect(serialized).not.toContain('A few repeated lookups would cut this job off.');
      expect(serialized).not.toContain('keep the limit close to what normal work needs');
      expect(serialized).not.toContain('Both went right.');
      expect(serialized).not.toContain('"outcomes"');
      expect(serialized).not.toContain('"results"');
      expect(serialized).not.toMatch(/What-if Lab|Request Lab/i);
    }
  });

  it('matches the hand-derived truth table across ALL 100 (limit 1..50 × at_limit) combinations with clean substitution and grammar', () => {
    const asset = loadRoundLimitAsset();

    for (const atLimit of ['return', 'report'] as const) {
      const player = openPlayer(asset);

      for (let limit = 1; limit <= 50; limit += 1) {
        player.act(
          { type: 'run' },
          {
            settings: { limit: String(limit), at_limit: atLimit },
            guess: limit === 1 ? 'both' : null,
          }
        );

        const expectedStockRight = limit >= 9;
        const expectedStuckRight = atLimit === 'report';
        const expectedSolved = expectedStockRight && expectedStuckRight;
        const expectedLine = expectedSolved
          ? 'Both went right.'
          : expectedStockRight || expectedStuckRight
            ? 'Only one went right.'
            : 'Neither went right.';

        const run = player.screen.run!;
        const label = `limit=${limit}, at_limit=${atLimit}`;

        expect(run.rows.stock_check.right, `${label} stock_check.right`).toBe(expectedStockRight);
        expect(run.rows.stuck_job.right, `${label} stuck_job.right`).toBe(expectedStuckRight);
        expect(run.goalReached, `${label} goalReached`).toBe(expectedSolved);
        expect(player.completed, `${label} completed`).toBe(expectedSolved);
        expect(run.line, `${label} line`).toBe(expectedLine);

        // No raw placeholder left unexpanded and no ungrammatical singular/plural anywhere.
        const allTexts = [
          run.line,
          run.why,
          run.note ?? '',
          run.rows.stock_check.text,
          run.rows.stuck_job.text,
        ];
        for (const text of allTexts) {
          expect(placeholderIds(text), `${label} unresolved placeholder in "${text}"`).toEqual([]);
          expect(text, `${label} raw braces in "${text}"`).not.toMatch(/\{[^}]+\}/);
          expect(text, `${label} singular round error in "${text}"`).not.toMatch(/\b1 rounds\b/i);
          expect(text, `${label} singular warehouse error in "${text}"`).not.toMatch(
            /\b1 warehouses\b/i
          );
        }

        // Exact note rule:
        // - 9..14 + report adds tight-margin warning note
        // - 15..50 + report has null note (no contradicting "keep the limit close" warning)
        // - all unsolved runs have null note
        if (expectedSolved && limit <= 14) {
          expect(run.note, `${label} note`).toBe('A few repeated lookups would cut this job off.');
        } else {
          expect(run.note, `${label} note`).toBeNull();
        }
        expect(run.why, `${label} no contradicting high-limit advice`).not.toMatch(
          /keep the limit close|still burns/i
        );
        if (expectedSolved) {
          expect(run.why, `${label} surfaces off-by-one insight`).toContain(
            '8 lookups plus 1 round to write the report'
          );
          expect(run.why, `${label} reports stuck job stop count`).toContain(
            `stopped at ${limit} rounds`
          );
        }

        // Exact numeric wording and round-by-round trace checks per range.
        if (limit === 1) {
          expect(run.rows.stock_check.text, label).toContain('Round 1');
          expect(run.rows.stock_check.text, label).toContain('1 round');
          expect(run.rows.stock_check.text, label).toContain('7');
          expect(run.rows.stuck_job.text, label).toContain('1 round');
          expect(run.rows.stuck_job.text, label).toContain('round 1');
        } else if (limit <= 7) {
          expect(run.rows.stock_check.text, label).toContain(`Rounds 1–${limit}`);
          expect(run.rows.stock_check.text, label).toContain(`${limit} rounds`);
          expect(run.rows.stock_check.text, label).toContain(String(8 - limit));
          expect(run.rows.stuck_job.text, label).toContain(`${limit} rounds`);
          expect(run.rows.stuck_job.text, label).toContain(`rounds 1–${limit}`);
        } else if (limit === 8) {
          expect(run.rows.stock_check.text, label).toContain('Rounds 1–8');
          expect(run.rows.stock_check.text, label).toMatch(/8 lookups/i);
          expect(run.rows.stock_check.text, label).toMatch(/no round left for the report/i);
          expect(run.rows.stuck_job.text, label).toContain('8 rounds');
          expect(run.rows.stuck_job.text, label).toContain('rounds 1–8');
        } else {
          expect(run.rows.stock_check.text, label).toContain('9 rounds');
          expect(run.rows.stock_check.text, label).toContain('rounds 1–8');
          expect(run.rows.stock_check.text, label).toContain('round 9');
          expect(run.rows.stuck_job.text, label).toContain(`${limit} rounds`);
          expect(run.rows.stuck_job.text, label).toContain(`rounds 1–${limit}`);
        }

        // Fact-check P2: { stock_check: true, stuck_job: false } explicitly includes "ran for <limit> rounds".
        if (expectedStockRight && !expectedStuckRight) {
          expect(run.why, label).toContain(`ran for ${limit} rounds`);
        }
      }
    }
  });

  const STEP4_BOUNDARIES: Array<{
    limit: number;
    at_limit: 'return' | 'report';
    stockRight: boolean;
    stuckRight: boolean;
    solved: boolean;
    line: string;
    hasMarginNote: boolean;
  }> = [
    { limit: 1, at_limit: 'return', stockRight: false, stuckRight: false, solved: false, line: 'Neither went right.', hasMarginNote: false },
    { limit: 1, at_limit: 'report', stockRight: false, stuckRight: true, solved: false, line: 'Only one went right.', hasMarginNote: false },
    { limit: 8, at_limit: 'return', stockRight: false, stuckRight: false, solved: false, line: 'Neither went right.', hasMarginNote: false },
    { limit: 8, at_limit: 'report', stockRight: false, stuckRight: true, solved: false, line: 'Only one went right.', hasMarginNote: false },
    { limit: 9, at_limit: 'return', stockRight: true, stuckRight: false, solved: false, line: 'Only one went right.', hasMarginNote: false },
    { limit: 9, at_limit: 'report', stockRight: true, stuckRight: true, solved: true, line: 'Both went right.', hasMarginNote: true },
    { limit: 10, at_limit: 'return', stockRight: true, stuckRight: false, solved: false, line: 'Only one went right.', hasMarginNote: false },
    { limit: 10, at_limit: 'report', stockRight: true, stuckRight: true, solved: true, line: 'Both went right.', hasMarginNote: true },
    { limit: 14, at_limit: 'report', stockRight: true, stuckRight: true, solved: true, line: 'Both went right.', hasMarginNote: true },
    { limit: 15, at_limit: 'report', stockRight: true, stuckRight: true, solved: true, line: 'Both went right.', hasMarginNote: false },
    { limit: 25, at_limit: 'report', stockRight: true, stuckRight: true, solved: true, line: 'Both went right.', hasMarginNote: false },
    { limit: 26, at_limit: 'report', stockRight: true, stuckRight: true, solved: true, line: 'Both went right.', hasMarginNote: false },
    { limit: 50, at_limit: 'return', stockRight: true, stuckRight: false, solved: false, line: 'Only one went right.', hasMarginNote: false },
    { limit: 50, at_limit: 'report', stockRight: true, stuckRight: true, solved: true, line: 'Both went right.', hasMarginNote: false },
  ];

  it.each(STEP4_BOUNDARIES)(
    'verifies boundary limit=$limit × at_limit=$at_limit with fresh player and full interpolation',
    (boundary) => {
      const player = openPlayer(loadRoundLimitAsset());
      player.act(
        { type: 'run' },
        { settings: { limit: String(boundary.limit), at_limit: boundary.at_limit }, guess: 'one' }
      );
      const run = player.screen.run!;
      expect(formatResultLine(run)).toBe(`You expected: Only one. ${boundary.line}`);
      expect(run.rows.stock_check.right).toBe(boundary.stockRight);
      expect(run.rows.stuck_job.right).toBe(boundary.stuckRight);
      expect(run.goalReached).toBe(boundary.solved);
      expect(player.completed).toBe(boundary.solved);
      expect(run.note !== null).toBe(boundary.hasMarginNote);
      if (boundary.stockRight && !boundary.stuckRight) {
        expect(run.why).toContain(`ran for ${boundary.limit} rounds`);
      }
    }
  );

  it('rejects invalid limit entries and missing first-run guess cleanly while accepting padded valid numbers', () => {
    const asset = loadRoundLimitAsset();
    const lab = asset.lab as GuessAndRunLab;
    const player = openPlayer(asset);

    const missingGuessErr = expectRpcError(() =>
      player.act({ type: 'run' }, { settings: { limit: '3', at_limit: 'return' }, guess: null })
    );
    expect(missingGuessErr.statusCode).toBe(400);

    for (const bad of ['0', '51', '2.5', '-1', '', '   ', '9.0', 'ten', '1e1']) {
      expect(
        evaluateRun(lab, {
          settings: { limit: bad, at_limit: 'return' },
          guess: 'both',
          previous: null,
        }),
        `evaluateRun(${JSON.stringify(bad)})`
      ).toBeNull();
      expect(hasValidSettings(player.screen.controls, { limit: bad, at_limit: 'return' })).toBe(
        false
      );
      expect(
        canRunGuessAndRun(player.screen, {
          settings: { limit: bad, at_limit: 'return' },
          guess: 'both',
        })
      ).toBe(false);

      const err = expectRpcError(() =>
        player.act({ type: 'run' }, { settings: { limit: bad, at_limit: 'return' }, guess: 'both' })
      );
      expect(err.statusCode).toBe(400);
      expect(err.message).toBe('Enter a whole number from 1 to 50.');
    }

    // Whitespace-padded valid whole number is accepted and canonicalized.
    player.act({ type: 'run' }, { settings: { limit: ' 9 ', at_limit: 'report' }, guess: 'both' });
    expect(player.screen.run!.settings).toEqual({ limit: '9', at_limit: 'report' });
    expect(player.completed).toBe(true);
    expect(
      isRunOutOfDate(player.screen, { settings: { limit: ' 9 ', at_limit: 'report' }, guess: null })
    ).toBe(false);
    expect(
      isRunOutOfDate(player.screen, { settings: { limit: '51', at_limit: 'report' }, guess: null })
    ).toBe(true);
  });

  it('tracks multi-run changed rows and Reset cleanly on Step 4', () => {
    const player = openPlayer(loadRoundLimitAsset());

    // Run 1: starting settings 3 + return
    player.act({ type: 'run' }, { settings: { limit: '3', at_limit: 'return' }, guess: 'both' });
    expect(formatResultLine(player.screen.run!)).toBe(
      'You expected: Both go right. Neither went right.'
    );
    expect(player.screen.run!.rows.stock_check.changed).toBe(false);
    expect(player.screen.run!.rows.stuck_job.changed).toBe(false);

    // Run 2: 9 + return -> both rows changed (stock_check flipped, stuck_job count changed 3 -> 9)
    player.act({ type: 'run' }, { settings: { limit: '9', at_limit: 'return' }, guess: null });
    expect(formatResultLine(player.screen.run!)).toBe('Only one went right.');
    expect(player.screen.run!.rows.stock_check).toMatchObject({ right: true, changed: true });
    expect(player.screen.run!.rows.stuck_job).toMatchObject({ right: false, changed: true });

    // Run 3: 9 + report -> stock_check unchanged, stuck_job flipped to right -> solved with margin note
    player.act({ type: 'run' }, { settings: { limit: '9', at_limit: 'report' }, guess: null });
    expect(formatResultLine(player.screen.run!)).toBe('Both went right.');
    expect(player.screen.run!.rows.stock_check).toMatchObject({ right: true, changed: false });
    expect(player.screen.run!.rows.stuck_job).toMatchObject({ right: true, changed: true });
    expect(player.screen.run!.note).toBe('A few repeated lookups would cut this job off.');
    expect(player.completed).toBe(true);

    // Reset restores start settings (3 + return)
    player.act({ type: 'reset' });
    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft).toEqual({
      settings: { limit: '3', at_limit: 'return' },
      guess: null,
    });
  });

  it('produces plain-label tutorSummary under 3,200 chars with zero internal IDs on start, mid-run, out-of-date, and solved states', () => {
    const player = openPlayer(loadRoundLimitAsset());

    // Start state
    const startSummary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    assertNoStep4InternalIds(startSummary, true);
    const startJson = JSON.stringify({ ...startSummary, completed: false });
    expect(startJson.length).toBeLessThanOrEqual(3200);
    expect(startJson).toContain('Limit on rounds');
    expect(startJson).toContain('When the limit is reached');
    expect(startJson).toContain('Return what it has');
    expect(startJson).toContain('Stock check of eight warehouses');

    // Mid-run wrong + out-of-date invalid ('51')
    player.act({ type: 'run' }, { settings: { limit: '3', at_limit: 'return' }, guess: 'both' });
    const oodSummary = summarizeGuessAndRunForTutor({
      screen: player.screen,
      draft: { settings: { limit: '51', at_limit: 'return' }, guess: null },
      completed: false,
    });
    assertNoStep4InternalIds(oodSummary);
    const oodJson = JSON.stringify({ ...oodSummary, completed: false });
    expect(oodJson.length).toBeLessThanOrEqual(3200);
    expect(oodJson).toContain('51');
    expect(oodJson).toContain('Neither went right.');

    // Solved state via summarizeLabForTutor
    player.act({ type: 'run' }, { settings: { limit: '12', at_limit: 'report' }, guess: null });
    const solvedSummary = summarizeLabForTutor('what_if_lab', {
      lab: {
        form: 'guess_and_run',
        actionCount: 2,
        lastSubmissionId: 'sub_step4_solved',
        screen: player.screen,
      },
      labDraft: player.draft,
      completed: player.completed,
    });
    assertNoStep4InternalIds(solvedSummary);
    const solvedJson = JSON.stringify(solvedSummary);
    expect(solvedJson.length).toBeLessThanOrEqual(3200);
    expect(solvedSummary.completed).toBe(true);
    expect(solvedJson).toContain('Both went right.');
    expect(solvedJson).toContain('A few repeated lookups would cut this job off.');
  });

  it('passes runWidgetAssetQaDryRun and guessAndRunForm.dryRun with zero errors', () => {
    const asset = loadRoundLimitAsset();
    const qa = runWidgetAssetQaDryRun(asset, 'd1');
    expect(qa.ok, JSON.stringify(qa.errors)).toBe(true);
    expect(qa.assetId).toBe('asset_d1_t1_l1_round_limit_lab');
    expect(qa.widgetKind).toBe('what_if_lab');
    expect(qa.errors).toEqual([]);

    const dry = guessAndRunForm.dryRun(asset.lab as GuessAndRunLab, () => openPlayer(asset));
    expect(dry.problems).toEqual([]);
    expect(dry.played).toContain('reset');
  });
});
