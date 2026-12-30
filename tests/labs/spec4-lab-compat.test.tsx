import { createElement, type ReactNode } from 'react';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ClaudeRepliesBox } from '@/components/a2ui/widgets/labs/boxes';
import {
  ControlsPanel,
  OptionCards,
  SettingsControls,
} from '@/components/a2ui/widgets/labs/controls';
import { SizeView } from '@/components/a2ui/widgets/labs/SizeView';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import { openLab, runLabAction } from '@/lib/labs/engine';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import { buildSizeRequest } from '@/lib/labs/request-lab/size/evaluate';
import { SizeLabSchema, type SizeLab } from '@/lib/labs/request-lab/size/schema';
import { sizeForm } from '@/lib/labs/request-lab/size/server';
import { summarizeSizeForTutor } from '@/lib/labs/request-lab/size/tutor-summary';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { fillNumbers, placeholderIds } from '@/lib/labs/shared/settings';
import { OptionsControlSchema } from '@/lib/labs/shared/settings-schema';
import { ChangeAFactLabSchema, type ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import { summarizeChangeAFactForTutor } from '@/lib/labs/what-if-lab/change-a-fact/tutor-summary';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { GuessAndRunLabSchema, type GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import {
  LAB_SAMPLES,
  readLabSample,
  readRawLabSample,
  type LabAsset,
  type LabSampleForm,
} from './lab-samples';

const html = (node: ReactNode) => renderToStaticMarkup(<>{node}</>);

function renderSizeViewHtml(state: Record<string, unknown>): string {
  const dataModel = new DataModel({ requestLab: state });
  const context = {
    componentModel: {
      id: 'root',
      type: 'RequestLab',
      properties: { title: 'Spec 4 compat test', statePath: '/requestLab' },
    },
    dataContext: {
      surface: { id: 'stage_spec4_compat' },
      dataModel,
      resolveDynamicValue: (v: unknown) => v,
    },
  } as unknown as ComponentContext;

  const callbacks: WidgetCallbacksValue = {
    onDraftChange: () => {},
    onRunSimulation: () => {},
    onSubmitConceptCheck: () => {},
    onTriggerCheckpoint: () => {},
    isTutorStreaming: false,
  };

  return renderToStaticMarkup(
    createElement(
      WidgetCallbacksContext.Provider,
      { value: callbacks },
      createElement(SizeView, { context })
    )
  );
}

function wrapAsset(
  widget_kind: 'request_lab' | 'what_if_lab',
  asset_id: string,
  lab: unknown
): LabAsset {
  return WidgetAssetSchema.parse({
    asset_id,
    lesson_id: 'topic-4-2-lesson-1',
    widget_kind,
    title: 'Spec 4 compat check',
    task_statement_ids: ['4.2'],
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

describe('Extension 1: 5 options and optional stacked layout on OptionsControl', () => {
  const fiveOptions = [1, 2, 3, 4, 5].map((n) => ({ id: `opt_${n}`, label: `Choice ${n}` }));

  it('accepts 2 to 5 options and optional stacked without injecting default keys', () => {
    const parsed5 = OptionsControlSchema.parse({
      type: 'options',
      id: 'choice',
      label: 'Pick one',
      options: fiveOptions,
      start: 'opt_1',
    });
    expect(parsed5.options).toHaveLength(5);
    expect('stacked' in parsed5).toBe(false);

    const parsedStacked = OptionsControlSchema.parse({
      type: 'options',
      id: 'choice',
      label: 'Pick one',
      options: fiveOptions,
      start: 'opt_1',
      stacked: true,
    });
    expect(parsedStacked.stacked).toBe(true);

    // Rejects 6 options and 1 option.
    expect(
      OptionsControlSchema.safeParse({
        type: 'options',
        id: 'choice',
        label: 'Pick one',
        options: [...fiveOptions, { id: 'opt_6', label: 'Choice 6' }],
        start: 'opt_1',
      }).success
    ).toBe(false);

    expect(
      OptionsControlSchema.safeParse({
        type: 'options',
        id: 'choice',
        label: 'Pick one',
        options: [{ id: 'opt_1', label: 'Only one' }],
        start: 'opt_1',
      }).success
    ).toBe(false);
  });

  it('applies exact grid column classes for stacked, 5 options, and unchanged 2/3/4 options', () => {
    const gridClass = (node: ReactNode) =>
      html(node).match(/<div class="mt-3 grid gap-2 ([^"]+)"/)?.[1];

    // Unchanged 2, 3, 4 options when stacked is omitted
    expect(
      gridClass(
        <OptionCards options={fiveOptions.slice(0, 2)} value="opt_1" onChange={() => {}} />
      )
    ).toBe('@md:grid-cols-2');
    expect(
      gridClass(
        <OptionCards options={fiveOptions.slice(0, 3)} value="opt_1" onChange={() => {}} />
      )
    ).toBe('@md:grid-cols-2 @2xl:grid-cols-3');
    expect(
      gridClass(
        <OptionCards options={fiveOptions.slice(0, 4)} value="opt_1" onChange={() => {}} />
      )
    ).toBe('@md:grid-cols-2');
    expect(
      gridClass(
        <OptionCards
          options={fiveOptions.slice(0, 4)}
          value="opt_1"
          oneRow
          onChange={() => {}}
        />
      )
    ).toBe('@md:grid-cols-2 @2xl:grid-cols-4');

    // 5 options without stacked -> 2-col at @md, 3 above 2 at @2xl
    expect(
      gridClass(<OptionCards options={fiveOptions} value="opt_1" onChange={() => {}} />)
    ).toBe('@md:grid-cols-2 @2xl:grid-cols-3');

    // stacked: true -> grid-cols-1 (overrides count and oneRow)
    expect(
      gridClass(<OptionCards options={fiveOptions} value="opt_1" stacked onChange={() => {}} />)
    ).toBe('grid-cols-1');
    expect(
      gridClass(
        <OptionCards
          options={fiveOptions.slice(0, 4)}
          value="opt_1"
          oneRow
          stacked
          onChange={() => {}}
        />
      )
    ).toBe('grid-cols-1');

    // SettingsControls passes stacked through from control definition
    const panelHtml = html(
      <ControlsPanel>
        <SettingsControls
          controls={[
            {
              type: 'options',
              id: 'stacked_ctrl',
              label: 'Stacked',
              options: fiveOptions,
              start: 'opt_1',
              stacked: true,
            },
            {
              type: 'options',
              id: 'five_grid_ctrl',
              label: 'Five grid',
              options: fiveOptions,
              start: 'opt_1',
            },
          ]}
          settings={{ stacked_ctrl: 'opt_1', five_grid_ctrl: 'opt_2' }}
          onChange={() => {}}
        />
      </ControlsPanel>
    );
    const stackedMatch = panelHtml.match(
      /data-testid="lab-control-stacked_ctrl"[\s\S]*?<div class="mt-3 grid gap-2 ([^"]+)"/
    );
    const fiveGridMatch = panelHtml.match(
      /data-testid="lab-control-five_grid_ctrl"[\s\S]*?<div class="mt-3 grid gap-2 ([^"]+)"/
    );
    expect(stackedMatch?.[1]).toBe('grid-cols-1');
    expect(fiveGridMatch?.[1]).toBe('@md:grid-cols-2 @2xl:grid-cols-3');
  });
});

describe('Extension 2: Number placeholder arithmetic', () => {
  it('fills all 5 arithmetic forms and leaves unknown or malformed placeholders intact', () => {
    const template =
      '{hours}, {hours + 1}, {hours + 2}, {hours + 18}, {hours + 24}, {hours + 48}, ' +
      '{hours - 6}, {6 - hours}, {28 - hours}, {29 - hours}, {10 + hours}';
    expect(fillNumbers(template, { hours: 4 })).toBe(
      '4, 5, 6, 22, 28, 52, -2, 2, 24, 25, 14'
    );
    expect(fillNumbers(template, { hours: 10 })).toBe(
      '10, 11, 12, 28, 34, 58, 4, -4, 18, 19, 20'
    );

    // Compact spacing and extra whitespace
    expect(fillNumbers('{hours+1} {hours-2} {6-hours} {6+hours} {  hours + 3  }', { hours: 5 })).toBe(
      '6 3 1 11 8'
    );

    // Unknown variable stays untouched; non-placeholders stay untouched
    expect(
      fillNumbers('{unknown} {unknown + 1} {unknown - 2} {8 - unknown} {8 + unknown} {123} {"a": 1}', {
        hours: 5,
      })
    ).toBe('{unknown} {unknown + 1} {unknown - 2} {8 - unknown} {8 + unknown} {123} {"a": 1}');
  });

  it('extracts placeholderIds from all 5 forms', () => {
    expect(
      placeholderIds('{a} {10 - b} {10 + c} {d + 5} {e - 3} {123} {6 - bad + 1}')
    ).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('validates known and unknown number placeholders in GuessAndRunLabSchema and dryRun', () => {
    const baseLab: GuessAndRunLab = {
      form: 'guess_and_run',
      goal: 'Schedule runs within the deadline.',
      controls: [
        {
          type: 'number',
          id: 'hours',
          label: 'Wait hours',
          min: 1,
          max: 30,
          start: 6,
          error: 'Enter a whole number from 1 to 30.',
          ranges: [
            { id: 'short', from: 1, to: 6 },
            { id: 'long', from: 7, to: 30 },
          ],
        },
      ],
      guess: {
        label: 'What will happen?',
        options: [
          { id: 'fits', label: 'Finishes on time' },
          { id: 'late', label: 'Misses deadline' },
        ],
      },
      rows: [
        {
          id: 'batch',
          title: 'Batch job',
          outcomes: [
            {
              when: { hours: 'short' },
              right: true,
              text: 'Started after {hours} h, finished at {hours + 24} h ({29 - hours} h spare, {6 - hours} before cutoff).',
            },
            {
              when: { hours: 'long' },
              right: false,
              text: 'Started at {hours} h ({hours - 6} h late, total {10 + hours} h).',
            },
          ],
        },
      ],
      results: [
        {
          when: { batch: true },
          line: 'On time at {hours + 1} h.',
          why: 'Finished with {28 - hours} h left.',
          note: 'Next slot at {hours + 48} h.',
        },
        {
          when: { batch: false },
          line: 'Late by {hours - 6} h.',
          why: 'Exceeded the 6 h window.',
        },
      ],
    };

    expect(GuessAndRunLabSchema.safeParse(baseLab).success).toBe(true);

    const asset = wrapAsset('what_if_lab', 'asset_test_arith_placeholders', baseLab);
    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);

    // Every one of the 5 placeholder forms rejects an unknown id.
    for (const badExpr of [
      '{missing}',
      '{8 - missing}',
      '{8 + missing}',
      '{missing + 1}',
      '{missing - 1}',
    ]) {
      const broken = structuredClone(baseLab);
      broken.results[0].why = `Result: ${badExpr}.`;
      const res = GuessAndRunLabSchema.safeParse(broken);
      expect(res.success, badExpr).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join('\n')).toMatch(
          /"\{missing\}" is not a number field/
        );
      }
    }
  });
});

describe('Extension 3: Request Lab size form (optional size line, error rows, reply_headers)', () => {
  const multilineReply = JSON.stringify(
    {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_01',
          name: 'save_booking',
          input: {
            guest: 'Mina',
            nights: 3,
          },
        },
      ],
    },
    null,
    2
  );

  function makeControlOnlyLab(): SizeLab {
    return SizeLabSchema.parse({
      form: 'size',
      goal: 'Pick an output format and inspect the reply.',
      controls: [
        {
          type: 'options',
          id: 'mode',
          label: 'Output mode',
          start: 'tool',
          options: [
            { id: 'tool', label: 'Tool call' },
            { id: 'refused', label: 'Broken schema' },
          ],
        },
      ],
      parts: [
        {
          id: 'req',
          name: 'Request',
          pieces: [
            { text: '{ "mode": "tool" }', when: { mode: 'tool' } },
            { text: '{ "mode": "broken" }', when: { mode: 'refused' } },
          ],
        },
      ],
      results: [
        {
          id: 'ok_tool',
          when: { mode: 'tool' },
          code: multilineReply,
          why: 'Claude put your fields under input.',
          reply_headers: [{ line: 8, name: 'Your data' }],
          adds_parts: [
            {
              id: 'follow',
              name: 'Saved record',
              code: '{ "saved": true }',
            },
          ],
        },
        {
          id: 'api_err',
          when: { mode: 'refused' },
          code: '400 invalid_request_error: schema is not valid JSON Schema',
          why: 'The API rejected the schema before Claude ran.',
          error: true,
        },
      ],
    });
  }

  it('3(a): validates limit_tokens and tokens presence/absence strictly', () => {
    const controlOnly = makeControlOnlyLab();
    expect(controlOnly.limit_tokens).toBeUndefined();
    expect('limit_tokens' in controlOnly).toBe(false);

    // Reject tokens on a piece when limit_tokens is omitted.
    const rawWithPieceTokens = structuredClone(controlOnly) as Record<string, any>;
    rawWithPieceTokens.parts[0].pieces[0].tokens = 100;
    const r1 = SizeLabSchema.safeParse(rawWithPieceTokens);
    expect(r1.success).toBe(false);
    if (!r1.success) {
      expect(r1.error.issues.map((i) => i.message).join('\n')).toMatch(/Not allowed without limit_tokens/);
    }

    // Reject tokens on adds_parts when limit_tokens is omitted.
    const rawWithAddedTokens = structuredClone(controlOnly) as Record<string, any>;
    rawWithAddedTokens.results[0].adds_parts[0].tokens = 50;
    const r2 = SizeLabSchema.safeParse(rawWithAddedTokens);
    expect(r2.success).toBe(false);
    if (!r2.success) {
      expect(r2.error.issues.map((i) => i.message).join('\n')).toMatch(/Not allowed without limit_tokens/);
    }

    // Reject missing tokens on a piece when limit_tokens is set.
    const rawMissingPieceTokens = readRawLabSample('size');
    delete (rawMissingPieceTokens.lab as any).parts[0].pieces[0].tokens;
    const r3 = WidgetAssetSchema.safeParse(rawMissingPieceTokens);
    expect(r3.success).toBe(false);
    if (!r3.success) {
      expect(r3.error.issues.map((i) => i.message).join('\n')).toMatch(/Required when limit_tokens is set/);
    }

    // Reject missing tokens on adds_parts when limit_tokens is set.
    const rawMissingAddedTokens = readRawLabSample('size');
    (rawMissingAddedTokens.lab as any).results[0].adds_parts = [
      { id: 'extra_1', name: 'Extra', code: '{ "ok": true }' },
    ];
    const r4 = WidgetAssetSchema.safeParse(rawMissingAddedTokens);
    expect(r4.success).toBe(false);
    if (!r4.success) {
      expect(r4.error.issues.map((i) => i.message).join('\n')).toMatch(/Required when limit_tokens is set/);
    }
  });

  it('3(b): allows error: true rows with non-JSON error text and tokens > limit_tokens, rejects error: false', () => {
    const withLimitAndError = readRawLabSample('size');
    const lab = withLimitAndError.lab as any;
    lab.limit_tokens = 50_000; // Normal combinations up to 74,100 would fail unless error: true
    // Make rows that exceed 50_000 into API refusal rows
    lab.results = [
      {
        id: 'over_limit',
        when: { history: true },
        code: '400 invalid_request_error: prompt is too long: 74100 tokens > 50000 maximum',
        why: 'The request exceeded the context window limit.',
        error: true,
      },
      {
        id: 'fits_limit',
        when: { history: false },
        code: JSON.stringify({
          role: 'assistant',
          content: [{ type: 'text', text: 'Take the fern.' }],
        }),
        why: 'Without history the request fits.',
      },
    ];
    const parsed = WidgetAssetSchema.safeParse(withLimitAndError);
    expect(parsed.success, parsed.success ? '' : parsed.error.message).toBe(true);
    if (parsed.success) {
      const qa = runWidgetAssetQaDryRun(parsed.data as LabAsset);
      expect(qa.ok, qa.errors.join('; ')).toBe(true);
    }

    // Reject error: false
    const withErrorFalse = structuredClone(withLimitAndError);
    (withErrorFalse.lab as any).results[1].error = false;
    expect(WidgetAssetSchema.safeParse(withErrorFalse).success).toBe(false);
  });

  it('3(c): validates reply_headers bounds, ordering, error incompatibility, and text scanning', () => {
    const valid = makeControlOnlyLab();
    // Section 17 scanner picks up reply_headers[].name
    const scannedTexts = collectLabTexts(valid).map((t) => t.text);
    expect(scannedTexts).toContain('Your data');

    // Line past end of reply
    const lineCount = multilineReply.split('\n').length;
    const pastEnd = structuredClone(valid) as any;
    pastEnd.results[0].reply_headers = [{ line: lineCount + 1, name: 'Past end' }];
    const rPast = SizeLabSchema.safeParse(pastEnd);
    expect(rPast.success).toBe(false);
    if (!rPast.success) {
      expect(rPast.error.issues.map((i) => i.message).join('\n')).toMatch(/past the end/);
    }

    // Non-increasing lines (equal and reversed)
    for (const badLines of [
      [
        { line: 4, name: 'First' },
        { line: 4, name: 'Duplicate' },
      ],
      [
        { line: 6, name: 'Later' },
        { line: 2, name: 'Earlier' },
      ],
    ]) {
      const bad = structuredClone(valid) as any;
      bad.results[0].reply_headers = badLines;
      const rOrder = SizeLabSchema.safeParse(bad);
      expect(rOrder.success).toBe(false);
      if (!rOrder.success) {
        expect(rOrder.error.issues.map((i) => i.message).join('\n')).toMatch(/strictly increasing/);
      }
    }

    // reply_headers forbidden on error: true row
    const onError = structuredClone(valid) as any;
    onError.results[1].reply_headers = [{ line: 1, name: 'Header on error' }];
    const rErr = SizeLabSchema.safeParse(onError);
    expect(rErr.success).toBe(false);
    if (!rErr.success) {
      expect(rErr.error.issues.map((i) => i.message).join('\n')).toMatch(/Not allowed on an error row/);
    }

    // Empty array or > 3 entries rejected
    const emptyHeaders = structuredClone(valid) as any;
    emptyHeaders.results[0].reply_headers = [];
    expect(SizeLabSchema.safeParse(emptyHeaders).success).toBe(false);

    const fourHeaders = structuredClone(valid) as any;
    fourHeaders.results[0].reply_headers = [
      { line: 1, name: 'One' },
      { line: 2, name: 'Two' },
      { line: 3, name: 'Three' },
      { line: 4, name: 'Four' },
    ];
    expect(SizeLabSchema.safeParse(fourHeaders).success).toBe(false);
  });

  it('runs server, dryRun, tutorSummary, and SizeView cleanly for control-only, error, and reply_headers', () => {
    const lab = makeControlOnlyLab();
    const asset = wrapAsset('request_lab', 'asset_test_size_compat', lab);
    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);

    const player = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
    expect(player.screen.limitTokens).toBeUndefined();
    expect('limitTokens' in player.screen).toBe(false);

    const reqBefore = buildSizeRequest(player.screen, player.draft);
    expect(reqBefore.totalTokens).toBe(0);
    expect(reqBefore.parts).toEqual([{ id: 'req', name: 'Request', code: '{ "mode": "tool" }' }]);
    expect('tokens' in reqBefore.parts[0]).toBe(false);

    // Send normal reply with reply_headers + addedPart (no tokens)
    player.act({ type: 'send' }, { settings: { mode: 'tool' }, changed: true });
    expect(player.screen.reply?.error).toBeUndefined();
    expect('error' in (player.screen.reply ?? {})).toBe(false);
    expect(player.screen.reply?.headers).toEqual([{ line: 8, name: 'Your data' }]);
    expect(player.screen.reply?.addedParts).toEqual([
      { id: 'follow', name: 'Saved record', code: '{ "saved": true }' },
    ]);

    const okSummary = summarizeSizeForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    assertZeroSecretsSerialized(okSummary, 'size-compat-ok');
    expect('size' in okSummary).toBe(false);
    expect('percentOfLimit' in okSummary).toBe(false);
    expect(okSummary.requestParts).toEqual([
      { name: 'Request', code: '{ "mode": "tool" }' },
      { name: 'Saved record', code: '{ "saved": true }' },
    ]);
    expect((okSummary.reply as Record<string, unknown>).error).toBeUndefined();

    // Send API refusal row
    player.act({ type: 'send' }, { settings: { mode: 'refused' }, changed: true });
    expect(player.screen.reply?.error).toBe(true);
    expect('headers' in (player.screen.reply ?? {})).toBe(false);

    const errSummary = summarizeSizeForTutor({
      screen: player.screen,
      draft: player.draft,
      completed: false,
    });
    assertZeroSecretsSerialized(errSummary, 'size-compat-err');
    expect('size' in errSummary).toBe(false);
    expect('percentOfLimit' in errSummary).toBe(false);
    expect((errSummary.reply as Record<string, unknown>).error).toBe(true);

    // Oversized error summary without limitTokens stays <= 3,200 chars and keeps error: true
    const hugeErrorScreen: SizeScreen = {
      goal: 'G'.repeat(200),
      controls: player.screen.controls,
      parts: Array.from({ length: 6 }, (_, i) => ({
        id: `p_${i}`,
        name: `Part ${i + 1} with long name`,
        pieces: [{ text: `{ "part": "${'x'.repeat(60)}" }` }],
      })),
      reply: {
        code: 'E'.repeat(1_950),
        why: 'W'.repeat(350),
        error: true,
        addedParts: [{ id: 'a1', name: 'Added part', code: '{}' }],
      },
    };
    const hugeErrSummary = summarizeSizeForTutor({
      screen: hugeErrorScreen,
      draft: { settings: { mode: 'refused' }, changed: false },
      completed: false,
    });
    expect(JSON.stringify({ ...hugeErrSummary, completed: false }).length).toBeLessThanOrEqual(3_200);
    expect('size' in hugeErrSummary).toBe(false);
    expect((hugeErrSummary.reply as Record<string, unknown>).error).toBe(true);

    // Render SizeView across initial, reply-with-headers, and API refusal states
    const opened = openLab('request_lab', lab);
    const initialHtml = renderSizeViewHtml(opened as unknown as Record<string, unknown>);
    expect(initialHtml).not.toContain('data-testid="lab-size-line"');
    expect(initialHtml).not.toContain('about ');

    const afterTool = runLabAction({
      kind: 'request_lab',
      state: opened as unknown as Record<string, unknown>,
      secrets: { lab },
      args: { action: { type: 'send' }, labDraft: { settings: { mode: 'tool' }, changed: true }, actionCount: 0 },
      submissionId: 'sub_tool',
    });
    const toolHtml = renderSizeViewHtml(afterTool as unknown as Record<string, unknown>);
    expect(toolHtml).not.toContain('data-testid="lab-size-line"');
    expect(toolHtml).toContain('data-testid="lab-claude-replies"');
    expect(toolHtml).toContain('Your data');
    expect(toolHtml).toContain('Claude put your fields under input.');

    const afterError = runLabAction({
      kind: 'request_lab',
      state: afterTool as unknown as Record<string, unknown>,
      secrets: { lab },
      args: { action: { type: 'send' }, labDraft: { settings: { mode: 'refused' }, changed: true }, actionCount: 1 },
      submissionId: 'sub_err',
    });
    const errHtml = renderSizeViewHtml(afterError as unknown as Record<string, unknown>);
    expect(errHtml).not.toContain('data-testid="lab-claude-replies"');
    expect(errHtml).toContain('data-testid="lab-feedback"');
    expect(errHtml).toContain('data-tone="wrong"');
    expect(errHtml).toContain('The API refuses');
    expect(errHtml).toContain('400 invalid_request_error: schema is not valid JSON Schema');
    expect(errHtml).toContain('The API rejected the schema before Claude ran.');
    expect(errHtml).toContain('Ask about this');
  });

  it('ClaudeRepliesBox keeps zero DOM diff without headers and preserves continuous 1..N line numbers with headers', () => {
    const code = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8'].join('\n');

    // No headers vs empty headers -> identical markup with single part id "reply"
    const noHeaders = html(<ClaudeRepliesBox code={code} />);
    const emptyHeaders = html(<ClaudeRepliesBox code={code} headers={[]} />);
    expect(noHeaders).toBe(emptyHeaders);
    expect(noHeaders).toContain('data-testid="lab-part-reply"');
    expect(noHeaders).not.toContain('data-testid="lab-part-reply-0"');

    // Header at line 1 -> first part starts at line 1 with header name, no mt-2
    const atLine1 = html(<ClaudeRepliesBox code={code} headers={[{ line: 1, name: 'Your data' }]} />);
    expect(atLine1).toContain('data-testid="lab-part-reply-0"');
    expect(atLine1).not.toContain('data-testid="lab-part-reply-1"');
    expect(atLine1).toContain('Your data');
    expect(atLine1.match(/<div[^>]*data-testid="lab-part-reply-0"[^>]*>/)?.[0]).not.toContain('mt-2');

    // Header at line 7 -> lines 1..6 in unnamed part 0, header at line 7 in part 1, continuous 1..8
    const atLine7 = html(<ClaudeRepliesBox code={code} headers={[{ line: 7, name: 'Your data' }]} />);
    expect(atLine7).toContain('data-testid="lab-part-reply-0"');
    expect(atLine7).toContain('data-testid="lab-part-reply-1"');
    expect(atLine7.match(/<div[^>]*data-testid="lab-part-reply-1"[^>]*>/)?.[0]).toContain('mt-2');
    const lineNums7 = [...atLine7.matchAll(/<span aria-hidden="true"[^>]*>(\d+)<\/span>/g)].map((m) =>
      Number(m[1])
    );
    expect(lineNums7).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Header appears right before line 7 (after line 6)
    expect(atLine7.indexOf('line6')).toBeLessThan(atLine7.indexOf('Your data'));
    expect(atLine7.indexOf('Your data')).toBeLessThan(atLine7.indexOf('line7'));

    // Multiple headers at lines 2 and 6 -> 3 parts, continuous 1..8
    const multi = html(
      <ClaudeRepliesBox
        code={code}
        headers={[
          { line: 2, name: 'First block' },
          { line: 6, name: 'Second block' },
        ]}
      />
    );
    const lineNumsMulti = [...multi.matchAll(/<span aria-hidden="true"[^>]*>(\d+)<\/span>/g)].map(
      (m) => Number(m[1])
    );
    expect(lineNumsMulti).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(multi.indexOf('line1')).toBeLessThan(multi.indexOf('First block'));
    expect(multi.indexOf('First block')).toBeLessThan(multi.indexOf('line2'));
    expect(multi.indexOf('line5')).toBeLessThan(multi.indexOf('Second block'));
    expect(multi.indexOf('Second block')).toBeLessThan(multi.indexOf('line6'));
  });
});

describe('Extension 4: change_a_fact (optional fits on never-best answers + multiple solving switches on final round)', () => {
  function makeExtendedChangeAFactLab(): ChangeAFactLab {
    // Facts: f_a, f_b, f_c (all start='start').
    // Start (start,start,start) -> best: 'ans_a'.
    // Round 0 (trick): switches f_c -> 'other'. Still 'ans_a'.
    // Round 1 (final switch, target 'ans_b'):
    //   From (start, start, other):
    //     flipping f_a -> (other, start, other) => 'ans_b' (SOLVES!)
    //     flipping f_b -> (start, other, other) => 'ans_b' (ALSO SOLVES!)
    //     flipping f_c -> (start, start, start) => 'ans_a' (wrong)
    // Answer 'ans_never' is NEVER best, yet carries an explanatory `fits` string!
    return ChangeAFactLabSchema.parse({
      form: 'change_a_fact',
      first_task: 'Click the sentence that decides.',
      sentences: [
        { id: 'intro', text: 'A run needs a safe fallback.', reply: 'Background context only.' },
        {
          id: 'f_a',
          text: 'Limit A is off.',
          other: 'Limit A is on.',
          decides: true,
          reply: 'Limit A is off, so the default applies.',
        },
        {
          id: 'f_b',
          text: 'Limit B is off.',
          other: 'Limit B is on.',
          reply: 'Limit B is also off right now.',
        },
        {
          id: 'f_c',
          text: 'Logs are short.',
          other: 'Logs are verbose.',
          reply: 'Log verbosity does not decide.',
        },
      ],
      answers: [
        { id: 'ans_a', text: 'Keep running', fits: 'Neither limit is on.' },
        { id: 'ans_b', text: 'Stop early', fits: 'Either limit A or limit B is on.' },
        { id: 'ans_never', text: 'Delete everything', fits: 'Never right in any case here.' },
      ],
      results: [
        {
          when: { f_a: 'start', f_b: 'start' },
          best: 'ans_a',
          why: 'Both limits are off, so keep running.',
        },
        {
          when: [{ f_a: 'other' }, { f_b: 'other' }],
          best: 'ans_b',
          why: 'At least one limit is on, so stop early.',
        },
      ],
      rounds: [
        {
          type: 'trick',
          task: 'Logs are now verbose. Which answer is best?',
          switches: 'f_c',
          reply: 'Log verbosity does not change the best answer.',
        },
        {
          type: 'switch',
          task: 'Change one fact so B becomes the best answer.',
          target: 'ans_b',
          replies: {
            f_a: 'Turning on limit A makes B best.',
            f_b: 'Turning on limit B also makes B best.',
            f_c: 'Changing logs leaves A as best.',
          },
        },
      ],
      free_task: 'Now switch any fact you like.',
    });
  }

  it('4(a): accepts optional fits on never-best answers, includes them in summary, and still requires fits on ever-best answers', () => {
    const lab = makeExtendedChangeAFactLab();
    const asset = wrapAsset('what_if_lab', 'asset_test_caf_compat', lab);

    // Also still accepts omitting fits on never-best answer
    const withoutNeverFits = structuredClone(lab) as any;
    delete withoutNeverFits.answers[2].fits;
    expect(ChangeAFactLabSchema.safeParse(withoutNeverFits).success).toBe(true);

    // Still rejects omitting fits on an ever-best answer
    const missingBestFits = structuredClone(lab) as any;
    delete missingBestFits.answers[1].fits;
    const res = ChangeAFactLabSchema.safeParse(missingBestFits);
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues.map((i) => i.message).join('\n')).toMatch(
        /Needed for each answer that can be the best one/
      );
    }

    // Play to free and verify never-best fits appears in screen.summary and tutor summary
    const player = createLabPlayer(asset) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;
    player.act({ type: 'click_sentence', sentenceId: 'f_a' });
    player.act({ type: 'next' });
    player.act({ type: 'pick_answer', answerId: 'ans_a' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'f_a', to: 'other' });

    expect(player.screen.phase).toBe('free');
    expect(player.screen.summary).toEqual([
      { answerId: 'ans_a', fits: 'Neither limit is on.' },
      { answerId: 'ans_b', fits: 'Either limit A or limit B is on.' },
      { answerId: 'ans_never', fits: 'Never right in any case here.' },
    ]);
    const tutor = summarizeChangeAFactForTutor({
      screen: player.screen,
      draft: {},
      completed: true,
    });
    expect(tutor.whenEachAnswerFits).toContain('C: Never right in any case here.');
  });

  it('4(b): accepts multiple solving switches on final round, rejects them on non-final rounds, and verifies all solving switches in dryRun', () => {
    const lab = makeExtendedChangeAFactLab();
    const asset = wrapAsset('what_if_lab', 'asset_test_caf_multi_final', lab);

    // Both solving switches (f_a and f_b) complete the lab via play
    for (const [fid, expectedReply] of [
      ['f_a', 'Turning on limit A makes B best.'],
      ['f_b', 'Turning on limit B also makes B best.'],
    ] as const) {
      const player = createLabPlayer(asset) as unknown as LabPlayer<
        ChangeAFactScreen,
        ChangeAFactDraft,
        ChangeAFactAction
      >;
      player.act({ type: 'click_sentence', sentenceId: 'f_a' });
      player.act({ type: 'next' });
      player.act({ type: 'pick_answer', answerId: 'ans_a' });
      player.act({ type: 'next' });
      player.act({ type: 'switch_fact', factId: fid, to: 'other' });

      expect(player.completed).toBe(true);
      expect(player.screen.phase).toBe('free');
      expect(player.screen.bestAnswerId).toBe('ans_b');
      expect(player.screen.reply).toEqual({ tone: 'neutral', text: expectedReply });
      expect(player.screen.summary).toHaveLength(3);
    }

    // dryRun and QA dryRun pass and exercise BOTH solving switches on the final round
    const dry = changeAFactForm.dryRun(
      lab,
      () =>
        createLabPlayer(asset) as unknown as LabPlayer<
          ChangeAFactScreen,
          ChangeAFactDraft,
          ChangeAFactAction
        >
    );
    expect(dry.problems).toEqual([]);
    expect(dry.played).toContain('round_1:solve:f_a');
    expect(dry.played).toContain('round_1:solve:f_b');

    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);

    // Reject 2 solving switches on a NON-final round (swap round order so switch comes before trick)
    const nonFinalMulti = structuredClone(lab) as any;
    nonFinalMulti.rounds = [nonFinalMulti.rounds[1], nonFinalMulti.rounds[0]];
    const rNonFinal = ChangeAFactLabSchema.safeParse(nonFinalMulti);
    expect(rNonFinal.success).toBe(false);
    if (!rNonFinal.success) {
      expect(rNonFinal.error.issues.map((i) => i.message).join('\n')).toMatch(
        /2 switches solve this round, it must be exactly one/
      );
    }

    // Reject 0 solving switches on the final round
    const zeroFinal = structuredClone(lab) as any;
    zeroFinal.rounds[1].target = 'ans_never';
    const rZero = ChangeAFactLabSchema.safeParse(zeroFinal);
    expect(rZero.success).toBe(false);
    if (!rZero.success) {
      expect(rZero.error.issues.map((i) => i.message).join('\n')).toMatch(
        /0 switches solve this round, it must be at least one/
      );
    }
  });
});

describe('Backward compatibility: Spec 3 frozen samples remain unchanged', () => {
  const FORMS = Object.keys(LAB_SAMPLES) as LabSampleForm[];

  it.each(FORMS)('parses frozen sample "%s" without injecting optional fields and passes QA dryRun', (form) => {
    const asset = readLabSample(form);
    const serialized = JSON.stringify(asset.lab);
    expect(serialized).not.toContain('"stacked"');
    expect(serialized).not.toContain('"reply_headers"');
    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, `${form}: ${qa.errors.join('; ')}`).toBe(true);
  });
});
