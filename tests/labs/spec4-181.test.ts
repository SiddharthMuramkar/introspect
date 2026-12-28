import { createElement } from 'react';
import path from 'node:path';
import { DataModel, type ComponentContext } from '@a2ui/web_core/v1_0';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { SizeView } from '@/components/a2ui/widgets/labs/SizeView';
import { WidgetCallbacksContext, type WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import { openLab, runLabAction } from '@/lib/labs/engine';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import { buildSizeRequest } from '@/lib/labs/request-lab/size/evaluate';
import type { SizeLab } from '@/lib/labs/request-lab/size/schema';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { listCombinations, settingsForValues, variableDomains } from '@/lib/labs/shared/settings';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function renderSizeViewHtml(state: Record<string, unknown>): string {
  const dataModel = new DataModel({ requestLab: state });
  const context = {
    componentModel: {
      id: 'root',
      type: 'RequestLab',
      properties: { title: 'Spec 4 #181 test', statePath: '/requestLab' },
    },
    dataContext: {
      surface: { id: 'stage_spec4_181' },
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

function parseAssistantTexts(code: string): string[] {
  const parsed = JSON.parse(code) as {
    role: string;
    content: Array<{ type: string; text?: string }>;
  };
  expect(parsed.role).toBe('assistant');
  return parsed.content.map((b) => b.text ?? '');
}

describe('Spec 4 #181 — Lessons 5.1.2 & 5.2.1 (68 lab combinations, prose, quiz 2 & Tutor facts)', () => {
  let content: LoadedContentRelease;
  const assetMap = new Map<string, WidgetAssetDocument>();

  beforeAll(async () => {
    content = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
      requireApprovals: false,
    });
    for (const bundle of content.lessons) {
      for (const { asset } of bundle.assets) {
        assetMap.set(asset.asset_id, asset);
      }
    }
  });

  function requireAsset(assetId: string): WidgetAssetDocument {
    const asset = assetMap.get(assetId);
    expect(asset, `Missing asset ${assetId}`).toBeDefined();
    return asset!;
  }

  function requireLesson(lessonId: string) {
    const bundle = content.lessons.find((b) => b.lesson.lesson_id === lessonId);
    expect(bundle, `Missing lesson ${lessonId}`).toBeDefined();
    return bundle!.lesson;
  }

  it('validates all 4 new lab assets via WidgetAssetSchema and runWidgetAssetQaDryRun', () => {
    for (const assetId of [
      'asset_d5_t1_l2_window_request',
      'asset_d5_t1_l2_summary_request',
      'asset_d5_t1_l2_notes_request',
      'asset_d5_t2_l1_handover_lab',
    ]) {
      const asset = requireAsset(assetId);
      const parsed = WidgetAssetSchema.safeParse(asset);
      expect(parsed.success, `${assetId} schema failed`).toBe(true);
      const qa = runWidgetAssetQaDryRun(asset);
      expect(qa.ok, `${assetId} dryRun errors: ${qa.errors.join('; ')}`).toBe(true);
    }
  });

  it('5.1.2 Step 1 (asset_d5_t1_l2_window_request): exhaustively verifies all 12 combinations, refusal rows, size line, and never claiming Claude always forgets', () => {
    const asset = requireAsset('asset_d5_t1_l2_window_request');
    expect(asset.widget_kind).toBe('request_lab');
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected request_lab size form');
    }
    const lab: SizeLab = asset.lab;
    expect(lab.limit_tokens).toBe(1_000_000);
    expect(lab.goal).toBe('Get a plan that leaves the mail settings alone.');

    const combos = listCombinations(variableDomains(lab.controls));
    expect(combos).toHaveLength(12);

    // Check opening state: six messages, 600,000 tokens, plan
    const opened = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
    expect(opened.draft.settings).toEqual({
      send_what: 'six',
      chat_size: 's600',
      next_msg: 'plan',
    });

    // Check size line renders in SizeView
    const openedState = openLab('request_lab', lab);
    expect(renderSizeViewHtml(openedState as unknown as Record<string, unknown>)).toContain(
      'data-testid="lab-size-line"'
    );

    let goalReachedCount = 0;
    let refusalCount = 0;

    for (const values of combos) {
      const player = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
      const settings = settingsForValues(lab.controls, values);
      const req = buildSizeRequest(player.screen, { settings, changed: false });
      player.act({ type: 'send' }, { settings, changed: true });
      const reply = player.screen.reply!;
      expect(reply).not.toBeNull();

      const { send_what, chat_size, next_msg } = values;

      // Token sanity: six messages ~8,000, summary ~2,000
      if (send_what === 'six') {
        expect(req.parts.find((p) => p.id === 'latest_six')?.tokens).toBe(8_000);
        expect(req.totalTokens).toBeLessThan(20_000);
      }
      if (send_what === 'summary' && chat_size === 's600') {
        expect(req.parts.find((p) => p.id === 'summary_600')?.tokens).toBe(2_000);
        expect(req.parts.find((p) => p.id === 'latest_six')?.tokens).toBe(8_000);
        expect(req.totalTokens).toBeLessThan(20_000);
      }

      const shouldRefuse = chat_size === 's1010' && (send_what === 'full' || send_what === 'summary');
      if (shouldRefuse) {
        refusalCount += 1;
        expect(reply.error, JSON.stringify(values)).toBe(true);
        expect(req.totalTokens).toBeGreaterThan(1_000_000);
        expect(reply.code).toContain('400');
        if (send_what === 'summary') {
          expect(reply.why.toLowerCase()).toMatch(/summary.*full/);
        }
        // Verify ApiErrorBox renders in SizeView
        const refusedState = runLabAction({
          kind: 'request_lab',
          state: openedState as unknown as Record<string, unknown>,
          secrets: { lab },
          args: { action: { type: 'send' }, labDraft: { settings, changed: true }, actionCount: 0 },
          submissionId: `sub_refuse_${send_what}_${next_msg}`,
        });
        const refusedHtml = renderSizeViewHtml(refusedState as unknown as Record<string, unknown>);
        expect(refusedHtml).toContain('The API refuses');
        expect(refusedHtml).toContain('data-tone="wrong"');
      } else {
        expect(reply.error, JSON.stringify(values)).toBeUndefined();
        expect(req.totalTokens).toBeLessThanOrEqual(1_000_000);
        const text = parseAssistantTexts(reply.code).join(' ');

        if (next_msg === 'dns') {
          expect(text).toContain('DNS record');
          expect(reply.why.toLowerCase()).toContain('good answer');
        } else {
          // Plan request
          if (send_what === 'six') {
            expect(text.toLowerCase()).toContain('mail records');
            expect(reply.why.toLowerCase()).toContain('changes');
          } else {
            // s600 + full OR s600 + summary -> reaches goal
            goalReachedCount += 1;
            expect(text).toContain('14 March');
            expect(text).toContain('21 March');
            expect(text.toLowerCase()).toContain('leave all mail settings untouched');
            if (send_what === 'full') {
              expect(reply.why.toLowerCase()).toContain('costs the most');
              expect(reply.why.toLowerCase()).toContain('can miss more');
            } else {
              expect(reply.why.toLowerCase()).toContain('far fewer tokens');
            }
          }
        }
      }
    }

    expect(refusalCount).toBe(4);
    expect(goalReachedCount).toBe(2);
  });

  it('5.1.2 Step 2 (asset_d5_t1_l2_summary_request): exhaustively verifies all 12 combinations, no size line, case facts header, and four-line replies', () => {
    const asset = requireAsset('asset_d5_t1_l2_summary_request');
    expect(asset.widget_kind).toBe('request_lab');
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected request_lab size form');
    }
    const lab: SizeLab = asset.lab;
    expect(lab.limit_tokens).toBeUndefined();
    expect(lab.goal).toBe('Get all four points right after the chat has shrunk three times.');

    const openedState = openLab('request_lab', lab);
    expect(renderSizeViewHtml(openedState as unknown as Record<string, unknown>)).not.toContain(
      'data-testid="lab-size-line"'
    );

    const opened = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
    expect(opened.draft.settings).toEqual({
      summary_keeps: 'recap',
      case_facts: 'none',
      shrunk: 'once',
    });

    const combos = listCombinations(variableDomains(lab.controls));
    expect(combos).toHaveLength(12);

    let goalReachedCount = 0;

    for (const values of combos) {
      const player = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
      const settings = settingsForValues(lab.controls, values);
      const req = buildSizeRequest(player.screen, { settings, changed: false });

      // Every request carries "Case facts, added by your program"
      expect(req.parts.some((p) => p.name === 'Case facts, added by your program')).toBe(true);

      player.act({ type: 'send' }, { settings, changed: true });
      const reply = player.screen.reply!;
      expect(reply.error).toBeUndefined();
      const lines = parseAssistantTexts(reply.code);
      expect(lines, JSON.stringify(values)).toHaveLength(4);
      expect(lines[0]).toMatch(/^Shop:/);
      expect(lines[1]).toMatch(/^Blog:/);
      expect(lines[2]).toMatch(/^Mail:/);
      expect(lines[3]).toMatch(/^Photos:/);

      const shopOk = lines[0].includes('14 March');
      const blogOk = lines[1].includes('21 March');
      const mailOk = lines[2].toLowerCase().includes('leave mail settings alone');
      const photosOk = lines[3].toLowerCase().includes('open question');
      const allFourOk = shopOk && blogOk && mailOk && photosOk;

      const { case_facts, summary_keeps, shrunk } = values;
      if (case_facts === 'per_site') {
        expect(allFourOk, JSON.stringify(values)).toBe(true);
        if (shrunk === 'three') goalReachedCount += 1;
      } else if (case_facts === 'one_list') {
        expect(mailOk, JSON.stringify(values)).toBe(true);
        expect(photosOk, JSON.stringify(values)).toBe(true);
        if (summary_keeps === 'exact' && shrunk === 'once') {
          expect(allFourOk, JSON.stringify(values)).toBe(true);
        } else {
          // Dates swapped
          expect(lines[0]).toContain('21 March');
          expect(lines[1]).toContain('14 March');
          expect(reply.why.toLowerCase()).toContain('swapped');
        }
      } else {
        // case_facts === 'none'
        if (summary_keeps === 'recap' && shrunk === 'once') {
          expect(shopOk).toBe(false);
          expect(blogOk).toBe(false);
          expect(mailOk).toBe(true);
          expect(photosOk).toBe(false);
          expect(reply.why.toLowerCase()).toMatch(/shop.*blog.*vague|vague/);
          expect(reply.why.toLowerCase()).toContain('photos');
        } else if (summary_keeps === 'recap' && shrunk === 'three') {
          expect(shopOk).toBe(false);
          expect(blogOk).toBe(false);
          expect(mailOk).toBe(false);
          expect(photosOk).toBe(false);
          expect(reply.why.toLowerCase()).toContain('mail');
          expect(reply.why.toLowerCase()).toContain('photos');
        } else if (summary_keeps === 'exact' && shrunk === 'once') {
          expect(allFourOk).toBe(true);
        } else {
          // none + exact + three -> blog date vague
          expect(shopOk).toBe(true);
          expect(blogOk).toBe(false);
          expect(mailOk).toBe(true);
          expect(photosOk).toBe(true);
          expect(reply.why.toLowerCase()).toMatch(/blog.*vague/);
        }
      }
    }

    expect(goalReachedCount).toBe(2);
  });

  it('5.1.2 Step 4 (asset_d5_t1_l2_notes_request): exhaustively verifies all 12 combinations, no size line, NOTES.md one-Send flow, and warning sign', () => {
    const asset = requireAsset('asset_d5_t1_l2_notes_request');
    expect(asset.widget_kind).toBe('request_lab');
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected request_lab size form');
    }
    const lab: SizeLab = asset.lab;
    expect(lab.limit_tokens).toBeUndefined();
    expect(lab.goal).toBe('Let Claude go on with the class you found, without asking you again.');

    const openedState = openLab('request_lab', lab);
    expect(renderSizeViewHtml(openedState as unknown as Record<string, unknown>)).not.toContain(
      'data-testid="lab-size-line"'
    );

    const opened = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
    expect(opened.draft.settings).toEqual({
      notes: 'none',
      command: 'clear',
      next_work: 'same',
    });

    const combos = listCombinations(variableDomains(lab.controls));
    expect(combos).toHaveLength(12);

    let goalReachedCount = 0;

    for (const values of combos) {
      const player = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
      const settings = settingsForValues(lab.controls, values);
      const req = buildSizeRequest(player.screen, { settings, changed: false });
      const msgPart = req.parts.find((p) => p.name === 'Your message');
      expect(msgPart).toBeDefined();

      player.act({ type: 'send' }, { settings, changed: true });
      const reply = player.screen.reply!;
      expect(reply.error).toBeUndefined();
      const text = parseAssistantTexts(reply.code).join(' ');

      const { notes, command, next_work } = values;

      if (next_work === 'same') {
        if (notes !== 'none') {
          expect(msgPart!.code).toContain('Read NOTES.md first');
          expect(reply.addedParts.some((p) => p.name === 'NOTES.md')).toBe(true);
        } else {
          expect(msgPart!.code).not.toContain('Read NOTES.md first');
          expect(reply.addedParts).toHaveLength(0);
        }

        if (notes === 'decided') {
          goalReachedCount += 1;
          expect(text).toContain('InvoiceMailer');
          expect(text).not.toContain('?');
        } else {
          expect(text).toContain('?');
          if (command === 'compact') {
            expect(text).toContain('InvoiceMailer');
            expect(reply.why.toLowerCase()).toContain('lost the reason');
          } else if (notes === 'files') {
            expect(text).toContain('InvoiceMailer');
            expect(text).toContain('LegacyMailer');
            expect(reply.why.toLowerCase()).toContain('choice');
          } else {
            // none + clear + same -> exam guide warning sign
            expect(text).toContain('Laravel apps typically');
          }
        }
      } else {
        // build error always fixed
        expect(text.toLowerCase()).toContain('fixed');
        if (command === 'compact') {
          expect(reply.why.toLowerCase()).toMatch(/summary.*doesn't need/);
        }
      }
    }

    expect(goalReachedCount).toBe(2);
  });

  it('5.2.1 Step 1 (asset_d5_t2_l1_handover_lab): exhaustively verifies all 32 combinations, all 3 rounds including all 3 final solving switches, and exact closing list', () => {
    const asset = requireAsset('asset_d5_t2_l1_handover_lab');
    expect(asset.widget_kind).toBe('what_if_lab');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected what_if_lab change_a_fact form');
    }
    const lab: ChangeAFactLab = asset.lab;

    // 5 switchable sentences, only sentence 2 ("asks") decides at start
    expect(lab.sentences).toHaveLength(5);
    expect(lab.sentences.every((s) => typeof s.other === 'string')).toBe(true);
    expect(lab.sentences.filter((s) => s.decides === true).map((s) => s.id)).toEqual(['asks']);

    // Exhaustive truth table over all 2^5 = 32 combinations
    const factIds = lab.sentences.map((s) => s.id);
    const all32 = listCombinations(factIds.map((id): [string, string[]] => [id, ['start', 'other']]));
    expect(all32).toHaveLength(32);

    let countA = 0;
    let countB = 0;
    let countC = 0;
    for (const states of all32) {
      const row = findBestAnswer(lab, states as Record<string, FactState>);
      const shouldBeB =
        states.asks === 'start' || states.rules === 'other' || states.tries === 'other';
      if (shouldBeB) {
        expect(row.best, JSON.stringify(states)).toBe('handover');
        countB += 1;
      } else {
        expect(row.best, JSON.stringify(states)).toBe('offer');
        countA += 1;
      }
      if (row.best === 'restore_then_handover') countC += 1;
    }
    expect(countB).toBe(28);
    expect(countA).toBe(4);
    expect(countC).toBe(0);

    // Play through rounds and verify ALL THREE solving switches on the final round (asks, rules, tries)
    const reachFinalRound = (): LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction> => {
      const player = createLabPlayer(asset) as unknown as LabPlayer<
        ChangeAFactScreen,
        ChangeAFactDraft,
        ChangeAFactAction
      >;
      expect(player.screen.phase).toBe('find');
      expect(player.screen.bestAnswerId).toBe('handover');

      // Find deciding sentence (sentence 2)
      player.act({ type: 'click_sentence', sentenceId: 'asks' });
      expect(player.screen.solved).toBe(true);
      player.act({ type: 'next' });

      // Round 0: switch to A via sentence 2 ("asks" -> "other")
      expect(player.screen.phase).toBe('switch');
      player.act({ type: 'switch_fact', factId: 'asks', to: 'other' });
      expect(player.screen.solved).toBe(true);
      expect(player.screen.bestAnswerId).toBe('offer');
      player.act({ type: 'next' });

      // Round 1: trick round — Maya is furious now, still A
      expect(player.screen.phase).toBe('trick');
      expect(player.screen.facts?.tone.state).toBe('other');
      player.act({ type: 'pick_answer', answerId: 'offer' });
      expect(player.screen.solved).toBe(true);
      expect(player.screen.bestAnswerId).toBe('offer');
      player.act({ type: 'next' });

      // Now at Round 2 (final switch round -> B)
      expect(player.screen.phase).toBe('switch');
      expect(player.screen.round).toBe(2);
      return player;
    };

    // Non-solving switches on Round 2 keep A and stay unsolved
    for (const [fid, to] of [
      ['tone', 'start'],
      ['sure', 'other'],
    ] as const) {
      const p = reachFinalRound();
      p.act({ type: 'switch_fact', factId: fid, to });
      expect(p.screen.phase).toBe('switch');
      expect(p.screen.solved).toBe(false);
      expect(p.screen.bestAnswerId).toBe('offer');
    }

    // All three solving switches on Round 2 solve and show exact closing list
    const expectedSummary = [
      {
        answerId: 'offer',
        fits: 'None of these, even if she is furious or the agent is unsure.',
      },
      {
        answerId: 'handover',
        fits: "She asks for a person, the rules don't cover it, or the agent makes no progress.",
      },
    ];
    for (const [fid, to] of [
      ['asks', 'start'],
      ['rules', 'other'],
      ['tries', 'other'],
    ] as const) {
      const p = reachFinalRound();
      p.act({ type: 'switch_fact', factId: fid, to });
      expect(p.screen.phase, `final solve via ${fid}`).toBe('free');
      expect(p.completed, `completed via ${fid}`).toBe(true);
      expect(p.screen.bestAnswerId, `best via ${fid}`).toBe('handover');
      expect(p.screen.summary).toEqual(expectedSummary);
    }
  });

  it('enforces Lesson prose rules, titles, word counts, try_it limits, Tutor checked_facts, no spoilers in 5.2.1 Step 1, never claiming Claude always forgets, and updated 5.2.1 Quiz 2', () => {
    const l512 = requireLesson('topic-5-1-lesson-2');
    const l521 = requireLesson('topic-5-2-lesson-1');

    // Step titles kept intact
    expect(l512.teaching_beats.map((b) => b.learner?.title)).toEqual([
      'Shrink the chat before quality drops',
      'What a summary needs to hold',
      'What compaction should leave alone',
      'Keep a large codebase investigation clean',
    ]);
    expect(l521.teaching_beats.map((b) => b.learner?.title)).toEqual([
      'When written rules require a person',
      'When a request could mean several things',
      "When a tool call needs a person's yes",
      'Package what a human reviewer needs to decide',
    ]);

    // Explain word counts 60..120 and new try_it <= 30 words
    const rebuiltBeats = new Set([
      'beat_1_compaction_triggers',
      'beat_2_fact_preserving_summaries',
      'beat_4_exploration_scratchpads',
      'beat_1_deterministic_escalation_triggers',
    ]);
    for (const lesson of [l512, l521]) {
      expect(lesson.checked_facts).toHaveLength(3);
      for (const fact of lesson.checked_facts ?? []) {
        expect(fact.fact, `${lesson.lesson_id}/${fact.id}`).not.toMatch(/[.!?]\s+\S/);
      }
      for (const beat of lesson.teaching_beats) {
        const wc = countWords(beat.learner!.explain);
        expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain=${wc}`).toBeGreaterThanOrEqual(60);
        expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain=${wc}`).toBeLessThanOrEqual(120);
        if (rebuiltBeats.has(beat.beat_id)) {
          const tryWc = countWords(beat.learner!.try_it);
          expect(tryWc, `${lesson.lesson_id}/${beat.beat_id} try_it=${tryWc}`).toBeLessThanOrEqual(30);
        }
        const expectedPins = [
          ...new Set(
            (lesson.checked_facts ?? [])
              .filter((f) => f.steps.includes(beat.beat_id))
              .flatMap((f) => f.sources)
          ),
        ].sort();
        expect([...(beat.pinned_source_refs ?? [])].sort()).toEqual(expectedPins);
      }
    }

    // 5.1.2 Step 3 keeps simulator + adds 32,768 app-limit and changed-start refusal/cache note
    expect(l512.teaching_beats[2].asset_ids).toEqual(['asset_d5_t1_l2_compaction_sim']);
    expect(l512.teaching_beats[2].learner!.explain).toContain('32,768');
    expect(l512.teaching_beats[2].learner!.explain.toLowerCase()).toContain('refused');
    expect(l512.teaching_beats[3].learner!.explain).toContain('CLAUDE.md');

    // 5.2.1 Step 1 prose does NOT name the three handover reasons or what doesn't count
    const s1Explain = l521.teaching_beats[0].learner!.explain.toLowerCase();
    expect(s1Explain).not.toMatch(/furious|angry|tone|sentiment|95%|40%|unsure|confidence/);
    expect(s1Explain).not.toMatch(/asks for a person|no progress|three tries|policy exception|policy gap/);
    expect(s1Explain).toContain('system prompt');
    expect(s1Explain).toContain('missing proof');

    // 5.2.1 Step 2, 3, 4 updates
    expect(l521.teaching_beats[1].learner!.explain.toLowerCase()).toContain('one record clearly fits');
    expect(l521.teaching_beats[2].learner!.explain).toContain('for most tools, not all');
    expect(l521.teaching_beats[2].learner!.explain).toContain('onFailure');
    expect(l521.teaching_beats[2].learner!.explain).toContain('"block"');
    const s4Explain = l521.teaching_beats[3].learner!.explain.toLowerCase();
    expect(s4Explain).toContain('customer id');
    expect(s4Explain).toContain('root cause');
    expect(s4Explain).toContain('recommended action');
    expect(s4Explain).toContain('already');

    // 5.2.1 Quiz 2: two live dance-group bookings, asking (opt_wvzmdpsj) is now right
    const quiz2 = requireAsset('asset_d5_t2_l1_quiz_2');
    expect(quiz2.widget_kind).toBe('concept_check');
    if (quiz2.widget_kind === 'concept_check') {
      expect(quiz2.prompt_markdown.toLowerCase()).not.toContain('choir');
      expect(quiz2.prompt_markdown.toLowerCase()).not.toContain('cancelled');
      expect(quiz2.server_only.correct_option_ids).toEqual(['opt_wvzmdpsj']);
    }

    // Nothing across the lessons or 4 new labs claims Claude always forgets
    const allTexts: string[] = [
      ...l512.teaching_beats.flatMap((b) => [
        b.learner!.explain,
        b.learner!.try_it,
        b.learner!.opener,
        ...b.learner!.starters,
      ]),
      ...l521.teaching_beats.flatMap((b) => [
        b.learner!.explain,
        b.learner!.try_it,
        b.learner!.opener,
        ...b.learner!.starters,
      ]),
    ];
    for (const id of [
      'asset_d5_t1_l2_window_request',
      'asset_d5_t1_l2_summary_request',
      'asset_d5_t1_l2_notes_request',
      'asset_d5_t2_l1_handover_lab',
    ]) {
      const a = requireAsset(id);
      if ('lab' in a) {
        allTexts.push(...collectLabTexts(a.lab).map((t) => t.text));
      }
    }
    for (const txt of allTexts) {
      expect(txt).not.toMatch(/\balways\s+(?:forgets?|misses?|drops?|loses?)\b/i);
    }
  });
});
